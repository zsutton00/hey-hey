import { randomUUID } from 'node:crypto';
import {
  WorkItemTypeEffectiveSource,
  WorkItemTypeLifecycleStatus,
} from '@hey-hey/contracts/api/models';
import {
  startInMemoryPostgres,
  type InMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import { PrismaService } from '../../../prisma/prisma.service';
import { WorkItemTypeRegistryService } from '../../../services/tasks/work-item-type-registry.service';
import type { OrganizationId, ProjectId } from '../../../types';

jest.setTimeout(180_000);

const RETIRED = ['workflow', 'workflow_step'];

describe('built-in Workflow and Workflow Step types, retired for every project', () => {
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID() as OrganizationId;
  const plainProjectId = randomUUID() as ProjectId;
  const customizedProjectId = randomUUID() as ProjectId;
  let database: InMemoryPostgres;
  let prisma: PrismaService;
  let registry: WorkItemTypeRegistryService;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();

    await prisma.organization.create({
      data: { id: organizationId, name: 'Retire', slug: organizationId },
    });
    for (const id of [plainProjectId, customizedProjectId]) {
      await prisma.project.create({
        data: { id, name: id, organizationId },
      });
    }

    // A project that customized Workflow before the cutover.
    const {
      id: _id,
      createdAt,
      updatedAt,
      lifecycleStatus,
      ...workflow
    } = await prisma.workItemTypeTemplate.findUniqueOrThrow({
      where: { typeKey: 'workflow' },
    });
    await prisma.workItemType.create({
      data: {
        ...(workflow as object),
        projectId: customizedProjectId,
      } as never,
    });

    // A legacy item that predates the cutover.
    await prisma.task.create({
      data: {
        name: 'Legacy step',
        type: 'workflow_step',
        status: 'ACTIVE',
        organizationId,
        projectId: plainProjectId,
      },
    });

    registry = new WorkItemTypeRegistryService(prisma, {
      subscribe: async () => undefined,
      publish: async () => undefined,
    } as never);
    await registry.refresh();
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

  it('keeps both definitions in the catalog, archived', async () => {
    const templates = await prisma.workItemTypeTemplate.findMany({
      where: { typeKey: { in: RETIRED } },
    });
    expect(templates.map((t) => t.typeKey).sort()).toEqual(RETIRED.sort());
    expect(templates.every((t) => t.lifecycleStatus === 'archived')).toBe(true);
    expect(
      await prisma.workItemTypeTemplate.count({
        where: { lifecycleStatus: 'active' },
      }),
    ).toBeGreaterThan(10);
  });

  it.each([
    ['without a project copy', () => plainProjectId],
    ['with a project copy', () => customizedProjectId],
  ])('offers neither type for new work in a project %s', (_, project) => {
    const projectId = project();
    const active = registry.getActiveTypeKeys(projectId);
    expect(active).toEqual(
      expect.arrayContaining(['DIAGRAM', 'DIAGRAM_ELEMENT']),
    );
    for (const key of RETIRED) {
      expect(active).not.toContain(key);
      expect(registry.getDefinition(projectId, key)?.status).toBe(
        WorkItemTypeLifecycleStatus.Archived,
      );
      expect(() => registry.assertTypeActive(key, projectId)).toThrow(
        /not a usable type.*Valid types: .*DIAGRAM/,
      );
      expect(registry.getAllowedChildTypes('FEATURE', projectId)).not.toContain(
        key,
      );
    }
  });

  it('still resolves both types for reading, with their provenance', () => {
    expect(
      registry.getDefinition(plainProjectId, 'workflow_step')?.effectiveSource,
    ).toBe(WorkItemTypeEffectiveSource.Canonical);
    expect(
      registry.getDefinition(customizedProjectId, 'workflow')?.effectiveSource,
    ).toBe(WorkItemTypeEffectiveSource.CanonicalOverride);
    expect(registry.getSections('workflow_step', plainProjectId)).not.toEqual(
      [],
    );
  });

  it('leaves other built-in types active', () => {
    for (const key of ['FEATURE', 'DIAGRAM', 'DIAGRAM_ELEMENT', 'STANDARD']) {
      expect(registry.getDefinition(plainProjectId, key)?.status).toBe(
        WorkItemTypeLifecycleStatus.Active,
      );
    }
  });

  it('refuses to make a retired type active again in a project', async () => {
    for (const key of RETIRED) {
      await expect(
        prisma.$transaction((tx) =>
          registry.assertNotCanonicallyRetiredInTransaction(
            tx,
            key,
            customizedProjectId,
            randomUUID(),
          ),
        ),
      ).rejects.toThrow(/retired for all projects/);
    }
    await expect(
      prisma.$transaction((tx) =>
        registry.assertNotCanonicallyRetiredInTransaction(
          tx,
          'DIAGRAM',
          customizedProjectId,
          randomUUID(),
        ),
      ),
    ).resolves.toBeUndefined();
  });
});
