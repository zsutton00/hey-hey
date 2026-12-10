import type { StateValue } from 'xstate';
import type {
  LocalTaskMonitorCoordinatorDecision,
  LocalTaskMonitorEventActor,
} from '@hey-hey/contracts/agent-bridge';

import { toOpenApiMessageId } from '../../../shared/api/identifierAdapters';
import type {
  TaskMonitorCoordinationDecision,
  TaskMonitorPermissionDecision,
} from '../task-monitor-permission-decision';
import type { TaskMonitorMachineContext } from './context';
import { currentJudgmentRequest } from './current-judgment-request';
import {
  taskMonitorAgentEventFromInput,
  taskMonitorEventActors,
  type TaskMonitorAgentAnswer,
  type TaskMonitorEventType,
  type TaskMonitorMachineEvent,
  type TaskMonitorStartEvent,
} from './events';
import { holdsRequestForAgent } from './intervention';
import { createTaskMonitorDefinition, type TaskMonitorMachineState } from './machine';
import { awaitsSupervisionAnswer } from './supervision';

/** One event the machine accepts in a committed state, with who may send it. */
export interface TaskMonitorLegalEvent {
  readonly type: TaskMonitorEventType;
  readonly actor: LocalTaskMonitorEventActor;
  /** The decision name for an agent event. */
  readonly decisionName: LocalTaskMonitorCoordinatorDecision['action'] | null;
}

export interface TaskMonitorCommittedState {
  readonly state: TaskMonitorMachineState;
  readonly context: TaskMonitorMachineContext;
}

/**
 * The coordinator attempt asking, so a decision it already sent is not offered again, and what its
 * turn was opened to answer, so it is offered only what it can actually send.
 */
export interface TaskMonitorAgentCaller {
  readonly coordinatorAttemptId: string;
  readonly answer: TaskMonitorAgentAnswer;
}

/** Whether the machine still asks the agent what a turn was opened to answer. */
export const isAgentRequestOpen = (
  context: TaskMonitorMachineContext,
  answer: TaskMonitorAgentAnswer,
): boolean =>
  answer.kind === 'PERMISSION'
    ? holdsRequestForAgent(context, answer)
    : awaitsSupervisionAnswer(context, answer.correlationId);

const definition = createTaskMonitorDefinition();

const PROBE_TEXT = 'probe';

/**
 * One representative body per supervision decision the agent is offered; guards read only the
 * action. The monitor never holds the run for the user about the work, so the agent is not offered
 * WAIT, REQUEST_JUDGMENT or HALT. The machine still admits them for decisions it already accepted.
 */
const supervisionDecisions: readonly TaskMonitorCoordinationDecision[] = [
  { action: 'REQUEST_REVIEW', rationale: PROBE_TEXT },
  { action: 'REQUEST_CHANGES', rationale: PROBE_TEXT, guidance: PROBE_TEXT },
  { action: 'ACCEPT_TASK', rationale: PROBE_TEXT },
  { action: 'MARK_NODE_FAILED', rationale: PROBE_TEXT, reason: PROBE_TEXT },
];

const permissionDecisions: readonly TaskMonitorPermissionDecision[] = [
  { action: 'APPROVE_PERMISSION', rationale: PROBE_TEXT },
  { action: 'DENY_PERMISSION', rationale: PROBE_TEXT },
  { action: 'ESCALATE_PERMISSION', rationale: PROBE_TEXT },
];

/** The caller's possible decisions, built exactly as the event it would send. */
const agentProbes = (
  context: TaskMonitorMachineContext,
  caller: TaskMonitorAgentCaller,
): TaskMonitorMachineEvent[] => {
  const decisions =
    caller.answer.kind === 'PERMISSION' ? permissionDecisions : supervisionDecisions;

  return decisions.flatMap((decision) => {
    const event = taskMonitorAgentEventFromInput({
      source: 'AGENT_EVENT',
      identity: { machineType: 'TASK_MONITOR', instanceId: context.taskMonitorId },
      ingressId: PROBE_TEXT,
      taskMonitorId: context.taskMonitorId,
      coordinatorAttemptId: caller.coordinatorAttemptId,
      answer: caller.answer,
      decision,
    });

    return event ? [event] : [];
  });
};

/**
 * Start carries inputs its sender supplies, which a monitor that has not started holds nowhere,
 * so its probe stands in placeholders for whatever committed context lacks.
 */
