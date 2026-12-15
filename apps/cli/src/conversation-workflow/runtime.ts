import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { createRunArgsFromSession } from '../run/run-activation';
import type { Run } from '../run/run';
import type { RunRegistry } from '../run/run-registry';
import type { RunStore } from '../run-store/run-store';
import type { ServerLogger } from '../server/logger';
import { LocalAgentApiError } from '../shared/agent-bridge-contract/errors';
import {
  applyWorkflowEvent,
  decisionAnswerAsChatReply,
  launchWorkflow,
  type ConversationWorkflowApprovalHandoff,
  type ConversationWorkflowDefinition,
  type ConversationWorkflowNotice,
  type ConversationWorkflowTurnRequest,
} from './definition';
import {
  conversationWorkflowInputId,
  type ConversationWorkflowLaunchEntity,
  type DeliveredConversationWorkflowEvent,
  READINESS_DISMISS_ACTION,
} from './events';
import { ConversationWorkflowRegistry } from './registry';
import {
  CONVERSATION_WORKFLOW_DATABASE_FILE,
  ConversationWorkflowStore,
  type ConversationWorkflowBinding,
  type ConversationWorkflowInputConsumer,
  type ConversationWorkflowOperation,
  type ConversationWorkflowRead,
  type ConversationWorkflowRouting,
  type StoredConversationWorkflow,
  isDifferentOperation,
} from './store';
import { withWorkflowTurnBoundary, WorkflowTurnBoundary } from './turn-boundary';

export interface CreateConversationWorkflowInput {
  readonly workflowType: string;
  readonly conversationId: string;
  readonly agentSessionId: string;
  readonly runId: string;
  readonly kickoffText?: string;
  readonly entity?: ConversationWorkflowLaunchEntity;
}

export interface CreateConversationWorkflowResult {
  /** `already_created` means this launch was applied before and changed nothing now. */
  readonly status: 'created' | 'already_created';
  readonly workflowId: string;
}

export type ConversationWorkflowLookup =
  | { readonly status: 'found'; readonly workflow: StoredConversationWorkflow }
  | { readonly status: 'not_found' }
  | { readonly status: 'different_owner' }
  | { readonly status: 'unavailable'; readonly workflowId: string; readonly reason: string };

export type ConversationWorkflowDelivery =
  | 'applied'
  | 'ignored_duplicate'
  /** The input was already applied under a different signed operation. */
  | 'ignored_operation_mismatch'
  | 'ignored_not_accepted'
  | 'ignored_foreign_turn'
  /** The Run could not take what the input needs, so the input was not applied. */
  | 'refused'
  | 'not_found'
  | 'unavailable';

interface RequestedTurn {
  readonly turnRequestId: string;
  readonly request: ConversationWorkflowTurnRequest;
}

interface AppliedEvent {
  readonly delivery: ConversationWorkflowDelivery;
  readonly releasedApprovalRunId?: string;
  readonly next?: { readonly binding: ConversationWorkflowBinding; readonly turn: RequestedTurn };
  readonly notices?: {
    readonly binding: ConversationWorkflowBinding;
    readonly notices: ReadonlyArray<ConversationWorkflowNotice>;
  };
}

export interface ConversationWorkflowRuntimeDependencies {
  readonly dataDirectory: string;
  readonly definitions: ReadonlyArray<ConversationWorkflowDefinition>;
  readonly runRegistry: RunRegistry;
  readonly runStore: RunStore;
  readonly logger: ServerLogger;
}

/**
 * Sequences conversation workflows on this machine: saves each one's position,
 * applies every input at most once, and asks the owning Run for the Turns a
 * step schedules. Run keeps the queue and the provider. A requested Turn is
 * saved until it starts, so one that never started can be requested again.
 */
