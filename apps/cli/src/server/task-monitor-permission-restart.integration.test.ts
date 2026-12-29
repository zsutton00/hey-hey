import type { LocalTaskMonitorCoordinatorDecision } from '@hey-hey/contracts/agent-bridge';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TaskMonitorMachineContext } from '../agents/task-monitor/state-machine/context';
import type {
  TaskMonitorMachineEffect,
  TaskMonitorMachineEffectOutcome,
  TaskMonitorMachineEvent,
  VerifiedTaskMonitorInput,
} from '../agents/task-monitor/state-machine/events';
import {
  createTaskMonitorDefinition,
  taskMonitorStateStoreCodec,
  type TaskMonitorMachineLogic,
  type TaskMonitorMachineState,
} from '../agents/task-monitor/state-machine/machine';
import { TaskMonitorDecisionStore } from '../agents/task-monitor/task-monitor-decision-store';
import {
  EffectRunner,
  MachineRecovery,
  MachineRegistry,
  MachineRuntime,
  MachineStateStore,
} from '../state-machine';
import { TaskMonitorCoordinatorRunner } from './monitors/runner';
import {
  AddressedMachineAdmission,
  TaskMonitorStateMachineInputAdapter,
} from './state-machine-input-adapter';
import { PermissionDecisionControlDispatcher } from './trigger-verification/permission-decision-control-dispatcher';
import {
  createFirstLaunchFixture,
  drainDurableTaskMonitorWork,
  MONITOR_ID,
  CONVERSATION_ID,
  COORDINATOR_CONVERSATION_ID,
  NOW,
  type FirstLaunchOwners,
} from './task-monitor-first-launch.integration.test-support';
import { useTestCapabilityCatalog } from '../test-support/capability-catalog';

const RUN_ID = 'c0000000-0000-4000-8000-00000000000c';
const PROVIDER_SESSION_ID = 'codex-session-1';
const COORDINATOR_RUN_ID = 'coordinator-permission-run';
const FIVE_MINUTES = 5 * 60_000;

const requests = {
  first: {
    interventionId: '31000000-0000-4000-8000-000000000031',
    providerActionId: 'codex-action-write',
    target: 'src/example.ts',
  },
  second: {
    interventionId: '32000000-0000-4000-8000-000000000032',
    providerActionId: 'codex-action-deploy',
    target: 'pnpm deploy',
  },
} as const;
type RequestName = keyof typeof requests;

const temporaryDirectories: string[] = [];
let clock = NOW;

const admitRequest = (
  adapter: TaskMonitorStateMachineInputAdapter,
  name: RequestName,
  agentSessionId: string,
  userRequired = false,
) =>
  adapter.admitVerified({
    source: 'PROVIDER_INTERVENTION',
    identity: { machineType: 'TASK_MONITOR', instanceId: MONITOR_ID },
    ingressId: `provider-action:${RUN_ID}:${requests[name].providerActionId}`,
    taskMonitorId: MONITOR_ID,
    interventionId: requests[name].interventionId,
    providerActionId: requests[name].providerActionId,
    providerSessionId: PROVIDER_SESSION_ID,
    runId: RUN_ID,
    agentSessionId,
    action: 'exec',
    target: requests[name].target,
    fingerprint: `sha256:${name}`,
    createdAt: new Date(NOW).toISOString(),
    expiresAt: null,
    userRequired,
  });

/** A new process over the same durable files: fresh store, runtime, effect runner and recovery. */
const restart = async (
  owners: FirstLaunchOwners,
  beforeRestore?: (registry: FirstLaunchOwners['machineRegistry']) => void,
) => {
  const store = new MachineStateStore<
    string,
    TaskMonitorMachineState,
    TaskMonitorMachineContext,
    TaskMonitorMachineEffect,
    TaskMonitorMachineEffectOutcome
  >(path.join(owners.dataDir, 'state-machines', 'snapshots.json'), taskMonitorStateStoreCodec);
  const runtime = new MachineRuntime<
    string,
    TaskMonitorMachineState,
    TaskMonitorMachineEvent,
    TaskMonitorMachineContext,
    TaskMonitorMachineLogic,
    TaskMonitorMachineEffect,
    TaskMonitorMachineEffectOutcome,
    VerifiedTaskMonitorInput
  >(store);
  const registry = new MachineRegistry(runtime);
  registry.register(createTaskMonitorDefinition());
  const runner = new EffectRunner(
    store,
    runtime,
    registry,
    owners.monitorRuntime.taskMonitorEffectHandlers,
  );
  const adapter = new TaskMonitorStateMachineInputAdapter(
    new AddressedMachineAdmission(registry),
    undefined,
    store,
  );
  const deadlines = owners.monitorRuntime.taskMonitorMachineOwner.effectHandler.permissionDeadline;
  deadlines.dispose();
  deadlines.connectInput(adapter);
  await deadlines.rearm(store);
  owners.monitorRuntime.taskMonitorMachineEffectHandler.connectStateStore(store);
  beforeRestore?.(registry);
  await new MachineRecovery(store, registry, runner).restore();

  return { store, runner, adapter };
};

