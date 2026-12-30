import type { ApiRuntime } from '../../../../shared/runtime/clients/shared';
import {
  resetCapabilityCatalogForTests,
  setCapabilityCatalogForTests,
} from '../../../../shared/runtime/components/AgentSession/capabilityCatalog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildTaskMonitorRunEffectPayload } from '../../../../commands/agent-session-starter';
import { taskMonitorStateStoreCodec } from '../machine';
import { taskMonitorLaunchInputFromDeclaration } from '../launch-effect-handlers';
import { NOOP_LOGGER } from '../../../../server/logger';
import { TaskMonitorNodeServices } from '../../kinds/task-monitor-node-services';
import { toRepositoryPath } from '../../../../repo/index';
import { createTestPlatformAuthContext } from '../../../../server/monitors/test-owners.test-support';
import type { TaskMonitorPlanGuidance } from '@hey-hey/contracts/agent-bridge';
import { TaskMonitorStartRuntime } from '../../../../server/task-monitor-start';
import type { WorkItemTypeMonitorKind } from '@hey-hey/contracts/api/models';
import {
  shippedTestMonitorKind,
  directResultKind,
  fetchServingMonitorKinds,
  mixedMonitorKinds,
  nodeResultPayload,
  type ServedNodeResult,
} from '../../kinds/task-monitor-kind.test-support';
import type { TaskMonitorStartMonitor } from '../../../../server/task-monitor-start';
import { TaskMonitorCoordinatorConversation } from '../../../../server/task-monitor-coordinator-conversation';
import { TaskMonitorCoordinatorRunner } from '../../../../server/monitors/runner';
import type {
  CoordinateTaskMonitorWorkEffect,
  PersistTaskMonitorLaunchEffect,
  ProjectTaskMonitorStartedEffect,
  ReconcileTaskMonitorLaunchEffect,
  ValidateTaskMonitorLaunchEffect,
} from '../effects';
import {
  TaskMonitorCoordinationEffectHandler,
  TaskMonitorLaunchPersistenceEffectHandler,
  TaskMonitorLaunchValidationEffectHandler,
  TaskMonitorLoadEffectHandler,
  TaskMonitorLaunchReconciliationEffectHandler,
  TaskMonitorStartedProjectionEffectHandler,
} from '../monitor-effect-handlers';
import { useTestCapabilityCatalog } from '../../../../test-support/capability-catalog';

const ORGANIZATION_ID = '10000000-0000-4000-8000-000000000001';
const PROJECT_ID = '20000000-0000-4000-8000-000000000002';
const MONITOR_ID = '30000000-0000-4000-8000-000000000003';
const OTHER_MONITOR_ID = '31000000-0000-4000-8000-000000000031';
const TASK_A_ID = '40000000-0000-4000-8000-000000000004';
const TASK_B_ID = '50000000-0000-4000-8000-000000000005';
const PLAN_ID = '60000000-0000-4000-8000-000000000006';
const STAGE_ID = '70000000-0000-4000-8000-000000000007';
const STEP_ID = '80000000-0000-4000-8000-000000000008';
const COORDINATOR_CONVERSATION_ID = '90000000-0000-4000-8000-000000000009';
const SERVICE_ID = 'c1000000-0000-4000-8000-00000000000c';

const makeCoordinatorRunner = (): TaskMonitorCoordinatorRunner => {
  const runner = Object.create(
    TaskMonitorCoordinatorRunner.prototype,
  ) as TaskMonitorCoordinatorRunner;
  vi.spyOn(runner, 'ensureTaskMonitorRun').mockResolvedValue({
    runId: 'coordinator-run',
    coordinatorAgentSessionId: 'coordinator-session',
  });
  return runner;
};

const makeCoordinatorConversation = (): TaskMonitorCoordinatorConversation => {
  const coordinatorConversation = Object.create(
    TaskMonitorCoordinatorConversation.prototype,
  ) as TaskMonitorCoordinatorConversation;
  vi.spyOn(coordinatorConversation, 'resolve').mockResolvedValue(COORDINATOR_CONVERSATION_ID);
  return coordinatorConversation;
};

const planGuidance = {
  plan: { id: PLAN_ID, title: 'Plan', outcome: 'Deliver the selected work.' },
  stage: { id: STAGE_ID, title: 'Implementation' },
  step: { id: STEP_ID, title: 'Implement' },
} satisfies TaskMonitorPlanGuidance;

const executionPlan = [
  {
    taskId: TASK_A_ID,
    dependsOnTaskIds: [],
    method: 'quick' as const,
    provider: 'codex' as const,
    model: 'gpt-6-sol',
    reasoningEffort: 'high' as const,
    fastMode: true,
    agentSessionId: null,
  },
  {
    taskId: TASK_B_ID,
    dependsOnTaskIds: [TASK_A_ID],
    method: 'open' as const,
    provider: 'codex' as const,
    model: 'gpt-6-sol',
    reasoningEffort: 'high' as const,
    fastMode: false,
    agentSessionId: null,
  },
];

const TASK_KIND_KEY = 'task';
const DIRECT_KIND_KEY = directResultKind().key;

const monitor = (
  cursor = 0,
  status = 'BACKLOG',
  agentSessionId: string | null = null,
  kind = TASK_KIND_KEY,
): TaskMonitorStartMonitor => ({
  id: MONITOR_ID,
  name: 'Monitor',
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
  status,
  definition: {
    kind,
    executionPlan: executionPlan.map((entry, index) => ({
      taskId: entry.taskId,
      dependsOnTaskIds: entry.dependsOnTaskIds,
      launchConfiguration: {
        method: entry.method,
        provider: entry.provider,
        model: entry.model,
        reasoningEffort: entry.reasoningEffort,
        fastMode: entry.fastMode,
      },
      agentSessionId: index === cursor ? agentSessionId : null,
    })),
    launchPolicy: { terminalSupervision: { mode: 'AGENT_DECIDES' as const } },
    cursor,
  },
});

