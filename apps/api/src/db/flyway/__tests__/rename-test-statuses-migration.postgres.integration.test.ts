import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { WorkItemChangeSetValidationRequest } from '@hey-hey/contracts/api/models';
import {
  startInMemoryPostgres,
  type InMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import { DomainEventPublisher } from '../../../core/events/domain-event-publisher';
import { PrismaService } from '../../../prisma/prisma.service';
import { AgentEdgeClientService } from '../../../services/agent-edge-client.service';
import { SCHEMAS } from '../../../services/events/event-replay-repair.registry';
import { OutboxStore } from '../../../services/outbox-store.service';
import { PendingEdgeService } from '../../../services/proposal/pending-edge.service';
import { ProposalApprovalService } from '../../../services/proposal/proposal-approval.service';
import { ProposalReconciliationAdapterService } from '../../../services/proposal/proposal-reconciliation-adapter.service';
import { ProposalReconciliationGroupService } from '../../../services/proposal/proposal-reconciliation-group.service';
import { ProposalReconciliationService } from '../../../services/proposal/proposal-reconciliation.service';
import { ProposalValidationEngine } from '../../../services/proposal/proposal-validation.engine';
import { ProposalService } from '../../../services/proposal/proposal.service';
import type { StampedCreateProposalDto } from '../../../services/proposal/proposal.types';
import { WorkItemChangeSetMaterializerService } from '../../../services/proposal/work-item-change-set-materializer.service';
import { WorkItemChangeSetProjectorService } from '../../../services/proposal/work-item-change-set-projector.service';
import { TaskService } from '../../../services/tasks/task.service';
import { WorkItemGraphParticipationComposer } from '../../../services/tasks/work-item-graph-participation';
import { WorkItemParentageValidator } from '../../../services/tasks/work-item-parentage-validator.service';
import { WorkItemTypeRegistryService } from '../../../services/tasks/work-item-type-registry.service';
import type { OrganizationId, ProjectId, TaskId, UserId } from '../../../types';
import { createTestProjectApprovalPolicyService } from '../../../utils/testUtils';

jest.setTimeout(180_000);

const flyway = resolve(process.cwd(), 'db/flyway');
const migration = readFileSync(
  resolve(flyway, 'V2026.12.19.223819__rename_test_statuses.sql'),
  'utf8',
);

/** The status columns as the Test type first shipped them. */
const registration = readFileSync(
  resolve(flyway, 'V2026.11.24.100000__register_canonical_test_type.sql'),
  'utf8',
);
const shippedStatuses = /'(\[\{"name":"BACKLOG".*\])'::jsonb/.exec(
  registration,
)![1]!;
const shippedAgentStatuses = /'(\["ACTIVE","BACKLOG","ON_HOLD"\])'::jsonb/.exec(
  registration,
)![1]!;

describe('built-in Test statuses', () => {
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID() as OrganizationId;
  const projectId = randomUUID() as ProjectId;
  const customizedProjectId = randomUUID() as ProjectId;
  const authorId = randomUUID() as UserId;
  const reviewerId = randomUUID() as UserId;
  let database: InMemoryPostgres;
  let prisma: PrismaService;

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
    for (const id of [projectId, customizedProjectId]) {
      await prisma.project.create({
        data: {
          id,
          name: id,
          organizationId,
          members: { create: [{ userId: authorId }, { userId: reviewerId }] },
        },
      });
    }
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

  const testType = () =>
    prisma.workItemTypeTemplate.findUniqueOrThrow({
      where: { typeKey: 'TEST' },
    });

  describe('the migration', () => {
    const lastEdited = new Date('2026-12-01T10:00:00.000Z');

    /** Puts the Test type back to the statuses it had before this migration. */
    const restoreShippedStatuses = () =>
      prisma.$executeRaw`
        UPDATE work_item_type_template
        SET statuses = ${shippedStatuses}::jsonb,
            agent_settable_statuses = ${shippedAgentStatuses}::jsonb
        WHERE type_key = 'TEST'`;

    const statusEvents = () =>
      prisma.outboxEvent.findMany({
        where: { eventType: 'task.status_changed' },
      });

    beforeEach(restoreShippedStatuses);

    afterEach(async () => {
      await prisma.outboxEvent.deleteMany({});
      await prisma.task.deleteMany({});
      await prisma.workItemType.deleteMany({ where: { typeKey: 'TEST' } });
    });

    it('changes only the status lists of the Test type, with no Tests to move', async () => {
      const before = await testType();

      await prisma.$executeRawUnsafe(migration);

      const after = await testType();
      expect(after).toEqual({
        ...before,
        statuses: [
          {
            name: 'Draft',
            meaning: { kind: 'CUSTOM', text: 'Still being written' },
          },
          { name: 'Ready', meaning: { kind: 'CUSTOM', text: 'Ready to run' } },
          {
            name: 'Paused',
            meaning: { kind: 'CUSTOM', text: 'Not being run for now' },
          },
        ],
        agentSettableStatuses: ['Draft', 'Ready', 'Paused', 'ARCHIVED'],
        updatedAt: expect.any(Date),
      });
      expect(await statusEvents()).toEqual([]);
    });

    it('moves Tests on the built-in type and announces each one once', async () => {
      const initiative = await prisma.initiative.create({
        data: {
          name: 'Checkout',
          organizationId,
          originatingProjectId: projectId,
        },
      });
      const { id: _id, createdAt, updatedAt, ...definition } = await testType();
      const customized = await prisma.workItemType.create({
        data: {
          ...(definition as object),
          projectId: customizedProjectId,
        } as never,
      });

      const seed = async (
        status: string,
        overrides: {
          type?: string;
          projectId?: ProjectId;
          archivedAt?: Date;
          initiativeId?: string;
        } = {},
      ) => {
        const task = await prisma.task.create({
          data: {
            name: `${status} item`,
            type: 'TEST',
            status,
            organizationId,
            projectId,
            ...overrides,
          },
        });
        await prisma.$executeRaw`
          UPDATE tasks SET updated_at = ${lastEdited} WHERE id = ${task.id}`;
        return task.id;
      };

      const moved = [
        { id: await seed('BACKLOG'), from: 'BACKLOG', to: 'Draft' },
        { id: await seed('ACTIVE'), from: 'ACTIVE', to: 'Ready' },
        { id: await seed('ON_HOLD'), from: 'ON_HOLD', to: 'Paused' },
        {
          id: await seed('ACTIVE', { initiativeId: initiative.id }),
          from: 'ACTIVE',
          to: 'Ready',
          initiativeId: initiative.id,
        },
      ];
      const unchanged = [
        [await seed('ARCHIVED'), 'ARCHIVED'],
        [await seed('ACTIVE', { archivedAt: lastEdited }), 'ACTIVE'],
        [await seed('COMPLETED'), 'COMPLETED'],
        [await seed('BACKLOG', { type: 'STANDARD' }), 'BACKLOG'],
        [await seed('ACTIVE', { type: 'FEATURE' }), 'ACTIVE'],
        [await seed('BACKLOG', { projectId: customizedProjectId }), 'BACKLOG'],
        [await seed('ON_HOLD', { projectId: customizedProjectId }), 'ON_HOLD'],
      ] as const;

      await prisma.$executeRawUnsafe(migration);

      const tasks = await prisma.task.findMany({
        select: { id: true, status: true, updatedAt: true },
      });
      expect(
        Object.fromEntries(tasks.map(({ id, status }) => [id, status])),
      ).toEqual(
        Object.fromEntries([
          ...moved.map(({ id, to }) => [id, to]),
          ...unchanged,
        ]),
      );
      // A run records updatedAt as the Test's version. Moving it would label
      // every past run as made with an older version.
      expect(
        tasks.every(
          ({ updatedAt: edited }) => edited.getTime() === lastEdited.getTime(),
        ),
      ).toBe(true);
      expect(
        await prisma.workItemType.findUniqueOrThrow({
          where: { id: customized.id },
        }),
      ).toEqual(customized);

      const events = await statusEvents();
      expect(events).toHaveLength(moved.length);
      for (const { id, from, to, initiativeId } of moved) {
        const event = events.find(({ aggregateId }) => aggregateId === id)!;
        const payload = {
          payloadType: 'task.status_changed',
          previousStatus: from,
          newStatus: to,
          organizationId,
          projectId,
          ...(initiativeId ? { initiativeId } : {}),
        };
        expect(event).toMatchObject({
          aggregateType: 'task',
          status: 'PENDING',
          partitionKey: organizationId,
          sequenceNumber: 1n,
          organizationId,
          projectId,
          userId: null,
          sourceService: 'FlywayMigration',
          sourceMethod: 'rename_test_statuses',
          causationId: event.correlationId,
          headers: {
            traceId: event.correlationId,
            causationId: event.correlationId,
            sourceService: 'FlywayMigration',
          },
        });
        expect(event.payload).toEqual(payload);
        expect(
          SCHEMAS['task.status_changed']!.safeParse(event.payload).success,
        ).toBe(true);
      }
      expect(
        new Set(events.map(({ correlationId }) => correlationId)).size,
      ).toBe(moved.length);
    });

    it('stops without changing anything when the Test type is missing', async () => {
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.workItemTypeTemplate.delete({ where: { typeKey: 'TEST' } });
          await tx.$executeRawUnsafe(migration);
        }),
      ).rejects.toThrow('canonical TEST template is missing');
    });
  });

  describe('creating and proposing', () => {
    let tasks: TaskService;
    let proposals: ProposalService;
    let approval: ProposalApprovalService;

    beforeAll(async () => {
      await prisma.$executeRawUnsafe(migration);

      // Graph and mention lookup are other services; everything else is real.
      const graph = {
        findIncident: async () => [],
        createBatch: async () => [],
      } as unknown as AgentEdgeClientService;
      const mentions = {
        extractAndValidate: async () => [],
        extractMentionTokens: () => [],
        validateMentions: async () => [],
      } as never;
      const modules = { get: () => tasks } as never;
      const token = () => 'test-service-token';
      const unused = {} as never;

      const registry = new WorkItemTypeRegistryService(prisma, {
        subscribe: async () => undefined,
        publish: async () => undefined,
      } as never);
      await registry.refresh();
      const parentage = new WorkItemParentageValidator(registry);
      const events = new DomainEventPublisher(new OutboxStore(prisma));
      tasks = new TaskService(
        prisma,
        events,
        unused,
        { rollUp: async () => [] } as never,
        unused,
        graph,
        registry,
        parentage,
        new WorkItemGraphParticipationComposer(prisma, graph),
      );
      const reconciliation = new ProposalReconciliationService(
        new ProposalReconciliationAdapterService(registry, modules),
        graph,
        token,
      );
      const projector = new WorkItemChangeSetProjectorService(
        prisma,
        registry,
        parentage,
        graph,
        token,
      );
      const pending = new PendingEdgeService(prisma, graph, tasks, token);
      const materializer = new WorkItemChangeSetMaterializerService(
        prisma,
        projector,
        tasks,
        graph,
        events,
        token,
        reconciliation,
        registry,
        pending,
        mentions,
      );
      const policy = createTestProjectApprovalPolicyService();
      const access = { assertProjectRole: async () => undefined } as never;
      approval = new ProposalApprovalService(
        prisma,
        events,
        tasks,
        registry,
        unused,
        unused,
        unused,
        unused,
        unused,
        unused,
        pending,
        materializer,
        mentions,
        policy,
        access,
        reconciliation,
      );
      proposals = new ProposalService(
        prisma,
        new ProposalValidationEngine(prisma, registry, parentage, projector),
        projector,
        approval,
        pending,
        policy,
        registry,
        access,
        reconciliation,
        new ProposalReconciliationGroupService(prisma, modules),
      );
    });

    const createDirectly = () =>
      prisma.$transaction((tx) =>
        tasks.createInTransaction(
          tx,
          organizationId,
          null,
          { name: 'Pays by card', type: 'TEST' },
          projectId,
        ),
      );

    const propose = (
      action: 'CREATE' | 'UPDATE',
      targetEntityId: string,
      updates: Record<string, unknown>,
    ) =>
      proposals.create(organizationId, projectId, authorId, {
        type: 'SINGLE',
        action,
        targetEntityId,
        targetEntityType: 'TASK',
        title: 'Change a Test',
        eli5: 'Changes a Test.',
        updates,
        influences: [],
        requestorContext: {
          userId: authorId,
          organizationId,
          toolName: 'edit_work_item',
          timestamp: new Date().toISOString(),
          source: 'agent',
        },
      } as unknown as StampedCreateProposalDto);

    /** The change set an agent's edit_work_item call submits. */
    const statusChangeSet = (id: string, status: string) => {
      const root = { refType: 'existing', id } as const;
      return {
        root,
        operations: [{ op: 'workItem.update', ref: root, status }],
      } satisfies WorkItemChangeSetValidationRequest;
    };

    const approve = (proposalId: string) =>
      approval.approve(proposalId, organizationId, projectId, reviewerId);

    const statusOf = async (id: string) =>
      (await prisma.task.findUniqueOrThrow({ where: { id } })).status;

    it('starts a Test as Draft, created directly or from an approved agent proposal', async () => {
      const direct = await createDirectly();
      expect(await statusOf(direct.id)).toBe('Draft');

      const proposal = await propose(
        'CREATE',
        '00000000-0000-0000-0000-000000000000',
        { name: 'Declined card', type: 'TEST' },
      );
      const result = await approve(proposal.id);
      expect(result.enacted).toBe(true);
      expect(await statusOf(result.resultingEntityId!)).toBe('Draft');
    });

    it.each(['Ready', 'Paused', 'Draft', 'ARCHIVED'])(
      'lets an agent propose %s, applied once a person approves',
      async (status) => {
        const test = await createDirectly();
        if (status === 'Draft') {
          await tasks.update(organizationId, null, test.id as TaskId, {
            status: 'Ready',
          });
        }
        const before = await statusOf(test.id);

        const proposal = await propose(
          'UPDATE',
          test.id,
          statusChangeSet(test.id, status),
        );
        expect(await statusOf(test.id)).toBe(before);

        await approve(proposal.id);
        expect(await statusOf(test.id)).toBe(status);
      },
    );

    it.each(['BACKLOG', 'ACTIVE', 'ON_HOLD'])(
      'refuses an agent proposal for the removed status %s and names the allowed ones',
      async (status) => {
        const test = await createDirectly();

        for (const updates of [{ status }, statusChangeSet(test.id, status)]) {
          const refusal = await propose('UPDATE', test.id, updates).then(
            () => undefined,
            (error: { getResponse?: () => unknown; message: string }) =>
              JSON.stringify(error.getResponse?.() ?? error.message),
          );
          expect(refusal).toMatch(/Draft.*Ready.*Paused/);
        }
        expect(await statusOf(test.id)).toBe('Draft');
      },
    );
  });
});
