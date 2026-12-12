import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { INestApplication } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import type { App } from 'supertest/types';
import { ReadRestriction } from '@hey-hey/contracts/api/models';
import {
  ReadPolicyContext,
  readPolicyFor,
} from '../../../read-restriction/read-policy';
import { TaskService } from '../../../services/tasks/task.service';
import type { GraphQLRequestContext } from '../../graphql-request-context';
import { WorkItemResolver } from '../work-item.resolver';

const ORG = '11111111-1111-4111-8111-111111111111';
const PROJECT = '22222222-2222-4222-8222-222222222222';
const OTHER_PROJECT = '99999999-9999-4999-8999-999999999999';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const PRODUCT = id(1);
const FEATURE = id(2);
const PLAN = id(3);
const STAGE = id(4);
const TASK = id(5);
const SIBLING = id(6);
const CHILD_BUG = id(7);
const CHILD_CUSTOM = id(8);
const CHILD_ARCHIVED = id(9);
const CHILD_FOREIGN = id(10);
const CHILD_EVAL = id(11);
const LOOSE = id(12);
const LOOSE_CHILD = id(13);
const BUSY = id(14);
const FEATURE_BUG = id(15);
const PRODUCT_DIAGRAM = id(16);
const PRODUCT_TASK = id(17);
const MANY = Array.from({ length: 620 }, (_, index) => id(1000 + index));
/** One child per MANY item, so each of those has results of its own. */
const OWN_CHILD = new Map(
  MANY.map((parentId, index) => [parentId, id(2000 + index)]),
);

type Row = Record<string, unknown> & { id: string };

let clock = 0;
function row(
  rowId: string,
  type: string,
  parentTaskId: string | null,
  extra: Record<string, unknown> = {},
): Row {
  clock += 1;
  const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, clock));

  return {
    id: rowId,
    name: `${type} ${rowId.slice(-4)}`,
    type,
    status: 'ACTIVE',
    organizationId: ORG,
    projectId: PROJECT,
    initiativeId: null,
    parentTaskId,
    source: 'USER',
    priority: 'MEDIUM',
    tag: null,
    dueDate: null,
    archivedAt: null,
    createdAt,
    updatedAt: createdAt,
    ...extra,
  };
}

const rows: Row[] = [
  row(PRODUCT, 'FEATURE', null),
  row(FEATURE, 'FEATURE', PRODUCT),
  row(PLAN, 'PLAN', FEATURE),
  row(STAGE, 'PLAN_STAGE', PLAN),
  row(TASK, 'STANDARD', STAGE),
  row(SIBLING, 'STANDARD', STAGE),
  row(CHILD_BUG, 'BUG', TASK),
  row(CHILD_CUSTOM, 'competitor', TASK),
  row(CHILD_ARCHIVED, 'BUG', TASK, { archivedAt: new Date() }),
  row(CHILD_FOREIGN, 'BUG', TASK, { projectId: OTHER_PROJECT }),
  row(CHILD_EVAL, 'EVAL', TASK),
  row(LOOSE, 'decision', null),
  row(LOOSE_CHILD, 'STANDARD', LOOSE),
  row(BUSY, 'STANDARD', FEATURE),
  row(FEATURE_BUG, 'BUG', null),
  row(PRODUCT_DIAGRAM, 'DIAGRAM', PRODUCT),
  row(PRODUCT_TASK, 'STANDARD', PRODUCT),
  ...MANY.map((childId) => row(childId, 'STANDARD', BUSY)),
  ...[...OWN_CHILD].map(([parentId, childId]) =>
    row(childId, 'STANDARD', parentId),
  ),
];

type Condition = string | null | { in: unknown[] } | { notIn: unknown[] };

/** `AND` is the only key holding a list of nested filters. */
interface Where {
  [field: string]: Condition | Where[];
}

interface FindArgs {
  where: Where;
  orderBy?: { createdAt?: 'asc' | 'desc' };
  skip?: number;
  take?: number;
}

/** Evaluates the subset of Prisma filters these reads use. */
function matches(item: Row, where: Where): boolean {
  return Object.entries(where).every(([field, expected]) => {
    if (Array.isArray(expected)) {
      return expected.every((part) => matches(item, part));
    }
    if (expected === null || typeof expected !== 'object') {
      return item[field] === expected;
    }
    if ('in' in expected) {
      return expected.in.includes(item[field]);
    }
    if ('notIn' in expected) {
      return !expected.notIn.includes(item[field]);
    }
    throw new Error(`Unsupported filter on ${field}`);
  });
}

