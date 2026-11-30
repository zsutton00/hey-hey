import { randomUUID } from 'node:crypto';
import type { FeatureRequirementRecord } from '@hey-hey/contracts/api/models';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  InMemoryPostgres,
  startInMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import { readFulfilledRequirements } from '../fulfilled-requirements';

// The lookup runs against the shipped migrations and real PostgreSQL, with
// stored requirement sections and no citation graph edges at all.
jest.setTimeout(180_000);

const citation = <T extends 'TASK' | 'PLAN' | 'CONTRACT' | 'DESIGN_DOC'>(
  entityType: T,
  entityId: string,
) => ({ entityType, entityId, entityTitle: `${entityType} ${entityId}` });

const record = (
  statement: string,
  slots: Partial<
    Pick<FeatureRequirementRecord, 'designedBy' | 'fulfilledBy' | 'contracts'>
  >,
): FeatureRequirementRecord => ({
  id: randomUUID(),
  statement,
  designedBy: [],
  fulfilledBy: [],
  contracts: [],
  ...slots,
});

describe('readFulfilledRequirements', () => {
  const previousDatabaseUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID();
  const projectId = randomUUID();
  const otherProjectId = randomUUID();
  const taskId = randomUUID();
  const otherTaskId = randomUUID();
  const archivedTaskId = randomUUID();
  const parentFeatureId = randomUUID();
  let database: InMemoryPostgres | undefined;
  let prisma: PrismaService;

  const createWorkItem = (data: {
    id?: string;
    name: string;
    type?: string;
    project?: string;
    status?: string;
    archivedAt?: Date;
    parentTaskId?: string;
    requirements?: string;
  }) =>
    prisma.db.task.create({
      data: {
        id: data.id ?? randomUUID(),
        name: data.name,
        type: data.type ?? 'FEATURE',
        organizationId,
        projectId: data.project ?? projectId,
        status: data.status ?? 'ACTIVE',
        archivedAt: data.archivedAt,
        parentTaskId: data.parentTaskId,
        ...(data.requirements === undefined
          ? {}
          : {
              sections: {
                create: {
                  key: 'requirements',
                  order: 1,
                  materializedMarkdown: data.requirements,
                },
              },
            }),
      },
    });

  const section = (...records: FeatureRequirementRecord[]) =>
    JSON.stringify({ records });

  const read = () =>
    readFulfilledRequirements(prisma, {
      organizationId,
      projectId,
      workItemId: taskId,
    });

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();

    await prisma.db.organization.create({
      data: {
        id: organizationId,
        name: 'Citations',
        slug: `r-${organizationId}`,
      },
    });
    await prisma.db.project.createMany({
      data: [
        { id: projectId, organizationId, name: 'Records' },
        { id: otherProjectId, organizationId, name: 'Elsewhere' },
      ],
    });
    await createWorkItem({
      id: parentFeatureId,
      name: 'Records',
      requirements: section(
        record('Loaded records stay visible when a filter is saved', {
          fulfilledBy: [
            citation('TASK', otherTaskId),
            citation('TASK', taskId),
            citation('TASK', archivedTaskId),
          ],
        }),
        record('Filters can be designed', {
          designedBy: [citation('DESIGN_DOC', taskId)],
        }),
        record('Paging keeps the agreed boundary', {
          contracts: [citation('CONTRACT', taskId)],
        }),
        record(`Behaves as @[task:${taskId}|the paging task] describes`, {
          fulfilledBy: [citation('TASK', otherTaskId)],
        }),
      ),
    });
    await createWorkItem({
      id: taskId,
      name: 'Page records',
      type: 'STANDARD',
      parentTaskId: parentFeatureId,
    });
    await createWorkItem({ id: otherTaskId, name: 'Filter', type: 'STANDARD' });
    await createWorkItem({
      id: archivedTaskId,
      name: 'Dropped',
      type: 'STANDARD',
      status: 'ARCHIVED',
      archivedAt: new Date('2026-11-01T00:00:00.000Z'),
    });

    // Outside the task's parent chain, cited as a plan.
    await createWorkItem({
      name: 'Exports',
      status: 'SUPERSEDED',
      requirements: section(
        record('Exports keep the paging order', {
          fulfilledBy: [citation('PLAN', taskId)],
        }),
      ),
    });
    await createWorkItem({
      name: 'Retired',
      status: 'ARCHIVED',
      archivedAt: new Date('2026-11-01T00:00:00.000Z'),
      requirements: section(
        record('No longer promised', {
          fulfilledBy: [citation('TASK', taskId)],
        }),
      ),
    });
    await createWorkItem({
      name: 'Neighbour',
      project: otherProjectId,
      requirements: section(
        record('Another project', {
          fulfilledBy: [citation('TASK', taskId)],
        }),
      ),
    });
    // Other types reuse the requirements section key for their own content.
    await createWorkItem({
      name: 'Paging mockup',
      type: 'mockup',
      requirements: `- Delivered by @[task:${taskId}|Page records].`,
    });
    await createWorkItem({ name: 'Unplanned' });
    await createWorkItem({
      name: 'Imported',
      requirements: `- Fulfilled by ${taskId}`,
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await database?.close();
    process.env.PROJECT_DATABASE_URL = previousDatabaseUrl;
  });

  it('returns each requirement whose fulfilledBy names the work item, across Features', async () => {
    const { requirements } = await read();

    expect(
      requirements.map(({ featureName, requirement }) => [
        featureName,
        requirement.statement,
      ]),
    ).toEqual([
      ['Exports', 'Exports keep the paging order'],
      ['Records', 'Loaded records stay visible when a filter is saved'],
    ]);
  });

  it('keeps the other live fulfillers and omits archived ones', async () => {
    const { requirements } = await read();

    expect(
      requirements[1]?.requirement.fulfilledBy.map(({ entityId }) => entityId),
    ).toEqual([otherTaskId, taskId]);
  });

  it('names an unreadable Feature with its cause and still returns the rest', async () => {
    const { requirements, unreadableFeatures } = await read();

    expect(requirements).toHaveLength(2);
    expect(unreadableFeatures).toEqual([
      expect.objectContaining({
        featureName: 'Imported',
        reason: expect.stringContaining('invalid_content'),
      }),
    ]);
  });

  it('returns nothing for a work item no requirement names', async () => {
    await expect(
      readFulfilledRequirements(prisma, {
        organizationId,
        projectId,
        workItemId: randomUUID(),
      }),
    ).resolves.toEqual({ requirements: [], unreadableFeatures: [] });
  });
});