export class ConversationWorkflowRuntime {
  private readonly registry: ConversationWorkflowRegistry;
  private readonly store: ConversationWorkflowStore;
  private readonly runRegistry: RunRegistry;
  private readonly runStore: RunStore;
  private readonly logger: ServerLogger;
  /** Turn requests this process made or has already reported as unfinished. */
  private readonly knownTurnRequests = new Set<string>();
  /** Turn requests Run holds now, or is being handed: these are never requested twice. */
  private readonly heldTurnRequests = new Set<string>();
  /** Turn requests a stop ended. None of them may reach the provider. */
  private readonly stoppedTurnRequests = new Set<string>();
  private applicationTail: Promise<unknown> = Promise.resolve();

  public constructor(dependencies: ConversationWorkflowRuntimeDependencies) {
    this.logger = dependencies.logger;
    this.runRegistry = dependencies.runRegistry;
    this.runStore = dependencies.runStore;
    this.registry = new ConversationWorkflowRegistry(dependencies.definitions, this.logger);
    this.runRegistry.approvalPending = (runId) => this.store.hasPendingApproval(runId);
    this.store = new ConversationWorkflowStore(
      path.join(dependencies.dataDirectory, CONVERSATION_WORKFLOW_DATABASE_FILE),
      this.registry,
      this.logger,
    );
  }

  /**
   * Binds a new workflow to a conversation and its Run, applies launch, and then
   * schedules the first Turn. The binding is saved before the Turn is requested.
   */
  public async create(
    input: CreateConversationWorkflowInput,
  ): Promise<CreateConversationWorkflowResult> {
    const definition = this.registry.require(input.workflowType);
    const launched = launchWorkflow(definition, {
      type: 'launch',
      ...(input.kickoffText !== undefined ? { kickoffText: input.kickoffText } : {}),
      ...(input.entity ? { entity: input.entity } : {}),
    });
    const binding: ConversationWorkflowBinding = {
      workflowId: randomUUID(),
      workflowType: input.workflowType,
      conversationId: input.conversationId,
      agentSessionId: input.agentSessionId,
      runId: input.runId,
    };
    const turn = this.newTurn(launched.turnRequest);
    const inserted = this.store.insert(
      binding,
      {
        ...launched.position,
        awaitedTurnRequestId: turn?.turnRequestId ?? null,
        unstartedTurnRequest: turn?.request ?? null,
      },
      !launched.finished,
    );
    if (inserted.status !== 'created' && turn) {
      this.heldTurnRequests.delete(turn.turnRequestId);
    }

    if (inserted.status === 'conversation_busy') {
      this.logger.warn('local.conversation_workflow.create.refused', {
        ...binding,
        activeWorkflowId: inserted.workflowId,
        reason: 'conversation_has_an_active_workflow',
      });
      throw new Error(
        `Conversation ${input.conversationId} already has an active workflow (${inserted.workflowId}).`,
      );
    }
    if (inserted.status === 'already_created') {
      this.logger.debug('local.conversation_workflow.create.ignored_duplicate', {
        ...binding,
        workflowId: inserted.workflowId,
        reason: 'this_launch_was_already_applied',
      });
      await this.sendUnstartedTurn(inserted.workflowId);

      return { status: 'already_created', workflowId: inserted.workflowId };
    }

    this.logger.info('local.conversation_workflow.created', {
      ...binding,
      step: launched.position.step,
      finished: launched.finished,
      turnRequestId: turn?.turnRequestId ?? null,
    });
    await this.postNotices(binding, launched.notices);
    if (turn) {
      await this.requestTurn(binding, turn);
    }

    return { status: 'created', workflowId: binding.workflowId };
  }

  /** The conversation's active workflow, for the Agent Session that owns it. */
  public async findByConversation(
    conversationId: string,
    agentSessionId: string,
  ): Promise<ConversationWorkflowLookup> {
    const workflowId = this.store.findActiveId(conversationId);
    const read: ConversationWorkflowRead = workflowId
      ? await this.load(workflowId)
      : { status: 'not_found' };

    if (read.status === 'not_found') {
      this.logger.debug('local.conversation_workflow.lookup.not_found', {
        conversationId,
        agentSessionId,
      });

      return { status: 'not_found' };
    }
    const binding = read.status === 'ready' ? read.workflow : read.binding;
    if (binding.agentSessionId !== agentSessionId) {
      this.logger.warn('local.conversation_workflow.lookup.refused', {
        workflowId: binding.workflowId,
        conversationId,
        agentSessionId,
        owningAgentSessionId: binding.agentSessionId,
        reason: 'different_owner',
      });

      return { status: 'different_owner' };
    }
    if (read.status === 'unavailable') {
      return { status: 'unavailable', workflowId: binding.workflowId, reason: read.reason };
    }

    return { status: 'found', workflow: read.workflow };
  }