const prisma = {
  db: {
    task: {
      findMany: jest.fn(
        async ({ where, orderBy, skip = 0, take }: FindArgs) => {
          const found = rows.filter((item) => matches(item, where));
          if (orderBy?.createdAt === 'desc') {
            found.sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
          }
          return found.slice(skip, take ? skip + take : undefined);
        },
      ),
      groupBy: jest.fn(async ({ where }: { where: Where }) =>
        rows
          .filter((item) => matches(item, where))
          .map((item) => ({ ...item, _count: { _all: 1 } })),
      ),
    },
  },
};

const link = (type: string, sourceNodeId: string, targetNodeId: string) => ({
  id: `${type}:${sourceNodeId}:${targetNodeId}`,
  type,
  sourceNodeId,
  targetNodeId,
  sourceEntityType: 'TASK',
  targetEntityType: 'TASK',
});

const links = [
  link('DEPENDS_ON', TASK, SIBLING),
  link('RELATED_TO', SIBLING, TASK),
  link('RELATED_TO', CHILD_BUG, TASK),
  link('RELATED_TO', TASK, CHILD_ARCHIVED),
  link('RELATED_TO', CHILD_FOREIGN, TASK),
  link('RELATED_TO', TASK, CHILD_EVAL),
  link('RELATED_TO', LOOSE, TASK),
  link('RELATED_TO', FEATURE_BUG, FEATURE),
  ...MANY.map((target) => link('RELATED_TO', BUSY, target)),
  ...[...OWN_CHILD].map(([parentId, childId]) =>
    link('RELATED_TO', childId, parentId),
  ),
];

const agentEdgeClient = {
  findIncident: jest.fn(
    async (
      _organizationId: string,
      _projectId: string,
      { nodeIds, types }: { nodeIds: Set<string>; types: Set<string> },
    ) =>
      links.filter(
        (edge) =>
          types.has(edge.type) &&
          (nodeIds.has(edge.sourceNodeId) || nodeIds.has(edge.targetNodeId)),
      ),
  ),
};

const graphsClient = { readIncidentEdges: jest.fn() };

const registry = {
  isHierarchyNode: (type: string) => type === 'FEATURE',
  getRulesForProject: () => undefined,
};

/** The response fields these queries select. */
interface Item {
  id: string;
  children: Item[];
  linkedItems: { truncated: boolean; items: Item[] };
  nearestFeature: Item;
  childCounts: { total: number };
}

interface Body {
  data: { workItems: Item[] };
  errors?: { extensions: { code: string } }[];
}

