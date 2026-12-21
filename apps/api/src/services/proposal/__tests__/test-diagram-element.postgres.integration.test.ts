import { randomUUID } from 'node:crypto';
import type { TestCheckedItem } from '@hey-hey/contracts/api/models';
import {
  startInMemoryPostgres,
  type InMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import { createProposalApprovalStack } from '../../../__tests__/helpers/proposal-approval-stack';
import type {
  AgentEdge,
  CreateAgentEdgeDto,
  FindIncidentAgentEdgesRequest,
} from '../../../generated/graphs';
import { PrismaService } from '../../../prisma/prisma.service';
import type { OrganizationId, ProjectId, TaskId, UserId } from '../../../types';
import type { AgentEdgeClientService } from '../../agent-edge-client.service';
import { readTestCheckedItems } from '../../tasks/test-checked-items';
import type { StampedCreateProposalDto } from '../proposal.types';

jest.setTimeout(180_000);

/** Graph at its network boundary: keeps the links it is asked to store. */
class StoredGraph {
  private readonly edges = new Map<string, AgentEdge>();

  async createBatch(
    _organizationId: OrganizationId,
    _projectId: ProjectId,
    dtos: readonly CreateAgentEdgeDto[],
  ) {
    return dtos.map((dto, index) => {
      const at = '2026-12-20T00:00:00.000Z';
      const edge = { ...dto, createdAt: at, updatedAt: at } as AgentEdge;
      this.edges.set(edge.id, edge);
      return { index, success: true, edge };
    });
  }

  async get(
    _organizationId: OrganizationId,
    _projectId: ProjectId,
    edgeId: string,
  ): Promise<AgentEdge> {
    const edge = this.edges.get(edgeId);
    if (!edge) {
      throw Object.assign(new Error(`No edge ${edgeId}`), {
        response: { status: 404 },
      });
    }
    return edge;
  }

  async findIncident(
    _organizationId: OrganizationId,
    _projectId: ProjectId,
    { nodeIds, types }: FindIncidentAgentEdgesRequest,
  ): Promise<AgentEdge[]> {
    return [...this.edges.values()].filter(
      (edge) =>
        [...types].some((type) => type === edge.type) &&
        (nodeIds.has(edge.sourceNodeId) || nodeIds.has(edge.targetNodeId)),
    );
  }
}

describe('Tests that check a single Diagram element', () => {
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID() as OrganizationId;
  const projectId = randomUUID() as ProjectId;
  const authorId = randomUUID() as UserId;
  const reviewerId = randomUUID() as UserId;
  let database: InMemoryPostgres;
  let prisma: PrismaService;
  let stack: Awaited<ReturnType<typeof createProposalApprovalStack>>;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.organization.create({
      data: { id: organizationId, name: 'Elements', slug: organizationId },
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
    await prisma.project.create({
      data: {
        id: projectId,
        name: 'Elements',
        organizationId,
        members: { create: [{ userId: authorId }, { userId: reviewerId }] },
      },
    });
    stack = await createProposalApprovalStack(
      prisma,
      new StoredGraph() as unknown as AgentEdgeClientService,
    );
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

  const create = (
    name: string,
    type: string,
    parentTaskId?: string,
    sections: Array<{ key: string; content: string }> = [],
  ) =>
    prisma.$transaction((tx) =>
      stack.tasks.createInTransaction(
        tx,
        organizationId,
        null,
        {
          name,
          type,
          sections,
          ...(parentTaskId ? { parentTaskId } : {}),
          ...(type === 'FEATURE' ? { tag: 'product' as const } : {}),
        },
        projectId,
      ),
    );

  /** Proposes as an agent and approves as another person. */
  const proposeAndApprove = async (
    action: 'CREATE' | 'UPDATE',
    targetEntityId: string,
    updates: Record<string, unknown>,
  ) => {
    const proposal = await stack.proposals.create(
      organizationId,
      projectId,
      authorId,
      {
        type: 'SINGLE',
        action,
        targetEntityId,
        targetEntityType: 'TASK',
        title: 'Change an item',
        eli5: 'Changes an item.',
        updates,
        influences: [],
        requestorContext: {
          userId: authorId,
          organizationId,
          toolName: 'edit_work_item',
          timestamp: new Date().toISOString(),
          source: 'agent',
        },
      } as unknown as StampedCreateProposalDto,
    );
    const result = await stack.approval.approve(
      proposal.id,
      organizationId,
      projectId,
      reviewerId,
    );
    expect(result).toMatchObject({ enacted: true });
    return result;
  };

  const existing = (id: string) => ({ refType: 'existing' as const, id });

  const replaceSection = (id: string, key: string, content: string) =>
    proposeAndApprove('UPDATE', id, {
      root: existing(id),
      operations: [{ op: 'section.replace', ref: existing(id), key, content }],
    });

  const proposeTest = async (
    name: string,
    citations: TestCheckedItem[],
    sections: Array<{ key: string; content: string }> = [],
  ) => {
    const result = await proposeAndApprove(
      'CREATE',
      '00000000-0000-0000-0000-000000000000',
      {
        name,
        type: 'TEST',
        sections: [
          ...sections,
          { key: 'steps', content: 'Save a filter and reload.' },
          { key: 'expectedOutcome', content: 'The filter is still applied.' },
          { key: 'requirements', content: JSON.stringify({ citations }) },
        ],
      },
    );
    return result.resultingEntityId! as TaskId;
  };

  const storedSections = async (testId: string) => {
    const rows = await prisma.taskSection.findMany({
      where: { taskId: testId },
    });
    return Object.fromEntries(
      rows.map(({ key, materializedMarkdown }) => [key, materializedMarkdown]),
    );
  };

  const changedLabels = async (testId: TaskId) =>
    (
      await stack.tasks.getTestRunFreshness(
        organizationId,
        projectId,
        testId,
        'token',
      )
    ).changedItems.map(({ label }) => label);

  /** Tests told to show their review state again since the last call. */
  const takeNotified = async () => {
    const events = await prisma.outboxEvent.findMany({
      where: { eventType: 'task.updated' },
    });
    await prisma.outboxEvent.deleteMany({});
    return new Set(events.map(({ aggregateId }) => aggregateId));
  };

  it('needs review when its own element changes, not when a sibling does', async () => {
    const diagram = await create('Saving a filter', 'DIAGRAM');
    const store = await create('Filter store', 'DIAGRAM_ELEMENT', diagram.id);
    const menu = await create('Filter menu', 'DIAGRAM_ELEMENT', diagram.id);
    const content = (itemId: string) => ({ itemId, part: 'CONTENT' as const });

    const storeTest = await proposeTest(
      'Store',
      [content(store.id)],
      [
        { key: 'goal', content: 'Show that a filter survives a reload.' },
        { key: 'assumptions', content: 'You are signed in.' },
      ],
    );
    const menuTest = await proposeTest('Menu', [content(menu.id)]);
    const diagramTest = await proposeTest('Flow', [content(diagram.id)]);

    const stored = await storedSections(storeTest);
    expect(stored.goal).toBe('Show that a filter survives a reload.');
    expect(stored.assumptions).toBe('You are signed in.');
    expect(readTestCheckedItems(stored.requirements)).toEqual([
      {
        ...content(store.id),
        snapshot: expect.objectContaining({ takenAt: expect.any(String) }),
      },
    ]);
    for (const testId of [storeTest, menuTest, diagramTest]) {
      expect(await changedLabels(testId)).toEqual([]);
    }

    await takeNotified();
    await replaceSection(
      store.id,
      'diagramElementMetadata',
      JSON.stringify({ role: 'COMPONENT' }),
    );
    const afterEdit = await takeNotified();
    expect(afterEdit.has(storeTest)).toBe(true);
    expect(afterEdit.has(diagramTest)).toBe(true);
    expect(afterEdit.has(menuTest)).toBe(false);
    expect(await changedLabels(storeTest)).toEqual([
      'Filter store in Saving a filter',
    ]);
    expect(await changedLabels(diagramTest)).toEqual(['Saving a filter']);
    expect(await changedLabels(menuTest)).toEqual([]);

    await proposeAndApprove('UPDATE', menu.id, {
      root: existing(menu.id),
      operations: [
        {
          op: 'workItem.update',
          ref: existing(menu.id),
          name: 'Filter picker',
        },
      ],
    });
    const afterRename = await takeNotified();
    expect(afterRename.has(menuTest)).toBe(true);
    expect(afterRename.has(diagramTest)).toBe(true);
    expect(afterRename.has(storeTest)).toBe(false);
    expect(await changedLabels(menuTest)).toEqual([
      'Filter picker in Saving a filter',
    ]);
  });

  it('lets a Test with no goal or assumptions be edited without adding them', async () => {
    const feature = await create('Filters', 'FEATURE');
    const testId = await proposeTest('Older Test', [
      { itemId: feature.id, part: 'DESCRIPTION' },
    ]);

    await replaceSection(testId, 'steps', 'Save two filters and reload.');

    const stored = await storedSections(testId);
    expect(stored.steps).toBe('Save two filters and reload.');
    expect(stored.goal).toBeFalsy();
    expect(stored.assumptions).toBeFalsy();
  });
});
