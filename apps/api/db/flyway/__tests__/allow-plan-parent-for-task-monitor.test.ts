import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  EntityType,
  WorkItemTypeEffectiveSource,
} from '@hey-hey/contracts/api/models';
import { Prisma } from '@prisma/client';
import { startInMemoryPostgres } from '../../../src/__tests__/helpers/in-memory-postgres';
import { InMemoryMessageBus } from '../../../src/core/events/in-memory-message-bus.service';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { WorkItemParentageValidator } from '../../../src/services/tasks/work-item-parentage-validator.service';
import { WorkItemTypeRegistryService } from '../../../src/services/tasks/work-item-type-registry.service';

it('migrates Plan parentage for canonical and customized Task Monitor definitions', async () => {
  const postgres = await startInMemoryPostgres();
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  process.env.PROJECT_DATABASE_URL = postgres.url;
  const prisma = new PrismaService();
  try {
    const typeKey = 'TASK_MONITOR';
    const canonical = await prisma.workItemTypeTemplate.findUniqueOrThrow({
      where: { typeKey },
    });
    const original = await prisma.workItemTypeTemplate.update({
      where: { typeKey },
      data: {
        allowedParentTypes: ['FEATURE', 'STANDARD'],
        updatedAt: canonical.updatedAt,
      },
    });
    const organization = await prisma.organization.create({
      data: { name: 'Release engineering', slug: 'release-engineering' },
    });
    const createProject = (name: string) =>
      prisma.project.create({
        data: { organizationId: organization.id, name },
      });
    const canonicalProject = await createProject('Canonical');
    const overrides = [];
    for (const [name, allowedParentTypes, expected] of [
      ['Customized', ['STANDARD'], ['STANDARD', 'PLAN']],
      ['Empty', [], ['PLAN']],
      ['Missing', null, ['PLAN']],
      ['Already allowed', ['PLAN', 'FEATURE'], ['PLAN', 'FEATURE']],
    ] as const) {
      const project = await createProject(name);
      const override = await prisma.workItemType.create({
        data: {
          ...original,
          id: randomUUID(),
          projectId: project.id,
          lifecycleStatus: 'active',
          name: 'Release Monitor',
          description: 'Supervise the release work in this project.',
          allowedParentTypes:
            allowedParentTypes === null
              ? Prisma.JsonNull
              : [...allowedParentTypes],
          sessionRoleGuidance: original.sessionRoleGuidance ?? Prisma.DbNull,
          graphConfiguration: original.graphConfiguration ?? Prisma.DbNull,
          acceptedConfigKinds: original.acceptedConfigKinds ?? Prisma.JsonNull,
          sectionDefinitions: original.sectionDefinitions ?? Prisma.JsonNull,
          edgeTargets: original.edgeTargets ?? Prisma.JsonNull,
          statuses: original.statuses ?? Prisma.JsonNull,
          requiredScalars: original.requiredScalars ?? Prisma.JsonNull,
          forbiddenScalars: original.forbiddenScalars ?? Prisma.JsonNull,
          parentage: original.parentage ?? Prisma.JsonNull,
          tracking: original.tracking ?? Prisma.JsonNull,
          agentSettableStatuses:
            original.agentSettableStatuses ?? Prisma.JsonNull,
          anchorableReportTypes:
            original.anchorableReportTypes ?? Prisma.JsonNull,
          writingStandards: original.writingStandards ?? Prisma.JsonNull,
          capabilities: original.capabilities ?? Prisma.JsonNull,
        },
      });
      overrides.push({ project, override, expected });
    }
    const sql = readFileSync(
      resolve(
        __dirname,
        '../V2026.12.05.094525__allow_plan_parent_for_task_monitor.sql',
      ),
      'utf8',
    );
    const registry = new WorkItemTypeRegistryService(
      prisma,
      new InMemoryMessageBus(),
    );
    const validator = new WorkItemParentageValidator(registry);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await prisma.$transaction(
        sql
          .trim()
          .split(/\n\n(?=--|DO )/)
          .map((statement) => prisma.$executeRawUnsafe(statement)),
      );
      expect(
        await prisma.workItemTypeTemplate.findUniqueOrThrow({
          where: { typeKey },
        }),
      ).toEqual({
        ...original,
        allowedParentTypes: ['FEATURE', 'STANDARD', 'PLAN'],
      });
      for (const { override, expected } of overrides) {
        expect(
          await prisma.workItemType.findUniqueOrThrow({
            where: { id: override.id },
          }),
        ).toEqual({ ...override, allowedParentTypes: expected });
      }
    }

    await registry.refresh();
    for (const [project, source] of [
      [canonicalProject, WorkItemTypeEffectiveSource.Canonical],
      ...overrides.map(
        ({ project }) =>
          [project, WorkItemTypeEffectiveSource.CanonicalOverride] as const,
      ),
    ] as const) {
      expect(registry.getDefinition(project.id, typeKey)?.effectiveSource).toBe(
        source,
      );
      expect(
        validator.evaluate({
          childType: typeKey,
          parentEntityType: EntityType.Task,
          parentType: 'PLAN',
          projectId: project.id,
        }),
      ).toBeNull();
    }
  } finally {
    await prisma.$disconnect();
    await postgres.close();
    if (previousUrl === undefined) {
      delete process.env.PROJECT_DATABASE_URL;
    } else {
      process.env.PROJECT_DATABASE_URL = previousUrl;
    }
  }
}, 180_000);