const launchPersistenceEffect = (): PersistTaskMonitorLaunchEffect => ({
  type: 'PERSIST_TASK_MONITOR_LAUNCH',
  taskMonitorId: MONITOR_ID,
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
  taskId: TASK_A_ID,
  cursor: 0,
  agentSessionId: '90000000-0000-4000-8000-000000000009',
});

const task = (taskId: string, status: string) => ({
  id: taskId,
  name: taskId === TASK_A_ID ? 'Task A' : 'Task B',
  type: 'STANDARD',
  description: 'Implement the selected work.',
  acceptanceCriteria: null,
  status,
  serviceIds: ['service-1'],
});

/** A runtime whose project declares the Task kind beside the test-only direct-acceptance kind. */
const makeRuntime = (
  kinds: readonly WorkItemTypeMonitorKind[] = mixedMonitorKinds(),
  nodeResults: readonly ServedNodeResult[] = [],
): TaskMonitorStartRuntime =>
  new TaskMonitorStartRuntime({
    apiBaseUrl: 'https://api.test/v1',
    fetchImpl: fetchServingMonitorKinds({ [PROJECT_ID]: kinds }, undefined, nodeResults),
    authContext: createTestPlatformAuthContext(null, 'token'),
    logger: NOOP_LOGGER,
  });

const SESSION_A_ID = 'a1000000-0000-4000-8000-00000000000a';
const SESSION_B_ID = 'b1000000-0000-4000-8000-00000000000b';

/**
 * A runtime for monitors of the test-only normalized-result kind. Every node reads
 * COMPLETED, so only its sessions' MONITOR_NODE_RESULT reports can make it done: sessions in
 * `accepted` recorded an accepted result for their node, the others a failed one.
 */
const makeDirectResultRuntime = (accepted: readonly string[]): TaskMonitorStartRuntime => {
  const results = [
    { session: SESSION_A_ID, node: TASK_A_ID },
    { session: SESSION_B_ID, node: TASK_B_ID },
  ].map(({ session, node }) => ({
    reportId: crypto.randomUUID(),
    agentSessionId: session,
    payload: nodeResultPayload(node, accepted.includes(session) ? 'ACCEPTED' : 'FAILED'),
  }));
  const runtime = makeRuntime(mixedMonitorKinds(), results);
  vi.spyOn(runtime, 'readNodeItem').mockImplementation(({ taskId }) =>
    Promise.resolve({ ...task(taskId, 'COMPLETED'), type: 'BUG' }),
  );
  vi.spyOn(runtime, 'readTask').mockImplementation(({ taskId }) =>
    Promise.resolve(task(taskId, 'COMPLETED')),
  );
  return runtime;
};

const withSessions = (sessionA: string | null, sessionB: string | null) => [
  { ...executionPlan[0]!, agentSessionId: sessionA },
  { ...executionPlan[1]!, agentSessionId: sessionB },
];

const validationEffect = (cursor = 1): ValidateTaskMonitorLaunchEffect => ({
  type: 'VALIDATE_TASK_MONITOR_LAUNCH',
  kindKey: TASK_KIND_KEY,
  taskMonitorId: MONITOR_ID,
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
  requestedLaunchConfig: {
    taskId: executionPlan[cursor]?.taskId ?? TASK_A_ID,
    method: executionPlan[cursor]?.method ?? 'quick',
    provider: 'codex',
    model: 'gpt-6-sol',
    reasoningEffort: 'high',
    fastMode: executionPlan[cursor]?.fastMode,
  },
  executionPlan,
  cursor,
  taskId: executionPlan[cursor]?.taskId ?? TASK_A_ID,
  userGuidance: 'Keep the change focused.',
  worktree: null,
  terminalPolicy: { mode: 'AGENT_DECIDES' },
});

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  resetCapabilityCatalogForTests();
});

useTestCapabilityCatalog();

describe('Task Monitor launch reconciliation effects', () => {
  it('does not attach an Agent Session identity to an absent operation outcome', async () => {
    const effect: ReconcileTaskMonitorLaunchEffect = {
      type: 'RECONCILE_TASK_MONITOR_LAUNCH',
      kindKey: TASK_KIND_KEY,
      taskMonitorId: MONITOR_ID,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      taskId: TASK_A_ID,
      cursor: 0,
      operation: 'RUN_START',
      agentSessionId: '90000000-0000-4000-8000-000000000009',
    };
    const handler = new TaskMonitorLaunchReconciliationEffectHandler(
      makeRuntime(),
      {} as ApiRuntime,
      { lookupByAgentSessionId: vi.fn(() => null) } as never,
      NOOP_LOGGER,
    );

    const settlement = await handler.execute(effect);

    expect(settlement).toEqual({
      status: 'succeeded',
      outcome: {
        type: 'OPERATION_ABSENT',
        taskMonitorId: MONITOR_ID,
        taskId: TASK_A_ID,
        cursor: 0,
        operation: 'RUN_START',
      },
    });
  });
});

