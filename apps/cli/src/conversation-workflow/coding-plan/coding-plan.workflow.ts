import { LocalPromptType, RunEntityReferenceEntityTypeEnum } from '@hey-hey/contracts/agent-bridge';
import {
  WorkflowName,
  type ImplementationReadinessDisposition,
} from '@hey-hey/contracts/api/models';
import type {
  FeatureSyncDiscrepancy,
  ImplementRuntimeSelection,
} from '@hey-hey/contracts/agent-bridge';
import { assign } from 'xstate';
import { z } from 'zod';

import { FEATURE_SYNC_ACTIONS } from '../../agents/feature-sync/submission-tools';
import {
  parseImplementationReadinessDisposition,
  resolveDispositionForRun,
} from '../../agents/implementation-readiness/readiness-disposition';
import {
  CodingPlanVersionApprovalSchema,
  ImplementationReadinessDismissWorkflowAnswerSchema,
} from '../../generated/coding-plan.schemas';
import { featureSyncDiscrepancySchema } from '../../server/conversation-dispatch/trigger-payload-schemas';
import type { LocalImplementPromptPayload } from '../../shared/agent-bridge-contract/runtime-types';
import {
  conversationWorkflowSetup,
  type ConversationWorkflowDecisionAnswer,
  type ConversationWorkflowDefinition,
  type ConversationWorkflowReferences,
  type ConversationWorkflowTurnRequest,
} from '../definition';
import { type ConversationWorkflowEvent, READINESS_DISMISS_ACTION } from '../events';

/**
 * Step names. The planner step keeps the review node id the approval control
 * names, so an approval is accepted only while the planner is the waiting step.
 */
export const CODING_PLAN_STEPS = {
  STARTING: 'starting',
  ANALYZE: 'feature-sync-analyze',
  ITERATE: 'feature-sync-iterate',
  READINESS_REVIEW: 'feature-sync-implementation-readiness-review',
  PLANNER: 'feature-sync-coding-plan',
  IMPLEMENT: 'feature-sync-implement',
  FINISHED: 'finished',
} as const;

const APPROVED = 'APPROVED';

const STALE_DISMISS_NOTICE =
  'This dismissal was not applied because it is for an earlier readiness finding. ' +
  'Review the latest finding and dismiss it there.';

/** The REVIEW_REQUIRED finding a task check reported; the card shows it. */
const outcomeReviewDisposition = (event: TurnOutcome): ImplementationReadinessDisposition => {
  const disposition = parseImplementationReadinessDisposition(
    event.result?.payload?.['disposition'],
  );
  if (disposition.state !== 'REVIEW_REQUIRED' || !disposition.finding) {
    throw new Error('A readiness review requires a REVIEW_REQUIRED finding.');
  }

  return disposition;
};

/** Which card is open: its Run and source revision. The finding itself stays on the Run. */
const shownCardReference = (disposition: ImplementationReadinessDisposition): string =>
  JSON.stringify({
    runId: disposition.sourceSnapshot.runId,
    sourceRevision: disposition.sourceSnapshot.sourceRevision,
  });

/**
 * The finding on the open card, as the Run records it at delivery. It is the
 * shown one only while it is still awaiting review for the card's revision.
 */
const shownReviewDisposition = ({
  context,
  event,
}: {
  context: CodingPlanReferences;
  event: CodingPlanEvent;
}): ImplementationReadinessDisposition | null => {
  const card = context['readinessCard'];
  if (event.type !== 'review_answer' || !event.readinessOnRun || !card) {
    return null;
  }
  const onRun = event.readinessOnRun;
  const matchesCard = onRun.state === 'REVIEW_REQUIRED' && shownCardReference(onRun) === card;

  return matchesCard ? onRun : null;
};

const isReadinessDismiss = ({ event }: { event: CodingPlanEvent }): boolean =>
  event.type === 'review_answer' && event.action === READINESS_DISMISS_ACTION;

/** A confirmed Dismiss names the Run and source revision of the finding on the card. */
const dismissMatchesShownFinding = (input: {
  context: CodingPlanReferences;
  event: CodingPlanEvent;
}): boolean => {
  const { event } = input;
  if (!isReadinessDismiss({ event }) || event.type !== 'review_answer') {
    return false;
  }
  const answer = ImplementationReadinessDismissWorkflowAnswerSchema.safeParse({
    action: event.action,
    payload: event.payload,
  });
  const shown = shownReviewDisposition(input);
  if (!answer.success || !shown) {
    return false;
  }
  const { runId, sourceRevision } = shown.sourceSnapshot;

  return (
    answer.data.payload.runId === runId && answer.data.payload.sourceRevision === sourceRevision
  );
};

