import type { TaskMonitorCoordinatorValidationFailure } from '@hey-hey/contracts/agent-bridge';
import type { ServerLogger } from '../../server/logger';
import type {
  SettledTurnMonitorEvent,
  TaskMonitorManagedTurnRuntime,
} from '../../server/task-monitor-managed-turn-runtime';
import type { ManagedTurnTerminalOutcome } from '../../turn/turn';

export type TaskMonitorDecisionResult =
  | {
      status: 'INVALID';
      reason: string;
      failure?: TaskMonitorCoordinatorValidationFailure;
    }
  | {
      status: 'TURN_SETTLED';
      terminalOutcome: ManagedTurnTerminalOutcome;
      /** Why the coordinator Turn failed, when its runner reported a cause. */
      failureReason?: string;
    };

/** States why a coordinator Turn ended without a decision, including the runner's cause when known. */
export const describeSettledWithoutDecision = (
  coordinator: string,
  result: Extract<TaskMonitorDecisionResult, { status: 'TURN_SETTLED' }>,
): string => {
  const settled = `${coordinator} settled without a decision (${result.terminalOutcome})`;

  return result.failureReason ? `${settled}: ${result.failureReason}` : `${settled}.`;
};

interface PendingWaiter {
  resolve: (result: TaskMonitorDecisionResult) => void;
  promise: Promise<TaskMonitorDecisionResult>;
}

/**
 * The coordinator Run is only an execution container. This store is the
 * process-local owner for Turn settlement and completion validation. The machine owns accepted decisions.
 */
export class TaskMonitorDecisionStore {
  private readonly results = new Map<string, TaskMonitorDecisionResult>();
  private readonly waiters = new Map<string, PendingWaiter>();
  private readonly currentKeys = new Map<string, string>();
  private readonly currentAttemptIds = new Map<string, string>();
  private readonly expectedTurns = new Map<string, string | null>();
  private readonly acceptedRequests = new Set<string>();
  private readonly closedRequests = new Set<string>();
  private readonly unsubscribe: () => void;

  public constructor(
    private readonly logger: ServerLogger,
    managedTurns: TaskMonitorManagedTurnRuntime,
  ) {
    this.unsubscribe = managedTurns.subscribe((event) => this.publishSettlement(event));
  }

  /**
   * Bind a coordinator Run to the lifecycle correlation being evaluated.
   * Task Monitor coordinator Runs can be reused across turns, so the Run id
   * alone is not a unique decision delivery key.
   */
  public bind(runId: string, correlationId: string, attemptId?: string): void {
    const key = JSON.stringify([runId, correlationId, ...(attemptId ? [attemptId] : [])]);
    if (attemptId && this.currentKeys.get(runId) === key) return;
    if (attemptId) this.currentAttemptIds.set(runId, attemptId);
    else this.currentAttemptIds.delete(runId);
    if (attemptId) this.expectedTurns.set(key, null);
    const priorResult = this.results.delete(key);
    this.closedRequests.delete(key);
    this.acceptedRequests.delete(runId);
    this.currentKeys.set(runId, key);
    this.logger.debug('task_monitor.decision_store.bound', {
      runId,
      correlationId,
      retrying: priorResult,
    });
  }

  public publish(
    runId: string,
    result: Exclude<TaskMonitorDecisionResult, { status: 'TURN_SETTLED' }>,
    attemptId?: string,
  ): void {
    if (attemptId && this.currentAttemptIds.get(runId) !== attemptId) return;
    this.logger.debug('task_monitor.decision_store.publish.received', {
      runId,
      resultStatus: result.status,
    });
    this.resolve(runId, result);
  }