describe('Task Monitor load and coordination effects', () => {
  it('loads only a matching owned definition and projects coordination data', async () => {
    const runtime = makeRuntime();
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(monitor());
    const handler = new TaskMonitorLoadEffectHandler(runtime, NOOP_LOGGER);

    await expect(
      handler.execute({
        type: 'LOAD_TASK_MONITOR',
        taskMonitorId: MONITOR_ID,
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestedLaunchConfig: {
          taskId: TASK_A_ID,
          method: 'quick',
          provider: 'codex',
          model: 'gpt-6-sol',
          reasoningEffort: 'high',
          fastMode: true,
        },
      }),
    ).resolves.toMatchObject({
      status: 'succeeded',
      outcome: {
        type: 'MONITOR_LOADED',
        taskMonitorId: MONITOR_ID,
        executionPlan,
        cursor: 0,
        terminalPolicy: { mode: 'AGENT_DECIDES' },
      },
    });
  });

  it('rejects a START launch configuration that does not match the loaded cursor work', async () => {
    const runtime = makeRuntime();
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(monitor());
    const handler = new TaskMonitorLoadEffectHandler(runtime, NOOP_LOGGER);

    await expect(
      handler.execute({
        type: 'LOAD_TASK_MONITOR',
        taskMonitorId: MONITOR_ID,
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestedLaunchConfig: {
          taskId: TASK_A_ID,
          method: 'quick',
          provider: 'codex',
          model: 'gpt-5.6',
          reasoningEffort: 'high',
        },
      }),
    ).resolves.toMatchObject({ status: 'failed', outcome: { type: 'MONITOR_LOAD_FAILED' } });
  });

  it('skips completed work in order and selects only the first dependency-ready Task', async () => {
    const runtime = makeRuntime();
    const readTask = vi
      .spyOn(runtime, 'readTask')
      .mockImplementation(({ taskId }) =>
        Promise.resolve(task(taskId, taskId === TASK_A_ID ? 'COMPLETED' : 'BACKLOG')),
      );
    const effect: CoordinateTaskMonitorWorkEffect = {
      type: 'COORDINATE_TASK_MONITOR_WORK',
      kindKey: TASK_KIND_KEY,
      taskMonitorId: MONITOR_ID,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      executionPlan,
      cursor: 0,
    };

    await expect(
      new TaskMonitorCoordinationEffectHandler(runtime, NOOP_LOGGER).execute(effect),
    ).resolves.toEqual({
      status: 'succeeded',
      outcome: { type: 'WORK_SELECTED', taskMonitorId: MONITOR_ID, taskId: TASK_B_ID, cursor: 1 },
    });
    expect(readTask).toHaveBeenCalledTimes(3);
  });
});