/** The shown finding, dismissed for its own Run and source revision. */
const dismissedDisposition = (
  input: { context: CodingPlanReferences; event: CodingPlanEvent },
  resolvedAt: string,
): ImplementationReadinessDisposition => {
  const shown = shownReviewDisposition(input);
  if (!shown) {
    throw new Error('The readiness Dismiss no longer matches the open card.');
  }
  const { runId, sourceRevision } = shown.sourceSnapshot;

  return resolveDispositionForRun(shown, runId, sourceRevision, resolvedAt);
};
const APPROVAL_WITHOUT_PLAN_NOTICE =
  'This approval could not start implementation because it did not name the reviewed plan. ' +
  'Approve the latest plan version again.';
const APPROVAL_MISMATCH_NOTICE =
  'This approval could not start implementation because it names a different plan version ' +
  'than the one that was reviewed. Approve the latest plan version again.';

/**
 * What the workflow keeps while it waits: `taskId`, the launch prompt as
 * `initialPrompt`, and while iteration waits, the open `discrepancies` as JSON.
 */
type CodingPlanReferences = ConversationWorkflowReferences;

type CodingPlanEvent = ConversationWorkflowEvent;
type TurnOutcome = Extract<CodingPlanEvent, { type: 'turn_outcome' }>;
type ReviewAnswer = Extract<CodingPlanEvent, { type: 'review_answer' }>;

const discrepancyListSchema = z.array(featureSyncDiscrepancySchema).min(1);

/** Keeps only the fields a discrepancy actually has. */
const toDiscrepancy = ({
  summary,
  rationale,
  id,
  entityType,
  entityId,
  proposal,
}: z.infer<typeof featureSyncDiscrepancySchema>): FeatureSyncDiscrepancy => ({
  summary,
  rationale,
  ...(id !== undefined ? { id } : {}),
  ...(entityType !== undefined ? { entityType } : {}),
  ...(entityId !== undefined ? { entityId } : {}),
  ...(proposal !== undefined ? { proposal } : {}),
});

const parseDiscrepancies = (value: unknown): FeatureSyncDiscrepancy[] =>
  discrepancyListSchema.parse(value).map(toDiscrepancy);

/** The runtime chosen at approval, with only the fields that were chosen. */
const approvalRuntime = (payload: unknown): ImplementRuntimeSelection | undefined => {
  const runtime = CodingPlanVersionApprovalSchema.parse(payload).runtime;
  if (!runtime) {
    return undefined;
  }
  const { provider, model, reasoningEffort, fastMode } = runtime;

  return {
    provider,
    model,
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(fastMode !== undefined ? { fastMode } : {}),
  };
};

const outcomeAction = (event: CodingPlanEvent): string | null =>
  event.type === 'turn_outcome' ? (event.result?.action ?? null) : null;

const isOutcome =
  (action: string) =>
  ({ event }: { event: CodingPlanEvent }): boolean =>
    outcomeAction(event) === action;

/** Open discrepancies are read back from the saved step, so they are checked again here. */
const readSavedDiscrepancies = (references: CodingPlanReferences): FeatureSyncDiscrepancy[] => {
  const saved = references['discrepancies'];
  if (!saved) {
    throw new Error('Feature Sync iteration has no saved discrepancies to work on.');
  }

  return parseDiscrepancies(JSON.parse(saved));
};

const outcomeDiscrepancies = (event: TurnOutcome): FeatureSyncDiscrepancy[] =>
  parseDiscrepancies(event.result?.payload?.['discrepancies']);

const requireTaskId = (references: CodingPlanReferences): string => {
  const taskId = references['taskId'];
  if (!taskId) {
    throw new Error('Coding Plan has no task to plan.');
  }

  return taskId;
};

const analyzeTurn = (taskId: string, userMessage?: string): ConversationWorkflowTurnRequest => ({
  promptType: LocalPromptType.FeatureSyncAnalyze,
  payload: {
    promptType: LocalPromptType.FeatureSyncAnalyze,
    taskId,
    ...(userMessage ? { userMessage } : {}),
  },
});

