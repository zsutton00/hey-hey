import { and, or, stateIn } from 'xstate';
import { currentJudgmentRequest } from './current-judgment-request';
import type { TaskMonitorMachineContext } from './context';
import { taskMonitorCoordinationLocalStateFromContext } from '../task-monitor-coordination';
import {
  coordinateTaskMonitorWorkFromContext,
  deliverTaskMonitorReviewEffect,
  evaluateTaskMonitorResolvedJudgmentEffect,
  evaluateTaskMonitorSettledRunEffect,
  markSelectedNodeFailedEffect,
  projectTaskMonitorLaunchRecoveryEffect,
  projectTaskMonitorOutcomeJudgmentEffect,
} from './effects';
import { coordinatorValidationRecovery } from '../task-monitor-coordinator-recovery';
import type { TaskMonitorMachineEvent } from './events';
import type { TaskMonitorCoordinationDecision } from '../task-monitor-permission-decision';

interface SupervisionArguments {
  readonly context: TaskMonitorMachineContext;
  readonly event: TaskMonitorMachineEvent;
}

export const matchesActiveSettledRun = ({ context, event }: SupervisionArguments): boolean =>
  event.type === 'RUN_SETTLED' &&
  event.taskMonitorId === context.taskMonitorId &&
  event.agentSessionId === context.activeRunAgentSessionId;

export const matchesSettledRunEvaluation = ({ context, event }: SupervisionArguments): boolean => {
  const settledRun = context.settledRun;
  return (
    settledRun !== null &&
    (event.type === 'SUPERVISION_CONTINUES_OBSERVING' ||
      event.type === 'COORDINATION_CONTINUES' ||
      event.type === 'LAUNCH_JUDGMENT_REQUIRED' ||
      event.type === 'OUTCOME_JUDGMENT_REQUIRED' ||
      event.type === 'SUPERVISION_FAILED' ||
      event.type === 'SUPERVISION_HALTED' ||
      event.type === 'SUPERVISION_COMPLETED') &&
    event.taskMonitorId === context.taskMonitorId &&
    event.runId === settledRun.runId &&
    event.agentSessionId === settledRun.agentSessionId
  );
};

export const matchesCoordinationOutcome = ({ context, event }: SupervisionArguments): boolean => {
  if (
    event.type !== 'SUPERVISION_CONTINUES_OBSERVING' &&
    event.type !== 'COORDINATION_CONTINUES' &&
    event.type !== 'REVIEW_REQUEST_COMMITTED' &&
    event.type !== 'OUTCOME_JUDGMENT_REQUIRED' &&
    event.type !== 'SUPERVISION_FAILED' &&
    event.type !== 'SUPERVISION_HALTED' &&
    event.type !== 'SUPERVISION_COMPLETED'
  ) {
    return false;
  }
  const expectedAgentSessionId =
    context.settledRun?.agentSessionId ?? context.activeRunAgentSessionId;
  return (
    event.taskMonitorId === context.taskMonitorId &&
    expectedAgentSessionId !== null &&
    event.agentSessionId === expectedAgentSessionId &&
    (context.settledRun === null || event.runId === context.settledRun.runId)
  );
};

/** The monitor agent acts only while control is active; a paused or pausing monitor admits no decision. */
export const agentMayAct = or([
  stateIn({ RUNNING: { control: 'ACTIVE' } }),
  stateIn({ RUNNING: { control: 'RESUMING' } }),
]);

export const awaitsSupervisionAnswer = (
  context: TaskMonitorMachineContext,
  correlationId: string,
): boolean => context.coordinatorDecision?.correlationId === correlationId;

/**
 * Admits the monitor agent's decision only for the coordination the machine awaits, once per
 * coordinator attempt: a repeat or second decision from the same attempt is rejected, while a
 * corrected attempt may send again.
 */
export const acceptsAgentSupervisionDecision = ({
  context,
  event,
}: SupervisionArguments): boolean => {
  if (event.type !== 'AGENT_SUPERVISION_DECISION') {
    return false;
  }
  if (
    event.taskMonitorId !== context.taskMonitorId ||
    !awaitsSupervisionAnswer(context, event.correlationId)
  ) {
    return false;
  }
  const recorded = context.coordinatorDecision;
  const alreadyDecided =
    recorded?.action !== null && recorded?.coordinatorAttemptId === event.coordinatorAttemptId;

  return !alreadyDecided;
};