describe('Task Monitor coordination with a configured normalized-result kind', () => {
  const coordinate = (
    runtime: TaskMonitorStartRuntime,
    plan: ReturnType<typeof withSessions>,
    cursor = 0,
  ) =>
    new TaskMonitorCoordinationEffectHandler(runtime, NOOP_LOGGER).execute({
      type: 'COORDINATE_TASK_MONITOR_WORK',
      kindKey: DIRECT_KIND_KEY,
      taskMonitorId: MONITOR_ID,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      executionPlan: plan,
      cursor,
    });

  it('selects a node whose status is COMPLETED but which has no accepted result', async () => {
    await expect(
      coordinate(makeDirectResultRuntime([]), withSessions(null, null)),
    ).resolves.toMatchObject({
      outcome: { type: 'WORK_SELECTED', taskId: TASK_A_ID, cursor: 0 },
    });
  });

  it('skips nodes whose recorded sessions have accepted results and exhausts the plan', async () => {
    await expect(
      coordinate(
        makeDirectResultRuntime([SESSION_A_ID, SESSION_B_ID]),
        withSessions(SESSION_A_ID, SESSION_B_ID),
      ),
    ).resolves.toMatchObject({
      status: 'succeeded',
      outcome: { type: 'WORK_EXHAUSTED', cursor: executionPlan.length },
    });
  });

  it('selects the next node once its dependency has an accepted result', async () => {
    await expect(
      coordinate(makeDirectResultRuntime([SESSION_A_ID]), withSessions(SESSION_A_ID, null)),
    ).resolves.toMatchObject({
      outcome: { type: 'WORK_SELECTED', taskId: TASK_B_ID, cursor: 1 },
    });
  });

  it('blocks a node whose dependency result failed, naming that dependency', async () => {
    const runtime = makeDirectResultRuntime([]);
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(monitor(1));

    await expect(coordinate(runtime, withSessions(SESSION_A_ID, null), 1)).resolves.toMatchObject({
      status: 'failed',
      outcome: {
        type: 'COORDINATION_FAILED',
        reason: expect.stringContaining(TASK_A_ID),
      },
    });
  });

  it('keeps an accepted node accepted after its session saves a later failure', async () => {
    const runtime = makeDirectResultRuntime([]);
    const recorded = monitor(0, 'ACTIVE', SESSION_A_ID, DIRECT_KIND_KEY);
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(recorded);
    const plan = withSessions(SESSION_A_ID, null);

    recorded.definition.executionPlan[0]!.operationEvidence = {
      agentSessionId: SESSION_A_ID,
      turnId: crypto.randomUUID(),
      reportId: crypto.randomUUID(),
    };
    await expect(coordinate(runtime, plan)).resolves.toMatchObject({
      outcome: { type: 'WORK_SELECTED', taskId: TASK_B_ID, cursor: 1 },
    });

    // Another session's acceptance says nothing about this one.
    recorded.definition.executionPlan[0]!.operationEvidence.agentSessionId = SESSION_B_ID;
    await expect(coordinate(runtime, plan)).resolves.toMatchObject({
      outcome: { type: 'COORDINATION_FAILED' },
    });
  });

  it('keeps a failed node failed after its session saves a later pass', async () => {
    const runtime = makeDirectResultRuntime([SESSION_A_ID]);
    const persisted = vi
      .spyOn(runtime, 'persistFailureProgress')
      .mockResolvedValue(monitor(2, 'ACTIVE', null, DIRECT_KIND_KEY));
    const reason = 'The confirmation never appeared.';
    const plan = [
      {
        ...executionPlan[0]!,
        agentSessionId: SESSION_A_ID,
        outcome: { status: 'FAILED' as const, reason },
      },
      { ...executionPlan[1]!, agentSessionId: null },
    ];

    await expect(coordinate(runtime, plan)).resolves.toMatchObject({
      outcome: { type: 'WORK_EXHAUSTED' },
    });
    const [, outcomes] = persisted.mock.calls[0]!;
    expect(Object.fromEntries(outcomes)).toEqual({
      [TASK_B_ID]: { status: 'BLOCKED', reason, failedTaskId: TASK_A_ID },
    });
  });

  it('blocks the dependents of a node that needs setup and carries on with independent work', async () => {
    const TASK_C_ID = 'c0000000-0000-4000-8000-00000000000c';
    const reason = 'No Service is recorded as testing Web.';
    const runtime = makeDirectResultRuntime([]);
    const persisted = vi
      .spyOn(runtime, 'persistFailureProgress')
      .mockResolvedValue(monitor(2, 'ACTIVE', null, DIRECT_KIND_KEY));
    const plan = [
      {
        ...executionPlan[0]!,
        agentSessionId: SESSION_A_ID,
        outcome: { status: 'SETUP_NEEDED' as const, reason },
      },
      { ...executionPlan[1]!, agentSessionId: null },
      { ...executionPlan[0]!, taskId: TASK_C_ID, agentSessionId: null },
    ];

    await expect(coordinate(runtime, plan)).resolves.toMatchObject({
      status: 'succeeded',
      outcome: { type: 'WORK_SELECTED', taskId: TASK_C_ID, cursor: 2 },
    });
    const [, outcomes] = persisted.mock.calls[0]!;
    expect(Object.fromEntries(outcomes)).toEqual({
      [TASK_B_ID]: { status: 'BLOCKED', reason, failedTaskId: TASK_A_ID },
    });
  });

  it('fails only the monitor whose own kind cannot run, while a Task monitor in the project proceeds', async () => {
    const brokenDirectKind = {
      ...directResultKind(),
      done: { type: 'ITEM_STATUS' as const, status: 'COMPLETED' as const },
    };
    const runtime = makeRuntime([mixedMonitorKinds()[0]!, brokenDirectKind]);
    vi.spyOn(runtime, 'readTask').mockImplementation(({ taskId }) =>
      Promise.resolve(task(taskId, 'BACKLOG')),
    );
    const handler = new TaskMonitorCoordinationEffectHandler(runtime, NOOP_LOGGER);
    const effect = {
      type: 'COORDINATE_TASK_MONITOR_WORK' as const,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      executionPlan,
      cursor: 0,
    };

    await expect(
      handler.execute({ ...effect, taskMonitorId: MONITOR_ID, kindKey: DIRECT_KIND_KEY }),
    ).resolves.toMatchObject({
      status: 'failed',
      outcome: {
        type: 'COORDINATION_FAILED',
        reason: expect.stringContaining('DIRECT_ACCEPTANCE requires NORMALIZED_RESULT'),
      },
    });
    await expect(
      handler.execute({ ...effect, taskMonitorId: OTHER_MONITOR_ID, kindKey: TASK_KIND_KEY }),
    ).resolves.toMatchObject({
      outcome: { type: 'WORK_SELECTED', taskId: TASK_A_ID },
    });
  });
});

describe('Task Monitor kinds selected per monitor in one project', () => {
  const coordinate = (
    runtime: TaskMonitorStartRuntime,
    taskMonitorId: string,
    kindKey: string | null,
    plan: ReturnType<typeof withSessions>,
  ) =>
    new TaskMonitorCoordinationEffectHandler(runtime, NOOP_LOGGER).execute({
      type: 'COORDINATE_TASK_MONITOR_WORK',
      kindKey,
      taskMonitorId,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      executionPlan: plan,
      cursor: 0,
    });

  it('finishes a Task monitor by item status and a direct monitor by its node results', async () => {
    const runtime = makeDirectResultRuntime([SESSION_A_ID]);
    const plan = withSessions(SESSION_A_ID, null);

    await expect(coordinate(runtime, OTHER_MONITOR_ID, TASK_KIND_KEY, plan)).resolves.toMatchObject(
      { status: 'succeeded', outcome: { type: 'WORK_EXHAUSTED', cursor: executionPlan.length } },
    );
    await expect(coordinate(runtime, MONITOR_ID, DIRECT_KIND_KEY, plan)).resolves.toMatchObject({
      status: 'succeeded',
      outcome: { type: 'WORK_SELECTED', taskId: TASK_B_ID, cursor: 1 },
    });
  });

  it('fails only the monitor whose recorded kind the type does not declare', async () => {
    const runtime = makeRuntime();
    vi.spyOn(runtime, 'readTask').mockImplementation(({ taskId }) =>
      Promise.resolve(task(taskId, 'BACKLOG')),
    );
    const plan = withSessions(null, null);

    await expect(coordinate(runtime, MONITOR_ID, 'retired-kind', plan)).resolves.toMatchObject({
      status: 'failed',
      outcome: {
        type: 'COORDINATION_FAILED',
        reason: expect.stringContaining('selects the "retired-kind" kind'),
      },
    });
    await expect(coordinate(runtime, OTHER_MONITOR_ID, TASK_KIND_KEY, plan)).resolves.toMatchObject(
      { outcome: { type: 'WORK_SELECTED', taskId: TASK_A_ID } },
    );
  });

  it('resolves state persisted without a key from the kind the monitor recorded', async () => {
    const runtime = makeDirectResultRuntime([]);
    const readMonitor = vi
      .spyOn(runtime, 'readMonitor')
      .mockResolvedValue(monitor(0, 'ACTIVE', null, TASK_KIND_KEY));

    // Every node reads COMPLETED; only the Task kind treats that as done.
    await expect(
      coordinate(runtime, MONITOR_ID, null, withSessions(SESSION_A_ID, SESSION_B_ID)),
    ).resolves.toMatchObject({ outcome: { type: 'WORK_EXHAUSTED' } });
    expect(readMonitor).toHaveBeenCalledWith({
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      monitorId: MONITOR_ID,
    });
  });
});

