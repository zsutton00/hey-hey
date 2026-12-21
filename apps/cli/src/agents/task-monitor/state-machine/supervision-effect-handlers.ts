import { matchesAppliedDecisionStatus } from '../task-monitor-coordination';
import { z } from 'zod';
import {
  AgentSessionStatus,
  MachineEffectHttpMethod,
  TaskMonitorReviewMode,
  WorkStatus,
  type UpdateAgentSessionDto,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorLaunchConfig,
  type TaskMonitorTerminalSupervisionPolicy,
} from '@hey-hey/contracts/api/models';
import {
  LocalPromptType,
  type LocalTaskMonitorCoordinatorDecision,
  type TaskMonitorCoordinatorValidationFailure,
} from '@hey-hey/contracts/agent-bridge';
import { buildCodeReviewRequest } from '../../review-subagent/review-request';
import { reviewRuntimeCatalogIssue, reviewTurnRuntime } from '../coordinator-runtime';
import {
  describeSettledWithoutDecision,
  type TaskMonitorDecisionStore,
} from '../task-monitor-decision-store';
import {
  toTaskMonitorReviewLifecycleMessage,
  toTaskMonitorSupervisionMessage,
  type TaskMonitorReviewLifecycle,
} from '../task-monitor-decision-message';
import {
  followUpCoverage,
  unsavedFollowUpRefusal,
  type TaskMonitorFollowUpCoverage,
} from '../task-monitor-follow-up';
import { MachineEffectProofSigner } from '../../../auth/machine-effect-proof';
import type { RunStore } from '../../../run-store';
import type { RunRegistry } from '../../../run/run-registry';
import type { MessagePoster } from '../../../run/message-poster';
import type { KeyPairStore } from '../../../credentials';
import type { LocalAgentService } from '../../../server/local-agent-service';
import type { ServerLogger } from '../../../server/logger';
import type { AgentSessionReader } from '../../../server/monitors/agent-session-reader';
import { TaskMonitorCoordinatorRunner } from '../../../server/monitors/runner';
import type { PlatformAuth, PlatformAuthContext } from '../../../server/platform-auth-context';
import {
  TaskMonitorStartRuntime,
  type TaskMonitorStartMonitor,
} from '../../../server/task-monitor-start';
import type {
  EffectExecutionIdentity,
  EffectHandler,
  EffectSettlement,
} from '../../../state-machine';
import type {
  DeliverTaskMonitorReviewEffect,
  EvaluateTaskMonitorSettledRunEffect,
  ApplyTaskMonitorSupervisionDecisionEffect,
} from './effects';
import type { TaskMonitorMachineEffectOutcome } from './events';
import { toExecutionPlan } from './monitor-effect-handlers';
import type { TaskMonitorKind } from '../kinds/task-monitor-kind';

const guidanceEffectResponseSchema = z
  .object({ data: z.object({ messageId: z.string().uuid() }).passthrough() })
  .passthrough();

export interface TaskMonitorSettledRunEvaluationEffectHandlerDependencies {
  readonly apiBaseUrl: string;
  readonly fetchImpl: typeof fetch;
  readonly authContext: PlatformAuthContext;
  readonly agentSessionReader: AgentSessionReader;
  readonly agentService: LocalAgentService;
  readonly runStore: RunStore;
  readonly messagePoster: MessagePoster;
  readonly keyPairStore: KeyPairStore;
  readonly decisionStore: TaskMonitorDecisionStore;
  readonly taskMonitorStartRuntime: TaskMonitorStartRuntime;
  readonly logger: ServerLogger;
  readonly coordinatorRunner: TaskMonitorCoordinatorRunner;
  /** Finds the selected coding session's Run, to show its Tests card once the work is accepted. */
  readonly runRegistry: RunRegistry;
}

interface TaskMonitorCoordinationDecisionEffect {
  readonly type: 'TASK_MONITOR_COORDINATION_DECISION';
  readonly taskMonitorId: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly kindKey: string | null;
  readonly authorityCommandId?: string | undefined;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly promptType: string | null;
  readonly terminalOutcome: 'COMPLETED' | 'FAILED' | 'ABORTED' | null;
  readonly reviewRequestId: string | null;
}

type TaskMonitorSupervisionEffect =
  | EvaluateTaskMonitorSettledRunEffect
  | TaskMonitorCoordinationDecisionEffect;

/** Owns the canonical provider and platform calls made by settled-Run supervision. */
class TaskMonitorSupervisionOwners {
  private readonly baseUrl: string;

  public constructor(
    private readonly dependencies: TaskMonitorSettledRunEvaluationEffectHandlerDependencies,
  ) {
    this.baseUrl = dependencies.apiBaseUrl.replace(/\/$/u, '');
  }

  /** The kind the monitor recorded, resolved from its project's effective definition. */
  public kindFor(effect: TaskMonitorSupervisionEffect): Promise<TaskMonitorKind> {
    return this.dependencies.taskMonitorStartRuntime.kindFor({
      organizationId: effect.organizationId,
      projectId: effect.projectId,
      taskMonitorId: effect.taskMonitorId,
      kindKey: effect.kindKey,
    });
  }

  public async completeAgentSession(auth: PlatformAuth, agentSessionId: string): Promise<void> {
    const machineId = await this.dependencies.keyPairStore.loadCurrentMachineId();
    if (!machineId) {
      throw new Error('Cannot complete the Agent Session without the current machine identity.');
    }
    const update = {
      machineId,
      status: AgentSessionStatus.Completed,
    } satisfies UpdateAgentSessionDto;
    await this.patch(auth, `/agent-sessions/${encodeURIComponent(agentSessionId)}`, update);
  }

