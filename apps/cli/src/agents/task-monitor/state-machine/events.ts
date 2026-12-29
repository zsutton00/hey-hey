import type { TaskResponseDto } from '@hey-hey/contracts/api/models';
import type { TaskMonitorReviewRuntime } from './context';
import type { TaskMonitorCoordinatorValidationFailure } from '@hey-hey/contracts/agent-bridge';
import type {
  CoordinateTaskMonitorWorkEffect,
  EvaluateTaskMonitorSettledRunEffect,
} from './effects';
import type {
  MonitorCommandBody1 as MonitorCommandBody,
  TaskMonitorJudgmentResponse,
  TaskMonitorLaunchConfig,
} from '@hey-hey/contracts/agent-bridge';
import type {
  TaskMonitorExecutionNode,
  TaskMonitorHumanDecisionEvidence,
  TaskMonitorHumanDecisionResolution,
  TaskMonitorLaunchDeclaration,
  TaskMonitorLaunchFailure,
  TaskMonitorRequestKind,
  TaskMonitorWorktree,
  TaskMonitorTerminalPolicy,
} from './context';
import type { ReportType } from '@hey-hey/contracts/api/models';
import type { PermissionDecision } from '../../permission-response-routing';
import type { LocalTaskMonitorEventActor } from '@hey-hey/contracts/agent-bridge';
import {
  isTaskMonitorPermissionDecision,
  type TaskMonitorCoordinationDecision,
  type TaskMonitorPermissionDecision,
} from '../task-monitor-permission-decision';
import type { LocalTaskMonitorCoordinatorDecision } from '@hey-hey/contracts/agent-bridge';

export type VerifiedTaskMonitorCommand = MonitorCommandBody;

export interface TaskMonitorStartEvent {
  readonly type: 'START';
  readonly commandId: string;
  readonly taskMonitorId: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly launchConfig: TaskMonitorLaunchConfig;
  readonly userMessage?: string;
}

interface TaskMonitorPauseEvent {
  readonly type: 'PAUSE';
  readonly taskMonitorId: string;
}

interface TaskMonitorResumeEvent {
  readonly type: 'RESUME';
  readonly taskMonitorId: string;
  readonly commandId?: string | undefined;
}

interface TaskMonitorContinueEvent {
  readonly type: 'CONTINUE';
  readonly taskMonitorId: string;
}

interface TaskMonitorRetryFailedNodeEvent {
  readonly type: 'RETRY_FAILED_NODE';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly commandId: string;
}

interface TaskMonitorMarkNodeFailedEvent {
  readonly type: 'MARK_NODE_FAILED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly reason: string;
}

interface TaskMonitorGuidanceChangedEvent {
  readonly type: 'GUIDANCE_CHANGED';
  readonly taskMonitorId: string;
  readonly guidance: string;
}

export interface TaskMonitorStopEvent {
  readonly type: 'STOP';
  readonly taskMonitorId: string;
}

export interface TaskMonitorHumanDecisionEvent {
  readonly type: 'HUMAN_DECISION';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly fingerprint: string;
  readonly resolution: TaskMonitorHumanDecisionResolution;
  readonly providerDecision: PermissionDecision;
  readonly decidedAt: string;
  readonly human: TaskMonitorHumanDecisionEvidence;
}

interface TaskMonitorJudgmentResolvedEvent {
  readonly type: 'JUDGMENT_RESOLVED';
  readonly taskMonitorId: string;
  readonly judgment: TaskMonitorJudgmentResponse;
}

export interface TaskMonitorConversationMessageReceivedEvent {
  readonly type: 'CONVERSATION_MESSAGE_RECEIVED';
  readonly taskMonitorId: string;
  readonly messageId: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly conversationId: string;
}

export interface TaskMonitorConversationTurnStartedEvent {
  readonly type: 'CONVERSATION_TURN_STARTED';
  readonly taskMonitorId: string;
  readonly messageId: string;
  readonly runId: string;
  readonly turnId: string;
}

export interface TaskMonitorConversationResponsePersistedEvent {
  readonly type: 'CONVERSATION_RESPONSE_PERSISTED';
  readonly taskMonitorId: string;
  readonly messageId: string;
  readonly runId: string;
  readonly turnId: string;
  readonly assistantMessageId: string;
}

export interface TaskMonitorConversationDeliveryFailedEvent {
  readonly type: 'CONVERSATION_DELIVERY_FAILED';
  readonly taskMonitorId: string;
  readonly messageId: string;
  readonly reason: string;
}

/**
 * The monitor agent's decision on the coordination the machine is waiting on: a settled Run's
 * evaluation, or a Resume or judgment coordination. The machine admits it only for that
 * coordination and records it; the waiting supervision effect applies it.
 */
export interface TaskMonitorAgentSupervisionDecisionEvent {
  readonly type: 'AGENT_SUPERVISION_DECISION';
  readonly coordinatorRunId?: string;
  readonly coordinatorProviderSessionId?: string | null | undefined;
  readonly taskMonitorId: string;
  readonly correlationId: string;
  readonly coordinatorAttemptId: string;
  readonly decision: TaskMonitorCoordinationDecision;
}

/** The monitor agent's ruling on the pending permission request it holds. */
export interface TaskMonitorAgentPermissionDecisionEvent {
  readonly type: 'AGENT_PERMISSION_DECISION';
  readonly decidedAt?: string;
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly fingerprint: string;
  readonly coordinatorAttemptId: string;
  readonly decision: TaskMonitorPermissionDecision;
}

export type TaskMonitorAgentEvent =
  | TaskMonitorAgentSupervisionDecisionEvent
  | TaskMonitorAgentPermissionDecisionEvent;

