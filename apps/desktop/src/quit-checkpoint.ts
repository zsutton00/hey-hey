import {
  StructuredServerLogger,
  type BundleInstallation,
  type DisclosedOwner,
  type LocalLifecycleOwners,
} from '@hey-hey/cli/local-supervisor';
import { SHUTDOWN_BUDGET_MS } from './native-supervisor.ts';
import { ChildStopError } from './process-identity.ts';
import type { NativeService } from './profile.ts';

export type QuitReason = 'quit' | 'update';

/** How the person is asked at the checkpoint: native dialogs in the app, scripted in tests. */
export interface QuitConversation {
  /** True only for an explicit "Quit and interrupt". Keep running is the default answer. */
  confirmInterrupt(activeCount: number, reason: QuitReason): Promise<boolean>;
  /** Shutdown has begun: the app should disappear now rather than wait for its services. */
  leaving?(reason: QuitReason): void;
}

/** What the checkpoint stops: the supervisor in the app, a fake in tests. */
export interface StoppableWorkspace {
  readonly holdsLock: boolean;
  readonly owners: Pick<LocalLifecycleOwners<BundleInstallation>, 'inspect' | 'stop'>;
  /** The service whose stop is in progress, if any. */
  readonly stopping: NativeService | undefined;
  /** Cancels a startup in progress and waits, within its own bound, for it to settle. */
  settleStartup(): Promise<void>;
  /**
   * Stops every service in order and releases the lock after confirmed exit. `ownersStopped`:
   * every lifecycle owner confirmed it stopped its agent work.
   */
  shutdown(ownersStopped: boolean): Promise<void>;
}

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
  private readonly supervisor: StoppableWorkspace;
  private readonly conversation: QuitConversation;
  private readonly logger = new StructuredServerLogger({}, { component: 'desktop-quit' });
  private shutdownAuthorized = false;
  /** True only after the lifecycle owners confirmed they stopped agent work. */
  private ownersStopped = false;
  private running: Promise<QuitOutcome> | undefined;

  private readonly deadlineMs: number;

  /**
   * `deadlineMs` defaults to the supervisor's shutdown budget, which every service's own stop
   * deadlines fit inside. Past it the app leaves anyway; the next launch recovers leftovers.
   */
  constructor(
    supervisor: StoppableWorkspace,
    conversation: QuitConversation,
    deadlineMs = SHUTDOWN_BUDGET_MS,
  ) {
    this.supervisor = supervisor;
    this.conversation = conversation;
    this.deadlineMs = deadlineMs;
  }

  /**
   * An explicit quit: runs the checkpoint and calls `exit` once shutdown is confirmed or its
   * deadline has passed. Quit always completes unless the person keeps their runs going.
   */
  async quit(exit: () => void): Promise<QuitOutcome> {
    const outcome = await this.run('quit');
    if (outcome !== 'cancelled') {
      exit();
    }
    return outcome;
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
        // Unconfirmed (failed or timed out): the bridge may still be finishing its runs, so it
        // gets its full stop rather than the short exit wait.
        this.ownersStopped = false;
        this.logger.error('local.native.quit', { reason, outcome: 'owner_stop_failed', error });
        return this.stop(reason);
      }
      if (!stopped) {
        // New work appeared after the disclosure: ask again with the current count.
        this.logger.info('local.native.quit', { reason, outcome: 'rechecked' });
        continue;
      }

      this.ownersStopped = true;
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
    // Startup settles first, within its own share of the budget; the service-stop timer starts
    // only after that, with whatever the budget has left.
    const began = Date.now();
    await this.supervisor.settleStartup();
    const remainingMs = Math.max(0, this.deadlineMs - (Date.now() - began));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'timed-out'>((resolve) => {
      timer = setTimeout(() => resolve('timed-out'), remainingMs);
    });
    try {
      const result = await Promise.race([this.supervisor.shutdown(this.ownersStopped), deadline]);
      if (result === 'timed-out') {
        const service = this.supervisor.stopping;
        this.logger.error('local.native.quit', {
          reason,
          outcome: 'stop_unconfirmed',
          deadlineMs: this.deadlineMs,
          ...(service ? { service } : {}),
          error: new ChildStopError(service ?? 'the workspace'),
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