  public async requestReview(effect: DeliverTaskMonitorReviewEffect): Promise<void> {
    const runtime = effect.reviewRuntime ? reviewTurnRuntime(effect.reviewRuntime) : undefined;
    // The Review prompt acts on this sentence: it leaves only checks the run cannot perform to the user.
    const request = `${effect.rationale}\n\nA Task Monitor requested this Review.`;
    await this.dependencies.agentService.sendSystemMessage(
      effect.agentSessionId,
      buildCodeReviewRequest(request, undefined, runtime),
    );
  }

  public async publishReviewLifecycle(
    auth: PlatformAuth,
    coordinatorRunId: string,
    lifecycle: TaskMonitorReviewLifecycle,
  ): Promise<void> {
    const run = await this.dependencies.runStore.getRun(coordinatorRunId);
    if (!run) throw new Error('Task Monitor coordinator Run is unavailable for publication.');
    await this.dependencies.messagePoster.createOutOfBand({
      organizationId: auth.organizationId,
      projectId: auth.projectId,
      conversationId: run.conversationId,
      dto: toTaskMonitorReviewLifecycleMessage(auth.projectId, lifecycle),
      stamp: {
        providerSessionId: run.provider_session_id ?? null,
        promptHandler: LocalPromptType.TaskMonitor,
      },
    });
  }

