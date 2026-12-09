import { describe, expect, it } from 'vitest';
import { transition } from 'xstate';

import type { TaskMonitorMachineContext, TaskMonitorPendingIntervention } from '../context';
import type {
  TaskMonitorAgentAnswer,
  TaskMonitorAgentEvent,
  TaskMonitorMachineEvent,
} from '../events';
import { legalTaskMonitorEvents, type TaskMonitorAgentCaller } from '../legal-events';
import {
  createTaskMonitorDefinition,
  taskMonitorStateStoreCodec,
  type TaskMonitorMachineState,
} from '../machine';

const definition = createTaskMonitorDefinition();
const MONITOR_ID = '40000000-0000-4000-8000-000000000004';

const WORK_STATES = [
  'LOADING_MONITOR',
  'COORDINATING',
  'VALIDATING_LAUNCH',
  'RECONCILING_TASK_ACTIVATION',
  'RECONCILING_MONITOR_PROJECTION',
  'LAUNCH_READY',
  'CREATING_AGENT_SESSION',
  'CREATING_CONVERSATION',
  'STARTING_RUN',
  'RECONCILING_AGENT_SESSION_CREATION',
  'RECONCILING_CONVERSATION_CREATION',
  'RECONCILING_RUN_START',
  'PERSISTING_LAUNCH',
  'PROJECTING_STARTED',
  'OBSERVING_RUN',
  'EVALUATING_RUN',
  'REQUESTING_REVIEW',
  'AWAITING_REVIEW',
  'REVIEW_REQUEST_FAILED',
  'MONITOR_LOAD_FAILED',
  'LAUNCH_JUDGMENT',
  'OUTCOME_JUDGMENT',
  'SUPERVISION_FAILED',
  'RETRYABLE_LAUNCH',
  'ADMITTING_LAUNCH_RETRY',
] as const;
const CONTROL_STATES = ['ACTIVE', 'PAUSING', 'PAUSED', 'RESUMING'] as const;
const INTERVENTION_STATES = [
  'CLEAR',
  'PENDING',
  'APPLYING_DECISION',
  'APPLICATION_FAILED',
  'APPLICATION_STALE',
  'APPLICATION_CANCELLED',
  'APPLICATION_UNCERTAIN',
] as const;

type Work = (typeof WORK_STATES)[number];
type Control = (typeof CONTROL_STATES)[number];
type Intervention = (typeof INTERVENTION_STATES)[number];

const running = (
  work: Work,
  control: Control = 'ACTIVE',
  intervention: Intervention = 'CLEAR',
): TaskMonitorMachineState => ({
  RUNNING: { control, work, intervention, input: 'WAITING_FOR_INPUT' },
});

const settledRun = (
  overrides: Partial<NonNullable<TaskMonitorMachineContext['settledRun']>> = {},
): NonNullable<TaskMonitorMachineContext['settledRun']> => ({
  runId: 'coding-run-1',
  agentSessionId: 'agent-session-1',
  settledAt: '2026-11-26T00:00:00.000Z',
  outcome: 'COMPLETED',
  turnId: 'settled-turn-1',
  promptType: 'implementation',
  terminalOutcome: 'COMPLETED',
  completedAssistantMessageId: null,
  reports: [],
  reviewRequestId: null,
  ...overrides,
});

const pendingRequest = (
  overrides: Partial<TaskMonitorPendingIntervention> = {},
): TaskMonitorPendingIntervention => ({
  interventionId: 'intervention-1',
  providerActionId: 'provider-action-1',
  providerSessionId: 'provider-session-1',
  runId: 'coding-run-1',
  agentSessionId: 'agent-session-1',
  action: 'Bash',
  target: 'pnpm test',
  fingerprint: 'fingerprint-1',
  createdAt: '2026-11-26T00:00:00.000Z',
  expiresAt: null,
  owner: 'MONITOR',
  decision: null,
  applicationFailure: null,
  ...overrides,
});

