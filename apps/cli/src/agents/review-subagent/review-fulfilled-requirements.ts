import { isAxiosError } from 'axios';
import { TasksApi } from '@hey-hey/contracts/api';
import type {
  FulfilledRequirementsResponseDto,
  ReadRestriction,
} from '@hey-hey/contracts/api/models';
import type { AgenticSession } from '../../session/types';
import { restrictedConfiguration } from '../../shared/api/read-restriction';
import type { SubmissionToolAuth } from '../submission-tools/submission-tool-auth';
import type { ServerLogger } from '../../server/logger';
import { taskIdFromSession } from '../run-entity';

/**
 * The Feature requirements that name the originating task in fulfilledBy. `unavailable` keeps a
 * failed read apart from a task no requirement names.
 */
export type ReviewFulfilledRequirements =
  | ({ status: 'loaded'; taskId: string } & FulfilledRequirementsResponseDto)
  | { status: 'unavailable'; taskId: string; cause: string };

type ReviewRequirementsClient = Pick<
  TasksApi,
  'organizationsOrganizationIdProjectsProjectIdWorkItemsWorkItemIdFulfilledRequirementsGet'
>;

interface ReviewFulfilledRequirementsResolverOptions {
  auth: SubmissionToolAuth;
  apiBaseUrl: string;
  logger: ServerLogger;
  readRestriction?: ReadRestriction | undefined;
  fetchImpl?: typeof fetch | undefined;
  createClient?: (accessToken: string) => ReviewRequirementsClient;
}

const causeOf = (error: unknown): string => {
  if (isAxiosError(error) && error.response) {
    return `HTTP ${String(error.response.status)}`;
  }

  return error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error';
};

export class ReviewFulfilledRequirementsResolver {
  private readonly auth: SubmissionToolAuth;
  private readonly logger: ServerLogger;
  private readonly createClient: (accessToken: string) => ReviewRequirementsClient;

  public constructor(options: ReviewFulfilledRequirementsResolverOptions) {
    this.auth = options.auth;
    this.logger = options.logger;
    this.createClient =
      options.createClient ??
      ((accessToken) =>
        new TasksApi(
          restrictedConfiguration(
            {
              accessToken,
              basePath: options.apiBaseUrl,
              ...(options.fetchImpl
                ? { baseOptions: { adapter: 'fetch', env: { fetch: options.fetchImpl } } }
                : {}),
            },
            options.readRestriction,
          ),
        ));
  }

  /** Null when the session has no originating task. A failed read never blocks Review. */
  public async resolve(run: AgenticSession): Promise<ReviewFulfilledRequirements | null> {
    const taskId = taskIdFromSession(run);
    if (!taskId) {
      return null;
    }

    const { organizationId, projectId } = run.contextMetadata;
    if (!organizationId || !projectId) {
      return this.unavailable(run, taskId, 'the session has no organization or project');
    }

    let data: FulfilledRequirementsResponseDto | undefined;
    try {
      const client = this.createClient(await this.auth.getAccessToken());
      const response =
        await client.organizationsOrganizationIdProjectsProjectIdWorkItemsWorkItemIdFulfilledRequirementsGet(
          { organizationId, projectId, workItemId: taskId },
        );
      data = response.data.data;
    } catch (error) {
      return this.unavailable(run, taskId, causeOf(error));
    }

    if (!data) {
      return this.unavailable(run, taskId, 'the response held no data');
    }

    this.logger.debug('local.review.fulfilled_requirements.loaded', {
      runId: run.agentic_session_id,
      originatingTaskId: taskId,
      requirementIds: data.requirements.map(({ requirement }) => requirement.id),
      unreadableFeatures: data.unreadableFeatures.map(({ featureId, reason }) => ({
        featureId,
        reason,
      })),
    });
    return { status: 'loaded', taskId, ...data };
  }

  private unavailable(
    run: AgenticSession,
    taskId: string,
    cause: string,
  ): ReviewFulfilledRequirements {
    this.logger.warn('local.review.fulfilled_requirements.unavailable', {
      runId: run.agentic_session_id,
      originatingTaskId: taskId,
      cause,
    });
    return { status: 'unavailable', taskId, cause };
  }
}