  public async sendGuidance(
    auth: PlatformAuth,
    effect: Pick<
      TaskMonitorSupervisionEffect,
      'taskMonitorId' | 'agentSessionId' | 'authorityCommandId'
    >,
    conversationId: string,
    guidance: string,
    effectId: string,
  ): Promise<string> {
    const machineId = await this.dependencies.keyPairStore.loadCurrentMachineId();
    if (!machineId) {
      throw new Error('Task Monitor guidance requires the current paired machine.');
    }
    if (!effect.authorityCommandId) {
      throw new Error('Task Monitor guidance is missing its admitted START command identity.');
    }
    const route =
      `/organizations/${encodeURIComponent(auth.organizationId)}` +
      `/projects/${encodeURIComponent(auth.projectId)}` +
      `/machines/${encodeURIComponent(machineId)}` +
      `/task-monitors/${encodeURIComponent(effect.taskMonitorId)}` +
      `/commands/${encodeURIComponent(effect.authorityCommandId)}` +
      `/agent-sessions/${encodeURIComponent(effect.agentSessionId)}` +
      `/conversations/${encodeURIComponent(conversationId)}/guidance-effects`;
    const payload = { guidance } as const;
    const signed = await new MachineEffectProofSigner(this.dependencies.keyPairStore).sign({
      operationId: 'submitTaskMonitorGuidanceEffect',
      method: MachineEffectHttpMethod.Post,
      path: new URL(`${this.baseUrl}${route}`).pathname,
      payload,
      organizationId: auth.organizationId,
      effectId,
    });
    const response = await this.dependencies.fetchImpl(`${this.baseUrl}${route}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${signed.machineCredential}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...payload, proof: signed.proof }),
    });
    if (!response.ok) {
      throw new Error(
        `Task Monitor guidance effect failed with status ${String(response.status)}.`,
      );
    }
    const responseBody: unknown = await response.json();
    return guidanceEffectResponseSchema.parse(responseBody).data.messageId;
  }

  public async publishDecision(
    auth: PlatformAuth,
    coordinatorRunId: string,
    decision: LocalTaskMonitorCoordinatorDecision,
    effectId: string,
    providerSessionId: string | null | undefined,
  ): Promise<string> {
    const run = await this.dependencies.runStore.getRun(coordinatorRunId);
    if (!run) throw new Error('Task Monitor coordinator Run is unavailable for publication.');
    return this.dependencies.messagePoster.createOutOfBand({
      organizationId: auth.organizationId,
      projectId: auth.projectId,
      conversationId: run.conversationId,
      dto: {
        ...toTaskMonitorSupervisionMessage(auth.projectId, decision),
        idempotencyKey: `task-monitor-decision:${effectId}`,
      },
      stamp: {
        providerSessionId:
          providerSessionId === undefined ? (run.provider_session_id ?? null) : providerSessionId,
        promptHandler: LocalPromptType.TaskMonitor,
      },
    });
  }

  public async halt(
    effect: Pick<TaskMonitorSupervisionEffect, 'taskMonitorId' | 'agentSessionId'>,
    auth: PlatformAuth,
    failureContext: string,
  ): Promise<void> {
    await this.dependencies.taskMonitorStartRuntime.haltMonitor({
      monitorId: effect.taskMonitorId,
      organizationId: auth.organizationId,
      projectId: auth.projectId,
      failureContext,
    });
    const runId = this.dependencies.runStore.lookupByAgentSessionId(effect.agentSessionId);
    if (runId !== null) await this.dependencies.agentService.stopRun(runId);
  }

  private urlFor(auth: PlatformAuth, resourcePath: string): string {
    return (
      `${this.baseUrl}/organizations/${encodeURIComponent(auth.organizationId)}` +
      `/projects/${encodeURIComponent(auth.projectId)}${resourcePath}`
    );
  }

  private async patch(auth: PlatformAuth, resourcePath: string, body: object): Promise<void> {
    const response = await this.dependencies.fetchImpl(this.urlFor(auth, resourcePath), {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const responseBody = (await response.text()).slice(0, 500);
      throw new Error(
        `Task Monitor supervision mutation failed (${String(response.status)}): ${responseBody}`,
      );
    }
  }
}

/** Owns delivery and stable-identity recovery for one committed Review request. */
export class TaskMonitorReviewDeliveryEffectHandler implements EffectHandler<
  DeliverTaskMonitorReviewEffect,
  TaskMonitorMachineEffectOutcome
> {
  public readonly recovery = {
    strategy: 'reconcile' as const,
    reconcile: (effect: DeliverTaskMonitorReviewEffect) => this.reconcile(effect),
  };

  private readonly owners: TaskMonitorSupervisionOwners;

  public constructor(
    private readonly dependencies: TaskMonitorSettledRunEvaluationEffectHandlerDependencies,
  ) {
    this.owners = new TaskMonitorSupervisionOwners(dependencies);
  }

  public async execute(
    effect: DeliverTaskMonitorReviewEffect,
    execution: EffectExecutionIdentity,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    this.dependencies.logger.info('task_monitor.review_delivery.started', {
      taskMonitorId: effect.taskMonitorId,
      requestId: effect.requestId,
      agentSessionId: effect.agentSessionId,
      effectId: execution.effectId,
    });
    const auth = await this.requireAuth(effect);
    if (auth === null)
      return this.failed(effect, 'Review delivery owner scope is unavailable.', true);
    const runtimeIssue = await this.rejectInvalidRuntime(auth, effect);
    if (runtimeIssue) return runtimeIssue;
    try {
      const existing = await this.dependencies.runStore.getRun(effect.agentSessionId);
      if (existing?.promptType === LocalPromptType.CodeReview) {
        this.dependencies.logger.info('task_monitor.review_delivery.duplicate_prevented', {
          taskMonitorId: effect.taskMonitorId,
          requestId: effect.requestId,
        });
        await this.publish(auth, effect, 'AWAITING_REVIEW');
        return this.accepted(effect);
      }
      await this.publish(auth, effect, 'REQUESTING_REVIEW');
      this.logRuntime(effect);
      await this.owners.requestReview(effect);
      await this.publish(auth, effect, 'AWAITING_REVIEW');
      this.dependencies.logger.info('task_monitor.review_delivery.accepted', {
        taskMonitorId: effect.taskMonitorId,
        requestId: effect.requestId,
      });
      return this.accepted(effect);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Review request delivery failed.';
      this.dependencies.logger.error('task_monitor.review_delivery.failed', {
        taskMonitorId: effect.taskMonitorId,
        requestId: effect.requestId,
        reason,
      });
      await this.publishFailure(auth, effect, reason, false);
      return this.failed(effect, reason, false);
    }
  }

  private async reconcile(
    effect: DeliverTaskMonitorReviewEffect,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const auth = await this.requireAuth(effect);
    if (auth === null)
      return this.failed(effect, 'Review recovery owner scope is unavailable.', true);
    const recoveryContext =
      'A claimed Review request is being reconciled against the target coding session before retry.';
    await this.owners.publishReviewLifecycle(auth, effect.coordinatorRunId, {
      outcome: 'REVIEW_REQUEST_RECONCILING',
      requestId: effect.requestId,
      rationale: effect.rationale,
      recoveryContext,
    });
    const current = await this.dependencies.runStore.getRun(effect.agentSessionId);
    if (current?.promptType === LocalPromptType.CodeReview) {
      await this.publish(auth, effect, 'AWAITING_REVIEW');
      return this.accepted(effect);
    }
    if (current) {
      const runtimeIssue = await this.rejectInvalidRuntime(auth, effect);
      if (runtimeIssue) return runtimeIssue;
      try {
        this.logRuntime(effect);
        await this.owners.requestReview(effect);
        await this.publish(auth, effect, 'AWAITING_REVIEW');
        return this.accepted(effect);
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'Review request retry failed.';
        await this.publishFailure(auth, effect, reason, false);
        return this.failed(effect, reason, false);
      }
    }
    const reason = 'The claimed Review request cannot be reconciled to its target coding session.';
    await this.publishFailure(auth, effect, reason, true);
    return this.failed(effect, reason, true);
  }

  /**
   * Fails the Review request before anything is sent when its saved Review runtime is no
   * longer valid in this machine's Runtime Model Catalog.
   */
  private async rejectInvalidRuntime(
    auth: PlatformAuth,
    effect: DeliverTaskMonitorReviewEffect,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome> | null> {
    if (!effect.reviewRuntime) {
      return null;
    }

    const issue = reviewRuntimeCatalogIssue(effect.reviewRuntime);
    this.dependencies.logger.info('task_monitor.review_delivery.runtime_validated', {
      taskMonitorId: effect.taskMonitorId,
      requestId: effect.requestId,
      provider: effect.reviewRuntime.provider,
      model: effect.reviewRuntime.model,
      reasoningEffort: effect.reviewRuntime.reasoningEffort ?? null,
      fastMode: effect.reviewRuntime.fastMode ?? null,
      valid: issue === null,
      reason: issue,
    });
    if (issue === null) {
      return null;
    }

    await this.publishFailure(auth, effect, issue, false);
    return this.failed(effect, issue, false);
  }

  private logRuntime(effect: DeliverTaskMonitorReviewEffect): void {
    this.dependencies.logger.info('task_monitor.review_delivery.runtime', {
      taskMonitorId: effect.taskMonitorId,
      requestId: effect.requestId,
      agentSessionId: effect.agentSessionId,
      runtime: effect.reviewRuntime
        ? reviewTurnRuntime(effect.reviewRuntime)
        : 'none (task Agent Session runtime)',
    });
  }

  private async requireAuth(effect: DeliverTaskMonitorReviewEffect): Promise<PlatformAuth | null> {
    const auth = await this.dependencies.authContext.resolve(effect.projectId);
    return auth?.organizationId === effect.organizationId && auth.projectId === effect.projectId
      ? auth
      : null;
  }

  private publish(
    auth: PlatformAuth,
    effect: DeliverTaskMonitorReviewEffect,
    outcome: 'REQUESTING_REVIEW' | 'AWAITING_REVIEW',
  ): Promise<void> {
    return this.owners.publishReviewLifecycle(auth, effect.coordinatorRunId, {
      outcome,
      requestId: effect.requestId,
      rationale: effect.rationale,
    });
  }

  private async publishFailure(
    auth: PlatformAuth,
    effect: DeliverTaskMonitorReviewEffect,
    reason: string,
    ambiguous: boolean,
  ): Promise<void> {
    await this.owners.publishReviewLifecycle(
      auth,
      effect.coordinatorRunId,
      ambiguous
        ? {
            outcome: 'REVIEW_RECOVERY_JUDGMENT_REQUIRED',
            requestId: effect.requestId,
            rationale: effect.rationale,
            recoveryContext: reason,
          }
        : {
            outcome: 'REVIEW_REQUEST_FAILED',
            requestId: effect.requestId,
            rationale: effect.rationale,
            failureContext: reason,
          },
    );
  }

  private accepted(
    effect: DeliverTaskMonitorReviewEffect,
  ): EffectSettlement<TaskMonitorMachineEffectOutcome> {
    return {
      status: 'succeeded',
      outcome: {
        type: 'REVIEW_REQUEST_ACCEPTED',
        taskMonitorId: effect.taskMonitorId,
        runId: effect.runId,
        agentSessionId: effect.agentSessionId,
        requestId: effect.requestId,
      },
    };
  }

  private failed(
    effect: DeliverTaskMonitorReviewEffect,
    reason: string,
    ambiguous: boolean,
  ): EffectSettlement<TaskMonitorMachineEffectOutcome> {
    return {
      status: ambiguous ? 'uncertain' : 'failed',
      outcome: {
        type: 'REVIEW_REQUEST_FAILED',
        taskMonitorId: effect.taskMonitorId,
        runId: effect.runId,
        agentSessionId: effect.agentSessionId,
        requestId: effect.requestId,
        reason,
        ambiguous,
      },
    };
  }
}

const launchConfigFor = (
  entry: TaskMonitorExecutionDefinition['executionPlan'][number],
  worktree: TaskMonitorLaunchConfig['worktree'],
): TaskMonitorLaunchConfig => ({
  taskId: entry.taskId,
  ...(entry.launchConfiguration.method === undefined
    ? {}
    : { method: entry.launchConfiguration.method }),
  provider: entry.launchConfiguration.provider,
  model: entry.launchConfiguration.model,
  reasoningEffort: entry.launchConfiguration.reasoningEffort,
  ...(entry.launchConfiguration.fastMode === undefined
    ? {}
    : { fastMode: entry.launchConfiguration.fastMode }),
  ...(worktree ? { worktree } : {}),
});

const acceptsTaskUnderReviewPolicy = (
  mode: TaskMonitorReviewMode,
  effect: Pick<TaskMonitorSupervisionEffect, 'promptType' | 'terminalOutcome' | 'reviewRequestId'>,
): boolean =>
  mode === TaskMonitorReviewMode.AgentDecides ||
  (effect.reviewRequestId !== null &&
    effect.promptType === LocalPromptType.CodeReview &&
    effect.terminalOutcome === 'COMPLETED');

/**
 * Policy refusals of an admitted decision, checked before any owner applies it. They go
 * back to the agent as a bounded correction, so a refused decision never parks the monitor.
 */
export const supervisionPolicyRefusal = (
  mode: TaskMonitorReviewMode,
  effect: Pick<TaskMonitorSupervisionEffect, 'promptType' | 'terminalOutcome' | 'reviewRequestId'>,
  decision: LocalTaskMonitorCoordinatorDecision,
  savedFollowUps: readonly TaskMonitorFollowUpCoverage[],
): string | null => {
  if (
    decision.action === 'REQUEST_REVIEW' &&
    (effect.terminalOutcome !== 'COMPLETED' || effect.promptType === LocalPromptType.CodeReview)
  ) {
    return 'Review request does not match terminal supervision policy.';
  }
  if (decision.action === 'ACCEPT_TASK' && !acceptsTaskUnderReviewPolicy(mode, effect)) {
    return 'Task acceptance requires a successful Review bound to the current selected work.';
  }

  return unsavedFollowUpRefusal(decision, savedFollowUps, null);
};

/** The correction the agent receives when canonical evidence refuses its admitted decision. */
export const decisionRejectionFailure = (
  reason: string,
): TaskMonitorCoordinatorValidationFailure => ({
  code: 'DECISION_REJECTED',
  message: reason,
  issues: [`/event ${reason}`],
});

/** Executes one already-committed settled-Run evaluation and emits one typed result. */
export class TaskMonitorSettledRunEvaluationEffectHandler implements EffectHandler<
  EvaluateTaskMonitorSettledRunEffect,
  TaskMonitorMachineEffectOutcome
> {
  public readonly recovery = {
    strategy: 'reconcile' as const,
    reconcile: async (
      effect: EvaluateTaskMonitorSettledRunEffect,
      execution: EffectExecutionIdentity,
    ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> => {
      try {
        const monitor = await this.dependencies.taskMonitorStartRuntime.readMonitor({
          monitorId: effect.taskMonitorId,
          projectId: effect.projectId,
          organizationId: effect.organizationId,
        });
        const node = monitor.definition.executionPlan[monitor.definition.cursor];
        const recorded = node?.outcome?.status;
        if (
          node?.agentSessionId === effect.agentSessionId &&
          (recorded === 'FAILED' || recorded === 'SETUP_NEEDED')
        ) {
          return this.continueAfterNodeFailure(effect, monitor);
        }
      } catch (error) {
        this.dependencies.logger.warn('task_monitor.node.failure_recovery_read_failed', {
          monitorId: effect.taskMonitorId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      const prior = await this.coordinator.reconcileRejectedAttempt(
        effect.taskMonitorId,
        effect.projectId,
        execution.effectId,
      );
      if (prior)
        return {
          status: 'succeeded',
          outcome: {
            type: 'COORDINATOR_DECISION_INVALID',
            taskMonitorId: effect.taskMonitorId,
            runId: effect.runId,
            agentSessionId: effect.agentSessionId,
            attemptId: execution.effectId,
            evaluation: effect,
            failure: prior,
          },
        };
      return {
        status: 'uncertain',
        outcome: this.supervisionFailed(
          effect,
          'Settled-Run supervision was interrupted after its durable effect was claimed.',
        ),
      };
    },
  };

  private readonly coordinator: TaskMonitorCoordinatorRunner;
  private readonly owners: TaskMonitorSupervisionOwners;

  public constructor(
    private readonly dependencies: TaskMonitorSettledRunEvaluationEffectHandlerDependencies,
  ) {
    this.coordinator = dependencies.coordinatorRunner;
    this.owners = new TaskMonitorSupervisionOwners(dependencies);
  }

  public async execute(
    effect: EvaluateTaskMonitorSettledRunEffect,
    execution: EffectExecutionIdentity,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const logContext = {
      taskMonitorId: effect.taskMonitorId,
      runId: effect.runId,
      agentSessionId: effect.agentSessionId,
      turnId: effect.turnId,
      effectId: execution.effectId,
    };
    this.dependencies.logger.info('task_monitor.supervision.effect.started', logContext);
    try {
      const auth = await this.dependencies.authContext.resolve(effect.projectId);
      if (
        auth === null ||
        auth.organizationId !== effect.organizationId ||
        auth.projectId !== effect.projectId
      ) {
        return this.failed(effect, 'Task Monitor supervision owner scope is unavailable or stale.');
      }

      const monitor = await this.dependencies.taskMonitorStartRuntime.readMonitor({
        monitorId: effect.taskMonitorId,
        organizationId: effect.organizationId,
        projectId: effect.projectId,
      });
      const executionIndex = monitor.definition.cursor;
      const entry = monitor.definition.executionPlan[executionIndex];
      const session = await this.dependencies.agentSessionReader.readAgentSession(
        effect.agentSessionId,
        effect.projectId,
      );
      if (
        monitor.status !== WorkStatus.Active ||
        entry?.agentSessionId !== effect.agentSessionId ||
        !session?.conversationId ||
        session.config?.type !== 'CODING_SESSION' ||
        session.config.version !== 'v2' ||
        session.config.taskMonitorId !== effect.taskMonitorId
      ) {
        return this.failed(
          effect,
          'Settled-Run supervision no longer matches canonical ownership.',
        );
      }

      const kind = await this.owners.kindFor(effect);
      if (kind.supervision === 'DIRECT_ACCEPTANCE') {
        return await this.superviseDirectly(effect, auth, entry.taskId, kind);
      }

      if (effect.terminalOutcome === 'FAILED' && effect.promptType === 'implementation') {
        const reason = effect.failureReason
          ? `The selected execution Turn failed (${effect.failureReason}).`
          : 'The selected execution Turn failed.';
        return await this.recordFailedNode(effect, entry.taskId, reason);
      }

      await kind.retainOperationResult(
        {
          organizationId: effect.organizationId,
          projectId: effect.projectId,
          nodeId: entry.taskId,
          agentSessionId: effect.agentSessionId,
          turnReportIds: effect.reports.map((report) => report.reportId),
        },
        effect.turnId,
        effect.promptType === 'code_review',
      );

      const completedAssistantMessage = effect.completedAssistantMessageId
        ? await this.dependencies.agentService.readCompletedTurnMessage({
            organizationId: auth.organizationId,
            projectId: auth.projectId,
            conversationId: session.conversationId,
            messageId: effect.completedAssistantMessageId,
          })
        : null;
      if (effect.completedAssistantMessageId && !completedAssistantMessage) {
        return this.failed(effect, 'Completed assistant Message could not be resolved.');
      }

      const launchConfig = launchConfigFor(entry, monitor.definition.launchPolicy.worktree);
      const judgment = effect.judgment;
      const evaluation = await this.coordinator.runTaskMonitor(
        {
          monitorId: effect.taskMonitorId,
          cause: judgment ? 'JUDGMENT_RESOLVED' : 'CONTINUE',
          correlationId: judgment?.requestMessageId ?? effect.turnId,
          coordinatorAttemptId: execution.effectId,
          ...(effect.correction ? { correction: effect.correction } : {}),
          launchConfig,
          settledTurn: {
            turnId: effect.turnId,
            promptType: effect.promptType,
            terminalOutcome: effect.terminalOutcome,
            completedAssistantMessage,
            reports: effect.reports.map(({ reportId, reportType }) => ({ reportId, reportType })),
          },
          ...(judgment ? { judgment } : {}),
        },
        auth,
      );
      if (!evaluation) {
        return this.failed(effect, 'Task Monitor coordinator Run could not be started.');
      }
      const result = await this.dependencies.decisionStore.wait(evaluation.runId);
      if (result.status === 'INVALID') {
        return {
          status: 'succeeded',
          outcome: {
            type: 'COORDINATOR_DECISION_INVALID',
            taskMonitorId: effect.taskMonitorId,
            runId: effect.runId,
            agentSessionId: effect.agentSessionId,
            attemptId: execution.effectId,
            evaluation: effect,
            failure: result.failure ?? {
              code: 'INVALID_DECISION',
              message: result.reason,
              issues: [],
            },
          },
        };
      }
      return this.failed(
        effect,
        describeSettledWithoutDecision('Task Monitor coordinator', result),
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Task Monitor supervision failed.';
      this.dependencies.logger.error('task_monitor.supervision.effect.failed', {
        ...logContext,
        reason,
      });
      return this.failed(effect, reason);
    }
  }

  public async applyAcceptedEvaluation(
    accepted: ApplyTaskMonitorSupervisionDecisionEffect,
    effect: EvaluateTaskMonitorSettledRunEffect,
    execution: EffectExecutionIdentity,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const auth = await this.dependencies.authContext.resolve(effect.projectId);
    if (
      auth === null ||
      auth.organizationId !== effect.organizationId ||
      auth.projectId !== effect.projectId
    ) {
      return this.failed(effect, 'Task Monitor supervision owner scope is unavailable or stale.');
    }
    const current = await this.dependencies.taskMonitorStartRuntime.readMonitor({
      monitorId: effect.taskMonitorId,
      organizationId: effect.organizationId,
      projectId: effect.projectId,
    });
    const entry = current.definition.executionPlan[current.definition.cursor];
    const decision = accepted.decision;
    const alreadyAppliedStatus = matchesAppliedDecisionStatus(current.status, decision.action);
    const session = await this.dependencies.agentSessionReader.readAgentSession(
      effect.agentSessionId,
      effect.projectId,
    );
    if (
      (current.status !== WorkStatus.Active && !alreadyAppliedStatus) ||
      entry?.agentSessionId !== effect.agentSessionId ||
      !session?.conversationId ||
      session.config?.type !== 'CODING_SESSION' ||
      session.config.version !== 'v2' ||
      session.config.taskMonitorId !== effect.taskMonitorId
    ) {
      return this.failed(effect, 'Task Monitor changed while settled-Run supervision was active.');
    }

    const policy = current.definition.launchPolicy.terminalSupervision;
    const refusal = supervisionPolicyRefusal(
      policy.mode,
      effect,
      decision,
      (current.definition.followUps ?? []).map(followUpCoverage),
    );
    if (refusal) {
      this.dependencies.logger.warn('task_monitor.supervision.decision_refused', {
        taskMonitorId: effect.taskMonitorId,
        effectId: execution.effectId,
        action: decision.action,
        reason: refusal,
      });
      return {
        status: 'succeeded',
        outcome: {
          type: 'COORDINATOR_DECISION_INVALID',
          taskMonitorId: effect.taskMonitorId,
          runId: effect.runId,
          agentSessionId: effect.agentSessionId,
          attemptId: accepted.coordinatorAttemptId,
          evaluation: effect,
          failure: decisionRejectionFailure(refusal),
        },
      };
    }

    return this.applyDecision(
      effect,
      execution,
      auth,
      accepted.coordinatorRunId ?? effect.taskMonitorId,
      accepted.coordinatorProviderSessionId,
      entry.taskId,
      session.conversationId,
      policy,
      decision,
    );
  }

  public applyCanonicalCoordinationDecision(
    effect: TaskMonitorCoordinationDecisionEffect,
    decision: LocalTaskMonitorCoordinatorDecision,
    coordinatorRunId: string,
    coordinatorProviderSessionId: string | null | undefined,
    execution: EffectExecutionIdentity,
    auth: PlatformAuth,
    taskId: string,
    conversationId: string | null,
    terminalPolicy: TaskMonitorTerminalSupervisionPolicy,
    completeAgentSession: boolean,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    return this.applyDecision(
      effect,
      execution,
      auth,
      coordinatorRunId,
      coordinatorProviderSessionId,
      taskId,
      conversationId,
      terminalPolicy,
      decision,
      completeAgentSession,
    );
  }

  private async applyDecision(
    effect: TaskMonitorSupervisionEffect,
    execution: EffectExecutionIdentity,
    auth: PlatformAuth,
    coordinatorRunId: string,
    coordinatorProviderSessionId: string | null | undefined,
    taskId: string,
    conversationId: string | null,
    terminalPolicy: TaskMonitorTerminalSupervisionPolicy,
    decision: LocalTaskMonitorCoordinatorDecision,
    completeAgentSession = true,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const reviewMode = terminalPolicy.mode;
    // The Review runtime is saved intent for required Review only.
    const reviewRuntime =
      reviewMode === TaskMonitorReviewMode.RequireReview ? terminalPolicy.reviewRuntime : undefined;
    const publishDecision = () =>
      this.owners.publishDecision(
        auth,
        coordinatorRunId,
        decision,
        execution.effectId,
        coordinatorProviderSessionId,
      );
    switch (decision.action) {
      case 'APPROVE_PERMISSION':
      case 'DENY_PERMISSION':
      case 'ESCALATE_PERMISSION':
        throw new Error(`${decision.action} decides a permission request, not a settled Run.`);
      case 'MARK_NODE_FAILED':
        throw new Error(
          'Mark-as-failed is applied by the monitor machine, not a supervision effect.',
        );
      case 'REQUEST_REVIEW':
        if (
          effect.terminalOutcome === 'COMPLETED' &&
          effect.promptType !== LocalPromptType.CodeReview
        ) {
          if (
            reviewMode === TaskMonitorReviewMode.RequireReview ||
            reviewMode === TaskMonitorReviewMode.AgentDecides
          ) {
            return {
              status: 'succeeded',
              outcome: {
                type: 'REVIEW_REQUEST_COMMITTED',
                taskMonitorId: effect.taskMonitorId,
                runId: effect.runId,
                agentSessionId: effect.agentSessionId,
                requestId: coordinatorRunId,
                coordinatorRunId,
                rationale: decision.rationale,
                ...(reviewRuntime ? { reviewRuntime } : {}),
              },
            };
          }
        }
        return this.failed(effect, 'Review request does not match terminal supervision policy.');
      case 'REQUEST_CHANGES':
        if (!conversationId) {
          return this.failed(effect, 'Changes guidance requires a canonical conversation.');
        }
        await this.owners.sendGuidance(
          auth,
          effect,
          conversationId,
          decision.guidance,
          execution.effectId,
        );
        await publishDecision();
        return this.continues(effect);
      case 'WAIT':
        await publishDecision();
        return this.continues(effect);
      case 'REQUEST_JUDGMENT': {
        const requestMessageId = await publishDecision();
        return {
          status: 'succeeded',
          outcome: this.judgment(effect, decision.guidance, requestMessageId),
        };
      }
      case 'HALT':
        await this.owners.halt(effect, auth, decision.failureContext);
        await publishDecision();
        return {
          status: 'succeeded',
          outcome: {
            type: 'SUPERVISION_HALTED',
            taskMonitorId: effect.taskMonitorId,
            runId: effect.runId,
            agentSessionId: effect.agentSessionId,
            reason: decision.failureContext,
          },
        };
      case 'ACCEPT_TASK': {
        if (!acceptsTaskUnderReviewPolicy(reviewMode, effect)) {
          return this.failed(
            effect,
            'Task acceptance requires a successful Review bound to the current selected work.',
          );
        }
        const kind = await this.owners.kindFor(effect);
        await kind.admitOperation(
          auth,
          { nodeId: taskId, agentSessionId: effect.agentSessionId },
          coordinatorRunId,
        );
        return this.settleAcceptedNode(
          effect,
          auth,
          kind,
          taskId,
          completeAgentSession,
          publishDecision,
        );
      }
    }
  }

  /**
   * Direct acceptance: the node's durable normalized result settles it and no coordinator run
   * starts. A failed or unavailable result is retained on the selected node.
   */
  private async superviseDirectly(
    effect: EvaluateTaskMonitorSettledRunEffect,
    auth: PlatformAuth,
    nodeId: string,
    kind: TaskMonitorKind,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const verdict = await kind.judgeSettled({
      organizationId: auth.organizationId,
      projectId: auth.projectId,
      nodeId,
      agentSessionId: effect.agentSessionId,
      turnReportIds: effect.reports.map((report) => report.reportId),
    });
    if (!verdict.accept) {
      this.dependencies.logger.error('task_monitor.supervision.direct.failed', {
        taskMonitorId: effect.taskMonitorId,
        runId: effect.runId,
        agentSessionId: effect.agentSessionId,
        turnId: effect.turnId,
        kind: kind.key,
        nodeId,
        outcome: verdict.outcome,
        reason: verdict.reason,
      });
      return this.recordFailedNode(effect, nodeId, verdict.reason, verdict.outcome);
    }

    this.dependencies.logger.info('task_monitor.supervision.direct.accepted', {
      taskMonitorId: effect.taskMonitorId,
      runId: effect.runId,
      turnId: effect.turnId,
      kind: kind.key,
      nodeId,
    });
    return this.settleAcceptedNode(effect, auth, kind, nodeId, true, null);
  }

  private async recordFailedNode(
    effect: EvaluateTaskMonitorSettledRunEffect,
    taskId: string,
    reason: string,
    status: 'FAILED' | 'SETUP_NEEDED' = 'FAILED',
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const runtime = this.dependencies.taskMonitorStartRuntime;
    const monitor = await runtime.readMonitor({ ...effect, monitorId: effect.taskMonitorId });
    const updated = await runtime.persistNodeFailure(monitor, taskId, reason, status);
    this.dependencies.logger.warn('task_monitor.node.failed', {
      monitorId: effect.taskMonitorId,
      taskId,
      agentSessionId: effect.agentSessionId,
      turnId: effect.turnId,
      status,
      reason,
    });
    return this.continueAfterNodeFailure(effect, updated);
  }

  private continueAfterNodeFailure(
    effect: EvaluateTaskMonitorSettledRunEffect,
    monitor: TaskMonitorStartMonitor,
  ): EffectSettlement<TaskMonitorMachineEffectOutcome> {
    return {
      status: 'succeeded',
      outcome: {
        type: 'COORDINATION_CONTINUES',
        taskMonitorId: effect.taskMonitorId,
        runId: effect.runId,
        agentSessionId: effect.agentSessionId,
        executionPlan: toExecutionPlan(monitor),
      },
    };
  }

  /** Accepts the node through its kind, then completes the monitor or continues to the next node. */
  private async settleAcceptedNode(
    effect: TaskMonitorSupervisionEffect,
    auth: PlatformAuth,
    kind: TaskMonitorKind,
    nodeId: string,
    completeAgentSession: boolean,
    publishDecision: (() => Promise<unknown>) | null,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const acceptance = await kind.acceptSettled(
      auth,
      { nodeId, agentSessionId: effect.agentSessionId },
      completeAgentSession
        ? () => this.owners.completeAgentSession(auth, effect.agentSessionId)
        : null,
    );
    if (!acceptance.accepted) {
      return this.failed(effect, acceptance.reason);
    }
    await this.showTestsCard(effect);
    let latestMonitor = await this.dependencies.taskMonitorStartRuntime.readMonitor({
      monitorId: effect.taskMonitorId,
      organizationId: effect.organizationId,
      projectId: effect.projectId,
    });
    let completed = false;
    while (!latestMonitor.definition.executionPlan.some((node) => node.outcome)) {
      const remaining = latestMonitor.definition.executionPlan.slice(
        latestMonitor.definition.cursor + 1,
      );
      const remainingDone = await Promise.all(
        remaining.map((entry) =>
          kind.readDone(auth, {
            nodeId: entry.taskId,
            agentSessionId: entry.agentSessionId ?? null,
          }),
        ),
      );
      if (!remainingDone.every(Boolean)) {
        break;
      }
      const completion =
        await this.dependencies.taskMonitorStartRuntime.completeMonitor(latestMonitor);
      if (completion.status === 'completed') {
        completed = true;
        break;
      }
      latestMonitor = completion.monitor;
    }
    await publishDecision?.();
    return {
      status: 'succeeded',
      outcome: completed
        ? {
            type: 'SUPERVISION_COMPLETED',
            taskMonitorId: effect.taskMonitorId,
            runId: effect.runId,
            agentSessionId: effect.agentSessionId,
          }
        : {
            type: 'COORDINATION_CONTINUES',
            taskMonitorId: effect.taskMonitorId,
            runId: effect.runId,
            agentSessionId: effect.agentSessionId,
            executionPlan: toExecutionPlan(latestMonitor),
          },
    };
  }

  /**
   * Accepted work shows the session's Tests card if no completed Review showed it already. A
   * session whose Run is no longer in this process cannot show it, and that is logged.
   */
  private async showTestsCard(effect: TaskMonitorSupervisionEffect): Promise<void> {
    const run = this.dependencies.runRegistry
      .list()
      .find((candidate) => candidate.agentSessionId === effect.agentSessionId);
    if (!run) {
      this.dependencies.logger.warn('task_monitor.supervision.tests_card.run_unavailable', {
        taskMonitorId: effect.taskMonitorId,
        runId: effect.runId,
        agentSessionId: effect.agentSessionId,
      });
      return;
    }
    await run.requirementTests.card.showAtAcceptance();
  }

  private continues(
    effect: Pick<TaskMonitorSupervisionEffect, 'taskMonitorId' | 'runId' | 'agentSessionId'>,
    nextAgentSessionId?: string,
    nextConversationId?: string,
  ): EffectSettlement<TaskMonitorMachineEffectOutcome> {
    return {
      status: 'succeeded',
      outcome: {
        type: 'SUPERVISION_CONTINUES_OBSERVING',
        taskMonitorId: effect.taskMonitorId,
        runId: effect.runId,
        agentSessionId: effect.agentSessionId,
        ...(nextAgentSessionId ? { nextAgentSessionId } : {}),
        ...(nextConversationId ? { nextConversationId } : {}),
      },
    };
  }

  private failed(
    effect: TaskMonitorSupervisionEffect,
    reason: string,
  ): EffectSettlement<TaskMonitorMachineEffectOutcome> {
    return { status: 'failed', outcome: this.supervisionFailed(effect, reason) };
  }

  private supervisionFailed(
    effect: TaskMonitorSupervisionEffect,
    reason: string,
  ): Extract<TaskMonitorMachineEffectOutcome, { type: 'SUPERVISION_FAILED' }> {
    return {
      type: 'SUPERVISION_FAILED',
      taskMonitorId: effect.taskMonitorId,
      runId: effect.runId,
      agentSessionId: effect.agentSessionId,
      reason,
    };
  }

  private judgment(
    effect: TaskMonitorSupervisionEffect,
    reason: string,
    requestMessageId: string,
  ): Extract<TaskMonitorMachineEffectOutcome, { type: 'OUTCOME_JUDGMENT_REQUIRED' }> {
    return {
      type: 'OUTCOME_JUDGMENT_REQUIRED',
      taskMonitorId: effect.taskMonitorId,
      runId: effect.runId,
      agentSessionId: effect.agentSessionId,
      reason,
      requestMessageId,
    };
  }
}
