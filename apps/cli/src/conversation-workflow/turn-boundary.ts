import type { SubmissionToolAction } from '../agents/submission-tools/types';
import type { PendingTurnCompletion } from '../run/types';
import type { ServerLogger } from '../server/logger';
import type { InternalRunPromptRequest } from '../shared/agent-bridge-contract/contract';
import type { ManagedTurnTerminalOutcome } from '../turn/turn';

/**
 * Prefix of the completion identity a workflow-owned Turn registers its action
 * tools against. It names no API workflow node, so a completion carrying it is
 * never posted to the API, including after a restart has dropped the in-memory
 * boundary from a persisted request.
 */
const WORKFLOW_NODE_PREFIX = 'cli-workflow:';

/** How a workflow-owned Turn ended, and the typed result its handler recorded. */
export interface WorkflowTurnSettlement {
  readonly turnRequestId: string;
  readonly turnId: string;
  readonly terminalOutcome: ManagedTurnTerminalOutcome;
  readonly result: SubmissionToolAction | null;
}

export interface WorkflowTurnListener {
  onTurnStarting(): Promise<void>;
  onTurnSettled(settlement: WorkflowTurnSettlement): Promise<void>;
}

/**
 * Ties one requested Turn to the workflow that asked for it. It travels on the
 * queued request, so it follows the request through Run's queue and through a
 * Service-approval continuation of the same request.
 */
export class WorkflowTurnBoundary {
  private result: SubmissionToolAction | null = null;
  private pausedTurnId: string | null = null;
  /** The paused Turn's own end, kept in case its continuation is abandoned. */
  private heldSettlement: WorkflowTurnSettlement | null = null;

  public constructor(
    public readonly workflowId: string,
    public readonly turnRequestId: string,
    private readonly listener: WorkflowTurnListener,
    private readonly logger: ServerLogger,
  ) {}

  public get triggerContext(): NonNullable<InternalRunPromptRequest['triggerContext']> {
    return {
      externalAgentNodeId: `${WORKFLOW_NODE_PREFIX}${this.workflowId}`,
      triggerMessageId: this.turnRequestId,
    };
  }

  /** Run is about to hand the Turn to the provider. A failure here must stop the start. */
  public async start(): Promise<void> {
    await this.listener.onTurnStarting();
  }

  public recordResult(result: SubmissionToolAction): void {
    this.result = result;
  }

  /** The Turn is being interrupted to wait for approval; a continuation will finish it. */
  public pause(turnId: string): void {
    this.pausedTurnId = turnId;
    this.heldSettlement = null;
  }

  /** The approved continuation now owns the outcome, so an earlier paused end is dropped. */
  public continuePaused(): void {
    this.heldSettlement = null;
  }

  public async settle(
    turnId: string,
    terminalOutcome: ManagedTurnTerminalOutcome,
    options: { discardResult?: boolean } = {},
  ): Promise<void> {
    const settlement: WorkflowTurnSettlement = {
      turnRequestId: this.turnRequestId,
      turnId,
      terminalOutcome,
      result: options.discardResult ? null : this.result,
    };
    if (options.discardResult && this.result) {
      this.logger.warn('local.conversation_workflow.turn_result.discarded', {
        workflowId: this.workflowId,
        turnRequestId: this.turnRequestId,
        turnId,
        action: this.result.action,
        reason: 'final_message_publication_failed',
      });
    }
    if (this.pausedTurnId === turnId) {
      this.heldSettlement = settlement;
      this.logger.info('local.conversation_workflow.turn_settlement.held_for_continuation', {
        workflowId: this.workflowId,
        turnRequestId: this.turnRequestId,
        turnId,
      });
      return;
    }
    this.heldSettlement = null;
    await this.deliver(settlement);
  }

  /** No continuation will run, so the paused Turn's end is the request's outcome. */
  public async settleAbandonedPause(): Promise<void> {
    const held = this.heldSettlement;
    this.pausedTurnId = null;
    this.heldSettlement = null;
    if (held) {
      await this.deliver(held);
    }
  }

  /** A workflow that cannot take its outcome must never break the Run's own settlement. */
  private async deliver(settlement: WorkflowTurnSettlement): Promise<void> {
    try {
      await this.listener.onTurnSettled(settlement);
    } catch (error) {
      this.logger.error('local.conversation_workflow.turn_outcome.delivery_failed', {
        workflowId: this.workflowId,
        turnRequestId: settlement.turnRequestId,
        turnId: settlement.turnId,
        terminalOutcome: settlement.terminalOutcome,
        action: settlement.result?.action ?? null,
        error,
      });
    }
  }
}

const WORKFLOW_TURN_BOUNDARY_MARKER = Symbol.for('heyhey.cli.workflowTurnBoundary');
type RequestWithWorkflowTurnBoundary = InternalRunPromptRequest & {
  [WORKFLOW_TURN_BOUNDARY_MARKER]: WorkflowTurnBoundary;
};

export const withWorkflowTurnBoundary = (
  input: Omit<InternalRunPromptRequest, 'triggerContext'>,
  boundary: WorkflowTurnBoundary,
): InternalRunPromptRequest => {
  const request: RequestWithWorkflowTurnBoundary = {
    ...input,
    triggerContext: boundary.triggerContext,
    [WORKFLOW_TURN_BOUNDARY_MARKER]: boundary,
  };

  return request;
};

export const readWorkflowTurnBoundary = (
  input: InternalRunPromptRequest | null | undefined,
): WorkflowTurnBoundary | undefined =>
  (input as Partial<RequestWithWorkflowTurnBoundary> | null | undefined)?.[
    WORKFLOW_TURN_BOUNDARY_MARKER
  ];

/**
 * Takes a completion that belongs to a workflow-owned Turn. Returns false for
 * every other completion, which keeps its ordinary route to the API.
 */
export const claimWorkflowTurnCompletion = (
  activeInput: InternalRunPromptRequest | null,
  completion: PendingTurnCompletion,
  logger: ServerLogger,
): boolean => {
  if (!completion.externalAgentNodeId.startsWith(WORKFLOW_NODE_PREFIX)) {
    return false;
  }
  const boundary = readWorkflowTurnBoundary(activeInput);
  if (boundary?.turnRequestId !== completion.triggerMessageId) {
    logger.warn('local.conversation_workflow.turn_result.unclaimed', {
      workflowNodeId: completion.externalAgentNodeId,
      turnRequestId: completion.triggerMessageId,
      activeTurnRequestId: boundary?.turnRequestId ?? null,
      action: completion.action.action,
      reason: boundary ? 'different_turn_request' : 'workflow_link_lost',
    });

    return true;
  }
  boundary.recordResult(completion.action);
  logger.info('local.conversation_workflow.turn_result.recorded', {
    workflowId: boundary.workflowId,
    turnRequestId: boundary.turnRequestId,
    action: completion.action.action,
  });

  return true;
};