/**
 * The settled Run's committed facts already rule some decisions out: Review needs a completed
 * implementation Turn, and acceptance under required Review needs a completed requested Review.
 * Canonical evidence still decides the rest when the decision is applied.
 */
const settledRunAdmits = (
  context: TaskMonitorMachineContext,
  action: TaskMonitorCoordinationDecision['action'],
): boolean => {
  const settledRun = context.settledRun;
  if (settledRun === null) {
    return true;
  }
  const completed = settledRun.terminalOutcome === 'COMPLETED';
  const isReview = settledRun.promptType === 'code_review';
  if (action === 'REQUEST_REVIEW') {
    return completed && !isReview;
  }
  if (action === 'ACCEPT_TASK' && context.terminalPolicy?.mode === 'REQUIRE_REVIEW') {
    return completed && isReview && settledRun.reviewRequestId !== null;
  }

  return true;
};

export const acceptsAgentSettledRunDecision = (arguments_: SupervisionArguments): boolean =>
  arguments_.event.type === 'AGENT_SUPERVISION_DECISION' &&
  acceptsAgentSupervisionDecision(arguments_) &&
  settledRunAdmits(arguments_.context, arguments_.event.decision.action);

/**
 * The monitor agent's mark-as-failed takes the same path as a person's: the selected node is
 * recorded as failed with the agent's reason and the monitor coordinates the next node whose
 * dependencies are done. It needs the awaited evaluation, so the turn's end is recognised as
 * already decided, and no request may be pending on the selected Run.
 */
export const agentMarksSelectedNodeFailed = ({ context, event }: SupervisionArguments): boolean =>
  event.type === 'AGENT_SUPERVISION_DECISION' &&
  event.decision.action === 'MARK_NODE_FAILED' &&
  context.selectedTaskId !== null &&
  context.pendingIntervention === null &&
  !!context.coordinatorDecision?.evaluation;

/** Every agent decision except mark-as-failed is applied by the supervision effect waiting for it. */
export const isAgentDecisionForSupervisionEffect = ({ event }: SupervisionArguments): boolean =>
  event.type === 'AGENT_SUPERVISION_DECISION' && event.decision.action !== 'MARK_NODE_FAILED';

export const agentMarkNodeFailedParameters = ({ context, event }: SupervisionArguments) => {
  if (event.type !== 'AGENT_SUPERVISION_DECISION' || event.decision.action !== 'MARK_NODE_FAILED') {
    throw new Error('Expected the monitor agent to mark a node failed.');
  }
  return markSelectedNodeFailedEffect(context, event.decision.reason);
};

export const applySupervisionDecisionParameters = ({ context, event }: SupervisionArguments) => {
  if (event.type !== 'AGENT_SUPERVISION_DECISION') {
    throw new Error('Expected AGENT_SUPERVISION_DECISION.');
  }

  const evaluation = context.coordinatorDecision?.evaluation;
  if (!evaluation) {
    // Older snapshots could store an action without the originating evaluation.
    // They still restore and take the existing interrupted-coordination path.
    return null;
  }

  return {
    type: 'APPLY_TASK_MONITOR_SUPERVISION_DECISION',
    taskMonitorId: event.taskMonitorId,
    coordinatorAttemptId: event.coordinatorAttemptId,
    ...(event.coordinatorRunId ? { coordinatorRunId: event.coordinatorRunId } : {}),
    ...(event.coordinatorProviderSessionId !== undefined
      ? { coordinatorProviderSessionId: event.coordinatorProviderSessionId }
      : {}),
    decision: event.decision,
    evaluation,
  } as const;
};

export const matchesCommittedReviewRequest = ({ context, event }: SupervisionArguments): boolean =>
  event.type === 'REVIEW_REQUEST_COMMITTED' &&
  context.settledRun !== null &&
  event.taskMonitorId === context.taskMonitorId &&
  event.runId === context.settledRun.runId &&
  event.agentSessionId === context.settledRun.agentSessionId;

export const matchesActiveReviewRequest = ({ context, event }: SupervisionArguments): boolean =>
  (event.type === 'REVIEW_REQUEST_ACCEPTED' || event.type === 'REVIEW_REQUEST_FAILED') &&
  context.settledRun !== null &&
  context.reviewRequest !== null &&
  event.taskMonitorId === context.taskMonitorId &&
  event.runId === context.settledRun.runId &&
  event.agentSessionId === context.reviewRequest.agentSessionId &&
  event.requestId === context.reviewRequest.requestId;