export type TaskMonitorExternalMachineEvent =
  | TaskMonitorStartEvent
  | TaskMonitorContinueEvent
  | TaskMonitorRetryFailedNodeEvent
  | TaskMonitorMarkNodeFailedEvent
  | TaskMonitorPauseEvent
  | TaskMonitorResumeEvent
  | TaskMonitorGuidanceChangedEvent
  | TaskMonitorStopEvent
  | TaskMonitorJudgmentResolvedEvent
  | TaskMonitorHumanDecisionEvent;

/** Closed, policy-free mapping from a verified transport command to one addressed event. */
export const taskMonitorEventFromVerifiedCommand = (
  input: VerifiedTaskMonitorCommand,
): TaskMonitorExternalMachineEvent | null => {
  const addressed = {
    taskMonitorId: input.target.workItemId,
  } as const;
  switch (input.command.cause) {
    case 'START':
      return {
        type: 'START',
        commandId: input.commandId,
        ...addressed,
        organizationId: input.organizationId,
        projectId: input.projectId,
        launchConfig: input.command.launchConfig,
        ...(input.command.userMessage === undefined
          ? {}
          : { userMessage: input.command.userMessage }),
      };
    case 'CONTINUE': {
      const { retryTaskId, markFailed } = input.command;
      if (retryTaskId && markFailed) return null;
      if (retryTaskId) {
        return {
          type: 'RETRY_FAILED_NODE',
          ...addressed,
          taskId: retryTaskId,
          commandId: input.commandId,
        };
      }
      if (markFailed) {
        return { type: 'MARK_NODE_FAILED', ...addressed, ...markFailed };
      }
      return { type: 'CONTINUE', ...addressed };
    }
    case 'PAUSE':
    case 'STOP':
      return { type: input.command.cause, ...addressed };
    case 'RESUME':
      return { type: 'RESUME', ...addressed, commandId: input.commandId };
    case 'GUIDANCE_CHANGED':
      return { type: 'GUIDANCE_CHANGED', ...addressed, guidance: input.command.guidance };
    case 'JUDGMENT_RESOLVED':
      return {
        type: 'JUDGMENT_RESOLVED',
        ...addressed,
        judgment: input.command.judgment,
      };
    case 'HUMAN_DECISION':
      return {
        type: 'HUMAN_DECISION',
        ...addressed,
        interventionId: input.command.interventionId,
        providerActionId: input.command.providerActionId,
        runId: input.command.runId,
        agentSessionId: input.command.agentSessionId,
        fingerprint: input.command.fingerprint,
        resolution: input.command.resolution,
        providerDecision: input.command.resolution === 'APPROVE' ? 'approve' : 'deny',
        decidedAt: input.createdAt,
        human: input.command.human,
      };
    default:
      return null;
  }
};

/**
 * The monitor's usage-limit wait changed (recorded, continued or dropped). The wait lives outside
 * the machine's saved payload, so the event changes nothing; accepting it advances the revision so
 * the complete monitor state is published again.
 */
export interface TaskMonitorUsageLimitWaitChangedEvent {
  readonly type: 'USAGE_LIMIT_WAIT_CHANGED';
  readonly taskMonitorId: string;
}

/** A session stopped on a usage limit with no known reset time, so the monitor pauses. */
export interface TaskMonitorUsageLimitPauseEvent {
  readonly type: 'USAGE_LIMIT_PAUSE';
  readonly taskMonitorId: string;
}

export interface TaskMonitorExactActionRequiredEvent {
  readonly type: 'EXACT_ACTION_REQUIRED';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly providerSessionId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly action: string;
  readonly target: string;
  readonly fingerprint: string;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  /** True when an authoritative instruction or the originating tool marks it USER_REQUIRED. */
  readonly userRequired?: boolean | undefined;
  readonly requestKind?: TaskMonitorRequestKind | undefined;
}

/** The Task Monitor approved or denied the pending request from its own judgment. */
interface TaskMonitorPermissionDecidedEvent {
  readonly type: 'MONITOR_PERMISSION_DECIDED';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly fingerprint: string;
  readonly resolution: TaskMonitorHumanDecisionResolution;
  readonly providerDecision: 'approve' | 'deny';
  readonly rationale: string;
  readonly decidedAt: string;
}

/** The Task Monitor could not decide safely, so the pending request now belongs to the human. */
interface TaskMonitorPermissionEscalatedEvent {
  readonly type: 'MONITOR_PERMISSION_ESCALATED';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly reason: string;
  /** Absent only on outcomes persisted before escalation time was recorded. */
  readonly escalatedAt?: string | undefined;
}

/** The due time of a request the monitor holds is being watched outside the effect queue. */
interface TaskMonitorPermissionDeadlineArmedEvent {
  readonly type: 'PERMISSION_DEADLINE_ARMED';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly dueAt: string;
}

/** The supervision record of a committed monitor permission outcome was written. */
interface TaskMonitorPermissionDecisionRecordedEvent {
  readonly type: 'PERMISSION_DECISION_RECORDED';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
}

/** The record could not be written; the committed decision itself is unaffected. */
interface TaskMonitorPermissionDecisionRecordFailedEvent {
  readonly type: 'PERMISSION_DECISION_RECORD_FAILED';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly reason: string;
}

interface TaskMonitorInterventionProjectedEvent {
  readonly type: 'INTERVENTION_PROJECTED';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly messageId: string;
}

interface TaskMonitorInterventionProjectionFailedEvent {
  readonly type: 'INTERVENTION_PROJECTION_FAILED';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly reason: string;
}

interface TaskMonitorDecisionAppliedEvent {
  readonly type: 'DECISION_APPLIED';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
}

interface TaskMonitorDecisionApplicationFailedEvent {
  readonly type: 'DECISION_APPLICATION_FAILED';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly reason: string;
}

