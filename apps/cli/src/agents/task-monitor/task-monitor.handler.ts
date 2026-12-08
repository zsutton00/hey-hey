import type { AssistantCompleteEvent } from '../../run/types';
import { SessionRole, LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import type { AgenticSession } from '../../session/types';
import type {
  CompletionValidationFailure,
  CompletionValidationResult,
  OnCompleteContext,
  OnCompleteDeps,
  OnInvalidCompletionContext,
  PrepareResult,
  PromptTypeHandler,
  PromptTypeHandlerDeps,
} from '../prompt-type-handler';
import type { SubmissionToolDeclaration } from '../submission-tools/types';
import type { UpdateMessageDto } from '../../shared/api/index';
import {
  loadTaskMonitorCanonicalEvidence,
  type TaskMonitorCanonicalEvidence,
} from './task-monitor-evidence';
import { parseTaskMonitorCoordinationLocalState } from './task-monitor-coordination';
import { buildTaskMonitorPermissionPrompt, buildTaskMonitorPrompt } from './task-monitor-prompt';
import { buildTaskMonitorConversationPrompt } from './task-monitor-conversation-prompt';
import { MONITOR_EVENT_TOOL_NAME, type TaskMonitorEventTool } from './monitor-event-tool';
import type { TaskMonitorDecisionStore } from './task-monitor-decision-store';
import {
  isConversationInput,
  type TaskMonitorDecisionPromptInput,
  type TaskMonitorPromptInput,
} from './task-monitor-turn-payload';

/** The prepared payload also names the coordinator Run, so completion checks can find its decision. */
type PreparedTaskMonitorDecisionInput = TaskMonitorDecisionPromptInput & {
  _coordinatorRunId?: string;
};

const NO_MONITOR_EVENT: CompletionValidationFailure = {
  code: 'NO_MONITOR_EVENT',
  message: `The turn ended without an accepted decision. Call ${MONITOR_EVENT_TOOL_NAME} with {"operation":"LIST"} to see what the monitor accepts now, then send exactly one decision with {"operation":"SEND","event":{...}} and end your turn.`,
  issues: [`/event no decision was accepted through ${MONITOR_EVENT_TOOL_NAME}`],
};

const publishInvalidDecision = (
  runId: string,
  deps: OnCompleteDeps,
  failure: CompletionValidationFailure,
  attemptId?: string,
): void => {
  deps.logger.warn('task_monitor.coordinator.decision.rejected', {
    runId,
    code: failure.code,
    message: failure.message,
    issues: failure.issues,
  });
  deps.taskMonitorDecisionStore.publish(
    runId,
    {
      status: 'INVALID',
      reason: failure.message,
      failure: {
        code: failure.code ?? 'INVALID_DECISION',
        message: failure.message,
        issues: [...(failure.issues ?? [])],
      },
    },
    attemptId,
  );
};

const REQUEST_CLOSED_RESPONSE =
  'This request is no longer waiting for the Task Monitor, so no decision was applied.';

/**
 * The Task Monitor coordinator. It decides through its one tool, `monitor_event`; a turn is decided
 * when the machine admitted one event for the turn's coordinator attempt.
 */
export class TaskMonitorHandler implements PromptTypeHandler<TaskMonitorPromptInput> {
  public readonly id = 'task-monitor-coordinator';
  public readonly sessionRole = SessionRole.Review;
  public readonly promptType = LocalPromptType.TaskMonitor;
  public readonly service = 'optional' as const;
  public readonly launchEntity = 'required' as const;
  public readonly implementationReadiness = 'none' as const;
  public readonly allowsEmptyUserMessage = true;
  public readonly runnerKind = 'provider_session' as const;
  public readonly providerSessionCountsForContext = true;
  public readonly reports: readonly [] = [];
  public readonly mcpToolUseCase = 'task_monitor' as const;
  public readonly readOnlyFilesystem = true;
  public readonly builtinTools: readonly string[] = [];
  public readonly omitServiceContextNote = true;
  public readonly submissionTools: SubmissionToolDeclaration[];
  private readonly eventTool: TaskMonitorEventTool;

  public constructor(
    eventTool: TaskMonitorEventTool,
    private readonly decisionStore: TaskMonitorDecisionStore,
  ) {
    this.submissionTools = [eventTool];
    this.eventTool = eventTool;
  }

  public async prepare(
    run: AgenticSession,
    payload: TaskMonitorPromptInput,
    deps: PromptTypeHandlerDeps,
  ): Promise<PrepareResult<TaskMonitorPromptInput>> {
    if (isConversationInput(payload)) {
      deps.logger.info('task_monitor.coordinator.conversation.prepared', {
        runId: run.agentic_session_id,
        taskMonitorId: payload.taskMonitorId,
        conversationId: payload.conversationId,
        sourceMessageId: payload.sourceMessageId,
      });
      return { payload };
    }
    const { organizationId, projectId } = run.contextMetadata ?? {};
    if (!organizationId || !projectId) {
      deps.logger.error('task_monitor.coordinator.evidence.context_missing', {
        runId: run.agentic_session_id,
        hasOrganizationId: Boolean(organizationId),
        hasProjectId: Boolean(projectId),
      });
      throw new Error('Task Monitor coordinator requires organization and project context.');
    }

    const persistedCoordination = run.sessionContext?.['taskMonitorCoordination'];
    const coordination = parseTaskMonitorCoordinationLocalState(persistedCoordination);
    if (
      persistedCoordination !== undefined &&
      persistedCoordination !== null &&
      coordination === null
    ) {
      throw new Error('Task Monitor coordination state is malformed or unsupported.');
    }
    const hasSettledTurn = payload.settledTurn !== undefined;
    if (payload.cause === 'CONTINUE') {
      if (!payload.settledTurn || payload.settledTurn.turnId !== payload.correlationId) {
        deps.logger.error('task_monitor.coordinator.evidence.turn_correlation_invalid', {
          runId: run.agentic_session_id,
          monitorId: payload.monitorId,
          correlationId: payload.correlationId,
          settledTurnId: payload.settledTurn?.turnId,
        });
        throw new Error('Task Monitor continuation requires matching settled Turn evidence.');
      }
    }
    if (
      payload.cause === 'JUDGMENT_RESOLVED' &&
      !hasSettledTurn &&
      !coordination?.activeRunAgentSessionId
    ) {
      throw new Error('Task Monitor coordination judgment requires an active Agent Session.');
    }
    if (payload.cause === 'PERMISSION_REQUEST' && !payload.monitoredPermissionRequest) {
      throw new Error('Task Monitor permission decision requires the pending permission request.');
    }
    if (
      payload.cause === 'RESUME' ||
      payload.cause === 'START' ||
      payload.cause === 'CONTINUE' ||
      payload.cause === 'PERMISSION_REQUEST' ||
      payload.cause === 'JUDGMENT_RESOLVED'
    ) {
      deps.taskMonitorDecisionStore.bind(
        run.agentic_session_id,
        payload.correlationId,
        ...(payload.coordinatorAttemptId ? [payload.coordinatorAttemptId] : []),
      );
    }

    let accessToken: string;
    try {
      accessToken = await deps.auth.getAccessToken();
    } catch (error) {
      deps.logger.error('task_monitor.coordinator.evidence.auth_failed', {
        runId: run.agentic_session_id,
        monitorId: payload.monitorId,
        error,
      });
      throw error;
    }
    deps.logger.info('task_monitor.coordinator.evidence.load_started', {
      runId: run.agentic_session_id,
      monitorId: payload.monitorId,
    });
    let evidence: TaskMonitorCanonicalEvidence;
    try {
      evidence = await loadTaskMonitorCanonicalEvidence(deps, {
        organizationId,
        projectId,
        monitorId: payload.monitorId,
        accessToken,
        ...(payload.settledTurn ? { settledTurn: payload.settledTurn } : {}),
        ...(coordination ? { coordination } : {}),
        onSavedFollowUps: (followUps) =>
          this.eventTool.publishFollowUpActivity(
            {
              organizationId,
              projectId,
              conversationId: run.conversationId,
              monitorId: payload.monitorId,
              logger: deps.logger,
            },
            followUps,
          ),
      });
    } catch (error) {
      deps.logger.error('task_monitor.coordinator.evidence.load_failed', {
        runId: run.agentic_session_id,
        monitorId: payload.monitorId,
        cause: payload.cause,
        correlationId: payload.correlationId,
        error,
      });
      throw error;
    }
    deps.logger.info('task_monitor.coordinator.evidence.load_completed', {
      runId: run.agentic_session_id,
      monitorId: payload.monitorId,
      remainingTaskCount: evidence.remainingWork.length,
      reportCount: evidence.reports.length,
      turnId: evidence.releasedTurn?.turnId,
      hasCompletedAssistantMessage: evidence.releasedTurn?.completedAssistantMessage != null,
      selectedSessionStatus: evidence.selectedSession?.status,
      serviceIds: evidence.selectedSession?.serviceIds,
      launchServiceId: evidence.selectedSession?.launchServiceId,
    });
    const prepared: PreparedTaskMonitorDecisionInput = {
      ...payload,
      _canonicalEvidence: evidence,
      _coordinatorRunId: run.agentic_session_id,
    };
    return { payload: prepared };
  }

  public buildPrompt(payload: TaskMonitorPromptInput): string {
    if (isConversationInput(payload)) return buildTaskMonitorConversationPrompt(payload);
    const {
      _canonicalEvidence: evidence,
      _coordinatorRunId: _runId,
      ...trigger
    } = payload as PreparedTaskMonitorDecisionInput;
    if (!evidence) {
      throw new Error(
        'Task Monitor coordinator prompt requires freshly loaded canonical evidence.',
      );
    }
    if (trigger.cause === 'PERMISSION_REQUEST') {
      return buildTaskMonitorPermissionPrompt(trigger, evidence);
    }
    return buildTaskMonitorPrompt(trigger, evidence);
  }

  public buildStartingMessage(): string {
    return 'Reviewing canonical Task Monitor evidence...';
  }

  public validateCompletion(
    _event: AssistantCompleteEvent,
    payload?: unknown,
  ): CompletionValidationResult {
    const input = payload as PreparedTaskMonitorDecisionInput | TaskMonitorPromptInput | undefined;
    if (input === undefined || isConversationInput(input)) return { ok: true };

    return this.owesDecision(input) ? { ok: false, error: NO_MONITOR_EVENT } : { ok: true };
  }

  public transformCompletionOutput(
    event: AssistantCompleteEvent,
    payload?: unknown,
  ): UpdateMessageDto | null {
    const input = payload as PreparedTaskMonitorDecisionInput | TaskMonitorPromptInput | undefined;
    let response = event.summary;
    if (input !== undefined && !isConversationInput(input)) {
      if (this.owesDecision(input)) return null;
      response = this.isRequestClosed(input)
        ? REQUEST_CLOSED_RESPONSE
        : 'Applying the Task Monitor decision through canonical owners.';
    }

    return {
      data: {
        type: 'AGENT',
        response,
        detectedIntent: 'agent_response',
        intentConfidence: 1,
      },
    };
  }

  public async onInvalidCompletion(
    event: AssistantCompleteEvent,
    ctx: OnInvalidCompletionContext,
    deps: OnCompleteDeps,
    failure: CompletionValidationFailure,
  ): Promise<void> {
    if (isConversationInput(ctx.payload as TaskMonitorPromptInput)) return;
    const attemptId = (ctx.payload as TaskMonitorDecisionPromptInput | undefined)
      ?.coordinatorAttemptId;
    if (attemptId && !deps.taskMonitorDecisionStore.isCurrentAttempt(ctx.runId, attemptId)) return;
    if (attemptId)
      await deps.runStore.updateRunSessionContext(ctx.runId, {
        taskMonitorCoordinatorReceipt: {
          attemptId,
          failure: {
            code: failure.code ?? 'INVALID_DECISION',
            message: failure.message,
            issues: [...(failure.issues ?? [])],
          },
          finalMessage: event.summary,
        },
      });
    publishInvalidDecision(ctx.runId, deps, failure, attemptId);
  }

  public async onComplete(
    _event: AssistantCompleteEvent,
    ctx: OnCompleteContext,
    deps: OnCompleteDeps,
  ): Promise<void> {
    if (isConversationInput(ctx.payload as TaskMonitorPromptInput)) return;
    // The tool already handed the admitted decision to the waiting supervision effect.
    deps.logger.debug('task_monitor.coordinator.turn.completed', {
      runId: ctx.runId,
      coordinatorAttemptId: (ctx.payload as TaskMonitorDecisionPromptInput | undefined)
        ?.coordinatorAttemptId,
    });
  }

  /**
   * A turn owes a decision until the machine admits its event or stops asking for one. A turn
   * whose attempt is no longer current answers nothing anymore, so it owes nothing either.
   */
  private owesDecision(input: PreparedTaskMonitorDecisionInput): boolean {
    const runId = input._coordinatorRunId;
    const attemptId = input.coordinatorAttemptId;
    if (!runId || !attemptId || !this.decisionStore.isCurrentAttempt(runId, attemptId)) {
      return false;
    }

    return (
      !this.decisionStore.hasAccepted(runId, attemptId) &&
      !this.decisionStore.isRequestClosed(runId, attemptId)
    );
  }

  /** Closed with nothing accepted; an accepted decision also closes its request. */
  private isRequestClosed(input: PreparedTaskMonitorDecisionInput): boolean {
    const runId = input._coordinatorRunId;
    const attemptId = input.coordinatorAttemptId;
    if (!runId || !attemptId) return false;

    return (
      !this.decisionStore.hasAccepted(runId, attemptId) &&
      this.decisionStore.isRequestClosed(runId, attemptId)
    );
  }
}