/** A populated committed context, as a monitor that has launched its first Task carries. */
const baseContext = (
  overrides: Partial<TaskMonitorMachineContext> = {},
): TaskMonitorMachineContext => ({
  taskMonitorId: MONITOR_ID,
  organizationId: '20000000-0000-4000-8000-000000000002',
  projectId: '30000000-0000-4000-8000-000000000003',
  kindKey: 'TASK',
  authorityCommandId: 'start-command-1',
  requestedLaunchConfig: {
    taskId: 'task-1',
    method: 'quick',
    provider: 'codex',
    model: 'gpt-5.6',
    reasoningEffort: 'high',
  },
  executionPlan: [],
  cursor: 0,
  selectedTaskId: 'task-1',
  userGuidance: null,
  worktree: null,
  terminalPolicy: { mode: 'AGENT_DECIDES' },
  launch: null,
  agentSessionId: 'agent-session-1',
  activeRunAgentSessionId: 'agent-session-1',
  conversationId: 'conversation-1',
  coordinatorConversationId: null,
  pendingIntervention: null,
  settledRun: null,
  reviewRequest: null,
  input: { queuedMessageIds: [], active: null },
  failureReason: null,
  ...overrides,
});

const awaiting = (correlationId = 'settled-turn-1') => ({
  coordinatorDecision: { correlationId, coordinatorAttemptId: null, action: null },
});

const supervisionEvent = (
  decision: Extract<TaskMonitorAgentEvent, { type: 'AGENT_SUPERVISION_DECISION' }>['decision'],
  overrides: { correlationId?: string; coordinatorAttemptId?: string } = {},
): TaskMonitorMachineEvent => ({
  type: 'AGENT_SUPERVISION_DECISION',
  taskMonitorId: MONITOR_ID,
  correlationId: overrides.correlationId ?? 'settled-turn-1',
  coordinatorAttemptId: overrides.coordinatorAttemptId ?? 'attempt-1',
  decision,
});

const accepts = (
  state: TaskMonitorMachineState,
  context: TaskMonitorMachineContext,
  event: TaskMonitorMachineEvent,
): boolean => {
  const resolved = definition.machine.resolveState({ value: state, context });
  return definition.machine.getTransitionData(resolved, event).length > 0;
};

const supervisionAnswer: TaskMonitorAgentAnswer = {
  kind: 'SUPERVISION',
  correlationId: 'settled-turn-1',
};
const permissionAnswer: TaskMonitorAgentAnswer = {
  kind: 'PERMISSION',
  interventionId: 'intervention-1',
  fingerprint: 'fingerprint-1',
};

const callerFor = (answer: TaskMonitorAgentAnswer): TaskMonitorAgentCaller => ({
  coordinatorAttemptId: 'attempt-1',
  answer,
});

/** What the user may do, plus what each kind of coordinator turn may send. */
const legalForAnyTurn = (state: TaskMonitorMachineState, context: TaskMonitorMachineContext) => {
  const forSupervision = legalTaskMonitorEvents({ state, context }, callerFor(supervisionAnswer));
  const forPermission = legalTaskMonitorEvents({ state, context }, callerFor(permissionAnswer));

  return [...forSupervision, ...forPermission.filter(({ actor }) => actor === 'agent')];
};

const legalTypes = (state: TaskMonitorMachineState, context: TaskMonitorMachineContext) =>
  legalForAnyTurn(state, context).map(
    ({ type, actor, decisionName }) => `${actor}:${decisionName ?? type}`,
  );

const contextFor = (work: Work, intervention: Intervention): TaskMonitorMachineContext =>
  baseContext({
    ...(work === 'EVALUATING_RUN' || work === 'OUTCOME_JUDGMENT' || work === 'AWAITING_REVIEW'
      ? { settledRun: settledRun() }
      : {}),
    ...(work === 'RETRYABLE_LAUNCH'
      ? {
          retryableLaunch: {
            taskId: 'task-1',
            cursor: 0,
            agentSessionId: 'agent-session-1',
            conversationId: 'conversation-1',
            failedOperation: 'RUN_START',
            failureReason: 'The worktree is in use.',
          },
        }
      : {}),
    ...(work === 'OUTCOME_JUDGMENT'
      ? { pendingJudgment: { request: 'Which way?', requestMessageId: 'request-message-1' } }
      : {}),
    ...(intervention === 'PENDING' || intervention === 'APPLYING_DECISION'
      ? { pendingIntervention: pendingRequest() }
      : {}),
  });