interface TaskMonitorDecisionApplicationStaleEvent {
  readonly type: 'DECISION_APPLICATION_STALE';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly reason: string;
}

interface TaskMonitorDecisionApplicationCancelledEvent {
  readonly type: 'DECISION_APPLICATION_CANCELLED';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly reason: string;
}

interface TaskMonitorDecisionApplicationUncertainEvent {
  readonly type: 'DECISION_APPLICATION_UNCERTAIN';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly reason: string;
}

export interface TaskMonitorRunSettledEvent {
  readonly type: 'RUN_SETTLED';
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly settledAt: string;
  readonly outcome: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  readonly turnId: string;
  readonly promptType: string;
  readonly terminalOutcome: 'COMPLETED' | 'FAILED' | 'ABORTED';
  readonly failureReason?: string | undefined;
  readonly completedAssistantMessageId: string | null;
  readonly reports: readonly { readonly reportId: string; readonly reportType: ReportType }[];
}

interface TaskMonitorSupervisionContinuesObservingEvent {
  readonly type: 'SUPERVISION_CONTINUES_OBSERVING';
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly nextAgentSessionId?: string | undefined;
  readonly nextConversationId?: string | undefined;
}

interface TaskMonitorReviewRequestCommittedEvent {
  readonly type: 'REVIEW_REQUEST_COMMITTED';
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly requestId: string;
  readonly coordinatorRunId: string;
  readonly rationale: string;
  /** Saved Review runtime committed with the request, so delivery and retry send the same one. */
  readonly reviewRuntime?: TaskMonitorReviewRuntime | undefined;
}

interface TaskMonitorReviewRequestAcceptedEvent {
  readonly type: 'REVIEW_REQUEST_ACCEPTED';
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly requestId: string;
}

interface TaskMonitorReviewRequestFailedEvent {
  readonly type: 'REVIEW_REQUEST_FAILED';
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly requestId: string;
  readonly reason: string;
  readonly ambiguous: boolean;
}

interface TaskMonitorCoordinationContinuesEvent {
  readonly type: 'COORDINATION_CONTINUES';
  readonly executionPlan?: readonly TaskMonitorExecutionNode[] | undefined;
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
}

interface TaskMonitorLaunchJudgmentRequiredEvent {
  readonly type: 'LAUNCH_JUDGMENT_REQUIRED';
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly reason: string;
}

interface TaskMonitorCoordinatorCorrectionDeferredEvent {
  readonly type: 'COORDINATOR_CORRECTION_DEFERRED';
  readonly taskMonitorId: string;
  readonly evaluation: CoordinateTaskMonitorWorkEffect | EvaluateTaskMonitorSettledRunEffect;
}

interface TaskMonitorCoordinatorDecisionInvalidEvent {
  readonly type: 'COORDINATOR_DECISION_INVALID';
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly attemptId: string;
  readonly evaluation: CoordinateTaskMonitorWorkEffect | EvaluateTaskMonitorSettledRunEffect;
  readonly failure: TaskMonitorCoordinatorValidationFailure;
}

interface TaskMonitorOutcomeJudgmentProjectionEvent {
  readonly type: 'OUTCOME_JUDGMENT_PROJECTED';
  readonly taskMonitorId: string;
  readonly requestId: string;
  readonly messageId: string;
  readonly conversationId: string;
}

interface TaskMonitorOutcomeJudgmentProjectionFailedEvent {
  readonly type: 'OUTCOME_JUDGMENT_PROJECTION_FAILED';
  readonly taskMonitorId: string;
  readonly requestId: string;
  readonly reason: string;
}

interface TaskMonitorOutcomeJudgmentRequiredEvent {
  readonly type: 'OUTCOME_JUDGMENT_REQUIRED';
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly reason: string;
  /** The posted request; absent only from outcomes settled before the CLI recorded it. */
  readonly requestMessageId?: string | undefined;
}

/** Supervision could not complete an operation; a person must act, but no judgment was requested. */
interface TaskMonitorSupervisionFailedEvent {
  readonly type: 'SUPERVISION_FAILED';
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly reason: string;
}

interface TaskMonitorSupervisionHaltedEvent {
  readonly type: 'SUPERVISION_HALTED';
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly reason: string;
}

interface TaskMonitorSupervisionCompletedEvent {
  readonly type: 'SUPERVISION_COMPLETED';
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
}

export interface TaskMonitorLoadedEvent {
  readonly type: 'MONITOR_LOADED';
  readonly taskMonitorId: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly executionPlan: readonly TaskMonitorExecutionNode[];
  readonly cursor: number;
  readonly worktree: TaskMonitorWorktree | null;
  readonly terminalPolicy: TaskMonitorTerminalPolicy;
  /** The monitor's recorded kind key; null only in an outcome persisted before keys existed. */
  readonly kindKey: string | null;
}

interface TaskMonitorLoadFailedEvent {
  readonly type: 'MONITOR_LOAD_FAILED';
  readonly taskMonitorId: string;
  readonly reason: string;
}

export interface TaskMonitorWorkSelectedEvent {
  readonly type: 'WORK_SELECTED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly cursor: number;
  readonly executionPlan?: readonly TaskMonitorExecutionNode[] | undefined;
}

interface TaskMonitorWorkExhaustedEvent {
  readonly type: 'WORK_EXHAUSTED';
  readonly taskMonitorId: string;
  readonly cursor: number;
  readonly executionPlan?: readonly TaskMonitorExecutionNode[] | undefined;
}

interface TaskMonitorCoordinationFailedEvent {
  readonly type: 'COORDINATION_FAILED';
  readonly taskMonitorId: string;
  readonly reason: string;
}