/**
 * An answer resumes work only when it names the request now pending, so a repeat of
 * an earlier answer cannot resume a later question. A request settled before its
 * message was recorded has no identity to compare and accepts the answer.
 */
const answersPendingRequest = (
  context: SupervisionArguments['context'],
  requestMessageId: string,
): boolean => {
  const current = currentJudgmentRequest(context);
  if (current === null) {
    return true;
  }
  if (current.kind === 'RECOVERY') {
    return current.requestMessageId === requestMessageId;
  }

  return current.requestMessageId === null || current.requestMessageId === requestMessageId;
};

export const matchesResolvedJudgment = ({ context, event }: SupervisionArguments): boolean =>
  event.type === 'JUDGMENT_RESOLVED' &&
  event.taskMonitorId === context.taskMonitorId &&
  context.settledRun !== null &&
  answersPendingRequest(context, event.judgment.requestMessageId);

export const matchesResolvedCoordinationJudgment = ({
  context,
  event,
}: SupervisionArguments): boolean =>
  event.type === 'JUDGMENT_RESOLVED' &&
  event.taskMonitorId === context.taskMonitorId &&
  context.settledRun === null &&
  (context.coordinationCause === 'RESUME' || context.coordinationCause === 'JUDGMENT_RESOLVED') &&
  context.activeRunAgentSessionId !== null &&
  answersPendingRequest(context, event.judgment.requestMessageId);

const evaluationParameters = ({ context, event }: SupervisionArguments) => {
  if (event.type !== 'RUN_SETTLED') throw new Error('Expected RUN_SETTLED.');
  return evaluateTaskMonitorSettledRunEffect(context, event);
};

const coordinationParameters = ({ context }: SupervisionArguments) => {
  const correlationId = context.settledRun?.turnId ?? context.authorityCommandId;
  if (!correlationId) throw new Error('Task Monitor continuation has no canonical correlation.');
  return coordinateTaskMonitorWorkFromContext(context, {
    cause: 'CONTINUE',
    correlationId,
    coordination: taskMonitorCoordinationLocalStateFromContext(context, 'ACTIVE', 'COORDINATING'),
  });
};

const resolvedJudgmentParameters = ({ context, event }: SupervisionArguments) => {
  if (event.type !== 'JUDGMENT_RESOLVED') throw new Error('Expected JUDGMENT_RESOLVED.');
  return evaluateTaskMonitorResolvedJudgmentEffect(context, event);
};

const resolvedCoordinationJudgmentParameters = ({ context, event }: SupervisionArguments) => {
  if (event.type !== 'JUDGMENT_RESOLVED') throw new Error('Expected JUDGMENT_RESOLVED.');
  return coordinateTaskMonitorWorkFromContext(context, {
    cause: 'JUDGMENT_RESOLVED',
    cursor: context.cursor ?? 0,
    correlationId: event.judgment.requestMessageId,
    coordination: taskMonitorCoordinationLocalStateFromContext(context, 'ACTIVE', 'COORDINATING'),
    judgment: event.judgment,
  });
};

const reviewDeliveryParameters = ({ context, event }: SupervisionArguments) => {
  if (event.type !== 'REVIEW_REQUEST_COMMITTED') {
    throw new Error('Expected REVIEW_REQUEST_COMMITTED.');
  }
  return deliverTaskMonitorReviewEffect(context, event);
};

const launchRecoveryProjectionParameters = ({ context, event }: SupervisionArguments) => {
  if (event.type !== 'LAUNCH_FAILURE_REPORTED') {
    throw new Error('Expected LAUNCH_FAILURE_REPORTED.');
  }
  return projectTaskMonitorLaunchRecoveryEffect(context, event);
};

const matchesInvalidCoordinatorDecision = ({ context, event }: SupervisionArguments): boolean =>
  event.type === 'COORDINATOR_DECISION_INVALID' &&
  event.taskMonitorId === context.taskMonitorId &&
  event.agentSessionId ===
    (context.settledRun?.agentSessionId ?? context.activeRunAgentSessionId) &&
  (context.settledRun === null
    ? event.evaluation.type === 'COORDINATE_TASK_MONITOR_WORK' &&
      event.evaluation.correlationId === context.coordinationCorrelationId
    : event.runId === context.settledRun.runId &&
      event.evaluation.type === 'EVALUATE_TASK_MONITOR_SETTLED_RUN' &&
      event.evaluation.turnId === context.settledRun.turnId) &&
  (event.evaluation.correction?.attempt ?? 0) ===
    (context.coordinatorRecovery?.correctionAttempt ?? 0);