const startProbe = (context: TaskMonitorMachineContext): TaskMonitorStartEvent => {
  const launch = context.requestedLaunchConfig;

  return {
    type: 'START',
    taskMonitorId: context.taskMonitorId,
    commandId: PROBE_TEXT,
    organizationId: context.organizationId ?? PROBE_TEXT,
    projectId: context.projectId ?? PROBE_TEXT,
    launchConfig: launch
      ? {
          taskId: launch.taskId,
          ...(launch.method ? { method: launch.method } : {}),
          provider: launch.provider,
          model: launch.model,
          reasoningEffort: launch.reasoningEffort,
        }
      : {
          taskId: PROBE_TEXT,
          method: 'quick',
          provider: 'codex',
          model: PROBE_TEXT,
          reasoningEffort: 'high',
        },
  };
};

/** Representative user commands built from committed context, so their guards see real identities. */
const userProbes = (context: TaskMonitorMachineContext): TaskMonitorMachineEvent[] => {
  const addressed = { taskMonitorId: context.taskMonitorId } as const;
  const probes: TaskMonitorMachineEvent[] = [
    startProbe(context),
    { type: 'PAUSE', ...addressed },
    { type: 'RESUME', ...addressed, commandId: PROBE_TEXT },
    { type: 'CONTINUE', ...addressed },
    { type: 'STOP', ...addressed },
    { type: 'GUIDANCE_CHANGED', ...addressed, guidance: PROBE_TEXT },
  ];

  if (context.selectedTaskId) {
    probes.push({
      type: 'MARK_NODE_FAILED',
      ...addressed,
      taskId: context.selectedTaskId,
      reason: PROBE_TEXT,
    });
  }
  for (const { taskId, outcome } of context.executionPlan) {
    if (outcome?.status === 'FAILED') {
      probes.push({ type: 'RETRY_FAILED_NODE', ...addressed, taskId, commandId: PROBE_TEXT });
    }
  }

  const request = currentJudgmentRequest(context);
  if (request?.requestMessageId) {
    probes.push({
      type: 'JUDGMENT_RESOLVED',
      ...addressed,
      judgment: {
        requestMessageId: toOpenApiMessageId(request.requestMessageId),
        label: PROBE_TEXT,
        conclusion: PROBE_TEXT,
      },
    });
  }

  const pending = context.pendingIntervention;
  if (pending) {
    // A decision made now, by someone who authenticated now, is the latest any guard accepts.
    const now = new Date().toISOString();
    probes.push({
      type: 'HUMAN_DECISION',
      ...addressed,
      interventionId: pending.interventionId,
      providerActionId: pending.providerActionId,
      runId: pending.runId,
      agentSessionId: pending.agentSessionId,
      fingerprint: pending.fingerprint,
      resolution: 'APPROVE',
      providerDecision: 'approve',
      decidedAt: now,
      human: { userId: PROBE_TEXT, authenticatedAt: now },
    });
  }

  return probes;
};

const decisionNameOf = (
  event: TaskMonitorMachineEvent,
): LocalTaskMonitorCoordinatorDecision['action'] | null =>
  event.type === 'AGENT_SUPERVISION_DECISION' || event.type === 'AGENT_PERMISSION_DECISION'
    ? event.decision.action
    : null;

/**
 * The agent and user events the Task Monitor machine accepts from a committed state, asked of the
 * machine itself with the same check the runtime admits events by. Runtime events are effect
 * outcomes no caller sends, so they are never listed. Without a caller no agent event is probed.
 */
export const legalTaskMonitorEvents = (
  committed: TaskMonitorCommittedState,
  caller: TaskMonitorAgentCaller | null,
): TaskMonitorLegalEvent[] => {
  const resolved = definition.machine.resolveState({
    value: committed.state,
    context: committed.context,
  });
  const probes = [
    ...(caller ? agentProbes(committed.context, caller) : []),
    ...userProbes(committed.context),
  ];

  // Several failed nodes may each be retryable; the legal set names each event once.
  const listed = new Map<string, TaskMonitorLegalEvent>();
  for (const probe of probes) {
    if (definition.machine.getTransitionData(resolved, probe).length === 0) {
      continue;
    }
    const decisionName = decisionNameOf(probe);
    const actor = taskMonitorEventActors[probe.type];
    listed.set(`${actor}:${decisionName ?? probe.type}`, { type: probe.type, actor, decisionName });
  }

  return [...listed.values()];
};

/** Committed state as paths such as `RUNNING.work.EVALUATING_RUN`. */
export const taskMonitorStatePaths = (state: StateValue, prefix = ''): string[] => {
  if (typeof state === 'string') {
    return [`${prefix}${state}`];
  }

  return Object.entries(state).flatMap(([region, value]) =>
    value === undefined ? [] : taskMonitorStatePaths(value, `${prefix}${region}.`),
  );
};
