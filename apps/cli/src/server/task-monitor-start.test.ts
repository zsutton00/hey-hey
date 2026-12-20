import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TaskMonitorMachineContext } from '../agents/task-monitor/state-machine/context';
import { TaskMonitorEventTool } from '../agents/task-monitor/monitor-event-tool';
import { TaskMonitorDecisionStore } from '../agents/task-monitor/task-monitor-decision-store';
import { MachineRegistry, MachineRuntime, MachineStateStore } from '../state-machine';
import { TaskMonitorManagedTurnRuntime } from './task-monitor-managed-turn-runtime';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  TaskMonitorCoordinationEffectHandler,
  TaskMonitorLoadEffectHandler,
  toExecutionPlan,
  TaskMonitorLaunchValidationEffectHandler,
} from '../agents/task-monitor/state-machine/monitor-effect-handlers';
import type { TaskMonitorNodeServices } from '../agents/task-monitor/kinds/task-monitor-node-services';
import { fetchServingMonitorKinds } from '../agents/task-monitor/kinds/task-monitor-kind.test-support';
import {
  evaluateTaskMonitorSettledRunEffect,
  type CoordinateTaskMonitorWorkEffect,
} from '../agents/task-monitor/state-machine/effects';
import {
  createTaskMonitorDefinition,
  taskMonitorStateStoreCodec,
  type TaskMonitorMachineRegistry,
  type TaskMonitorStateStore,
} from '../agents/task-monitor/state-machine/machine';
import type {
  TaskMonitorExecutionDefinition,
  TaskMonitorFollowUp,
} from '@hey-hey/contracts/api/models';
import { NOOP_LOGGER, type ServerLogger } from './logger';
import { createTestPlatformAuthContext } from './monitors/test-owners.test-support';
import { TaskMonitorStartRuntime, type TaskMonitorStartMonitor } from './task-monitor-start';
import { useTestCapabilityCatalog } from '../test-support/capability-catalog';

const ORGANIZATION_ID = '10000000-0000-4000-8000-000000000001';
const PROJECT_ID = '20000000-0000-4000-8000-000000000002';
const MONITOR_ID = '30000000-0000-4000-8000-000000000003';
const AGENT_SESSION_ID = '40000000-0000-4000-8000-000000000004';
const TASK_IDS = [
  '70000000-0000-4000-8000-000000000007',
  '80000000-0000-4000-8000-000000000008',
  '90000000-0000-4000-8000-000000000009',
] as const;

const definition = (cursor = 0): TaskMonitorExecutionDefinition => ({
  kind: 'task',
  executionPlan: TASK_IDS.map((taskId, index) => ({
    taskId,
    dependsOnTaskIds: index === 0 ? [] : [TASK_IDS[index - 1] ?? TASK_IDS[0]],
    launchConfiguration: {
      method: index === 0 ? 'quick' : index === 1 ? 'open' : 'plan',
      provider: 'codex',
      model: 'gpt-6-sol',
      reasoningEffort: 'high',
    },
    agentSessionId: null,
  })),
  launchPolicy: { terminalSupervision: { mode: 'AGENT_DECIDES' } },
  cursor,
});

const monitor = (): TaskMonitorStartMonitor => ({
  id: MONITOR_ID,
  name: 'Monitor',
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
  status: 'BACKLOG',
  definition: definition(),
});

useTestCapabilityCatalog();

describe('Task Monitor START status admission', () => {
  it.each([
    ['ON_HOLD', 'paused and cannot admit new work'],
    ['COMPLETED', 'already completed and cannot admit new work'],
    ['CANCELLED', 'cannot admit new work from status CANCELLED'],
  ] as const)('rejects %s before projecting monitor work', async (status, reason) => {
    const runtime = new TaskMonitorStartRuntime({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl: vi.fn(),
      authContext: createTestPlatformAuthContext(null, 'token'),
      logger: NOOP_LOGGER,
    });
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue({ ...monitor(), status });

    await expect(
      new TaskMonitorLoadEffectHandler(runtime, NOOP_LOGGER).execute({
        type: 'LOAD_TASK_MONITOR',
        taskMonitorId: MONITOR_ID,
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        requestedLaunchConfig: {
          taskId: TASK_IDS[0],
          method: 'quick',
          provider: 'codex',
          model: 'gpt-6-sol',
          reasoningEffort: 'high',
        },
      }),
    ).resolves.toMatchObject({
      status: 'failed',
      outcome: { type: 'MONITOR_LOAD_FAILED', reason: expect.stringContaining(reason) },
    });
  });
});