export const coordinatorInvalidTransitions = [
  {
    guard: ({ context, event }: SupervisionArguments) =>
      matchesInvalidCoordinatorDecision({ context, event }) &&
      event.type === 'COORDINATOR_DECISION_INVALID' &&
      coordinatorValidationRecovery(event.evaluation.correction?.attempt ?? 0, event.failure)
        .kind === 'CORRECT',
    actions: 'storeCoordinatorRecovery',
  },
  {
    guard: matchesInvalidCoordinatorDecision,
    target: 'OUTCOME_JUDGMENT',
    actions: [
      'storeCoordinatorRecovery',
      {
        type: 'projectTaskMonitorOutcomeJudgment',
        params: ({ context }: SupervisionArguments) =>
          projectTaskMonitorOutcomeJudgmentEffect(context),
      },
    ],
  },
] as const;

const pendingCoordinatorCorrection = {
  guard: ({ context }: SupervisionArguments) =>
    context.coordinatorRecovery?.pendingCorrection === true &&
    context.coordinatorRecovery.evaluation.type === 'EVALUATE_TASK_MONITOR_SETTLED_RUN',
  actions: [
    {
      type: 'evaluateTaskMonitorSettledRun',
      params: ({ context }: SupervisionArguments) => context.coordinatorRecovery!.evaluation,
    },
    'clearPendingCorrection',
  ],
} as const;

