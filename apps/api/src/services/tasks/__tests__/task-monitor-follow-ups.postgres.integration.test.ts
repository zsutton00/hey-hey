import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  TaskMonitorExecutionDefinition,
  TaskMonitorFollowUp,
} from '@hey-hey/contracts/api/models';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  startInMemoryPostgres,
  type InMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import type { OrganizationId, ProjectId, TaskId } from '../../../types';
import { TaskService } from '../task.service';
import { WorkItemTypeRegistryService } from '../work-item-type-registry.service';
import { WorkItemParentageValidator } from '../work-item-parentage-validator.service';
import { WorkItemGraphParticipationComposer } from '../work-item-graph-participation';

// Saves and resolutions go through the production update path against the
// shipped migrations, so the stored record is what other writers would read.
jest.setTimeout(180_000);

const openapiRoot = execFileSync(
  process.execPath,
  ['scripts/openapi-root.js'],
  { encoding: 'utf8' },
).trim();
const shippedDefinition = JSON.parse(
  readFileSync(
    join(openapiRoot, 'specs/fixtures/task-monitor-contract.json'),
    'utf8',
  ),
).notStarted as TaskMonitorExecutionDefinition;

describe('Task Monitor follow-ups with PostgreSQL', () => {
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID() as OrganizationId;
  const projectId = randomUUID() as ProjectId;
  const userId = randomUUID();
  const sourceTaskId = shippedDefinition.executionPlan[0]!.taskId;
  let database: InMemoryPostgres | undefined;
  let prisma: PrismaService;
  let tasks: TaskService;

  const followUp = (
    id: string,
    overrides: Partial<TaskMonitorFollowUp> = {},
  ): TaskMonitorFollowUp => ({
    id,
    kind: 'CHECK_TO_RUN',
    summary: `Check ${id} on a real device`,
    whyNotBlocking: 'Every runnable check passed',
    settledBy: 'Running it on a device',
    sourceTaskId,
    evidence: {
      summary: 'The session reported no device was available',
      agentSessionId: randomUUID(),
      messageId: randomUUID(),
    },
    state: 'OPEN',
    recordedAt: '2026-12-04T10:00:00.000Z',
    ...overrides,
  });

  const resolved = (
    saved: TaskMonitorFollowUp,
    state: 'DONE' | 'DISMISSED',
  ): TaskMonitorFollowUp => ({
    ...saved,
    state,
    resolvedAt: '2026-12-04T11:00:00.000Z',
    resolvedBy: userId,
  });

  const converted = (saved: TaskMonitorFollowUp): TaskMonitorFollowUp => ({
    ...saved,
    state: 'CONVERTED',
    proposalId: randomUUID(),
    convertedItemId: randomUUID(),
    resolvedAt: '2026-12-04T12:00:00.000Z',
    resolvedBy: userId,
  });

  async function createMonitor(): Promise<TaskId> {
    const monitorId = randomUUID();
    await prisma.db.task.create({
      data: {
        id: monitorId,
        name: 'Monitor',
        type: 'TASK_MONITOR',
        status: 'ACTIVE',
        organizationId,
        projectId,
        sections: {
          create: {
            key: 'executionDefinition',
            order: 0,
            materializedMarkdown: JSON.stringify(shippedDefinition),
          },
        },
      },
    });
    return monitorId as TaskId;
  }

  /** What a writer sees: the definition plus the revision it was read at. */
  async function read(monitorId: TaskId) {
    const monitor = await tasks.findOne(organizationId, monitorId);
    const section = monitor?.sections?.find(
      (candidate) => candidate.key === 'executionDefinition',
    );
    return {
      status: monitor?.status,
      definition: JSON.parse(
        section!.materializedMarkdown,
      ) as TaskMonitorExecutionDefinition,
      revision: section!.contentRevision!,
    };
  }

  const write = (
    monitorId: TaskId,
    definition: TaskMonitorExecutionDefinition,
    expectedContentRevision?: string,
  ) =>
    tasks.update(organizationId, null, monitorId, {
      sections: [
        {
          key: 'executionDefinition',
          content: definition,
          expectedContentRevision,
        },
      ],
    });

  const save = async (
    monitorId: TaskId,
    ...followUps: TaskMonitorFollowUp[]
  ) => {
    const { definition, revision } = await read(monitorId);
    await write(monitorId, { ...definition, followUps }, revision);
  };

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.db.organization.create({
      data: {
        id: organizationId,
        name: 'Follow-ups',
        slug: `f-${organizationId}`,
      },
    });
    await prisma.db.project.create({
      data: { id: projectId, organizationId, name: 'Follow-ups' },
    });
    for (const node of shippedDefinition.executionPlan) {
      await prisma.db.task.create({
        data: {
          id: node.taskId,
          name: 'Selected task',
          type: 'STANDARD',
          status: 'ACTIVE',
          organizationId,
          projectId,
        },
      });
    }
    const registry = new WorkItemTypeRegistryService(prisma, {} as never);
    await registry.refresh();
    const events = {
      publishInTransaction: jest.fn().mockResolvedValue(null),
      publish: jest.fn(),
    };
    tasks = new TaskService(
      prisma,
      events as never,
      {} as never,
      {} as never,
      {} as never,
      { findIncident: jest.fn().mockResolvedValue([]) } as never,
      registry,
      new WorkItemParentageValidator(registry),
      new WorkItemGraphParticipationComposer(prisma, {
        findIncident: jest.fn().mockResolvedValue([]),
      } as never),
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await database?.close();
    process.env.PROJECT_DATABASE_URL = previousUrl;
  });

  it('opens a monitor saved without follow-ups and updates it as before', async () => {
    const monitorId = await createMonitor();
    const { definition } = await read(monitorId);
    expect(definition.followUps).toBeUndefined();

    await write(monitorId, { ...definition, cursor: 1 });

    expect((await read(monitorId)).definition.cursor).toBe(1);
  });

  it('keeps every field of several follow-ups, including two for one Task', async () => {
    const monitorId = await createMonitor();
    const saved = [
      followUp('step-1:a'),
      followUp('step-1:b', { kind: 'PROBLEM_FOUND' }),
      followUp('step-2:a', {
        sourceTaskId: shippedDefinition.executionPlan[1]!.taskId,
      }),
    ];

    await save(monitorId, ...saved);

    expect((await read(monitorId)).definition.followUps).toEqual(saved);
  });

  it('persists Done and Dismissed without changing progress or any status', async () => {
    const monitorId = await createMonitor();
    const first = followUp('a');
    const second = followUp('b');
    await save(monitorId, first, second);
    const before = await read(monitorId);

    await save(
      monitorId,
      resolved(first, 'DONE'),
      resolved(second, 'DISMISSED'),
    );

    const after = await read(monitorId);
    expect(after.definition).toEqual({
      ...before.definition,
      followUps: [resolved(first, 'DONE'), resolved(second, 'DISMISSED')],
    });
    expect(after.status).toBe(before.status);
    const source = await prisma.db.task.findUniqueOrThrow({
      where: { id: sourceTaskId },
    });
    expect(source.status).toBe('ACTIVE');
  });

  it.each([
    [
      'TASK_MONITOR_FOLLOW_UP_REOPENED',
      ([done, open]: TaskMonitorFollowUp[]) => {
        const { resolvedAt, resolvedBy, ...reopened } = done!;
        return [{ ...reopened, state: 'OPEN' as const }, open!];
      },
    ],
    [
      'TASK_MONITOR_FOLLOW_UP_REMOVED',
      (saved: TaskMonitorFollowUp[]) => [saved[0]!],
    ],
    [
      'TASK_MONITOR_FOLLOW_UP_CHANGED',
      // Updating one the user resolved.
      (saved: TaskMonitorFollowUp[]) => [
        { ...saved[0]!, summary: 'Something else' },
        saved[1]!,
        saved[2]!,
      ],
    ],
    [
      'TASK_MONITOR_FOLLOW_UP_CHANGED',
      // Changing what first showed an open one.
      (saved: TaskMonitorFollowUp[]) => [
        saved[0]!,
        { ...saved[1]!, evidence: { summary: 'Something else' } },
        saved[2]!,
      ],
    ],
    [
      'TASK_MONITOR_FOLLOW_UP_DUPLICATE_ID',
      (saved: TaskMonitorFollowUp[]) => [...saved, saved[1]!],
    ],
    [
      'TASK_MONITOR_FOLLOW_UP_CHANGED',
      // Relinking a Converted follow-up to another item.
      (saved: TaskMonitorFollowUp[]) => [
        saved[0]!,
        saved[1]!,
        { ...saved[2]!, convertedItemId: randomUUID() },
      ],
    ],
    [
      'TASK_MONITOR_FOLLOW_UP_REOPENED',
      (saved: TaskMonitorFollowUp[]) => {
        const { resolvedAt, resolvedBy, convertedItemId, ...reopened } =
          saved[2]!;
        return [saved[0]!, saved[1]!, { ...reopened, state: 'OPEN' as const }];
      },
    ],
    [
      'TASK_MONITOR_FOLLOW_UP_INCONSISTENT_STATE',
      // Converted without the item it became.
      (saved: TaskMonitorFollowUp[]) => [
        saved[0]!,
        { ...resolved(saved[1]!, 'DONE'), state: 'CONVERTED' as const },
        saved[2]!,
      ],
    ],
    [
      'TASK_MONITOR_FOLLOW_UP_INCONSISTENT_STATE',
      // Dismissed while still pointing at a pending proposal.
      (saved: TaskMonitorFollowUp[]) => [
        saved[0]!,
        { ...resolved(saved[1]!, 'DISMISSED'), proposalId: randomUUID() },
        saved[2]!,
      ],
    ],
  ])('rejects the whole write with %s', async (code, change) => {
    const monitorId = await createMonitor();
    const saved = [
      resolved(followUp('a'), 'DONE'),
      followUp('b'),
      converted(followUp('c')),
    ];
    await save(monitorId, ...saved);
    const { definition } = await read(monitorId);

    // No revision: the rules hold for writers that send none.
    await expect(
      write(monitorId, {
        ...definition,
        cursor: 1,
        followUps: change(saved),
      }),
    ).rejects.toMatchObject({ status: 422, response: { code } });

    expect((await read(monitorId)).definition).toEqual(definition);
  });

  it('lets open follow-ups share a pending proposal and drop it, and keeps resolution notes', async () => {
    const monitorId = await createMonitor();
    const proposalId = randomUUID();
    const [a, b, c] = [followUp('a'), followUp('b'), followUp('c')];
    await save(monitorId, a, b, c);
    const before = await read(monitorId);

    await save(
      monitorId,
      { ...a, proposalId },
      { ...b, proposalId },
      {
        ...resolved(c, 'DISMISSED'),
        resolutionNote: 'Covered by the smoke test',
      },
    );
    expect((await read(monitorId)).definition.followUps).toEqual([
      { ...a, proposalId },
      { ...b, proposalId },
      {
        ...resolved(c, 'DISMISSED'),
        resolutionNote: 'Covered by the smoke test',
      },
    ]);

    await save(
      monitorId,
      a,
      { ...b, proposalId },
      {
        ...resolved(c, 'DISMISSED'),
        resolutionNote: 'Covered by the smoke test',
      },
    );
    const after = await read(monitorId);
    expect(after.definition.followUps?.[0]).toEqual(a);
    expect(after.definition.cursor).toBe(before.definition.cursor);
    expect(after.status).toBe(before.status);
  });

  it('lets the monitor update an open follow-up from another Task, keeping its identity and earlier evidence', async () => {
    const monitorId = await createMonitor();
    const original = followUp('a');
    await save(monitorId, original);
    const laterTaskId = randomUUID();
    const updated: TaskMonitorFollowUp = {
      ...original,
      summary: 'Run the full check outside the sandbox',
      settledBy: 'One pnpm check in the shared worktree',
      addedEvidence: [
        {
          sourceTaskId: laterTaskId,
          summary: 'The sandbox blocked the install again',
          agentSessionId: randomUUID(),
        },
      ],
      updateIds: ['update-a'],
      updatedAt: '2026-12-04T13:00:00.000Z',
    };

    await save(monitorId, updated);

    expect((await read(monitorId)).definition.followUps).toEqual([updated]);
  });

  it('refuses an update that drops an applied update identity, so a replay cannot reapply it', async () => {
    const monitorId = await createMonitor();
    const original = followUp('a');
    const applied: TaskMonitorFollowUp = {
      ...original,
      settledBy: 'Wording from update B',
      updateIds: ['update-a', 'update-b'],
      updatedAt: '2026-12-04T13:00:00.000Z',
    };
    await save(monitorId, original);
    await save(monitorId, applied);
    const { definition } = await read(monitorId);

    await expect(
      write(monitorId, {
        ...definition,
        followUps: [
          {
            ...applied,
            settledBy: 'Wording from update A',
            updateIds: ['update-b'],
          },
        ],
      }),
    ).rejects.toMatchObject({
      status: 422,
      response: { code: 'TASK_MONITOR_FOLLOW_UP_CHANGED' },
    });
    expect((await read(monitorId)).definition).toEqual(definition);
  });

  it.each([
    ['DISMISSED', (saved: TaskMonitorFollowUp) => resolved(saved, 'DISMISSED')],
    [
      'pointing at a pending proposal',
      (saved: TaskMonitorFollowUp) => ({ ...saved, proposalId: randomUUID() }),
    ],
  ])('refuses to update a follow-up that is %s', async (_case, settle) => {
    const monitorId = await createMonitor();
    const original = followUp('a');
    const settled = settle(original);
    await save(monitorId, original);
    await save(monitorId, settled);
    const { definition } = await read(monitorId);

    await expect(
      write(monitorId, {
        ...definition,
        followUps: [
          {
            ...settled,
            addedEvidence: [
              { sourceTaskId: randomUUID(), summary: 'Seen again' },
            ],
          },
        ],
      }),
    ).rejects.toMatchObject({
      status: 422,
      response: { code: 'TASK_MONITOR_FOLLOW_UP_CHANGED' },
    });
    expect((await read(monitorId)).definition).toEqual(definition);
  });

  it('refuses a save from an old copy so neither change is lost on retry', async () => {
    const monitorId = await createMonitor();
    const first = followUp('a');
    await save(monitorId, first);
    const recorderCopy = await read(monitorId);

    await save(monitorId, resolved(first, 'DONE'));
    const second = followUp('b');
    const append = (current: TaskMonitorExecutionDefinition) => ({
      ...current,
      followUps: [...(current.followUps ?? []), second],
    });

    await expect(
      write(monitorId, append(recorderCopy.definition), recorderCopy.revision),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'WORK_ITEM_SECTION_REVISION_CONFLICT' },
    });
    const latest = await read(monitorId);
    await write(monitorId, append(latest.definition), latest.revision);

    expect((await read(monitorId)).definition.followUps).toEqual([
      resolved(first, 'DONE'),
      second,
    ]);
  });
});