export interface TaskMonitorLaunchValidatedEvent {
  readonly type: 'LAUNCH_VALIDATED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly cursor: number;
  readonly launch: TaskMonitorLaunchDeclaration;
}

interface TaskMonitorLaunchValidationFailedEvent {
  readonly type: 'LAUNCH_VALIDATION_FAILED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly cursor: number;
  readonly reason: string;
}

export type TaskMonitorLaunchOperation =
  | 'TASK_ACTIVATION'
  | 'MONITOR_PROJECTION'
  | 'AGENT_SESSION_CREATION'
  | 'CONVERSATION_CREATION'
  | 'RUN_START';

interface TaskMonitorAgentSessionCreatedEvent {
  readonly type: 'AGENT_SESSION_CREATED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly agentSessionId: string;
}

interface TaskMonitorConversationCreatedEvent {
  readonly type: 'CONVERSATION_CREATED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly agentSessionId: string;
  readonly conversationId: string;
}

interface TaskMonitorRunStartedEvent {
  readonly type: 'RUN_STARTED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly agentSessionId: string;
  readonly conversationId: string;
}

interface TaskMonitorLaunchPersistedEvent {
  readonly type: 'TASK_MONITOR_LAUNCH_PERSISTED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly agentSessionId: string;
}

interface TaskMonitorLaunchRetryAdmittedEvent {
  readonly type: 'LAUNCH_RETRY_ADMITTED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly cursor: number;
  readonly agentSessionId: string;
  readonly conversationId: string;
}

interface TaskMonitorLaunchRetryRejectedEvent {
  readonly type: 'LAUNCH_RETRY_REJECTED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly cursor: number;
  readonly reason: string;
}

interface TaskMonitorLaunchPersistenceFailedEvent {
  readonly type: 'TASK_MONITOR_LAUNCH_PERSISTENCE_FAILED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly reason: string;
}

interface TaskMonitorStopSucceededEvent {
  readonly type: 'TASK_MONITOR_STOP_SUCCEEDED';
  readonly taskMonitorId: string;
  /** Absent only on outcomes persisted before the stop time was recorded. */
  readonly stoppedAt?: string | undefined;
}

interface TaskMonitorStopFailedEvent {
  readonly type: 'TASK_MONITOR_STOP_FAILED';
  readonly taskMonitorId: string;
  readonly reason: string;
}

interface TaskMonitorStopCancelledEvent {
  readonly type: 'TASK_MONITOR_STOP_CANCELLED';
  readonly taskMonitorId: string;
  readonly reason: string;
}

interface TaskMonitorStopUncertainEvent {
  readonly type: 'TASK_MONITOR_STOP_UNCERTAIN';
  readonly taskMonitorId: string;
  readonly reason: string;
}

interface TaskMonitorControlStatusProjectedEvent {
  readonly type: 'TASK_MONITOR_CONTROL_STATUS_PROJECTED';
  readonly taskMonitorId: string;
  readonly status: TaskResponseDto['status'] & ('ACTIVE' | 'ON_HOLD');
}

interface TaskMonitorControlStatusProjectionFailure {
  readonly taskMonitorId: string;
  readonly status: TaskResponseDto['status'] & ('ACTIVE' | 'ON_HOLD');
  readonly reason: string;
}

interface TaskMonitorControlStatusProjectionFailedEvent extends TaskMonitorControlStatusProjectionFailure {
  readonly type: 'TASK_MONITOR_CONTROL_STATUS_PROJECTION_FAILED';
}

interface TaskMonitorControlStatusProjectionCancelledEvent extends TaskMonitorControlStatusProjectionFailure {
  readonly type: 'TASK_MONITOR_CONTROL_STATUS_PROJECTION_CANCELLED';
}

interface TaskMonitorControlStatusProjectionUncertainEvent extends TaskMonitorControlStatusProjectionFailure {
  readonly type: 'TASK_MONITOR_CONTROL_STATUS_PROJECTION_UNCERTAIN';
}

interface TaskMonitorLaunchOperationFailedEvent {
  readonly type: 'LAUNCH_OPERATION_FAILED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly operation: 'AGENT_SESSION_CREATION' | 'CONVERSATION_CREATION' | 'RUN_START';
  readonly reason: string;
}

interface TaskMonitorLaunchOperationCancelledEvent {
  readonly type: 'LAUNCH_OPERATION_CANCELLED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly operation: 'AGENT_SESSION_CREATION' | 'CONVERSATION_CREATION' | 'RUN_START';
  readonly reason: string;
}

interface TaskMonitorLaunchOperationUncertainEvent {
  readonly type: 'LAUNCH_OPERATION_UNCERTAIN';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly cursor: number;
  readonly operation: 'AGENT_SESSION_CREATION' | 'CONVERSATION_CREATION' | 'RUN_START';
  readonly agentSessionId: string;
  readonly conversationId?: string | undefined;
  readonly reason: string;
}

interface TaskMonitorLaunchRecoveryProjectedEvent {
  readonly type: 'LAUNCH_RECOVERY_PROJECTED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly agentSessionId: string;
  readonly fingerprint: string;
  readonly messageId: string;
}

interface TaskMonitorLaunchRecoveryProjectionFailedEvent {
  readonly type: 'LAUNCH_RECOVERY_PROJECTION_FAILED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly agentSessionId: string;
  readonly fingerprint: string;
  readonly reason: string;
}

interface TaskMonitorLaunchValidationUncertainEvent {
  readonly type: 'LAUNCH_VALIDATION_UNCERTAIN';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly cursor: number;
  readonly operation: 'TASK_ACTIVATION' | 'MONITOR_PROJECTION';
  readonly reason: string;
}

