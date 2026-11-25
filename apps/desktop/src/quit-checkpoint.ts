import { StructuredServerLogger, type DisclosedOwner } from '@hey-hey/cli/local-supervisor';
import type { NativeSupervisor } from './native-supervisor.ts';

export type QuitReason = 'quit' | 'update';

/** How the person is asked at the checkpoint: native dialogs in the app, scripted in tests. */
export interface QuitConversation {
  /** True only for an explicit "Quit and interrupt". Keep running is the default answer. */
  confirmInterrupt(activeCount: number, reason: QuitReason): Promise<boolean>;
  /** Active work could not be inspected. True to retry; false keeps everything running. */
  retryAfterInspectionFailure(message: string, reason: QuitReason): Promise<boolean>;
  retryAfterShutdownFailure(message: string, reason: QuitReason): Promise<boolean>;
}

export type QuitOutcome = 'stopped' | 'cancelled' | 'kept-running' | 'stop-failed';

function activeRuns(owners: DisclosedOwner[]): number {
  return owners.reduce((sum, item) => sum + item.work.runIds.length, 0);
}

/**
 * The one moment the app may interrupt agent work. It discloses active runs from every registered
 * owner, including a terminal bridge connected to this workspace, defaults to keeping them
 * running, rechecks for new work before interrupting, and only then shuts services down in order.
 * Updates call the same checkpoint before replacing the bundle.
 */
export class QuitCheckpoint {
  private readonly supervisor: NativeSupervisor;
  private readonly conversation: QuitConversation;
  private readonly logger = new StructuredServerLogger({}, { component: 'desktop-quit' });
  private shutdownAuthorized = false;
  private running: Promise<QuitOutcome> | undefined;

  constructor(supervisor: NativeSupervisor, conversation: QuitConversation) {
    this.supervisor = supervisor;
    this.conversation = conversation;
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
      if (disclosed === 'kept-running') {
        return 'kept-running';
      }
      if (disclosed === 'retry') {
        continue;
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
        if (await this.inspectionFailed(error, reason)) {
          continue;
        }
        return 'kept-running';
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
    for (;;) {
      try {
        await this.supervisor.shutdown();
        this.logger.info('local.native.quit', { reason, outcome: 'stopped' });
        return 'stopped';
      } catch (error) {
        this.logger.error('local.native.quit', { reason, outcome: 'shutdown_failed', error });
        const message =
          error instanceof Error ? error.message : 'Hey Hey could not stop the workspace.';
        if (!(await this.conversation.retryAfterShutdownFailure(message, reason))) {
          return 'stop-failed';
        }
      }
    }
  }

  private async inspect(reason: QuitReason): Promise<DisclosedOwner[] | 'retry' | 'kept-running'> {
    try {
      return await this.supervisor.owners.inspect();
    } catch (error) {
      return (await this.inspectionFailed(error, reason)) ? 'retry' : 'kept-running';
    }
  }

  private async inspectionFailed(error: unknown, reason: QuitReason): Promise<boolean> {
    this.logger.error('local.native.quit', { reason, outcome: 'inspection_failed', error });
    const message =
      error instanceof Error ? error.message : 'Active agent work could not be inspected.';
    return this.conversation.retryAfterInspectionFailure(message, reason);
  }
}