/** The validation handler with a project whose listed Services are all bound on this machine. */
const launchValidation = (
  runtime: TaskMonitorStartRuntime,
  boundServiceIds: readonly string[] = [],
) => {
  const nodeServices = new TaskMonitorNodeServices({
    apiRuntime: {
      clients: {
        services: {
          listServices: () =>
            Promise.resolve({ data: { data: boundServiceIds.map((id) => ({ id })) } }),
        },
      },
    } as unknown as ApiRuntime,
    repoStore: {
      getBinding: (serviceId) =>
        Promise.resolve({
          serviceId,
          repositoryPath: toRepositoryPath('/repository'),
          createdAt: '2026-11-29T00:00:00.000Z',
          updatedAt: '2026-11-29T00:00:00.000Z',
        }),
    },
    logger: NOOP_LOGGER,
  });
  return new TaskMonitorLaunchValidationEffectHandler(runtime, nodeServices, NOOP_LOGGER);
};

describe('Task Monitor launch validation effect', () => {
  it('dispatches a fixed mode and rejects an old coding method before activating the node', async () => {
    const kind = shippedTestMonitorKind();
    const runtime = makeRuntime([kind]);
    const readNode = vi.spyOn(runtime, 'readNodeItem').mockImplementation(async ({ taskId }) => ({
      ...task(taskId, 'ACTIVE'),
      type: kind.allowedNodeTypes[0]!,
      serviceIds: [SERVICE_ID],
    }));
    const executionPlanWithoutMethods = executionPlan.map((entry) => ({
      ...entry,
      acceptedFreshnessRevision: 'reviewed-' + entry.taskId,
      testFreshnessAction: 'REGENERATE' as const,
      dependsOnTaskIds: [],
      method: undefined,
    }));
    const storedMonitor = monitor(0, 'ACTIVE', null, kind.key);
    for (const node of storedMonitor.definition.executionPlan) {
      node.launchConfiguration.acceptedFreshnessRevision = 'reviewed-' + node.taskId;
      node.launchConfiguration.testFreshnessAction = 'REGENERATE';
      delete node.launchConfiguration.method;
      node.dependsOnTaskIds = [];
    }
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(storedMonitor);
    vi.spyOn(runtime, 'persistCursor').mockImplementation(async ({ cursor }) => {
      storedMonitor.definition.cursor = cursor;
      return storedMonitor;
    });
    const logError = vi.spyOn(NOOP_LOGGER, 'error');
    const handler = launchValidation(runtime, [SERVICE_ID]);
    const effect = { ...validationEffect(0), kindKey: kind.key };
    const failure = await handler.execute(effect);
    expect(failure.outcome.type).toBe('LAUNCH_VALIDATION_FAILED');
    expect(logError).toHaveBeenCalledWith(
      'task_monitor.machine.launch_validation.failed',
      expect.objectContaining({
        reason: expect.stringContaining('fixes agent mode "test_runner"'),
      }),
    );
    expect(readNode).not.toHaveBeenCalled();

    const guidance = 'Run against staging at https://staging.example.com.';
    for (const [cursor, entry] of executionPlanWithoutMethods.entries()) {
      const nextEffect = validationEffect(cursor);
      const result = await handler.execute({
        ...nextEffect,
        kindKey: kind.key,
        userGuidance: guidance,
        executionPlan: executionPlanWithoutMethods,
        requestedLaunchConfig: { ...nextEffect.requestedLaunchConfig, method: undefined },
      });
      const outcome = taskMonitorStateStoreCodec.decodeOutcome(
        JSON.parse(JSON.stringify(result.outcome)),
      );
      if (outcome.type !== 'LAUNCH_VALIDATED') {
        throw new Error(`Expected a validated monitor launch: ${JSON.stringify(outcome)}`);
      }
      const launch = buildTaskMonitorRunEffectPayload(
        taskMonitorLaunchInputFromDeclaration(outcome.launch),
        cursor === 0 ? SESSION_A_ID : SESSION_B_ID,
        'paired-machine',
        COORDINATOR_CONVERSATION_ID,
        crypto.randomUUID(),
      );
      expect(launch).toMatchObject({
        handlerPromptType: 'test_runner',
        payload: {
          promptType: 'test_runner',
          testRun: {
            targetItemId: entry.taskId,
            guidance,
            scriptAction: 'REGENERATE',
            acceptedFreshnessRevision: 'reviewed-' + entry.taskId,
          },
        },
      });
      expect(launch.config).not.toHaveProperty('method');
      expect(launch).toMatchObject({ serviceIds: [SERVICE_ID], launchServiceId: SERVICE_ID });
    }
  });

  it('accepts a runtime-only model and service tier from the initialized shared catalog', async () => {
    setCapabilityCatalogForTests([
      {
        provider: 'codex',
        models: [
          {
            id: 'runtime-only-model',
            label: 'Runtime only',
            efforts: ['high'],
            serviceTiers: ['priority'],
          },
        ],
      },
    ]);
    const runtime = makeRuntime();
    vi.spyOn(runtime, 'readTask').mockResolvedValue(task(TASK_A_ID, 'ACTIVE'));
    vi.spyOn(runtime, 'resolvePlanContext').mockResolvedValue(null);
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(monitor(0, 'ACTIVE'));
    const baseEntry = executionPlan[0];
    if (!baseEntry) throw new Error('Expected a Task Monitor execution entry.');
    const entry = {
      ...baseEntry,
      model: 'runtime-only-model',
      reasoningEffort: 'high' as const,
      fastMode: true,
    };

    await expect(
      launchValidation(runtime).execute({
        ...validationEffect(0),
        executionPlan: [entry],
        requestedLaunchConfig: {
          taskId: TASK_A_ID,
          method: 'quick',
          provider: 'codex',
          model: 'runtime-only-model',
          reasoningEffort: 'high',
          fastMode: true,
        },
      }),
    ).resolves.toMatchObject({
      status: 'succeeded',
      outcome: {
        type: 'LAUNCH_VALIDATED',
        launch: { model: 'runtime-only-model', fastMode: true },
      },
    });
  });

  it('leaves a stored model this machine does not list to the provider to judge', async () => {
    setCapabilityCatalogForTests([
      { provider: 'codex', models: [{ id: 'listed-model', label: 'Listed', efforts: ['high'] }] },
    ]);
    const runtime = makeRuntime();
    vi.spyOn(runtime, 'readTask').mockResolvedValue(task(TASK_A_ID, 'ACTIVE'));
    vi.spyOn(runtime, 'resolvePlanContext').mockResolvedValue(null);
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(monitor(0, 'ACTIVE'));
    const baseEntry = executionPlan[0];
    if (!baseEntry) throw new Error('Expected a Task Monitor execution entry.');
    const entry = { ...baseEntry, model: 'retired-model', reasoningEffort: 'high' as const };

    await expect(
      launchValidation(runtime).execute({
        ...validationEffect(0),
        executionPlan: [entry],
        requestedLaunchConfig: {
          taskId: TASK_A_ID,
          method: 'quick',
          provider: 'codex',
          model: 'retired-model',
          reasoningEffort: 'high',
        },
      }),
    ).resolves.toMatchObject({
      status: 'succeeded',
      outcome: { type: 'LAUNCH_VALIDATED', launch: { model: 'retired-model' } },
    });
  });

  it('validates selected persisted work after coordination skips a differently configured completed node', async () => {
    const runtime = makeRuntime();
    const selected = task(TASK_B_ID, 'ACTIVE');
    vi.spyOn(runtime, 'readTask').mockImplementation(({ taskId }) =>
      Promise.resolve(taskId === TASK_B_ID ? selected : task(TASK_A_ID, 'COMPLETED')),
    );
    vi.spyOn(runtime, 'resolvePlanContext').mockResolvedValue(null);
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(monitor(1, 'ACTIVE'));
    const effect = validationEffect();
    const differentlyConfiguredStart = {
      ...effect,
      requestedLaunchConfig: {
        taskId: TASK_B_ID,
        method: 'open' as const,
        provider: 'claude' as const,
        model: 'claude-sonnet-5-5',
        reasoningEffort: 'high' as const,
      },
    };

    await expect(
      launchValidation(runtime).execute(differentlyConfiguredStart),
    ).resolves.toMatchObject({
      status: 'succeeded',
      outcome: { type: 'LAUNCH_VALIDATED', taskId: TASK_B_ID },
    });
  });

  it('refuses a saved Plan task before changing anything, naming the allowed methods', async () => {
    const runtime = makeRuntime();
    vi.spyOn(runtime, 'readTask').mockImplementation(({ taskId }) =>
      Promise.resolve(task(taskId, taskId === TASK_B_ID ? 'BACKLOG' : 'COMPLETED')),
    );
    vi.spyOn(runtime, 'resolvePlanContext').mockResolvedValue(null);
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(monitor(0));
    const persistTaskStatus = vi.spyOn(runtime, 'persistTaskStatus');
    const persistCursor = vi.spyOn(runtime, 'persistCursor');
    const effect = validationEffect();

    const result = await launchValidation(runtime).execute({
      ...effect,
      requestedLaunchConfig: { ...effect.requestedLaunchConfig, method: 'plan' },
      executionPlan: effect.executionPlan.map((node) => ({ ...node, method: 'plan' as const })),
    });

    expect(result).toMatchObject({ status: 'failed' });
    expect(JSON.stringify(result)).toContain('(allowed: open, quick)');
    expect(persistTaskStatus).not.toHaveBeenCalled();
    expect(persistCursor).not.toHaveBeenCalled();
  });

  it('activates the canonical Task before the separate monitor projection and returns a projection-only launch', async () => {
    const runtime = makeRuntime();
    const selected = task(TASK_B_ID, 'BACKLOG');
    vi.spyOn(runtime, 'readTask').mockImplementation(({ taskId }) =>
      Promise.resolve(taskId === TASK_B_ID ? selected : task(TASK_A_ID, 'COMPLETED')),
    );
    vi.spyOn(runtime, 'resolvePlanContext').mockResolvedValue(planGuidance);
    const persistTaskStatus = vi
      .spyOn(runtime, 'persistTaskStatus')
      .mockResolvedValue({ ...selected, status: 'ACTIVE' });
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(monitor(0));
    const persistCursor = vi.spyOn(runtime, 'persistCursor').mockResolvedValue(monitor(1));
    const persistMonitorActive = vi
      .spyOn(runtime, 'persistMonitorActive')
      .mockResolvedValue(monitor(1, 'ACTIVE'));

    const result = await launchValidation(runtime).execute(validationEffect());

    expect(result).toMatchObject({
      status: 'succeeded',
      outcome: {
        type: 'LAUNCH_VALIDATED',
        launch: {
          taskMonitorId: MONITOR_ID,
          taskId: TASK_B_ID,
          method: 'open',
          provider: 'codex',
          model: 'gpt-6-sol',
          reasoningEffort: 'high',
          fastMode: false,
          serviceIds: ['service-1'],
          planGuidance,
          executionOrder: [TASK_A_ID, TASK_B_ID],
          terminalPolicy: { mode: 'AGENT_DECIDES' },
        },
      },
    });
    expect(persistTaskStatus).toHaveBeenCalledWith(expect.objectContaining({ status: 'ACTIVE' }));
    expect(persistTaskStatus.mock.invocationCallOrder[0]).toBeLessThan(
      persistCursor.mock.invocationCallOrder[0] ?? 0,
    );
    expect(persistCursor.mock.invocationCallOrder[0]).toBeLessThan(
      persistMonitorActive.mock.invocationCallOrder[0] ?? 0,
    );
    expect(result.outcome).not.toHaveProperty('task');
  });

  it('launches a configured no-status-change node without mutating its status once its dependency result is accepted', async () => {
    const runtime = makeDirectResultRuntime([SESSION_A_ID]);
    vi.spyOn(runtime, 'readNodeItem').mockImplementation(({ taskId }) =>
      Promise.resolve({ ...task(taskId, 'BACKLOG'), type: 'BUG' }),
    );
    vi.spyOn(runtime, 'resolvePlanContext').mockResolvedValue(null);
    const persistTaskStatus = vi.spyOn(runtime, 'persistTaskStatus');
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(
      monitor(0, 'BACKLOG', null, DIRECT_KIND_KEY),
    );
    vi.spyOn(runtime, 'persistCursor').mockResolvedValue(
      monitor(1, 'BACKLOG', null, DIRECT_KIND_KEY),
    );
    vi.spyOn(runtime, 'persistMonitorActive').mockResolvedValue(
      monitor(1, 'ACTIVE', null, DIRECT_KIND_KEY),
    );

    const result = await launchValidation(runtime).execute({
      ...validationEffect(),
      kindKey: DIRECT_KIND_KEY,
      executionPlan: withSessions(SESSION_A_ID, null),
    });

    expect(result).toMatchObject({
      status: 'succeeded',
      outcome: {
        type: 'LAUNCH_VALIDATED',
        launch: { taskId: TASK_B_ID, kindKey: DIRECT_KIND_KEY },
      },
    });
    expect(persistTaskStatus).not.toHaveBeenCalled();
  });

  it("still makes a Task monitor's selected Task ACTIVE before delegation in a project that also declares a direct kind", async () => {
    const runtime = makeRuntime();
    vi.spyOn(runtime, 'readTask').mockImplementation(({ taskId }) =>
      Promise.resolve(task(taskId, taskId === TASK_A_ID ? 'COMPLETED' : 'BACKLOG')),
    );
    vi.spyOn(runtime, 'resolvePlanContext').mockResolvedValue(null);
    const persistTaskStatus = vi
      .spyOn(runtime, 'persistTaskStatus')
      .mockImplementation(({ task: current, status }) => Promise.resolve({ ...current, status }));
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(monitor(1));
    vi.spyOn(runtime, 'persistCursor').mockResolvedValue(monitor(1));
    vi.spyOn(runtime, 'persistMonitorActive').mockResolvedValue(monitor(1, 'ACTIVE'));

    const result = await launchValidation(runtime).execute(validationEffect());

    expect(result).toMatchObject({
      status: 'succeeded',
      outcome: { type: 'LAUNCH_VALIDATED', launch: { taskId: TASK_B_ID, kindKey: TASK_KIND_KEY } },
    });
    expect(persistTaskStatus).toHaveBeenCalledWith(expect.objectContaining({ status: 'ACTIVE' }));
  });

  it('settles a pending governance mutation as failure', async () => {
    const runtime = makeRuntime();
    const logError = vi.spyOn(NOOP_LOGGER, 'error');
    vi.spyOn(runtime, 'readTask').mockImplementation(({ taskId }) =>
      Promise.resolve(task(taskId, taskId === TASK_A_ID ? 'COMPLETED' : 'BACKLOG')),
    );
    vi.spyOn(runtime, 'resolvePlanContext').mockResolvedValue(null);
    vi.spyOn(runtime, 'persistTaskStatus').mockRejectedValue(
      new Error(
        'Task Monitor mutation remained pending instead of auto-applying under API governance.',
      ),
    );

    await expect(launchValidation(runtime).execute(validationEffect())).resolves.toMatchObject({
      status: 'failed',
      outcome: { type: 'LAUNCH_VALIDATION_FAILED' },
    });
    expect(logError).toHaveBeenCalledWith('task_monitor.machine.launch_validation.failed', {
      monitorId: MONITOR_ID,
      taskId: TASK_B_ID,
      cursor: 1,
      reason:
        'Task Monitor mutation remained pending instead of auto-applying under API governance.',
    });
  });

  it('classifies an indeterminate activation transport result for operation-specific reconciliation', async () => {
    const runtime = makeRuntime();
    const logError = vi.spyOn(NOOP_LOGGER, 'error');
    vi.spyOn(runtime, 'readTask').mockImplementation(({ taskId }) =>
      Promise.resolve(task(taskId, taskId === TASK_A_ID ? 'COMPLETED' : 'BACKLOG')),
    );
    vi.spyOn(runtime, 'resolvePlanContext').mockResolvedValue(null);
    vi.spyOn(runtime, 'persistTaskStatus').mockRejectedValue(new Error('connection reset'));

    await expect(launchValidation(runtime).execute(validationEffect())).resolves.toMatchObject({
      status: 'uncertain',
      outcome: {
        type: 'LAUNCH_VALIDATION_UNCERTAIN',
        operation: 'TASK_ACTIVATION',
      },
    });
    expect(logError).toHaveBeenCalledWith('task_monitor.machine.launch_validation.uncertain', {
      monitorId: MONITOR_ID,
      taskId: TASK_B_ID,
      cursor: 1,
      operation: 'TASK_ACTIVATION',
      reason: 'connection reset',
    });
  });
});