export interface TaskMonitorLaunchFailureReportedEvent {
  readonly type: 'LAUNCH_FAILURE_REPORTED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly cursor: number;
  readonly agentSessionId: string;
  readonly conversationId: string;
  readonly failure: TaskMonitorLaunchFailure;
}

interface TaskMonitorOperationFoundEvent {
  readonly type: 'OPERATION_FOUND';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly cursor: number;
  readonly operation: TaskMonitorLaunchOperation;
  readonly agentSessionId?: string | undefined;
  readonly conversationId?: string | undefined;
}

interface TaskMonitorOperationAbsentEvent {
  readonly type: 'OPERATION_ABSENT';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly cursor: number;
  readonly operation: TaskMonitorLaunchOperation;
}

interface TaskMonitorReconciliationFailedEvent {
  readonly type: 'RECONCILIATION_FAILED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly cursor: number;
  readonly operation: TaskMonitorLaunchOperation;
  readonly reason: string;
}

interface TaskMonitorTaskStartedProjectedEvent {
  readonly type: 'TASK_STARTED_PROJECTED';
  readonly taskMonitorId: string;
  readonly taskId: string;
}

interface TaskMonitorTaskStartedProjectionFailedEvent {
  readonly type: 'TASK_STARTED_PROJECTION_FAILED';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly reason: string;
}

export type TaskMonitorCoordinatorTurnFallback = Extract<
  TaskMonitorMachineEvent,
  {
    type:
      | 'COORDINATOR_DECISION_INVALID'
      | 'SUPERVISION_FAILED'
      | 'COORDINATION_FAILED'
      | 'MONITOR_PERMISSION_ESCALATED';
  }
>;

export interface TaskMonitorCoordinatorTurnEndedEvent {
  readonly type: 'COORDINATOR_TURN_ENDED';
  readonly taskMonitorId: string;
  readonly attemptId: string;
  readonly fallback?: TaskMonitorCoordinatorTurnFallback | undefined;
}

export type TaskMonitorMachineEvent =
  | TaskMonitorCoordinatorTurnEndedEvent
  | TaskMonitorAgentSupervisionDecisionEvent
  | TaskMonitorAgentPermissionDecisionEvent
  | TaskMonitorStartEvent
  | TaskMonitorContinueEvent
  | TaskMonitorRetryFailedNodeEvent
  | TaskMonitorMarkNodeFailedEvent
  | TaskMonitorPauseEvent
  | TaskMonitorResumeEvent
  | TaskMonitorGuidanceChangedEvent
  | TaskMonitorStopEvent
  | TaskMonitorJudgmentResolvedEvent
  | TaskMonitorConversationMessageReceivedEvent
  | TaskMonitorConversationTurnStartedEvent
  | TaskMonitorConversationResponsePersistedEvent
  | TaskMonitorConversationDeliveryFailedEvent
  | TaskMonitorHumanDecisionEvent
  | TaskMonitorExactActionRequiredEvent
  | TaskMonitorPermissionDecidedEvent
  | TaskMonitorPermissionEscalatedEvent
  | TaskMonitorPermissionDecisionRecordedEvent
  | TaskMonitorPermissionDeadlineArmedEvent
  | TaskMonitorPermissionDecisionRecordFailedEvent
  | TaskMonitorInterventionProjectedEvent
  | TaskMonitorInterventionProjectionFailedEvent
  | TaskMonitorDecisionAppliedEvent
  | TaskMonitorDecisionApplicationStaleEvent
  | TaskMonitorDecisionApplicationFailedEvent
  | TaskMonitorDecisionApplicationCancelledEvent
  | TaskMonitorDecisionApplicationUncertainEvent
  | TaskMonitorRunSettledEvent
  | TaskMonitorControlStatusProjectedEvent
  | TaskMonitorControlStatusProjectionFailedEvent
  | TaskMonitorControlStatusProjectionCancelledEvent
  | TaskMonitorControlStatusProjectionUncertainEvent
  | TaskMonitorSupervisionContinuesObservingEvent
  | TaskMonitorReviewRequestCommittedEvent
  | TaskMonitorReviewRequestAcceptedEvent
  | TaskMonitorReviewRequestFailedEvent
  | TaskMonitorCoordinationContinuesEvent
  | TaskMonitorLaunchJudgmentRequiredEvent
  | TaskMonitorCoordinatorCorrectionDeferredEvent
  | TaskMonitorCoordinatorDecisionInvalidEvent
  | TaskMonitorOutcomeJudgmentProjectionEvent
  | TaskMonitorOutcomeJudgmentProjectionFailedEvent
  | TaskMonitorOutcomeJudgmentRequiredEvent
  | TaskMonitorSupervisionFailedEvent
  | TaskMonitorSupervisionHaltedEvent
  | TaskMonitorSupervisionCompletedEvent
  | TaskMonitorLoadedEvent
  | TaskMonitorLoadFailedEvent
  | TaskMonitorWorkSelectedEvent
  | TaskMonitorWorkExhaustedEvent
  | TaskMonitorCoordinationFailedEvent
  | TaskMonitorLaunchValidatedEvent
  | TaskMonitorLaunchValidationFailedEvent
  | TaskMonitorLaunchValidationUncertainEvent
  | TaskMonitorLaunchFailureReportedEvent
  | TaskMonitorAgentSessionCreatedEvent
  | TaskMonitorConversationCreatedEvent
  | TaskMonitorRunStartedEvent
  | TaskMonitorLaunchPersistedEvent
  | TaskMonitorLaunchRetryAdmittedEvent
  | TaskMonitorLaunchRetryRejectedEvent
  | TaskMonitorLaunchPersistenceFailedEvent
  | TaskMonitorStopSucceededEvent
  | TaskMonitorStopFailedEvent
  | TaskMonitorStopCancelledEvent
  | TaskMonitorStopUncertainEvent
  | TaskMonitorLaunchOperationFailedEvent
  | TaskMonitorLaunchOperationCancelledEvent
  | TaskMonitorLaunchOperationUncertainEvent
  | TaskMonitorLaunchRecoveryProjectedEvent
  | TaskMonitorLaunchRecoveryProjectionFailedEvent
  | TaskMonitorOperationFoundEvent
  | TaskMonitorOperationAbsentEvent
  | TaskMonitorReconciliationFailedEvent
  | TaskMonitorTaskStartedProjectedEvent
  | TaskMonitorTaskStartedProjectionFailedEvent
  | TaskMonitorUsageLimitWaitChangedEvent
  | TaskMonitorUsageLimitPauseEvent;