/** Settled-Run evaluation policy embedded in the work region. */
export const taskMonitorSupervisionStates = {
  OBSERVING_RUN: {
    on: {
      LAUNCH_FAILURE_REPORTED: {
        guard: 'matchesLaunchFailure',
        target: 'RETRYABLE_LAUNCH',
        actions: [
          'storeRetryableLaunch',
          {
            type: 'projectTaskMonitorLaunchRecovery',
            params: launchRecoveryProjectionParameters,
          },
        ],
      },
      RUN_SETTLED: {
        guard: 'matchesActiveSettledRun',
        target: 'EVALUATING_RUN',
        actions: [
          'storeSettledRun',
          { type: 'evaluateTaskMonitorSettledRun', params: evaluationParameters },
          { type: 'awaitCoordinator', params: evaluationParameters },
        ],
      },
    },
  },
  EVALUATING_RUN: {
    exit: 'clearCoordinatorDecision',
    always: {
      ...pendingCoordinatorCorrection,
      guard: and(['canDeliverSettledCorrection', stateIn({ RUNNING: { control: 'ACTIVE' } })]),
    },
    on: {
      AGENT_SUPERVISION_DECISION: [
        {
          guard: and([
            'acceptsAgentSettledRunDecision',
            agentMayAct,
            'agentMarksSelectedNodeFailed',
          ]),
          target: 'COORDINATING',
          actions: [
            'storeAgentNodeFailure',
            { type: 'coordinateTaskMonitorWork', params: agentMarkNodeFailedParameters },
          ],
        },
        {
          guard: and([
            'acceptsAgentSettledRunDecision',
            agentMayAct,
            'isAgentDecisionForSupervisionEffect',
          ]),
          actions: [
            'storeCoordinatorDecision',
            { type: 'applySupervisionDecision', params: applySupervisionDecisionParameters },
          ],
        },
      ],
      COORDINATOR_DECISION_INVALID: coordinatorInvalidTransitions,
      COORDINATOR_CORRECTION_DEFERRED: {
        guard: 'matchesTaskMonitor',
        actions: 'storeDeferredCorrection',
      },
      REVIEW_REQUEST_COMMITTED: {
        guard: 'matchesCommittedReviewRequest',
        target: 'REQUESTING_REVIEW',
        actions: [
          'storeReviewRequest',
          { type: 'deliverTaskMonitorReview', params: reviewDeliveryParameters },
        ],
      },
      SUPERVISION_CONTINUES_OBSERVING: {
        guard: 'matchesSettledRunEvaluation',
        target: 'OBSERVING_RUN',
        actions: 'storeContinuedSupervision',
      },
      COORDINATION_CONTINUES: {
        guard: 'matchesSettledRunEvaluation',
        target: 'COORDINATING',
        actions: [
          'prepareContinuedCoordination',
          { type: 'coordinateTaskMonitorWork', params: coordinationParameters },
          { type: 'awaitCoordinator', params: coordinationParameters },
        ],
      },
      LAUNCH_JUDGMENT_REQUIRED: {
        guard: 'matchesSettledRunEvaluation',
        target: 'LAUNCH_JUDGMENT',
        actions: 'storeFailure',
      },
      OUTCOME_JUDGMENT_REQUIRED: {
        guard: 'matchesSettledRunEvaluation',
        target: 'OUTCOME_JUDGMENT',
        actions: 'storePendingJudgment',
      },
      SUPERVISION_FAILED: [
        {
          guard: ({ context, event }: SupervisionArguments) =>
            context.coordinatorRecovery != null && matchesSettledRunEvaluation({ context, event }),
          target: 'OUTCOME_JUDGMENT',
          actions: [
            'storeFailure',
            {
              type: 'projectTaskMonitorOutcomeJudgment',
              params: ({ context }: SupervisionArguments) =>
                projectTaskMonitorOutcomeJudgmentEffect(context),
            },
          ],
        },
        {
          guard: 'matchesSettledRunEvaluation',
          target: 'SUPERVISION_FAILED',
          actions: 'storeFailure',
        },
      ],
      SUPERVISION_HALTED: {
        guard: 'matchesSettledRunEvaluation',
        target: '#task-monitor.HALTED',
        actions: 'storeFailure',
      },
      SUPERVISION_COMPLETED: {
        guard: 'matchesSettledRunEvaluation',
        target: '#task-monitor.COMPLETED',
      },
    },
  },
  REQUESTING_REVIEW: {
    on: {
      REVIEW_REQUEST_ACCEPTED: {
        guard: 'matchesActiveReviewRequest',
        target: 'AWAITING_REVIEW',
        actions: 'storeReviewRequestAccepted',
      },
      REVIEW_REQUEST_FAILED: [
        {
          guard: ({ context, event }: SupervisionArguments) =>
            event.type === 'REVIEW_REQUEST_FAILED' &&
            matchesActiveReviewRequest({ context, event }) &&
            event.ambiguous,
          target: 'OUTCOME_JUDGMENT',
          actions: 'storeReviewRequestFailure',
        },
        {
          guard: 'matchesActiveReviewRequest',
          target: 'REVIEW_REQUEST_FAILED',
          actions: 'storeReviewRequestFailure',
        },
      ],
    },
  },
  AWAITING_REVIEW: {
    on: {
      RUN_SETTLED: {
        guard: 'matchesActiveSettledRun',
        target: 'EVALUATING_RUN',
        actions: [
          'storeSettledRun',
          'clearReviewRequest',
          { type: 'evaluateTaskMonitorSettledRun', params: evaluationParameters },
          { type: 'awaitCoordinator', params: evaluationParameters },
        ],
      },
    },
  },
  REVIEW_REQUEST_FAILED: {},
  SUPERVISION_FAILED: {},
  OUTCOME_JUDGMENT: {
    on: {
      OUTCOME_JUDGMENT_PROJECTED: {
        guard: 'matchesRecoveryProjection',
        actions: 'storeRecoveryProjection',
      },
      OUTCOME_JUDGMENT_PROJECTION_FAILED: {
        guard: 'matchesRecoveryProjection',
        actions: 'storeRecoveryProjectionFailure',
      },
      JUDGMENT_RESOLVED: [
        {
          guard: and([
            'matchesResolvedCoordinationJudgment',
            or(['notRecoveringCoordinator', stateIn({ RUNNING: { control: 'ACTIVE' } })]),
          ]),
          target: 'COORDINATING',
          actions: [
            'clearCoordinatorRecovery',
            {
              type: 'coordinateTaskMonitorWork',
              params: resolvedCoordinationJudgmentParameters,
            },
            { type: 'awaitCoordinator', params: resolvedCoordinationJudgmentParameters },
          ],
        },
        {
          guard: and([
            'matchesResolvedJudgment',
            or(['notRecoveringCoordinator', stateIn({ RUNNING: { control: 'ACTIVE' } })]),
          ]),
          target: 'EVALUATING_RUN',
          actions: [
            'clearCoordinatorRecovery',
            {
              type: 'evaluateTaskMonitorSettledRun',
              params: resolvedJudgmentParameters,
            },
            { type: 'awaitCoordinator', params: resolvedJudgmentParameters },
          ],
        },
      ],
    },
  },
} as const;
