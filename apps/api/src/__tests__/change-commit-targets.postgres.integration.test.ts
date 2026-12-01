import { randomUUID } from 'node:crypto';
import type {
  CommitReportPayload,
  ImplementReportEdit,
  ImplementReportPayload,
} from '@hey-hey/contracts/api/models';
import { ProjectReportsController } from '../controllers/report.controller';
import { PrismaService } from '../prisma/prisma.service';
import { EntityRegistryService } from '../services/entity-registry/entity-registry.service';
import { ReportService } from '../services/reports/report.service';
import { OrganizationId } from '../types';
import { createMockDomainEventPublisher } from '../utils/testUtils';
import {
  InMemoryPostgres,
  startInMemoryPostgres,
} from './helpers/in-memory-postgres';

// The bulk-commit preview and outcome reads run against the shipped migrations
// and real PostgreSQL, with populated, mixed-age change records.
jest.setTimeout(180_000);

const worktree = (branch: string, worktreePath: string) =>
  ({ kind: 'WORKTREE', branch, worktreePath }) as const;
const mainFolder = (branch: string | null) =>
  ({ kind: 'MAIN_FOLDER', branch }) as const;

const edit = (
  path: string,
  place?: ImplementReportEdit['place'],
): ImplementReportEdit => ({
  path,
  occurredAt: '2026-11-20T10:00:00.000Z',
  turnId: randomUUID(),
  beforeObjectId: null,
  afterObjectId: 'a'.repeat(40),
  beforeRanges: [],
  afterRanges: [{ startLine: 1, endLine: 2 }],
  approximate: true,
  versionsRecorded: true,
  ...(place ? { place } : {}),
});

