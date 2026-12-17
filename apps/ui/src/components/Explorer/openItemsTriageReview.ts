/**
 * One transient Open Items triage review: help → resolving → session
 * (running ↔ results), and Run Again back through resolving to a new session,
 * plus the close gates every dismissal path goes through.
 * A review lives for exactly one modal opening; reopening starts a new one.
 * The mode, guidance, machine and runtime chosen at Run belong to the review:
 * follow-ups, Run Again and Try again reuse them, so every phase after help
 * carries them.
 */

import type {
  OpenItemsTriageResultStatus,
  OpenItemsTriageRunOptions,
} from "@hey-hey/ui-common/components";

export type TriageActivity = "running" | "results";

type TriageReviewPhase =
  | { kind: "help" }
  | { kind: "resolving"; options: OpenItemsTriageRunOptions }
  | {
      kind: "resolveError";
      message: string;
      options: OpenItemsTriageRunOptions;
    }
  | {
      kind: "session";
      options: OpenItemsTriageRunOptions;
      agentSessionId: string;
      activity: TriageActivity;
      /** Authoritative: a request is pending or the run is active. */
      runActive: boolean;
      resultStatus: OpenItemsTriageResultStatus;
    };

export type TriageCloseGate =
  | { kind: "none" }
  /** Closing would lose unapplied suggestions or stop a run. */
  | { kind: "confirm" }
  /** Stop submitted; `admitted` once the platform accepted it. */
  | { kind: "stopping"; admitted: boolean }
  | { kind: "stopFailed"; message: string };

export interface TriageReviewState {
  phase: TriageReviewPhase;
  gate: TriageCloseGate;
  /**
   * Request message ids this review submitted (the current fresh pass and its
   * follow-ups) — the only requests whose replies it may render.
   */
  requestMessageIds: readonly string[];
  closed: boolean;
}

export type TriageReviewEvent =
  /** The start screen's Tidy up / Spring cleaning with what was chosen there. */
  | { type: "run"; options: OpenItemsTriageRunOptions }
  /** Run Again and Try again: a new session with the review's own options. */
  | { type: "rerun" }
  | { type: "resolved"; agentSessionId: string }
  | { type: "resolveFailed"; message: string }
  /** The resolved session could not be loaded or has no conversation. */
  | { type: "sessionFailed"; message: string }
  | { type: "freshPassSubmitted"; messageId: string }
  | { type: "followUpSubmitted"; messageId: string }
  | {
      type: "activity";
      activity: TriageActivity;
      runActive: boolean;
      resultStatus: OpenItemsTriageResultStatus;
    }
  | { type: "requestClose" }
  | { type: "keepReviewing" }
  | { type: "confirmClose" }
  | { type: "stopAdmitted" }
  | { type: "stopFailed"; message: string };

type TriageActivityEvent = Extract<TriageReviewEvent, { type: "activity" }>;

export type TriageStopResult = { ok: true } | { ok: false; error: string };

export const initialTriageReview: TriageReviewState = {
  phase: { kind: "help" },
  gate: { kind: "none" },
  requestMessageIds: [],
  closed: false,
};

const close = (state: TriageReviewState): TriageReviewState => ({
  ...state,
  gate: { kind: "none" },
  closed: true,
});

function reduceActivity(
  state: TriageReviewState,
  { activity, runActive, resultStatus }: TriageActivityEvent,
): TriageReviewState {
  if (state.phase.kind !== "session") return state;
  const next = {
    ...state,
    phase: { ...state.phase, activity, runActive, resultStatus },
  };
  switch (state.gate.kind) {
    case "stopping":
      // Closing waits for authoritative state, never the stop request alone.
      return state.gate.admitted && !runActive ? close(next) : next;
    case "confirm":
    case "stopFailed":
      if (runActive) return next;
      // Nothing is left to lose. A missing result keeps the warning, so a reply
      // arriving just after the run ends is not thrown away.
      if (resultStatus === "applied") return close(next);
      // The run finished on its own: there is no longer a stop to retry.
      return activity === "results"
        ? { ...next, gate: { kind: "confirm" } }
        : next;
    default:
      return next;
  }
}

