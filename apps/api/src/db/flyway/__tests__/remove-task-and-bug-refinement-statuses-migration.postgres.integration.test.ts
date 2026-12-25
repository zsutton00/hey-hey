import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { WorkItemTypeStatus } from '@hey-hey/contracts/api/models';
import type { Prisma } from '@prisma/client';
import {
  startInMemoryPostgres,
  type InMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import { createProposalApprovalStack } from '../../../__tests__/helpers/proposal-approval-stack';
import { PrismaService } from '../../../prisma/prisma.service';
import type { AgentEdgeClientService } from '../../../services/agent-edge-client.service';
import { SCHEMAS } from '../../../services/events/event-replay-repair.registry';
import type { StampedCreateProposalDto } from '../../../services/proposal/proposal.types';
import type { OrganizationId, ProjectId, UserId } from '../../../types';

jest.setTimeout(180_000);

const migration = readFileSync(
  resolve(
    process.cwd(),
    'db/flyway/V2026.12.24.083719__remove_task_and_bug_refinement_statuses.sql',
  ),
  'utf8',
);

const NEW_ITEM = '00000000-0000-0000-0000-000000000000';
const REMOVED = [
  'REFINING_DESCRIPTION',
  'REFINING_DETAILS',
  'REFINING_ACCEPTANCE_CRITERIA',
  'GENERATING_DESCRIPTION',
  'GENERATING_DETAILS',
  'GENERATING_DESCRIPTION_AND_DETAILS',
  'GENERATING_ACCEPTANCE_CRITERIA',
  'GENERATING_ALL',
];
const TYPE_KEYS = ['STANDARD', 'BUG'];

const isRemoved = (name: string) => REMOVED.includes(name);
const names = (statuses: unknown) =>
  (statuses as WorkItemTypeStatus[]).map(({ name }) => name);

describe('removing the Refining and Generating statuses from Tasks and Bugs', () => {
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID() as OrganizationId;
  const projectId = randomUUID() as ProjectId;
  const noBacklogProjectId = randomUUID() as ProjectId;
  const onlyRemovedProjectId = randomUUID() as ProjectId;
  const authorId = randomUUID() as UserId;
  const reviewerId = randomUUID() as UserId;
  const lastEdited = new Date('2026-12-01T10:00:00.000Z');
  let database: InMemoryPostgres;
  let prisma: PrismaService;
  let removedDefinitions: WorkItemTypeStatus[];

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();

    await prisma.organization.create({
      data: { id: organizationId, name: 'Statuses', slug: organizationId },
    });
    for (const id of [authorId, reviewerId]) {
      await prisma.user.create({
        data: {
          id,
          name: 'Member',
          email: `${id}@example.test`,
          passwordHash: 'unused-test-hash',
          memberships: { create: { organizationId, role: 'MEMBER' } },
        },
      });
    }
    for (const id of [projectId, noBacklogProjectId, onlyRemovedProjectId]) {
      await prisma.project.create({
        data: {
          id,
          name: id,
          organizationId,
          members: {
            create: [authorId, reviewerId].map((userId) => ({
              userId,
              role: 'OWNER' as const,
            })),
          },
        },
      });
    }

    // Features keep the statuses, as shipped, so they supply the entries to restore.
    const feature = await template('FEATURE');
    removedDefinitions = (
      feature.statuses as unknown as WorkItemTypeStatus[]
    ).filter(({ name }) => isRemoved(name));
    expect(removedDefinitions).toHaveLength(REMOVED.length);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await database?.close();
    if (previousUrl === undefined) {
      delete process.env.PROJECT_DATABASE_URL;
    } else {
      process.env.PROJECT_DATABASE_URL = previousUrl;
    }
  });

  const template = (typeKey: string) =>
    prisma.workItemTypeTemplate.findUniqueOrThrow({ where: { typeKey } });

  /** Puts the built-in types back to the lists they had before the migration. */
  const restoreRemovedStatuses = async () => {
    for (const typeKey of TYPE_KEYS) {
      const { statuses, agentSettableStatuses } = await template(typeKey);
      const kept = (statuses as unknown as WorkItemTypeStatus[]).filter(
        ({ name }) => !isRemoved(name),
      );
      const settable = (agentSettableStatuses as string[]).filter(
        (name) => !isRemoved(name),
      );
      await prisma.$executeRaw`
        UPDATE work_item_type_template
        SET statuses = ${JSON.stringify([...kept.slice(0, 1), ...removedDefinitions, ...kept.slice(1)])}::jsonb,
            agent_settable_statuses = ${JSON.stringify([...settable, ...REMOVED])}::jsonb
        WHERE type_key = ${typeKey}`;
    }
  };

  const customize = async (
    typeKey: string,
    project: ProjectId,
    data: Record<string, unknown>,
  ) => {
    const {
      id: _id,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      ...definition
    } = await template(typeKey);
    return prisma.workItemType.create({
      data: { ...definition, projectId: project, ...data } as never,
    });
  };

  const seed = async (
    type: string,
    status: string,
    project: ProjectId = projectId,
    archivedAt?: Date,
  ) => {
    const task = await prisma.task.create({
      data: {
        name: `${status} item`,
        type,
        status,
        organizationId,
        projectId: project,
        archivedAt,
      },
    });
    await prisma.$executeRaw`
      UPDATE tasks SET updated_at = ${lastEdited} WHERE id = ${task.id}`;
    return task.id;
  };

  const statusEvents = () =>
    prisma.outboxEvent.findMany({
      where: { eventType: 'task.status_changed' },
    });

  const migrate = () => prisma.$executeRawUnsafe(migration);

  beforeEach(restoreRemovedStatuses);

  afterEach(async () => {
    await prisma.proposal.deleteMany({});
    await prisma.outboxEvent.deleteMany({});
    await prisma.task.deleteMany({});
    await prisma.workItemType.deleteMany({});
  });

  it('changes only the status lists of the two built-in types when there is nothing to move', async () => {
    const before = await prisma.workItemTypeTemplate.findMany({
      orderBy: { typeKey: 'asc' },
    });

    await migrate();

    const after = await prisma.workItemTypeTemplate.findMany({
      orderBy: { typeKey: 'asc' },
    });
    expect(after).toEqual(
      before.map((row) =>
        TYPE_KEYS.includes(row.typeKey)
          ? {
              ...row,
              statuses: (
                row.statuses as unknown as WorkItemTypeStatus[]
              ).filter(({ name }) => !isRemoved(name)),
              agentSettableStatuses: (
                row.agentSettableStatuses as string[]
              ).filter((name) => !isRemoved(name)),
            }
          : row,
      ),
    );
    expect(await statusEvents()).toEqual([]);
  });

  it('keeps the customisations of project types and never leaves one without a status', async () => {
    const triage = {
      name: 'Triage',
      meaning: { kind: 'CUSTOM', text: 'Being sorted' },
    };
    const done = { name: 'Done', meaning: { kind: 'COMPLETED' } };
    const noBacklog = await customize('BUG', noBacklogProjectId, {
      name: 'Defect',
      lifecycleStatus: 'archived',
      statuses: [removedDefinitions[0], triage, removedDefinitions[3], done],
      agentSettableStatuses: ['Triage', removedDefinitions[0]!.name],
    });
    const onlyRemoved = await customize('STANDARD', onlyRemovedProjectId, {
      statuses: removedDefinitions,
      agentSettableStatuses: REMOVED,
    });
    const feature = await customize('FEATURE', projectId, { name: 'Area' });

    await migrate();

    const stored = (id: string) =>
      prisma.workItemType.findUniqueOrThrow({ where: { id } });
    expect(await stored(noBacklog.id)).toEqual({
      ...noBacklog,
      statuses: [triage, done],
      agentSettableStatuses: ['Triage'],
    });
    expect(await stored(onlyRemoved.id)).toEqual({
      ...onlyRemoved,
      statuses: [
        {
          name: 'BACKLOG',
          meaning: { kind: 'CUSTOM', text: expect.any(String) },
        },
      ],
      agentSettableStatuses: ['BACKLOG'],
    });
    expect(await stored(feature.id)).toEqual(feature);
  });

  it('moves live and removed items, and announces each live one once', async () => {
    await customize('BUG', noBacklogProjectId, {
      statuses: [
        removedDefinitions[0],
        { name: 'Triage', meaning: { kind: 'CUSTOM', text: 'Being sorted' } },
      ],
      agentSettableStatuses: ['Triage'],
    });
    const moved: {
      id: string;
      project: ProjectId;
      from: string;
      to: string;
    }[] = [];
    for (const from of REMOVED) {
      for (const type of TYPE_KEYS) {
        moved.push({
          id: await seed(type, from),
          project: projectId,
          from,
          to: 'BACKLOG',
        });
      }
    }
    moved.push({
      id: await seed('BUG', 'REFINING_DESCRIPTION', noBacklogProjectId),
      project: noBacklogProjectId,
      from: 'REFINING_DESCRIPTION',
      to: 'Triage',
    });
    const removedItem = await seed(
      'STANDARD',
      'GENERATING_ALL',
      projectId,
      lastEdited,
    );
    const unchanged = [
      [await seed('FEATURE', 'REFINING_DESCRIPTION'), 'REFINING_DESCRIPTION'],
      [await seed('GOAL', 'GENERATING_ALL'), 'GENERATING_ALL'],
      [await seed('STANDARD', 'GENERATED'), 'GENERATED'],
      [await seed('BUG', 'ACTIVE'), 'ACTIVE'],
    ];

    await migrate();

    const tasks = await prisma.task.findMany();
    expect(
      Object.fromEntries(tasks.map(({ id, status }) => [id, status])),
    ).toEqual(
      Object.fromEntries([
        ...moved.map(({ id, to }) => [id, to]),
        [removedItem, 'BACKLOG'],
        ...unchanged,
      ]),
    );
    expect(new Set(tasks.map(({ updatedAt }) => updatedAt.getTime()))).toEqual(
      new Set([lastEdited.getTime()]),
    );

    const events = await statusEvents();
    expect(events.map(({ aggregateId }) => aggregateId).sort()).toEqual(
      moved.map(({ id }) => id).sort(),
    );
    for (const { id, project, from, to } of moved) {
      const event = events.find(({ aggregateId }) => aggregateId === id)!;
      expect(event).toMatchObject({
        aggregateType: 'task',
        status: 'PENDING',
        partitionKey: organizationId,
        sequenceNumber: 1n,
        organizationId,
        projectId: project,
        sourceMethod: 'remove_task_and_bug_refinement_statuses',
      });
      expect(event.payload).toEqual({
        payloadType: 'task.status_changed',
        previousStatus: from,
        newStatus: to,
        organizationId,
        projectId: project,
      });
      expect(
        SCHEMAS['task.status_changed']!.safeParse(event.payload).success,
      ).toBe(true);
    }
  });

  it('stops without changing anything when a built-in type is missing', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.workItemTypeTemplate.delete({ where: { typeKey: 'BUG' } });
        await tx.$executeRawUnsafe(migration);
      }),
    ).rejects.toThrow('canonical STANDARD or BUG template is missing');
  });

  describe('pending proposals', () => {
    const stack = () =>
      createProposalApprovalStack(prisma, {
        findIncident: async () => [],
        createBatch: async () => [],
      } as unknown as AgentEdgeClientService);

    const propose = async (
      targetEntityType: 'TASK' | 'WORK_ITEM_TYPE',
      action: 'CREATE' | 'UPDATE',
      targetEntityId: string,
      updates: Record<string, unknown>,
    ) => {
      const { proposals } = await stack();
      const proposal = await prisma.withTransaction(() =>
        proposals.create(organizationId, projectId, authorId, {
          type: 'SINGLE',
          action,
          targetEntityId,
          targetEntityType,
          title: 'Change it',
          eli5: 'Changes it.',
          updates,
          influences: [],
          requestorContext: {
            userId: authorId,
            organizationId,
            toolName: 'edit_work_item',
            timestamp: new Date().toISOString(),
            source: 'agent',
          },
        } as unknown as StampedCreateProposalDto),
      );
      expect((await stored(proposal.id)).status).toBe('DRAFT');
      return proposal.id;
    };

    const stored = (id: string) =>
      prisma.proposal.findUniqueOrThrow({ where: { id } });

    const approve = async (id: string) => {
      const { approval } = await stack();
      return approval.approve(id, organizationId, projectId, reviewerId);
    };

    const statusOf = async (id: string) =>
      (await prisma.task.findUniqueOrThrow({ where: { id } })).status;

    it('keeps a pending edit to a built-in type approvable without bringing the statuses back', async () => {
      const { registry } = await stack();
      const definition = registry.materializeTemplateDefinition(
        await template('STANDARD'),
      );
      expect(names(definition.statuses)).toEqual(
        expect.arrayContaining(REMOVED),
      );
      const id = await propose('WORK_ITEM_TYPE', 'UPDATE', 'STANDARD', {
        definition: { ...definition, name: 'Chore' },
        acknowledgeCanonicalCustomization: true,
      });

      await migrate();
      await approve(id);

      const type = await prisma.workItemType.findUniqueOrThrow({
        where: { projectId_typeKey: { projectId, typeKey: 'STANDARD' } },
      });
      expect(type.name).toBe('Chore');
      expect(names(type.statuses)).toEqual(
        names((await template('STANDARD')).statuses),
      );
      expect(names(type.statuses).some(isRemoved)).toBe(false);
    });

    it('corrects root-level type proposals and leaves decided ones as they were', async () => {
      const definition = {
        key: 'BUG',
        name: 'Defect',
        statuses: [...removedDefinitions, { name: 'ACTIVE' }],
        agentSettableStatuses: ['ACTIVE', ...REMOVED],
      } as unknown as Prisma.InputJsonObject;
      const create = (status: 'DRAFT' | 'APPROVED' | 'REJECTED') =>
        prisma.proposal.create({
          data: {
            organizationId,
            projectId,
            requestorId: authorId,
            action: 'CREATE',
            targetEntityType: 'WORK_ITEM_TYPE',
            targetEntityId: 'BUG',
            status,
            updates: definition,
            retainedOriginalTargetContent: { definition, evidence: 'kept' },
          },
        });
      const pending = await create('DRAFT');
      const decided = [await create('APPROVED'), await create('REJECTED')];

      await migrate();

      const corrected = {
        ...definition,
        statuses: [{ name: 'ACTIVE' }],
        agentSettableStatuses: ['ACTIVE'],
      };
      expect(await stored(pending.id)).toMatchObject({
        updates: corrected,
        retainedOriginalTargetContent: {
          definition: corrected,
          evidence: 'kept',
        },
      });
      for (const proposal of decided) {
        expect(await stored(proposal.id)).toEqual(proposal);
      }
    });

    it('corrects a pending status change in both stored shapes and applies it on approval', async () => {
      for (const isChangeSet of [false, true]) {
        const id = await seed('BUG', 'ACTIVE');
        const ref = { refType: 'existing', id };
        const status = 'REFINING_DESCRIPTION';
        const proposalId = await propose(
          'TASK',
          'UPDATE',
          id,
          isChangeSet
            ? {
                root: ref,
                operations: [{ op: 'workItem.update', ref, status }],
              }
            : { status },
        );

        await migrate();

        const { updates } = await stored(proposalId);
        expect(JSON.stringify(updates)).not.toContain(status);
        await approve(proposalId);
        expect(await statusOf(id)).toBe('BACKLOG');
        await restoreRemovedStatuses();
      }
    });

    it('corrects a pending create and leaves a Feature proposal alone', async () => {
      const featureId = await seed('FEATURE', 'ACTIVE');
      const task = await propose('TASK', 'CREATE', NEW_ITEM, {
        name: 'Pay by card',
        type: 'BUG',
        parentTaskId: featureId,
        status: 'GENERATING_ALL',
      });
      const child = { refType: 'temporary', tempId: 'child' };
      const area = { refType: 'temporary', tempId: 'area' };
      const status = 'REFINING_DETAILS';
      const changeSet = await prisma.proposal.create({
        data: {
          organizationId,
          projectId,
          requestorId: authorId,
          action: 'CREATE',
          targetEntityType: 'TASK',
          targetEntityId: NEW_ITEM,
          updates: {
            root: area,
            operations: [
              { op: 'workItem.create', ref: area, type: 'FEATURE', status },
              { op: 'workItem.create', ref: child, type: 'STANDARD', status },
              { op: 'workItem.update', ref: child, status },
              { op: 'workItem.update', ref: area, status },
            ],
          },
        },
      });
      const feature = await prisma.proposal.create({
        data: {
          organizationId,
          projectId,
          requestorId: authorId,
          action: 'UPDATE',
          targetEntityType: 'TASK',
          targetEntityId: featureId,
          updates: { status: 'REFINING_DESCRIPTION' },
        },
      });

      await migrate();

      expect((await stored(task)).updates).toMatchObject({
        name: 'Pay by card',
        status: 'BACKLOG',
      });
      expect(await stored(feature.id)).toEqual(feature);
      const { operations } = (await stored(changeSet.id))
        .updates as unknown as { operations: { status: string }[] };
      expect(operations.map((operation) => operation.status)).toEqual([
        status,
        'BACKLOG',
        'BACKLOG',
        status,
      ]);
    });
  });
});