  /** The workflow of this conversation and session that already applied an input, finished or not. */
  public findConsumer(
    conversationId: string,
    agentSessionId: string,
    inputId: string,
  ): ConversationWorkflowInputConsumer | null {
    return this.store.findConsumer(conversationId, agentSessionId, inputId);
  }

  /**
   * Applies one input or Turn outcome, then schedules any Turn the new step asks for.
   * `operation` is the signed operation that carried a person's input, saved with it.
   */
  public async deliver(
    workflowId: string,
    event: DeliveredConversationWorkflowEvent,
    operation?: ConversationWorkflowOperation,
  ): Promise<ConversationWorkflowDelivery> {
    // The Turn request stays outside the serialized application, because Run may
    // start or settle a Turn (and report back here) before the request returns.
    const applied = await this.serialize(async (): Promise<AppliedEvent> => {
      try {
        return await this.applyOnce(workflowId, event, operation);
      } catch (error) {
        if (!operation) {
          throw error;
        }
        this.logger.error('local.conversation_workflow.delivery.unavailable', {
          workflowId,
          operationId: operation?.operationId,
          error,
        });
        return { delivery: 'unavailable' };
      }
    });

    if (applied.releasedApprovalRunId) {
      this.runRegistry.get(applied.releasedApprovalRunId)?.resumeAfterApprovalRefusal();
    }
    if (applied.notices) {
      await this.postNotices(applied.notices.binding, applied.notices.notices);
    }
    if (applied.next) {
      await this.requestTurn(applied.next.binding, applied.next.turn);
    }

    return applied.delivery;
  }

  public startAfterReadiness(): void {
    void this.sendUnstartedTurns().catch((error: unknown) => {
      this.logger.error('local.conversation_workflow.resume.failed', { error });
    });
  }

  /** Requests again every saved Turn that never started, as after a restart. */
  public async sendUnstartedTurns(): Promise<void> {
    for (const workflowId of this.store.listPendingApprovals()) {
      try {
        const pending = this.store.pendingApproval(workflowId);
        if (pending) {
          await this.deliver(workflowId, pending.event, pending.operation);
        }
      } catch (error) {
        this.logger.error('local.conversation_workflow.approval.recovery_failed', {
          workflowId,
          error,
        });
      }
    }
    await Promise.all(
      this.store.listRecoverableIds().map(async (workflowId) => {
        try {
          await this.sendUnstartedTurn(workflowId);
        } catch (error) {
          this.logger.error('local.conversation_workflow.resume.workflow_failed', {
            workflowId,
            error,
          });
        }
      }),
    );
  }

  /**
   * Ends everything this Run's workflows are waiting on, whether or not it started.
   * Each step hears that its work was stopped, and no work is requested in response.
   * A workflow that cannot be saved is reported, so the Run itself still stops.
   */
  public async stopRun(runId: string): Promise<void> {
    try {
      for (const workflowId of this.store.listActiveIds(runId)) {
        await this.serialize(() => this.stopAwaitedTurn(workflowId));
      }
    } catch (error) {
      this.logger.error('local.conversation_workflow.stop.failed', { runId, error });
    }
  }

  public close(): void {
    this.store.close();
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.applicationTail.then(operation);
    this.applicationTail = result.catch(() => undefined);

    return result;
  }

  private async sendUnstartedTurn(workflowId: string): Promise<void> {
    const unsent = await this.serialize(async () => {
      const read = await this.load(workflowId);
      if (read.status !== 'ready') {
        return null;
      }
      const turn = this.takeUnstartedTurn(read.workflow);

      return turn ? { binding: read.workflow, turn } : null;
    });
    if (unsent) {
      await this.requestTurn(unsent.binding, unsent.turn);
    }
  }

