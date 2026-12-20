import { EntityContextApi, TasksApi } from '@hey-hey/contracts/api';
import {
  EntityType,
  type ReadRestriction,
  type TaskResponseDto,
} from '@hey-hey/contracts/api/models';
import axios, { isAxiosError } from 'axios';
import type { AgenticSession } from '../../session/types';
import { restrictedConfiguration } from '../../shared/api/read-restriction';
import type { ServerLogger } from '../../server/logger';
import { taskIdFromSession } from '../run-entity';
import type { SubmissionToolAuth } from '../submission-tools/submission-tool-auth';

import { designEdgeNames, linkedDesignQuery } from './linked-design-query';

const designTypes = ['DIAGRAM', 'mockup'] as const;
export interface ReviewDesignCandidates {
  items: Pick<TaskResponseDto, 'id' | 'type' | 'name'>[];
  failures: { source: string; cause: string }[];
}

export async function resolveReviewDesignCandidates(
  run: AgenticSession,
  deps: {
    auth: SubmissionToolAuth;
    apiBaseUrl: string;
    logger: ServerLogger;
    readRestriction?: ReadRestriction | undefined;
  },
): Promise<ReviewDesignCandidates | undefined> {
  const taskId = taskIdFromSession(run);
  if (!taskId) {
    return undefined;
  }

  const failures: ReviewDesignCandidates['failures'] = [];
  const read = async <T>(source: string, load: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await load();
    } catch (error) {
      const cause =
        isAxiosError(error) && error.response
          ? `HTTP ${error.response.status}`
          : error instanceof Error
            ? error.message
            : String(error);
      failures.push({ source, cause });
      deps.logger.warn('local.review.design_candidates.read_failed', {
        runId: run.agentic_session_id,
        taskId,
        source,
        cause,
      });
      return undefined;
    }
  };

  const { organizationId, projectId } = run.contextMetadata;
  const config = await read('project scope', async () => {
    if (!organizationId || !projectId) {
      throw new Error('The session has no organization or project');
    }
    return restrictedConfiguration(
      {
        accessToken: await deps.auth.getAccessToken(),
        basePath: deps.apiBaseUrl,
        baseOptions: { timeout: 15000 },
      },
      deps.readRestriction,
    );
  });

  if (!config || !organizationId || !projectId) {
    return { items: [], failures };
  }

  const tasks = new TasksApi(config);
  const contexts = new EntityContextApi(config);
  const scope = { organizationId, projectId };
  const loadDesigns = async (id: string, owner: string) => {
    const reads = designTypes.flatMap((type) => [
      { type, source: 'children', filter: { parentTaskId: id } },
      {
        type,
        source: 'links',
        filter: {},
      },
    ]);
    const batches = await Promise.all(
      reads.map(async ({ type, source, filter }) => {
        const items: ReviewDesignCandidates['items'] = [];
        const limit = 500;
        for (let page = 1; ; page++) {
          const batch = await read(`${owner} ${type} ${source} page ${page}`, async () => {
            if (source === 'links') {
              const { data } = await axios.post<{
                data?: {
                  workItems: Pick<
                    TaskResponseDto,
                    'id' | 'name' | 'type' | 'archivedAt' | 'status'
                  >[];
                };
                errors?: { message: string }[];
              }>(
                `${deps.apiBaseUrl}/organizations/${organizationId}/projects/${projectId}/graphql`,
                {
                  query: linkedDesignQuery,
                  variables: { id, type, edges: designEdgeNames, page, limit },
                },
                {
                  ...config.baseOptions,
                  headers: {
                    ...config.baseOptions?.headers,
                    Authorization: `Bearer ${config.accessToken}`,
                  },
                },
              );
              if (data.errors?.length || !data.data?.workItems) {
                throw new Error(
                  data.errors?.map((error) => error.message).join(', ') || 'Missing workItems',
                );
              }
              return data.data.workItems;
            }
            const response = await tasks.organizationsOrganizationIdProjectsProjectIdTasksGet({
              ...scope,
              ...filter,
              type,
              page,
              limit,
              includeTrackedEntities: false,
            });
            if (!response.data.data) {
              throw new Error('The work item list response held no data');
            }
            return response.data.data;
          });
          if (!batch) {
            break;
          }
          items.push(
            ...batch
              .filter((item) => item.archivedAt == null && item.status !== 'ARCHIVED')
              .map(({ id, name, type }) => ({ id, name, type })),
          );
          if (batch.length < limit) {
            break;
          }
        }
        return items;
      }),
    );
    return batches.flat();
  };
  const inherited = async () => {
    const featureId = await read('nearest Feature', async () => {
      const response = await contexts.getEntityContext({
        ...scope,
        entityId: taskId,
        entityType: EntityType.Task,
        includeRelatedEntities: false,
        includeProposals: false,
      });
      const context = response.data.data;
      if (!context) {
        throw new Error('The originating item context held no data');
      }
      if (context.taskType === 'FEATURE') {
        return undefined;
      }
      return context.featureHierarchy
        ?.filter(
          (entry) => entry.relationship === 'ancestor' && entry.relationshipType === 'structural',
        )
        .sort((left, right) => (left.distance ?? Infinity) - (right.distance ?? Infinity))[0]?.id;
    });
    return featureId && featureId !== taskId ? loadDesigns(featureId, 'nearest Feature') : [];
  };

  const [own, fromFeature] = await Promise.all([
    loadDesigns(taskId, 'originating item'),
    inherited(),
  ]);
  const items = new Map([...fromFeature, ...own].map((item) => [item.id, item]));
  return { items: [...items.values()], failures };
}
