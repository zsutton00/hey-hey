import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { WorkItemTypeEffectiveSource } from '@hey-hey/contracts/api/models';
import { Prisma } from '@prisma/client';
import { startInMemoryPostgres } from '../../../src/__tests__/helpers/in-memory-postgres';
import { InMemoryMessageBus } from '../../../src/core/events/in-memory-message-bus.service';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { WorkItemTypeRegistryService } from '../../../src/services/tasks/work-item-type-registry.service';

const MIGRATION =
  '../V2026.12.22.192608__remove_plan_from_task_monitor_launch_methods.sql';
const typeKey = 'TASK_MONITOR';

type Kind = Record<string, unknown> & {
  key: string;
  allowedLaunchMethods: string[];
  setupSettings?: Array<Record<string, unknown>>;
};
type Capabilities = Record<string, unknown> & { monitorKinds?: Kind[] };

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

it('removes Plan from canonical and customised Task Monitor kinds, and nothing else', async () => {
  const postgres = await startInMemoryPostgres();
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  process.env.PROJECT_DATABASE_URL = postgres.url;
  const prisma = new PrismaService();
  try {
    const canonical = await prisma.workItemTypeTemplate.findUniqueOrThrow({
      where: { typeKey },
    });
    // The schema built for tests has the migration applied: put Plan back.
    const shipped = canonical.capabilities as Capabilities;
    const [task, ...otherKinds] = shipped.monitorKinds as Kind[];
    expect(task.allowedLaunchMethods).toEqual(['open', 'quick']);
    const withMethods = (
      methods: string[],
      changes: Partial<Kind> = {},
    ): Kind => ({ ...json(task), allowedLaunchMethods: methods, ...changes });
    const methodSettings = (
      node: Record<string, unknown>,
      run: Record<string, unknown>,
    ) =>
      (task.setupSettings ?? []).map((entry) => {
        if (entry['setting'] === 'nodeMethod') {
          return { ...entry, ...node };
        }
        if (entry['setting'] === 'runMethod') {
          return { ...entry, ...run };
        }
        return entry;
      });
    const before = (kinds: Kind[]): Capabilities => ({
      ...shipped,
      monitorKinds: [...kinds, ...otherKinds],
    });
    const all = ['plan', 'open', 'quick'];
    await prisma.workItemTypeTemplate.update({
      where: { typeKey },
      data: {
        capabilities: before([withMethods(all)]) as Prisma.InputJsonValue,
        updatedAt: canonical.updatedAt,
      },
    });
    const original = await prisma.workItemTypeTemplate.findUniqueOrThrow({
      where: { typeKey },
    });

    const cases: Array<{
      name: string;
      stored: Capabilities;
      expected: Capabilities;
    }> = [
      {
        name: 'All three',
        stored: before([withMethods(all)]),
        expected: before([withMethods(['open', 'quick'])]),
      },
      {
        name: 'Only Plan',
        stored: before([withMethods(['plan'])]),
        expected: before([withMethods(['open', 'quick'])]),
      },
      {
        name: 'No Plan',
        stored: before([withMethods(['quick'])]),
        expected: before([withMethods(['quick'])]),
      },
      { name: 'No kinds', stored: {}, expected: {} },
      {
        name: 'Second kind',
        stored: before([
          withMethods(all),
          withMethods(['quick', 'plan'], { key: 'release' }),
        ]),
        expected: before([
          withMethods(['open', 'quick']),
          withMethods(['quick'], { key: 'release' }),
        ]),
      },
      {
        name: 'Plan settings',
        stored: before([
          withMethods(all, {
            setupSettings: methodSettings(
              { default: 'plan', allowedValues: ['plan', 'quick'] },
              { allowedValues: ['plan'] },
            ),
          }),
        ]),
        expected: before([
          withMethods(['open', 'quick'], {
            setupSettings: methodSettings({ allowedValues: ['quick'] }, {}),
          }),
        ]),
      },
    ];
    const organization = await prisma.organization.create({
      data: { name: 'Plan removal', slug: 'plan-removal' },
    });
    const overrides = [];
    for (const { name, stored, expected } of cases) {
      const project = await prisma.project.create({
        data: { organizationId: organization.id, name },
      });
      const override = await prisma.workItemType.create({
        data: {
          ...original,
          id: randomUUID(),
          projectId: project.id,
          lifecycleStatus: 'active',
          name: 'Release Monitor',
          allowedParentTypes: original.allowedParentTypes ?? Prisma.JsonNull,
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
          capabilities: stored as Prisma.InputJsonValue,
        },
      });
      overrides.push({ project, override, expected });
    }

    const sql = readFileSync(resolve(__dirname, MIGRATION), 'utf8');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await prisma.$executeRawUnsafe(sql);

      const migrated = await prisma.workItemTypeTemplate.findUniqueOrThrow({
        where: { typeKey },
      });
      expect(migrated).toEqual({
        ...original,
        capabilities: before([withMethods(['open', 'quick'])]),
      });
      for (const { override, expected } of overrides) {
        expect(
          await prisma.workItemType.findUniqueOrThrow({
            where: { id: override.id },
          }),
        ).toEqual({ ...override, capabilities: expected });
      }
    }

    const registry = new WorkItemTypeRegistryService(
      prisma,
      new InMemoryMessageBus(),
    );
    await registry.refresh();
    for (const { project } of overrides) {
      const definition = registry.getDefinition(project.id, typeKey);
      expect(definition?.effectiveSource).toBe(
        WorkItemTypeEffectiveSource.CanonicalOverride,
      );
      const kinds = definition?.definition.capabilities?.monitorKinds;
      expect(kinds?.map((kind) => kind.key)).toContain('task');
      for (const kind of kinds ?? []) {
        expect(kind.allowedLaunchMethods).not.toContain('plan');
      }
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