const iterateTurn = (
  discrepancies: FeatureSyncDiscrepancy[],
  userMessage?: string,
): ConversationWorkflowTurnRequest => ({
  promptType: LocalPromptType.FeatureSyncIterate,
  payload: {
    promptType: LocalPromptType.FeatureSyncIterate,
    discrepancies,
    ...(userMessage ? { userMessage } : {}),
  },
});

/** The planner works on the task the workflow was launched for. */
const plannerTurn = (
  references: CodingPlanReferences,
  input: { implementationReadiness?: ImplementationReadinessDisposition; userMessage?: string },
): ConversationWorkflowTurnRequest => ({
  promptType: LocalPromptType.StartupSession,
  payload: {
    promptType: LocalPromptType.StartupSession,
    entity: {
      entityType: RunEntityReferenceEntityTypeEnum.Task,
      entityId: requireTaskId(references),
    },
    ...input,
  },
});

/** The answer's own plan version, when it is a conversational approval. */
const approvedVersionMessageId = (answer: ReviewAnswer): string | null => {
  const parsed = CodingPlanVersionApprovalSchema.safeParse(answer.payload);

  return parsed.success ? parsed.data.versionMessageId : null;
};

/**
 * Implement receives exactly what was reviewed: the plan version the API resolved
 * from the saved conversation, the discussion behind it, the person's approval
 * feedback, and the runtime they chose. Run applies that runtime and the plan's
 * required Services to this same Run before the Turn starts, or fails it visibly.
 */
const implementTurn = (answer: ReviewAnswer): ConversationWorkflowTurnRequest => {
  const approval = CodingPlanVersionApprovalSchema.parse(answer.payload);
  const runtime = approvalRuntime(answer.payload);
  const reviewed = answer.reviewedCodingPlan;
  if (!reviewed) {
    throw new Error('An approval reached Implement without its reviewed plan.');
  }
  const payload: LocalImplementPromptPayload = {
    approvedVersion: reviewed.approvedVersion,
    versionMessageId: reviewed.versionMessageId,
    planningDiscussion: reviewed.planningDiscussion,
    ...(approval.feedback ? { approvalFeedback: approval.feedback } : {}),
    ...(runtime ? { runtime } : {}),
  };

  return { promptType: LocalPromptType.Implement, payload };
};

const isApproval = ({ event }: { event: CodingPlanEvent }): boolean =>
  event.type === 'review_answer' && event.action === APPROVED;

const approvalNamesReviewedPlan = ({ event }: { event: CodingPlanEvent }): boolean =>
  event.type === 'review_answer' &&
  event.reviewedCodingPlan !== undefined &&
  approvedVersionMessageId(event) === event.reviewedCodingPlan.versionMessageId;

/**
 * Coding Plan for Plan Mode. Feature Sync checks the task first: a clean check
 * goes to the planner, discrepancies go through iteration until resolved and are
 * checked again. While planning, replies go to the planner and never approve.
 * Only an accepted approval of the current plan starts Implement, in this Run.
 */
type CodingPlanStep = (typeof CODING_PLAN_STEPS)[keyof typeof CODING_PLAN_STEPS];

/**
 * Every step that takes a reply takes a decision report answer as the same
 * plain-text reply the report always sent; Feature Sync's agent decides what
 * it means.
 */
const CODING_PLAN_DECISION_ANSWERS = {
  [CODING_PLAN_STEPS.STARTING]: 'notAnswerable',
  [CODING_PLAN_STEPS.ANALYZE]: 'asChatReply',
  [CODING_PLAN_STEPS.ITERATE]: 'asChatReply',
  [CODING_PLAN_STEPS.READINESS_REVIEW]: 'asChatReply',
  [CODING_PLAN_STEPS.PLANNER]: 'asChatReply',
  [CODING_PLAN_STEPS.IMPLEMENT]: 'asChatReply',
  [CODING_PLAN_STEPS.FINISHED]: 'notAnswerable',
} as const satisfies Record<CodingPlanStep, ConversationWorkflowDecisionAnswer>;

