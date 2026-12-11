import { randomUUID } from 'node:crypto';
import { ReadRestriction } from '@hey-hey/contracts/api/models';
import {
  startInMemoryPostgres,
  type InMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  ReadPolicyContext,
  readPolicyFor,
} from '../../../read-restriction/read-policy';
import type { OrganizationId, ProjectId } from '../../../types';
import { TaskService } from '../task.service';
import { WorkItemTypeRegistryService } from '../work-item-type-registry.service';

jest.setTimeout(180_000);

describe('linked work item history in PostgreSQL', () => {
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID() as OrganizationId;
  const projectId = randomUUID() as ProjectId;
  let database: InMemoryPostgres | undefined;
  let prisma: PrismaService;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.db.organization.create({
      data: { id: organizationId, name: 'History', slug: organizationId },
    });
    await prisma.db.project.create({
      data: { id: projectId, organizationId, name: 'History' },
    });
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

  it('returns the same authorized completion history from both list reads and every live placement', async () => {
    const create = (
      name: string,
      type: string,
      status = 'ACTIVE',
      parentTaskId?: string,
      identity?: { entityType: 'TASK' | 'SERVICE'; entityId: string },
    ) =>
      prisma.db.task.create({
        data: {
          id: randomUUID(),
          name,
          type,
          status,
          organizationId,
          projectId,
          parentTaskId,
          ...(type === 'DIAGRAM_ELEMENT'
            ? {
                sections: {
                  create: {
                    key: 'diagramElementMetadata',
                    order: 1,
                    materializedMarkdown: JSON.stringify({
                      role: 'COMPONENT',
                      canonicalReference: identity,
                    }),
                  },
                },
              }
            : {}),
        },
      });

    const registry = new WorkItemTypeRegistryService(prisma, {} as never);
    await registry.refresh();
    const standard = registry.getDefinition(projectId, 'STANDARD')?.definition;
    const completedStatus = standard?.statuses.find(
      ({ meaning }) => meaning?.kind === 'COMPLETED',
    );
    if (!standard || !completedStatus) {
      throw new Error(
        'The migrated Standard Task definition has no completed status',
      );
    }
    await prisma.$transaction((tx) =>
      registry.updateAcceptedDefinitionInTransaction(
        tx,
        'STANDARD',
        {
          ...standard,
          statuses: [
            ...standard.statuses,
            { ...completedStatus, name: 'SHIPPED' },
          ],
        },
        projectId,
        organizationId,
      ),
    );
    await registry.refresh();

    const [diagram, secondDiagram, archivedDiagram, feature] =
      await Promise.all([
        create('Input processing', 'DIAGRAM'),
        create('Ingress', 'DIAGRAM'),
        create('Retired ingress', 'DIAGRAM', 'ARCHIVED'),
        create('Import data', 'FEATURE'),
      ]);
    const identity = await create(
      'Normalize records',
      'DIAGRAM_ELEMENT',
      'ACTIVE',
      diagram.id,
    );
    const elementRef = { entityType: 'TASK' as const, entityId: identity.id };
    const service = await prisma.db.service.create({
      data: {
        id: randomUUID(),
        name: 'Import API',
        organizationId,
        projectId,
        tags: [],
      },
    });
    const serviceRef = { entityType: 'SERVICE' as const, entityId: service.id };
    const [placement, retiredPlacement, serviceOne, serviceTwo] =
      await Promise.all([
        create(
          'Normalize records',
          'DIAGRAM_ELEMENT',
          'ACTIVE',
          secondDiagram.id,
          elementRef,
        ),
        create(
          'Normalize records',
          'DIAGRAM_ELEMENT',
          'ACTIVE',
          archivedDiagram.id,
          elementRef,
        ),
        create(
          'Import API',
          'DIAGRAM_ELEMENT',
          'ACTIVE',
          diagram.id,
          serviceRef,
        ),
        create(
          'Import API',
          'DIAGRAM_ELEMENT',
          'ACTIVE',
          secondDiagram.id,
          serviceRef,
        ),
      ]);

    const [
      older,
      firstTie,
      secondTie,
      noEvent,
      hidden,
      dropped,
      retired,
      serviceWork,
    ] = await Promise.all([
      create('Accept CSV headers', 'STANDARD', 'COMPLETED', feature.id),
      create('Normalize whitespace', 'STANDARD', 'SHIPPED', feature.id),
      create('Parse quoted fields', 'STANDARD', 'COMPLETED', feature.id),
      create('Initial imports', 'STANDARD', 'COMPLETED', feature.id),
      create('Restricted eval', 'EVAL', 'COMPLETED', feature.id),
      create('Retired task', 'STANDARD', 'ARCHIVED', feature.id),
      create('Removed parser', 'STANDARD', 'COMPLETED', feature.id),
      create('Expose import health', 'STANDARD', 'COMPLETED', feature.id),
    ]);
    const recordCompletion = (
      id: string,
      day: number,
      previousStatus = 'ACTIVE',
      newStatus = 'COMPLETED',
    ) =>
      prisma.db.outboxEvent.create({
        data: {
          id: randomUUID(),
          aggregateId: id,
          aggregateType: 'task',
          eventType: 'task.status_changed',
          correlationId: randomUUID(),
          sourceService: 'api',
          sourceMethod: 'transition',
          partitionKey: id,
          organizationId,
          projectId,
          createdAt: new Date(Date.UTC(2026, 10, day)),
          payload: { previousStatus, newStatus },
        },
      });
    await Promise.all([
      recordCompletion(older.id, 1),
      recordCompletion(firstTie.id, 2, 'ACTIVE', 'SHIPPED'),
      recordCompletion(firstTie.id, 3, 'COMPLETED', 'SHIPPED'),
      recordCompletion(secondTie.id, 2),
      recordCompletion(dropped.id, 8),
      recordCompletion(retired.id, 9),
    ]);

    const link = (sourceNodeId: string, targetNodeId: string) => ({
      id: randomUUID(),
      sourceNodeId,
      sourceEntityType: 'TASK',
      targetNodeId,
      targetEntityType: 'TASK',
      type: 'FULFILLED_BY',
    });
    const links = [
      link(identity.id, older.id),
      link(identity.id, firstTie.id),
      link(placement.id, firstTie.id),
      link(placement.id, secondTie.id),
      link(placement.id, noEvent.id),
      link(identity.id, hidden.id),
      link(identity.id, dropped.id),
      link(retiredPlacement.id, retired.id),
      link(serviceTwo.id, serviceWork.id),
    ];
    const edges = {
      findIncident: async (
        _org: string,
        _project: string,
        { nodeIds }: { nodeIds: Set<string> },
      ) =>
        links.filter(
          (edge) =>
            nodeIds.has(edge.sourceNodeId) || nodeIds.has(edge.targetNodeId),
        ),
    };
    const tasks = new TaskService(
      prisma,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      edges as never,
      registry,
      {} as never,
      {} as never,
    );
    const options = (relatedEntityId: string, limit = 3) => ({
      relatedEntityId,
      relatedEntityType: 'TASK' as const,
      includeSamePart: true,
      projectId,
      userToken: 'project-token',
      edgeTypes: ['FULFILLED_BY' as const],
      statusMeaning: 'COMPLETED' as const,
      sortBy: 'completedAt' as const,
      taskType: 'STANDARD',
      limit,
    });
    const expected = [firstTie.id, secondTie.id]
      .sort()
      .reverse()
      .concat(older.id);
    const origin = await tasks.findAll(
      organizationId,
      undefined,
      options(identity.id),
    );
    expect(origin.map(({ id }) => id)).toEqual(expected);
    expect(origin[0]?.completedAt).toBe('2026-11-02T00:00:00.000Z');
    const other = await tasks.findAllByOrganizationForAdapter(
      organizationId,
      options(placement.id, 4),
    );
    expect(other.map(({ id }) => id)).toEqual([...expected, noEvent.id]);
    expect(other[3]?.completedAt).toBeNull();
    const serviceHistory = await tasks.findAllByOrganizationForAdapter(
      organizationId,
      options(serviceOne.id),
    );
    expect(serviceHistory.map(({ id }) => id)).toEqual([serviceWork.id]);
    const restricted = await ReadPolicyContext.run(
      readPolicyFor(ReadRestriction.EvalTarget),
      () =>
        tasks.findAll(organizationId, undefined, {
          ...options(identity.id, 10),
          taskType: undefined,
          statusMeaning: undefined,
        }),
    );
    expect(restricted.map(({ id }) => id)).toEqual([...expected, noEvent.id]);
  });
});
