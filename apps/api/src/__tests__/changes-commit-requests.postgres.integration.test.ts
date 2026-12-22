import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { Context } from '@rekog/mcp-nest';
import type {
  AgentSessionConfigChangesCommitV1,
  CommitReportPayload,
  ImplementReportEditPlace,
  ImplementReportPayload,
} from '@hey-hey/contracts/api/models';
import { GetChangesToolsProvider } from '../mcp/tools/get-changes-tools.provider';
import { PrismaService } from '../prisma/prisma.service';
import { AgentSessionCurrentStateReadService } from '../services/agent-session-current-state-read.service';
import { EntityRegistryService } from '../services/entity-registry/entity-registry.service';
import { ChangeCommitRequestService } from '../services/reports/change-commit-request.service';
import { ReportService } from '../services/reports/report.service';
import { OrganizationId, UserId } from '../types';
import { createMockDomainEventPublisher } from '../utils/testUtils';
import {
  InMemoryPostgres,
  startInMemoryPostgres,
} from './helpers/in-memory-postgres';

// The Changes page commit reads against the shipped migrations and real
// PostgreSQL: which checkouts a machine can commit, what each commit request
// produced, and the change records the commit agent reads.
jest.setTimeout(180_000);

describe('Changes page commit requests', () => {
  const previousDatabaseUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID() as OrganizationId;
  const userId = randomUUID() as UserId;
  const projectId = randomUUID();
  const serviceId = randomUUID();
  const laptopId = randomUUID();
  const desktopId = randomUUID();
  const laptopSessionId = randomUUID();
  const desktopSessionId = randomUUID();
  const conversationId = randomUUID();
  const ids = {
    openOnBranch: randomUUID(),
    committedOnBranch: randomUUID(),
    otherMachine: randomUUID(),
    detached: randomUUID(),
  };
  const worktree: ImplementReportEditPlace = {
    kind: 'WORKTREE',
    branch: 'feature/billing',
    worktreePath: '/repos/api/billing',
  };
  const requests = {
    done: randomUUID(),
    failed: randomUUID(),
    lost: randomUUID(),
    running: randomUUID(),
  };

  let database: InMemoryPostgres;
  let prisma: PrismaService;
  let reports: ReportService;
  let commitRequests: ChangeCommitRequestService;
  let getChanges: GetChangesToolsProvider;

  const edit = (place: ImplementReportEditPlace, path: string) => ({
    path,
    occurredAt: '2026-11-01T10:00:00.000Z',
    turnId: 'turn-1',
    beforeObjectId: null,
    afterObjectId: 'a1b2c3',
    beforeRanges: [],
    afterRanges: [{ start: 1, end: 12 }],
    approximate: false,
    versionsRecorded: true,
    place,
  });

  const createRecord = async (input: {
    id: string;
    sessionId: string;
    place: ImplementReportEditPlace;
    createdAt: string;
    file: string;
  }) => {
    await prisma.db.report.create({
      data: {
        id: input.id,
        organizationId,
        projectId,
        reportType: 'IMPLEMENT',
        audience: 'PROJECT_VISIBLE',
        payload: {
          reportType: 'IMPLEMENT',
          summary: `Changed ${input.file}`,
          filesChanged: [input.file],
          edits: [edit(input.place, input.file)],
        } satisfies ImplementReportPayload,
        createdAt: new Date(input.createdAt),
        reportEntities: {
          create: [
            {
              entityType: 'AGENT_SESSION',
              entityId: input.sessionId,
              relation: 'CONTEXT',
            },
            { entityType: 'SERVICE', entityId: serviceId, relation: 'CONTEXT' },
          ],
        },
      },
    });
  };

  const createCommitSession = async (requestId: string, createdAt: Date) => {
    const config = {
      type: 'CHANGES_COMMIT',
      version: 'v1',
      model: 'claude-opus-4-7',
      request: { requestId, serviceId, place: worktree },
    } satisfies AgentSessionConfigChangesCommitV1;
    await prisma.db.agentSession.create({
      data: {
        organizationId,
        projectId,
        userId,
        machineId: laptopId,
        provider: 'claude',
        conversationId,
        title: 'Commit changes',
        sessionDate: createdAt,
        createdAt,
        config,
      },
    });
  };

  const postNotice = async (data: Record<string, unknown>) => {
    await prisma.db.message.create({
      data: {
        conversationId,
        projectId,
        userId,
        type: 'SYSTEM',
        status: 'COMPLETED',
        data: {
          type: 'agent',
          detectedIntent: 'agent_response',
          intentConfidence: 1,
          presentation: 'notice',
          ...data,
        },
      },
    });
  };

  const callGetChanges = async (params: Record<string, unknown>) => {
    const request = {
      user: { userId, currentOrgId: organizationId },
      headers: { 'x-project-id': projectId },
    } as unknown as Request;
    const result = await getChanges.getChanges(
      { limit: 50, offset: 0, ...params },
      {} as Context,
      request,
    );
    const [content] = result.content;
    if (result.isError || content?.type !== 'text') {
      throw new Error(`get_changes failed: ${JSON.stringify(result)}`);
    }
    return JSON.parse(content.text) as {
      records: Array<{
        id: string;
        places: ImplementReportEditPlace[];
        commits: Array<{ hash: string; origin?: string }>;
      }>;
    };
  };

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    reports = new ReportService(
      prisma,
      createMockDomainEventPublisher(),
      new EntityRegistryService(prisma),
    );
    commitRequests = new ChangeCommitRequestService(
      prisma,
      new AgentSessionCurrentStateReadService(prisma),
      new EntityRegistryService(prisma),
    );
    getChanges = new GetChangesToolsProvider(reports);

    await prisma.db.organization.create({
      data: {
        id: organizationId,
        name: 'Commits',
        slug: `c-${organizationId}`,
      },
    });
    await prisma.db.user.create({
      data: {
        id: userId,
        email: `${userId}@example.test`,
        name: 'Committer',
        passwordHash: 'unused',
        memberships: { create: { organizationId, role: 'MEMBER' } },
      },
    });
    await prisma.db.project.create({
      data: { id: projectId, organizationId, name: 'Billing' },
    });
    await prisma.db.service.create({
      data: { id: serviceId, organizationId, projectId, name: 'api' },
    });
    for (const [id, name] of [
      [laptopId, 'Laptop'],
      [desktopId, 'Desktop'],
    ]) {
      await prisma.db.machine.create({
        data: {
          id,
          userId,
          organizationId,
          name,
          publicKey: `key-${id}`,
          tokenHash: `hash-${id}`,
        },
      });
    }
    for (const [id, machineId] of [
      [laptopSessionId, laptopId],
      [desktopSessionId, desktopId],
    ]) {
      await prisma.db.agentSession.create({
        data: {
          id,
          organizationId,
          projectId,
          userId,
          machineId,
          title: `Billing work on ${machineId === laptopId ? 'laptop' : 'desktop'}`,
          sessionDate: new Date(),
        },
      });
    }
    await prisma.db.conversation.create({
      data: {
        id: conversationId,
        organizationId,
        projectId,
        initiatedBy: 'USER',
        status: 'STARTED',
        version: 1,
      },
    });

    await createRecord({
      id: ids.openOnBranch,
      sessionId: laptopSessionId,
      place: worktree,
      createdAt: '2026-11-01T10:00:00.000Z',
      file: 'src/invoice.ts',
    });
    await createRecord({
      id: ids.committedOnBranch,
      sessionId: laptopSessionId,
      place: worktree,
      createdAt: '2026-11-03T10:00:00.000Z',
      file: 'src/tax.ts',
    });
    await createRecord({
      id: ids.otherMachine,
      sessionId: desktopSessionId,
      place: { kind: 'MAIN_FOLDER', branch: 'main' },
      createdAt: '2026-10-01T10:00:00.000Z',
      file: 'src/desktop.ts',
    });
    await createRecord({
      id: ids.detached,
      sessionId: laptopSessionId,
      place: { kind: 'MAIN_FOLDER', branch: null },
      createdAt: '2026-10-02T10:00:00.000Z',
      file: 'src/detached.ts',
    });

    await createCommitSession(requests.lost, new Date(Date.now() - 3_600_000));
    await createCommitSession(requests.failed, new Date(Date.now() - 60_000));
    await createCommitSession(requests.done, new Date(Date.now() - 30_000));
    await createCommitSession(requests.running, new Date());

    await prisma.db.report.create({
      data: {
        organizationId,
        projectId,
        reportType: 'COMMIT',
        audience: 'PROJECT_VISIBLE',
        payload: {
          reportType: 'COMMIT',
          summary: 'Found an existing commit',
          files: ['src/tax.ts'],
          hashes: [
            {
              service: serviceId,
              hash: 'f'.repeat(40),
              branch: 'feature/billing',
              implementReportIds: [],
              requestId: requests.done,
              origin: 'existing',
              subject: 'Add tax rates',
              agentSessionIds: [laptopSessionId],
            },
          ],
        } satisfies CommitReportPayload,
      },
    });
    await prisma.db.report.create({
      data: {
        organizationId,
        projectId,
        reportType: 'COMMIT',
        audience: 'PROJECT_VISIBLE',
        payload: {
          reportType: 'COMMIT',
          summary: 'Linked an existing commit',
          files: ['src/tax.ts'],
          hashes: [
            {
              service: serviceId,
              hash: 'f'.repeat(40),
              branch: 'feature/billing',
              implementReportIds: [ids.committedOnBranch],
              requestId: requests.done,
              origin: 'existing',
              subject: 'Add tax rates',
              agentSessionIds: [laptopSessionId],
            },
          ],
        } satisfies CommitReportPayload,
      },
    });
    await postNotice({
      response: 'Commit request finished.',
      commitOutcome: {
        status: 'completed',
        requestId: requests.done,
        serviceId,
        leftUncommitted: [
          {
            kind: 'record',
            implementReportId: ids.openOnBranch,
            reason: 'The invoice change is half done.',
          },
        ],
      },
    });
    await postNotice({
      response: 'The commit agent stopped without finishing the request.',
      commitOutcome: {
        status: 'failed',
        requestId: requests.failed,
        serviceId,
      },
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await database?.close();
    if (previousDatabaseUrl === undefined) {
      delete process.env.PROJECT_DATABASE_URL;
    } else {
      process.env.PROJECT_DATABASE_URL = previousDatabaseUrl;
    }
  });

  it('counts pending records by recorded branch or worktree on the chosen machine', async () => {
    const laptop = await reports.listProjectChangeCommitPlaces(
      organizationId,
      projectId,
      laptopId,
    );
    expect(laptop.places).toEqual([
      {
        serviceId,
        serviceName: 'api',
        place: worktree,
        uncommittedRecordCount: 1,
        sessionCount: 1,
      },
    ]);

    const desktop = await reports.listProjectChangeCommitPlaces(
      organizationId,
      projectId,
      desktopId,
    );
    expect(desktop.places.map(({ place }) => place)).toEqual([
      { kind: 'MAIN_FOLDER', branch: 'main' },
    ]);
  });

  it("shows each request's commits, what was left, and whether it is running, done or failed", async () => {
    const { requests: listed } = await commitRequests.listRecent(
      organizationId,
      projectId,
      userId,
      10,
    );

    expect(listed.map(({ requestId, status }) => [requestId, status])).toEqual([
      [requests.running, 'running'],
      [requests.done, 'done'],
      [requests.failed, 'failed'],
      [requests.lost, 'failed'],
    ]);

    const older = await commitRequests.listRecent(
      organizationId,
      projectId,
      userId,
      1,
      requests.lost,
    );
    expect(older.requests.map(({ requestId }) => requestId)).toEqual([
      requests.lost,
    ]);

    const done = listed[1];
    expect(done?.unlinkedRecords).toEqual([]);
    expect(done?.commits).toEqual([
      expect.objectContaining({
        hash: 'f'.repeat(40),
        branch: 'feature/billing',
        origin: 'existing',
        subject: 'Add tax rates',
        implementReportIds: [ids.committedOnBranch],
        tasks: [],
        agentSessions: [
          { id: laptopSessionId, title: 'Billing work on laptop' },
        ],
      }),
    ]);
    expect(done?.leftUncommitted).toEqual([
      {
        kind: 'record',
        implementReportId: ids.openOnBranch,
        reason: 'The invoice change is half done.',
      },
    ]);
    expect(listed[2]?.reason).toBe(
      'The commit agent stopped without finishing the request.',
    );
    expect(listed[3]?.reason).toBeDefined();
    expect(listed[0]).toMatchObject({
      serviceName: 'api',
      place: worktree,
      machineId: laptopId,
      model: 'claude-opus-4-7',
      commits: [],
      leftUncommitted: [],
    });
  });

  it('lets the commit agent read records by place, committed state and time range', async () => {
    const open = await callGetChanges({
      serviceId,
      placeKind: 'WORKTREE',
      branch: 'feature/billing',
      worktreePath: '/repos/api/billing/',
      committed: false,
    });
    expect(open.records.map(({ id }) => id)).toEqual([ids.openOnBranch]);
    expect(open.records[0]?.places).toEqual([worktree]);

    const recent = await callGetChanges({
      createdAfter: '2026-11-02T00:00:00Z',
    });
    expect(recent.records).toEqual([
      expect.objectContaining({
        id: ids.committedOnBranch,
        commits: [
          expect.objectContaining({ hash: 'f'.repeat(40), origin: 'existing' }),
        ],
      }),
    ]);

    const older = await callGetChanges({
      createdBefore: '2026-11-01T00:00:00Z',
    });
    expect(older.records.map(({ id }) => id)).toEqual([
      ids.detached,
      ids.otherMachine,
    ]);

    const unknownBranch = await callGetChanges({
      placeKind: 'WORKTREE',
      branch: 'feature/other',
    });
    expect(unknownBranch.records).toEqual([]);
  });

  it('reads records marked committed without a link as committed everywhere', async () => {
    const [first, second] = [randomUUID(), randomUUID()];
    const sourceExecutionId = randomUUID();
    const cleared = new Set<string>([first, second]);
    for (const [id, file] of [
      [first, 'src/notes.ts'],
      [second, 'src/labels.ts'],
    ] as const) {
      await createRecord({
        id,
        sessionId: laptopSessionId,
        place: worktree,
        createdAt: '2026-11-04T10:00:00.000Z',
        file,
      });
    }
    const clear = (implementReportId: string) =>
      reports.create(organizationId, {
        reportType: 'COMMIT',
        audience: 'PROJECT_VISIBLE',
        projectId,
        sourceExecutionId,
        payload: {
          reportType: 'COMMIT',
          summary: 'Marked records committed',
          files: [],
          hashes: [],
          unlinked: {
            requestId: requests.running,
            implementReportIds: [implementReportId],
          },
        },
      });
    const saved = await clear(first);
    // A retry is one report; different records are not the same report.
    expect((await clear(first)).id).toBe(saved.id);
    expect((await clear(second)).id).not.toBe(saved.id);

    const uncommitted = await callGetChanges({ committed: false });
    expect(uncommitted.records.map(({ id }) => id)).not.toEqual(
      expect.arrayContaining([first]),
    );
    const committed = await reports.listProjectChanges(
      organizationId,
      projectId,
      { committed: true, limit: 50, offset: 0 },
    );
    expect(
      committed.records
        .filter(({ report }) => cleared.has(report.id))
        .map((record) => [record.committed, record.commits]),
    ).toEqual([
      [true, []],
      [true, []],
    ]);
    const laptop = await reports.listProjectChangeCommitPlaces(
      organizationId,
      projectId,
      laptopId,
    );
    expect(laptop.places[0]?.uncommittedRecordCount).toBe(1);

    const { requests: listed } = await commitRequests.listRecent(
      organizationId,
      projectId,
      userId,
      1,
      requests.running,
    );
    expect(
      listed[0]?.unlinkedRecords.map((record) => record.implementReportId),
    ).toEqual(expect.arrayContaining([first, second]));
  });
});
