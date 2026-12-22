import { randomUUID } from 'node:crypto';
import type {
  CliReadProviderUsageResult,
  MonitorCommandBody1 as MonitorCommandBody,
} from '@hey-hey/contracts/agent-bridge';
import type { MachineSnapshot } from '../../state-machine';
import type { ServerLogger } from '../../server/logger';
import type { LocalAgentService } from '../../server/local-agent-service';
import type { PlatformAuthContext } from '../../server/platform-auth-context';
import type { TaskMonitorStateMachineInputAdapter } from '../../server/state-machine-input-adapter';
import type { ProviderUsage } from '../../provider-usage/provider-usage';
import type { TaskMonitorMachineContext } from './state-machine/context';
import type {
  TaskMonitorMachineRuntime,
  TaskMonitorMachineState,
  TaskMonitorStateStore,
} from './state-machine/machine';
import type { TaskMonitorGuidanceEffect } from './state-machine/task-monitor-guidance-effect';
import { usageLimitResetTime, type UsageLimitProvider } from './usage-limit';
import { UsageLimitWaitStore, type UsageLimitWaitRecord } from './usage-limit-wait-store';

type Snapshot = MachineSnapshot<string, TaskMonitorMachineState, TaskMonitorMachineContext>;
type RunningRegions = Extract<TaskMonitorMachineState, { RUNNING: unknown }>['RUNNING'];

/** The one message the monitor sends a session that stopped on a usage limit. */
export const USAGE_LIMIT_CONTINUE_MESSAGE = 'please continue';

/** Work states in which the monitor is watching the node's session it may continue. */
const WAITING_WORK = new Set(['OBSERVING_RUN', 'AWAITING_REVIEW']);

/** setTimeout holds at most this delay; a longer wait re-arms when the timer fires. */
const MAX_TIMER_MS = 2_147_483_647;
const SEND_RETRY_MS = 60_000;

export interface UsageLimitSettlement {
  readonly provider: UsageLimitProvider;
  readonly snapshot: Snapshot;
  readonly runId: string;
  readonly agentSessionId: string;
  readonly turnId: string;
  readonly settledAt: string;
}

/** What a user's Resume does while the monitor waits on a usage limit. */
export type UsageLimitResume =
  | { readonly kind: 'NOT_WAITING' }
  | { readonly kind: 'CONTINUING' }
  | { readonly kind: 'ADMIT_CONTINUE'; readonly command: MonitorCommandBody };

const runningOf = (snapshot: Snapshot): RunningRegions | null =>
  typeof snapshot.state === 'object' ? snapshot.state.RUNNING : null;

/** A wait applies only while the monitor still watches the session that stopped. */
const whyWaitEnded = (snapshot: Snapshot | null, record: UsageLimitWaitRecord): string | null => {
  if (snapshot === null) {
    return 'MONITOR_NOT_FOUND';
  }
  const running = runningOf(snapshot);
  if (running === null) {
    return 'MONITOR_NOT_RUNNING';
  }
  if (snapshot.context.activeRunAgentSessionId !== record.agentSessionId) {
    return 'ACTIVE_SESSION_CHANGED';
  }
  if (!WAITING_WORK.has(running.work)) {
    return 'MONITOR_LEFT_SESSION';
  }
  return null;
};

/** A pause for an unknown reset is saved before it is committed, so a restart can fall between. */
const isPauseOutstanding = (snapshot: Snapshot, record: UsageLimitWaitRecord): boolean =>
  record.status === 'NO_RESET_TIME' && runningOf(snapshot)?.control === 'ACTIVE';

/** The wait the published monitor state shows for a committed snapshot, if one applies to it. */
export const applicableUsageLimitWait = (
  snapshot: Snapshot,
  record: UsageLimitWaitRecord | null,
): UsageLimitWaitRecord | null => {
  if (record === null || whyWaitEnded(snapshot, record) !== null) {
    return null;
  }
  return isPauseOutstanding(snapshot, record) ? null : record;
};

const freshUsage = (
  result: CliReadProviderUsageResult,
  provider: UsageLimitProvider,
): ProviderUsage | null => {
  const reading = result.providers.find((entry) => entry.provider === provider);
  if (!reading || reading.status !== 'reported') {
    return null;
  }

  return {
    provider: reading.provider,
    observedAt: reading.observedAt,
    fiveHour: reading.fiveHour,
    weekly: reading.weekly,
  };
};

export interface UsageLimitWaitOwnerDependencies {
  readonly directory: string;
  readonly agentService: LocalAgentService;
  readonly authContext: PlatformAuthContext;
  readonly guidanceEffect: TaskMonitorGuidanceEffect;
  readonly logger: ServerLogger;
  readonly now?: () => number;
}

