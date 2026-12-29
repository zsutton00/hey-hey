import type { RunStore } from '../run-store';
import type { TaskMonitorStateStore } from '../agents/task-monitor/state-machine/machine';
import type {
  TaskMonitorExecutionPhase,
  VerifiedTaskMonitorInput,
} from '../agents/task-monitor/state-machine/events';
import { LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import type { ServerLogger } from './logger';
import type { PlatformAuth } from './platform-auth-context';
import type { AgentSessionReader } from './monitors/agent-session-reader';
import type { CanonicalSettledTurnMonitorEvent } from './monitors/normalizer';
import type { TurnSupervisionDisposition, TurnSupervisor } from './monitors/turn-supervision-chain';
import type { TaskMonitorStateMachineInputAdapter } from './state-machine-input-adapter';
import { usageLimitProviderFor } from '../agents/task-monitor/usage-limit';
import type { UsageLimitWaitOwner } from '../agents/task-monitor/usage-limit-wait-owner';

type ReleasedTurnInput = Extract<VerifiedTaskMonitorInput, { source: 'EXECUTION_TURN_RELEASED' }>;

/** Work states in which a usage-limit stop is the watched session's, and can be waited out. */
const USAGE_LIMIT_WORK = new Set(['OBSERVING_RUN', 'AWAITING_REVIEW']);

const executionPhase = (promptType: string): TaskMonitorExecutionPhase | null => {
  switch (promptType) {
    case LocalPromptType.Quick:
    case LocalPromptType.FreeForm:
    case LocalPromptType.CodingFreeform:
    case LocalPromptType.Implement:
      return 'IMPLEMENTATION';
    case LocalPromptType.CodeReview:
      return 'REVIEW';
    default:
      return null;
  }
};

/** Owns the released settled-Turn handoff into the addressed Task Monitor machine. */
export class TaskMonitorSettlementMachineAdapter implements TurnSupervisor {
  public readonly id = 'TASK_MONITOR' as const;

  public constructor(
    private readonly agentSessionReader: AgentSessionReader,
    private readonly runStore: RunStore,
    private readonly stateStore: TaskMonitorStateStore,
    private readonly inputAdapter: TaskMonitorStateMachineInputAdapter,
    private readonly logger: ServerLogger,
    private readonly usageLimitWaits: UsageLimitWaitOwner,
  ) {}

  public async invoke(
    event: CanonicalSettledTurnMonitorEvent,
    auth: PlatformAuth,
  ): Promise<TurnSupervisionDisposition> {
    void auth;
    const input = await this.releasedInputFrom(event);
    if (input === null) {
      return {
        status: 'RELEASED',
        supervisor: this.id,
        reason: 'TASK_MONITOR_NOT_APPLICABLE',
      };
    }

    try {
      if (await this.waitedOutUsageLimit(input)) {
        return { status: 'HANDLED', supervisor: this.id };
      }

      const result = await this.inputAdapter.admitVerified(input);
      this.logger[result.status === 'rejected' ? 'warn' : 'info'](
        'task_monitor.settlement.admission.completed',
        {
          taskMonitorId: input.taskMonitorId,
          runId: input.runId,
          agentSessionId: input.agentSessionId,
          turnId: input.turnId,
          status: result.status,
          ...(result.status === 'rejected' ? { code: result.code, reason: result.reason } : {}),
        },
      );
      if (result.status === 'accepted' || result.status === 'replayed') {
        return { status: 'HANDLED', supervisor: this.id };
      }
      if (result.code === 'unsupported_initial_event' || result.code === 'transition_rejected') {
        return {
          status: 'RELEASED',
          supervisor: this.id,
          reason: 'TASK_MONITOR_INPUT_IRRELEVANT',
        };
      }
      return { status: 'FAILED', supervisor: this.id, reason: result.reason };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error('task_monitor.settlement.admission.failed', {
        agentSessionId: event.agentSessionId,
        turnId: event.turnId,
        error: reason,
      });
      return { status: 'FAILED', supervisor: this.id, reason };
    }
  }

  /**
   * A turn the provider runner stopped on a usage limit is not a failure: it goes to the wait owner
   * instead of the machine, so neither the coordinator, the kind's acceptance nor the failure rules
   * see it. Only the runner's structured classification counts, never the error text.
   */
  private async waitedOutUsageLimit(input: ReleasedTurnInput): Promise<boolean> {
    const provider = usageLimitProviderFor(input.failureReason);
    if (provider === null || input.terminalOutcome !== 'FAILED') {
      return false;
    }

    const instance = await this.stateStore.findByInstanceId(input.taskMonitorId);
    const state = instance?.snapshot.state;
    const running = typeof state === 'object' ? state.RUNNING : null;
    if (!instance || running === null || !USAGE_LIMIT_WORK.has(running.work)) {
      this.logger.info('task_monitor.settlement.usage_limit.not_waitable', {
        taskMonitorId: input.taskMonitorId,
        agentSessionId: input.agentSessionId,
        turnId: input.turnId,
        provider,
        work: running?.work ?? null,
      });
      return false;
    }

    await this.usageLimitWaits.recordLimit({
      provider,
      snapshot: instance.snapshot,
      runId: input.runId,
      agentSessionId: input.agentSessionId,
      turnId: input.turnId,
      settledAt: input.settledAt,
    });
    return true;
  }

  private async releasedInputFrom(
    event: CanonicalSettledTurnMonitorEvent,
  ): Promise<ReleasedTurnInput | null> {
    const phase = executionPhase(event.promptType);
    if (phase === null) {
      this.logger.debug('task_monitor.settlement.prompt_type.inapplicable', {
        agentSessionId: event.agentSessionId,
        turnId: event.turnId,
        promptType: event.promptType,
      });
      return null;
    }

    const session = await this.agentSessionReader.readAgentSession(event.agentSessionId);
    const taskMonitorId =
      session?.config?.type === 'CODING_SESSION' && session.config.version === 'v2'
        ? session.config.taskMonitorId
        : undefined;
    if (!taskMonitorId) {
      this.logger.debug('task_monitor.settlement.owner.not_found', {
        agentSessionId: event.agentSessionId,
        turnId: event.turnId,
      });
      return null;
    }

    const instance = await this.stateStore.findByInstanceId(taskMonitorId);
    const activeRunAgentSessionId = instance?.snapshot.context.activeRunAgentSessionId ?? null;
    if (
      !instance ||
      instance.snapshot.identity.machineType !== 'TASK_MONITOR' ||
      activeRunAgentSessionId !== event.agentSessionId
    ) {
      this.logger.warn('task_monitor.settlement.owner.stale', {
        taskMonitorId,
        agentSessionId: event.agentSessionId,
        activeRunAgentSessionId,
        turnId: event.turnId,
      });
      return null;
    }

    const runId = this.runStore.lookupByAgentSessionId(event.agentSessionId);
    if (runId === null) {
      this.logger.warn('task_monitor.settlement.run.not_found', {
        taskMonitorId,
        agentSessionId: event.agentSessionId,
        turnId: event.turnId,
      });
      return null;
    }

    return {
      source: 'EXECUTION_TURN_RELEASED' as const,
      phase,
      identity: { machineType: 'TASK_MONITOR' as const, instanceId: taskMonitorId },
      ingressId: `settled-turn:${event.turnId}`,
      taskMonitorId,
      runId,
      agentSessionId: event.agentSessionId,
      turnId: event.turnId,
      settledAt: event.settledAt,
      terminalOutcome: event.terminalOutcome,
      ...(event.failureReason ? { failureReason: event.failureReason } : {}),
      completedAssistantMessageId: event.completedAssistantMessageId,
      reports: event.reports,
    };
  }
}
