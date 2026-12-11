import { Injectable, Logger } from '@nestjs/common';
import { Context, Tool } from '@rekog/mcp-nest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  AgentEdgeEndpointEntityType,
  AgentEdgeType,
  TaskSortBy,
  TaskSortDir,
  WorkItemStatusMeaningKind,
} from '@hey-hey/contracts/api/models';
import type { Request } from 'express';
import { z } from 'zod';
import { TaskService } from '../../services/tasks/task.service';
import { normalizeEdgeTypeFilter } from '../../utils/edge-type-filter.util';
import {
  extractAuthContext,
  isAuthContext,
  isProjectId,
  mcpError,
  resolveProjectId,
} from './mcp-tool.utils';

const parameters = z.object({
  items: z
    .array(
      z.object({
        entityId: z.string().uuid(),
        entityType: z.nativeEnum(AgentEdgeEndpointEntityType),
      }),
    )
    .min(1)
    .max(20),
  edgeTypes: z.array(z.nativeEnum(AgentEdgeType)).min(1),
  workItemTypes: z.array(z.string().min(1)).min(1).optional(),
  statusMeaning: z.nativeEnum(WorkItemStatusMeaningKind).optional(),
  sortBy: z.nativeEnum(TaskSortBy).optional(),
  sortDir: z.nativeEnum(TaskSortDir).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  includeSamePart: z.boolean().optional(),
});

@Injectable()
export class ListLinkedWorkItemsToolsProvider {
  private readonly logger = new Logger(ListLinkedWorkItemsToolsProvider.name);

  constructor(private readonly tasks: TaskService) {}

  @Tool({
    name: 'list_linked_work_items',
    description:
      'List the readable work items connected by the given edges to each input item, with per-item results and errors. Optionally filter by type and status meaning, choose order and limit, and include same-part placements for a Diagram Element. For Recent Tasks use FULFILLED_BY, STANDARD, COMPLETED, completedAt desc, limit 3, and includeSamePart. Read-only. Project is resolved from X-Project-ID.',
    parameters,
  })
  async list(
    params: z.infer<typeof parameters>,
    _context: Context,
    request: Request,
  ): Promise<CallToolResult> {
    const auth = extractAuthContext({}, request);
    if (!isAuthContext(auth)) {
      return auth;
    }
    const projectId = resolveProjectId({}, request);
    if (!isProjectId(projectId)) {
      return projectId;
    }
    const userToken = auth.token;
    if (!userToken) {
      return mcpError(
        'Authentication token required for linked work item reads.',
      );
    }

    const results = await Promise.all(
      params.items.map(async (item) => {
        try {
          const workItems = await this.tasks.findAll(
            auth.organizationId,
            undefined,
            {
              projectId,
              userToken,
              relatedEntityId: item.entityId,
              relatedEntityType: item.entityType,
              edgeTypes: normalizeEdgeTypeFilter(params.edgeTypes),
              taskTypes: params.workItemTypes,
              statusMeaning: params.statusMeaning,
              sortBy: params.sortBy,
              sortDir: params.sortDir,
              limit: params.limit ?? 20,
              includeSamePart: params.includeSamePart,
              includeTrackedEntities: false,
              includeSectionKeys: [],
            },
          );
          return {
            item,
            workItems: workItems
              .filter(({ status }) => status !== 'ARCHIVED')
              .map(({ id, name, type, completedAt }) => ({
                id,
                name,
                type,
                completedAt,
              })),
          };
        } catch (error) {
          const cause = error instanceof Error ? error.message : String(error);
          this.logger.warn('list_linked_work_items read failed', {
            projectId,
            ...item,
            cause,
          });
          return { item, error: cause };
        }
      }),
    );
    return { content: [{ type: 'text', text: JSON.stringify(results) }] };
  }
}
