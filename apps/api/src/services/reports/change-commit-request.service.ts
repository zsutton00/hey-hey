import { Injectable, Logger } from '@nestjs/common';
import { EntityType, Prisma } from '@prisma/client';
import {
  AgentSessionCurrentState,
  CommitLeftUncommittedItem,
  CommitRefusedCommand,
  ProjectChangeCommitEntityRef,
  ProjectChangeCommitRequest,
  ProjectChangeCommitRequestCommit,
  ProjectChangeCommitRequestCommitOriginEnum,
  ProjectChangeCommitRequestStatusEnum,
  ProjectChangeCommitRequests,
} from '@hey-hey/contracts/api/models';
import { z } from 'zod';

import { PrismaService } from 'src/prisma/prisma.service';
import { OrganizationId, UserId } from 'src/types';
import { AgentSessionCurrentStateReadService } from '../agent-session-current-state-read.service';
import { EntityRegistryService } from '../entity-registry/entity-registry.service';
import {
  changesCommitConfigSchema,
  leftUncommittedSchema,
  refusedCommandsSchema,
} from './changes-commit-config';

/** Entity types that say who did a change, not what it was for; the Changes page never titles a record by them. */
const NON_FOCAL_ENTITY_TYPES = new Set(['AGENT_SESSION', 'SERVICE']);

/**
 * A request whose session never started on its machine within this window
 * reads as failed, so a launch that was lost never shows as running forever.
 */
const NEVER_STARTED_AFTER_MS = 10 * 60 * 1000;

const hashSchema = z.object({
  hash: z.string().min(1),
  branch: z.string().nullable().optional(),
  origin: z.string().optional(),
  subject: z.string().optional(),
  implementReportIds: z.array(z.string()).optional(),
  taskIds: z.array(z.string()).optional(),
  agentSessionIds: z.array(z.string()).optional(),
});

type CommitRow = {
  reportId: string;
  requestId: string;
  hash: unknown;
};

const unlinkedSchema = z.object({
  requestId: z.string(),
  implementReportIds: z.array(z.string().uuid()),
});

type UnlinkedRow = {
  reportId: string;
  unlinked: unknown;
};

type NoticeRow = {
  requestId: string;
  status: string | null;
  reason: string | null;
  leftUncommitted: unknown;
  refusedCommands: unknown;
};

type LoadedRequest = {
  session: {
    id: string;
    organizationId: string;
    projectId: string;
    machineId: string | null;
    provider: string | null;
    conversationId: string | null;
    createdAt: Date;
    updatedAt: Date;
  };
  config: z.infer<typeof changesCommitConfigSchema>;
};

type Notice = {
  status: string | null;
  reason: string | null;
  leftUncommitted: CommitLeftUncommittedItem[];
  refusedCommands: CommitRefusedCommand[] | undefined;
};

/**
 * Reads Changes page commit requests. Each request is one commit agent session
 * whose config names the request; its commits are the COMMIT report hashes
 * carrying the request id, and its result is the notice the session posts when
 * it finishes or fails. Nothing else is stored.
 */
@Injectable()
export class ChangeCommitRequestService {
  private readonly logger = new Logger(ChangeCommitRequestService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly currentState: AgentSessionCurrentStateReadService,
    private readonly entityRegistry: EntityRegistryService,
  ) {}