interface AddressedTaskMonitorInput {
  readonly identity: {
    readonly machineType: 'TASK_MONITOR';
    readonly instanceId: string;
  };
  readonly ingressId: string;
}

export interface VerifiedTaskMonitorProviderInterventionInput extends AddressedTaskMonitorInput {
  readonly source: 'PROVIDER_INTERVENTION';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly providerSessionId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly action: string;
  readonly target: string;
  readonly fingerprint: string;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly userRequired?: boolean | undefined;
  readonly requestKind?: TaskMonitorRequestKind | undefined;
}

export type TaskMonitorExecutionPhase = 'IMPLEMENTATION' | 'REVIEW';

interface VerifiedTaskMonitorExecutionTurnReleasedInput extends AddressedTaskMonitorInput {
  readonly source: 'EXECUTION_TURN_RELEASED';
  readonly phase: TaskMonitorExecutionPhase;
  readonly taskMonitorId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly turnId: string;
  readonly settledAt: string;
  readonly terminalOutcome: 'COMPLETED' | 'FAILED' | 'ABORTED';
  readonly failureReason?: string | undefined;
  readonly completedAssistantMessageId: string | null;
  readonly reports: readonly { readonly reportId: string; readonly reportType: ReportType }[];
}

export interface VerifiedTaskMonitorLaunchFailureInput extends AddressedTaskMonitorInput {
  readonly source: 'LAUNCH_FAILURE';
  readonly taskMonitorId: string;
  readonly taskId: string;
  readonly cursor: number;
  readonly agentSessionId: string;
  readonly conversationId: string;
  readonly failure: TaskMonitorLaunchFailure;
}

export interface VerifiedTaskMonitorHumanDecisionInput extends AddressedTaskMonitorInput {
  readonly source: 'HUMAN_DECISION';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly fingerprint: string;
  readonly resolution: TaskMonitorHumanDecisionResolution;
  readonly providerDecision: PermissionDecision;
  readonly decidedAt: string;
  readonly human: TaskMonitorHumanDecisionEvidence;
}

/** A request the monitor still held reached its due time, so it goes to a person. */
export interface VerifiedTaskMonitorPermissionDeadlineInput extends AddressedTaskMonitorInput {
  readonly source: 'PERMISSION_DEADLINE_REACHED';
  readonly taskMonitorId: string;
  readonly interventionId: string;
  readonly providerActionId: string;
  readonly reason: string;
  readonly escalatedAt: string;
}

/** What a monitor agent decision answers: a pending coordination or a pending permission request. */
export type TaskMonitorAgentAnswer =
  | { readonly kind: 'SUPERVISION'; readonly correlationId: string }
  | { readonly kind: 'PERMISSION'; readonly interventionId: string; readonly fingerprint: string };

/** One decision the monitor agent sent through its tool, addressed to its monitor. */
export interface VerifiedTaskMonitorAgentEventInput extends AddressedTaskMonitorInput {
  readonly source: 'AGENT_EVENT';
  readonly decidedAt?: string;
  readonly coordinatorRunId?: string;
  readonly coordinatorProviderSessionId?: string | null | undefined;
  readonly taskMonitorId: string;
  readonly coordinatorAttemptId: string;
  readonly answer: TaskMonitorAgentAnswer;
  readonly decision: LocalTaskMonitorCoordinatorDecision;
}

/**
 * Maps an agent decision to its typed event, or null when the decision does not answer what it
 * names: a permission ruling for a coordination, or a supervision decision for a permission request.
 */
export const taskMonitorAgentEventFromInput = (
  input: VerifiedTaskMonitorAgentEventInput,
): TaskMonitorAgentEvent | null => {
  const { answer, decision } = input;
  if (answer.kind === 'PERMISSION') {
    if (!isTaskMonitorPermissionDecision(decision)) {
      return null;
    }

    return {
      type: 'AGENT_PERMISSION_DECISION',
      taskMonitorId: input.taskMonitorId,
      interventionId: answer.interventionId,
      fingerprint: answer.fingerprint,
      ...(input.decidedAt ? { decidedAt: input.decidedAt } : {}),
      coordinatorAttemptId: input.coordinatorAttemptId,
      decision,
    };
  }
  if (isTaskMonitorPermissionDecision(decision)) {
    return null;
  }

  return {
    type: 'AGENT_SUPERVISION_DECISION',
    taskMonitorId: input.taskMonitorId,
    correlationId: answer.correlationId,
    ...(input.coordinatorRunId ? { coordinatorRunId: input.coordinatorRunId } : {}),
    ...(input.coordinatorProviderSessionId !== undefined
      ? { coordinatorProviderSessionId: input.coordinatorProviderSessionId }
      : {}),
    coordinatorAttemptId: input.coordinatorAttemptId,
    decision,
  };
};