  private async stopAwaitedTurn(workflowId: string): Promise<void> {
    const read = await this.load(workflowId);
    // An unreadable workflow is never asked for work either, so there is nothing to end.
    const turnRequestId =
      read.status === 'ready' ? read.workflow.routing.awaitedTurnRequestId : null;
    if (read.status !== 'ready' || !turnRequestId) {
      return;
    }
    this.stoppedTurnRequests.add(turnRequestId);
    this.heldTurnRequests.delete(turnRequestId);
    const context = { workflowId, turnRequestId };

    const told = await this.applyOnce(workflowId, {
      type: 'turn_outcome',
      turnRequestId,
      turnId: `stop:${turnRequestId}`,
      terminalOutcome: 'ABORTED',
      result: null,
    }).catch((error: unknown) => {
      this.logger.error('local.conversation_workflow.stop.step_failed', { ...context, error });

      return null;
    });
    // A step that takes no stopped outcome still stops waiting, and forgets the request.
    if (told?.delivery !== 'applied') {
      this.store.update(read.workflow, {
        ...read.workflow.routing,
        awaitedTurnRequestId: null,
        unstartedTurnRequest: null,
      });
    }
    this.logger.info('local.conversation_workflow.turn.stopped', context);
  }

  /** The saved Turn nobody holds, claimed so that a single caller requests it. */
  private takeUnstartedTurn(workflow: StoredConversationWorkflow): RequestedTurn | null {
    const { awaitedTurnRequestId, unstartedTurnRequest } = workflow.routing;
    if (
      !awaitedTurnRequestId ||
      !unstartedTurnRequest ||
      this.heldTurnRequests.has(awaitedTurnRequestId)
    ) {
      return null;
    }
    this.heldTurnRequests.add(awaitedTurnRequestId);

    return { turnRequestId: awaitedTurnRequestId, request: unstartedTurnRequest };
  }

  /** Forgets the saved inputs before the provider runs, so started work is never requested again. */
  private async markStarted(workflowId: string, turnRequestId: string): Promise<void> {
    await this.serialize(async () => {
      if (this.stoppedTurnRequests.has(turnRequestId)) {
        throw new Error(`Turn request ${turnRequestId} was stopped before it started.`);
      }
      const read = await this.load(workflowId);
      if (read.status !== 'ready') {
        throw new Error(
          `Workflow ${workflowId} could not record that its Turn started (${read.status}).`,
        );
      }
      const { workflow } = read;
      if (
        workflow.routing.awaitedTurnRequestId !== turnRequestId ||
        !workflow.routing.unstartedTurnRequest
      ) {
        return;
      }
      this.store.update(workflow, { ...workflow.routing, unstartedTurnRequest: null });
      this.logger.info('local.conversation_workflow.turn.started', {
        workflowId,
        conversationId: workflow.conversationId,
        turnRequestId,
      });
    });
  }