  async listRecent(
    organizationId: OrganizationId,
    projectId: string,
    userId: UserId,
    limit: number,
    requestId?: string,
  ): Promise<ProjectChangeCommitRequests> {
    const sessions = await this.prisma.db.agentSession.findMany({
      where: {
        organizationId,
        projectId,
        userId,
        config: { path: ['type'], equals: 'CHANGES_COMMIT' },
        ...(requestId
          ? {
              AND: {
                config: { path: ['request', 'requestId'], equals: requestId },
              },
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: {
        id: true,
        organizationId: true,
        projectId: true,
        machineId: true,
        provider: true,
        conversationId: true,
        config: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    const loaded = sessions.flatMap((session): LoadedRequest[] => {
      const config = changesCommitConfigSchema.safeParse(session.config);
      if (!config.success) {
        this.logger.warn('changes_commit.request_config_invalid', {
          organizationId,
          projectId,
          agentSessionId: session.id,
          issues: config.error.issues.map(({ code, path }) => ({ code, path })),
        });
        return [];
      }
      return [{ session, config: config.data }];
    });
    if (loaded.length === 0) {
      return { requests: [] };
    }

    const requestIds = loaded.map((item) => item.config.request.requestId);
    const [commits, unlinked, notices, serviceNames, states] =
      await Promise.all([
        this.readCommits(organizationId, projectId, requestIds),
        this.readUnlinked(organizationId, projectId, requestIds),
        this.readNotices(projectId, loaded),
        this.readServiceNames(organizationId, loaded),
        this.currentState.readLoaded(
          loaded.map(({ session }) => ({
            agentSessionId: session.id,
            organizationId: session.organizationId,
            projectId: session.projectId,
            updatedAt: session.updatedAt,
          })),
        ),
      ]);
    const titles = await this.readTitles(organizationId, projectId, commits);
    const recordTitles = await this.readRecordTitles(
      organizationId,
      projectId,
      [
        ...[...notices.values()].flatMap((notice) =>
          notice.leftUncommitted.flatMap(
            (item) => item.implementReportId ?? [],
          ),
        ),
        ...[...unlinked.values()].flatMap((ids) => [...ids]),
      ],
    );

    const requests = loaded.map(({ session, config }) => {
      const { request } = config;
      const notice = notices.get(request.requestId);
      const state = states.items.get(session.id);
      const status = this.statusOf(notice, state, session.createdAt);

      const cleared = unlinked.get(request.requestId) ?? new Set<string>();

      return {
        requestId: request.requestId,
        agentSessionId: session.id,
        machineId: session.machineId,
        serviceId: request.serviceId,
        serviceName: serviceNames.get(request.serviceId) ?? '',
        place: request.place,
        ...(request.instructions ? { instructions: request.instructions } : {}),
        provider: session.provider ?? '',
        model: config.model,
        ...(config.effort ? { effort: config.effort } : {}),
        ...(config.fastMode !== undefined ? { fastMode: config.fastMode } : {}),
        createdAt: session.createdAt.toISOString(),
        status: status.status,
        ...(status.reason ? { reason: status.reason } : {}),
        commits: (commits.get(request.requestId) ?? []).map((commit) =>
          this.toCommit(commit, titles),
        ),
        unlinkedRecords: [...cleared].map((implementReportId) => {
          const title = recordTitles.get(implementReportId);
          return title === undefined
            ? { implementReportId }
            : { implementReportId, title };
        }),
        leftUncommitted: (notice?.leftUncommitted ?? [])
          .filter(
            (item) =>
              item.implementReportId === undefined ||
              !cleared.has(item.implementReportId),
          )
          .map((item) => {
            const title =
              item.implementReportId === undefined
                ? undefined
                : recordTitles.get(item.implementReportId);
            return title === undefined ? item : { ...item, title };
          }),
        ...(notice?.refusedCommands
          ? { refusedCommands: notice.refusedCommands }
          : {}),
      } satisfies ProjectChangeCommitRequest;
    });
    return { requests };
  }

  private statusOf(
    notice: Notice | undefined,
    state: { currentState: string; revision: number } | undefined,
    createdAt: Date,
  ): { status: ProjectChangeCommitRequestStatusEnum; reason?: string } {
    if (notice?.status === 'completed') {
      return { status: ProjectChangeCommitRequestStatusEnum.Done };
    }
    if (notice) {
      return {
        status: ProjectChangeCommitRequestStatusEnum.Failed,
        ...(notice.reason ? { reason: notice.reason } : {}),
      };
    }
    if (state && state.currentState !== AgentSessionCurrentState.Idle) {
      return { status: ProjectChangeCommitRequestStatusEnum.Running };
    }
    if (state && state.revision > 0) {
      return {
        status: ProjectChangeCommitRequestStatusEnum.Failed,
        reason: 'The commit agent stopped without reporting a result.',
      };
    }
    if (Date.now() - createdAt.getTime() > NEVER_STARTED_AFTER_MS) {
      return {
        status: ProjectChangeCommitRequestStatusEnum.Failed,
        reason: 'The commit agent never started on its machine.',
      };
    }
    return { status: ProjectChangeCommitRequestStatusEnum.Running };
  }

  private async readCommits(
    organizationId: string,
    projectId: string,
    requestIds: string[],
  ): Promise<Map<string, ParsedCommit[]>> {
    const rows = await this.prisma.db.$queryRaw<CommitRow[]>(Prisma.sql`
      SELECT c.id AS "reportId", h.value->>'requestId' AS "requestId",
        h.value AS hash
      FROM reports c
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(c.payload->'hashes') = 'array'
          THEN c.payload->'hashes' ELSE '[]'::jsonb END) h(value)
      WHERE c.organization_id = ${organizationId} AND c.project_id = ${projectId}
        AND c.report_type = 'COMMIT'
        AND h.value->>'requestId' IN (${Prisma.join(requestIds)})
      ORDER BY c.created_at, c.id
    `);

    const byRequest = new Map<string, ParsedCommit[]>();
    for (const row of rows) {
      const hash = hashSchema.safeParse(row.hash);
      if (!hash.success) {
        this.logger.warn('changes_commit.commit_hash_invalid', {
          organizationId,
          projectId,
          reportId: row.reportId,
          requestId: row.requestId,
          issues: hash.error.issues.map(({ code, path }) => ({ code, path })),
        });
        continue;
      }
      const commits = byRequest.get(row.requestId) ?? [];
      byRequest.set(row.requestId, commits);
      // A commit is reported when made and again when its records are linked.
      const reported = commits.find((commit) => commit.hash === hash.data.hash);
      if (!reported) {
        commits.push({ reportId: row.reportId, ...hash.data });
        continue;
      }
      reported.implementReportIds = [
        ...new Set([
          ...(reported.implementReportIds ?? []),
          ...(hash.data.implementReportIds ?? []),
        ]),
      ];
    }
    return byRequest;
  }

  /** The records each request marked committed without a link, by request id. */
  private async readUnlinked(
    organizationId: string,
    projectId: string,
    requestIds: string[],
  ): Promise<Map<string, Set<string>>> {
    const rows = await this.prisma.db.$queryRaw<UnlinkedRow[]>(Prisma.sql`
      SELECT c.id AS "reportId", c.payload->'unlinked' AS unlinked
      FROM reports c
      WHERE c.organization_id = ${organizationId} AND c.project_id = ${projectId}
        AND c.report_type = 'COMMIT'
        AND c.payload->'unlinked'->>'requestId' IN (${Prisma.join(requestIds)})
      ORDER BY c.created_at, c.id
    `);

    const byRequest = new Map<string, Set<string>>();
    for (const row of rows) {
      const parsed = unlinkedSchema.safeParse(row.unlinked);
      if (!parsed.success) {
        this.logger.warn('changes_commit.unlinked_records_invalid', {
          organizationId,
          projectId,
          reportId: row.reportId,
          issues: parsed.error.issues.map(({ code, path }) => ({ code, path })),
        });
        continue;
      }
      const { requestId, implementReportIds } = parsed.data;
      byRequest.set(
        requestId,
        new Set([...(byRequest.get(requestId) ?? []), ...implementReportIds]),
      );
    }
    return byRequest;
  }

  /** The first result notice each request's session posted, by request id. */
  private async readNotices(
    projectId: string,
    loaded: LoadedRequest[],
  ): Promise<Map<string, Notice>> {
    const conversationIds = loaded.flatMap(({ session }) =>
      session.conversationId ? [session.conversationId] : [],
    );
    if (conversationIds.length === 0) {
      return new Map();
    }
    const requestIds = loaded.map(({ config }) => config.request.requestId);
    const rows = await this.prisma.db.$queryRaw<NoticeRow[]>(Prisma.sql`
      SELECT DISTINCT ON (m.data->'commitOutcome'->>'requestId')
        m.data->'commitOutcome'->>'requestId' AS "requestId",
        m.data->'commitOutcome'->>'status' AS status,
        m.data->>'response' AS reason,
        m.data->'commitOutcome'->'leftUncommitted' AS "leftUncommitted",
        m.data->'commitOutcome'->'refusedCommands' AS "refusedCommands"
      FROM messages m
      WHERE m.conversation_id IN (${Prisma.join(conversationIds)})
        AND m.project_id = ${projectId}
        AND m.type::text = 'SYSTEM'
        AND m.data->'commitOutcome'->>'requestId' IN (${Prisma.join(requestIds)})
      ORDER BY m.data->'commitOutcome'->>'requestId', m.created_at, m.id
    `);

    const notices = new Map<string, Notice>();
    for (const row of rows) {
      notices.set(row.requestId, {
        status: row.status,
        reason: row.reason,
        leftUncommitted: this.readLeftUncommitted(row),
        refusedCommands: this.readRefusedCommands(row),
      });
    }
    return notices;
  }

  private readLeftUncommitted(row: NoticeRow): CommitLeftUncommittedItem[] {
    if (row.leftUncommitted === null) {
      return [];
    }
    const parsed = leftUncommittedSchema.safeParse(row.leftUncommitted);
    if (!parsed.success) {
      this.logger.warn('changes_commit.left_uncommitted_invalid', {
        requestId: row.requestId,
        issues: parsed.error.issues.map(({ code, path }) => ({ code, path })),
      });
      return [];
    }
    return parsed.data;
  }

  private readRefusedCommands(
    row: NoticeRow,
  ): CommitRefusedCommand[] | undefined {
    if (row.refusedCommands === null) {
      return undefined;
    }
    const parsed = refusedCommandsSchema.safeParse(row.refusedCommands);
    if (!parsed.success) {
      this.logger.warn('changes_commit.refused_commands_invalid', {
        requestId: row.requestId,
        issues: parsed.error.issues.map(({ code, path }) => ({ code, path })),
      });
      return undefined;
    }
    return parsed.data;
  }

  /**
   * The title the Changes page shows for each listed record: the
   * name of its task, or of its first other non-session, non-Service entity.
   * A record whose title cannot be read is left out and the cause logged.
   */
  private async readRecordTitles(
    organizationId: string,
    projectId: string,
    recordIds: string[],
  ): Promise<Map<string, string>> {
    const reportIds = [...new Set(recordIds)];
    if (reportIds.length === 0) {
      return new Map();
    }
    try {
      const links = await this.prisma.db.reportEntity.findMany({
        where: {
          reportId: { in: reportIds },
          report: { organizationId, projectId },
        },
        select: { reportId: true, entityType: true, entityId: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const focalByReport = new Map<
        string,
        { entityType: EntityType; entityId: string }
      >();
      for (const reportId of reportIds) {
        const own = links.filter((link) => link.reportId === reportId);
        const focal =
          own.find((link) => link.entityType === 'TASK') ??
          own.find((link) => !NON_FOCAL_ENTITY_TYPES.has(link.entityType));
        if (focal) {
          focalByReport.set(reportId, focal);
        }
      }
      const resolved = await this.entityRegistry.getEntitiesByIds({
        organizationId: organizationId as OrganizationId,
        entities: [...focalByReport.values()].map(
          ({ entityId, entityType }) => ({ entityId, entityType }),
        ),
      });
      const names = new Map(
        resolved.flatMap((entity) =>
          entity.entityName
            ? [[entity.entityId, entity.entityName] as const]
            : [],
        ),
      );
      const titles = new Map<string, string>();
      for (const [reportId, focal] of focalByReport) {
        const name = names.get(focal.entityId);
        if (name) {
          titles.set(reportId, name);
        }
      }
      return titles;
    } catch (error) {
      this.logger.warn('changes_commit.record_titles_unreadable', {
        organizationId,
        projectId,
        recordCount: reportIds.length,
        error: error instanceof Error ? error.message : String(error),
      });
      return new Map();
    }
  }

  private async readServiceNames(
    organizationId: string,
    loaded: LoadedRequest[],
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(loaded.map(({ config }) => config.request.serviceId)),
    ];
    const services = await this.prisma.db.service.findMany({
      where: { id: { in: ids }, organizationId },
      select: { id: true, name: true },
    });
    return new Map(services.map((service) => [service.id, service.name]));
  }

  /** Titles of the tasks and sessions the commits name, keyed by id. */
  private async readTitles(
    organizationId: string,
    projectId: string,
    commits: Map<string, ParsedCommit[]>,
  ): Promise<Map<string, string>> {
    const all = [...commits.values()].flat();
    const taskIds = [...new Set(all.flatMap((commit) => commit.taskIds ?? []))];
    const sessionIds = [
      ...new Set(all.flatMap((commit) => commit.agentSessionIds ?? [])),
    ];
    const [tasks, sessions] = await Promise.all([
      taskIds.length === 0
        ? []
        : this.prisma.db.task.findMany({
            where: { id: { in: taskIds }, organizationId, projectId },
            select: { id: true, name: true },
          }),
      sessionIds.length === 0
        ? []
        : this.prisma.db.agentSession.findMany({
            where: { id: { in: sessionIds }, organizationId, projectId },
            select: { id: true, title: true },
          }),
    ]);
    return new Map([
      ...tasks.map((task): [string, string] => [task.id, task.name]),
      ...sessions.map((session): [string, string] => [
        session.id,
        session.title,
      ]),
    ]);
  }

  private toCommit(
    commit: ParsedCommit,
    titles: Map<string, string>,
  ): ProjectChangeCommitRequestCommit {
    const ref = (id: string): ProjectChangeCommitEntityRef => ({
      id,
      title: titles.get(id) ?? null,
    });

    return {
      reportId: commit.reportId,
      hash: commit.hash,
      branch: commit.branch ?? '',
      origin:
        commit.origin === ProjectChangeCommitRequestCommitOriginEnum.Existing
          ? ProjectChangeCommitRequestCommitOriginEnum.Existing
          : ProjectChangeCommitRequestCommitOriginEnum.Created,
      ...(commit.subject ? { subject: commit.subject } : {}),
      implementReportIds: commit.implementReportIds ?? [],
      tasks: (commit.taskIds ?? []).map(ref),
      agentSessions: (commit.agentSessionIds ?? []).map(ref),
    };
  }
}

type ParsedCommit = z.infer<typeof hashSchema> & { reportId: string };