const admitAgentDecision = (
  registry: FirstLaunchOwners['machineRegistry'],
  attemptId: string,
  answer: Extract<VerifiedTaskMonitorInput, { source: 'AGENT_EVENT' }>['answer'],
  decision: LocalTaskMonitorCoordinatorDecision,
) => {
  const identity = { machineType: 'TASK_MONITOR', instanceId: MONITOR_ID } as const;
  const ingressId = `agent-ruling:${attemptId}`;
  return registry.admit(identity, ingressId, {
    identity,
    ingressId,
    source: 'AGENT_EVENT',
    taskMonitorId: MONITOR_ID,
    coordinatorRunId: COORDINATOR_RUN_ID,
    coordinatorAttemptId: attemptId,
    decidedAt: new Date(clock).toISOString(),
    answer,
    decision,
  });
};

const permissionAnswer = (request: (typeof requests)[keyof typeof requests]) =>
  ({
    kind: 'PERMISSION',
    interventionId: request.interventionId,
    fingerprint: `sha256:${request === requests.first ? 'first' : 'second'}`,
  }) as const;

/** Starts the interrupted ruling's effect, as a process does just before it dies. */
const interruptRuling = async (owners: FirstLaunchOwners) => {
  const stored = await owners.machineStore.findByInstanceId(MONITOR_ID);
  const ruling = stored?.effects.find(
    (effect) => effect.effect.type === 'DECIDE_TASK_MONITOR_PERMISSION',
  );
  if (!ruling) {
    throw new Error('The admitted request did not commit a ruling.');
  }
  await owners.machineStore.claimEffect(MONITOR_ID, ruling.effectId);
};

/** Cards that show a request to a person, among everything posted to the conversation. */
const interventionCards = (post: { mock: { calls: readonly (readonly unknown[])[] } }) =>
  post.mock.calls.filter(
    ([input]) =>
      (input as { dto: { data?: { type?: string } } }).dto.data?.type ===
      'TASK_MONITOR_INTERVENTION',
  );

/** A coordinator turn that never answers, as when the monitor agent stalls. */
const neverAnswers = () => new Promise<never>(() => undefined);

const setUp = async () => {
  const fixture = await createFirstLaunchFixture();
  const { owners, activeRunAgentSessionId } = fixture;
  temporaryDirectories.push(owners.dataDir);
  const post = vi
    .spyOn(owners.messagePoster, 'createOutOfBand')
    .mockResolvedValue('24000000-0000-4000-8000-000000000024');
  vi.spyOn(owners.runRegistry, 'get').mockReturnValue({
    agentSessionId: activeRunAgentSessionId,
    provider: 'codex',
  } as never);
  const submit = vi.spyOn(owners.runRegistry, 'submitPermissionDecision');
  const ruling = vi
    .spyOn(TaskMonitorCoordinatorRunner.prototype, 'runTaskMonitor')
    .mockResolvedValue({
      runId: COORDINATOR_RUN_ID,
      coordinatorAgentSessionId: COORDINATOR_RUN_ID,
    });

  return { owners, activeRunAgentSessionId, post, submit, ruling };
};