  private async applyOnce(
    workflowId: string,
    event: DeliveredConversationWorkflowEvent,
    operation?: ConversationWorkflowOperation,
  ): Promise<AppliedEvent> {
    const inputId = conversationWorkflowInputId(event);
    const identity = { workflowId, eventType: event.type, inputId };
    const read = await this.load(workflowId);
    if (read.status !== 'ready') {
      this.logger.warn('local.conversation_workflow.delivery.refused', {
        ...identity,
        conversationId: read.status === 'unavailable' ? read.binding.conversationId : null,
        reason: read.status === 'unavailable' ? read.reason : read.status,
      });

      return { delivery: read.status };
    }

    const { workflow } = read;
    const context = {
      ...identity,
      conversationId: workflow.conversationId,
      step: workflow.routing.step,
    };
    const ignore = (delivery: ConversationWorkflowDelivery, reason: string): AppliedEvent => {
      this.logger.debug(`local.conversation_workflow.delivery.${delivery}`, {
        ...context,
        reason,
      });

      return { delivery };
    };
    // Checked here, inside serialized delivery, so two overlapping deliveries of one
    // input cannot both see it unapplied and the later one be acknowledged for the
    // earlier one's operation.
    const consumed = this.store.findConsumed(workflowId, inputId);
    if (consumed && operation && isDifferentOperation(consumed.operation, operation)) {
      return ignore('ignored_operation_mismatch', 'input_was_applied_under_another_operation');
    }
    if (consumed && consumed.refusalReason !== null) {
      return ignore('refused', 'approval_was_already_refused');
    }
    if (consumed) {
      // A repeat never moves the workflow, but it does retry a Turn that never reached Run.
      const unsent = this.takeUnstartedTurn(workflow);

      return {
        ...ignore('ignored_duplicate', 'this_identity_was_already_applied'),
        ...(unsent ? { next: { binding: workflow, turn: unsent } } : {}),
      };
    }
    if (!workflow.active) {
      return ignore('ignored_not_accepted', 'workflow_finished');
    }
    if (
      event.type === 'turn_outcome' &&
      event.turnRequestId !== workflow.routing.awaitedTurnRequestId
    ) {
      return ignore('ignored_foreign_turn', 'step_is_not_waiting_on_this_turn_request');
    }
    if (
      (event.type === 'review_answer' || event.type === 'decision_report_answer') &&
      event.step !== undefined &&
      event.step !== workflow.routing.step
    ) {
      return ignore('ignored_not_accepted', 'answer_was_accepted_for_another_step');
    }
    const definition = this.registry.require(workflow.workflowType);
    if (event.type === 'decision_report_answer') {
      // The waiting step declares how it takes a report answer.
      if (definition.decisionAnswers[workflow.routing.step] !== 'asChatReply') {
        return ignore('ignored_not_accepted', 'step_does_not_take_a_decision_report_answer');
      }
      event = {
        type: 'text_reply',
        messageId: event.messageId,
        text: decisionAnswerAsChatReply(event.answer),
      };
    }

    const pending = this.store.pendingApproval(workflowId);
    if (pending) {
      if (
        !operation ||
        isDifferentOperation(pending.operation, operation) ||
        inputId !== pending.event.messageId
      ) {
        return ignore('unavailable', 'approval_reconciliation_pending');
      }
      event = pending.event;
    }
    if (event.type === 'review_answer' && event.action === READINESS_DISMISS_ACTION) {
      // The workflow keeps only which card is open; the finding is read from the Run.
      const run = await this.requireRun(workflow.runId);
      event = { ...event, readinessOnRun: run.readImplementationReadiness() };
    }
    const next = applyWorkflowEvent(definition, workflow.routing, event);
    if (!next) {
      return ignore('ignored_not_accepted', 'step_does_not_accept_this_event');
    }
    // A stop ends the work: whatever the step does with it, nothing more is requested.
    const stopped = event.type === 'turn_outcome' && event.terminalOutcome === 'ABORTED';
    if (stopped && next.turnRequest) {
      this.logger.warn('local.conversation_workflow.turn.request_suppressed_after_stop', {
        ...context,
        nextStep: next.position.step,
        promptType: next.turnRequest.promptType,
      });
    }
    const handoff = definition.approvalHandoff?.(event, next.position) ?? null;
    if (handoff) {
      const refusal = await this.applyHandoff(workflow, handoff, operation, () => {
        if (operation && !pending) {
          this.store.saveApproval(workflow, event, operation);
        }
      });
      if (refusal) {
        if (pending) {
          this.store.refuseApproval(
            workflowId,
            { inputId, kind: event.type, operation: pending.operation },
            refusal,
          );
        }
        this.logger.warn('local.conversation_workflow.delivery.refused_handoff', {
          ...context,
          nextStep: next.position.step,
          reason: refusal,
        });

        return {
          delivery: 'refused',
          ...(pending ? { releasedApprovalRunId: workflow.runId } : {}),
          notices: {
            binding: workflow,
            notices: [
              {
                text: `Implementation did not start and your approval was not accepted: ${refusal}`,
              },
            ],
          },
        };
      }
    }
    const turn =
      !stopped && next.turnRequest
        ? { turnRequestId: randomUUID(), request: next.turnRequest }
        : null;
    // A step that stays put keeps waiting on its Turn; an outcome or a new step ends that wait.
    const keepsWaiting =
      event.type !== 'turn_outcome' && next.position.step === workflow.routing.step;
    const carried: Pick<
      ConversationWorkflowRouting,
      'awaitedTurnRequestId' | 'unstartedTurnRequest'
    > =
      keepsWaiting && !next.finished
        ? workflow.routing
        : { awaitedTurnRequestId: null, unstartedTurnRequest: null };
    const written = this.store.apply({
      workflow,
      input: { inputId, kind: event.type, ...(operation ? { operation } : {}) },
      routing: {
        ...next.position,
        awaitedTurnRequestId: turn?.turnRequestId ?? carried.awaitedTurnRequestId,
        unstartedTurnRequest: turn?.request ?? carried.unstartedTurnRequest,
      },
      active: !next.finished,
    });
    if (written === 'duplicate') {
      // Another writer of this database applied it between the check above and this write.
      const winner = this.store.findConsumed(workflowId, inputId);
      if (winner && operation && isDifferentOperation(winner.operation, operation)) {
        return ignore('ignored_operation_mismatch', 'input_was_applied_under_another_operation');
      }
      if (winner && winner.refusalReason !== null) {
        return ignore('refused', 'approval_was_already_refused');
      }

      return ignore('ignored_duplicate', 'this_identity_was_already_applied');
    }

    if (turn) {
      this.knownTurnRequests.add(turn.turnRequestId);
      this.heldTurnRequests.add(turn.turnRequestId);
    }
    this.logger.info('local.conversation_workflow.delivery.applied', {
      ...context,
      nextStep: next.position.step,
      finished: next.finished,
      turnRequestId: turn?.turnRequestId ?? null,
      ...(event.type === 'turn_outcome'
        ? { terminalOutcome: event.terminalOutcome, action: event.result?.action ?? null }
        : {}),
    });

    return {
      delivery: 'applied',
      ...(turn ? { next: { binding: workflow, turn } } : {}),
      ...(next.notices.length > 0 ? { notices: { binding: workflow, notices: next.notices } } : {}),
    };
  }

