import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Logger } from '@nestjs/common';
import type {
  FeatureRequirementTestsNotWanted,
  TestCheckedItem,
} from '@hey-hey/contracts/api/models';
import {
  startInMemoryPostgres,
  type InMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import type {
  AgentEdge,
  BatchCreateAgentEdgeResult,
  CreateAgentEdgeDto,
  FindIncidentAgentEdgesRequest,
} from '../../../generated/graphs';
import { PrismaService } from '../../../prisma/prisma.service';
import type { OrganizationId, ProjectId, TaskId } from '../../../types';
import { createCheckedItemFingerprinter } from '../test-checked-item-fingerprints';
import { backfillTestCheckedItems } from '../test-checked-items-backfill';
import { planTestCheckedItems } from '../test-checked-items-plan';
import {
  checkedItemKey,
  readTestCheckedItems,
  stampTestCheckedItems,
  testChecksEdgeId,
  testWordingFingerprint,
} from '../test-checked-items';
import { TaskService } from '../task.service';
import { WorkItemParentageValidator } from '../work-item-parentage-validator.service';
import { WorkItemGraphParticipationComposer } from '../work-item-graph-participation';
import { findTestsCheckingItem } from '../tests-checking-item';
import { validateTestRequirementCitationsContent } from '../test-requirement-citations.validator';
import { WorkItemTypeRegistryService } from '../work-item-type-registry.service';

/** Graph at its network boundary: records what Hey Hey asks it to store. */
class FakeGraph {
  readonly created: CreateAgentEdgeDto[] = [];
  readonly incidentRequests: FindIncidentAgentEdgesRequest[] = [];
  readonly deleted: string[] = [];
  connections: AgentEdge[] = [];
  /** Runs once before a batch is stored, to interleave another writer. */
  beforeCreate?: (dtos: readonly CreateAgentEdgeDto[]) => Promise<void>;

  async createBatch(
    _organizationId: OrganizationId,
    _projectId: ProjectId,
    dtos: readonly CreateAgentEdgeDto[],
  ): Promise<BatchCreateAgentEdgeResult[]> {
    const interleave = this.beforeCreate;
    this.beforeCreate = undefined;
    await interleave?.(dtos);
    this.created.push(...dtos);
    return dtos.map((dto, index) => ({
      index,
      success: true,
      edge: {
        id: dto.id!,
        sourceNodeId: dto.sourceNodeId,
        targetNodeId: dto.targetNodeId,
        type: dto.type,
        reasoning: dto.reasoning,
        createdAt: '2026-11-30T00:00:00.000Z',
        updatedAt: '2026-11-30T00:00:00.000Z',
      },
    }));
  }

  async delete(
    _organizationId: OrganizationId,
    _projectId: ProjectId,
    edgeId: string,
  ): Promise<void> {
    this.deleted.push(edgeId);
  }

  async findIncident(
    _organizationId: OrganizationId,
    _projectId: ProjectId,
    request: FindIncidentAgentEdgesRequest,
  ): Promise<AgentEdge[]> {
    this.incidentRequests.push(request);
    return this.connections.filter(
      (edge) =>
        [...request.types].some((type) => type === edge.type) &&
        (request.nodeIds.has(edge.sourceNodeId) ||
          request.nodeIds.has(edge.targetNodeId)),
    );
  }
}

const requirementsSection = (
  records: Array<{
    id: string;
    statement: string;
    testsNotWanted?: FeatureRequirementTestsNotWanted;
  }>,
) =>
  JSON.stringify({
    records: records.map((record) => ({
      ...record,
      designedBy: [],
      fulfilledBy: [],
      contracts: [],
    })),
  });

describe('Test checked items on real stored data', () => {
  const previousDatabaseUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID() as OrganizationId;
  const projectId = randomUUID() as ProjectId;
  const logger = new Logger('test-checked-items');
  let database: InMemoryPostgres;
  let prisma: PrismaService;

  const checkout = {
    id: randomUUID(),
    tax: randomUUID(),
    currency: randomUUID(),
  };
  const accounts = { id: randomUUID(), signIn: randomUUID() };
  const mockupId = randomUUID();

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: 'Checked items fixture',
        slug: `checked-items-${organizationId}`,
      },
    });
    await prisma.project.create({
      data: { id: projectId, organizationId, name: 'Checked items fixture' },
    });

    await createItem(checkout.id, 'FEATURE', 'Checkout', [
      ['description', 'People pay for their basket in one step.'],
      [
        'requirements',
        requirementsSection([
          { id: checkout.tax, statement: 'Totals include tax.' },
          { id: checkout.currency, statement: 'Totals show the currency.' },
        ]),
      ],
    ]);
    await createItem(accounts.id, 'FEATURE', 'Accounts', [
      ['description', 'People sign in to keep their basket.'],
      [
        'requirements',
        requirementsSection([
          { id: accounts.signIn, statement: 'A person can sign in by email.' },
        ]),
      ],
    ]);
    await createItem(mockupId, 'mockup', 'Checkout screen', [
      ['purpose', 'Shows the totals before payment.'],
      ['mockup', '<main><p>Total: 12.00 EUR</p></main>'],
    ]);
  }, 180_000);

  afterAll(async () => {
    await prisma.$disconnect();
    await database.close();
    process.env.PROJECT_DATABASE_URL = previousDatabaseUrl;
  });

  async function createItem(
    id: string,
    type: string,
    name: string,
    sections: Array<[string, string]>,
  ): Promise<void> {
    await prisma.task.create({
      data: {
        id,
        name,
        type,
        organizationId,
        projectId,
        sections: {
          create: sections.map(([key, materializedMarkdown], order) => ({
            key,
            order,
            materializedMarkdown,
          })),
        },
      },
    });
  }

  async function setSection(id: string, key: string, content: string) {
    await prisma.taskSection.update({
      where: { taskId_key: { taskId: id, key } },
      data: { materializedMarkdown: content },
    });
  }

  const fingerprinter = (graph = new FakeGraph()) =>
    createCheckedItemFingerprinter({
      db: prisma,
      organizationId,
      projectId,
      readDiagramConnections: (nodeIds) =>
        graph.findIncident(organizationId, projectId, {
          nodeIds: new Set(nodeIds),
          types: new Set(['STANDARD', 'CONDITIONAL', 'LOOP']),
        }),
    });

  async function fingerprintOf(entry: TestCheckedItem): Promise<string> {
    const result = await fingerprinter()([entry]);
    return result.get(checkedItemKey(entry))!;
  }

  it('ships the Test type with the widened checked-item wording', async () => {
    const registry = new WorkItemTypeRegistryService(prisma, {} as never);
    await registry.refresh();
    const section = registry
      .getDefinition(projectId, 'TEST')
      ?.definition.sections.find(({ key }) => key === 'requirements');

    expect(section?.label).toBe('What this Test checks');
    expect(section?.writingStandard).toContain('"part":"CONTENT"');
    expect(section?.writingStandard).toContain('never write a `snapshot`');
    expect(section?.writingStandard).toContain('a single Diagram Element');
  });

  it('adds optional goal and assumptions before the steps, keeping what a project customized', async () => {
    const shipped = await prisma.workItemTypeTemplate.findUniqueOrThrow({
      where: { typeKey: 'TEST' },
    });
    type Section = { key: string; label: string; required: boolean };
    const shippedSections = shipped.sectionDefinitions as unknown as Section[];
    expect(shippedSections.map(({ key }) => key)).toEqual([
      'purpose',
      'scope',
      'goal',
      'assumptions',
      'steps',
      'expectedOutcome',
      'requirements',
    ]);
    expect(shippedSections.some(({ required }) => required)).toBe(false);

    const customizedProjectId = randomUUID();
    await prisma.project.create({
      data: { id: customizedProjectId, organizationId, name: 'Own Test type' },
    });
    const ownGoal = { key: 'goal', kind: 'markdown', label: 'Our goal' };
    const ownRequirements = {
      key: 'requirements',
      kind: 'json',
      label: 'Ours',
    };
    const {
      id: _id,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      ...definition
    } = shipped;
    const customized = await prisma.workItemType.create({
      data: {
        ...(definition as object),
        projectId: customizedProjectId,
        sectionDefinitions: [
          ...shippedSections.filter(({ key }) => key === 'steps'),
          ownGoal,
          ownRequirements,
        ],
      } as never,
    });
    const migration = readFileSync(
      resolve(
        process.cwd(),
        'db/flyway/V2026.12.20.090046__add_test_goal_and_assumptions.sql',
      ),
      'utf8',
    );
    // The shipped run left its session-local function on this one connection.
    await prisma.$executeRawUnsafe(
      'DROP FUNCTION IF EXISTS pg_temp.add_test_goal_and_assumptions(jsonb)',
    );
    for (const statement of migration.split(/;\n\n/)) {
      await prisma.$executeRawUnsafe(statement);
    }

    const migrated = await prisma.workItemType.findUniqueOrThrow({
      where: { id: customized.id },
    });
    const sections = migrated.sectionDefinitions as unknown as Section[];
    expect(sections.map(({ key }) => key)).toEqual([
      'assumptions',
      'steps',
      'goal',
      'requirements',
    ]);
    expect(sections[2]).toEqual(ownGoal);
    expect(sections[3]).toEqual(ownRequirements);
    expect(
      await prisma.workItemTypeTemplate.findUniqueOrThrow({
        where: { typeKey: 'TEST' },
      }),
    ).toEqual(shipped);
  });

  it('rechecks a leaf Test before launch, including changed and removed checked content', async () => {
    const registry = new WorkItemTypeRegistryService(prisma, {} as never);
    await registry.refresh();
    const graph = new FakeGraph();
    const tasks = new TaskService(
      prisma,
      { publishInTransaction: jest.fn().mockResolvedValue(null) } as never,
      {} as never,
      {} as never,
      {} as never,
      graph as never,
      registry,
      new WorkItemParentageValidator(registry),
      new WorkItemGraphParticipationComposer(prisma, graph as never),
    );
    const featureId = randomUUID();
    const requirementId = randomUUID();
    const designId = randomUUID();
    await createItem(featureId, 'FEATURE', 'Order totals', [
      [
        'requirements',
        requirementsSection([
          { id: requirementId, statement: 'Totals include tax.' },
        ]),
      ],
    ]);
    await createItem(designId, 'mockup', 'Order total display', [
      ['mockup', '<main>Total including VAT</main>'],
    ]);
    const tax = { featureId: featureId, requirementId: requirementId };
    const screen = { itemId: designId, part: 'CONTENT' as const };
    const citations = await stampTestCheckedItems({
      prior: [],
      next: [tax, screen],
      fingerprint: fingerprinter(),
      takenAt: new Date(),
    });
    const testId = randomUUID() as TaskId;
    await createItem(testId, 'TEST', 'Verify checkout tax', [
      ['steps', 'Place a taxable order.'],
      ['expectedOutcome', 'The order includes VAT.'],
      ['requirements', JSON.stringify(citations)],
    ]);
    const check = () =>
      tasks.getTestRunFreshness(organizationId, projectId, testId, null);
    const first = await check();
    expect(first).toMatchObject({ changedItems: [], scriptState: 'NONE' });
    await setSection(
      featureId,
      'requirements',
      requirementsSection([
        { id: requirementId, statement: 'Totals include tax.' },
        { id: randomUUID(), statement: 'Show the currency symbol.' },
      ]),
    );
    await prisma.task.update({
      where: { id: designId },
      data: { name: 'Renamed checkout screen' },
    });
    expect((await check()).revision).toBe(first.revision);
    const scriptVersion = new Date().toISOString();
    const generated = await prisma.report.create({
      data: {
        organizationId,
        projectId,
        reportType: 'TEST_REPORT',
        audience: 'PROJECT_VISIBLE',
        payload: {
          script: {
            path: 'tests/vat.spec.ts',
            commit: 'a'.repeat(40),
            testVersion: scriptVersion,
            wordingFingerprint: testWordingFingerprint(
              'Place a taxable order.',
              'The order includes VAT.',
              '',
            ),
          },
        },
        reportEntities: {
          create: { entityType: 'TASK', entityId: testId, relation: 'PRIMARY' },
        },
      },
    });
    const withScript = await check();
    expect(withScript).toMatchObject({
      scriptState: 'CURRENT',
      scriptVersion,
      scriptPath: 'tests/vat.spec.ts',
    });
    await prisma.report.create({
      data: {
        organizationId,
        projectId,
        reportType: 'TEST_REPORT',
        audience: 'PROJECT_VISIBLE',
        payload: {
          outcome: 'FAILED',
          failureReason:
            'The generated script provenance does not match the captured Test wording and version.',
          freshness: withScript,
          summary: `Rejected script.\nScript: tests/rejected.spec.ts at ${'b'.repeat(40)} (Test version 2026-11-20T00:00:00.000Z).`,
        },
        reportEntities: {
          create: { entityType: 'TASK', entityId: testId, relation: 'PRIMARY' },
        },
      },
    });
    expect(await check()).toMatchObject({
      scriptState: 'CURRENT',
      scriptVersion,
      scriptPath: 'tests/vat.spec.ts',
      scriptCommit: 'a'.repeat(40),
    });
    await prisma.task.update({
      where: { id: testId },
      data: { name: 'Checkout totals' },
    });
    expect((await check()).revision).toBe(withScript.revision);
    await prisma.report.update({
      where: { id: generated.id },
      data: {
        payload: {
          summary: `All checks passed.\nScript: tests/vat.spec.ts at ${'a'.repeat(40)} (Test version ${scriptVersion}).`,
        },
      },
    });
    expect(await check()).toMatchObject({
      scriptState: 'CURRENT',
      scriptVersion,
      scriptCommit: 'a'.repeat(40),
    });
    // A goal changes nothing a script does; assumptions are set up by it.
    await prisma.taskSection.create({
      data: {
        taskId: testId,
        key: 'goal',
        order: 3,
        materializedMarkdown: 'Show that orders are taxed.',
      },
    });
    await prisma.report.update({
      where: { id: generated.id },
      data: {
        payload: {
          script: {
            path: 'tests/vat.spec.ts',
            commit: 'a'.repeat(40),
            testVersion: scriptVersion,
            wordingFingerprint: first.wordingFingerprint,
          },
        },
      },
    });
    expect((await check()).scriptState).toBe('CURRENT');
    const assumptions = await prisma.taskSection.create({
      data: {
        taskId: testId,
        key: 'assumptions',
        order: 4,
        materializedMarkdown: 'The shop charges VAT.',
      },
    });
    expect((await check()).scriptState).toBe('OLDER');
    await prisma.taskSection.delete({ where: { id: assumptions.id } });
    await prisma.report.update({
      where: { id: generated.id },
      data: {
        payload: {
          summary: `All checks passed.\nScript: tests/vat.spec.ts at ${'a'.repeat(40)} (Test version ${scriptVersion}).`,
        },
      },
    });
    await setSection(
      testId,
      'expectedOutcome',
      'The order includes VAT and fees.',
    );
    // A legacy report whose source wording cannot be recovered still requires a decision.
    expect(await check()).toMatchObject({
      changedItems: [],
      scriptState: 'UNKNOWN',
      scriptVersion,
    });
    await prisma.report.update({
      where: { id: generated.id },
      data: {
        payload: {
          script: {
            path: 'tests/vat.spec.ts',
            commit: 'a'.repeat(40),
            testVersion: scriptVersion,
            wordingFingerprint: testWordingFingerprint(
              'Place a taxable order.',
              'The order includes VAT.',
              '',
            ),
          },
        },
      },
    });
    expect(await check()).toMatchObject({
      changedItems: [],
      scriptState: 'OLDER',
      scriptVersion,
    });

    // Later runs record the script they used, saved to a branch or not.
    const recordRun = (script: Record<string, string>) =>
      prisma.report.create({
        data: {
          organizationId,
          projectId,
          reportType: 'TEST_REPORT',
          audience: 'PROJECT_VISIBLE',
          payload: { freshness: withScript, script },
          reportEntities: {
            create: {
              entityType: 'TASK',
              entityId: testId,
              relation: 'PRIMARY',
            },
          },
        },
      });
    const currentWording = (await check()).wordingFingerprint;
    const found = {
      path: 'tests/vat.spec.ts',
      commit: 'c'.repeat(40),
      testVersion: scriptVersion,
      wordingFingerprint: first.wordingFingerprint,
      origin: 'FOUND',
    };
    const uncommitted = {
      path: 'tests/vat.spec.ts',
      testVersion: scriptVersion,
      wordingFingerprint: currentWording,
      origin: 'WRITTEN',
    };
    const fixedReport = await recordRun(found);
    expect(await check()).toMatchObject({
      scriptState: 'OLDER',
      scriptCommit: 'c'.repeat(40),
    });
    // Nothing holds this wording yet, so there is no commit to bring over.
    const unsavedReport = await recordRun(uncommitted);
    const unsaved = await check();
    expect(unsaved).toMatchObject({
      scriptState: 'CURRENT',
      scriptPath: 'tests/vat.spec.ts',
    });
    expect(unsaved).not.toHaveProperty('scriptCommit');
    await prisma.report.update({
      where: { id: fixedReport.id },
      data: {
        payload: {
          freshness: withScript,
          script: { ...found, wordingFingerprint: currentWording },
        },
      },
    });
    expect(await check()).toMatchObject({
      scriptState: 'CURRENT',
      scriptCommit: 'c'.repeat(40),
    });
    for (const { id } of [fixedReport, unsavedReport]) {
      await prisma.report.update({
        where: { id },
        data: { payload: { freshness: withScript } },
      });
    }

    await setSection(
      featureId,
      'requirements',
      requirementsSection([
        { id: randomUUID(), statement: 'Show the currency symbol.' },
      ]),
    );
    const behind = await check();
    expect(behind.changedItems).toEqual([
      {
        item: citations.citations[0],
        label: 'Removed requirement on Order totals',
      },
    ]);
    expect(behind.revision).not.toBe(first.revision);
    await setSection(designId, 'mockup', '<main>A different checkout</main>');
    expect((await check()).changedItems.map((row) => row.item)).toEqual(
      citations.citations,
    );
    await setSection(
      featureId,
      'requirements',
      requirementsSection([
        { id: requirementId, statement: 'Totals include all local taxes.' },
      ]),
    );
    await expect(
      tasks.confirmTestRunFreshness(
        organizationId,
        projectId,
        testId,
        null,
        behind.revision,
      ),
    ).rejects.toThrow('comparison changed');
    const reviewed = await check();
    await tasks.confirmTestRunFreshness(
      organizationId,
      projectId,
      testId,
      null,
      reviewed.revision,
    );
    expect(await check()).toMatchObject({
      changedItems: [],
      scriptState: 'OLDER',
    });
    await prisma.task.update({
      where: { id: testId },
      data: { archivedAt: new Date() },
    });
  });

  it('changes a requirement snapshot only when that requirement is reworded', async () => {
    const tax = { featureId: checkout.id, requirementId: checkout.tax };
    const before = await fingerprintOf(tax);

    await setSection(
      checkout.id,
      'requirements',
      requirementsSection([
        {
          id: checkout.tax,
          statement: 'Totals include tax.',
          testsNotWanted: {
            reason: 'Checked by the accountants',
            recordedAt: '2026-12-01T09:00:00.000Z',
            recordedBy: 'Dana',
          },
        },
        { id: checkout.currency, statement: 'Totals show the ISO currency.' },
      ]),
    );
    await prisma.task.update({
      where: { id: checkout.id },
      data: { name: 'Checkout and payment' },
    });
    expect(await fingerprintOf(tax)).toBe(before);

    await setSection(
      checkout.id,
      'requirements',
      requirementsSection([
        { id: checkout.tax, statement: 'Totals include tax and fees.' },
        { id: checkout.currency, statement: 'Totals show the ISO currency.' },
      ]),
    );
    expect(await fingerprintOf(tax)).not.toBe(before);
  });

  it('changes a Mockup snapshot with its content, never its title or status', async () => {
    const screen = { itemId: mockupId, part: 'CONTENT' as const };
    const before = await fingerprintOf(screen);

    await prisma.task.update({
      where: { id: mockupId },
      data: {
        name: 'Checkout totals screen',
        status: 'ACTIVE',
        testsNotWanted: { recordedBy: 'Ana' },
      },
    });
    expect(await fingerprintOf(screen)).toBe(before);

    await setSection(
      mockupId,
      'mockup',
      '<main><p>Total: 12.00 EUR incl. VAT</p></main>',
    );
    expect(await fingerprintOf(screen)).not.toBe(before);
  });

  it('keeps unchanged entries’ snapshots and snapshots only what was added', async () => {
    const testId = randomUUID();
    const earlier = new Date('2026-11-01T00:00:00.000Z');
    const later = new Date('2026-11-30T00:00:00.000Z');
    const signIn = { featureId: accounts.id, requirementId: accounts.signIn };
    const first = await planTestCheckedItems({
      proposalId: randomUUID(),
      writes: [
        {
          testId,
          priorContent: undefined,
          nextContent: { citations: [signIn] },
        },
      ],
      fingerprint: fingerprinter(),
      takenAt: earlier,
      logger,
    });
    const stored = first!.sections[testId]!;

    const second = await planTestCheckedItems({
      proposalId: randomUUID(),
      writes: [
        {
          testId,
          priorContent: stored,
          nextContent: {
            citations: [signIn, { itemId: mockupId, part: 'CONTENT' }],
          },
        },
      ],
      fingerprint: fingerprinter(),
      takenAt: later,
      logger,
    });
    const [kept, added] = readTestCheckedItems(second!.sections[testId]);

    expect(kept?.snapshot).toEqual(readTestCheckedItems(stored)[0]?.snapshot);
    expect(kept?.snapshot?.takenAt).toBe(earlier.toISOString());
    expect(added?.snapshot?.takenAt).toBe(later.toISOString());
    expect(second!.edges).toEqual({
      creates: [
        {
          id: testChecksEdgeId(testId, mockupId),
          testId,
          targetId: mockupId,
        },
      ],
      deletes: [],
    });
  });

  it('gives Tests written before snapshots their links and snapshots without changing what they check', async () => {
    const legacyTestId = randomUUID();
    const danglingTestId = randomUUID();
    const legacyCitations = [
      { featureId: checkout.id, requirementId: checkout.tax },
      { featureId: checkout.id, requirementId: checkout.currency },
      { featureId: accounts.id, requirementId: accounts.signIn },
    ];
    // Exactly what the Test type stored before this change.
    await createItem(legacyTestId, 'TEST', 'Paying shows taxed totals', [
      ['steps', '1. Add an item.\n2. Open checkout.'],
      ['expectedOutcome', 'The total includes tax.'],
      ['requirements', JSON.stringify({ citations: legacyCitations })],
    ]);
    await createItem(danglingTestId, 'TEST', 'Cites a removed requirement', [
      [
        'requirements',
        JSON.stringify({
          citations: [{ featureId: checkout.id, requirementId: randomUUID() }],
        }),
      ],
    ]);
    const graph = new FakeGraph();
    const run = () =>
      backfillTestCheckedItems({
        prisma,
        agentEdgeClient: graph,
        tokenFor: () => 'service-token',
        writeSection: async (tx, _organizationId, testId, content) => {
          await tx.taskSection.update({
            where: { taskId_key: { taskId: testId, key: 'requirements' } },
            data: { materializedMarkdown: content },
          });
        },
        commit: true,
        projectId,
        takenAt: new Date('2026-11-30T09:00:00.000Z'),
        logger,
      });

    const report = await run();

    const stored = await prisma.taskSection.findUniqueOrThrow({
      where: { taskId_key: { taskId: legacyTestId, key: 'requirements' } },
    });
    expect(
      validateTestRequirementCitationsContent(stored.materializedMarkdown)
        .success,
    ).toBe(true);
    const entries = readTestCheckedItems(stored.materializedMarkdown);
    expect(entries.map(({ snapshot: _snapshot, ...entry }) => entry)).toEqual(
      legacyCitations,
    );
    expect(entries.every((entry) => entry.snapshot !== undefined)).toBe(true);
    expect(
      graph.created
        .filter((edge) => edge.sourceNodeId === legacyTestId)
        .map((edge) => [edge.id, edge.type, edge.targetNodeId]),
    ).toEqual([
      [testChecksEdgeId(legacyTestId, checkout.id), 'CHECKS', checkout.id],
      [testChecksEdgeId(legacyTestId, accounts.id), 'CHECKS', accounts.id],
    ]);
    expect(report.failures).toEqual([
      expect.objectContaining({
        testId: danglingTestId,
        code: 'checked_requirement_not_found',
      }),
    ]);

    const rerun = await run();
    expect(rerun.snapshotted).toBe(0);
    expect(
      (
        await prisma.taskSection.findUniqueOrThrow({
          where: { taskId_key: { taskId: legacyTestId, key: 'requirements' } },
        })
      ).materializedMarkdown,
    ).toBe(stored.materializedMarkdown);
  });

  it('refuses to keep a citation whose requirement was deleted', async () => {
    const featureId = randomUUID();
    const kept = randomUUID();
    const removed = randomUUID();
    await createItem(featureId, 'FEATURE', 'Receipts', [
      [
        'requirements',
        requirementsSection([
          { id: kept, statement: 'A receipt is emailed after payment.' },
          { id: removed, statement: 'A receipt can be downloaded as PDF.' },
        ]),
      ],
    ]);
    const testId = randomUUID();
    const plan = (priorContent: unknown, citations: unknown[]) =>
      planTestCheckedItems({
        proposalId: randomUUID(),
        writes: [{ testId, priorContent, nextContent: { citations } }],
        fingerprint: fingerprinter(),
        takenAt: new Date('2026-11-30T10:00:00.000Z'),
        logger,
      });
    const keptEntry = { featureId, requirementId: kept };
    const stored = (await plan(undefined, [
      keptEntry,
      { featureId, requirementId: removed },
    ]))!.sections[testId]!;

    await setSection(
      featureId,
      'requirements',
      requirementsSection([
        { id: kept, statement: 'A receipt is emailed after payment.' },
      ]),
    );

    // The removed citation already has a snapshot; it must still resolve.
    await expect(
      plan(stored, [
        ...readTestCheckedItems(stored),
        { itemId: mockupId, part: 'CONTENT' },
      ]),
    ).rejects.toMatchObject({ code: 'checked_requirement_not_found' });
    await expect(
      plan(stored, [readTestCheckedItems(stored)[0]!]),
    ).resolves.toBeDefined();
  });

  it('never overwrites a Test an approval changed while the backfill ran, nor keeps its removed link', async () => {
    const featureId = randomUUID();
    const requirementId = randomUUID();
    await createItem(featureId, 'FEATURE', 'Invoices', [
      [
        'requirements',
        requirementsSection([
          { id: requirementId, statement: 'An invoice shows the VAT number.' },
        ]),
      ],
    ]);
    const testId = randomUUID();
    await createItem(testId, 'TEST', 'Invoice shows VAT and screen', [
      [
        'requirements',
        JSON.stringify({
          citations: [
            { featureId, requirementId },
            { itemId: mockupId, part: 'CONTENT' },
          ],
        }),
      ],
    ]);
    const approved = JSON.stringify({
      citations: [
        {
          featureId,
          requirementId,
          snapshot: {
            fingerprint: `sha256:${'e'.repeat(64)}`,
            takenAt: '2026-11-30T10:30:00.000Z',
          },
        },
      ],
    });
    const graph = new FakeGraph();
    // An approval removes the Mockup and its link after the backfill read the
    // Test and before it writes.
    graph.beforeCreate = async (dtos) => {
      expect(dtos.some((dto) => dto.sourceNodeId === testId)).toBe(true);
      await setSection(testId, 'requirements', approved);
      graph.deleted.push(testChecksEdgeId(testId, mockupId));
    };

    const report = await backfillTestCheckedItems({
      prisma,
      agentEdgeClient: graph,
      tokenFor: () => 'service-token',
      writeSection: async (tx, _organizationId, id, content) => {
        await tx.taskSection.update({
          where: { taskId_key: { taskId: id, key: 'requirements' } },
          data: { materializedMarkdown: content },
        });
      },
      commit: true,
      projectId,
      takenAt: new Date('2026-11-30T11:00:00.000Z'),
      logger,
    });

    const stored = await prisma.taskSection.findUniqueOrThrow({
      where: { taskId_key: { taskId: testId, key: 'requirements' } },
    });
    expect(stored.materializedMarkdown).toBe(approved);
    // The approval's delete ran before the backfill's create, so the backfill
    // removes the link it recreated.
    expect(
      graph.deleted.filter((id) => id === testChecksEdgeId(testId, mockupId)),
    ).toHaveLength(2);
    expect(report.failures.map((failure) => failure.testId)).not.toContain(
      testId,
    );
  });

  it('finds the Tests that check an item from that item’s links alone', async () => {
    const graph = new FakeGraph();
    const testId = randomUUID();
    graph.connections = [
      {
        id: testChecksEdgeId(testId, mockupId),
        sourceNodeId: testId,
        targetNodeId: mockupId,
        type: 'CHECKS',
        reasoning: 'Listed in what this Test checks.',
        createdAt: '2026-11-30T00:00:00.000Z',
        updatedAt: '2026-11-30T00:00:00.000Z',
      },
    ];

    const found = await findTestsCheckingItem(
      graph,
      organizationId,
      projectId,
      mockupId,
      'token',
    );

    expect(found).toEqual([testId]);
    expect(graph.incidentRequests).toEqual([
      { nodeIds: new Set([mockupId]), types: new Set(['CHECKS']) },
    ]);
  });
});