/**
 * Owns a monitor's wait for a provider usage limit to reset. A session that stopped on a usage
 * limit is not failed: the wait is saved beside the machine, the published state shows when the
 * session continues, and at that time the same session receives one "please continue". The
 * machine stays watching the session, so a CLI on an earlier release still reads its store.
 */
export class UsageLimitWaitOwner {
  private readonly store: UsageLimitWaitStore;
  private readonly now: () => number;
  private readonly waits = new Map<string, UsageLimitWaitRecord>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly sending = new Set<string>();
  private stateStore: TaskMonitorStateStore | null = null;
  private inputAdapter: TaskMonitorStateMachineInputAdapter | null = null;
  private stopWatching: (() => void) | null = null;
  private loading: Promise<unknown> = Promise.resolve();

  public constructor(private readonly dependencies: UsageLimitWaitOwnerDependencies) {
    this.store = new UsageLimitWaitStore(dependencies.directory, dependencies.logger);
    this.now = dependencies.now ?? Date.now;
  }

  /** The wait recorded for a monitor, read when its state is published. */
  public waitFor(taskMonitorId: string): UsageLimitWaitRecord | null {
    return this.waits.get(taskMonitorId) ?? null;
  }

  /** Resolves once the saved waits can be read through `waitFor`; a load failure also resolves. */
  public async restored(): Promise<void> {
    await this.loading;
  }

  /**
   * Connects the machine once its input path exists, then restores every saved wait: waits the
   * machine has left are dropped, the rest are re-armed and any already due is acted on now. A
   * pause for an unknown reset that never committed is applied.
   */
  public async connect(
    runtime: TaskMonitorMachineRuntime,
    stateStore: TaskMonitorStateStore,
    inputAdapter: TaskMonitorStateMachineInputAdapter,
  ): Promise<void> {
    this.stateStore = stateStore;
    this.inputAdapter = inputAdapter;
    this.stopWatching ??= runtime.onTransitionCommitted(null, (snapshot) => {
      this.reconcile(snapshot);
    });

    const loading = this.store.listAll().then((saved) => {
      for (const record of saved) {
        this.waits.set(record.taskMonitorId, record);
      }
      return saved;
    });
    // The caller of connect() reports the failure.
    this.loading = loading.catch(() => undefined);

    const records = await loading;
    for (const record of records) {
      const instance = await stateStore.findByInstanceId(record.taskMonitorId);
      const snapshot = instance?.snapshot ?? null;
      this.reconcile(snapshot, record.taskMonitorId);
      if (snapshot !== null && this.waits.has(record.taskMonitorId)) {
        await this.restorePause(snapshot, record);
      }
    }
    this.dependencies.logger.info('task_monitor.usage_limit.restored', {
      restored: records.length,
      waiting: this.waits.size,
    });
  }

  public dispose(): void {
    this.stopWatching?.();
    this.stopWatching = null;
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }

  /**
   * Records a usage-limit stop in place of the failure rules, from a fresh Provider Usage reading.
   * With a known reset the monitor waits; without one it pauses and says why. Never guesses.
   */
  public async recordLimit(settlement: UsageLimitSettlement): Promise<void> {
    const { snapshot } = settlement;
    const taskMonitorId = snapshot.context.taskMonitorId;
    const logContext = {
      taskMonitorId,
      agentSessionId: settlement.agentSessionId,
      runId: settlement.runId,
      turnId: settlement.turnId,
      provider: settlement.provider,
    };
    const existing = this.waits.get(taskMonitorId);
    if (existing?.turnId === settlement.turnId) {
      this.dependencies.logger.debug('task_monitor.usage_limit.already_recorded', logContext);
      return;
    }

    this.dependencies.logger.info('task_monitor.usage_limit.recognised', logContext);
    const reset = usageLimitResetTime(
      await this.readUsage(settlement.provider),
      new Date(this.now()),
    );
    const selectedTaskId = snapshot.context.selectedTaskId;
    if (selectedTaskId === null) {
      throw new Error('A usage-limit stop reached a monitor with no selected task.');
    }

    const record: UsageLimitWaitRecord = {
      taskMonitorId,
      taskId: selectedTaskId,
      agentSessionId: settlement.agentSessionId,
      runId: settlement.runId,
      turnId: settlement.turnId,
      provider: settlement.provider,
      status: reset.status === 'KNOWN' ? 'WAITING' : 'NO_RESET_TIME',
      continueAt: reset.status === 'KNOWN' ? reset.continueAt : null,
      continueId: randomUUID(),
      progress: 'PENDING',
      stoppedAt: settlement.settledAt,
      recordedAt: new Date(this.now()).toISOString(),
    };
    this.clearTimer(taskMonitorId);
    await this.save(record);

    if (reset.status === 'KNOWN') {
      this.dependencies.logger.info('task_monitor.usage_limit.wait_recorded', {
        ...logContext,
        continueAt: reset.continueAt,
      });
      await this.admit(taskMonitorId, 'CHANGED');
      return;
    }

    this.dependencies.logger.warn('task_monitor.usage_limit.paused_without_reset_time', {
      ...logContext,
      cause: reset.cause,
    });
    await this.admit(taskMonitorId, 'PAUSE');
  }

