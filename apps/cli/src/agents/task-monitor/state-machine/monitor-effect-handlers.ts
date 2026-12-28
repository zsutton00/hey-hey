import type { TaskMonitorApplySupervisionDecisionEffectHandler } from './apply-supervision-decision-effect-handler';
import type { TaskMonitorStateStore } from './machine';
import type { TaskMonitorOutcomeJudgmentEffectHandler } from './outcome-judgment-effect-handlers';
import {
  listEfforts,
  listModels,
  supportsFastMode,
} from '../../../shared/runtime/components/AgentSession/capabilityCatalog';
import type { ApiRuntime } from '../../../shared/runtime/clients/shared';
import type {
  EffectExecutionIdentity,
  EffectHandler,
  EffectSettlement,
} from '../../../state-machine';
import { TaskMonitorTaskActivitySystemMessageDataAllOfAgentIdentityEnum as TaskMonitorTaskActivitySystemMessageDataAgentIdentityEnum } from '@hey-hey/contracts/api/models';
import {
  MessageStatus,
  MessageType,
  AgentSessionStatus,
  SystemMessageDataTypeEnum,
  TaskMonitorTaskActivityState,
  WorkStatus,
  type CreateSystemMessage,
  type TaskMonitorNodeFailureOutcome,
  type TaskMonitorTaskActivitySystemMessageData,
} from '@hey-hey/contracts/api/models';
import type { ServerLogger } from '../../../server/logger';
import type { TaskMonitorCoordinatorConversation } from '../../../server/task-monitor-coordinator-conversation';
import type { TaskMonitorCoordinatorRunner } from '../../../server/monitors/runner';
import type { RunStore } from '../../../run-store';
import type { PlatformAuthContext } from '../../../server/platform-auth-context';
import type { LocalAgentService } from '../../../server/local-agent-service';
import type {
  TaskMonitorStartMonitor,
  TaskMonitorStartRuntime,
} from '../../../server/task-monitor-start';
import type { TaskMonitorKind } from '../kinds/task-monitor-kind';
import type { TaskMonitorNodeServices } from '../kinds/task-monitor-node-services';
import type { TaskMonitorLaunchFailureRuntime } from '../../../server/task-monitor-launch-failure-runtime';
import type {
  TaskMonitorExecutionNode,
  TaskMonitorLaunchDeclaration,
  TaskMonitorPlanGuidanceProjection,
  TaskMonitorWorktree,
} from './context';
import type {
  ApplyTaskMonitorSupervisionDecisionEffect,
  CoordinateTaskMonitorWorkEffect,
  LoadTaskMonitorEffect,
  PersistTaskMonitorLaunchEffect,
  ProjectTaskMonitorStartedEffect,
  ReconcileTaskMonitorLaunchEffect,
  ValidateTaskMonitorLaunchEffect,
  TaskMonitorMachineEffect,
} from './effects';
import type { TaskMonitorConversationInputEffectHandler } from './conversation-input-effect-handlers';
import type { TaskMonitorMachineEffectOutcome } from './events';
import {
  toOpenApiConversationId,
  toOpenApiProjectId,
  toOpenApiTaskId,
} from '../../../shared/api/identifierAdapters';
import type {
  TaskMonitorAgentSessionEffectHandler,
  TaskMonitorConversationEffectHandler,
  TaskMonitorRunEffectHandler,
} from './launch-effect-handlers';
import type {
  TaskMonitorControlEffectHandler,
  TaskMonitorControlStatusProjectionEffectHandler,
} from './control-effect-handlers';
import type {
  TaskMonitorDecisionApplicationEffectHandler,
  TaskMonitorInterventionProjectionEffectHandler,
  TaskMonitorPermissionDecisionEffectHandler,
  TaskMonitorPermissionDeadlineEffectHandler,
  TaskMonitorPermissionRecordEffectHandler,
} from './intervention-effect-handlers';
import type { TaskMonitorLaunchRecoveryEffectHandler } from './launch-recovery-effect-handlers';
import { loadTaskMonitorCanonicalEvidence } from '../task-monitor-evidence';
import {
  validateTaskMonitorDecision,
  type TaskMonitorCoordinationSnapshot,
} from '../task-monitor-coordination';
import {
  describeSettledWithoutDecision,
  type TaskMonitorDecisionStore,
} from '../task-monitor-decision-store';
import {
  decisionRejectionFailure,
  supervisionPolicyRefusal,
  type TaskMonitorReviewDeliveryEffectHandler,
  type TaskMonitorSettledRunEvaluationEffectHandler,
} from './supervision-effect-handlers';

const reasonFrom = (error: unknown): string =>
  error instanceof Error ? error.message : 'Task Monitor operation failed.';

const responseStatus = (error: unknown): number | null => {
  if (typeof error !== 'object' || error === null || !('response' in error)) return null;
  const response = error.response;
  if (typeof response !== 'object' || response === null || !('status' in response)) return null;
  return typeof response.status === 'number' ? response.status : null;
};

const normalizeFastMode = (
  provider: TaskMonitorExecutionNode['provider'],
  model: string,
  fastMode: boolean | undefined,
): boolean | undefined =>
  fastMode === undefined && supportsFastMode(provider, model) ? false : fastMode;

export const toExecutionPlan = (
  monitor: TaskMonitorStartMonitor,
): readonly TaskMonitorExecutionNode[] =>
  monitor.definition.executionPlan.map((entry) => {
    const {
      testFreshnessAction,
      acceptedFreshnessRevision,
      method,
      provider,
      model,
      reasoningEffort,
    } = entry.launchConfiguration;
    const fastMode = normalizeFastMode(provider, model, entry.launchConfiguration.fastMode);
    return {
      taskId: entry.taskId,
      dependsOnTaskIds: entry.dependsOnTaskIds,
      ...(testFreshnessAction === undefined ? {} : { testFreshnessAction }),
      ...(acceptedFreshnessRevision === undefined ? {} : { acceptedFreshnessRevision }),
      ...(method === undefined ? {} : { method }),
      provider,
      model,
      reasoningEffort,
      ...(fastMode === undefined ? {} : { fastMode }),
      agentSessionId: entry.agentSessionId ?? null,
      ...(entry.outcome ? { outcome: entry.outcome } : {}),
    };
  });

const worktreeMatches = (
  requested: TaskMonitorWorktree | undefined,
  persisted: TaskMonitorWorktree | null,
): boolean => requested?.enabled === persisted?.enabled && requested?.branch === persisted?.branch;

const isSettledMutationFailure = (reason: string): boolean =>
  reason.includes('remained pending') ||
  reason.includes('did not match the authorized target scope') ||
  reason.includes('returned an empty response') ||
  reason.includes('did not match the generated task boundary') ||
  reason.includes('failed (') ||
  reason.includes('Refusing to persist an invalid');

const isLaunchPersistenceRejection = (reason: string): boolean =>
  reason.startsWith('Task Monitor launch persistence ');

const validationFailure = (
  effect: ValidateTaskMonitorLaunchEffect,
  reason: string,
  logger: ServerLogger,
): EffectSettlement<TaskMonitorMachineEffectOutcome> => {
  logger.error('task_monitor.machine.launch_validation.failed', {
    monitorId: effect.taskMonitorId,
    taskId: toOpenApiTaskId(effect.taskId),
    cursor: effect.cursor,
    reason,
  });
  return {
    status: 'failed',
    outcome: {
      type: 'LAUNCH_VALIDATION_FAILED',
      taskMonitorId: effect.taskMonitorId,
      taskId: effect.taskId,
      cursor: effect.cursor,
      reason,
    },
  };
};

const validationUncertain = (
  effect: ValidateTaskMonitorLaunchEffect,
  operation: 'TASK_ACTIVATION' | 'MONITOR_PROJECTION',
  reason: string,
  logger: ServerLogger,
): EffectSettlement<TaskMonitorMachineEffectOutcome> => {
  logger.error('task_monitor.machine.launch_validation.uncertain', {
    monitorId: effect.taskMonitorId,
    taskId: toOpenApiTaskId(effect.taskId),
    cursor: effect.cursor,
    operation,
    reason,
  });
  return {
    status: 'uncertain',
    outcome: {
      type: 'LAUNCH_VALIDATION_UNCERTAIN',
      taskMonitorId: effect.taskMonitorId,
      taskId: effect.taskId,
      cursor: effect.cursor,
      operation,
      reason,
    },
  };
};

/** Restores and projects the generated, boundary-validated Task Monitor definition. */
export class TaskMonitorLoadEffectHandler implements EffectHandler<
  LoadTaskMonitorEffect,
  TaskMonitorMachineEffectOutcome