describe('every Task Monitor state has an exit, and only agent events are offered to the agent', () => {
  const cases = WORK_STATES.flatMap((work) =>
    CONTROL_STATES.flatMap((control) =>
      INTERVENTION_STATES.map((intervention) => ({ work, control, intervention })),
    ),
  );

  it.each(cases)(
    'RUNNING $work / $control / $intervention admits a user exit and no runtime event',
    ({ work, control, intervention }) => {
      const state = running(work, control, intervention);
      const legal = legalForAnyTurn(state, contextFor(work, intervention));

      expect(legal.some(({ type, actor }) => type === 'STOP' && actor === 'user')).toBe(true);
      expect(legal.every(({ actor }) => actor !== 'runtime')).toBe(true);
      const agentEvents = legal.filter(({ actor }) => actor === 'agent');
      // No coordination is awaited in these contexts, and only a monitor-held request is ruled on.
      expect(
        agentEvents.every(
          ({ type }) =>
            type === 'AGENT_PERMISSION_DECISION' &&
            intervention === 'PENDING' &&
            work !== 'EVALUATING_RUN' &&
            work !== 'OUTCOME_JUDGMENT' &&
            work !== 'AWAITING_REVIEW',
        ),
      ).toBe(true);
    },
  );

  it('exits a monitor that has not started only through the user’s Start', () => {
    const unstarted = definition.machine.resolveState({
      value: 'ABSENT',
      context: baseContext({
        organizationId: null,
        projectId: null,
        authorityCommandId: null,
        requestedLaunchConfig: null,
        selectedTaskId: null,
        agentSessionId: null,
        activeRunAgentSessionId: null,
        conversationId: null,
      }),
    });

    expect(legalTypes('ABSENT', unstarted.context)).toEqual(['user:START']);
  });

  it('lists the states whose only exits are the user’s, and the terminal states', () => {
    const userExitOnly = WORK_STATES.filter((work) => {
      const legal = legalForAnyTurn(running(work), contextFor(work, 'CLEAR'));
      const hasProgressBeyondControl = legal.some(
        ({ type }) => !['STOP', 'PAUSE', 'GUIDANCE_CHANGED', 'RESUME'].includes(type),
      );
      return !hasProgressBeyondControl && legal.length > 0;
    });

    expect(userExitOnly).toEqual(
      expect.arrayContaining([
        'LAUNCH_JUDGMENT',
        'MONITOR_LOAD_FAILED',
        'SUPERVISION_FAILED',
        'REVIEW_REQUEST_FAILED',
      ]),
    );
    for (const terminal of ['HALTED', 'COMPLETED'] as const) {
      const lifecycle = legalForAnyTurn(terminal, baseContext()).filter(
        ({ type }) => type !== 'HUMAN_DECISION',
      );
      expect(lifecycle).toEqual([]);
    }
  });
});