  /**
   * A user's Resume while waiting continues the session now. Under active control the owner sends
   * at once; a paused monitor is continued first, without asking the coordinator to re-assess.
   */
  public async resume(command: MonitorCommandBody): Promise<UsageLimitResume> {
    const taskMonitorId = command.target.workItemId;
    const record = this.waits.get(taskMonitorId);
    const instance = record ? await this.stateStore?.findByInstanceId(taskMonitorId) : null;
    const snapshot = instance?.snapshot ?? null;
    if (!record || snapshot === null || whyWaitEnded(snapshot, record) !== null) {
      return { kind: 'NOT_WAITING' };
    }

    await this.save({
      ...record,
      status: 'WAITING',
      continueAt: new Date(this.now()).toISOString(),
    });
    const control = runningOf(snapshot)?.control;
    this.dependencies.logger.info('task_monitor.usage_limit.resume_requested', {
      taskMonitorId,
      agentSessionId: record.agentSessionId,
      commandId: command.commandId,
      control,
    });
    this.clearTimer(taskMonitorId);
    if (control === 'PAUSED' || control === 'PAUSING') {
      const continued: MonitorCommandBody = { ...command, command: { cause: 'CONTINUE' } };
      return { kind: 'ADMIT_CONTINUE', command: continued };
    }

    this.reconcile(snapshot);
    return { kind: 'CONTINUING' };
  }