/** The usage-limit wait owner asks the machine to republish its state or to pause. */
export interface VerifiedTaskMonitorUsageLimitWaitInput extends AddressedTaskMonitorInput {
  readonly source: 'USAGE_LIMIT_WAIT';
  readonly taskMonitorId: string;
  readonly change: 'CHANGED' | 'PAUSE';
}

interface VerifiedTaskMonitorConversationInput extends AddressedTaskMonitorInput {
  readonly source: 'CONVERSATION_MESSAGE';
  readonly taskMonitorId: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly conversationId: string;
  readonly messageId: string;
}

export type VerifiedTaskMonitorInput =
  | MonitorCommandBody
  | VerifiedTaskMonitorProviderInterventionInput
  | VerifiedTaskMonitorExecutionTurnReleasedInput
  | VerifiedTaskMonitorLaunchFailureInput
  | VerifiedTaskMonitorHumanDecisionInput
  | VerifiedTaskMonitorPermissionDeadlineInput
  | VerifiedTaskMonitorConversationInput
  | VerifiedTaskMonitorUsageLimitWaitInput
  | VerifiedTaskMonitorAgentEventInput;

export const taskMonitorEventFromVerifiedInput = (
  input: Exclude<VerifiedTaskMonitorInput, MonitorCommandBody | VerifiedTaskMonitorAgentEventInput>,
):
  | TaskMonitorExactActionRequiredEvent
  | TaskMonitorRunSettledEvent
  | TaskMonitorLaunchFailureReportedEvent
  | TaskMonitorHumanDecisionEvent
  | TaskMonitorPermissionEscalatedEvent
  | TaskMonitorConversationMessageReceivedEvent
  | TaskMonitorUsageLimitWaitChangedEvent
  | TaskMonitorUsageLimitPauseEvent => {
  switch (input.source) {
    case 'PROVIDER_INTERVENTION':
      return {
        type: 'EXACT_ACTION_REQUIRED',
        taskMonitorId: input.taskMonitorId,
        interventionId: input.interventionId,
        providerActionId: input.providerActionId,
        providerSessionId: input.providerSessionId,
        runId: input.runId,
        agentSessionId: input.agentSessionId,
        action: input.action,
        target: input.target,
        fingerprint: input.fingerprint,
        createdAt: input.createdAt,
        expiresAt: input.expiresAt,
        userRequired: input.userRequired ?? false,
        ...(input.requestKind ? { requestKind: input.requestKind } : {}),
      };
    case 'EXECUTION_TURN_RELEASED':
      return {
        type: 'RUN_SETTLED',
        taskMonitorId: input.taskMonitorId,
        runId: input.runId,
        agentSessionId: input.agentSessionId,
        settledAt: input.settledAt,
        outcome: input.terminalOutcome === 'ABORTED' ? 'CANCELLED' : input.terminalOutcome,
        turnId: input.turnId,
        promptType: input.phase === 'REVIEW' ? 'code_review' : 'implementation',
        terminalOutcome: input.terminalOutcome,
        ...(input.failureReason ? { failureReason: input.failureReason } : {}),
        completedAssistantMessageId: input.completedAssistantMessageId,
        reports: input.reports,
      };
    case 'LAUNCH_FAILURE':
      return {
        type: 'LAUNCH_FAILURE_REPORTED',
        taskMonitorId: input.taskMonitorId,
        taskId: input.taskId,
        cursor: input.cursor,
        agentSessionId: input.agentSessionId,
        conversationId: input.conversationId,
        failure: input.failure,
      };
    case 'HUMAN_DECISION':
      return {
        type: 'HUMAN_DECISION',
        taskMonitorId: input.taskMonitorId,
        interventionId: input.interventionId,
        providerActionId: input.providerActionId,
        runId: input.runId,
        agentSessionId: input.agentSessionId,
        fingerprint: input.fingerprint,
        resolution: input.resolution,
        providerDecision: input.providerDecision,
        decidedAt: input.decidedAt,
        human: input.human,
      };
    case 'PERMISSION_DEADLINE_REACHED':
      return {
        type: 'MONITOR_PERMISSION_ESCALATED',
        taskMonitorId: input.taskMonitorId,
        interventionId: input.interventionId,
        providerActionId: input.providerActionId,
        reason: input.reason,
        escalatedAt: input.escalatedAt,
      };
    case 'CONVERSATION_MESSAGE':
      return {
        type: 'CONVERSATION_MESSAGE_RECEIVED',
        taskMonitorId: input.taskMonitorId,
        messageId: input.messageId,
        organizationId: input.organizationId,
        projectId: input.projectId,
        conversationId: input.conversationId,
      };
    case 'USAGE_LIMIT_WAIT':
      return {
        type: input.change === 'PAUSE' ? 'USAGE_LIMIT_PAUSE' : 'USAGE_LIMIT_WAIT_CHANGED',
        taskMonitorId: input.taskMonitorId,
      };
  }
};

export type TaskMonitorMachineEffectOutcome = Exclude<
  TaskMonitorMachineEvent,
  | TaskMonitorAgentSupervisionDecisionEvent
  | TaskMonitorAgentPermissionDecisionEvent
  | TaskMonitorStartEvent
  | TaskMonitorContinueEvent
  | TaskMonitorRetryFailedNodeEvent
  | TaskMonitorMarkNodeFailedEvent
  | TaskMonitorPauseEvent
  | TaskMonitorResumeEvent
  | TaskMonitorGuidanceChangedEvent
  | TaskMonitorStopEvent
  | TaskMonitorJudgmentResolvedEvent
  | TaskMonitorHumanDecisionEvent
  | TaskMonitorExactActionRequiredEvent
  | TaskMonitorRunSettledEvent
  | TaskMonitorLaunchFailureReportedEvent
  | TaskMonitorConversationMessageReceivedEvent
  | TaskMonitorUsageLimitWaitChangedEvent
  | TaskMonitorUsageLimitPauseEvent
