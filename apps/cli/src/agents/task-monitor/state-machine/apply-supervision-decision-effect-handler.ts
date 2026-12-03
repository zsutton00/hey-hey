import type { ServerLogger } from '../../../server/logger';
import type {
  EffectExecutionIdentity,
  EffectHandler,
  EffectSettlement,
} from '../../../state-machine';
import type { ApplyTaskMonitorSupervisionDecisionEffect } from './effects';
import type { TaskMonitorMachineEffectOutcome } from './events';
import type { TaskMonitorCoordinationEffectHandler } from './monitor-effect-handlers';
import type { TaskMonitorSettledRunEvaluationEffectHandler } from './supervision-effect-handlers';

/** Carries out the decision and the message writes committed by the machine. */
export class TaskMonitorApplySupervisionDecisionEffectHandler implements EffectHandler<
  ApplyTaskMonitorSupervisionDecisionEffect,
  TaskMonitorMachineEffectOutcome
> {
  public readonly recovery = { strategy: 'retry' as const };

  public constructor(
    private readonly supervision: TaskMonitorSettledRunEvaluationEffectHandler,
    private readonly coordination: TaskMonitorCoordinationEffectHandler,
    private readonly logger: ServerLogger,
  ) {}

  public async execute(
    effect: ApplyTaskMonitorSupervisionDecisionEffect,
    execution: EffectExecutionIdentity,
  ): Promise<EffectSettlement<TaskMonitorMachineEffectOutcome>> {
    const evaluation = effect.evaluation;
    let result: EffectSettlement<TaskMonitorMachineEffectOutcome>;
    try {
      result =
        evaluation.type === 'EVALUATE_TASK_MONITOR_SETTLED_RUN'
          ? await this.supervision.applyAcceptedEvaluation(effect, evaluation, execution)
          : await this.coordination.applyAcceptedCoordination(effect, evaluation, execution);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      result = {
        status: 'failed',
        outcome:
          evaluation.type === 'EVALUATE_TASK_MONITOR_SETTLED_RUN'
            ? {
                type: 'SUPERVISION_FAILED',
                taskMonitorId: effect.taskMonitorId,
                runId: evaluation.runId,
                agentSessionId: evaluation.agentSessionId,
                reason,
              }
            : { type: 'COORDINATION_FAILED', taskMonitorId: effect.taskMonitorId, reason },
      };
    }
    if ('reason' in result.outcome && result.status === 'failed') {
      this.logger.error('task_monitor.supervision_decision.apply_failed', {
        taskMonitorId: effect.taskMonitorId,
        effectId: execution.effectId,
        coordinatorAttemptId: effect.coordinatorAttemptId,
        action: effect.decision.action,
        reason: result.outcome.reason,
      });
    }
    return result;
  }
}
