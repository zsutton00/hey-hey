import type { ImplementRuntimeSelection, LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import type {
  DecisionReportAnswer,
  ImplementationReadinessDisposition,
} from '@hey-hey/contracts/api/models';
import {
  initialTransition,
  setup,
  transition,
  type AnyMachineSnapshot,
  type AnyStateMachine,
  type ExecutableActionObject,
  type ToExecutableAction,
} from 'xstate';

import type { LocalAnyPromptPayload } from '../shared/agent-bridge-contract/contract';
import type { ConversationWorkflowEvent } from './events';

/** The turn and review references a definition needs to advance. Never review content. */
export type ConversationWorkflowReferences = Record<string, string>;

/** An agent Turn a step asks for: a registered handler and the inputs it expects. */
export interface ConversationWorkflowTurnRequest {
  readonly promptType: LocalPromptType;
  readonly payload: LocalAnyPromptPayload;
}

/**
 * What a step shows the person in the conversation: text, such as why it cannot
 * go on, or the readiness review card for a finding, answered at `step`.
 */
export type ConversationWorkflowNotice =
  | { readonly text: string }
  | {
      readonly implementationReadinessReview: {
        readonly disposition: ImplementationReadinessDisposition;
        readonly step: string;
      };
    };

/**
 * Definitions are built from this setup. Each top-level state is a step; the
 * events it handles are the events it accepts. A transition waits, reaches a
 * final state to finish, or raises `requestTurn` to schedule a Turn. It may
 * also raise `postNotice` to tell the person something in the conversation.
 */
export const conversationWorkflowSetup = setup({
  types: {
    context: {} as ConversationWorkflowReferences,
    events: {} as ConversationWorkflowEvent,
  },
  actions: {
    requestTurn: (arguments_, params: ConversationWorkflowTurnRequest) => {
      void arguments_;
      void params;
    },
    postNotice: (arguments_, params: ConversationWorkflowNotice) => {
      void arguments_;
      void params;
    },
  },
});

/** What an approved plan needs applied to the Run before the approval is accepted. */
export interface ConversationWorkflowApprovalHandoff {
  readonly requiredServiceIds: readonly string[];
  readonly runtime?: ImplementRuntimeSelection;
}

/**
 * How a step takes a decision report answer. `asChatReply` turns it into the
 * plain-text reply the report used to send and delivers that as a reply;
 * `notAnswerable` refuses it.
 */
export type ConversationWorkflowDecisionAnswer = 'asChatReply' | 'notAnswerable';

export interface ConversationWorkflowDefinition {
  readonly workflowType: string;
  readonly machine: AnyStateMachine;
  /** Every step's declaration of how it takes a decision report answer. */
  readonly decisionAnswers: Readonly<Record<string, ConversationWorkflowDecisionAnswer>>;
  /**
   * The handoff an accepted input needs before its transition is saved, or null.
   * When the Run cannot apply it, the input is refused and the step stays put.
   */
  readonly approvalHandoff?: (
    event: ConversationWorkflowEvent,
    next: ConversationWorkflowPosition,
  ) => ConversationWorkflowApprovalHandoff | null;
}

export interface ConversationWorkflowPosition {
  readonly step: string;
  readonly references: ConversationWorkflowReferences;
}

export interface ConversationWorkflowTransition {
  readonly position: ConversationWorkflowPosition;
  readonly finished: boolean;
  readonly turnRequest: ConversationWorkflowTurnRequest | null;
  readonly notices: ReadonlyArray<ConversationWorkflowNotice>;
}

type TurnRequestAction = ToExecutableAction<{
  type: 'requestTurn';
  params: ConversationWorkflowTurnRequest;
}>;

type NoticeAction = ToExecutableAction<{
  type: 'postNotice';
  params: ConversationWorkflowNotice;
}>;

/** XState erases action parameter types; `conversationWorkflowSetup` is what fixes them. */
const isTurnRequestAction = (action: ExecutableActionObject): action is TurnRequestAction =>
  action.type === 'requestTurn';

const isNoticeAction = (action: ExecutableActionObject): action is NoticeAction =>
  action.type === 'postNotice';

const toTransition = (
  definition: ConversationWorkflowDefinition,
  [snapshot, actions]: [AnyMachineSnapshot, ReadonlyArray<ExecutableActionObject>],
): ConversationWorkflowTransition => {
  if (snapshot.status === 'error') {
    throw new Error(`Workflow "${definition.workflowType}" failed to evaluate an event.`, {
      cause: snapshot.error,
    });
  }
  if (typeof snapshot.value !== 'string') {
    throw new Error(`Workflow "${definition.workflowType}" must use top-level steps only.`);
  }
  const turnRequests = actions.filter(isTurnRequestAction).map((action) => action.params);
  if (turnRequests.length > 1) {
    throw new Error(
      `Workflow "${definition.workflowType}" requested ${String(turnRequests.length)} Turns in one step.`,
    );
  }

  const finished = snapshot.status === 'done';
  if (finished && turnRequests.length > 0) {
    throw new Error(`Workflow "${definition.workflowType}" requested a Turn while finishing.`);
  }

  return {
    position: { step: snapshot.value, references: snapshot.context },
    finished,
    turnRequest: turnRequests[0] ?? null,
    notices: actions.filter(isNoticeAction).map((action) => action.params),
  };
};

/** Whether a saved step still exists in the definition that is about to resume it. */
export const definesWorkflowStep = (
  definition: ConversationWorkflowDefinition,
  step: string,
): boolean => Object.hasOwn(definition.machine.states, step);

/**
 * Evaluates one event against a saved step, without running an actor. Null means
 * the step does not accept the event.
 */
export const applyWorkflowEvent = (
  definition: ConversationWorkflowDefinition,
  position: ConversationWorkflowPosition,
  event: ConversationWorkflowEvent,
): ConversationWorkflowTransition | null => {
  const snapshot = definition.machine.resolveState({
    value: position.step,
    context: position.references,
  });
  if (!snapshot.can(event)) {
    return null;
  }

  return toTransition(definition, transition(definition.machine, snapshot, event));
};

/** The first position of a new workflow: the definition's initial step, then launch. */
export const launchWorkflow = (
  definition: ConversationWorkflowDefinition,
  event: Extract<ConversationWorkflowEvent, { type: 'launch' }>,
): ConversationWorkflowTransition => {
  const initial = toTransition(definition, initialTransition(definition.machine));
  const launched = applyWorkflowEvent(definition, initial.position, event);
  if (!launched) {
    throw new Error(
      `Workflow "${definition.workflowType}" does not accept launch at step "${initial.position.step}".`,
    );
  }

  return launched;
};

/**
 * The plain-text reply a decision report answer stands for: one
 * `Question: Choice` line per pick in report order, then the notes.
 */
export const decisionAnswerAsChatReply = (answer: DecisionReportAnswer): string => {
  const picks = answer.selections
    .map((selection) => `${selection.groupTitle}: ${selection.choiceLabel}`)
    .join('\n');
  const notes = answer.notes.trim();

  return notes ? `${picks}\n\nGeneral notes:\n${notes}` : picks;
};
