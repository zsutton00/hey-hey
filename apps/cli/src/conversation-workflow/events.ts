import type { SubmissionToolAction } from '../agents/submission-tools/types';
import type { WorkflowTurnSettlement } from './turn-boundary';

/** Everything that can move a conversation workflow. */
export type ConversationWorkflowEvent =
  | { readonly type: 'launch'; readonly kickoffText?: string }
  | { readonly type: 'text_reply'; readonly messageId: string; readonly text: string }
  | {
      readonly type: 'review_answer';
      readonly messageId: string;
      /** The step the answer was accepted for; at any other step it is refused. */
      readonly step: string;
      readonly action: SubmissionToolAction['action'];
      readonly payload?: SubmissionToolAction['payload'];
    }
  | ({ readonly type: 'turn_outcome' } & WorkflowTurnSettlement);

/** Launch is applied once, by creating the workflow; everything else is delivered to it. */
export type DeliveredConversationWorkflowEvent = Exclude<
  ConversationWorkflowEvent,
  { type: 'launch' }
>;

/** The identity that makes a delivered event apply at most once. */
export const conversationWorkflowInputId = (event: DeliveredConversationWorkflowEvent): string =>
  event.type === 'turn_outcome' ? event.turnId : event.messageId;