describe('Task Monitor launch persistence effect', () => {
  it('records the canonical Agent Session when the optional link is omitted', async () => {
    const runtime = makeRuntime();
    const unlinkedMonitor = monitor(0, 'ACTIVE');
    const currentEntry = unlinkedMonitor.definition.executionPlan[0];
    if (!currentEntry) throw new Error('Expected the current execution entry.');
    const { agentSessionId: _omittedAgentSessionId, ...entryWithoutSession } = currentEntry;
    const monitorWithOmittedSession = {
      ...unlinkedMonitor,
      definition: {
        ...unlinkedMonitor.definition,
        executionPlan: [entryWithoutSession, ...unlinkedMonitor.definition.executionPlan.slice(1)],
      },
    } satisfies TaskMonitorStartMonitor;
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(monitorWithOmittedSession);
    const persistLaunch = vi
      .spyOn(runtime, 'persistLaunch')
      .mockResolvedValue(monitor(0, 'ACTIVE', launchPersistenceEffect().agentSessionId));

    const coordinatorRunner = makeCoordinatorRunner();
    await expect(
      new TaskMonitorLaunchPersistenceEffectHandler(
        runtime,
        coordinatorRunner,
        NOOP_LOGGER,
      ).execute(launchPersistenceEffect()),
    ).resolves.toEqual({
      status: 'succeeded',
      outcome: {
        type: 'TASK_MONITOR_LAUNCH_PERSISTED',
        taskMonitorId: MONITOR_ID,
        taskId: TASK_A_ID,
        agentSessionId: launchPersistenceEffect().agentSessionId,
      },
    });
    expect(persistLaunch).toHaveBeenCalledWith({
      monitor: monitorWithOmittedSession,
      planIndex: 0,
      agentSessionId: launchPersistenceEffect().agentSessionId,
    });
    expect(coordinatorRunner.ensureTaskMonitorRun).toHaveBeenCalledWith(
      // The coordinator's runtime comes from the monitor's own saved setting, never the task's.
      { monitorId: MONITOR_ID },
      { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID },
    );
  });

  it('reuses an already persisted matching Agent Session during recovery', async () => {
    const runtime = makeRuntime();
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(
      monitor(0, 'ACTIVE', launchPersistenceEffect().agentSessionId),
    );
    const persistLaunch = vi.spyOn(runtime, 'persistLaunch');
    const handler = new TaskMonitorLaunchPersistenceEffectHandler(
      runtime,
      makeCoordinatorRunner(),
      NOOP_LOGGER,
    );

    await expect(handler.recovery.reconcile(launchPersistenceEffect())).resolves.toMatchObject({
      status: 'succeeded',
      outcome: { type: 'TASK_MONITOR_LAUNCH_PERSISTED' },
    });
    expect(persistLaunch).not.toHaveBeenCalled();
  });

  it('rejects a conflicting Agent Session without overwriting it', async () => {
    const runtime = makeRuntime();
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(
      monitor(0, 'ACTIVE', 'a0000000-0000-4000-8000-00000000000a'),
    );
    const persistLaunch = vi.spyOn(runtime, 'persistLaunch');

    await expect(
      new TaskMonitorLaunchPersistenceEffectHandler(
        runtime,
        makeCoordinatorRunner(),
        NOOP_LOGGER,
      ).execute(launchPersistenceEffect()),
    ).resolves.toMatchObject({
      status: 'failed',
      outcome: {
        type: 'TASK_MONITOR_LAUNCH_PERSISTENCE_FAILED',
        reason: 'Task Monitor launch persistence conflicts with an existing Agent Session.',
      },
    });
    expect(persistLaunch).not.toHaveBeenCalled();
  });
});