/** Whether closing now would lose neither a run nor an unapplied suggestion. */
function closesWithoutWarning({
  phase,
  requestMessageIds,
}: TriageReviewState): boolean {
  if (phase.kind !== "session") return true;
  if (phase.runActive) return false;
  return (
    requestMessageIds.length === 0 ||
    (phase.activity === "results" && phase.resultStatus !== "unapplied")
  );
}

/** Whether confirming the current gate has a run to stop first. */
export function confirmingStopsRun({
  phase,
  gate,
}: TriageReviewState): boolean {
  return (
    gate.kind === "stopFailed" ||
    (gate.kind === "confirm" &&
      phase.kind === "session" &&
      phase.activity === "running")
  );
}

export function reduceTriageReview(
  state: TriageReviewState,
  event: TriageReviewEvent,
): TriageReviewState {
  if (state.closed) return state;
  switch (event.type) {
    case "run":
      return state.phase.kind === "help"
        ? {
            ...state,
            phase: { kind: "resolving", options: event.options },
            requestMessageIds: [],
          }
        : state;
    case "rerun":
      // Run Again creates a new session; it is only admitted once the current
      // session's run has finished.
      return state.phase.kind === "resolveError" ||
        (state.phase.kind === "session" &&
          !state.phase.runActive &&
          state.phase.activity === "results" &&
          state.gate.kind === "none")
        ? {
            ...state,
            phase: { kind: "resolving", options: state.phase.options },
            requestMessageIds: [],
          }
        : state;
    case "resolved":
      return state.phase.kind === "resolving"
        ? {
            ...state,
            phase: {
              kind: "session",
              options: state.phase.options,
              agentSessionId: event.agentSessionId,
              activity: "running",
              runActive: false,
              resultStatus: "none",
            },
          }
        : state;
    case "resolveFailed":
      return state.phase.kind === "resolving"
        ? {
            ...state,
            phase: {
              kind: "resolveError",
              message: event.message,
              options: state.phase.options,
            },
          }
        : state;
    case "sessionFailed":
      return state.phase.kind === "session"
        ? {
            ...state,
            phase: {
              kind: "resolveError",
              message: event.message,
              options: state.phase.options,
            },
            gate: { kind: "none" },
          }
        : state;
    case "freshPassSubmitted":
      // A fresh pass (Run or Run Again) replaces the review's correlation set.
      return { ...state, requestMessageIds: [event.messageId] };
    case "followUpSubmitted":
      return {
        ...state,
        requestMessageIds: [...state.requestMessageIds, event.messageId],
      };
    case "activity":
      return reduceActivity(state, event);
    case "requestClose":
      switch (state.gate.kind) {
        case "none":
          return closesWithoutWarning(state)
            ? close(state)
            : { ...state, gate: { kind: "confirm" } };
        case "stopFailed":
          // Dismissing the stop error keeps the review.
          return { ...state, gate: { kind: "none" } };
        // Dismissing the warning is `confirmClose`: the owner sends that, since
        // it may also have a run to stop.
        case "confirm":
        case "stopping":
          return state;
      }
      return state;
    case "keepReviewing":
      return state.gate.kind === "stopping"
        ? state
        : { ...state, gate: { kind: "none" } };
    case "confirmClose":
      if (!confirmingStopsRun(state))
        return state.gate.kind === "confirm" ? close(state) : state;
      return { ...state, gate: { kind: "stopping", admitted: false } };
    case "stopAdmitted":
      if (state.gate.kind !== "stopping") return state;
      // An already-finished run is a no-op stop: close straight away.
      return state.phase.kind === "session" && state.phase.runActive
        ? { ...state, gate: { kind: "stopping", admitted: true } }
        : close(state);
    case "stopFailed":
      return state.gate.kind === "stopping"
        ? { ...state, gate: { kind: "stopFailed", message: event.message } }
        : state;
  }
}
