import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AgentSessionCurrentState,
  CommitLeftUncommittedItem,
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
import {
  changesCommitConfigSchema,
  leftUncommittedSchema,
} from './changes-commit-config';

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

type NoticeRow = {
  requestId: string;
  status: string | null;
  reason: string | null;
  leftUncommitted: unknown;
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
    const [commits, notices, serviceNames, states] = await Promise.all([
      this.readCommits(organizationId, projectId, requestIds),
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

    const requests = loaded.map(({ session, config }) => {
      const { request } = config;
      const notice = notices.get(request.requestId);
      const state = states.items.get(session.id);
      const status = this.statusOf(notice, state, session.createdAt);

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
        leftUncommitted: notice?.leftUncommitted ?? [],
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
      commits.push({ reportId: row.reportId, ...hash.data });
      byRequest.set(row.requestId, commits);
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
        m.data->'commitOutcome'->'leftUncommitted' AS "leftUncommitted"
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