describe('Changes page bulk commit reads', () => {
  const previousDatabaseUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID() as OrganizationId;
  const userId = randomUUID();
  const projectId = randomUUID();
  const apiServiceId = randomUUID();
  const webServiceId = randomUUID();
  const taskId = randomUUID();
  const taskSessionId = randomUUID();
  const conversationSessionId = randomUUID();
  const legacySessionId = randomUUID();
  const taskConversationId = randomUUID();
  const entityConversationId = randomUUID();
  const legacyConversationId = randomUUID();
  const featureXPath = '/repos/api/.worktrees/feature-x';
  let database: InMemoryPostgres | undefined;
  let prisma: PrismaService;
  let controller: ProjectReportsController;
  let minute = 0;
  const ids: Record<string, string> = {};

  const createImplement = async (
    name: string,
    sessionId: string,
    serviceId: string,
    payload: Pick<ImplementReportPayload, 'filesChanged'> &
      Partial<Pick<ImplementReportPayload, 'edits'>>,
  ) => {
    const report = await prisma.db.report.create({
      data: {
        organizationId,
        projectId,
        audience: 'PROJECT_VISIBLE',
        reportType: 'IMPLEMENT',
        payload: {
          reportType: 'IMPLEMENT',
          summary: name,
          ...payload,
        } satisfies ImplementReportPayload,
        createdAt: new Date(Date.UTC(2026, 10, 20, 9, minute++)),
        reportEntities: {
          create: [
            {
              entityType: 'AGENT_SESSION',
              entityId: sessionId,
              relation: 'CONTEXT',
            },
            { entityType: 'SERVICE', entityId: serviceId, relation: 'CONTEXT' },
            ...(sessionId === taskSessionId
              ? [
                  {
                    entityType: 'TASK' as const,
                    entityId: taskId,
                    relation: 'PRIMARY' as const,
                  },
                ]
              : []),
          ],
        },
      },
    });
    ids[name] = report.id;
  };

  const createCommit = async (
    service: string,
    hash: string,
    implementReportIds: string[],
    createdAt: Date,
    requestId?: string,
  ) =>
    prisma.db.report.create({
      data: {
        organizationId,
        projectId,
        audience: 'PROJECT_VISIBLE',
        reportType: 'COMMIT',
        payload: {
          reportType: 'COMMIT',
          summary: 'feat: commit',
          files: [],
          hashes: [
            {
              service,
              hash,
              branch: 'feature-x',
              implementReportIds,
              ...(requestId ? { requestId } : {}),
            },
          ],
        } satisfies CommitReportPayload,
        createdAt,
      },
    });

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    controller = new ProjectReportsController(
      new ReportService(
        prisma,
        createMockDomainEventPublisher(),
        new EntityRegistryService(prisma),
      ),
    );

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
      data: {
        id: projectId,
        organizationId,
        name: 'Bulk commit',
        members: { create: { userId, role: 'MEMBER' } },
      },
    });
    await prisma.db.service.createMany({
      data: [
        { id: apiServiceId, name: 'api', organizationId, projectId },
        { id: webServiceId, name: 'web', organizationId, projectId },
      ],
    });
    await prisma.db.task.create({
      data: {
        id: taskId,
        name: 'Add billing export',
        organizationId,
        projectId,
      },
    });
    await prisma.db.conversation.createMany({
      data: [
        {
          id: taskConversationId,
          organizationId,
          projectId,
          initiatedBy: 'USER',
        },
        {
          id: entityConversationId,
          organizationId,
          projectId,
          initiatedBy: 'USER',
        },
        {
          id: legacyConversationId,
          organizationId,
          projectId,
          initiatedBy: 'USER',
          title: 'Tidy logging',
        },
      ],
    });
    await prisma.db.agentSession.create({
      data: {
        id: taskSessionId,
        organizationId,
        projectId,
        userId,
        title: 'Session title, not the task name',
        sessionDate: new Date(),
        type: 'CODING',
        entityType: 'TASK',
        entityId: taskId,
        conversationId: taskConversationId,
        provider: 'claude',
        providerAgentSessionId: 'provider-run-1',
        serviceRelations: {
          create: [
            {
              serviceId: apiServiceId,
              placeKind: 'WORKTREE',
              placeBranch: 'feature-x',
              placeWorktreePath: featureXPath,
              placeRecordedAt: new Date(),
            },
            {
              serviceId: webServiceId,
              placeKind: 'MAIN_FOLDER',
              placeBranch: 'dev',
              placeRecordedAt: new Date(),
            },
          ],
        },
      },
    });
    await prisma.db.agentSession.create({
      data: {
        id: conversationSessionId,
        organizationId,
        projectId,
        userId,
        title: 'Entity Conversation',
        sessionDate: new Date(),
        type: 'ENTITY_CONVERSATION',
        conversationId: entityConversationId,
        serviceRelations: { create: [{ serviceId: apiServiceId }] },
      },
    });
    await prisma.db.agentSession.create({
      data: {
        id: legacySessionId,
        organizationId,
        projectId,
        userId,
        title: 'Legacy',
        sessionDate: new Date(),
        type: 'ENTITY_CONVERSATION',
        conversationId: legacyConversationId,
        serviceRelations: { create: [{ serviceId: apiServiceId }] },
      },
    });

    const featureX = worktree('feature-x', featureXPath);
    // Task session, api: two pending records on feature-x sharing a file, one committed.
    await createImplement('task-api-1', taskSessionId, apiServiceId, {
      filesChanged: ['src/a.ts', 'src/b.ts'],
      edits: [edit('src/a.ts', featureX), edit('src/b.ts', featureX)],
    });
    await createImplement('task-api-2', taskSessionId, apiServiceId, {
      filesChanged: ['src/b.ts', 'src/c.ts'],
      edits: [edit('src/b.ts', featureX), edit('src/c.ts', featureX)],
    });
    await createImplement('task-api-committed', taskSessionId, apiServiceId, {
      filesChanged: ['src/old.ts'],
      edits: [edit('src/old.ts', featureX)],
    });
    await createCommit(
      apiServiceId,
      'abc1234',
      [ids['task-api-committed']!],
      new Date(Date.UTC(2026, 10, 20, 8)),
    );
    // Task session, web: main folder on dev.
    await createImplement('task-web', taskSessionId, webServiceId, {
      filesChanged: ['web/page.tsx'],
      edits: [edit('web/page.tsx', mainFolder('dev'))],
    });
    // Entity Conversation: one record whose edits span feature-x and dev.
    await createImplement(
      'conversation-mixed',
      conversationSessionId,
      apiServiceId,
      {
        filesChanged: ['src/d.ts', 'src/e.ts'],
        edits: [
          edit('src/d.ts', featureX),
          edit('src/e.ts', mainFolder('dev')),
        ],
      },
    );
    // Legacy conversation: one record written before edits had places.
    await createImplement('legacy-unknown', legacySessionId, apiServiceId, {
      filesChanged: ['src/legacy.ts'],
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

  const listTargets = (query: { committed?: string; placeKey?: string } = {}) =>
    controller.listProjectChangeCommitTargets(
      organizationId,
      projectId,
      undefined,
      undefined,
      undefined,
      undefined,
      query.committed,
      query.placeKey,
    );

  it('lists every uncommitted session and Service with its whole pending set', async () => {
    const { targets, hasMore } = await listTargets();

    expect(hasMore).toBe(false);
    const byKey = new Map(
      targets.map((target) => [
        `${target.agentSessionId}:${target.serviceId}`,
        target,
      ]),
    );
    expect(byKey.size).toBe(4);

    const taskApi = byKey.get(`${taskSessionId}:${apiServiceId}`);
    expect(taskApi).toMatchObject({
      subject: 'TASK',
      title: 'Add billing export',
      serviceName: 'api',
      provider: 'claude',
      providerRunId: 'provider-run-1',
      conversationId: taskConversationId,
      fileCount: 3,
      pendingPlace: {
        status: 'recorded',
        place: worktree('feature-x', featureXPath),
      },
      activePlace: worktree('feature-x', featureXPath),
    });
    expect([...taskApi!.implementReportIds].sort()).toEqual(
      [ids['task-api-1'], ids['task-api-2']].sort(),
    );

    expect(byKey.get(`${taskSessionId}:${webServiceId}`)).toMatchObject({
      fileCount: 1,
      pendingPlace: { status: 'recorded', place: mainFolder('dev') },
      activePlace: mainFolder('dev'),
    });
    expect(byKey.get(`${conversationSessionId}:${apiServiceId}`)).toMatchObject(
      {
        subject: 'CONVERSATION',
        title: null,
        machineId: null,
        pendingPlace: { status: 'mixed' },
        activePlace: null,
      },
    );
    expect(byKey.get(`${legacySessionId}:${apiServiceId}`)).toMatchObject({
      subject: 'CONVERSATION',
      title: 'Tidy logging',
      pendingPlace: { status: 'unknown' },
    });
  });

  it('keeps a place-matched record whole, so its off-place edits make the pair mixed', async () => {
    const { places } = await controller.listProjectChangePlaces(
      organizationId,
      projectId,
    );
    const dev = places.find((place) => place.branch === 'dev');
    expect(dev).toBeDefined();

    const { targets } = await listTargets({ placeKey: dev!.key });

    expect(
      targets.map((target) => [target.agentSessionId, target.serviceId]).sort(),
    ).toEqual(
      [
        [conversationSessionId, apiServiceId],
        [taskSessionId, webServiceId],
      ].sort(),
    );
    expect(
      targets.find((target) => target.agentSessionId === conversationSessionId)
        ?.pendingPlace,
    ).toEqual({ status: 'mixed' });
  });

  it('returns no targets when only committed records match', async () => {
    await expect(listTargets({ committed: 'true' })).resolves.toEqual({
      targets: [],
      hasMore: false,
    });
  });

  it('reports a request as pending, then committed only by the COMMIT hash stamped with its request id', async () => {
    const requestId = randomUUID();
    const read = (serviceId: string) =>
      controller.getProjectChangeCommitOutcome(
        organizationId,
        projectId,
        taskSessionId,
        serviceId,
        requestId,
      );

    await expect(read(apiServiceId)).resolves.toEqual({ status: 'pending' });

    // A commit for the same session and Service from a neighbouring request,
    // made after this request was sent, must not answer it.
    await createCommit(
      apiServiceId,
      'abc0000',
      [ids['task-api-1']!],
      new Date(Date.UTC(2026, 10, 21, 10, 1)),
      randomUUID(),
    );
    await expect(read(apiServiceId)).resolves.toEqual({ status: 'pending' });

    await createCommit(
      apiServiceId,
      'def5678',
      [ids['task-api-1']!, ids['task-api-2']!],
      new Date(Date.UTC(2026, 10, 21, 10, 5)),
      requestId,
    );

    await expect(read(apiServiceId)).resolves.toEqual({
      status: 'committed',
      hash: 'def5678',
      branch: 'feature-x',
    });
    // The other Service of the same session is still waiting.
    await expect(read(webServiceId)).resolves.toEqual({ status: 'pending' });
  });

  it('reports skipped, changed or failed only from the notice for its request and Service', async () => {
    const requestId = randomUUID();
    const postNotice = (
      response: string,
      commitOutcome: { status: string; requestId: string; serviceId: string },
    ) =>
      prisma.db.message.create({
        data: {
          conversationId: legacyConversationId,
          projectId,
          type: 'SYSTEM',
          userId: 'system',
          data: {
            type: 'AGENT',
            response,
            presentation: 'notice',
            noticeSeverity: 'warning',
            commitOutcome,
          },
        },
      });
    const read = (serviceId: string) =>
      controller.getProjectChangeCommitOutcome(
        organizationId,
        projectId,
        legacySessionId,
        serviceId,
        requestId,
      );

    // A failure for another Service of the same request lands on that row only.
    await postNotice('The web commit failed.', {
      status: 'failed',
      requestId,
      serviceId: webServiceId,
    });
    // A notice from a neighbouring request is never read as this one.
    await postNotice('Nothing is left to commit for this Service.', {
      status: 'skipped',
      requestId: randomUUID(),
      serviceId: apiServiceId,
    });
    await expect(read(apiServiceId)).resolves.toEqual({ status: 'pending' });

    await postNotice('Changes were made since you confirmed.', {
      status: 'changed',
      requestId,
      serviceId: apiServiceId,
    });

    await expect(read(apiServiceId)).resolves.toEqual({
      status: 'changed',
      reason: 'Changes were made since you confirmed.',
    });
    await expect(read(webServiceId)).resolves.toEqual({
      status: 'failed',
      reason: 'The web commit failed.',
    });
  });

  it('rejects a session outside the project', async () => {
    await expect(
      controller.getProjectChangeCommitOutcome(
        organizationId,
        projectId,
        randomUUID(),
        apiServiceId,
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 404 });
  });
});
