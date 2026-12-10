import { randomUUID } from 'node:crypto';
import { WorkItemTypeEffectiveSource } from '@hey-hey/contracts/api/models';
import {
  startInMemoryPostgres,
  type InMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import { PrismaService } from '../../../prisma/prisma.service';
import type { ProjectId } from '../../../types';
import {
  monitorKindByKey,
  monitorKindPolicyIssues,
} from '../task-monitor-kind';
import { workItemTypeCapabilitiesSchema } from '../work-item-type-capabilities.schema';
import { WorkItemTypeRegistryService } from '../work-item-type-registry.service';

/** The monitor type as every shipped migration leaves it. */
describe('shipped Test monitor kind', () => {
  const previousDatabaseUrl = process.env.PROJECT_DATABASE_URL;
  const projectId = randomUUID() as ProjectId;
  let database: InMemoryPostgres;
  let prisma: PrismaService;
  let registry: WorkItemTypeRegistryService;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    const organizationId = randomUUID();
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: 'Test monitor fixture',
        slug: `test-monitor-${organizationId}`,
      },
    });
    await prisma.project.create({
      data: {
        id: projectId,
        organizationId,
        name: 'Test monitor fixture',
      },
    });
    registry = new WorkItemTypeRegistryService(prisma, {} as never);
    await registry.refresh();
  }, 180_000);

  afterAll(async () => {
    await prisma.$disconnect();
    await database.close();
    process.env.PROJECT_DATABASE_URL = previousDatabaseUrl;
  });

  const monitorType = () => {
    const summary = registry.getDefinition(projectId, 'TASK_MONITOR');
    expect(summary?.effectiveSource).toBe(
      WorkItemTypeEffectiveSource.Canonical,
    );
    return summary!.definition;
  };

  it('publishes a runnable Test kind beside Task that saving accepts', () => {
    const { capabilities } = monitorType();
    const kinds = capabilities?.monitorKinds ?? [];

    expect(kinds.map((kind) => kind.key)).toEqual(['task', 'test']);
    expect(kinds.flatMap(monitorKindPolicyIssues)).toEqual([]);
    expect(
      workItemTypeCapabilitiesSchema.parse(capabilities).monitorKinds,
    ).toEqual(kinds);

    expect(monitorKindByKey(kinds, 'test')).toMatchObject({
      allowedNodeTypes: ['TEST'],
      allowedLaunchMethods: [],
      fixedAgentMode: 'test_runner',
      start: { type: 'NO_STATUS_CHANGE' },
      done: { type: 'NORMALIZED_RESULT' },
      acceptance: { type: 'NO_STATUS_CHANGE' },
      supervision: { type: 'DIRECT_ACCEPTANCE' },
      itemSource: { expansion: 'LEAF_DESCENDANTS' },
      display: {
        nodeContent: 'VERDICT',
        resultReport: { reportType: 'TEST_REPORT' },
        verdicts: [
          { verdict: 'ACCEPTED', meaning: 'SUCCESS' },
          { verdict: 'FAILED', meaning: 'FAILURE' },
          { verdict: 'BLOCKED', meaning: 'BLOCKED' },
        ],
      },
    });
    expect(
      monitorKindByKey(kinds, 'test')?.setupSettings?.map(
        ({ setting }) => setting,
      ),
    ).toEqual([
      'machine',
      'worktreeBranch',
      'guidance',
      'runProvider',
      'runModel',
      'runEffort',
      'runFastMode',
      'nodeProvider',
      'nodeModel',
      'nodeEffort',
      'nodeFastMode',
    ]);
  });

  it('keeps Task showing its work items and lets a monitor sit under a Test', () => {
    const definition = monitorType();
    const task = monitorKindByKey(
      definition.capabilities?.monitorKinds,
      'task',
    );

    expect(task?.display?.nodeContent).toBe('WORK_ITEM');
    expect(task?.itemSource).toBeUndefined();
    expect(definition.allowedParentTypes).toEqual([
      'FEATURE',
      'STANDARD',
      'TEST',
    ]);
  });
});