  /** A failure is logged here so it never stops the other monitors' waits from being restored. */
  private async restorePause(snapshot: Snapshot, record: UsageLimitWaitRecord): Promise<void> {
    if (!isPauseOutstanding(snapshot, record)) {
      return;
    }

    const logContext = {
      taskMonitorId: record.taskMonitorId,
      agentSessionId: record.agentSessionId,
    };
    this.dependencies.logger.info('task_monitor.usage_limit.pause_restored', logContext);
    try {
      await this.admit(record.taskMonitorId, 'PAUSE');
    } catch (error) {
      this.dependencies.logger.error('task_monitor.usage_limit.pause_restore_failed', {
        ...logContext,
        code: 'USAGE_LIMIT_PAUSE_RESTORE_FAILED',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Drops a wait the machine has left, and arms or acts on one it still holds. */
  private reconcile(
    snapshot: Snapshot | null,
    taskMonitorId = snapshot?.identity.instanceId,
  ): void {
    if (taskMonitorId === undefined) {
      return;
    }
    const record = this.waits.get(taskMonitorId);
    if (!record) {
      return;
    }

    const ended = whyWaitEnded(snapshot, record);
    if (ended !== null) {
      this.drop(record, ended);
      return;
    }
    if (record.status === 'WAITING') {
      this.arm(record);
    }
  }

  private arm(record: UsageLimitWaitRecord): void {
    const taskMonitorId = record.taskMonitorId;
    if (this.timers.has(taskMonitorId) || this.sending.has(taskMonitorId)) {
      return;
    }

    const remainingMs = Math.max(0, Date.parse(record.continueAt ?? '') - this.now());
    this.armIn(taskMonitorId, Number.isFinite(remainingMs) ? remainingMs : 0);
    this.dependencies.logger.debug('task_monitor.usage_limit.timer_armed', {
      taskMonitorId,
      continueAt: record.continueAt,
      remainingMs,
    });
  }

  private armIn(taskMonitorId: string, delayMs: number): void {
    this.clearTimer(taskMonitorId);
    const timer = setTimeout(
      () => {
        this.timers.delete(taskMonitorId);
        void this.continueWhenDue(taskMonitorId);
      },
      Math.min(delayMs, MAX_TIMER_MS),
    );
    timer.unref();
    this.timers.set(taskMonitorId, timer);
  }

  private clearTimer(taskMonitorId: string): void {
    const timer = this.timers.get(taskMonitorId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(taskMonitorId);
    }
  }

  /** Sends the one "please continue" once the reset is due and the monitor is active. */
  private async continueWhenDue(taskMonitorId: string): Promise<void> {
    const record = this.waits.get(taskMonitorId);
    if (!record || record.status !== 'WAITING' || this.sending.has(taskMonitorId)) {
      return;
    }
    if (Date.parse(record.continueAt ?? '') > this.now()) {
      this.arm(record);
      return;
    }

    const instance = await this.stateStore?.findByInstanceId(taskMonitorId);
    const snapshot = instance?.snapshot ?? null;
    const ended = whyWaitEnded(snapshot, record);
    if (ended !== null || snapshot === null) {
      this.drop(record, ended ?? 'MONITOR_NOT_FOUND');
      return;
    }
    if (runningOf(snapshot)?.control !== 'ACTIVE') {
      // A paused monitor continues when the user resumes it.
      this.dependencies.logger.info('task_monitor.usage_limit.continue_deferred', {
        taskMonitorId,
        control: runningOf(snapshot)?.control,
      });
      return;
    }

    this.sending.add(taskMonitorId);
    try {
      await this.sendContinue(record, snapshot.context);
    } catch (error) {
      this.dependencies.logger.error('task_monitor.usage_limit.continue_failed', {
        taskMonitorId,
        agentSessionId: record.agentSessionId,
        continueId: record.continueId,
        code: 'USAGE_LIMIT_CONTINUE_FAILED',
        error: error instanceof Error ? error.message : String(error),
        retryInMs: SEND_RETRY_MS,
      });
      this.armIn(taskMonitorId, SEND_RETRY_MS);
    } finally {
      this.sending.delete(taskMonitorId);
    }
  }

  private async sendContinue(
    record: UsageLimitWaitRecord,
    context: TaskMonitorMachineContext,
  ): Promise<void> {
    const sending = { ...record, progress: 'SENDING' as const };
    await this.save(sending);

    if (!context.organizationId || !context.projectId || !context.conversationId) {
      throw new Error(
        'The monitor has no organization, project or session conversation to continue.',
      );
    }
    const auth = await this.dependencies.authContext.resolve(context.projectId);
    if (auth?.organizationId !== context.organizationId || auth.projectId !== context.projectId) {
      throw new Error('The platform identity for the monitor project is unavailable.');
    }

    const messageId = await this.dependencies.guidanceEffect.send(
      auth,
      {
        taskMonitorId: record.taskMonitorId,
        agentSessionId: record.agentSessionId,
        authorityCommandId: context.authorityCommandId,
      },
      context.conversationId,
      USAGE_LIMIT_CONTINUE_MESSAGE,
      record.continueId,
    );
    this.dependencies.logger.info('task_monitor.usage_limit.continue_sent', {
      taskMonitorId: record.taskMonitorId,
      agentSessionId: record.agentSessionId,
      provider: record.provider,
      continueId: record.continueId,
      messageId,
    });

    // A limit hit again by the continued turn may already have replaced this wait.
    if (this.waits.get(record.taskMonitorId)?.continueId === record.continueId) {
      await this.remove(record.taskMonitorId);
      await this.admit(record.taskMonitorId, 'CHANGED');
    }
  }

  private drop(record: UsageLimitWaitRecord, reason: string): void {
    this.dependencies.logger.info('task_monitor.usage_limit.wait_dropped', {
      taskMonitorId: record.taskMonitorId,
      agentSessionId: record.agentSessionId,
      reason,
    });
    void this.remove(record.taskMonitorId).catch((error: unknown) => {
      this.dependencies.logger.error('task_monitor.usage_limit.remove_failed', {
        taskMonitorId: record.taskMonitorId,
        code: 'USAGE_LIMIT_WAIT_REMOVE_FAILED',
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  /** The saved file is written first so a restart never loses what the state shows. */
  private async save(record: UsageLimitWaitRecord): Promise<void> {
    await this.store.save(record);
    this.waits.set(record.taskMonitorId, record);
  }

  /** The state stops showing the wait first, so a removal that fails only leaves a stale file. */
  private async remove(taskMonitorId: string): Promise<void> {
    this.waits.delete(taskMonitorId);
    this.clearTimer(taskMonitorId);
    await this.store.remove(taskMonitorId);
  }

  private async readUsage(provider: UsageLimitProvider): Promise<ProviderUsage | null> {
    try {
      return freshUsage(await this.dependencies.agentService.readProviderUsage(), provider);
    } catch (error) {
      this.dependencies.logger.warn('task_monitor.usage_limit.usage_read_failed', {
        provider,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async admit(taskMonitorId: string, change: 'CHANGED' | 'PAUSE'): Promise<void> {
    const inputAdapter = this.inputAdapter;
    if (inputAdapter === null) {
      throw new Error('The Task Monitor input path is not connected.');
    }

    const result = await inputAdapter.admitVerified({
      source: 'USAGE_LIMIT_WAIT',
      identity: { machineType: 'TASK_MONITOR', instanceId: taskMonitorId },
      ingressId: `usage-limit-wait:${change}:${randomUUID()}`,
      taskMonitorId,
      change,
    });
    if (result.status === 'rejected') {
      this.dependencies.logger.warn('task_monitor.usage_limit.admission_rejected', {
        taskMonitorId,
        change,
        code: result.code,
        reason: result.reason,
      });
    }
  }
}