> {
  public readonly recovery = { strategy: 'retry' as const };

  public constructor(
    private readonly runtime: TaskMonitorStartRuntime,
    private readonly logger: ServerLogger,
  ) {}

  public async execute(
    effect: LoadTaskMonitorEffect,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    this.logger.debug('task_monitor.machine.load.started', {
      monitorId: effect.taskMonitorId,
      organizationId: effect.organizationId,
      projectId: effect.projectId,
    });
    try {
      const loaded = await this.runtime.readMonitor({
        monitorId: effect.taskMonitorId,
        organizationId: effect.organizationId,
        projectId: effect.projectId,
      });
      if (
        loaded.id !== effect.taskMonitorId ||
        loaded.organizationId !== effect.organizationId ||
        loaded.projectId !== effect.projectId
      ) {
        throw new Error('Loaded Task Monitor identity or ownership did not match the machine.');
      }
      if (loaded.status === WorkStatus.OnHold) {
        throw new Error('Task Monitor is paused and cannot admit new work until it is resumed.');
      }
      if (loaded.status === WorkStatus.Completed) {
        throw new Error('Task Monitor is already completed and cannot admit new work.');
      }
      if (loaded.status !== WorkStatus.Backlog && loaded.status !== WorkStatus.Active) {
        throw new Error(`Task Monitor cannot admit new work from status ${loaded.status}.`);
      }
      if (loaded.definition.cursor > loaded.definition.executionPlan.length) {
        throw new Error('Task Monitor cursor exceeds its executionPlan length.');
      }
      const executionPlan = toExecutionPlan(loaded);
      const requestedEntry = executionPlan[loaded.definition.cursor];
      const requestedFastMode = normalizeFastMode(
        effect.requestedLaunchConfig.provider,
        effect.requestedLaunchConfig.model,
        effect.requestedLaunchConfig.fastMode,
      );
      const persistedEntry = loaded.definition.executionPlan[loaded.definition.cursor];
      if (
        persistedEntry !== undefined &&
        persistedEntry.launchConfiguration.fastMode === undefined &&
        requestedEntry?.fastMode === false &&
        requestedFastMode === false
      ) {
        this.logger.warn('task_monitor.machine.fast_mode.missing_defaulted', {
          monitorId: effect.taskMonitorId,
          taskId: persistedEntry.taskId,
          cursor: loaded.definition.cursor,
          provider: persistedEntry.launchConfiguration.provider,
          model: persistedEntry.launchConfiguration.model,
          defaultFastMode: false,
        });
      }
      if (
        requestedEntry &&
        (requestedEntry.taskId !== effect.requestedLaunchConfig.taskId ||
          requestedEntry.method !== effect.requestedLaunchConfig.method ||
          requestedEntry.provider !== effect.requestedLaunchConfig.provider ||
          requestedEntry.model !== effect.requestedLaunchConfig.model ||
          requestedEntry.reasoningEffort !== effect.requestedLaunchConfig.reasoningEffort ||
          requestedEntry.fastMode !== requestedFastMode ||
          !worktreeMatches(
            effect.requestedLaunchConfig.worktree,
            loaded.definition.launchPolicy.worktree ?? null,
          ))
      ) {
        throw new Error(
          'Task Monitor START launch configuration does not match the persisted cursor work.',
        );
      }
      this.logger.info('task_monitor.machine.load.completed', {
        monitorId: effect.taskMonitorId,
        cursor: loaded.definition.cursor,
        executionPlanLength: executionPlan.length,
      });
      // Saved machine state takes only what the machine acts on. Prompt-only policy is read from
      // the execution definition each time, so older CLIs can still decode this state.
      const { mode, reviewRuntime } = loaded.definition.launchPolicy.terminalSupervision;
      return {
        status: 'succeeded',
        outcome: {
          type: 'MONITOR_LOADED',
          taskMonitorId: loaded.id,
          organizationId: loaded.organizationId,
          projectId: loaded.projectId,
          executionPlan,
          cursor: loaded.definition.cursor,
          worktree: loaded.definition.launchPolicy.worktree ?? null,
          terminalPolicy: { mode, ...(reviewRuntime ? { reviewRuntime } : {}) },
          kindKey: loaded.definition.kind,
        },
      };
    } catch (error) {
      const reason = reasonFrom(error);
      this.logger.error('task_monitor.machine.load.failed', {
        monitorId: effect.taskMonitorId,
        reason,
      });
      return {
        status: 'failed',
        outcome: { type: 'MONITOR_LOAD_FAILED', taskMonitorId: effect.taskMonitorId, reason },
      };
    }
  }
}

/** Records failure progress and selects one canonical, dependency-ready node. */
export class TaskMonitorCoordinationEffectHandler implements EffectHandler<
  CoordinateTaskMonitorWorkEffect,
  TaskMonitorMachineEffectOutcome
