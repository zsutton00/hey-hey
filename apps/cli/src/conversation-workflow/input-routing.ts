import type { ServerLogger } from '../server/logger';
import { conversationWorkflowInputId, type DeliveredConversationWorkflowEvent } from './events';
import type { ConversationWorkflowRuntime } from './runtime';
import { isDifferentOperation, type ConversationWorkflowOperation } from './store';

/** An accepted user input addressed to the workflow bound to a conversation. */
export interface ConversationWorkflowInput {
  readonly conversationId: string;
  readonly agentSessionId: string;
  /** The signed operation carrying the input; saved with it so a retry can be matched. */
  readonly operation: ConversationWorkflowOperation;
  readonly event: Extract<
    DeliveredConversationWorkflowEvent,
    { type: 'text_reply' | 'review_answer' | 'decision_report_answer' }
  >;
}

/**
 * What happened to a routed input. `not_bound` means no workflow on this CLI
 * belongs to the conversation and session; `unavailable` means one does but it
 * cannot be read now, so the sender should try again. `operation_mismatch` means
 * this input was already applied under a different signed operation.
 */
export type ConversationWorkflowInputRouting =
  | { readonly status: 'delivered'; readonly replayed: boolean }
  | { readonly status: 'not_bound'; readonly reason: 'not_found' | 'different_owner' }
  | { readonly status: 'step_mismatch' }
  | { readonly status: 'operation_mismatch' }
  /** The workflow could not take what the input needs, such as an approved plan's runtime. */
  | { readonly status: 'refused' }
  | { readonly status: 'unavailable' };

/**
 * Finds the conversation's workflow for the owning Agent Session and gives it the input.
 * An input this session's workflow already applied is acknowledged again first, even
 * after that workflow finished or another took over the conversation.
 */
export async function routeConversationWorkflowInput(
  workflows: ConversationWorkflowRuntime,
  input: ConversationWorkflowInput,
  logger: ServerLogger,
): Promise<ConversationWorkflowInputRouting> {
  const identity = {
    conversationId: input.conversationId,
    agentSessionId: input.agentSessionId,
    eventType: input.event.type,
    messageId: input.event.messageId,
    operationId: input.operation.operationId,
  };

  const consumer = workflows.findConsumer(
    input.conversationId,
    input.agentSessionId,
    conversationWorkflowInputId(input.event),
  );
  // A finished workflow is never delivered to again, so its operation is compared here.
  // Delivery to an active workflow compares it again, serialized with other deliveries.
  if (consumer && isDifferentOperation(consumer.operation, input.operation)) {
    logger.warn('local.conversation_workflow.input.operation_mismatch', {
      ...identity,
      workflowId: consumer.workflowId,
      appliedOperationId: consumer.operation?.operationId ?? null,
    });

    return { status: 'operation_mismatch' };
  }
  if (consumer && !consumer.active) {
    if (consumer.refusalReason !== null) {
      logger.info('local.conversation_workflow.input.refusal_replayed_after_finish', {
        ...identity,
        workflowId: consumer.workflowId,
      });

      return { status: 'refused' };
    }
    logger.info('local.conversation_workflow.input.replayed_after_finish', {
      ...identity,
      workflowId: consumer.workflowId,
    });

    return { status: 'delivered', replayed: true };
  }
  // An active consumer falls through: its repeat is answered there, and any Turn
  // that never started is requested again.

  const lookup = await workflows.findByConversation(input.conversationId, input.agentSessionId);
  if (lookup.status === 'not_found' || lookup.status === 'different_owner') {
    logger.warn('local.conversation_workflow.input.not_bound', {
      ...identity,
      reason: lookup.status,
    });

    return { status: 'not_bound', reason: lookup.status };
  }
  if (lookup.status === 'unavailable') {
    logger.warn('local.conversation_workflow.input.unavailable', {
      ...identity,
      workflowId: lookup.workflowId,
      reason: lookup.reason,
    });

    return { status: 'unavailable' };
  }

  const workflowId = lookup.workflow.workflowId;
  const delivery = await workflows.deliver(workflowId, input.event, input.operation);
  logger.info('local.conversation_workflow.input.routed', {
    ...identity,
    workflowId,
    delivery,
  });
  switch (delivery) {
    case 'applied':
      return { status: 'delivered', replayed: false };
    case 'ignored_duplicate':
      return { status: 'delivered', replayed: true };
    case 'ignored_operation_mismatch':
      return { status: 'operation_mismatch' };
    case 'ignored_not_accepted':
    case 'ignored_foreign_turn':
      return { status: 'step_mismatch' };
    case 'refused':
      return { status: 'refused' };
    case 'not_found':
      return { status: 'not_bound', reason: 'not_found' };
    case 'unavailable':
      return { status: 'unavailable' };
  }
}