describe('Task Monitor STARTED projection effect', () => {
  const projectionEffect = (): ProjectTaskMonitorStartedEffect => ({
    type: 'PROJECT_TASK_MONITOR_STARTED',
    taskMonitorId: MONITOR_ID,
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    taskId: TASK_B_ID,
    taskTitle: 'Task B',
  });

  it('posts once to the canonical coordinator conversation and never searches Message history', async () => {
    const postMessage = vi.fn().mockResolvedValue({ data: { data: { id: 'message-id' } } });
    const getMessages = vi.fn();
    const apiRuntime = {
      clients: {
        default: { postMessage, getMessages },
      },
    } as never as ApiRuntime;
    await expect(
      new TaskMonitorStartedProjectionEffectHandler(
        apiRuntime,
        makeCoordinatorConversation(),
        NOOP_LOGGER,
      ).execute(projectionEffect()),
    ).resolves.toEqual({
      status: 'succeeded',
      outcome: { type: 'TASK_STARTED_PROJECTED', taskMonitorId: MONITOR_ID, taskId: TASK_B_ID },
    });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        postMessageRequest: expect.objectContaining({
          conversationId: COORDINATOR_CONVERSATION_ID,
        }),
      }),
    );
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(getMessages).not.toHaveBeenCalled();
  });
});