> {
  public readonly recovery = {
    strategy: 'reconcile' as const,
    reconcile: async (
      effect: CoordinateTaskMonitorWorkEffect,
      execution: EffectExecutionIdentity,
    ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> => {
      const prior = await this.resumeDependencies?.coordinatorRunner.reconcileRejectedAttempt(
        effect.taskMonitorId,
        effect.projectId,
        execution.effectId,
      );
      const sessionId = effect.coordination?.activeRunAgentSessionId;
      const runId =
        effect.coordination?.activeRunId ??
        (sessionId ? this.resumeDependencies?.runStore.lookupByAgentSessionId(sessionId) : null);
      if (prior && sessionId && runId)
        return {
          status: 'succeeded',
          outcome: {
            type: 'COORDINATOR_DECISION_INVALID',
            taskMonitorId: effect.taskMonitorId,
            runId,
            agentSessionId: sessionId,
            attemptId: execution.effectId,
            evaluation: effect,
            failure: prior,
          },
        };
      if (effect.cause !== 'RESUME' && effect.cause !== 'JUDGMENT_RESOLVED') {
        return this.execute(effect, execution);
      }
      const coordination = effect.coordination;
      const activeRunId =
        coordination?.activeRunId ??
        (coordination?.activeRunAgentSessionId
          ? this.resumeDependencies?.runStore.lookupByAgentSessionId(
              coordination.activeRunAgentSessionId,
            )
          : null);
      if (!activeRunId || !coordination?.activeRunAgentSessionId) {
        return Promise.resolve(
          this.failed(
            effect,
            `${effect.cause} coordination was interrupted without enough durable Run evidence to reconcile.`,
          ),
        );
      }
      return Promise.resolve({
        status: 'uncertain' as const,
        outcome: {
          type: 'SUPERVISION_FAILED' as const,
          taskMonitorId: effect.taskMonitorId,
          runId: activeRunId,
          agentSessionId: coordination.activeRunAgentSessionId,
          reason: `${effect.cause} coordination was interrupted after its committed effect began delivery; external work is not retried automatically.`,
        },
      });
    },
  };

  private readonly resumeDependencies: {
    readonly coordinatorRunner: TaskMonitorCoordinatorRunner;
    readonly supervision: TaskMonitorSettledRunEvaluationEffectHandler;
    readonly agentService: LocalAgentService;
    readonly authContext: PlatformAuthContext;
    readonly runStore: RunStore;
    readonly fetchImpl: typeof fetch;
    readonly apiBaseUrl: string;
    readonly decisionStore: TaskMonitorDecisionStore;
  } | null;

  public constructor(
    private readonly runtime: TaskMonitorStartRuntime,
    private readonly logger: ServerLogger,
    resumeDependencies?: {
      readonly coordinatorRunner: TaskMonitorCoordinatorRunner;
      readonly supervision: TaskMonitorSettledRunEvaluationEffectHandler;
      readonly agentService: LocalAgentService;
      readonly authContext: PlatformAuthContext;
      readonly runStore: RunStore;
      readonly fetchImpl: typeof fetch;
      readonly apiBaseUrl: string;
      readonly decisionStore: TaskMonitorDecisionStore;
    },
  ) {
    this.resumeDependencies = resumeDependencies ?? null;
  }

  public async execute(
    effect: CoordinateTaskMonitorWorkEffect,
    execution?: EffectExecutionIdentity,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    this.logger.debug('task_monitor.machine.coordination.started', {
      monitorId: effect.taskMonitorId,
      cursor: effect.cursor,
    });
    try {
      if (
        (effect.cause === 'RESUME' || effect.cause === 'JUDGMENT_RESOLVED') &&
        this.resumeDependencies !== null
      ) {
        if (!execution) return this.failed(effect, `${effect.cause} has no effect identity.`);
        return await this.executeAgentCoordination(effect, this.resumeDependencies, execution);
      }
      const target = { id: effect.taskMonitorId, ...effect };
      let executionPlan = effect.executionPlan;
      let startCursor = effect.cursor;
      if (effect.markFailed) {
        const identity = { monitorId: effect.taskMonitorId, ...effect };
        let monitor = await this.runtime.readMonitor(identity);
        const { taskId, reason } = effect.markFailed;
        const node = monitor.definition.executionPlan[effect.cursor];
        if (node?.taskId !== taskId) {
          throw new Error('Mark-as-failed no longer matches the selected monitor node.');
        }
        const recorded = node.outcome?.status === 'FAILED' && node.outcome.reason === reason;
        if (!recorded) {
          if (monitor.definition.cursor > effect.cursor) {
            throw new Error('Mark-as-failed arrived after the monitor passed the node.');
          }
          if (effect.interruptAgentSessionId) {
            if (!this.resumeDependencies) {
              throw new Error('The monitor cannot stop its selected Run.');
            }
            const { runStore, agentService } = this.resumeDependencies;
            const runId = runStore.lookupByAgentSessionId(effect.interruptAgentSessionId);
            if (runId) {
              await agentService.stopRun(runId);
            }
          }
          monitor = await this.runtime.persistNodeFailure(monitor, taskId, reason);
          this.logger.warn('task_monitor.node.mark_failed', {
            monitorId: target.id,
            taskId,
            reason,
          });
        }
        executionPlan = toExecutionPlan(monitor);
        startCursor = monitor.definition.cursor;
      }
      if (effect.retryTaskId) {
        const monitor = await this.runtime.retryFailedNode(target, effect.retryTaskId);
        executionPlan = toExecutionPlan(monitor);
        startCursor = monitor.definition.cursor;
      }
      if (startCursor > executionPlan.length) {
        throw new Error('Task Monitor cursor exceeds its executionPlan length.');
      }
      // The monitor moves past a node only once it is accepted. Save that before anything
      // about the next node can fail, or the earlier node stays shown as unfinished.
      if (startCursor > 0 && startCursor < executionPlan.length) {
        const monitor = await this.runtime.readMonitor({
          monitorId: effect.taskMonitorId,
          organizationId: effect.organizationId,
          projectId: effect.projectId,
        });
        if (monitor.definition.cursor < startCursor) {
          await this.runtime.persistCursor({ monitor, cursor: startCursor });
        }
      }
      // Exhausted work needs no kind, so a finished monitor never reads its type definition.
      const kind = startCursor < executionPlan.length ? await this.runtime.kindFor(effect) : null;
      const nodes = new Map(executionPlan.map((node) => [node.taskId, node]));
      const blocked = new Map<string, TaskMonitorNodeFailureOutcome>();
      const failureOf = (taskId: string) => blocked.get(taskId) ?? nodes.get(taskId)?.outcome;
      const persistProgress = async (cursor: number) => {
        if (blocked.size === 0 && !executionPlan.some((node) => node.outcome)) {
          return effect.retryTaskId ? executionPlan : undefined;
        }
        const monitor = await this.runtime.persistFailureProgress(target, blocked, cursor);
        return toExecutionPlan(monitor);
      };
      for (let cursor = startCursor; cursor < executionPlan.length; cursor += 1) {
        const entry = executionPlan[cursor];
        if (!entry || !kind) break;
        if (entry.outcome) continue;
        if (
          kind.fixedAgentMode === 'test_runner' &&
          entry.testFreshnessAction === 'SKIP' &&
          entry.acceptedFreshnessRevision
        ) {
          this.logger.info('task_monitor.test.left_out', {
            monitorId: target.id,
            taskId: entry.taskId,
            cursor,
          });
          continue;
        }

        for (const dependencyId of entry.dependsOnTaskIds) {
          const failure = failureOf(dependencyId);
          if (!failure) continue;
          // A failed, setup-needed or not-run node is the root cause; a blocked one names its own root.
          const failedTaskId = failure.status === 'BLOCKED' ? failure.failedTaskId : dependencyId;
          blocked.set(entry.taskId, {
            status: 'BLOCKED',
            reason: failure.reason,
            failedTaskId,
          });
          this.logger.warn('task_monitor.node.blocked', {
            monitorId: effect.taskMonitorId,
            taskId: entry.taskId,
            failedTaskId,
            reason: failure.reason,
          });
          break;
        }
        if (blocked.has(entry.taskId)) continue;
        const task = await kind.readNode({
          organizationId: effect.organizationId,
          projectId: effect.projectId,
          nodeId: entry.taskId,
        });
        this.logger.debug('task_monitor.machine.coordination.task_read', {
          monitorId: effect.taskMonitorId,
          taskId: entry.taskId,
          cursor,
        });
        if (await kind.isDone(effect, task, entry.agentSessionId)) {
          this.logger.info('task_monitor.machine.coordination.node_skipped', {
            monitorId: effect.taskMonitorId,
            taskId: entry.taskId,
            cursor,
            status: task.status,
            reason: 'node is already done by its kind',
          });
          continue;
        }
        if (entry.agentSessionId !== null) {
          throw new Error('Task Monitor selected work already has a recorded Agent Session.');
        }
        const dependencies = await Promise.all(
          entry.dependsOnTaskIds.map(async (taskId) =>
            kind.isDone(
              effect,
              await kind.readNode({
                organizationId: effect.organizationId,
                projectId: effect.projectId,
                nodeId: taskId,
              }),
              nodes.get(taskId)?.agentSessionId ?? null,
            ),
          ),
        );
        const incompleteIndex = dependencies.indexOf(false);
        if (incompleteIndex !== -1) {
          const blockingId = entry.dependsOnTaskIds[incompleteIndex];
          this.logger.warn('task_monitor.machine.coordination.dependency_not_done', {
            monitorId: effect.taskMonitorId,
            taskId: entry.taskId,
            dependencyId: blockingId,
            cursor,
          });
          throw new Error(
            `Task Monitor current execution node has an incomplete dependency (${String(blockingId)}).`,
          );
        }
        this.logger.info('task_monitor.machine.coordination.selected', {
          monitorId: effect.taskMonitorId,
          taskId: entry.taskId,
          cursor,
        });
        const updatedPlan = await persistProgress(cursor);
        return {
          status: 'succeeded',
          outcome: {
            type: 'WORK_SELECTED',
            taskMonitorId: effect.taskMonitorId,
            taskId: entry.taskId,
            cursor,
            ...(updatedPlan ? { executionPlan: updatedPlan } : {}),
          },
        };
      }
      const updatedPlan = await persistProgress(executionPlan.length);
      const coordinateAppended = (cursor: number, plan: readonly TaskMonitorExecutionNode[]) => {
        const {
          retryTaskId: _retry,
          markFailed: _failure,
          interruptAgentSessionId: _interrupt,
          ...selection
        } = effect;
        return this.execute({ ...selection, cursor, executionPlan: plan }, execution);
      };
      if (updatedPlan && updatedPlan.length > executionPlan.length) {
        return coordinateAppended(executionPlan.length, updatedPlan);
      }
      if (effect.retryTaskId && updatedPlan && !updatedPlan.some((node) => node.outcome)) {
        const monitor = await this.runtime.readMonitor({
          monitorId: effect.taskMonitorId,
          ...effect,
        });
        const completion = await this.runtime.completeMonitor(monitor);
        if (completion.status === 'plan-changed') {
          return coordinateAppended(executionPlan.length, toExecutionPlan(completion.monitor));
        }
      }
      return {
        status: 'succeeded',
        outcome: {
          type: 'WORK_EXHAUSTED',
          taskMonitorId: effect.taskMonitorId,
          cursor: executionPlan.length,
          ...(updatedPlan ? { executionPlan: updatedPlan } : {}),
        },
      };
    } catch (error) {
      const reason = reasonFrom(error);
      this.logger.error('task_monitor.machine.coordination.failed', {
        monitorId: effect.taskMonitorId,
        reason,
      });
      return {
        status: 'failed',
        outcome: { type: 'COORDINATION_FAILED', taskMonitorId: effect.taskMonitorId, reason },
      };
    }
  }

  private async executeAgentCoordination(
    effect: CoordinateTaskMonitorWorkEffect,
    dependencies: NonNullable<TaskMonitorCoordinationEffectHandler['resumeDependencies']>,
    execution: EffectExecutionIdentity,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const cause = effect.cause;
    if (cause !== 'RESUME' && cause !== 'JUDGMENT_RESOLVED') {
      return this.failed(effect, 'Agent coordination has no supported lifecycle cause.');
    }
    if (!effect.correlationId) {
      return this.failed(effect, `${cause} coordination is missing its correlation.`);
    }
    const activeRunId =
      effect.coordination?.activeRunId ??
      (effect.coordination?.activeRunAgentSessionId
        ? dependencies.runStore.lookupByAgentSessionId(effect.coordination.activeRunAgentSessionId)
        : null);
    const coordination = effect.coordination
      ? { ...effect.coordination, activeRunId, committedEffectId: execution.effectId }
      : undefined;
    const settledTurn = effect.settledTurn
      ? {
          ...effect.settledTurn,
          completedAssistantMessage:
            effect.settledTurn.completedAssistantMessage ??
            (coordination?.settledRun?.completedAssistantMessageId && coordination.conversationId
              ? await dependencies.agentService.readCompletedTurnMessage({
                  organizationId: effect.organizationId,
                  projectId: effect.projectId,
                  conversationId: coordination.conversationId,
                  messageId: coordination.settledRun.completedAssistantMessageId,
                })
              : null),
        }
      : undefined;
    if (
      coordination?.settledRun?.completedAssistantMessageId &&
      settledTurn?.completedAssistantMessage === null
    ) {
      return this.failed(
        effect,
        `Completed assistant Message could not be resolved for ${cause} coordination.`,
      );
    }
    const coordinator = await dependencies.coordinatorRunner.runTaskMonitor(
      {
        monitorId: effect.taskMonitorId,
        cause,
        correlationId: effect.correlationId,
        coordinatorAttemptId: execution.effectId,
        ...(effect.correction ? { correction: effect.correction } : {}),
        ...(settledTurn ? { settledTurn } : {}),
        ...(effect.judgment ? { judgment: effect.judgment } : {}),
      },
      {
        organizationId: effect.organizationId,
        projectId: effect.projectId,
      },
      coordination,
    );
    if (!coordinator) {
      return this.failed(effect, `Task Monitor ${cause} coordinator could not be started.`);
    }
    const result = await dependencies.decisionStore.wait(coordinator.runId);
    if (result.status === 'INVALID') {
      if (!activeRunId || !coordination?.activeRunAgentSessionId)
        return this.failed(effect, result.reason);
      return {
        status: 'succeeded',
        outcome: {
          type: 'COORDINATOR_DECISION_INVALID',
          taskMonitorId: effect.taskMonitorId,
          runId: activeRunId,
          agentSessionId: coordination.activeRunAgentSessionId,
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
      describeSettledWithoutDecision(`Task Monitor ${cause} coordinator`, result),
    );
  }

  public async applyAcceptedCoordination(
    accepted: ApplyTaskMonitorSupervisionDecisionEffect,
    effect: CoordinateTaskMonitorWorkEffect,
    execution: EffectExecutionIdentity,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const dependencies = this.resumeDependencies;
    const cause = effect.cause;
    if (
      !dependencies ||
      (cause !== 'RESUME' && cause !== 'JUDGMENT_RESOLVED') ||
      !effect.correlationId
    ) {
      return this.failed(effect, 'Accepted coordination is missing its owner or correlation.');
    }
    const coordination = effect.coordination;
    const activeRunId =
      coordination?.activeRunId ??
      (coordination?.activeRunAgentSessionId
        ? dependencies.runStore.lookupByAgentSessionId(coordination.activeRunAgentSessionId)
        : null);
    const settledTurn = effect.settledTurn;
    const auth = await dependencies.authContext.resolve(effect.projectId);
    if (
      auth === null ||
      auth.organizationId !== effect.organizationId ||
      auth.projectId !== effect.projectId
    ) {
      return this.failed(effect, `Task Monitor ${cause} owner scope is unavailable or stale.`);
    }
    const evidence = await loadTaskMonitorCanonicalEvidence(
      {
        apiBaseUrl: dependencies.apiBaseUrl,
        fetchImpl: dependencies.fetchImpl,
        logger: this.logger,
      },
      {
        organizationId: effect.organizationId,
        projectId: effect.projectId,
        monitorId: effect.taskMonitorId,
        accessToken: auth.accessToken,
        ...(settledTurn ? { settledTurn } : {}),
        ...(coordination ? { coordination } : {}),
      },
    );
    const snapshot: TaskMonitorCoordinationSnapshot = {
      cause,
      correlationId: effect.correlationId,
      evidence,
      localState: coordination ?? null,
    };
    const refuse = (reason: string): EffectSettlement<TaskMonitorMachineEffectOutcome> => {
      this.logger.warn('task_monitor.machine.coordination.decision_rejected', {
        monitorId: effect.taskMonitorId,
        correlationId: effect.correlationId,
        reason,
        action: accepted.decision.action,
      });
      if (!activeRunId || !coordination?.activeRunAgentSessionId) {
        return this.failed(effect, reason);
      }
      // The agent's admitted decision is refused by canonical evidence: it corrects, bounded.
      return {
        status: 'succeeded',
        outcome: {
          type: 'COORDINATOR_DECISION_INVALID',
          taskMonitorId: effect.taskMonitorId,
          runId: activeRunId,
          agentSessionId: coordination.activeRunAgentSessionId,
          attemptId: accepted.coordinatorAttemptId,
          evaluation: effect,
          failure: decisionRejectionFailure(reason),
        },
      };
    };
    const validation = validateTaskMonitorDecision(snapshot, accepted.decision, {
      applyingAcceptedDecision: true,
    });
    if (!validation.ok) {
      return refuse(validation.reason);
    }
    const selectedSession = evidence.selectedSession;
    const agentSessionId = selectedSession?.id ?? coordination?.activeRunAgentSessionId ?? null;
    if (!agentSessionId) {
      return this.failed(
        effect,
        'Task Monitor Resume decision has no active Agent Session identity.',
      );
    }
    const runId =
      coordination?.activeRunId ?? dependencies.runStore.lookupByAgentSessionId(agentSessionId);
    if (!runId) {
      return this.failed(effect, 'Task Monitor Resume decision has no active Run identity.');
    }
    const conversationId = selectedSession?.conversationId ?? coordination?.conversationId ?? null;
    const decisionEffect = {
      type: 'TASK_MONITOR_COORDINATION_DECISION',
      taskMonitorId: effect.taskMonitorId,
      organizationId: effect.organizationId,
      projectId: effect.projectId,
      kindKey: effect.kindKey,
      ...(effect.authorityCommandId ? { authorityCommandId: effect.authorityCommandId } : {}),
      runId,
      agentSessionId,
      promptType: evidence.releasedTurn?.promptType ?? null,
      terminalOutcome: evidence.releasedTurn?.terminalOutcome ?? null,
      reviewRequestId: coordination?.reviewRequestId ?? null,
    } as const;
    const refusal = supervisionPolicyRefusal(
      evidence.monitor.reviewMode,
      decisionEffect,
      validation.value,
      evidence.followUps,
    );
    if (refusal) {
      return refuse(refusal);
    }
    return dependencies.supervision.applyCanonicalCoordinationDecision(
      decisionEffect,
      validation.value,
      accepted.coordinatorRunId ?? effect.taskMonitorId,
      accepted.coordinatorProviderSessionId,
      execution,
      auth,
      evidence.selectedTask.id,
      conversationId,
      {
        mode: evidence.monitor.reviewMode,
        ...(evidence.monitor.reviewRuntime
          ? { reviewRuntime: evidence.monitor.reviewRuntime }
          : {}),
      },
      selectedSession !== null,
    );
  }

  private failed(
    effect: CoordinateTaskMonitorWorkEffect,
    reason: string,
  ): EffectSettlement<TaskMonitorMachineEffectOutcome> {
    return {
      status: 'failed',
      outcome: {
        type: 'COORDINATION_FAILED',
        taskMonitorId: effect.taskMonitorId,
        reason,
      },
    };
  }
}

/** Validates launch inputs and commits Task then Task Monitor activation before readiness. */
export class TaskMonitorLaunchValidationEffectHandler implements EffectHandler<
  ValidateTaskMonitorLaunchEffect,
  TaskMonitorMachineEffectOutcome
> {
  public readonly recovery = {
    strategy: 'reconcile' as const,
    reconcile: (effect: ValidateTaskMonitorLaunchEffect) => this.execute(effect),
  };

  public constructor(
    private readonly runtime: TaskMonitorStartRuntime,
    private readonly nodeServices: TaskMonitorNodeServices,
    private readonly logger: ServerLogger,
  ) {}

  public async execute(
    effect: ValidateTaskMonitorLaunchEffect,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    this.logger.debug('task_monitor.machine.launch_validation.started', {
      monitorId: effect.taskMonitorId,
      taskId: effect.taskId,
      cursor: effect.cursor,
    });
    const entry = effect.executionPlan[effect.cursor];
    if (entry?.taskId !== effect.taskId) {
      return validationFailure(
        effect,
        'Selected Task does not match the execution cursor.',
        this.logger,
      );
    }
    // A model this machine's catalog does not list is the provider's to judge, so
    // a stored launch is only held to the catalog for models the catalog knows.
    const catalogModel = listModels(entry.provider).some((model) => model.id === entry.model);
    if (
      catalogModel &&
      (!listEfforts(entry.provider, entry.model).includes(entry.reasoningEffort) ||
        (entry.fastMode === true && !supportsFastMode(entry.provider, entry.model)))
    ) {
      return validationFailure(
        effect,
        'Task Monitor selected launch configuration is not valid in the runtime catalog.',
        this.logger,
      );
    }

    let kind: TaskMonitorKind;
    let task: Awaited<ReturnType<TaskMonitorKind['readNode']>>;
    let planGuidance: TaskMonitorPlanGuidanceProjection | null;
    let serviceIds: readonly string[];
    try {
      kind = await this.runtime.kindFor(effect);
      const issues = kind.launchIssues(entry);
      if (issues.length > 0) {
        return validationFailure(effect, issues.join('; '), this.logger);
      }
      task = await kind.readNode({
        organizationId: effect.organizationId,
        projectId: effect.projectId,
        nodeId: effect.taskId,
      });
      if (await kind.isDone(effect, task, entry.agentSessionId)) {
        return validationFailure(
          effect,
          'Selected Task completed after coordination.',
          this.logger,
        );
      }
      const failedDependency = entry.dependsOnTaskIds.find((taskId) =>
        effect.executionPlan.some((node) => node.taskId === taskId && node.outcome),
      );
      if (failedDependency) {
        return validationFailure(
          effect,
          `Selected Task depends on a failed or blocked node (${failedDependency}).`,
          this.logger,
        );
      }
      const doneKind = kind;
      const dependencies = await Promise.all(
        entry.dependsOnTaskIds.map(async (taskId) =>
          doneKind.isDone(
            effect,
            await doneKind.readNode({
              organizationId: effect.organizationId,
              projectId: effect.projectId,
              nodeId: taskId,
            }),
            effect.executionPlan.find((candidate) => candidate.taskId === taskId)?.agentSessionId ??
              null,
          ),
        ),
      );
      const incompleteIndex = dependencies.indexOf(false);
      if (incompleteIndex !== -1) {
        return validationFailure(
          effect,
          `Selected Task has an incomplete canonical dependency (${String(entry.dependsOnTaskIds[incompleteIndex])}).`,
          this.logger,
        );
      }
      planGuidance = await kind.resolveGuidance({
        organizationId: effect.organizationId,
        projectId: effect.projectId,
        nodeId: effect.taskId,
      });
      serviceIds =
        kind.fixedAgentMode === undefined
          ? task.serviceIds
          : await this.nodeServices.resolve({
              organizationId: effect.organizationId,
              projectId: effect.projectId,
              nodeId: effect.taskId,
              linkedServiceIds: task.serviceIds,
              fixedAgentMode: kind.fixedAgentMode,
            });
    } catch (error) {
      return validationFailure(effect, reasonFrom(error), this.logger);
    }

    if (!kind.isStarted(task)) {
      try {
        task = await kind.start(
          { organizationId: effect.organizationId, projectId: effect.projectId },
          task,
        );
      } catch (error) {
        const reason = reasonFrom(error);
        return isSettledMutationFailure(reason)
          ? validationFailure(effect, reason, this.logger)
          : validationUncertain(effect, 'TASK_ACTIVATION', reason, this.logger);
      }
    }
    if (!kind.isStarted(task)) {
      return validationFailure(
        effect,
        'Selected Task activation did not settle as ACTIVE.',
        this.logger,
      );
    }

    try {
      let monitor = await this.runtime.readMonitor({
        monitorId: effect.taskMonitorId,
        organizationId: effect.organizationId,
        projectId: effect.projectId,
      });
      if (monitor.definition.executionPlan[effect.cursor]?.taskId !== effect.taskId) {
        return validationFailure(
          effect,
          'Canonical Task Monitor cursor target changed.',
          this.logger,
        );
      }
      if (monitor.definition.cursor !== effect.cursor) {
        monitor = await this.runtime.persistCursor({ monitor, cursor: effect.cursor });
      }
      if (monitor.status !== WorkStatus.Active) {
        monitor = await this.runtime.persistMonitorActive({ monitor });
      }
      if (monitor.status !== WorkStatus.Active) {
        return validationFailure(
          effect,
          'Task Monitor projection did not settle as ACTIVE.',
          this.logger,
        );
      }
    } catch (error) {
      const reason = reasonFrom(error);
      return isSettledMutationFailure(reason)
        ? validationFailure(effect, reason, this.logger)
        : validationUncertain(effect, 'MONITOR_PROJECTION', reason, this.logger);
    }

    const launch: TaskMonitorLaunchDeclaration = {
      authorityCommandId: effect.authorityCommandId,
      taskMonitorId: effect.taskMonitorId,
      organizationId: effect.organizationId,
      projectId: effect.projectId,
      taskId: effect.taskId,
      taskTitle: task.name,
      taskType: task.type,
      ...(entry.testFreshnessAction === undefined
        ? {}
        : { testFreshnessAction: entry.testFreshnessAction }),
      ...(entry.acceptedFreshnessRevision === undefined
        ? {}
        : { acceptedFreshnessRevision: entry.acceptedFreshnessRevision }),
      taskDescription: task.description,
      taskAcceptanceCriteria: task.acceptanceCriteria,
      ...(kind.fixedAgentMode === undefined ? {} : { fixedAgentMode: kind.fixedAgentMode }),
      cursor: effect.cursor,
      ...(entry.method === undefined ? {} : { method: entry.method }),
      provider: entry.provider,
      model: entry.model,
      reasoningEffort: entry.reasoningEffort,
      ...(entry.fastMode === undefined ? {} : { fastMode: entry.fastMode }),
      serviceIds,
      ...(effect.worktree === null ? {} : { worktree: effect.worktree }),
      userGuidance: effect.userGuidance,
      planGuidance,
      executionOrder: effect.executionPlan.map((node) => node.taskId),
      dependsOnTaskIds: entry.dependsOnTaskIds,
      terminalPolicy: effect.terminalPolicy,
      kindKey: effect.kindKey,
    };
    this.logger.info('task_monitor.machine.launch_validation.completed', {
      monitorId: effect.taskMonitorId,
      taskId: effect.taskId,
      cursor: effect.cursor,
      serviceCount: launch.serviceIds.length,
    });
    return {
      status: 'succeeded',
      outcome: {
        type: 'LAUNCH_VALIDATED',
        taskMonitorId: effect.taskMonitorId,
        taskId: effect.taskId,
        cursor: effect.cursor,
        launch,
      },
    };
  }
}

/** Reads the canonical owner for the one mutation whose result was uncertain. */
export class TaskMonitorLaunchReconciliationEffectHandler implements EffectHandler<
  ReconcileTaskMonitorLaunchEffect,
  TaskMonitorMachineEffectOutcome
> {
  public readonly recovery = { strategy: 'retry' as const };

  public constructor(
    private readonly runtime: TaskMonitorStartRuntime,
    private readonly apiRuntime: ApiRuntime,
    private readonly runStore: RunStore,
    private readonly logger: ServerLogger,
    private readonly taskMonitorLaunchFailureRuntime?: TaskMonitorLaunchFailureRuntime,
  ) {}

  public async execute(
    effect: ReconcileTaskMonitorLaunchEffect,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    this.logger.debug('task_monitor.machine.launch_reconciliation.started', {
      monitorId: effect.taskMonitorId,
      taskId: effect.taskId,
      cursor: effect.cursor,
      operation: effect.operation,
    });
    try {
      if (effect.retry) {
        return await this.admitRetry(effect);
      }
      const result = await this.readOperation(effect);
      if (!result.found) {
        return {
          status: 'succeeded',
          outcome: {
            type: 'OPERATION_ABSENT',
            taskMonitorId: effect.taskMonitorId,
            taskId: effect.taskId,
            cursor: effect.cursor,
            operation: effect.operation,
          },
        };
      }
      return {
        status: 'succeeded',
        outcome: {
          type: 'OPERATION_FOUND',
          taskMonitorId: effect.taskMonitorId,
          taskId: effect.taskId,
          cursor: effect.cursor,
          operation: effect.operation,
          ...(result.agentSessionId ? { agentSessionId: result.agentSessionId } : {}),
          ...(result.conversationId ? { conversationId: result.conversationId } : {}),
        },
      };
    } catch (error) {
      const reason = reasonFrom(error);
      this.logger.error('task_monitor.machine.launch_reconciliation.failed', {
        ...effect,
        reason,
      });
      return {
        status: 'failed',
        outcome: {
          type: 'RECONCILIATION_FAILED',
          taskMonitorId: effect.taskMonitorId,
          taskId: effect.taskId,
          cursor: effect.cursor,
          operation: effect.operation,
          reason,
        },
      };
    }
  }

  private async admitRetry(
    effect: ReconcileTaskMonitorLaunchEffect,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const retry = effect.retry;
    if (!retry) throw new Error('Task Monitor retry admission requires retry evidence.');
    const reject = (reason: string): EffectSettlement<TaskMonitorMachineEffectOutcome> => ({
      status: 'failed',
      outcome: {
        type: 'LAUNCH_RETRY_REJECTED',
        taskMonitorId: effect.taskMonitorId,
        taskId: effect.taskId,
        cursor: effect.cursor,
        reason,
      },
    });
    let monitor = await this.runtime.readMonitor({
      monitorId: effect.taskMonitorId,
      organizationId: effect.organizationId,
      projectId: effect.projectId,
    });
    const shouldReactivate = monitor.status === WorkStatus.OnHold && retry.failure !== undefined;
    const entry = monitor.definition.executionPlan[effect.cursor];
    if (monitor.status !== WorkStatus.Active && !shouldReactivate) {
      return reject('Task Monitor is not active for selected-session retry.');
    }
    if (monitor.definition.cursor !== retry.cursor || entry?.taskId !== retry.taskId) {
      return reject('Canonical Task Monitor cursor no longer matches the retryable launch.');
    }
    if (entry.agentSessionId !== retry.agentSessionId) {
      return reject('Canonical Task Monitor Agent Session no longer matches the retryable launch.');
    }
    const response = await this.apiRuntime.clients.agentSessions.getAgentSession({
      organizationId: effect.organizationId,
      projectId: effect.projectId,
      agentSessionId: retry.agentSessionId,
    });
    const session = response.data.data;
    if (!session || session.id !== retry.agentSessionId) {
      return reject('Retryable Agent Session is no longer available.');
    }
    if (session.conversationId !== retry.conversationId) {
      return reject('Retryable Agent Session Conversation no longer matches.');
    }
    const hostRunId = this.runStore.lookupByAgentSessionId(retry.agentSessionId);
    if (hostRunId !== null) {
      let hostRun: Awaited<ReturnType<RunStore['getRun']>> = null;
      try {
        hostRun = await this.runStore.getRun(hostRunId);
      } catch (error) {
        this.logger.warn('task_monitor.machine.launch_retry.host_run_lookup_failed', {
          monitorId: effect.taskMonitorId,
          taskId: retry.taskId,
          agentSessionId: retry.agentSessionId,
          hostRunId,
          error: reasonFrom(error),
        });
        return reject('Retryable Agent Session already owns a running host Run.');
      }
      if (hostRun === null || hostRun.status !== 'idle') {
        return reject('Retryable Agent Session already owns a running host Run.');
      }
      this.logger.info('task_monitor.machine.launch_retry.idle_host_run_reused', {
        monitorId: effect.taskMonitorId,
        taskId: retry.taskId,
        agentSessionId: retry.agentSessionId,
        hostRunId,
      });
    }
    if (
      session.status === AgentSessionStatus.InProgress ||
      session.status === AgentSessionStatus.Completed ||
      session.status === AgentSessionStatus.Errored
    ) {
      return reject(`Agent Session status ${session.status} cannot be retried.`);
    }
    if (shouldReactivate) {
      try {
        monitor = await this.runtime.persistMonitorActive({ monitor });
      } catch (error) {
        return reject(reasonFrom(error));
      }
      if (monitor.status !== WorkStatus.Active) {
        return reject(
          'Task Monitor activation did not settle as ACTIVE for selected-session retry.',
        );
      }
    }
    this.logger.info('task_monitor.machine.launch_retry.admitted', {
      monitorId: effect.taskMonitorId,
      taskId: retry.taskId,
      cursor: retry.cursor,
      agentSessionId: retry.agentSessionId,
      conversationId: retry.conversationId,
    });
    if (retry.failure) {
      this.taskMonitorLaunchFailureRuntime?.clearLaunchFailures({
        taskMonitorId: effect.taskMonitorId,
        agentSessionId: retry.agentSessionId,
      });
    }
    return {
      status: 'succeeded',
      outcome: {
        type: 'LAUNCH_RETRY_ADMITTED',
        taskMonitorId: effect.taskMonitorId,
        taskId: retry.taskId,
        cursor: retry.cursor,
        agentSessionId: retry.agentSessionId,
        conversationId: retry.conversationId,
      },
    };
  }

  private async readOperation(effect: ReconcileTaskMonitorLaunchEffect): Promise<{
    found: boolean;
    agentSessionId?: string;
    conversationId?: string;
  }> {
    switch (effect.operation) {
      case 'TASK_ACTIVATION': {
        const kind = await this.runtime.kindFor(effect);
        return {
          found: kind.isStarted(
            await kind.readNode({
              organizationId: effect.organizationId,
              projectId: effect.projectId,
              nodeId: effect.taskId,
            }),
          ),
        };
      }
      case 'MONITOR_PROJECTION':
        return { found: await this.monitorProjectionExists(effect) };
      case 'RUN_START': {
        if (!effect.agentSessionId)
          throw new Error('Run reconciliation requires Agent Session ownership.');
        return {
          found: this.runStore.lookupByAgentSessionId(effect.agentSessionId) !== null,
          agentSessionId: effect.agentSessionId,
          ...(effect.conversationId ? { conversationId: effect.conversationId } : {}),
        };
      }
      case 'AGENT_SESSION_CREATION':
      case 'CONVERSATION_CREATION': {
        if (!effect.agentSessionId) {
          throw new Error('Platform launch reconciliation requires Agent Session ownership.');
        }
        try {
          const response = await this.apiRuntime.clients.agentSessions.getAgentSession({
            organizationId: effect.organizationId,
            projectId: effect.projectId,
            agentSessionId: effect.agentSessionId,
          });
          const session = response.data.data;
          if (effect.operation === 'AGENT_SESSION_CREATION') {
            return {
              found: session?.id === effect.agentSessionId,
              agentSessionId: effect.agentSessionId,
            };
          }
          const conversationId = session?.conversationId ?? null;
          return {
            found: conversationId !== null,
            agentSessionId: effect.agentSessionId,
            ...(conversationId ? { conversationId } : {}),
          };
        } catch (error) {
          if (responseStatus(error) === 404) {
            return { found: false, agentSessionId: effect.agentSessionId };
          }
          throw error;
        }
      }
    }
  }

  private async monitorProjectionExists(
    effect: ReconcileTaskMonitorLaunchEffect,
  ): Promise<boolean> {
    const monitor = await this.runtime.readMonitor({
      monitorId: effect.taskMonitorId,
      organizationId: effect.organizationId,
      projectId: effect.projectId,
    });
    return (
      monitor.status === WorkStatus.Active &&
      monitor.definition.cursor === effect.cursor &&
      monitor.definition.executionPlan[effect.cursor]?.taskId === effect.taskId
    );
  }
}

const buildTaskStartedMessage = (
  effect: ProjectTaskMonitorStartedEffect,
  conversationId: string,
) => {
  const data = {
    type: SystemMessageDataTypeEnum.TaskMonitorTaskActivity,
    response: `Started ${effect.taskTitle}.`,
    agentIdentity: TaskMonitorTaskActivitySystemMessageDataAgentIdentityEnum.TaskMonitorCoordinator,
    activity: TaskMonitorTaskActivityState.Started,
    taskId: toOpenApiTaskId(effect.taskId),
    taskTitle: effect.taskTitle,
  } satisfies TaskMonitorTaskActivitySystemMessageData;
  return {
    projectId: toOpenApiProjectId(effect.projectId),
    conversationId: toOpenApiConversationId(conversationId),
    type: MessageType.System,
    status: MessageStatus.Completed,
    createdAt: new Date().toISOString(),
    data,
  } satisfies CreateSystemMessage;
};

/** Persists the canonical launched Agent Session on the current execution node. */
export class TaskMonitorLaunchPersistenceEffectHandler implements EffectHandler<
  PersistTaskMonitorLaunchEffect,
  TaskMonitorMachineEffectOutcome
> {
  public readonly recovery = {
    strategy: 'reconcile' as const,
    reconcile: (
      effect: PersistTaskMonitorLaunchEffect,
    ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> => this.execute(effect),
  };

  public constructor(
    private readonly runtime: TaskMonitorStartRuntime,
    private readonly coordinatorRunner: TaskMonitorCoordinatorRunner,
    private readonly logger: ServerLogger,
  ) {}

  public async execute(
    effect: PersistTaskMonitorLaunchEffect,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    this.logger.debug('task_monitor.machine.launch_persistence.started', {
      monitorId: effect.taskMonitorId,
      taskId: effect.taskId,
      cursor: effect.cursor,
      agentSessionId: effect.agentSessionId,
    });
    try {
      const monitor = await this.runtime.readMonitor({
        monitorId: effect.taskMonitorId,
        organizationId: effect.organizationId,
        projectId: effect.projectId,
      });
      if (monitor.definition.cursor !== effect.cursor) {
        throw new Error('Task Monitor launch persistence cursor no longer matches.');
      }
      const entry = monitor.definition.executionPlan[effect.cursor];
      if (!entry || entry.taskId !== effect.taskId) {
        throw new Error('Task Monitor launch persistence target no longer matches.');
      }
      const existingAgentSessionId = entry.agentSessionId ?? null;
      if (existingAgentSessionId !== null && existingAgentSessionId !== effect.agentSessionId) {
        throw new Error(
          'Task Monitor launch persistence conflicts with an existing Agent Session.',
        );
      }
      if (existingAgentSessionId === null) {
        await this.runtime.persistLaunch({
          monitor,
          planIndex: effect.cursor,
          agentSessionId: effect.agentSessionId,
        });
      }
      const coordinatorIdentity = await this.coordinatorRunner.ensureTaskMonitorRun(
        { monitorId: effect.taskMonitorId },
        { organizationId: effect.organizationId, projectId: effect.projectId },
      );
      if (!coordinatorIdentity) {
        throw new Error('Task Monitor coordinator Run identity is unavailable.');
      }
      this.logger.info('task_monitor.machine.launch_persistence.completed', {
        monitorId: effect.taskMonitorId,
        taskId: effect.taskId,
        cursor: effect.cursor,
        agentSessionId: effect.agentSessionId,
        alreadyPersisted: existingAgentSessionId === effect.agentSessionId,
        coordinatorRunId: coordinatorIdentity.runId,
        coordinatorAgentSessionId: coordinatorIdentity.coordinatorAgentSessionId,
      });
      return {
        status: 'succeeded',
        outcome: {
          type: 'TASK_MONITOR_LAUNCH_PERSISTED',
          taskMonitorId: effect.taskMonitorId,
          taskId: effect.taskId,
          agentSessionId: effect.agentSessionId,
        },
      };
    } catch (error) {
      const reason = reasonFrom(error);
      this.logger.error('task_monitor.machine.launch_persistence.failed', {
        monitorId: effect.taskMonitorId,
        taskId: effect.taskId,
        cursor: effect.cursor,
        agentSessionId: effect.agentSessionId,
        reason,
      });
      return {
        status:
          isLaunchPersistenceRejection(reason) || isSettledMutationFailure(reason)
            ? 'failed'
            : 'uncertain',
        outcome: {
          type: 'TASK_MONITOR_LAUNCH_PERSISTENCE_FAILED',
          taskMonitorId: effect.taskMonitorId,
          taskId: effect.taskId,
          reason,
        },
      };
    }
  }
}

/** Posts STARTED once from a committed effect; message history is never reconstruction authority. */
export class TaskMonitorStartedProjectionEffectHandler implements EffectHandler<
  ProjectTaskMonitorStartedEffect,
  TaskMonitorMachineEffectOutcome
> {
  public readonly recovery = {
    strategy: 'reconcile' as const,
    reconcile: (
      effect: ProjectTaskMonitorStartedEffect,
    ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> =>
      Promise.resolve({
        status: 'uncertain',
        outcome: {
          type: 'TASK_STARTED_PROJECTION_FAILED',
          taskMonitorId: effect.taskMonitorId,
          taskId: effect.taskId,
          reason: 'STARTED projection settlement was interrupted and cannot be reconstructed.',
        },
      }),
  };

  public constructor(
    private readonly apiRuntime: ApiRuntime,
    private readonly coordinatorConversation: TaskMonitorCoordinatorConversation,
    private readonly logger: ServerLogger,
  ) {}

  public async execute(
    effect: ProjectTaskMonitorStartedEffect,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    this.logger.debug('task_monitor.machine.started_projection.started', {
      monitorId: effect.taskMonitorId,
      taskId: effect.taskId,
    });
    try {
      const conversationId = await this.coordinatorConversation.resolve({
        organizationId: effect.organizationId,
        projectId: effect.projectId,
        taskMonitorId: effect.taskMonitorId,
      });
      await this.apiRuntime.clients.default.postMessage({
        organizationId: effect.organizationId,
        projectId: effect.projectId,
        postMessageRequest: {
          ...buildTaskStartedMessage(effect, conversationId),
          type: 'SYSTEM',
        },
      });
      return {
        status: 'succeeded',
        outcome: {
          type: 'TASK_STARTED_PROJECTED',
          taskMonitorId: effect.taskMonitorId,
          taskId: effect.taskId,
        },
      };
    } catch (error) {
      const reason = reasonFrom(error);
      this.logger.error('task_monitor.machine.started_projection.uncertain', {
        monitorId: effect.taskMonitorId,
        taskId: effect.taskId,
        reason,
      });
      return {
        status: 'uncertain',
        outcome: {
          type: 'TASK_STARTED_PROJECTION_FAILED',
          taskMonitorId: effect.taskMonitorId,
          taskId: effect.taskId,
          reason,
        },
      };
    }
  }
}

/** Preserves concrete feature owners behind the generic runner's union-shaped registration seam. */
export class TaskMonitorMachineEffectHandler implements EffectHandler<
  TaskMonitorMachineEffect,
  TaskMonitorMachineEffectOutcome
> {
  public readonly recovery = {
    strategy: 'reconcile' as const,
    reconcile: (effect: TaskMonitorMachineEffect, execution: EffectExecutionIdentity) =>
      this.reconcile(effect, execution),
  };

  public constructor(
    public readonly load: TaskMonitorLoadEffectHandler,
    public readonly coordination: TaskMonitorCoordinationEffectHandler,
    public readonly validation: TaskMonitorLaunchValidationEffectHandler,
    public readonly reconciliation: TaskMonitorLaunchReconciliationEffectHandler,
    public readonly launchPersistence: TaskMonitorLaunchPersistenceEffectHandler,
    public readonly startedProjection: TaskMonitorStartedProjectionEffectHandler,
    public readonly agentSession: TaskMonitorAgentSessionEffectHandler,
    public readonly conversation: TaskMonitorConversationEffectHandler,
    public readonly run: TaskMonitorRunEffectHandler,
    public readonly control: TaskMonitorControlEffectHandler,
    public readonly controlStatusProjection: TaskMonitorControlStatusProjectionEffectHandler,
    public readonly conversationInput: TaskMonitorConversationInputEffectHandler,
    public readonly interventionProjection: TaskMonitorInterventionProjectionEffectHandler,
    public readonly intervention: TaskMonitorDecisionApplicationEffectHandler,
    public readonly permissionDecision: TaskMonitorPermissionDecisionEffectHandler,
    public readonly permissionDeadline: TaskMonitorPermissionDeadlineEffectHandler,
    public readonly permissionRecord: TaskMonitorPermissionRecordEffectHandler,
    public readonly supervision: TaskMonitorSettledRunEvaluationEffectHandler,
    public readonly reviewDelivery: TaskMonitorReviewDeliveryEffectHandler,
    public readonly launchRecovery: TaskMonitorLaunchRecoveryEffectHandler,
    public readonly applySupervision: TaskMonitorApplySupervisionDecisionEffectHandler,
    public readonly outcomeJudgment?: TaskMonitorOutcomeJudgmentEffectHandler,
  ) {}

  private stateStore: TaskMonitorStateStore | null = null;
  public connectStateStore(store: TaskMonitorStateStore): void {
    this.stateStore = store;
  }

  private async acceptedCoordinatorSettlement(
    effect: TaskMonitorMachineEffect,
    execution: EffectExecutionIdentity,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome> | null> {
    if (
      !this.stateStore ||
      (effect.type !== 'EVALUATE_TASK_MONITOR_SETTLED_RUN' &&
        effect.type !== 'COORDINATE_TASK_MONITOR_WORK' &&
        effect.type !== 'DECIDE_TASK_MONITOR_PERMISSION')
    ) {
      return null;
    }
    const stored = await this.stateStore.findByInstanceId(effect.taskMonitorId);
    const context = stored?.snapshot.context;
    const attemptId =
      effect.type === 'DECIDE_TASK_MONITOR_PERMISSION'
        ? context?.acceptedPermissionAttemptId
        : context?.acceptedSupervisionAttemptId;
    if (
      !attemptId ||
      (attemptId !== execution.effectId &&
        !(
          effect.type === 'DECIDE_TASK_MONITOR_PERMISSION' &&
          attemptId.startsWith(`${execution.effectId}:resumed:`)
        ))
    ) {
      return null;
    }
    return {
      status: 'succeeded',
      outcome: {
        type: 'COORDINATOR_TURN_ENDED',
        taskMonitorId: effect.taskMonitorId,
        attemptId,
      },
    };
  }

  private async finishCoordinator(
    effect: TaskMonitorMachineEffect,
    execution: EffectExecutionIdentity,
    settlement: Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>>,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const result = await settlement;
    if (
      effect.type === 'COORDINATE_TASK_MONITOR_WORK' &&
      effect.cause !== 'RESUME' &&
      effect.cause !== 'JUDGMENT_RESOLVED'
    ) {
      return result;
    }
    const outcome = result.outcome;
    if (
      outcome.type !== 'COORDINATOR_DECISION_INVALID' &&
      outcome.type !== 'SUPERVISION_FAILED' &&
      outcome.type !== 'COORDINATION_FAILED' &&
      outcome.type !== 'MONITOR_PERMISSION_ESCALATED'
    ) {
      return result;
    }
    const accepted = await this.acceptedCoordinatorSettlement(effect, execution);
    if (accepted) {
      return accepted;
    }
    return {
      status: result.status,
      outcome: {
        type: 'COORDINATOR_TURN_ENDED',
        taskMonitorId: outcome.taskMonitorId,
        attemptId: execution.effectId,
        fallback: outcome,
      },
    };
  }

  public async execute(
    effect: TaskMonitorMachineEffect,
    execution: EffectExecutionIdentity,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    if (
      (effect.type === 'EVALUATE_TASK_MONITOR_SETTLED_RUN' ||
        effect.type === 'COORDINATE_TASK_MONITOR_WORK') &&
      effect.correction &&
      this.stateStore
    ) {
      const stored = await this.stateStore.findByInstanceId(effect.taskMonitorId);
      if (
        !stored ||
        typeof stored.snapshot.state === 'string' ||
        stored.snapshot.state.RUNNING.control !== 'ACTIVE'
      ) {
        return {
          status: 'cancelled',
          outcome: {
            type: 'COORDINATOR_CORRECTION_DEFERRED',
            taskMonitorId: effect.taskMonitorId,
            evaluation: effect,
          },
        };
      }
    }
    if (effect.type === 'PROJECT_TASK_MONITOR_OUTCOME_JUDGMENT' && this.stateStore) {
      const stored = await this.stateStore.findByInstanceId(effect.taskMonitorId);
      if (
        !stored ||
        typeof stored.snapshot.state === 'string' ||
        stored.snapshot.state.RUNNING.work !== 'OUTCOME_JUDGMENT' ||
        stored.snapshot.context.coordinatorRecovery?.requestId !== effect.requestId
      ) {
        return {
          status: 'cancelled',
          outcome: {
            type: 'OUTCOME_JUDGMENT_PROJECTION_FAILED',
            taskMonitorId: effect.taskMonitorId,
            requestId: effect.requestId,
            reason: 'Recovery request is no longer pending.',
          },
        };
      }
    }
    switch (effect.type) {
      case 'APPLY_TASK_MONITOR_SUPERVISION_DECISION':
        return this.applySupervision.execute(effect, execution);
      case 'LOAD_TASK_MONITOR':
        return this.load.execute(effect);
      case 'COORDINATE_TASK_MONITOR_WORK':
        return this.finishCoordinator(
          effect,
          execution,
          this.coordination.execute(effect, execution),
        );
      case 'VALIDATE_TASK_MONITOR_LAUNCH':
        return this.validation.execute(effect);
      case 'RECONCILE_TASK_MONITOR_LAUNCH':
        return this.reconciliation.execute(effect);
      case 'PERSIST_TASK_MONITOR_LAUNCH':
        return this.launchPersistence.execute(effect);
      case 'PROJECT_TASK_MONITOR_STARTED':
        return this.startedProjection.execute(effect);
      case 'PROJECT_TASK_MONITOR_LAUNCH_RECOVERY':
        return this.launchRecovery.execute(effect, execution);
      case 'CREATE_TASK_MONITOR_AGENT_SESSION':
        return this.agentSession.execute(effect, execution);
      case 'CREATE_TASK_MONITOR_CONVERSATION':
        return this.conversation.execute(effect);
      case 'START_TASK_MONITOR_RUN':
        return this.run.execute(effect, execution);
      case 'HALT_TASK_MONITOR_CONTROL':
        return this.control.execute(effect);
      case 'PROJECT_TASK_MONITOR_CONTROL_STATUS':
        return this.controlStatusProjection.execute(effect);
      case 'DELIVER_TASK_MONITOR_CONVERSATION_MESSAGE':
      case 'RECONCILE_TASK_MONITOR_CONVERSATION_RESPONSE':
        return this.conversationInput.execute(effect, execution);
      case 'APPLY_TASK_MONITOR_DECISION':
        return this.intervention.execute(effect, execution);
      case 'PROJECT_TASK_MONITOR_INTERVENTION':
        return this.interventionProjection.execute(effect, execution);
      case 'DECIDE_TASK_MONITOR_PERMISSION':
        return this.finishCoordinator(
          effect,
          execution,
          this.permissionDecision.execute(effect, execution),
        );
      case 'WATCH_TASK_MONITOR_PERMISSION_DEADLINE':
        return this.permissionDeadline.execute(effect, execution);
      case 'RECORD_TASK_MONITOR_PERMISSION_DECISION':
        return this.permissionRecord.execute(effect, execution);
      case 'PROJECT_TASK_MONITOR_OUTCOME_JUDGMENT':
        if (!this.outcomeJudgment) throw new Error('Missing Task Monitor recovery judgment owner.');
        return this.outcomeJudgment.execute(effect, execution);
      case 'EVALUATE_TASK_MONITOR_SETTLED_RUN':
        return this.finishCoordinator(
          effect,
          execution,
          this.supervision.execute(effect, execution),
        );
      case 'DELIVER_TASK_MONITOR_REVIEW':
        return this.reviewDelivery.execute(effect, execution);
    }
  }

  private async reconcile(
    effect: TaskMonitorMachineEffect,
    execution: EffectExecutionIdentity,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const accepted = await this.acceptedCoordinatorSettlement(effect, execution);
    if (accepted) {
      return accepted;
    }
    switch (effect.type) {
      case 'COORDINATE_TASK_MONITOR_WORK':
        return this.coordination.recovery.reconcile(effect, execution);
      case 'VALIDATE_TASK_MONITOR_LAUNCH':
        return this.validation.recovery.reconcile(effect);
      case 'PERSIST_TASK_MONITOR_LAUNCH':
        return this.launchPersistence.recovery.reconcile(effect);
      case 'PROJECT_TASK_MONITOR_STARTED':
        return this.startedProjection.recovery.reconcile(effect);
      case 'PROJECT_TASK_MONITOR_LAUNCH_RECOVERY':
        return this.launchRecovery.recovery.reconcile(effect, execution);
      case 'CREATE_TASK_MONITOR_AGENT_SESSION':
        return this.agentSession.recovery.reconcile(effect, execution);
      case 'CREATE_TASK_MONITOR_CONVERSATION':
        return this.conversation.recovery.reconcile(effect);
      case 'START_TASK_MONITOR_RUN':
        return this.run.recovery.reconcile(effect);
      case 'HALT_TASK_MONITOR_CONTROL':
        return this.control.recovery.reconcile(effect);
      case 'PROJECT_TASK_MONITOR_CONTROL_STATUS':
        return this.controlStatusProjection.recovery.reconcile(effect);
      case 'DELIVER_TASK_MONITOR_CONVERSATION_MESSAGE':
      case 'RECONCILE_TASK_MONITOR_CONVERSATION_RESPONSE':
        return this.conversationInput.recovery.reconcile(effect, execution);
      case 'PROJECT_TASK_MONITOR_INTERVENTION':
        return this.interventionProjection.recovery.reconcile(effect);
      case 'DECIDE_TASK_MONITOR_PERMISSION':
        return this.finishCoordinator(
          effect,
          execution,
          this.permissionDecision.recovery.reconcile(effect, execution),
        );
      case 'APPLY_TASK_MONITOR_DECISION':
        return this.intervention.recovery.reconcile(effect);
      case 'PROJECT_TASK_MONITOR_OUTCOME_JUDGMENT':
        if (!this.outcomeJudgment) throw new Error('Missing Task Monitor recovery judgment owner.');
        return this.outcomeJudgment.recovery.reconcile(effect, execution);
      case 'EVALUATE_TASK_MONITOR_SETTLED_RUN':
        return this.supervision.recovery.reconcile(effect, execution);
      case 'DELIVER_TASK_MONITOR_REVIEW':
        return this.reviewDelivery.recovery.reconcile(effect);
      default:
        return this.execute(effect, execution);
    }
  }
}
