import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { TaskService } from '../task.service';
import { WorkItemTypeRegistryService } from '../work-item-type-registry.service';
import { WorkItemParentageValidator } from '../work-item-parentage-validator.service';
import { PlanHierarchyRollupService } from '../plan-hierarchy-rollup.service';
import { WorkItemGraphParticipationComposer } from '../work-item-graph-participation';
import type { OrganizationId, ProjectId, TaskId } from '../../../types';
import type { CreateTaskDto } from '@hey-hey/contracts/api/models';
import { WorkItemTypeEffectiveSource } from '@hey-hey/contracts/api/models';
import { compareTestTreeOrder, leafTestIdsInTreeOrder } from '../test-suite';

const describeDatabase =
  process.env.RUN_TEST_ITEM_DB_TESTS === '1' ? describe : describe.skip;

/**
 * Runs against a database migrated through every shipped migration, so the
 * canonical Test registration and the placements are exercised as shipped.
 */
describeDatabase('Test work items on the migrated database', () => {
  const prisma = new PrismaService();
  const organizationId = randomUUID() as OrganizationId;
  const projectId = randomUUID() as ProjectId;
  let tasks: TaskService;
  let registry: WorkItemTypeRegistryService;
  const ids: string[] = [];
  const external = {
    publishInTransaction: jest.fn().mockResolvedValue(null),
    publish: jest.fn(),
  };
  // TaskService calls planHierarchyRollupService.rollUp after every create.
  // The real service runs; its dependency is only reached for Plans, which
  // these Tests never sit under, so reaching it would be a failure.
  const planDependencies = {
    outgoing: jest.fn().mockRejectedValue(new Error('unexpected')),
  };

  beforeAll(async () => {
    await prisma.$connect();
    const database = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      'SELECT current_database() AS name',
    );
    expect(database[0]?.name).toMatch(/^hey_hey_wt_/);
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: 'Test item fixture',
        slug: `test-item-${organizationId}`,
      },
    });
    await prisma.project.create({
      data: { id: projectId, organizationId, name: 'Test item fixture' },
    });

    registry = new WorkItemTypeRegistryService(prisma, {} as never);
    await registry.refresh();
    const edges = { findIncident: jest.fn().mockResolvedValue([]) };
    tasks = new TaskService(
      prisma,
      external as never,
      {} as never,
      new PlanHierarchyRollupService(planDependencies as never),
      {} as never,
      {} as never,
      registry,
      new WorkItemParentageValidator(registry),
      new WorkItemGraphParticipationComposer(prisma, edges as never),
    );
  }, 30000);

  afterAll(async () => {
    await prisma.taskSectionHistory.deleteMany({
      where: { taskId: { in: ids } },
    });
    await prisma.taskSection.deleteMany({ where: { taskId: { in: ids } } });
    await prisma.task.deleteMany({
      where: { id: { in: ids }, parentTaskId: { not: null } },
    });
    await prisma.task.deleteMany({ where: { id: { in: ids } } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  async function create(input: CreateTaskDto) {
    const task = await prisma.$transaction((tx) =>
      tasks.createInTransaction(tx, organizationId, null, input, projectId),
    );
    ids.push(task.id);
    return task;
  }

  const feature = (
    name: string,
    initialRequirements?: Array<{ statement: string }>,
  ) => create({ name, type: 'FEATURE', tag: 'product', initialRequirements });

  /** The Feature's stored requirements, as the citation editor reads them. */
  const requirementsOf = async (featureId: string) => {
    const reopened = await read(featureId);
    const stored = reopened?.sections?.find(
      (section) => section.key === 'requirements',
    )?.materializedMarkdown;

    return (
      JSON.parse(stored!) as {
        records: Array<{ id: string; statement: string }>;
      }
    ).records;
  };

  const read = (id: string) => tasks.findOne(organizationId, id as TaskId);

  it('registers the built-in Test type as a canonical definition', async () => {
    expect(
      await prisma.workItemTypeTemplate.count({ where: { typeKey: 'TEST' } }),
    ).toBe(1);

    const summary = registry.getDefinition(projectId, 'TEST');

    expect(summary?.effectiveSource).toBe(
      WorkItemTypeEffectiveSource.Canonical,
    );
    expect(summary?.definition.allowedParentTypes).toEqual(
      expect.arrayContaining(['FEATURE', 'TEST']),
    );
    expect(summary?.definition.capabilities?.requiresParent).toBe(false);
  });

  it('creates a Test under a Feature, under a Test and at the top level', async () => {
    const checkout = await feature('Checkout');

    const underFeature = await create({
      name: 'Checkout suite',
      type: 'TEST',
      parentTaskId: checkout.id,
    });
    const underTest = await create({
      name: 'Pays by card',
      type: 'TEST',
      parentTaskId: underFeature.id,
    });
    const topLevel = await create({
      name: 'Smoke',
      type: 'TEST',
    });

    const reopened = await Promise.all(
      [underFeature, underTest, topLevel].map((placed) => read(placed.id)),
    );
    expect(
      reopened.map((item) => ({
        name: item?.name,
        type: item?.type,
        parentTaskId: item?.parentTaskId,
      })),
    ).toEqual([
      {
        name: 'Checkout suite',
        type: 'TEST',
        parentTaskId: checkout.id,
      },
      {
        name: 'Pays by card',
        type: 'TEST',
        parentTaskId: underFeature.id,
      },
      { name: 'Smoke', type: 'TEST', parentTaskId: null },
    ]);
  });

  it('saves and reopens a Test that cites a real requirement on each of two Features', async () => {
    const checkout = await feature('Checkout', [
      { statement: 'Order totals include tax for the delivery country.' },
    ]);
    const payments = await feature('Payments', [
      { statement: 'A declined card never creates an order.' },
    ]);

    // What the citation editor offers: each Feature's own stored requirements.
    const [taxRequirement] = await requirementsOf(checkout.id);
    const [declinedRequirement] = await requirementsOf(payments.id);
    expect(taxRequirement?.statement).toContain('include tax');
    const citations = {
      citations: [
        { featureId: checkout.id, requirementId: taxRequirement!.id },
        { featureId: payments.id, requirementId: declinedRequirement!.id },
      ],
    };

    const test = await create({
      name: 'Pays for the order',
      type: 'TEST',
      parentTaskId: checkout.id,
      sections: [
        { key: 'steps', content: 'Pay for a basket.' },
        { key: 'requirements', content: JSON.stringify(citations) },
      ],
    });

    // Reopen: every citation resolves to its Feature and to that Feature's
    // current statement, which lives only on the Feature.
    const reopened = await read(test.id);
    const saved = JSON.parse(
      reopened!.sections!.find((section) => section.key === 'requirements')!
        .materializedMarkdown!,
    ) as typeof citations;
    expect(saved).toEqual(citations);

    const resolved = await Promise.all(
      saved.citations.map(async (citation) => {
        const owner = await read(citation.featureId);
        const requirement = (await requirementsOf(citation.featureId)).find(
          (record) => record.id === citation.requirementId,
        );

        return {
          featureId: owner?.id,
          featureType: owner?.type,
          featureName: owner?.name,
          statement: requirement?.statement,
        };
      }),
    );
    expect(resolved).toEqual([
      {
        featureId: checkout.id,
        featureType: 'FEATURE',
        featureName: 'Checkout',
        statement: 'Order totals include tax for the delivery country.',
      },
      {
        featureId: payments.id,
        featureType: 'FEATURE',
        featureName: 'Payments',
        statement: 'A declined card never creates an order.',
      },
    ]);

    // Editing the citations and reopening keeps what was saved.
    const onlyPayments = { citations: [citations.citations[1]!] };
    await tasks.update(organizationId, null, test.id as TaskId, {
      sections: [
        { key: 'requirements', content: JSON.stringify(onlyPayments) },
      ],
    });
    const afterEdit = (await read(test.id))?.sections?.find(
      (section) => section.key === 'requirements',
    )?.materializedMarkdown;
    expect(JSON.parse(afterEdit!)).toEqual(onlyPayments);

    await expect(
      create({
        name: 'Free text citation',
        type: 'TEST',
        sections: [{ key: 'requirements', content: 'The checkout rule' }],
      }),
    ).rejects.toThrow();
  });

  it('reports a suite from child Tests only and follows adding and removing the last one', async () => {
    const suite = await create({ name: 'Suite', type: 'TEST' });
    expect((await read(suite.id))?.isTestSuite).toBe(false);

    const child = await create({
      name: 'Leaf',
      type: 'TEST',
      parentTaskId: suite.id,
    });
    expect((await read(suite.id))?.isTestSuite).toBe(true);
    expect((await read(child.id))?.isTestSuite).toBe(false);

    await prisma.task.update({
      where: { id: child.id },
      data: { archivedAt: new Date() },
    });
    expect((await read(suite.id))?.isTestSuite).toBe(false);
  });

  it('keeps leaf order stable when names oppose creation order and timestamps tie', async () => {
    const suite = await create({ name: 'Ordered', type: 'TEST' });
    const zulu = await create({
      name: 'Zulu',
      type: 'TEST',
      parentTaskId: suite.id,
    });
    const alpha = await create({
      name: 'Alpha',
      type: 'TEST',
      parentTaskId: suite.id,
    });
    const sharedInstant = new Date('2026-11-24T10:00:00.000Z');
    await prisma.task.updateMany({
      where: { id: { in: [zulu.id, alpha.id] } },
      data: { createdAt: sharedInstant },
    });

    const children = await prisma.task.findMany({
      where: { parentTaskId: suite.id },
      select: { id: true, createdAt: true },
    });
    const node = {
      id: suite.id,
      createdAt: new Date(),
      children: children.map((child) => ({ ...child, children: [] })),
    };
    const expected = [zulu.id, alpha.id].sort();

    expect(leafTestIdsInTreeOrder(node)).toEqual(expected);
    expect(
      [...children].sort(compareTestTreeOrder).map((child) => child.id),
    ).toEqual(expected);
  });
});