describe('the monitor agent sends its decision as a machine event', () => {
  const evaluating = running('EVALUATING_RUN');
  const context = baseContext({ settledRun: settledRun(), ...awaiting() });

  it('offers Review, changes or acceptance, never a wait for the user, while a settled Run awaits the agent', () => {
    const legal = legalTypes(evaluating, context);

    expect(legal.filter((type) => type.startsWith('agent:'))).toEqual([
      'agent:REQUEST_REVIEW',
      'agent:REQUEST_CHANGES',
      'agent:ACCEPT_TASK',
    ]);
    expect(legal).toEqual(expect.arrayContaining(['user:STOP', 'user:PAUSE']));
    const withoutTurn = legalTaskMonitorEvents({ state: evaluating, context }, null);
    expect(withoutTurn.filter(({ actor }) => actor === 'agent')).toEqual([]);
  });

  it('records the first decision of an attempt and rejects a second one from it', () => {
    const resolved = definition.machine.resolveState({ value: evaluating, context });
    const first = supervisionEvent({ action: 'WAIT', rationale: 'Waiting on the user.' });
    const [next] = transition(definition.machine, resolved, first);

    expect(next.context.coordinatorDecision).toEqual({
      correlationId: 'settled-turn-1',
      coordinatorAttemptId: 'attempt-1',
      action: 'WAIT',
      decision: { action: 'WAIT', rationale: 'Waiting on the user.' },
    });
    expect(
      accepts(
        evaluating,
        next.context,
        supervisionEvent({ action: 'HALT', rationale: 'Stop.', failureContext: 'Changed mind.' }),
      ),
    ).toBe(false);
    expect(
      accepts(
        evaluating,
        next.context,
        supervisionEvent(
          { action: 'WAIT', rationale: 'Corrected.' },
          { coordinatorAttemptId: 'attempt-2' },
        ),
      ),
    ).toBe(true);
  });

  it('accepts a late coordinator settlement without changing the next work state', () => {
    const observing = running('OBSERVING_RUN');
    const context = baseContext({ acceptedSupervisionAttemptId: 'attempt-1' });
    const settled = {
      type: 'COORDINATOR_TURN_ENDED',
      taskMonitorId: MONITOR_ID,
      attemptId: 'attempt-1',
      fallback: {
        type: 'SUPERVISION_FAILED',
        taskMonitorId: MONITOR_ID,
        runId: 'prior-run',
        agentSessionId: 'agent-session-1',
        reason: 'The coordinator ended.',
      },
    } as const;
    const resolved = definition.machine.resolveState({ value: observing, context });
    const [next, actions] = transition(definition.machine, resolved, settled);

    expect(accepts(observing, context, settled)).toBe(true);
    expect(next.value).toEqual(observing);
    expect(next.context).toEqual(context);
    expect(actions).toHaveLength(0);
  });

  it('rejects a stale decision that answers an earlier coordination', () => {
    expect(
      accepts(
        evaluating,
        context,
        supervisionEvent({ action: 'WAIT', rationale: 'Old.' }, { correlationId: 'old-turn' }),
      ),
    ).toBe(false);
  });

  it('rejects any agent decision while the monitor is paused or pausing', () => {
    for (const control of ['PAUSED', 'PAUSING'] as const) {
      const paused = running('EVALUATING_RUN', control);
      expect(accepts(paused, context, supervisionEvent({ action: 'WAIT', rationale: 'x' }))).toBe(
        false,
      );
      expect(legalTypes(paused, context).filter((entry) => entry.startsWith('agent:'))).toEqual([]);
      expect(legalTypes(paused, context)).toContain('user:RESUME');
    }
  });

  it('does not offer Review for a Review Turn, nor acceptance before required Review', () => {
    const reviewed = baseContext({
      settledRun: settledRun({ promptType: 'code_review' }),
      ...awaiting(),
    });
    expect(legalTypes(evaluating, reviewed)).not.toContain('agent:REQUEST_REVIEW');

    const requireReview = baseContext({
      settledRun: settledRun(),
      terminalPolicy: { mode: 'REQUIRE_REVIEW' },
      ...awaiting(),
    });
    expect(legalTypes(evaluating, requireReview)).not.toContain('agent:ACCEPT_TASK');
    expect(legalTypes(evaluating, requireReview)).toContain('agent:REQUEST_REVIEW');
  });

  it('awaits the agent when a Run settles and forgets it when supervision moves on', () => {
    const observing = running('OBSERVING_RUN');
    const resolved = definition.machine.resolveState({ value: observing, context: baseContext() });
    const [evaluatingSnapshot] = transition(definition.machine, resolved, {
      type: 'RUN_SETTLED',
      taskMonitorId: MONITOR_ID,
      runId: 'coding-run-1',
      agentSessionId: 'agent-session-1',
      settledAt: '2026-11-26T00:00:00.000Z',
      outcome: 'COMPLETED',
      turnId: 'settled-turn-2',
      promptType: 'implementation',
      terminalOutcome: 'COMPLETED',
      completedAssistantMessageId: null,
      reports: [],
    });
    expect(evaluatingSnapshot.context.coordinatorDecision).toMatchObject({
      correlationId: 'settled-turn-2',
      coordinatorAttemptId: null,
      action: null,
    });

    const [observingAgain] = transition(definition.machine, evaluatingSnapshot, {
      type: 'SUPERVISION_CONTINUES_OBSERVING',
      taskMonitorId: MONITOR_ID,
      runId: 'coding-run-1',
      agentSessionId: 'agent-session-1',
    });
    expect(observingAgain.context.coordinatorDecision).toBeNull();
  });

  it('does not admit a permission ruling as a supervision decision', () => {
    const admission = definition.admitVerifiedInput({
      source: 'AGENT_EVENT',
      identity: { machineType: 'TASK_MONITOR', instanceId: MONITOR_ID },
      ingressId: 'ingress-1',
      taskMonitorId: MONITOR_ID,
      coordinatorAttemptId: 'attempt-1',
      answer: { kind: 'SUPERVISION', correlationId: 'settled-turn-1' },
      decision: { action: 'APPROVE_PERMISSION', rationale: 'Needed.' },
    });
    expect(admission.status).toBe('rejected');
  });
});

