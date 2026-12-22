import { Injectable, Logger } from '@nestjs/common';
import { Tool, Context } from '@rekog/mcp-nest';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Request } from 'express';
import type {
  ImplementReportPayload,
  ProjectChangePlaces,
  ProjectChangesPage,
} from '@hey-hey/contracts/api/models';
import { ReportService } from '../../services/reports/report.service';
import {
  extractAuthContext,
  isAuthContext,
  isProjectId,
  mcpError,
  resolveProjectId,
} from './mcp-tool.utils';

const GET_CHANGES_TOOL_NAME = 'get_changes';
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const getChangesParameters = z.object({
  serviceId: z
    .string()
    .uuid()
    .optional()
    .describe('Only records for this Service.'),
  agentSessionId: z
    .string()
    .uuid()
    .optional()
    .describe('Only records made by this agent session.'),
  taskId: z.string().uuid().optional().describe('Only records for this task.'),
  committed: z
    .boolean()
    .optional()
    .describe(
      'true: only committed records, linked to a commit or marked committed ' +
        'without a link; false: only uncommitted records. Omit for both.',
    ),
  placeKind: z
    .enum(['MAIN_FOLDER', 'WORKTREE'])
    .optional()
    .describe(
      'Only records with an edit made in this kind of checkout. Combine ' +
        'with branch and, for a worktree, worktreePath.',
    ),
  branch: z
    .string()
    .min(1)
    .optional()
    .describe('Branch of the place to filter by. Requires placeKind.'),
  worktreePath: z
    .string()
    .min(1)
    .optional()
    .describe('Worktree path of the place to filter by. Requires placeKind.'),
  placeNotRecorded: z
    .boolean()
    .optional()
    .describe(
      'true: only records whose edits carry no recorded place (older ' +
        'records). Cannot be combined with placeKind.',
    ),
  createdAfter: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe('Only records created at or after this ISO time.'),
  createdBefore: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe('Only records created before this ISO time.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .default(DEFAULT_LIMIT)
    .describe(`Records per page. Defaults to ${DEFAULT_LIMIT}.`),
  offset: z.number().int().min(0).default(0).describe('Records to skip.'),
});

type GetChangesParams = z.infer<typeof getChangesParameters>;

type ChangeRecordSummary = {
  id: string;
  createdAt: string;
  summary: string;
  files: string[];
  places: Array<{ kind: string; branch: string | null; worktreePath?: string }>;
  tasks: Array<{ id: string; name: string | null }>;
  agentSessions: Array<{ id: string; name: string | null }>;
  serviceIds: string[];
  committed: boolean;
  commits: Array<{ hash: string; branch: string | null; origin?: string }>;
};

/**
 * Change records (IMPLEMENT reports) in the session's project, compact enough
 * for an agent to read many of them: what changed, where, for which task and
 * session, and whether a commit already carries it.
 */
@Injectable()
export class GetChangesToolsProvider {
  private readonly logger = new Logger(GetChangesToolsProvider.name);

  constructor(private readonly reportService: ReportService) {}

  @Tool({
    name: GET_CHANGES_TOOL_NAME,
    description:
      "List the project's change records: each agent turn's recorded edits, " +
      'with its summary, files, the checkout places it edited in, its task ' +
      'and agent session, whether it is committed, and the commits linked ' +
      'to it. Filter by ' +
      'Service, place (placeKind, branch, worktreePath), committed state, ' +
      'session, task and a createdAfter/createdBefore time range. Newest ' +
      'first; page with limit, offset and hasMore. Read-only.',
    parameters: getChangesParameters,
  })
  async getChanges(
    params: GetChangesParams,
    _context: Context,
    request: Request,
  ): Promise<CallToolResult> {
    const auth = extractAuthContext({}, request);
    if (!isAuthContext(auth)) return auth;
    const projectId = resolveProjectId({}, request);
    if (!isProjectId(projectId)) return projectId;

    if (params.placeNotRecorded && params.placeKind) {
      return mcpError('Use either placeKind or placeNotRecorded, not both.');
    }
    if ((params.branch || params.worktreePath) && !params.placeKind) {
      return mcpError('branch and worktreePath need placeKind.');
    }

    this.logger.debug('get_changes called', {
      organizationId: auth.organizationId,
      projectId,
      serviceId: params.serviceId ?? null,
      placeKind: params.placeKind ?? null,
      placeNotRecorded: params.placeNotRecorded ?? null,
      committed: params.committed ?? null,
    });

    try {
      const filters = {
        ...(params.serviceId ? { serviceId: params.serviceId } : {}),
        ...(params.agentSessionId
          ? { agentSessionId: params.agentSessionId }
          : {}),
        ...(params.taskId ? { taskId: params.taskId } : {}),
        ...(params.committed === undefined
          ? {}
          : { committed: params.committed }),
        ...(params.createdAfter ? { createdAfter: params.createdAfter } : {}),
        ...(params.createdBefore
          ? { createdBefore: params.createdBefore }
          : {}),
      };
      const placeKey = await this.resolvePlaceKey(
        auth.organizationId,
        projectId,
        filters,
        params,
      );
      if (placeKey === null) {
        return this.result({ records: [], hasMore: false });
      }

      const page = await this.reportService.listProjectChanges(
        auth.organizationId,
        projectId,
        {
          ...filters,
          ...(placeKey === undefined ? {} : { placeKey }),
          limit: params.limit,
          offset: params.offset,
        },
      );
      return this.result({
        records: page.records.map(toSummary),
        hasMore: page.hasMore,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn('get_changes failed', {
        organizationId: auth.organizationId,
        projectId,
        message,
      });
      return mcpError(`Failed to list change records: ${message}`);
    }
  }

  /**
   * The opaque place key for the requested place: undefined when no place was
   * asked for, null when the place has no records under these filters.
   */
  private async resolvePlaceKey(
    organizationId: Parameters<ReportService['listProjectChangePlaces']>[0],
    projectId: string,
    filters: Parameters<ReportService['listProjectChangePlaces']>[2],
    params: GetChangesParams,
  ): Promise<string | null | undefined> {
    if (!params.placeKind && !params.placeNotRecorded) {
      return undefined;
    }
    const { places } = await this.reportService.listProjectChangePlaces(
      organizationId,
      projectId,
      filters,
    );
    const match = places.find((place) => matchesPlace(place, params));
    return match?.key ?? null;
  }

  private result(body: {
    records: ChangeRecordSummary[];
    hasMore: boolean;
  }): CallToolResult {
    return { content: [{ type: 'text', text: JSON.stringify(body) }] };
  }
}

const trimSlash = (path: string): string => path.replace(/\/+$/u, '');

function matchesPlace(
  place: ProjectChangePlaces['places'][number],
  params: GetChangesParams,
): boolean {
  if (params.placeNotRecorded) {
    return place.notRecorded === true;
  }
  if (place.notRecorded || place.kind !== params.placeKind) {
    return false;
  }
  if (params.branch !== undefined && place.branch !== params.branch) {
    return false;
  }
  if (params.worktreePath === undefined) {
    return true;
  }
  return (
    place.worktreePath !== undefined &&
    trimSlash(place.worktreePath) === trimSlash(params.worktreePath)
  );
}

function toSummary(
  record: ProjectChangesPage['records'][number],
): ChangeRecordSummary {
  const { report } = record;
  const payload: Partial<ImplementReportPayload> =
    report.payload.reportType === 'IMPLEMENT' ? report.payload : {};
  const entities = (type: string) =>
    report.entities
      .filter((entity) => entity.entityType === type)
      .map((entity) => ({
        id: entity.entityId,
        name: entity.displayName ?? null,
      }));
  const places = new Map<string, ChangeRecordSummary['places'][number]>();
  for (const edit of payload.edits ?? []) {
    if (edit.place) {
      places.set(JSON.stringify(edit.place), edit.place);
    }
  }

  return {
    id: report.id,
    createdAt: report.createdAt,
    summary: payload.summary ?? report.title,
    files: payload.filesChanged ?? [],
    places: [...places.values()],
    tasks: entities('TASK'),
    agentSessions: entities('AGENT_SESSION'),
    serviceIds: entities('SERVICE').map((entity) => entity.id),
    committed: record.committed,
    commits: record.commits.map((commit) => ({
      hash: commit.hash,
      branch: commit.branch ?? null,
      ...(commit.origin ? { origin: commit.origin } : {}),
    })),
  };
}