export const codingPlanWorkflow: ConversationWorkflowDefinition = {
  workflowType: WorkflowName.FeatureSync,
  decisionAnswers: CODING_PLAN_DECISION_ANSWERS,
  // Before the approval is accepted, the Run takes the plan's Services and the chosen runtime.
  approvalHandoff: (event, next) => {
    if (
      next.step !== CODING_PLAN_STEPS.IMPLEMENT ||
      event.type !== 'review_answer' ||
      !event.reviewedCodingPlan
    ) {
      return null;
    }
    const runtime = approvalRuntime(event.payload);

    return {
      requiredServiceIds: event.reviewedCodingPlan.approvedVersion.requiredServiceIds,
      ...(runtime ? { runtime } : {}),
    };
  },
  machine: conversationWorkflowSetup.createMachine({
    id: 'coding-plan',
    context: {},
    initial: CODING_PLAN_STEPS.STARTING,
    states: {
      [CODING_PLAN_STEPS.STARTING]: {
        on: {
          // A task-scoped launch only: anything else is refused at start.
          launch: {
            guard: ({ event }) =>
              event.type === 'launch' &&
              event.entity?.entityType === RunEntityReferenceEntityTypeEnum.Task,
            target: CODING_PLAN_STEPS.ANALYZE,
            actions: [
              assign(({ event }) =>
                event.type === 'launch' && event.entity
                  ? {
                      taskId: event.entity.entityId,
                      ...(event.kickoffText ? { initialPrompt: event.kickoffText } : {}),
                    }
                  : {},
              ),
              {
                type: 'requestTurn',
                params: ({ context }: { context: CodingPlanReferences }) =>
                  analyzeTurn(requireTaskId(context), context['initialPrompt']),
              },
            ],
          },
        },
      },

      [CODING_PLAN_STEPS.ANALYZE]: {
        on: {
          turn_outcome: [
            {
              guard: isOutcome(FEATURE_SYNC_ACTIONS.READINESS_CLEAR),
              target: CODING_PLAN_STEPS.PLANNER,
              actions: {
                type: 'requestTurn',
                params: ({ context, event }) =>
                  plannerTurn(context, {
                    implementationReadiness: parseImplementationReadinessDisposition(
                      (event as TurnOutcome).result?.payload?.['disposition'],
                    ),
                  }),
              },
            },
            {
              guard: isOutcome(FEATURE_SYNC_ACTIONS.READINESS_REVIEW_REQUIRED),
              target: CODING_PLAN_STEPS.READINESS_REVIEW,
              actions: [
                // Only which card is open is kept; the Run records the finding.
                assign(({ event }) => ({
                  readinessCard: shownCardReference(outcomeReviewDisposition(event as TurnOutcome)),
                })),
                {
                  type: 'postNotice',
                  params: ({ event }: { event: CodingPlanEvent }) => ({
                    implementationReadinessReview: {
                      disposition: outcomeReviewDisposition(event as TurnOutcome),
                      step: CODING_PLAN_STEPS.READINESS_REVIEW,
                    },
                  }),
                },
              ],
            },
            {
              guard: isOutcome(FEATURE_SYNC_ACTIONS.DISCREPANCY),
              target: CODING_PLAN_STEPS.ITERATE,
              actions: [
                assign(({ event }) => ({
                  discrepancies: JSON.stringify(outcomeDiscrepancies(event as TurnOutcome)),
                })),
                {
                  type: 'requestTurn',
                  params: ({ context }: { context: CodingPlanReferences }) =>
                    iterateTurn(readSavedDiscrepancies(context)),
                },
              ],
            },
            // A task check must end in a readiness outcome, as on the workflow service.
            {
              guard: isOutcome(FEATURE_SYNC_ACTIONS.NO_DISCREPANCY),
              target: CODING_PLAN_STEPS.ANALYZE,
              reenter: true,
              actions: {
                type: 'requestTurn',
                params: ({ context }) =>
                  analyzeTurn(requireTaskId(context), context['initialPrompt']),
              },
            },
            // Failed, stopped, or no outcome: wait here for the person to reply.
            { target: CODING_PLAN_STEPS.ANALYZE },
          ],
          text_reply: {
            actions: {
              type: 'requestTurn',
              params: ({ context, event }) =>
                analyzeTurn(
                  requireTaskId(context),
                  event.type === 'text_reply' ? event.text : undefined,
                ),
            },
          },
        },
      },

      // A reply is the clarification: the task check runs again with it. A confirmed
      // Dismiss of the finding on the card settles readiness and starts planning.
      [CODING_PLAN_STEPS.READINESS_REVIEW]: {
        on: {
          text_reply: {
            target: CODING_PLAN_STEPS.ANALYZE,
            actions: [
              assign({ readinessCard: '' }),
              {
                type: 'requestTurn',
                params: ({
                  context,
                  event,
                }: {
                  context: CodingPlanReferences;
                  event: CodingPlanEvent;
                }) =>
                  analyzeTurn(
                    requireTaskId(context),
                    event.type === 'text_reply' ? event.text : undefined,
                  ),
              },
            ],
          },
          review_answer: [
            {
              guard: dismissMatchesShownFinding,
              target: CODING_PLAN_STEPS.PLANNER,
              actions: [
                // The planner Turn records DISMISSED on the Run before it is admitted.
                {
                  type: 'requestTurn',
                  params: (input: { context: CodingPlanReferences; event: CodingPlanEvent }) =>
                    plannerTurn(input.context, {
                      implementationReadiness: dismissedDisposition(
                        input,
                        new Date().toISOString(),
                      ),
                    }),
                },
                assign({ readinessCard: '' }),
              ],
            },
            {
              guard: isReadinessDismiss,
              actions: { type: 'postNotice', params: { text: STALE_DISMISS_NOTICE } },
            },
          ],
        },
      },

      [CODING_PLAN_STEPS.ITERATE]: {
        on: {
          turn_outcome: [
            {
              guard: isOutcome(FEATURE_SYNC_ACTIONS.RESOLVED),
              target: CODING_PLAN_STEPS.ANALYZE,
              actions: [
                // Resolved: nothing stays open, so nothing is kept.
                assign({ discrepancies: '' }),
                {
                  type: 'requestTurn',
                  params: ({ context }: { context: CodingPlanReferences }) =>
                    analyzeTurn(requireTaskId(context), context['initialPrompt']),
                },
              ],
            },
            {
              guard: isOutcome(FEATURE_SYNC_ACTIONS.REVISED),
              target: CODING_PLAN_STEPS.ITERATE,
              reenter: true,
              actions: [
                assign(({ event }) => ({
                  discrepancies: JSON.stringify(outcomeDiscrepancies(event as TurnOutcome)),
                })),
                {
                  type: 'requestTurn',
                  params: ({ context }: { context: CodingPlanReferences }) =>
                    iterateTurn(readSavedDiscrepancies(context)),
                },
              ],
            },
            // The proposals are with the person; their reply continues iteration.
            { target: CODING_PLAN_STEPS.ITERATE },
          ],
          text_reply: {
            actions: {
              type: 'requestTurn',
              params: ({ context, event }) =>
                iterateTurn(
                  readSavedDiscrepancies(context),
                  event.type === 'text_reply' ? event.text : undefined,
                ),
            },
          },
        },
      },

      [CODING_PLAN_STEPS.PLANNER]: {
        on: {
          // A planner Turn ends with its plan in the conversation; the step waits for review.
          turn_outcome: { target: CODING_PLAN_STEPS.PLANNER },
          // A reply is planning input, never approval.
          text_reply: {
            actions: {
              type: 'requestTurn',
              params: ({ context, event }) =>
                plannerTurn(
                  context,
                  event.type === 'text_reply' ? { userMessage: event.text } : {},
                ),
            },
          },
          review_answer: [
            {
              guard: ({ event }) => isApproval({ event }) && approvalNamesReviewedPlan({ event }),
              target: CODING_PLAN_STEPS.IMPLEMENT,
              actions: {
                type: 'requestTurn',
                params: ({ event }) => implementTurn(event as ReviewAnswer),
              },
            },
            {
              guard: ({ event }) =>
                isApproval({ event }) &&
                event.type === 'review_answer' &&
                event.reviewedCodingPlan === undefined,
              actions: { type: 'postNotice', params: { text: APPROVAL_WITHOUT_PLAN_NOTICE } },
            },
            {
              guard: isApproval,
              actions: { type: 'postNotice', params: { text: APPROVAL_MISMATCH_NOTICE } },
            },
          ],
        },
      },

      [CODING_PLAN_STEPS.IMPLEMENT]: {
        on: {
          turn_outcome: { target: CODING_PLAN_STEPS.FINISHED },
          // A reply while Implement runs is ordinary coding input in the same Run.
          text_reply: {
            actions: {
              type: 'requestTurn',
              params: ({ event }) => ({
                promptType: LocalPromptType.CodingFreeform,
                payload: {
                  promptType: LocalPromptType.CodingFreeform,
                  userMessage: event.type === 'text_reply' ? event.text : '',
                },
              }),
            },
          },
        },
      },

      [CODING_PLAN_STEPS.FINISHED]: { type: 'final' },
    },
  }),
};