describe('the monitor agent rules only on requests it holds', () => {
  const pending = running('OBSERVING_RUN', 'ACTIVE', 'PENDING');
  const ruling = (fingerprint = 'fingerprint-1'): TaskMonitorMachineEvent => ({
    type: 'AGENT_PERMISSION_DECISION',
    taskMonitorId: MONITOR_ID,
    interventionId: 'intervention-1',
    fingerprint,
    coordinatorAttemptId: 'attempt-1',
    decision: { action: 'APPROVE_PERMISSION', rationale: 'The Task needs its tests run.' },
  });

  it('admits a ruling on a monitor-held request once per attempt', () => {
    const context = baseContext({ pendingIntervention: pendingRequest() });
    const resolved = definition.machine.resolveState({ value: pending, context });
    const [next] = transition(definition.machine, resolved, ruling());

    expect(next.context.pendingIntervention?.monitorRuling).toEqual({
      coordinatorAttemptId: 'attempt-1',
      action: 'APPROVE_PERMISSION',
      ruling: { action: 'APPROVE_PERMISSION', rationale: 'The Task needs its tests run.' },
    });
    expect(next.value).toMatchObject({ RUNNING: { intervention: 'APPLYING_DECISION' } });
    expect(accepts(pending, next.context, ruling())).toBe(false);
  });

  it('never offers a USER_REQUIRED or person-held request to the agent', () => {
    for (const request of [
      pendingRequest({ userRequired: true, owner: 'HUMAN' }),
      pendingRequest({ owner: 'HUMAN' }),
    ]) {
      const context = baseContext({ pendingIntervention: request });
      expect(accepts(pending, context, ruling())).toBe(false);
      expect(legalTypes(pending, context).filter((entry) => entry.startsWith('agent:'))).toEqual(
        [],
      );
    }
  });

  it('rejects a ruling for a request whose action changed', () => {
    const context = baseContext({ pendingIntervention: pendingRequest() });
    expect(accepts(pending, context, ruling('changed-fingerprint'))).toBe(false);
  });
});

describe('restart in a waiting state keeps the monitor visible and resumable', () => {
  it('decodes stored agent records and contexts persisted before agent events', () => {
    const recorded = baseContext({
      settledRun: settledRun(),
      coordinatorDecision: {
        correlationId: 'settled-turn-1',
        coordinatorAttemptId: 'attempt-1',
        action: 'REQUEST_CHANGES',
      },
      pendingIntervention: pendingRequest({
        monitorRuling: { coordinatorAttemptId: 'attempt-1', action: 'DENY_PERMISSION' },
      }),
    });
    expect(taskMonitorStateStoreCodec.decodeContext(JSON.parse(JSON.stringify(recorded)))).toEqual(
      recorded,
    );

    const legacy = baseContext({ pendingIntervention: pendingRequest() });
    expect(taskMonitorStateStoreCodec.decodeContext(JSON.parse(JSON.stringify(legacy)))).toEqual(
      legacy,
    );
  });

  it.each([
    ['OUTCOME_JUDGMENT', 'ACTIVE'],
    ['LAUNCH_JUDGMENT', 'ACTIVE'],
    ['RETRYABLE_LAUNCH', 'PAUSED'],
    ['OBSERVING_RUN', 'PAUSED'],
  ] as const)('offers the user a way on and the agent nothing in %s / %s', (work, control) => {
    const legal = legalTypes(running(work, control), contextFor(work, 'CLEAR'));

    expect(legal).toContain('user:STOP');
    expect(legal.filter((entry) => entry.startsWith('agent:'))).toEqual([]);
  });

  it('answers a pending judgment only with the user’s reply', () => {
    const legal = legalTypes(running('OUTCOME_JUDGMENT'), contextFor('OUTCOME_JUDGMENT', 'CLEAR'));
    expect(legal).toContain('user:JUDGMENT_RESOLVED');
  });
});
