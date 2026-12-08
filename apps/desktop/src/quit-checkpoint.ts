import { StructuredServerLogger, type DisclosedOwner } from '@hey-hey/cli/local-supervisor';
import type { NativeSupervisor } from './native-supervisor.ts';

export type QuitReason = 'quit' | 'update';

/** How the person is asked at the checkpoint: native dialogs in the app, scripted in tests. */
export interface QuitConversation {
  /** True only for an explicit "Quit and interrupt". Keep running is the default answer. */
  confirmInterrupt(activeCount: number, reason: QuitReason): Promise<boolean>;
  /** Shutdown has begun: the app should disappear now rather than wait for its services. */
  leaving?(reason: QuitReason): void;
}

/** Longest the app keeps itself alive stopping services; the next launch recovers leftovers. */
const SHUTDOWN_DEADLINE_MS = 20_000;

export type QuitOutcome = 'stopped' | 'cancelled' | 'stop-failed';

function activeRuns(owners: DisclosedOwner[]): number {
  return owners.reduce((sum, item) => sum + item.work.runIds.length, 0);
}

/**
 * The one moment the app may interrupt agent work. It discloses active runs from every registered
 * owner, including a terminal bridge connected to this workspace, defaults to keeping them
 * running, rechecks for new work before interrupting, and only then shuts services down in order.
 * Updates call the same checkpoint before replacing the bundle. A failed check or shutdown is logged
 * and never shown to the person or used as a reason to keep the app open.
 */
export class QuitCheckpoint {
  private readonly supervisor: NativeSupervisor;
  private readonly conversation: QuitConversation;
  private readonly logger = new StructuredServerLogger({}, { component: 'desktop-quit' });
  private shutdownAuthorized = false;
  private running: Promise<QuitOutcome> | undefined;

  private readonly deadlineMs: number;

  constructor(
    supervisor: NativeSupervisor,
    conversation: QuitConversation,
    deadlineMs = SHUTDOWN_DEADLINE_MS,
  ) {
    this.supervisor = supervisor;
    this.conversation = conversation;
    this.deadlineMs = deadlineMs;
  }

  /** Resolves 'stopped' only when every service has stopped and the lock is released. */
  run(reason: QuitReason): Promise<QuitOutcome> {
    this.running ??= this.pass(reason).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async pass(reason: QuitReason): Promise<QuitOutcome> {
    if (this.shutdownAuthorized || !this.supervisor.holdsLock) {
      return this.stop(reason);
    }
    for (;;) {
      const disclosed = await this.inspect(reason);
      if (!disclosed) {
        return this.stop(reason);
      }

      const activeCount = activeRuns(disclosed);
      if (activeCount > 0 && !(await this.conversation.confirmInterrupt(activeCount, reason))) {
        this.logger.info('local.native.quit', { reason, outcome: 'cancelled', activeCount });
        return 'cancelled';
      }

      let stopped: boolean;
      try {
        stopped = await this.supervisor.owners.stop(disclosed);
      } catch (error) {
        this.logger.error('local.native.quit', { reason, outcome: 'owner_stop_failed', error });
        return this.stop(reason);
      }
      if (!stopped) {
        // New work appeared after the disclosure: ask again with the current count.
        this.logger.info('local.native.quit', { reason, outcome: 'rechecked' });
        continue;
      }

      this.logger.info('local.native.quit', {
        reason,
        outcome: 'authorized',
        activeCount,
      });
      return this.stop(reason);
    }
  }

  private async stop(reason: QuitReason): Promise<QuitOutcome> {
    this.shutdownAuthorized = true;
    this.conversation.leaving?.(reason);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'timed-out'>((resolve) => {
      timer = setTimeout(() => resolve('timed-out'), this.deadlineMs);
    });
    try {
      const result = await Promise.race([this.supervisor.shutdown(), deadline]);
      if (result === 'timed-out') {
        this.logger.error('local.native.quit', {
          reason,
          outcome: 'shutdown_timed_out',
          deadlineMs: this.deadlineMs,
        });
        return 'stop-failed';
      }
      this.logger.info('local.native.quit', { reason, outcome: 'stopped' });
      return 'stopped';
    } catch (error) {
      this.logger.error('local.native.quit', { reason, outcome: 'shutdown_failed', error });
      return 'stop-failed';
    } finally {
      clearTimeout(timer);
    }
  }

  /** Active runs, or undefined when they could not be checked; the quit then goes ahead. */
  private async inspect(reason: QuitReason): Promise<DisclosedOwner[] | undefined> {
    try {
      return await this.supervisor.owners.inspect();
    } catch (error) {
      this.logger.error('local.native.quit', { reason, outcome: 'inspection_failed', error });
      return undefined;
    }
  }
}