>;

export type { TaskMonitorMachineEffect } from './effects';

/**
 * Who may send each machine event, beside the event definitions so a new event cannot be added
 * without one. The monitor agent's tool offers only agent events; user events are signed user
 * commands; runtime events are effect outcomes and verified provider inputs no caller sends.
 */
export const taskMonitorEventActors = {
  COORDINATOR_TURN_ENDED: 'runtime',
  AGENT_SUPERVISION_DECISION: 'agent',
  AGENT_PERMISSION_DECISION: 'agent',
  START: 'user',
  CONTINUE: 'user',
  RETRY_FAILED_NODE: 'user',
  MARK_NODE_FAILED: 'user',
  PAUSE: 'user',
  RESUME: 'user',
  GUIDANCE_CHANGED: 'user',
  STOP: 'user',
  JUDGMENT_RESOLVED: 'user',
  HUMAN_DECISION: 'user',
  CONVERSATION_MESSAGE_RECEIVED: 'runtime',
  CONVERSATION_TURN_STARTED: 'runtime',
  CONVERSATION_RESPONSE_PERSISTED: 'runtime',
  CONVERSATION_DELIVERY_FAILED: 'runtime',
  EXACT_ACTION_REQUIRED: 'runtime',
  MONITOR_PERMISSION_DECIDED: 'runtime',
  MONITOR_PERMISSION_ESCALATED: 'runtime',
  PERMISSION_DECISION_RECORDED: 'runtime',
  PERMISSION_DEADLINE_ARMED: 'runtime',
  PERMISSION_DECISION_RECORD_FAILED: 'runtime',
  INTERVENTION_PROJECTED: 'runtime',
  INTERVENTION_PROJECTION_FAILED: 'runtime',
  DECISION_APPLIED: 'runtime',
  DECISION_APPLICATION_STALE: 'runtime',
  DECISION_APPLICATION_FAILED: 'runtime',
  DECISION_APPLICATION_CANCELLED: 'runtime',
  DECISION_APPLICATION_UNCERTAIN: 'runtime',
  RUN_SETTLED: 'runtime',
  TASK_MONITOR_CONTROL_STATUS_PROJECTED: 'runtime',
  TASK_MONITOR_CONTROL_STATUS_PROJECTION_FAILED: 'runtime',
  TASK_MONITOR_CONTROL_STATUS_PROJECTION_CANCELLED: 'runtime',
  TASK_MONITOR_CONTROL_STATUS_PROJECTION_UNCERTAIN: 'runtime',
  SUPERVISION_CONTINUES_OBSERVING: 'runtime',
  REVIEW_REQUEST_COMMITTED: 'runtime',
  REVIEW_REQUEST_ACCEPTED: 'runtime',
  REVIEW_REQUEST_FAILED: 'runtime',
  COORDINATION_CONTINUES: 'runtime',
  LAUNCH_JUDGMENT_REQUIRED: 'runtime',
  COORDINATOR_CORRECTION_DEFERRED: 'runtime',
  COORDINATOR_DECISION_INVALID: 'runtime',
  OUTCOME_JUDGMENT_PROJECTED: 'runtime',
  OUTCOME_JUDGMENT_PROJECTION_FAILED: 'runtime',
  OUTCOME_JUDGMENT_REQUIRED: 'runtime',
  SUPERVISION_FAILED: 'runtime',
  SUPERVISION_HALTED: 'runtime',
  SUPERVISION_COMPLETED: 'runtime',
  MONITOR_LOADED: 'runtime',
  MONITOR_LOAD_FAILED: 'runtime',
  WORK_SELECTED: 'runtime',
  WORK_EXHAUSTED: 'runtime',
  COORDINATION_FAILED: 'runtime',
  LAUNCH_VALIDATED: 'runtime',
  LAUNCH_VALIDATION_FAILED: 'runtime',
  LAUNCH_VALIDATION_UNCERTAIN: 'runtime',
  LAUNCH_FAILURE_REPORTED: 'runtime',
  AGENT_SESSION_CREATED: 'runtime',
  CONVERSATION_CREATED: 'runtime',
  RUN_STARTED: 'runtime',
  TASK_MONITOR_LAUNCH_PERSISTED: 'runtime',
  LAUNCH_RETRY_ADMITTED: 'runtime',
  LAUNCH_RETRY_REJECTED: 'runtime',
  TASK_MONITOR_LAUNCH_PERSISTENCE_FAILED: 'runtime',
  TASK_MONITOR_STOP_SUCCEEDED: 'runtime',
  TASK_MONITOR_STOP_FAILED: 'runtime',
  TASK_MONITOR_STOP_CANCELLED: 'runtime',
  TASK_MONITOR_STOP_UNCERTAIN: 'runtime',
  LAUNCH_OPERATION_FAILED: 'runtime',
  LAUNCH_OPERATION_CANCELLED: 'runtime',
  LAUNCH_OPERATION_UNCERTAIN: 'runtime',
  LAUNCH_RECOVERY_PROJECTED: 'runtime',
  LAUNCH_RECOVERY_PROJECTION_FAILED: 'runtime',
  OPERATION_FOUND: 'runtime',
  OPERATION_ABSENT: 'runtime',
  RECONCILIATION_FAILED: 'runtime',
  TASK_STARTED_PROJECTED: 'runtime',
  TASK_STARTED_PROJECTION_FAILED: 'runtime',
  USAGE_LIMIT_WAIT_CHANGED: 'runtime',
  USAGE_LIMIT_PAUSE: 'runtime',
} as const satisfies Record<TaskMonitorMachineEvent['type'], LocalTaskMonitorEventActor>;

export type TaskMonitorEventType = TaskMonitorMachineEvent['type'];