  public wait(runId: string): Promise<TaskMonitorDecisionResult> {
    const key = this.keyFor(runId);
    const existing = this.results.get(key);
    if (existing) {
      this.logger.debug('task_monitor.decision_store.wait.resolved_existing', {
        runId,
        resultStatus: existing.status,
      });
      return Promise.resolve(existing);
    }

    const active = this.waiters.get(key);
    if (active) {
      this.logger.debug('task_monitor.decision_store.wait.joined', { runId });
      return active.promise;
    }

    let resolvePending: (result: TaskMonitorDecisionResult) => void = () => undefined;
    const promise = new Promise<TaskMonitorDecisionResult>((resolve) => {
      resolvePending = resolve;
    });
    this.waiters.set(key, { resolve: resolvePending, promise });
    this.logger.debug('task_monitor.decision_store.wait.started', { runId });
    return promise;
  }

  public isCurrentAttempt(runId: string, attemptId: string): boolean {
    return this.currentAttemptIds.get(runId) === attemptId;
  }

  public markAccepted(runId: string, attemptId: string): void {
    if (this.isCurrentAttempt(runId, attemptId)) {
      this.acceptedRequests.add(runId);
    }
  }

  public hasAccepted(runId: string, attemptId: string): boolean {
    return this.isCurrentAttempt(runId, attemptId) && this.acceptedRequests.has(runId);
  }

  /**
   * The machine no longer asks what the current attempt's turn was opened to answer, so the turn
   * may end without a decision. The waiting effect still settles from the Turn's own lifecycle.
   */
  public closeRequest(runId: string, attemptId: string): void {
    if (!this.isCurrentAttempt(runId, attemptId)) return;
    const key = this.keyFor(runId);
    if (this.closedRequests.has(key)) return;
    this.closedRequests.add(key);
    this.logger.info('task_monitor.decision_store.request_closed', { runId, attemptId });
  }

  public isRequestClosed(runId: string, attemptId: string): boolean {
    return this.isCurrentAttempt(runId, attemptId) && this.closedRequests.has(this.keyFor(runId));
  }

  public bindTurn(runId: string, attemptId: string, turnId: string): void {
    const key = this.keyFor(runId);
    if (this.currentAttemptIds.get(runId) === attemptId) this.expectedTurns.set(key, turnId);
  }

  public dispose(): void {
    this.unsubscribe();
  }

  private publishSettlement(event: SettledTurnMonitorEvent): void {
    if (!this.currentKeys.has(event.agentSessionId) && !this.waiters.has(event.agentSessionId)) {
      this.logger.debug('task_monitor.decision_store.settlement.unbound', {
        runId: event.agentSessionId,
        turnId: event.turnId,
      });
      return;
    }
    const key = this.keyFor(event.agentSessionId);
    if (this.expectedTurns.has(key) && this.expectedTurns.get(key) !== event.turnId) {
      this.logger.debug('task_monitor.decision_store.settlement.stale', {
        runId: event.agentSessionId,
        turnId: event.turnId,
      });
      return;
    }
    this.logger.debug('task_monitor.decision_store.settlement.received', {
      runId: event.agentSessionId,
      turnId: event.turnId,
      terminalOutcome: event.terminalOutcome,
      failureReason: event.failureReason ?? null,
    });
    this.resolve(event.agentSessionId, {
      status: 'TURN_SETTLED',
      terminalOutcome: event.terminalOutcome,
      ...(event.failureReason ? { failureReason: event.failureReason } : {}),
    });
  }

  private resolve(runId: string, result: TaskMonitorDecisionResult): void {
    const key = this.keyFor(runId);
    if (this.results.has(key)) {
      this.logger.debug('task_monitor.decision_store.publish.duplicate', {
        runId,
        resultStatus: result.status,
      });
      return;
    }
    this.results.set(key, result);
    this.logger.debug('task_monitor.decision_store.publish.stored', {
      runId,
      resultStatus: result.status,
    });
    const waiter = this.waiters.get(key);
    if (!waiter) return;
    this.waiters.delete(key);
    this.logger.debug('task_monitor.decision_store.publish.delivered', {
      runId,
      resultStatus: result.status,
    });
    waiter.resolve(result);
  }

  private keyFor(runId: string): string {
    return this.currentKeys.get(runId) ?? runId;
  }
}