  /** Applies a handoff to the workflow's Run; returns why it could not, or null when it did. */
  private async applyHandoff(
    workflow: StoredConversationWorkflow,
    handoff: ConversationWorkflowApprovalHandoff,
    operation: ConversationWorkflowOperation | undefined,
    beforeWrite: () => void,
  ): Promise<string | null> {
    let validated = false;
    try {
      const run = await this.requireRun(workflow.runId);
      await run.prepareApprovedImplementation({
        ...handoff,
        ...(operation ? { operationId: operation.operationId } : {}),
        beforeWrite: () => {
          validated = true;
          beforeWrite();
        },
      });

      return null;
    } catch (error) {
      this.logger.error('local.conversation_workflow.handoff.failed', {
        workflowId: workflow.workflowId,
        conversationId: workflow.conversationId,
        runId: workflow.runId,
        requiredServiceIds: handoff.requiredServiceIds,
        provider: handoff.runtime?.provider ?? null,
        model: handoff.runtime?.model ?? null,
        error,
      });

      if (operation) {
        if (validated) {
          throw error;
        }
        if (this.store.hasPendingApproval(workflow.runId)) {
          if (!(error instanceof LocalAgentApiError)) {
            throw error;
          }
          // A write can have reached disk even if it failed before updating the live Run.
          const savedRun = await this.runStore.getRun(workflow.runId);
          if (!savedRun || savedRun.approvalOperationId === operation.operationId) {
            throw error;
          }
        }
      }
      return error instanceof LocalAgentApiError
        ? error.message
        : 'the approved plan could not be applied to this session.';
    }
  }