describe('Task Monitor persisted execution definition boundary', () => {
  const workItemResponse = (executionDefinition: object): Response =>
    new Response(
      JSON.stringify({
        data: {
          id: MONITOR_ID,
          name: 'Monitor',
          type: 'TASK_MONITOR',
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          status: 'READY',
          sections: [
            {
              key: 'executionDefinition',
              materializedMarkdown: JSON.stringify(executionDefinition),
            },
          ],
          serviceRelations: [],
        },
      }),
      { status: 200 },
    );

  const selectedTaskResponse = (): Response =>
    new Response(
      JSON.stringify({
        data: {
          id: TASK_IDS[0],
          name: 'Selected task',
          type: 'STANDARD',
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          sections: [{ key: 'description', materializedMarkdown: 'Implement the task.' }],
          serviceRelations: [{ serviceId: 'service-1' }],
        },
      }),
      { status: 200 },
    );

  const mutationTask = (id: string, status: string) => ({
    id,
    name: id === MONITOR_ID ? 'Monitor' : 'Selected task',
    type: id === MONITOR_ID ? 'TASK_MONITOR' : 'STANDARD',
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    status,
  });

  const mutationResponse = (targetEntityId: string, status: 'APPLIED' | 'PENDING'): Response =>
    new Response(
      JSON.stringify({
        data: {
          status,
          task: mutationTask(targetEntityId, status === 'APPLIED' ? 'ACTIVE' : 'BACKLOG'),
        },
      }),
      { status: 200 },
    );

  /** A monitor served over the platform API, recording each definition the runtime writes. */
  const servedMonitor = (
    initial: TaskMonitorExecutionDefinition,
    statusById: ReadonlyMap<string, string>,
  ) => {
    let stored = initial;
    const fetchImpl = fetchServingMonitorKinds({}, async (url, init) => {
      if (init?.method === 'PATCH') {
        const body: { sections: [{ content: TaskMonitorExecutionDefinition }] } = JSON.parse(
          String(init.body),
        );
        stored = body.sections[0].content;
        return mutationResponse(MONITOR_ID, 'APPLIED');
      }

      const id = new URL(String(url)).pathname.split('/').at(-1) ?? '';
      if (id === MONITOR_ID) {
        return workItemResponse(stored);
      }
      const status = statusById.get(id);
      if (!status) {
        throw new Error(`Unexpected node read: ${id}`);
      }
      return Response.json({
        data: {
          ...mutationTask(id, status),
          sections: [{ key: 'description', materializedMarkdown: 'Run the selected work.' }],
        },
      });
    });
    const runtime = new TaskMonitorStartRuntime({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl,
      authContext: createTestPlatformAuthContext(null, 'token'),
      logger: NOOP_LOGGER,
    });

    return { runtime, stored: () => stored };
  };

  it('persists transitive blockers, selects independent work, and unlocks the chain on retry', async () => {
    const [a, b, c] = TASK_IDS;
    const d = '91000000-0000-4000-8000-000000000010';
    const e = '92000000-0000-4000-8000-000000000011';
    const reason = 'The test process exited before writing its output.';
    const source = definition(1);
    const executionPlan = [
      { ...source.executionPlan[0]!, taskId: a },
      {
        ...source.executionPlan[1]!,
        taskId: b,
        dependsOnTaskIds: [],
        agentSessionId: AGENT_SESSION_ID,
      },
      { ...source.executionPlan[2]!, taskId: c, dependsOnTaskIds: [b] },
      { ...source.executionPlan[2]!, taskId: d, dependsOnTaskIds: [c] },
      { ...source.executionPlan[0]!, taskId: e, dependsOnTaskIds: [] },
    ];
    const statusById = new Map<string, string>([
      [a, 'COMPLETED'],
      [b, 'ACTIVE'],
      [e, 'ACTIVE'],
    ]);
    const served = servedMonitor({ ...source, executionPlan }, statusById);
    const { runtime } = served;
    const coordinate = new TaskMonitorCoordinationEffectHandler(runtime, NOOP_LOGGER);
    const coordinateFrom = (from: TaskMonitorStartMonitor, cursor: number) =>
      ({
        type: 'COORDINATE_TASK_MONITOR_WORK',
        taskMonitorId: MONITOR_ID,
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        kindKey: 'task',
        executionPlan: toExecutionPlan(from),
        cursor,
      }) satisfies CoordinateTaskMonitorWorkEffect;
    const read = () =>
      runtime.readMonitor({
        monitorId: MONITOR_ID,
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
      });

    const failed = await runtime.persistNodeFailure(await read(), b, reason);
    await expect(coordinate.execute(coordinateFrom(failed, 2))).resolves.toMatchObject({
      status: 'succeeded',
      outcome: { type: 'WORK_SELECTED', taskId: e, cursor: 4 },
    });
    expect(served.stored().executionPlan.map((node) => node.outcome)).toEqual([
      undefined,
      { status: 'FAILED', reason },
      { status: 'BLOCKED', failedTaskId: b, reason },
      { status: 'BLOCKED', failedTaskId: b, reason },
      undefined,
    ]);

    statusById.set(e, 'COMPLETED');
    await expect(coordinate.execute(coordinateFrom(await read(), 5))).resolves.toMatchObject({
      status: 'succeeded',
      outcome: { type: 'WORK_EXHAUSTED', cursor: 5 },
    });
    await expect(runtime.completeMonitor(await read())).rejects.toThrow('cannot be completed');

    await expect(
      coordinate.execute({
        ...coordinateFrom(await read(), 5),
        retryTaskId: b,
      }),
    ).resolves.toMatchObject({
      status: 'succeeded',
      outcome: { type: 'WORK_SELECTED', taskId: b, cursor: 1 },
    });
    expect(served.stored().executionPlan.some((node) => node.outcome)).toBe(false);
    expect(served.stored().executionPlan[1]?.agentSessionId).toBeNull();

    statusById.set(b, 'COMPLETED');
    statusById.set(c, 'ACTIVE');
    await expect(coordinate.execute(coordinateFrom(await read(), 2))).resolves.toMatchObject({
      status: 'succeeded',
      outcome: { type: 'WORK_SELECTED', taskId: c, cursor: 2 },
    });
  });

  it('skips a Superseded task and starts the task that depends on it', async () => {
    const [a, b] = TASK_IDS;
    const source = definition(0);
    const executionPlan = [
      { ...source.executionPlan[0]!, taskId: a, dependsOnTaskIds: [] },
      { ...source.executionPlan[1]!, taskId: b, dependsOnTaskIds: [a] },
    ];
    const { runtime } = servedMonitor(
      { ...source, executionPlan },
      new Map([
        [a, 'SUPERSEDED'],
        [b, 'BACKLOG'],
      ]),
    );
    const loaded = await runtime.readMonitor({
      monitorId: MONITOR_ID,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
    });

    await expect(
      new TaskMonitorCoordinationEffectHandler(runtime, NOOP_LOGGER).execute({
        type: 'COORDINATE_TASK_MONITOR_WORK',
        taskMonitorId: MONITOR_ID,
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        kindKey: 'task',
        executionPlan: toExecutionPlan(loaded),
        cursor: 0,
      }),
    ).resolves.toMatchObject({
      status: 'succeeded',
      outcome: { type: 'WORK_SELECTED', taskId: b, cursor: 1 },
    });
  });

  it('keeps an accepted node passed when the next launch is refused', async () => {
    const [a, b] = TASK_IDS;
    const source = definition(0);
    const executionPlan = [
      { ...source.executionPlan[0]!, taskId: a, agentSessionId: AGENT_SESSION_ID },
      { ...source.executionPlan[1]!, taskId: b, dependsOnTaskIds: [] },
    ];
    const served = servedMonitor(
      { ...source, executionPlan },
      new Map([
        [a, 'COMPLETED'],
        [b, 'ACTIVE'],
      ]),
    );
    vi.spyOn(served.runtime, 'resolvePlanContext').mockRejectedValue(new Error('Refused.'));
    const monitorRecord = await served.runtime.readMonitor({
      monitorId: MONITOR_ID,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
    });
    const effect = {
      type: 'COORDINATE_TASK_MONITOR_WORK',
      taskMonitorId: MONITOR_ID,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      kindKey: 'task',
      executionPlan: toExecutionPlan(monitorRecord),
      cursor: 1,
    } satisfies CoordinateTaskMonitorWorkEffect;

    await expect(
      new TaskMonitorCoordinationEffectHandler(served.runtime, NOOP_LOGGER).execute(effect),
    ).resolves.toMatchObject({ outcome: { type: 'WORK_SELECTED', taskId: b, cursor: 1 } });
    await expect(
      new TaskMonitorLaunchValidationEffectHandler(
        served.runtime,
        {} as TaskMonitorNodeServices,
        NOOP_LOGGER,
      ).execute({
        ...effect,
        type: 'VALIDATE_TASK_MONITOR_LAUNCH',
        taskId: b,
        authorityCommandId: 'start-1',
        requestedLaunchConfig: { ...executionPlan[1]!.launchConfiguration, taskId: b },
        worktree: null,
        userGuidance: null,
        terminalPolicy: source.launchPolicy.terminalSupervision,
      }),
    ).resolves.toMatchObject({ outcome: { type: 'LAUNCH_VALIDATION_FAILED' } });
    // The saved position is what tells the monitor page the first node passed.
    expect(served.stored().cursor).toBe(1);
  });

  it('lets the monitor agent mark a stuck node failed and moves on to work that does not depend on it', async () => {
    const [a, b, c] = TASK_IDS;
    const e = '92000000-0000-4000-8000-000000000011';
    const reason = 'The test process has produced no output for an hour.';
    const source = definition(1);
    const statusById = new Map<string, string>([
      [a, 'COMPLETED'],
      [b, 'ACTIVE'],
      [e, 'ACTIVE'],
    ]);
    const served = servedMonitor(
      {
        ...source,
        executionPlan: [
          { ...source.executionPlan[0]!, taskId: a },
          { ...source.executionPlan[1]!, taskId: b, dependsOnTaskIds: [] },
          { ...source.executionPlan[2]!, taskId: c, dependsOnTaskIds: [b] },
          { ...source.executionPlan[0]!, taskId: e, dependsOnTaskIds: [] },
        ],
      },
      statusById,
    );
    const monitorRecord = await served.runtime.readMonitor({
      monitorId: MONITOR_ID,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
    });

    // The monitor's real store, holding a settled Run of node B that awaits the agent's decision.
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'heyhey-monitor-mark-failed-'));
    onTestFinished(() => fs.rm(directory, { recursive: true }));
    const store: TaskMonitorStateStore = new MachineStateStore(
      path.join(directory, 'machines.json'),
      taskMonitorStateStoreCodec,
    );
    const registry: TaskMonitorMachineRegistry = new MachineRegistry(new MachineRuntime(store));
    registry.register(createTaskMonitorDefinition());
    const identity = { machineType: 'TASK_MONITOR', instanceId: MONITOR_ID } as const;
    const startCommandId = '50000000-0000-4000-8000-000000000005';
    const started = await registry.admit(identity, startCommandId, {
      version: 1,
      kind: 'task_monitor_command',
      commandId: startCommandId,
      createdAt: '2026-11-29T00:00:00.000Z',
      expiresAt: '2026-11-29T00:15:00.000Z',
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      target: { workItemType: 'TASK_MONITOR', workItemId: MONITOR_ID },
      command: {
        cause: 'START',
        launchConfig: {
          taskId: a,
          method: 'quick',
          provider: 'codex',
          model: 'gpt-6-sol',
          reasoningEffort: 'high',
        },
      },
    });
    if (started.status === 'rejected') throw new Error(started.reason);
    const settled = {
      type: 'RUN_SETTLED',
      taskMonitorId: MONITOR_ID,
      runId: 'coding-run-b',
      agentSessionId: AGENT_SESSION_ID,
      settledAt: '2026-11-29T01:00:00.000Z',
      outcome: 'COMPLETED',
      turnId: 'settled-turn-b',
      promptType: 'implementation',
      terminalOutcome: 'COMPLETED',
      completedAssistantMessageId: null,
      reports: [],
    } as const;
    const awaitingContext = {
      ...started.snapshot.context,
      kindKey: 'task',
      executionPlan: toExecutionPlan(monitorRecord),
      cursor: 1,
      selectedTaskId: b,
      agentSessionId: AGENT_SESSION_ID,
      activeRunAgentSessionId: null,
      settledRun: {
        runId: settled.runId,
        agentSessionId: settled.agentSessionId,
        settledAt: settled.settledAt,
        outcome: settled.outcome,
        turnId: settled.turnId,
        promptType: settled.promptType,
        terminalOutcome: settled.terminalOutcome,
        completedAssistantMessageId: null,
        reports: [],
        reviewRequestId: null,
      },
    } satisfies TaskMonitorMachineContext;
    await store.commit({
      expectedRevision: started.snapshot.revision,
      eventType: 'RUN_SETTLED',
      priorRevision: started.snapshot.revision,
      priorState: started.snapshot.state,
      result: {
        status: 'accepted',
        ingressId: 'run-settled-b',
        effects: [],
        snapshot: {
          identity,
          revision: started.snapshot.revision + 1,
          state: {
            RUNNING: {
              control: 'ACTIVE',
              work: 'EVALUATING_RUN',
              intervention: 'CLEAR',
              input: 'WAITING_FOR_INPUT',
            },
          },
          context: {
            ...awaitingContext,
            coordinatorDecision: {
              correlationId: settled.turnId,
              coordinatorAttemptId: null,
              action: null,
              evaluation: evaluateTaskMonitorSettledRunEffect(awaitingContext, settled),
            },
          },
        },
      },
    });

    const logger = {
      ...NOOP_LOGGER,
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      child: () => logger,
    } as unknown as ServerLogger;
    const decisionStore = new TaskMonitorDecisionStore(
      NOOP_LOGGER,
      new TaskMonitorManagedTurnRuntime(NOOP_LOGGER),
    );
    const tool = new TaskMonitorEventTool(decisionStore, logger);
    tool.bindMachine(registry, store);
    decisionStore.bind('coordinator-run-1', settled.turnId, 'attempt-1');
    const callTool = (args: Record<string, unknown>) =>
      tool.execute({
        runId: 'coordinator-run-1',
        args,
        run: {
          activeTurn: {
            payload: {
              monitorId: MONITOR_ID,
              cause: 'CONTINUE',
              correlationId: settled.turnId,
              coordinatorAttemptId: 'attempt-1',
            },
          },
        } as never,
      });

    // Retrying is not a decision the agent can send.
    await expect(
      callTool({
        operation: 'SEND',
        event: { action: 'RETRY_FAILED_NODE', rationale: 'Try node B again.' },
      }),
    ).rejects.toMatchObject({
      findings: expect.arrayContaining([expect.objectContaining({ code: 'EVENT_INVALID' })]),
    });

    const listed = await callTool({ operation: 'LIST' });
    expect(JSON.parse(String(listed.content[0]?.['text'])).events).toContainEqual({
      event: 'MARK_NODE_FAILED',
      actor: 'agent',
      sendable: true,
    });

    await callTool({
      operation: 'SEND',
      event: { action: 'MARK_NODE_FAILED', rationale: 'Node B is hung.', reason },
    });
    expect(logger.info).toHaveBeenCalledWith(
      'task_monitor.monitor_event.accepted',
      expect.objectContaining({ taskMonitorId: MONITOR_ID, action: 'MARK_NODE_FAILED' }),
    );

    const marked = await store.findByInstanceId(MONITOR_ID);
    expect(marked?.snapshot.state).toMatchObject({ RUNNING: { work: 'COORDINATING' } });
    // The coordinator's turn ending after this is known to be already decided.
    expect(marked?.snapshot.context.acceptedSupervisionAttemptId).toBe('attempt-1');
    const coordination = marked?.effects.at(-1)?.effect;
    if (coordination?.type !== 'COORDINATE_TASK_MONITOR_WORK') {
      throw new Error('Expected marking the node failed to coordinate the next node.');
    }
    const coordinate = new TaskMonitorCoordinationEffectHandler(served.runtime, logger);
    await expect(coordinate.execute(coordination)).resolves.toMatchObject({
      status: 'succeeded',
      outcome: { type: 'WORK_SELECTED', taskId: e, cursor: 3 },
    });
    expect(served.stored().executionPlan.map((node) => node.outcome)).toEqual([
      undefined,
      { status: 'FAILED', reason },
      { status: 'BLOCKED', failedTaskId: b, reason },
      undefined,
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      'task_monitor.node.mark_failed',
      expect.objectContaining({ monitorId: MONITOR_ID, taskId: b, reason }),
    );
  });

  it('accepts the generated definition with monitor-owned launch configuration', async () => {
    const runtime = new TaskMonitorStartRuntime({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl: vi.fn(() => Promise.resolve(workItemResponse(definition()))),
      authContext: createTestPlatformAuthContext(null, 'token'),
      logger: NOOP_LOGGER,
    });

    await expect(
      runtime.readMonitor({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        monitorId: MONITOR_ID,
      }),
    ).resolves.toMatchObject({ definition: definition() });
  });

  it('reads a monitor that keeps not-included tasks and runs only the included ones', async () => {
    const included = definition();
    const excludedTaskId = '99999999-9999-4999-8999-999999999999';
    const withExcluded = {
      ...included,
      excludedTasks: [
        {
          taskId: excludedTaskId,
          dependsOnTaskIds: [],
          dependentTaskIds: [],
          launchConfiguration: included.executionPlan[0]!.launchConfiguration,
          position: 1,
        },
      ],
    };
    const runtime = new TaskMonitorStartRuntime({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl: vi.fn(() => Promise.resolve(workItemResponse(withExcluded))),
      authContext: createTestPlatformAuthContext(null, 'token'),
      logger: NOOP_LOGGER,
    });

    const monitor = await runtime.readMonitor({
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      monitorId: MONITOR_ID,
    });

    expect(monitor.definition.executionPlan.map((node) => node.taskId)).toEqual(
      included.executionPlan.map((node) => node.taskId),
    );
    expect(monitor.definition.excludedTasks?.[0]?.taskId).toBe(excludedTaskId);
  });

  it('defaults omitted Fast mode to false for a supported Codex cursor launch', async () => {
    const logger: ServerLogger = {
      trace: NOOP_LOGGER.trace.bind(NOOP_LOGGER),
      debug: NOOP_LOGGER.debug.bind(NOOP_LOGGER),
      info: NOOP_LOGGER.info.bind(NOOP_LOGGER),
      warn: vi.fn(),
      error: NOOP_LOGGER.error.bind(NOOP_LOGGER),
      child: NOOP_LOGGER.child.bind(NOOP_LOGGER),
    };
    const runtime = new TaskMonitorStartRuntime({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl: vi.fn(),
      authContext: createTestPlatformAuthContext(null, 'token'),
      logger,
    });
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(monitor());

    const result = await new TaskMonitorLoadEffectHandler(runtime, logger).execute({
      type: 'LOAD_TASK_MONITOR',
      taskMonitorId: MONITOR_ID,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      requestedLaunchConfig: {
        taskId: TASK_IDS[0],
        method: 'quick',
        provider: 'codex',
        model: 'gpt-6-sol',
        reasoningEffort: 'high',
      },
    });
    expect(result).toMatchObject({
      status: 'succeeded',
      outcome: {
        type: 'MONITOR_LOADED',
      },
    });
    const loadedPlan = result.outcome.type === 'MONITOR_LOADED' ? result.outcome.executionPlan : [];
    expect(loadedPlan[0]).toMatchObject({ fastMode: false });
    expect(logger.warn).toHaveBeenCalledWith(
      'task_monitor.machine.fast_mode.missing_defaulted',
      expect.objectContaining({
        monitorId: MONITOR_ID,
        taskId: TASK_IDS[0],
        provider: 'codex',
        model: 'gpt-6-sol',
        defaultFastMode: false,
      }),
    );
  });

  it('keeps Fast mode omitted for unsupported provider/model selections', async () => {
    const logger: ServerLogger = {
      trace: NOOP_LOGGER.trace.bind(NOOP_LOGGER),
      debug: NOOP_LOGGER.debug.bind(NOOP_LOGGER),
      info: NOOP_LOGGER.info.bind(NOOP_LOGGER),
      warn: vi.fn(),
      error: NOOP_LOGGER.error.bind(NOOP_LOGGER),
      child: NOOP_LOGGER.child.bind(NOOP_LOGGER),
    };
    const persisted = monitor();
    const firstEntry = persisted.definition.executionPlan[0];
    if (!firstEntry) throw new Error('Expected a persisted Task Monitor entry.');
    const unsupportedMonitor: TaskMonitorStartMonitor = {
      ...persisted,
      definition: {
        ...persisted.definition,
        executionPlan: [
          {
            ...firstEntry,
            launchConfiguration: {
              ...firstEntry.launchConfiguration,
              provider: 'claude',
              model: 'claude-sonnet-4-5',
            },
          },
        ],
      },
    };
    const runtime = new TaskMonitorStartRuntime({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl: vi.fn(),
      authContext: createTestPlatformAuthContext(null, 'token'),
      logger,
    });
    vi.spyOn(runtime, 'readMonitor').mockResolvedValue(unsupportedMonitor);

    const result = await new TaskMonitorLoadEffectHandler(runtime, logger).execute({
      type: 'LOAD_TASK_MONITOR',
      taskMonitorId: MONITOR_ID,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      requestedLaunchConfig: {
        taskId: TASK_IDS[0],
        method: 'quick',
        provider: 'claude',
        model: 'claude-sonnet-4-5',
        reasoningEffort: 'high',
      },
    });

    expect(result).toMatchObject({
      status: 'succeeded',
      outcome: { type: 'MONITOR_LOADED' },
    });
    const loadedPlan = result.outcome.type === 'MONITOR_LOADED' ? result.outcome.executionPlan : [];
    expect(loadedPlan[0]).not.toHaveProperty('fastMode');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('rejects a persisted definition missing reasoning effort before launch side effects', async () => {
    const validDefinition = definition();
    const invalidDefinition = {
      ...validDefinition,
      executionPlan: validDefinition.executionPlan.map((entry, index) =>
        index === 0
          ? {
              ...entry,
              launchConfiguration: {
                method: entry.launchConfiguration.method,
                provider: entry.launchConfiguration.provider,
                model: entry.launchConfiguration.model,
              },
            }
          : entry,
      ),
    };
    const fetchImpl = vi.fn(() => Promise.resolve(workItemResponse(invalidDefinition)));
    const logger: ServerLogger = {
      trace: NOOP_LOGGER.trace.bind(NOOP_LOGGER),
      debug: NOOP_LOGGER.debug.bind(NOOP_LOGGER),
      info: NOOP_LOGGER.info.bind(NOOP_LOGGER),
      warn: NOOP_LOGGER.warn.bind(NOOP_LOGGER),
      error: vi.fn(),
      child: NOOP_LOGGER.child.bind(NOOP_LOGGER),
    };
    const runtime = new TaskMonitorStartRuntime({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl,
      authContext: createTestPlatformAuthContext(null, 'token'),
      logger,
    });

    await expect(
      runtime.readMonitor({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        monitorId: MONITOR_ID,
      }),
    ).rejects.toThrow('/executionPlan/0/launchConfiguration/reasoningEffort');
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('accepts a status-less task and persists ACTIVE when API governance auto-applies', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(selectedTaskResponse())
      .mockResolvedValueOnce(mutationResponse(TASK_IDS[0], 'APPLIED'));
    const runtime = new TaskMonitorStartRuntime({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl,
      authContext: createTestPlatformAuthContext(null, 'token'),
      logger: NOOP_LOGGER,
    });
    const selectedTask = await runtime.readTask({
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      taskId: TASK_IDS[0],
    });

    expect(selectedTask).not.toHaveProperty('status');
    await expect(
      runtime.persistTaskStatus({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        task: selectedTask,
        status: 'ACTIVE',
      }),
    ).resolves.toMatchObject({ status: 'ACTIVE' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('rejects a mutation response for a different target', async () => {
    const runtime = new TaskMonitorStartRuntime({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl: vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(mutationResponse(TASK_IDS[1], 'APPLIED')),
      authContext: createTestPlatformAuthContext(null, 'token'),
      logger: NOOP_LOGGER,
    });

    await expect(
      runtime.persistTaskStatus({
        status: 'ACTIVE',
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        task: {
          id: TASK_IDS[0],
          name: 'Selected task',
          type: 'STANDARD',
          description: 'Implement the task.',
          acceptanceCriteria: null,
          status: 'BACKLOG',
          serviceIds: ['service-1'],
        },
      }),
    ).rejects.toThrow('Task Monitor mutation response did not match the authorized target scope.');
  });

  it('rejects a pending mutation instead of attempting to approve it', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(workItemResponse(definition()))
      .mockResolvedValueOnce(mutationResponse(MONITOR_ID, 'PENDING'));
    const runtime = new TaskMonitorStartRuntime({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl,
      authContext: createTestPlatformAuthContext(null, 'token'),
      logger: NOOP_LOGGER,
    });

    await expect(
      runtime.persistLaunch({ monitor: monitor(), planIndex: 0, agentSessionId: AGENT_SESSION_ID }),
    ).rejects.toThrow(
      'Task Monitor mutation remained pending instead of auto-applying under API governance.',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('keeps settings saved by another writer when it records a launch from an older read', async () => {
    const appliedConfiguration = {
      method: 'plan',
      provider: 'claude',
      model: 'claude-opus-5-5',
      reasoningEffort: 'medium',
    } as const;
    const stored = definition();
    const afterApply: TaskMonitorExecutionDefinition = {
      ...stored,
      executionPlan: stored.executionPlan.map((node, index) =>
        index === 0 ? node : { ...node, launchConfiguration: appliedConfiguration },
      ),
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(workItemResponse(afterApply))
      .mockResolvedValueOnce(mutationResponse(MONITOR_ID, 'APPLIED'));
    const runtime = new TaskMonitorStartRuntime({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl,
      authContext: createTestPlatformAuthContext(null, 'token'),
      logger: NOOP_LOGGER,
    });

    // monitor() is the copy read before the Apply.
    await runtime.persistLaunch({
      monitor: monitor(),
      planIndex: 0,
      agentSessionId: AGENT_SESSION_ID,
    });

    const patch = fetchImpl.mock.calls[1]?.[1];
    expect(patch?.method).toBe('PATCH');
    const body = JSON.parse(String(patch?.body)) as {
      sections: [{ content: TaskMonitorExecutionDefinition }];
    };
    const saved = body.sections[0].content.executionPlan;
    expect(saved[0]).toMatchObject({ agentSessionId: AGENT_SESSION_ID });
    expect(saved[1]?.launchConfiguration).toEqual(appliedConfiguration);
    expect(saved[2]?.launchConfiguration).toEqual(appliedConfiguration);
  });

  it("records a follow-up once, and keeps another writer's change when its save is refused", async () => {
    const followUp = (id: string, state: 'OPEN' | 'DONE'): TaskMonitorFollowUp => ({
      id,
      kind: 'CHECK_TO_RUN',
      summary: 'Check it on a device',
      whyNotBlocking: 'Every runnable check passed',
      settledBy: 'Running it on a device',
      sourceTaskId: TASK_IDS[0],
      evidence: { summary: 'No device was available' },
      state,
      recordedAt: '2026-12-04T10:00:00.000Z',
      ...(state === 'DONE'
        ? { resolvedAt: '2026-12-04T11:00:00.000Z', resolvedBy: AGENT_SESSION_ID }
        : {}),
    });
    const read = (followUps: TaskMonitorFollowUp[], contentRevision: string): Response =>
      new Response(
        JSON.stringify({
          data: {
            ...mutationTask(MONITOR_ID, 'ACTIVE'),
            sections: [
              {
                key: 'executionDefinition',
                materializedMarkdown: JSON.stringify({ ...definition(), followUps }),
                contentRevision,
              },
            ],
          },
        }),
        { status: 200 },
      );
    // The body the API's route test asserts it serializes.
    const conflict = new Response(
      readFileSync(
        join(
          __dirname,
          '../../../../openapi/specs/fixtures/work-item-section-revision-conflict.json',
        ),
        'utf8',
      ),
      { status: 409 },
    );
    // The user resolves "earlier" between the recorder's read and its first save.
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(read([followUp('earlier', 'OPEN')], 'before'))
      .mockResolvedValueOnce(read([followUp('earlier', 'OPEN')], 'before'))
      .mockResolvedValueOnce(conflict)
      .mockResolvedValueOnce(read([followUp('earlier', 'DONE')], 'after'))
      .mockResolvedValueOnce(mutationResponse(MONITOR_ID, 'APPLIED'))
      .mockResolvedValueOnce(read([followUp('earlier', 'DONE')], 'after'));
    const runtime = new TaskMonitorStartRuntime({
      apiBaseUrl: 'https://api.example.test',
      fetchImpl,
      authContext: createTestPlatformAuthContext(null, 'token'),
      logger: NOOP_LOGGER,
    });
    const { state: _state, recordedAt: _recordedAt, ...recording } = followUp('new', 'OPEN');

    await expect(runtime.recordFollowUp(monitor(), recording)).resolves.toMatchObject({
      ...recording,
      state: 'OPEN',
    });

    const body = JSON.parse(String(fetchImpl.mock.calls[4]?.[1]?.body)) as {
      sections: [{ content: TaskMonitorExecutionDefinition; expectedContentRevision: string }];
    };
    expect(body.sections[0].expectedContentRevision).toBe('after');
    expect({ ...body.sections[0].content, followUps: undefined }).toEqual(definition());
    expect(body.sections[0].content.followUps).toEqual([
      followUp('earlier', 'DONE'),
      expect.objectContaining({ id: 'new', state: 'OPEN' }),
    ]);

    const {
      state: _s,
      recordedAt: _r,
      resolvedAt,
      resolvedBy,
      ...replay
    } = followUp('earlier', 'DONE');
    await expect(runtime.recordFollowUp(monitor(), replay)).resolves.toEqual(
      followUp('earlier', 'DONE'),
    );
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });

  describe('updating a follow-up', () => {
    const saved = (state: 'OPEN' | 'DONE'): TaskMonitorFollowUp => ({
      id: 'earlier',
      kind: 'CHECK_TO_RUN',
      summary: 'Check it on a device',
      whyNotBlocking: 'Every runnable check passed',
      settledBy: 'Running it on a device',
      sourceTaskId: TASK_IDS[0],
      evidence: { summary: 'No device was available' },
      state,
      recordedAt: '2026-12-04T10:00:00.000Z',
      ...(state === 'DONE'
        ? { resolvedAt: '2026-12-04T11:00:00.000Z', resolvedBy: AGENT_SESSION_ID }
        : {}),
    });
    const read = (followUps: TaskMonitorFollowUp[], contentRevision: string): Response =>
      new Response(
        JSON.stringify({
          data: {
            ...mutationTask(MONITOR_ID, 'ACTIVE'),
            sections: [
              {
                key: 'executionDefinition',
                materializedMarkdown: JSON.stringify({ ...definition(), followUps }),
                contentRevision,
              },
            ],
          },
        }),
        { status: 200 },
      );
    const conflict = () =>
      new Response(
        readFileSync(
          join(
            __dirname,
            '../../../../openapi/specs/fixtures/work-item-section-revision-conflict.json',
          ),
          'utf8',
        ),
        { status: 409 },
      );
    const update = {
      updateId: 'update-a',
      settledBy: 'One full check on a device',
      evidence: { sourceTaskId: TASK_IDS[1], summary: 'Still no device' },
    };
    const runtimeWith = (fetchImpl: typeof fetch) =>
      new TaskMonitorStartRuntime({
        apiBaseUrl: 'https://api.example.test',
        fetchImpl,
        authContext: createTestPlatformAuthContext(null, 'token'),
        logger: NOOP_LOGGER,
      });

    it('adds the later Task and its evidence, and a replay changes nothing', async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(read([saved('OPEN')], 'before'))
        .mockResolvedValueOnce(read([saved('OPEN')], 'before'))
        .mockResolvedValueOnce(mutationResponse(MONITOR_ID, 'APPLIED'));
      const runtime = runtimeWith(fetchImpl);

      const result = await runtime.updateFollowUp(monitor(), 'earlier', update);

      expect(result).toMatchObject({
        status: 'updated',
        followUp: {
          ...saved('OPEN'),
          settledBy: update.settledBy,
          addedEvidence: [update.evidence],
          updateIds: [update.updateId],
        },
      });
      const body = JSON.parse(String(fetchImpl.mock.calls[2]?.[1]?.body)) as {
        sections: [{ content: TaskMonitorExecutionDefinition }];
      };
      expect(body.sections[0].content.followUps).toEqual([
        result.status === 'refused' ? null : result.followUp,
      ]);

      const applied = body.sections[0].content.followUps ?? [];
      fetchImpl.mockResolvedValueOnce(read(applied, 'after'));
      await expect(runtime.updateFollowUp(monitor(), 'earlier', update)).resolves.toEqual({
        status: 'unchanged',
        followUp: applied[0],
      });
      expect(fetchImpl).toHaveBeenCalledTimes(4);
    });

    it('keeps a later update when an earlier one is replayed, including after a restart', async () => {
      const later = { ...update, updateId: 'update-b', settledBy: 'A check run with a device lab' };
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(read([saved('OPEN')], 'r1'))
        .mockResolvedValueOnce(read([saved('OPEN')], 'r1'))
        .mockResolvedValueOnce(mutationResponse(MONITOR_ID, 'APPLIED'));
      await runtimeWith(fetchImpl).updateFollowUp(monitor(), 'earlier', update);
      const afterA = JSON.parse(String(fetchImpl.mock.calls[2]?.[1]?.body)) as {
        sections: [{ content: TaskMonitorExecutionDefinition }];
      };
      const savedA = afterA.sections[0].content.followUps ?? [];
      fetchImpl
        .mockResolvedValueOnce(read(savedA, 'r2'))
        .mockResolvedValueOnce(read(savedA, 'r2'))
        .mockResolvedValueOnce(mutationResponse(MONITOR_ID, 'APPLIED'));
      await runtimeWith(fetchImpl).updateFollowUp(monitor(), 'earlier', later);
      const afterB = JSON.parse(String(fetchImpl.mock.calls[5]?.[1]?.body)) as {
        sections: [{ content: TaskMonitorExecutionDefinition }];
      };
      const savedB = afterB.sections[0].content.followUps ?? [];
      expect(savedB[0]).toMatchObject({
        settledBy: later.settledBy,
        addedEvidence: [update.evidence],
        updateIds: ['update-a', 'update-b'],
      });

      // A fresh runtime stands in for a restart: what was applied is read from the record.
      fetchImpl.mockResolvedValueOnce(read(savedB, 'r3'));
      await expect(
        runtimeWith(fetchImpl).updateFollowUp(monitor(), 'earlier', update),
      ).resolves.toEqual({ status: 'unchanged', followUp: savedB[0] });
      expect(fetchImpl).toHaveBeenCalledTimes(7);
    });

    it('is refused, keeping the resolution, when the user resolves it before the save lands', async () => {
      // The user marks "earlier" Done between the monitor's read and its save.
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(read([saved('OPEN')], 'before'))
        .mockResolvedValueOnce(read([saved('OPEN')], 'before'))
        .mockResolvedValueOnce(conflict())
        .mockResolvedValueOnce(read([saved('DONE')], 'after'));
      const warn = vi.fn();
      const runtime = new TaskMonitorStartRuntime({
        apiBaseUrl: 'https://api.example.test',
        fetchImpl,
        authContext: createTestPlatformAuthContext(null, 'token'),
        logger: { ...NOOP_LOGGER, warn },
      });

      await expect(runtime.updateFollowUp(monitor(), 'earlier', update)).resolves.toEqual({
        status: 'refused',
        reason: expect.stringContaining('DONE'),
      });
      expect(fetchImpl).toHaveBeenCalledTimes(4);
      expect(warn).toHaveBeenCalledWith(
        'task_monitor.follow_up.update_refused',
        expect.objectContaining({ followUpId: 'earlier' }),
      );
    });
  });
});