describe('WorkItem surroundings', () => {
  let app: INestApplication<App>;
  let restriction: ReadRestriction | undefined;
  let taskService: TaskService;

  const query = async (body: string): Promise<Body> => {
    const response = await request(app.getHttpServer())
      .post(`/o/${ORG}/p/${PROJECT}/graphql`)
      .set('Authorization', 'Bearer user-token')
      .send({ query: body });

    return response.body as Body;
  };

  const ids = (items: { id: string }[]) => items.map((item) => item.id).sort();

  beforeAll(async () => {
    taskService = new TaskService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      graphsClient as never,
      agentEdgeClient as never,
      registry as never,
      {} as never,
      {} as never,
    );
    const moduleRef = await Test.createTestingModule({
      imports: [
        GraphQLModule.forRoot<ApolloDriverConfig>({
          driver: ApolloDriver,
          path: 'o/:organizationId/p/:projectId/graphql',
          autoSchemaFile: true,
          fieldResolverEnhancers: ['filters'],
          context: ({ req, res }: GraphQLRequestContext) => ({ req, res }),
        }),
      ],
      providers: [
        WorkItemResolver,
        { provide: TaskService, useValue: taskService },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use((_req: unknown, _res: unknown, next: () => void) =>
      ReadPolicyContext.run(readPolicyFor(restriction), next),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    restriction = undefined;
  });

  const list = (itemIds: string[], fields: string) =>
    query(`{ workItems(ids: ${JSON.stringify(itemIds)}) { id ${fields} } }`);

  const byId = (body: Body, itemId: string) =>
    body.data.workItems.find((item) => item.id === itemId) as Item;

  it('reads an item and its nearest Feature with their surroundings in one query', async () => {
    const surroundings = `
      children(types: ["BUG", "competitor"]) { id }
      linkedItems(linkTypes: [DependsOn, RelatedTo]) { truncated items { id } }`;

    const body = await list(
      [TASK],
      `${surroundings} nearestFeature { id ${surroundings} }`,
    );

    expect(body.errors).toBeUndefined();
    const task = byId(body, TASK);
    expect(ids(task.children)).toEqual([CHILD_BUG, CHILD_CUSTOM]);
    // Both directions, once per item; the bug is a child and linked.
    expect(ids(task.linkedItems.items)).toEqual(
      [SIBLING, CHILD_BUG, CHILD_EVAL, LOOSE].sort(),
    );
    expect(task.linkedItems.truncated).toBe(false);
    expect(task.nearestFeature.id).toBe(FEATURE);
    expect(task.nearestFeature.children).toEqual([]);
    expect(ids(task.nearestFeature.linkedItems.items)).toEqual([FEATURE_BUG]);
  });

  it('applies the viewer read restriction and the type filter', async () => {
    restriction = ReadRestriction.EvalTarget;

    const body = await list(
      [TASK],
      `children { id }
       linkedItems(linkTypes: [RelatedTo], types: ["decision", "EVAL"]) { items { id } }`,
    );

    const task = byId(body, TASK);
    expect(ids(task.children)).toEqual([CHILD_BUG, CHILD_CUSTOM]);
    expect(ids(task.linkedItems.items)).toEqual([LOOSE]);
  });

  it('batches several items into one children read and one link read', async () => {
    const body = await list(
      [TASK, SIBLING, LOOSE],
      `children { id } linkedItems(linkTypes: [DependsOn]) { items { id } }`,
    );

    expect(ids(byId(body, LOOSE).children)).toEqual([LOOSE_CHILD]);
    expect(ids(byId(body, SIBLING).linkedItems.items)).toEqual([TASK]);
    expect(agentEdgeClient.findIncident).toHaveBeenCalledTimes(1);
    const childReads = prisma.db.task.findMany.mock.calls.filter(
      ([args]) => args.where.parentTaskId,
    );
    expect(childReads).toHaveLength(1);
    // Child counts are not selected, so none are computed for these fields.
    expect(prisma.db.task.groupBy).toHaveBeenCalledTimes(1);
  });

  // The graph ranks 101 neighbors and returns 100 of them.
  it.each([
    { neighborhood: '101 Features', others: [], shown: 100 },
    // The bug takes one of the places, so another Feature falls past the cutoff.
    { neighborhood: 'a bug and 100 Features', others: [CHILD_BUG], shown: 99 },
  ])(
    'shows only the ranked neighbors among $neighborhood',
    async ({ others, shown }) => {
      const features = Array.from({ length: 101 - others.length }, (_, index) =>
        id(3000 + index),
      );
      rows.push(
        ...features.map((featureId) => row(featureId, 'FEATURE', null)),
      );
      const kept = [...others, ...features].slice(0, 100);
      graphsClient.readIncidentEdges.mockResolvedValueOnce({
        groups: [
          {
            seedEntityId: LOOSE,
            neighborTotal: 101,
            relationships: kept.map((target) => ({
              ...link('RELATED_TO', LOOSE, target),
              properties: { reasoning: '' },
            })),
            endpoints: [],
          },
        ],
      });

      const body = await list(
        [LOOSE],
        `linkedItems(linkTypes: [RelatedTo], types: ["FEATURE"], rankedNeighbors: true) {
           truncated items { id }
         }`,
      );
      rows.splice(-features.length);

      expect(body.errors).toBeUndefined();
      const { linkedItems } = byId(body, LOOSE);
      expect(ids(linkedItems.items)).toEqual(features.slice(0, shown).sort());
      expect(linkedItems.truncated).toBe(true);
      expect(agentEdgeClient.findIncident).not.toHaveBeenCalled();
    },
  );

  it('returns every child and link of a busy item', async () => {
    const body = await list(
      [BUSY],
      `children { id } linkedItems(linkTypes: [RelatedTo]) { truncated items { id } }`,
    );

    expect(byId(body, BUSY).children).toHaveLength(MANY.length);
    expect(byId(body, BUSY).linkedItems.items).toHaveLength(MANY.length);
  });

  it('keeps one children read and one link read beyond 200 sources', async () => {
    const body = await query(
      `{ workItems(parentTaskId: "${BUSY}", limit: 500) {
        id
        children { id }
        linkedItems(linkTypes: [RelatedTo]) { truncated items { id } }
      } }`,
    );

    expect(body.errors).toBeUndefined();
    const sources = body.data.workItems;
    expect(new Set(ids(sources)).size).toBe(500);
    for (const source of sources) {
      const ownChild = OWN_CHILD.get(source.id) as string;
      expect(ids(source.children)).toEqual([ownChild]);
      expect(ids(source.linkedItems.items)).toEqual([BUSY, ownChild].sort());
      expect(source.linkedItems.truncated).toBe(false);
    }
    const childReads = prisma.db.task.findMany.mock.calls.filter(([args]) => {
      const filter = args.where.parentTaskId;
      return typeof filter === 'object' && filter !== null && 'in' in filter;
    });
    expect(childReads).toHaveLength(1);
    expect(agentEdgeClient.findIncident).toHaveBeenCalledTimes(1);
    expect(graphsClient.readIncidentEdges).not.toHaveBeenCalled();
  });

  it('computes real child counts for related items when selected', async () => {
    const body = await list(
      [LOOSE_CHILD],
      `nearestFeature { id } linkedItems(linkTypes: [RelatedTo]) { items { id } }`,
    );
    expect(byId(body, LOOSE_CHILD).nearestFeature).toBeNull();

    const counted = await list(
      [TASK],
      `nearestFeature { childCounts { total } }
       linkedItems(linkTypes: [RelatedTo], types: ["decision"]) { items { childCounts { total } } }`,
    );

    expect(byId(counted, TASK).nearestFeature.childCounts.total).toBe(2);
    expect(byId(counted, TASK).linkedItems.items).toEqual([
      { childCounts: { total: 1 } },
    ]);
  });

  it('finds no Feature above items that have none, and the parent Feature of a Feature', async () => {
    const body = await list(
      [PRODUCT, FEATURE, LOOSE, LOOSE_CHILD],
      `nearestFeature { id }`,
    );

    expect(byId(body, PRODUCT).nearestFeature).toBeNull();
    expect(byId(body, FEATURE).nearestFeature).toEqual({ id: PRODUCT });
    expect(byId(body, LOOSE).nearestFeature).toBeNull();
    expect(byId(body, LOOSE_CHILD).nearestFeature).toBeNull();
  });

  describe('the Web UI System Design coverage read', () => {
    /** The document the Web UI sends, as shipped. */
    const coverageDocument = readFileSync(
      path.resolve(
        __dirname,
        '../../../../../../packages/ui-common/src/data/graphql/documents/designCoverage.graphql',
      ),
      'utf8',
    );

    const coverage = async (itemId: string, includeNearestFeature: boolean) => {
      // The single-item read is the REST lookup, which these fakes do not back.
      jest
        .spyOn(taskService, 'findOneByOrganization')
        .mockResolvedValueOnce(
          rows.find((item) => item.id === itemId) as never,
        );
      const response = await request(app.getHttpServer())
        .post(`/o/${ORG}/p/${PROJECT}/graphql`)
        .set('Authorization', 'Bearer user-token')
        .send({
          query: coverageDocument,
          operationName: 'GetDesignCoverage',
          variables: {
            id: itemId,
            types: ['mockup', 'DIAGRAM'],
            linkTypes: ['RelatedTo', 'DependsOn'],
            includeNearestFeature,
          },
        });

      return response.body as {
        data: { workItem: Item & Record<string, unknown> };
        errors?: unknown[];
      };
    };

    it('checks a nested Feature on its own, without looking above it', async () => {
      const findNearestFeatures = jest.spyOn(
        taskService,
        'findNearestFeatures',
      );

      const body = await coverage(FEATURE, false);

      expect(body.errors).toBeUndefined();
      expect(body.data.workItem.children).toEqual([]);
      expect(body.data.workItem).not.toHaveProperty('nearestFeature');
      expect(findNearestFeatures).not.toHaveBeenCalled();
    });

    it('finds the Diagram on the Feature above a Task', async () => {
      const body = await coverage(PRODUCT_TASK, true);

      expect(body.errors).toBeUndefined();
      expect(body.data.workItem.nearestFeature.id).toBe(PRODUCT);
      expect(body.data.workItem.nearestFeature.children).toEqual([
        { id: PRODUCT_DIAGRAM, type: 'DIAGRAM' },
      ]);
    });

    it('answers an item with no Feature above it', async () => {
      const body = await coverage(LOOSE_CHILD, true);

      expect(body.errors).toBeUndefined();
      expect(body.data.workItem.nearestFeature).toBeNull();
    });
  });

  it('says when the graph capped an item’s proposed-together neighbours', async () => {
    graphsClient.readIncidentEdges.mockResolvedValue({
      groups: [
        {
          seedEntityId: TASK,
          neighborTotal: 101,
          relationships: [],
          endpoints: [],
        },
        {
          seedEntityId: SIBLING,
          neighborTotal: 0,
          relationships: [],
          endpoints: [],
        },
      ],
    });

    const body = await list(
      [TASK, SIBLING],
      `linkedItems(linkTypes: [ProposedTogether]) { truncated }`,
    );

    expect(byId(body, TASK).linkedItems.truncated).toBe(true);
    expect(byId(body, SIBLING).linkedItems.truncated).toBe(false);
  });

  it('fails the field with a stable code when the graph cannot be read', async () => {
    agentEdgeClient.findIncident.mockRejectedValueOnce(
      new Error('connect ECONNREFUSED'),
    );

    const body = await list(
      [TASK],
      `linkedItems(linkTypes: [RelatedTo]) { items { id } }`,
    );

    expect(byId(body, TASK).linkedItems).toBeNull();
    expect(body.errors?.[0]?.extensions.code).toBe(
      'WORK_ITEM_LINKS_UNAVAILABLE',
    );
  });
});