  /** A notice that cannot be posted is reported; it never undoes the step it came from. */
  private async postNotices(
    binding: ConversationWorkflowBinding,
    notices: ReadonlyArray<ConversationWorkflowNotice>,
  ): Promise<void> {
    for (const notice of notices) {
      const context = {
        workflowId: binding.workflowId,
        conversationId: binding.conversationId,
        runId: binding.runId,
      };
      try {
        const run = await this.requireRun(binding.runId);
        if ('implementationReadinessReview' in notice) {
          const { disposition, step } = notice.implementationReadinessReview;
          await run.postImplementationReadinessReview(disposition, step);
        } else {
          await run.postWorkflowNotice(notice.text);
        }
        this.logger.info('local.conversation_workflow.notice.posted', {
          ...context,
          kind: 'implementationReadinessReview' in notice ? 'implementation_readiness' : 'text',
        });
      } catch (error) {
        this.logger.error('local.conversation_workflow.notice.failed', { ...context, error });
      }
    }
  }

  /** Reads a workflow, reporting once when it is still waiting on a Turn from before a restart. */
  private async load(workflowId: string): Promise<ConversationWorkflowRead> {
    const read = await this.store.read(workflowId);
    if (read.status !== 'ready') {
      return read;
    }
    const { awaitedTurnRequestId: awaited, unstartedTurnRequest } = read.workflow.routing;
    if (awaited && !unstartedTurnRequest && !this.knownTurnRequests.has(awaited)) {
      this.knownTurnRequests.add(awaited);
      this.logger.info('local.conversation_workflow.waiting_on_unfinished_turn', {
        workflowId,
        conversationId: read.workflow.conversationId,
        step: read.workflow.routing.step,
        turnRequestId: awaited,
      });
    }

    return read;
  }

  private newTurn(request: ConversationWorkflowTurnRequest | null): RequestedTurn | null {
    if (!request) {
      return null;
    }
    const turnRequestId = randomUUID();
    this.knownTurnRequests.add(turnRequestId);
    this.heldTurnRequests.add(turnRequestId);

    return { turnRequestId, request };
  }

  private async requestTurn(
    binding: ConversationWorkflowBinding,
    turn: RequestedTurn,
  ): Promise<void> {
    const { workflowId, conversationId, runId } = binding;
    const { turnRequestId, request } = turn;
    const context = {
      workflowId,
      conversationId,
      runId,
      turnRequestId,
      promptType: request.promptType,
    };
    this.logger.info('local.conversation_workflow.turn.requested', context);
    try {
      const run = await this.requireRun(runId);
      const boundary = new WorkflowTurnBoundary(
        workflowId,
        turnRequestId,
        {
          onTurnStarting: () => this.markStarted(workflowId, turnRequestId),
          onTurnSettled: async (settlement) => {
            this.heldTurnRequests.delete(turnRequestId);
            await this.deliver(workflowId, { type: 'turn_outcome', ...settlement });
          },
        },
        this.logger,
      );
      if (this.stoppedTurnRequests.has(turnRequestId)) {
        this.logger.info('local.conversation_workflow.turn.request_dropped_after_stop', context);

        return;
      }
      await run.handleMessage(
        withWorkflowTurnBoundary(
          {
            promptType: request.promptType,
            payload: request.payload,
            references: { resolved: [], unresolved: [] },
          },
          boundary,
        ),
      );
    } catch (error) {
      // Still saved unstarted, so a repeat of its input or the next start requests it again.
      this.heldTurnRequests.delete(turnRequestId);
      this.logger.error('local.conversation_workflow.turn.request_failed', { ...context, error });
      throw error;
    }
  }

  /** The registered Run, or the same activation message delivery uses after a restart. */
  private async requireRun(runId: string): Promise<Run> {
    const registered = this.runRegistry.get(runId);
    if (registered) {
      return registered;
    }
    const session = await this.runStore.getRun(runId);
    if (!session) {
      throw new Error(`Run ${runId} has no saved session on this machine.`);
    }
    this.logger.info('local.conversation_workflow.run.activating', { runId });

    return this.runRegistry.create(createRunArgsFromSession(session));
  }
}