beforeEach(() => {
  clock = NOW;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

useTestCapabilityCatalog();

describe('Task Monitor permission requests across a restart', () => {
  it('resumes an interrupted ruling at once and settles a timely one unattended', async () => {
    const { owners, activeRunAgentSessionId, post, submit, ruling } = await setUp();
    // The first process dies with the ruling started and unfinished.
    await expect(
      admitRequest(owners.taskMonitorStateMachineInputAdapter, 'first', activeRunAgentSessionId),
    ).resolves.toMatchObject({ status: 'accepted' });
    await interruptRuling(owners);
    ruling.mockClear();

    clock = NOW + 60_000;
    vi.spyOn(TaskMonitorDecisionStore.prototype, 'wait').mockResolvedValue({
      status: 'TURN_SETTLED',
      terminalOutcome: 'COMPLETED',
    } as never);
    submit.mockResolvedValue({
      outcome: 'delivered',
      callbackType: 'codex_exec_approval_response',
    });

    const restarted = await restart(owners, (registry) => {
      ruling.mockImplementation(async (command) => {
        await expect(
          admitAgentDecision(
            registry,
            command.coordinatorAttemptId!,
            permissionAnswer(requests.first),
            { action: 'APPROVE_PERMISSION', rationale: 'The Task edits this file.' },
          ),
        ).resolves.toMatchObject({ status: 'accepted' });
        return { runId: COORDINATOR_RUN_ID, coordinatorAgentSessionId: COORDINATOR_RUN_ID };
      });
    });
    await drainDurableTaskMonitorWork(restarted.runner);

    expect(ruling).toHaveBeenCalledOnce();
    expect(ruling.mock.calls[0]?.[0]).toMatchObject({
      cause: 'PERMISSION_REQUEST',
      coordinatorAttemptId: expect.stringContaining(':resumed:'),
      monitoredPermissionRequest: {
        providerActionId: requests.first.providerActionId,
        createdAt: new Date(NOW).toISOString(),
      },
    });
    expect(submit).toHaveBeenCalledOnce();
    expect(submit).toHaveBeenCalledWith(
      RUN_ID,
      expect.objectContaining({
        requestId: requests.first.providerActionId,
        decision: 'approve',
      }),
    );
    expect(interventionCards(post)).toHaveLength(0);
    await expect(restarted.store.findByInstanceId(MONITOR_ID)).resolves.toMatchObject({
      snapshot: {
        state: { RUNNING: { intervention: 'CLEAR' } },
        context: { pendingIntervention: null },
      },
    });
  });

  it('applies an already accepted ruling after restart even after the hand-off deadline', async () => {
    const { owners, activeRunAgentSessionId, post, submit, ruling } = await setUp();
    await admitRequest(
      owners.taskMonitorStateMachineInputAdapter,
      'first',
      activeRunAgentSessionId,
    );
    const stored = await owners.machineStore.findByInstanceId(MONITOR_ID);
    const coordinator = stored!.effects.find(
      ({ effect }) => effect.type === 'DECIDE_TASK_MONITOR_PERMISSION',
    )!;
    await owners.machineStore.claimEffect(MONITOR_ID, coordinator.effectId);
    await expect(
      admitAgentDecision(
        owners.machineRegistry,
        coordinator.effectId,
        permissionAnswer(requests.first),
        { action: 'APPROVE_PERMISSION', rationale: 'The Task edits this file.' },
      ),
    ).resolves.toMatchObject({ status: 'accepted' });

    clock = NOW + FIVE_MINUTES + 1000;
    submit.mockResolvedValue({
      outcome: 'delivered',
      callbackType: 'codex_exec_approval_response',
    });
    const restarted = await restart(owners);
    await drainDurableTaskMonitorWork(restarted.runner);
    expect(ruling).not.toHaveBeenCalled();
    expect(submit).toHaveBeenCalledOnce();
    expect(interventionCards(post)).toHaveLength(0);
    expect((await restarted.store.findByInstanceId(MONITOR_ID))?.snapshot.state).toMatchObject({
      RUNNING: { intervention: 'CLEAR' },
    });
  });

  it('hands an overdue request to the person exactly once after a restart', async () => {
    const { owners, activeRunAgentSessionId, post, submit } = await setUp();
    await admitRequest(
      owners.taskMonitorStateMachineInputAdapter,
      'first',
      activeRunAgentSessionId,
    );
    await interruptRuling(owners);

    // The process comes back after the due time; the resumed ruling gets no answer in time.
    clock = NOW + FIVE_MINUTES + 60_000;
    vi.spyOn(TaskMonitorDecisionStore.prototype, 'wait').mockReturnValue(neverAnswers());

    const restarted = await restart(owners);
    await drainDurableTaskMonitorWork(restarted.runner);
    await vi.waitFor(async () => {
      const stored = await restarted.store.findByInstanceId(MONITOR_ID);
      expect(stored?.snapshot.context.pendingIntervention?.owner).toBe('HUMAN');
    });
    await drainDurableTaskMonitorWork(restarted.runner);

    expect(interventionCards(post)).toHaveLength(1);
    expect(submit).not.toHaveBeenCalled();
    const stored = await restarted.store.findByInstanceId(MONITOR_ID);
    expect(stored?.snapshot).toMatchObject({
      state: { RUNNING: { intervention: 'PENDING' } },
      context: {
        pendingIntervention: {
          interventionId: requests.first.interventionId,
          owner: 'HUMAN',
          decision: null,
        },
      },
    });
    // Nothing is left for the effect queue to re-run: every outcome was accepted.
    expect(stored?.effects.every((effect) => effect.status === 'settled')).toBe(true);
  });
});

describe('Task Monitor permission request whose answer cannot be delivered', () => {
  it.each([
    ['failed', 'provider callback returned 500'],
    ['uncertain', 'transport connection closed before the callback answered'],
  ] as const)(
    'keeps the %s outcome, never resends it, and leaves the other request answerable',
    async (_kind, reason) => {
      const { owners, activeRunAgentSessionId, post, submit, ruling } = await setUp();
      ruling.mockImplementation(async (command) => {
        const first = command.correlationId === requests.first.interventionId;
        await expect(
          admitAgentDecision(
            owners.machineRegistry,
            command.coordinatorAttemptId!,
            permissionAnswer(first ? requests.first : requests.second),
            first
              ? { action: 'APPROVE_PERMISSION', rationale: 'The Task edits this file.' }
              : { action: 'ESCALATE_PERMISSION', rationale: 'Deploying needs a person.' },
          ),
        ).resolves.toMatchObject({ status: 'accepted' });
        return { runId: COORDINATOR_RUN_ID, coordinatorAgentSessionId: COORDINATOR_RUN_ID };
      });
      vi.spyOn(TaskMonitorDecisionStore.prototype, 'wait').mockResolvedValue({
        status: 'TURN_SETTLED',
        terminalOutcome: 'COMPLETED',
      });
      submit
        .mockResolvedValueOnce({ outcome: 'failed', reason })
        .mockResolvedValue({ outcome: 'delivered', callbackType: 'codex_exec_approval_response' });

      const adapter = owners.taskMonitorStateMachineInputAdapter;
      await admitRequest(adapter, 'first', activeRunAgentSessionId);
      await admitRequest(adapter, 'second', activeRunAgentSessionId);
      await drainDurableTaskMonitorWork(owners.effectRunner);

      const afterFailure = await owners.machineStore.findByInstanceId(MONITOR_ID);
      expect(afterFailure?.snapshot.context).toMatchObject({
        undeliveredInterventions: [
          {
            interventionId: requests.first.interventionId,
            decision: { resolution: 'APPROVE' },
            applicationFailure: reason,
          },
        ],
        pendingIntervention: {
          interventionId: requests.second.interventionId,
          owner: 'HUMAN',
        },
      });
      expect(interventionCards(post)).toHaveLength(1);

      const answer = (providerActionId: string, ingressId: string) =>
        adapter.admitPermissionDecision({
          taskMonitorId: MONITOR_ID,
          runId: RUN_ID,
          providerActionId,
          providerSessionId: PROVIDER_SESSION_ID,
          decision: 'approve',
          decidedAt: new Date(clock).toISOString(),
          userId: 'user-1',
          authenticatedAt: new Date(clock).toISOString(),
          ingressId,
        });

      // The undelivered request stays settled: a person's answer never reaches the provider.
      await expect(answer(requests.first.providerActionId, 'answer-first')).resolves.toMatchObject({
        status: 'rejected',
        disposition: { result: 'ALREADY_DECIDED', decidedBy: 'TASK_MONITOR' },
      });

      owners.effectRunner.startLiveProcessing();
      clock += 1_000;
      await expect(
        answer(requests.second.providerActionId, 'answer-second'),
      ).resolves.toMatchObject({ status: 'accepted', disposition: { result: 'APPLIED' } });
      await expect(
        answer(requests.second.providerActionId, 'answer-second-again'),
      ).resolves.toMatchObject({
        status: 'rejected',
        disposition: { result: 'ALREADY_DECIDED', decidedBy: 'PERSON' },
      });

      const delivered = submit.mock.calls.map(([, input]) => input.requestId);
      expect(delivered).toEqual([
        requests.first.providerActionId,
        requests.second.providerActionId,
      ]);
      await expect(owners.machineStore.findByInstanceId(MONITOR_ID)).resolves.toMatchObject({
        snapshot: {
          state: { RUNNING: { intervention: 'CLEAR' } },
          context: { pendingIntervention: null },
        },
      });
    },
  );
});

describe('Task Monitor permission requests answered with Always Approve', () => {
  it('answers the matching request waiting behind the answered one through the monitor', async () => {
    const { owners, activeRunAgentSessionId, submit } = await setUp();
    submit.mockResolvedValue({
      outcome: 'delivered',
      callbackType: 'claude_control_response',
    });
    vi.spyOn(owners.runRegistry, 'get').mockReturnValue({
      agentSessionId: activeRunAgentSessionId,
      provider: 'claude',
      taskMonitorId: MONITOR_ID,
    } as never);
    vi.spyOn(owners.runRegistry, 'classifyPermissionDecisionOwner').mockResolvedValue({
      kind: 'provider_permission',
    });
    const runStore = { lookupByConversationId: () => RUN_ID };
    const adapter = owners.taskMonitorStateMachineInputAdapter;
    const dispatcher = new PermissionDecisionControlDispatcher(
      runStore as never,
      owners.runRegistry,
      {} as never,
      adapter,
      owners.messagePoster,
      path.join(owners.dataDir, 'permission-audit.jsonl'),
      { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
    await admitRequest(adapter, 'first', activeRunAgentSessionId, true);
    await drainDurableTaskMonitorWork(owners.effectRunner);
    await admitRequest(adapter, 'second', activeRunAgentSessionId, true);
    await drainDurableTaskMonitorWork(owners.effectRunner);
    owners.effectRunner.startLiveProcessing();
    clock += 1_000;

    dispatcher.dispatch({
      conversationId: CONVERSATION_ID,
      organizationId: 'org-1',
      projectId: 'project-1',
      requestId: requests.first.providerActionId,
      sessionId: PROVIDER_SESSION_ID,
      agentType: 'claude',
      decision: 'always_approve',
      reason: null,
      idempotencyToken: 'always-approve-first',
      userId: 'user-1',
      decidedAt: new Date(clock).toISOString(),
      nonce: 'nonce-1',
    });

    await vi.waitFor(
      () =>
        expect(submit.mock.calls.map(([, input]) => [input.requestId, input.decision])).toEqual([
          [requests.first.providerActionId, 'always_approve'],
          [requests.second.providerActionId, 'always_approve'],
        ]),
      { timeout: 15_000 },
    );
  }, 30_000);
});

describe('accepted supervision decisions across a restart', () => {
  it.each([
    [{ action: 'WAIT', rationale: 'Wait for an external check.' }, 'OBSERVING_RUN', false],
    [
      {
        action: 'REQUEST_JUDGMENT',
        rationale: 'Ask which option to use.',
        guidance: 'Choose the compatible option.',
      },
      'OUTCOME_JUDGMENT',
      false,
    ],
    [
      {
        action: 'REQUEST_CHANGES',
        rationale: 'The check is missing.',
        guidance: 'Add the missing check.',
      },
      'OBSERVING_RUN',
      false,
    ],
    [
      {
        action: 'HALT',
        rationale: 'The dependency is unavailable.',
        failureContext: 'Dependency unavailable.',
      },
      'HALTED',
      false,
    ],
    [
      {
        action: 'REQUEST_CHANGES',
        rationale: 'The check is missing.',
        guidance: 'Add the missing check.',
      },
      'OBSERVING_RUN',
      true,
    ],
  ] as const)(
    'carries out %j from its saved payload (%s, replay after delivery: %s)',
    async (decision, nextState, replay) => {
      const { owners, activeRunAgentSessionId, startRun } = await createFirstLaunchFixture();
      temporaryDirectories.push(owners.dataDir);
      vi.spyOn(owners.infrastructure.agentSessionReader, 'readAgentSession').mockResolvedValue({
        conversationId: CONVERSATION_ID,
        config: { type: 'CODING_SESSION', version: 'v2', taskMonitorId: MONITOR_ID },
      } as never);
      vi.spyOn(owners.infrastructure.runStore, 'getRun').mockResolvedValue({
        conversationId: COORDINATOR_CONVERSATION_ID,
        provider_session_id: null,
      } as never);
      vi.spyOn(owners.infrastructure.runStore, 'lookupByAgentSessionId').mockReturnValue(null);
      const post = vi
        .spyOn(owners.messagePoster, 'createOutOfBand')
        .mockResolvedValue('24000000-0000-4000-8000-000000000024');
      startRun.mockClear();
      startRun.mockImplementation(async () =>
        Response.json({
          data: { messageId: '24000000-0000-4000-8000-000000000025' },
        }),
      );
      const turnId = 'settled-coding-turn';
      const identity = { machineType: 'TASK_MONITOR', instanceId: MONITOR_ID } as const;
      await expect(
        owners.machineRegistry.admit(identity, turnId, {
          identity,
          ingressId: turnId,
          taskMonitorId: MONITOR_ID,
          source: 'EXECUTION_TURN_RELEASED',
          runId: RUN_ID,
          agentSessionId: activeRunAgentSessionId,
          turnId,
          settledAt: new Date(NOW).toISOString(),
          phase: 'IMPLEMENTATION',
          terminalOutcome: 'COMPLETED',
          completedAssistantMessageId: null,
          reports: [],
        }),
      ).resolves.toMatchObject({ status: 'accepted' });

      const stored = await owners.machineStore.findByInstanceId(MONITOR_ID);
      const coordinator = stored!.effects.find(
        ({ effect }) => effect.type === 'EVALUATE_TASK_MONITOR_SETTLED_RUN',
      )!;
      await owners.machineStore.claimEffect(MONITOR_ID, coordinator.effectId);
      await expect(
        admitAgentDecision(
          owners.machineRegistry,
          coordinator.effectId,
          { kind: 'SUPERVISION', correlationId: turnId },
          decision,
        ),
      ).resolves.toMatchObject({ status: 'accepted' });
      expect(post).not.toHaveBeenCalled();

      const postedKeys = new Set<string>();
      const deliveredGuidanceKeys = new Set<string>();
      let applyEffectId: string | undefined;
      if (replay) {
        post.mockImplementation(async ({ dto }) => {
          if ('idempotencyKey' in dto && dto.idempotencyKey) {
            postedKeys.add(dto.idempotencyKey);
          }
          return '24000000-0000-4000-8000-000000000024';
        });
        const accepted = await owners.machineStore.findByInstanceId(MONITOR_ID);
        const application = accepted!.effects.find(
          ({ effect }) => effect.type === 'APPLY_TASK_MONITOR_SUPERVISION_DECISION',
        )!;
        applyEffectId = application.effectId;
        expect(applyEffectId).not.toBe(coordinator.effectId);
        await owners.machineStore.claimEffect(MONITOR_ID, application.effectId);
        await expect(
          owners.monitorRuntime.taskMonitorEffectHandlers.APPLY_TASK_MONITOR_SUPERVISION_DECISION.execute(
            application.effect,
            {
              machineType: identity.machineType,
              instanceId: identity.instanceId,
              effectId: application.effectId,
            },
          ),
        ).resolves.toMatchObject({ status: 'succeeded' });
      }
      const restarted = await restart(owners);
      await drainDurableTaskMonitorWork(restarted.runner);
      const expectedAttempts = replay ? 2 : 1;
      expect(post).toHaveBeenCalledTimes(expectedAttempts);
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          dto: expect.objectContaining({
            idempotencyKey: expect.stringMatching(/^task-monitor-decision:/),
            data: expect.objectContaining({ rationale: decision.rationale }),
          }),
        }),
      );
      expect(startRun).toHaveBeenCalledTimes(
        decision.action === 'REQUEST_CHANGES' ? expectedAttempts : 0,
      );
      if (replay) {
        for (const [, requestInput] of startRun.mock.calls) {
          const { proof } = JSON.parse(String(requestInput?.body));
          deliveredGuidanceKeys.add(proof.effectId);
        }
        expect([...postedKeys]).toEqual([`task-monitor-decision:${applyEffectId}`]);
        expect([...deliveredGuidanceKeys]).toEqual([applyEffectId]);
      }
      const storedAfter = await restarted.store.findByInstanceId(MONITOR_ID);
      if (nextState === 'HALTED') {
        expect(storedAfter?.snapshot.state).toBe(nextState);
      } else {
        expect(storedAfter?.snapshot.state).toMatchObject({ RUNNING: { work: nextState } });
      }
      const afterSecondRestart = await restart(owners);
      await drainDurableTaskMonitorWork(afterSecondRestart.runner);
      expect(post).toHaveBeenCalledTimes(expectedAttempts);
    },
  );
});
