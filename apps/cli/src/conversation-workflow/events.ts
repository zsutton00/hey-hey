import type { ReviewedCodingPlan } from '@hey-hey/contracts/agent-bridge';
import type {
  DecisionReportAnswer,
  ImplementationReadinessDisposition,
} from '@hey-hey/contracts/api/models';

import type { SubmissionToolAction } from '../agents/submission-tools/types';
import type { WorkflowTurnSettlement } from './turn-boundary';

/** The canonical entity a launch is about, when the start names one. */
export interface ConversationWorkflowLaunchEntity {
  readonly entityType: string;
  readonly entityId: string;
}

/** The review answer that dismisses the open readiness finding. */
export const READINESS_DISMISS_ACTION = 'implementation_readiness_dismiss';

/** Everything that can move a conversation workflow. */
export type ConversationWorkflowEvent =
  | {
      readonly type: 'launch';
      readonly kickoffText?: string;
      readonly entity?: ConversationWorkflowLaunchEntity;
    }
  | { readonly type: 'text_reply'; readonly messageId: string; readonly text: string }
  | {
      readonly type: 'review_answer';
      readonly messageId: string;
      /** The step the answer was accepted for; at any other step it is refused. */
      readonly step: string;
      readonly action: SubmissionToolAction['action'];
      readonly payload?: SubmissionToolAction['payload'];
      /** The reviewed plan the API resolved for an accepted Coding Plan approval. */
      readonly reviewedCodingPlan?: ReviewedCodingPlan;
      /** For a readiness Dismiss: the disposition the Run currently records, read at delivery. */
      readonly readinessOnRun?: ImplementationReadinessDisposition | null;
    }
  | {
      readonly type: 'decision_report_answer';
      readonly messageId: string;
      /** The step the user answered, when known; at any other step it is refused. */
      readonly step?: string;
      readonly answer: DecisionReportAnswer;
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
