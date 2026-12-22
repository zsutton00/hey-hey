import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import type { Socket } from 'socket.io';
import type {
  TaskMonitorStateProjection,
  WebSocketWorkItemExecutionStateChangedEvent,
  WorkItemExecutionStateBatchItemDto,
  WorkItemExecutionStateObservation,
} from '@hey-hey/contracts/api/models';
import {
  InMemoryPostgres,
  startInMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import { ProjectAccessService } from '../../../auth/services/project-access.service';
import { WorkItemExecutionStateController } from '../../../controllers/work-item-execution-state.controller';
import { DomainEventPublisher } from '../../../core/events/domain-event-publisher';
import { InMemoryMessageBus } from '../../../core/events/in-memory-message-bus.service';
import { OutboxPublisher } from '../../../core/events/outbox-publisher.service';
import { OutboxStore } from '../../outbox-store.service';
import type { ClientConnection } from '../../../core/events/types/event.types';
import { MachinePresenceService } from '../../../core/websockets/machine-presence.service';
import { WebsocketGateway } from '../../../core/websockets/websocket.gateway';
import { PrismaService } from '../../../prisma/prisma.service';
import { MachineId, OrganizationId, ProjectId, UserId } from '../../../types';
import { decideTaskMonitorPublication } from '../task-monitor-publication-policy';
import { WorkItemExecutionStateDelivery } from '../work-item-execution-state.delivery';
import { WorkItemExecutionStateRegistry } from '../work-item-execution-state.registry';
import { WorkItemExecutionStateService } from '../work-item-execution-state.service';

// The real receiver, Task Monitor publication policy, retention, ordering,
// freshness, outbox notification, fan-out and read paths against a real
// PostgreSQL engine with the shipped migrations. Only the socket transport,
// the bus transport and Redis are replaced, at the system boundary. Payloads
// are the projections the real CLI Task Monitor owner publishes; the CLI
// suite fails if they drift from `taskMonitorStateProjection`.
jest.setTimeout(180_000);

const projections = JSON.parse(
  readFileSync(
    join(__dirname, 'fixtures/task-monitor-state-projections.json'),
    'utf8',
  ),
) as Record<
  'running' | 'paused' | 'failed' | 'completed',
  TaskMonitorStateProjection
>;

/** The Redis commands machine presence uses, over process memory. */
class FakeRedis {
  readonly keys = new Map<string, unknown>();
  failing = false;
  /** Keys whose individual EXISTS command fails inside a pipeline. */
  failingKeys = new Set<string>();
  pipelineExecutions = 0;

  private guard(): void {
    if (this.failing) {
      throw new Error('redis unavailable');
    }
  }

  async set(key: string, value: string): Promise<void> {
    this.guard();
    this.keys.set(key, value);
  }

  async get(key: string): Promise<unknown> {
    this.guard();
    return this.keys.get(key) ?? null;
  }

  async exists(key: string): Promise<number> {
    this.guard();
    return this.keys.has(key) ? 1 : 0;
  }

  pipeline() {
    const commands: string[] = [];
    const pipeline = {
      exists: (key: string) => {
        commands.push(key);

        return pipeline;
      },
      exec: async (): Promise<Array<[Error | null, number]>> => {
        this.guard();
        this.pipelineExecutions += 1;

        return commands.map((key) =>
          this.failingKeys.has(key)
            ? [new Error(`command failed: ${key.length}`), 0]
            : [null, this.keys.has(key) ? 1 : 0],
        );
      },
    };

    return pipeline;
  }

  async del(key: string): Promise<void> {
    this.guard();
    this.keys.delete(key);
  }

  async sadd(): Promise<void> {
    this.guard();
  }

  async srem(): Promise<void> {
    this.guard();
  }

  async hgetall(): Promise<Record<string, string>> {
    this.guard();
    return {};
  }
}

interface Owner {
  userId: UserId;
  machineId: MachineId;
  socket: Socket;
}

describe('Work item execution state with a real database', () => {
  const previousDatabaseUrl = process.env.PROJECT_DATABASE_URL;
  let database: InMemoryPostgres;
  let prisma: PrismaService;
  let redis: FakeRedis;
  let presence: MachinePresenceService;
  let registry: WorkItemExecutionStateRegistry;
  let service: WorkItemExecutionStateService;
  let gateway: WebsocketGateway;
  let controller: WorkItemExecutionStateController;
  let connections: Map<string, ClientConnection>;
  let roomEvents: Array<{
    room: string;
    name: string;
    event: WebSocketWorkItemExecutionStateChangedEvent;
  }>;
  let warn: jest.SpyInstance;
  let outbox: OutboxPublisher;
  /** Items whose admitted Start evidence the report helper must not seed. */
  let withoutAdmission: Set<string>;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await database.close();
    process.env.PROJECT_DATABASE_URL = previousDatabaseUrl;
  });

  beforeEach(async () => {
    // Earlier tests' notifications must not reach this test's sockets.
    await prisma.outboxEvent.updateMany({ data: { status: 'PUBLISHED' } });
    redis = new FakeRedis();
    presence = new MachinePresenceService({ getClient: () => redis } as never);
    registry = new WorkItemExecutionStateRegistry();
    registry.registerPublicationPolicy(
      'TASK_MONITOR',
      decideTaskMonitorPublication,
    );
    const bus = new InMemoryMessageBus();
    outbox = new OutboxPublisher(
      prisma,
      bus,
      { get: () => undefined } as never,
      {
        setOutboxLagSeconds: jest.fn(),
        recordOutboxProcessed: jest.fn(),
        recordOutboxFailed: jest.fn(),
      } as never,
    );
    service = new WorkItemExecutionStateService(
      prisma,
      new ProjectAccessService(prisma),
      presence,
      registry,
      new WorkItemExecutionStateDelivery(
        prisma,
        new DomainEventPublisher(new OutboxStore(prisma)),
        bus,
      ),
    );
    withoutAdmission = new Set();
    controller = new WorkItemExecutionStateController(service);
    connections = new Map();
    roomEvents = [];
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

    const connectionManager = {
      getConnection: (id: string) => connections.get(id),
      getAllConnections: () => [...connections.values()],
      removeConnection: (id: string) => connections.delete(id),
    };
    gateway = new WebsocketGateway(
      { registerRevalidation: jest.fn() } as never,
      connectionManager as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { clearRuntimeCurrentState: jest.fn().mockResolvedValue(0) } as never,
      presence,
      {} as never,
      { register: jest.fn(), unregister: jest.fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      service,
    );
    Object.assign(gateway, {
      server: {
        to: (room: string) => ({
          emit: (
            name: string,
            event: WebSocketWorkItemExecutionStateChangedEvent,
          ) => roomEvents.push({ room, name, event }),
        }),
      },
    });
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    gateway.afterInit();
    jest.useRealTimers();
  });

  afterEach(() => {
    warn.mockRestore();
  });

  const seedProject = async () => {
    const organizationId = randomUUID() as OrganizationId;
    const projectId = randomUUID() as ProjectId;
    await prisma.db.organization.create({
      data: { id: organizationId, name: 'Org', slug: `o-${organizationId}` },
    });
    await prisma.db.project.create({
      data: { id: projectId, name: 'Project', organizationId },
    });

    return { organizationId, projectId };
  };

  /** A project member with a paired machine on an authenticated CLI socket. */
  const seedOwner = async (scope: {
    organizationId: OrganizationId;
    projectId: ProjectId;
  }): Promise<Owner> => {
    const userId = randomUUID() as UserId;
    const machineId = randomUUID() as MachineId;
    await prisma.db.user.create({
      data: {
        id: userId,
        email: `owner-${userId}@example.test`,
        name: 'Owner',
        passwordHash: 'unused',
        memberships: { create: { organizationId: scope.organizationId } },
      },
    });
    await prisma.db.projectMember.create({
      data: { projectId: scope.projectId, userId },
    });
    await prisma.db.machine.create({
      data: {
        id: machineId,
        userId,
        organizationId: scope.organizationId,
        name: 'Laptop',
        publicKey: `key-${machineId}`,
        tokenHash: `hash-${machineId}`,
      },
    });

    return { userId, machineId, socket: connect(userId, machineId) };
  };

  const connect = (userId: UserId, machineId: MachineId): Socket => {
    const id = randomUUID();
    connections.set(id, {
      id,
      userId,
      machineId,
      clientType: 'cli',
      organizationIds: [],
      projectIds: [],
      conversationIds: [],
      initiativeIds: [],
      designDocIds: [],
      agentSessionIds: [],
      taskMonitorIds: [],
      connectedAt: new Date(),
      lastActivity: new Date(),
    });
    void presence.setPresence(machineId, userId);
    void presence.setCurrentConnection(machineId, id);

    return { id, disconnect: jest.fn() } as unknown as Socket;
  };

  const seedWorkItem = async (
    scope: { organizationId: OrganizationId; projectId: ProjectId },
    type = 'TASK_MONITOR',
  ): Promise<string> => {
    const task = await prisma.db.task.create({
      data: { name: 'Nightly monitor', type, ...scope },
    });

    return task.id;
  };

  /**
   * The durable evidence a Start admitted for a machine leaves behind: a
   * controller-authorized monitor command addressed to that machine.
   */
  const admitStart = async (
    owner: Owner,
    workItemId: string,
    expiresAt = new Date(Date.now() + 60_000),
  ): Promise<void> => {
    const monitor = await prisma.db.task.findUniqueOrThrow({
      where: { id: workItemId },
      select: { organizationId: true, projectId: true },
    });
    await prisma.db.monitorCommand.create({
      data: {
        requestId: randomUUID(),
        authorizationId: randomUUID(),
        organizationId: monitor.organizationId,
        projectId: monitor.projectId,
        monitorId: workItemId,
        userId: owner.userId,
        machineId: owner.machineId,
        body: { kind: 'TASK_MONITOR_COMMAND', command: { cause: 'START' } },
        expiresAt,
      },
    });
  };

  /** Publish pending notifications and let every instance deliver them. */
  const flushDelivery = async (): Promise<void> => {
    for (let pass = 0; pass < 10; pass += 1) {
      await outbox['processOutboxEvents']();
      const pending = await prisma.outboxEvent.count({
        where: { status: { not: 'PUBLISHED' } },
      });
      if (pending === 0) {
        break;
      }
    }
    // Each delivery reads the retained record before emitting it.
    await new Promise((resolve) => setTimeout(resolve, 100));
  };

  const report = async (
    owner: Owner,
    workItemId: string,
    sourceRevision: number,
    projection: TaskMonitorStateProjection,
    overrides: Partial<WorkItemExecutionStateObservation> = {},
  ) => {
    // Unless a test is about ownership, the reporting machine is the one the
    // monitor's Start was admitted for.
    const reported = await prisma.db.task.findUnique({
      where: { id: workItemId },
    });
    const hasEvidence = await prisma.db.monitorCommand.count({
      where: { monitorId: workItemId },
    });
    if (reported && !hasEvidence && !withoutAdmission.has(workItemId)) {
      await admitStart(owner, workItemId);
    }

    const observation: WorkItemExecutionStateObservation = {
      workItemId,
      machineId: owner.machineId,
      sourceRevision,
      state: { type: 'TASK_MONITOR', projection },
      ...overrides,
    };
    const receipt = await gateway.handleWorkItemExecutionStateObserved(
      owner.socket,
      observation,
    );
    await flushDelivery();

    return receipt;
  };

  const read = async (
    scope: { organizationId: OrganizationId; projectId: ProjectId },
    workItemId: string,
  ): Promise<WorkItemExecutionStateBatchItemDto> => {
    const response = await controller.batchReadExecutionState(
      scope.projectId,
      scope.organizationId,
      { workItemIds: [workItemId] },
    );

    const [item] = response.items;
    if (!item) {
      throw new Error('Batch read returned no result for the requested item');
    }

    return item;
  };

  const retained = async (
    scope: { organizationId: OrganizationId; projectId: ProjectId },
    workItemId: string,
  ) => {
    const item = await read(scope, workItemId);
    if (item.result !== 'RETAINED') {
      throw new Error(`Expected retained state, got ${item.result}`);
    }

    return item.executionState;
  };

  const rejectionCodes = (): unknown[] =>
    warn.mock.calls
      .map(([, detail]) => (detail as { code?: string } | undefined)?.code)
      .filter(Boolean);

  it('keeps one row per work item, replaced in place by newer reports from its owner', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);

    expect(await read(scope, workItemId)).toEqual({
      result: 'MISSING',
      workItemId,
    });

    await report(owner, workItemId, 3, projections.running);
    const first = await retained(scope, workItemId);
    expect(first).toMatchObject({
      workItemId,
      revision: 1,
      ownerMachineId: owner.machineId,
      state: { type: 'TASK_MONITOR', projection: projections.running },
      freshness: { status: 'CURRENT' },
    });

    await report(owner, workItemId, 4, projections.failed);
    const second = await retained(scope, workItemId);
    expect(second.revision).toBe(2);
    expect(second.state.projection).toEqual(projections.failed);
    expect(
      await prisma.db.workItemExecutionState.count({ where: { workItemId } }),
    ).toBe(1);

    // Ordinary work-item status is a separate concept and is left alone.
    const task = await prisma.db.task.findUniqueOrThrow({
      where: { id: workItemId },
    });
    expect(task.status).toBe('BACKLOG');

    // Every accepted change reaches the project room, complete, and nowhere else.
    expect(roomEvents.map(({ room, name }) => ({ room, name }))).toEqual([
      {
        room: `project:${scope.projectId}`,
        name: 'work_item.execution_state_changed',
      },
      {
        room: `project:${scope.projectId}`,
        name: 'work_item.execution_state_changed',
      },
    ]);
    expect(roomEvents[1]?.event).toMatchObject({
      organizationId: scope.organizationId,
      projectId: scope.projectId,
      executionState: second,
    });
  });

  it('ignores duplicate and older reports so state cannot regress', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    await report(owner, workItemId, 5, projections.failed);
    const accepted = await retained(scope, workItemId);
    roomEvents.length = 0;

    await report(owner, workItemId, 5, projections.failed);
    // Delayed reports from the connection the owner has since replaced.
    connect(owner.userId, owner.machineId);
    await report(owner, workItemId, 5, projections.running);
    await report(owner, workItemId, 2, projections.completed);

    expect(await retained(scope, workItemId)).toEqual(accepted);
    expect(roomEvents).toEqual([]);
    expect(rejectionCodes()).toEqual(['NOT_CURRENT_CONNECTION', 'STALE']);
  });

  it('takes a fuller report of the same revision only from the current connection', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    // What a CLI sends a platform that does not list the wait, then what it sends after an upgrade.
    const older = projections.running;
    const full: TaskMonitorStateProjection = {
      ...older,
      availableActions: [
        ...older.availableActions,
        { kind: 'USAGE_LIMIT_CONTINUATION', command: 'RESUME' },
      ],
      usageLimitWait: {
        status: 'WAITING',
        provider: 'claude',
        taskId: randomUUID(),
        agentSessionId: randomUUID(),
        stoppedAt: '2026-12-21T10:00:00.000Z',
        continueAt: '2026-12-28T10:00:00.000Z',
      },
    };
    await report(owner, workItemId, 7, older);
    const reconnected = {
      ...owner,
      socket: connect(owner.userId, owner.machineId),
    };
    roomEvents.length = 0;

    await expect(
      report(reconnected, workItemId, 7, full),
    ).resolves.toMatchObject({ outcome: 'ACCEPTED', revision: 2 });
    const upgraded = await retained(scope, workItemId);
    expect(upgraded.state.projection).toEqual(full);
    expect(roomEvents[0]?.event.executionState).toEqual(upgraded);

    // A true repeat, then the older form arriving late from the first connection.
    await expect(
      report(reconnected, workItemId, 7, full),
    ).resolves.toMatchObject({ outcome: 'DUPLICATE' });
    await expect(report(owner, workItemId, 7, older)).resolves.toMatchObject({
      outcome: 'DUPLICATE',
    });
    expect(await retained(scope, workItemId)).toEqual(upgraded);

    // Without proof of the current connection the retained state stands.
    redis.failing = true;
    await report(reconnected, workItemId, 7, older);
    redis.failing = false;
    expect((await retained(scope, workItemId)).state.projection).toEqual(full);
    expect(rejectionCodes()).toEqual([
      'NOT_CURRENT_CONNECTION',
      'CURRENT_CONNECTION_UNREADABLE',
    ]);
  });

  it('lets exactly one of two simultaneous reports become the latest state', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);

    await Promise.all([
      report(owner, workItemId, 8, projections.paused),
      report(owner, workItemId, 9, projections.completed),
      report(owner, workItemId, 8, projections.running),
    ]);

    const latest = await retained(scope, workItemId);
    expect(latest.state.projection).toEqual(projections.completed);
    expect(
      await prisma.db.workItemExecutionState.count({ where: { workItemId } }),
    ).toBe(1);
    const row = await prisma.db.workItemExecutionState.findUniqueOrThrow({
      where: { workItemId },
    });
    expect(Number(row.sourceRevision)).toBe(9);
  });

  it('rejects another machine, and gives a confirmed new owner its own sequence that the former owner cannot reclaim', async () => {
    const scope = await seedProject();
    const first = await seedOwner(scope);
    const second = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    await report(first, workItemId, 40, projections.failed);

    expect(await report(second, workItemId, 41, projections.running)).toEqual({
      workItemId,
      sourceRevision: 41,
      outcome: 'REJECTED',
      code: 'OWNER_MISMATCH',
    });
    expect((await retained(scope, workItemId)).ownerMachineId).toBe(
      first.machineId,
    );

    // The monitor's only admitted evidence now names the second machine (the
    // first machine's row predates it), so the second machine is the owner.
    await prisma.db.monitorCommand.updateMany({
      where: { monitorId: workItemId },
      data: { machineId: second.machineId },
    });
    // Its sequence is its own: a revision far below the former owner's wins.
    await report(second, workItemId, 1, projections.running);
    const takenOver = await retained(scope, workItemId);
    expect(takenOver).toMatchObject({
      ownerMachineId: second.machineId,
      revision: 2,
      state: { projection: projections.running },
    });

    // A delayed report from the former owner cannot reclaim the record.
    warn.mockClear();
    await report(first, workItemId, 99, projections.completed);
    expect(await retained(scope, workItemId)).toEqual(takenOver);
    expect(rejectionCodes()).toEqual(['OWNER_MISMATCH']);
  });

  it('accepts only the machine its admitted commands name, from the first report on', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const other = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    withoutAdmission.add(workItemId);

    // No admitted command: nobody can claim the monitor by reporting first.
    expect(
      await report(other, workItemId, 1, projections.running),
    ).toMatchObject({ outcome: 'REJECTED', code: 'OWNER_UNAVAILABLE' });
    // An unadmitted (authority-reducing) command is not ownership evidence.
    await prisma.db.monitorCommand.create({
      data: {
        requestId: randomUUID(),
        organizationId: scope.organizationId,
        projectId: scope.projectId,
        monitorId: workItemId,
        userId: other.userId,
        machineId: other.machineId,
        body: { kind: 'TASK_MONITOR_COMMAND', command: { cause: 'PAUSE' } },
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    expect(
      await report(other, workItemId, 1, projections.running),
    ).toMatchObject({ outcome: 'REJECTED', code: 'OWNER_UNAVAILABLE' });
    expect(await read(scope, workItemId)).toEqual({
      result: 'MISSING',
      workItemId,
    });

    // Admission evidence whose execution grant has long expired still
    // establishes who reports, so a stopped or failed monitor stays reportable.
    await admitStart(owner, workItemId, new Date(Date.now() - 86_400_000));
    expect(
      await report(other, workItemId, 1, projections.running),
    ).toMatchObject({ outcome: 'REJECTED', code: 'OWNER_MISMATCH' });
    expect(
      await report(owner, workItemId, 1, projections.failed),
    ).toMatchObject({ outcome: 'ACCEPTED', revision: 1 });
    expect(await report(owner, workItemId, 1, projections.failed)).toEqual({
      workItemId,
      sourceRevision: 1,
      outcome: 'DUPLICATE',
    });
    expect(
      await report(owner, workItemId, 0, projections.running),
    ).toMatchObject({ outcome: 'REJECTED', code: 'STALE' });
  });

  it('refuses every machine while admitted commands name more than one', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const other = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    await report(owner, workItemId, 3, projections.failed);
    const known = await retained(scope, workItemId);

    await admitStart(other, workItemId);

    for (const reporter of [owner, other]) {
      expect(
        await report(reporter, workItemId, 50, projections.completed),
      ).toMatchObject({ outcome: 'REJECTED', code: 'OWNER_CONFLICT' });
    }
    // The last accepted report stands, failure included; nobody took over.
    expect(await retained(scope, workItemId)).toEqual(known);
  });

  it('serializes concurrent reports from separate connections against an owner change', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const other = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    await report(owner, workItemId, 1, projections.running);

    const contenders = Array.from({ length: 6 }, (_, index) =>
      service.observe(
        index % 2 === 0
          ? {
              userId: owner.userId,
              machineId: owner.machineId,
              connectionId: owner.socket.id,
            }
          : {
              userId: other.userId,
              machineId: other.machineId,
              connectionId: other.socket.id,
            },
        {
          workItemId,
          machineId: index % 2 === 0 ? owner.machineId : other.machineId,
          sourceRevision: 10 + index,
          state: {
            type: 'TASK_MONITOR',
            projection:
              index === 4 ? projections.completed : projections.paused,
          },
        },
      ),
    );
    const receipts = await Promise.all(contenders);

    expect(
      receipts.filter(({ code }) => code === 'OWNER_MISMATCH'),
    ).toHaveLength(3);
    const latest = await retained(scope, workItemId);
    expect(latest.ownerMachineId).toBe(owner.machineId);
    const row = await prisma.db.workItemExecutionState.findUniqueOrThrow({
      where: { workItemId },
    });
    expect(Number(row.sourceRevision)).toBe(14);
    expect(latest.state.projection).toEqual(projections.completed);
  });

  it('shows the last report as last-known when the owner disconnects and current again after it replays', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    await report(owner, workItemId, 6, projections.failed);
    roomEvents.length = 0;

    await gateway.handleDisconnect(owner.socket);
    await flushDelivery();

    const offline = await retained(scope, workItemId);
    expect(offline.freshness.status).toBe('LAST_KNOWN');
    expect(offline.revision).toBe(2);
    // Going offline neither clears the known failure nor asserts health.
    expect(offline.state.projection).toEqual(projections.failed);
    expect(roomEvents).toHaveLength(1);
    expect(roomEvents[0]?.event.executionState).toEqual(offline);

    // The owner reconnects and replays its committed state, revision unchanged.
    const reconnected = {
      ...owner,
      socket: connect(owner.userId, owner.machineId),
    };
    await report(reconnected, workItemId, 6, projections.failed);

    const online = await retained(scope, workItemId);
    expect(online.freshness.status).toBe('CURRENT');
    expect(online.revision).toBe(3);
    expect(online.state.projection).toEqual(projections.failed);
    expect(online.acceptedAt).toBe(offline.acceptedAt);
  });

  it('keeps a running report current while the machine still has another connection', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    const secondSocket = connect(owner.userId, owner.machineId);
    await report(owner, workItemId, 1, projections.running);

    await gateway.handleDisconnect(owner.socket);
    await presence.setPresence(owner.machineId, owner.userId);
    expect((await retained(scope, workItemId)).freshness.status).toBe(
      'CURRENT',
    );

    await gateway.handleDisconnect(secondSocket);
    const offline = await retained(scope, workItemId);
    expect(offline.freshness.status).toBe('LAST_KNOWN');
    expect(offline.state.projection.execution.lifecycle).toBe('RUNNING');
  });

  it('marks state last-known on credential revocation and refuses the revoked machine', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    await report(owner, workItemId, 2, projections.failed);

    await prisma.db.machine.update({
      where: { id: owner.machineId },
      data: { revokedAt: new Date() },
    });
    await gateway.handleAuthRevoked(owner.socket);

    const revoked = await retained(scope, workItemId);
    expect(revoked.freshness.status).toBe('LAST_KNOWN');
    expect(revoked.state.projection).toEqual(projections.failed);

    const stillOpen = {
      ...owner,
      socket: connect(owner.userId, owner.machineId),
    };
    await report(stillOpen, workItemId, 3, projections.completed);
    expect((await retained(scope, workItemId)).state.projection).toEqual(
      projections.failed,
    );
    expect(rejectionCodes()).toEqual(['MACHINE_REVOKED']);
  });

  it('qualifies reads as last-known when presence is missing or unavailable, without writing', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    await report(owner, workItemId, 7, projections.failed);
    const stored = await prisma.db.workItemExecutionState.findUniqueOrThrow({
      where: { workItemId },
    });
    roomEvents.length = 0;

    // Redis is unreachable: presence cannot be confirmed.
    redis.failing = true;
    const unreachable = await retained(scope, workItemId);
    expect(unreachable.freshness.status).toBe('LAST_KNOWN');
    expect(unreachable.state.projection).toEqual(projections.failed);

    // Redis comes back empty: repeated reads agree and keep the recorded times.
    redis.failing = false;
    redis.keys.clear();
    const first = await retained(scope, workItemId);
    const second = await retained(scope, workItemId);
    expect(second).toEqual(first);
    expect(first).toMatchObject({
      revision: 1,
      acceptedAt: stored.acceptedAt.toISOString(),
      freshness: {
        status: 'LAST_KNOWN',
        changedAt: stored.freshnessChangedAt.toISOString(),
      },
      state: { projection: projections.failed },
    });

    // Nothing was written or published, and presence alone changes nothing.
    expect(
      await prisma.db.workItemExecutionState.findUniqueOrThrow({
        where: { workItemId },
      }),
    ).toEqual(stored);
    expect(roomEvents).toEqual([]);

    // A heartbeat reappearing makes the still-connected row current again.
    await presence.setPresence(owner.machineId, owner.userId);
    expect((await retained(scope, workItemId)).freshness.status).toBe(
      'CURRENT',
    );
  });

  it('does not turn a stored disconnected row current because presence exists', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    await report(owner, workItemId, 1, projections.failed);
    await gateway.handleDisconnect(owner.socket);
    const offline = await retained(scope, workItemId);

    await presence.setPresence(owner.machineId, owner.userId);

    expect(await retained(scope, workItemId)).toEqual(offline);
    expect(offline.freshness.status).toBe('LAST_KNOWN');
  });

  it('checks every owner of a read in one pipeline and keeps individual results', async () => {
    const scope = await seedProject();
    const otherScope = await seedProject();
    const alive = await seedOwner(scope);
    const silent = await seedOwner(scope);
    const broken = await seedOwner(scope);
    const outsider = await seedOwner(otherScope);
    const ids = [
      await seedWorkItem(scope),
      await seedWorkItem(scope),
      await seedWorkItem(scope),
      await seedWorkItem(scope),
      await seedWorkItem(scope),
    ];
    await report(alive, ids[0]!, 1, projections.running);
    await report(alive, ids[1]!, 1, projections.paused);
    await report(silent, ids[2]!, 1, projections.failed);
    await report(broken, ids[3]!, 1, projections.completed);
    const foreign = await seedWorkItem(otherScope);
    await report(outsider, foreign, 1, projections.running);
    redis.keys.delete(`machine:presence:${silent.machineId}`);
    redis.failingKeys.add(`machine:presence:${broken.machineId}`);
    redis.pipelineExecutions = 0;

    const response = await controller.batchReadExecutionState(
      scope.projectId,
      scope.organizationId,
      { workItemIds: [...ids, foreign] },
    );

    const statuses = response.items.map((item) =>
      item.result === 'RETAINED'
        ? item.executionState.freshness.status
        : item.result,
    );
    expect(statuses).toEqual([
      'CURRENT',
      'CURRENT',
      'LAST_KNOWN',
      'LAST_KNOWN',
      'MISSING',
      'MISSING',
    ]);
    // Three distinct owners, repeated ids collapsed, one Redis execution.
    expect(redis.pipelineExecutions).toBe(1);
    const causes = warn.mock.calls
      .filter(([message]) => String(message).includes('presence check failed'))
      .map(([, detail]) => (detail as { machineId: string }).machineId);
    expect(causes).toEqual([broken.machineId]);
  });

  it('makes no Redis request when a read has nothing to check', async () => {
    const scope = await seedProject();
    const workItemId = await seedWorkItem(scope);
    redis.pipelineExecutions = 0;
    redis.failing = true;

    expect(await read(scope, workItemId)).toEqual({
      result: 'MISSING',
      workItemId,
    });
    expect(redis.pipelineExecutions).toBe(0);
  });

  it('leaves state untouched as time passes when no connection event is observed, and recovers when the owner returns', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    await report(owner, workItemId, 4, projections.failed);
    const before = await prisma.db.workItemExecutionState.findUniqueOrThrow({
      where: { workItemId },
    });
    roomEvents.length = 0;

    // The owner's server crashed: no disconnect callback ever runs and the
    // presence key expires. Time passing alone writes and publishes nothing.
    redis.keys.clear();
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.advanceTimersByTime(60 * 60 * 1000);
    jest.useRealTimers();
    await flushDelivery();
    expect(
      await prisma.db.workItemExecutionState.findUniqueOrThrow({
        where: { workItemId },
      }),
    ).toEqual(before);
    expect(roomEvents).toEqual([]);

    // A presence-qualified read tells the person what is known.
    expect((await retained(scope, workItemId)).freshness.status).toBe(
      'LAST_KNOWN',
    );

    // The owner returns and replays its committed state.
    const returned = {
      ...owner,
      socket: connect(owner.userId, owner.machineId),
    };
    await service.markMachineConnected(owner.machineId);
    await report(returned, workItemId, 4, projections.failed);
    expect(await retained(scope, workItemId)).toMatchObject({
      freshness: { status: 'CURRENT' },
      state: { projection: projections.failed },
      acceptedAt: before.acceptedAt.toISOString(),
    });
  });

  it('marks a reconnecting machine current when it authenticates', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    await report(owner, workItemId, 1, projections.paused);
    await gateway.handleDisconnect(owner.socket);
    roomEvents.length = 0;

    connect(owner.userId, owner.machineId);
    await service.markMachineConnected(owner.machineId);
    await flushDelivery();

    expect((await retained(scope, workItemId)).freshness.status).toBe(
      'CURRENT',
    );
    expect(roomEvents[0]?.event.executionState).toMatchObject({
      freshness: { status: 'CURRENT' },
      state: { projection: projections.paused },
    });
  });

  it('refuses reports that are not bound to the reporter, the item or its project', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    const otherScope = await seedProject();
    const outsider = await seedOwner(otherScope);
    const ordinaryTaskId = await seedWorkItem(scope, 'STANDARD');
    const archivedId = await seedWorkItem(scope);
    await prisma.db.task.update({
      where: { id: archivedId },
      data: { archivedAt: new Date() },
    });
    const browser = connect(owner.userId, owner.machineId);
    connections.get(browser.id)!.clientType = 'browser';

    // Valid counterpart: the same shape from the bound owner is accepted.
    await report(owner, workItemId, 1, projections.running);
    const accepted = await retained(scope, workItemId);
    expect(rejectionCodes()).toEqual([]);

    expect(
      await gateway.handleWorkItemExecutionStateObserved(browser, {
        workItemId,
        machineId: owner.machineId,
        sourceRevision: 2,
        state: { type: 'TASK_MONITOR', projection: projections.completed },
      }),
    ).toEqual({ outcome: 'REJECTED', code: 'UNAUTHENTICATED' });
    await gateway.handleWorkItemExecutionStateObserved(owner.socket, {
      workItemId,
      machineId: owner.machineId,
      sourceRevision: 2,
      state: {
        type: 'TASK_MONITOR',
        projection: { ...projections.completed, organizationId: 'spoofed' },
      },
    });
    await report(owner, workItemId, 2, projections.completed, {
      machineId: outsider.machineId,
    });
    await report(owner, randomUUID(), 2, projections.completed);
    await report(owner, archivedId, 2, projections.completed);
    await report(owner, ordinaryTaskId, 2, projections.completed);
    await report(outsider, workItemId, 2, projections.completed);

    expect(rejectionCodes()).toEqual([
      'UNAUTHENTICATED',
      'MALFORMED',
      'MACHINE_MISMATCH',
      'ITEM_NOT_FOUND',
      'ITEM_NOT_FOUND',
      'TYPE_NOT_PARTICIPATING',
      'PROJECT_FORBIDDEN',
    ]);
    // Nothing was altered or created, and no refusal carries the payload.
    expect(await retained(scope, workItemId)).toEqual(accepted);
    expect(await prisma.db.workItemExecutionState.count()).toBeGreaterThan(0);
    expect(
      await prisma.db.workItemExecutionState.count({
        where: { workItemId: { in: [archivedId, ordinaryTaskId] } },
      }),
    ).toBe(0);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('availableActions');
  });

  it('never discloses state to a read scoped to another project', async () => {
    const scope = await seedProject();
    const owner = await seedOwner(scope);
    const workItemId = await seedWorkItem(scope);
    const otherScope = await seedProject();
    await report(owner, workItemId, 1, projections.failed);

    expect(await read(otherScope, workItemId)).toEqual({
      result: 'MISSING',
      workItemId,
    });
    expect((await read(scope, workItemId)).result).toBe('RETAINED');
    await expect(
      controller.batchReadExecutionState(
        scope.projectId,
        scope.organizationId,
        { workItemIds: [workItemId, workItemId] },
      ),
    ).rejects.toThrow('1 to 100 unique UUID');
  });
});
