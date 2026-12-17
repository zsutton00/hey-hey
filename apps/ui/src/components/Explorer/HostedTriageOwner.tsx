import { OpenItemsTriageSessionContent } from "./OpenItemsTriageSessionContent";
import { TriageError } from "./TriageError";
import { TriageLoading } from "./TriageLoading";
import { TriageModalState } from "./TriageModalState";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { IconButton } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import { useTranslation } from "react-i18next";
import { useOpenItemsTriageSession } from "@hey-hey/ui-common/data";
import type {
  OpenItemsTriageResultStatus,
  OpenItemsTriageRunOptions,
} from "@hey-hey/ui-common/components";
import { PreviewModal } from "../PreviewModal";
import { type OpenItemsTriageReviewBinding } from "./OpenItemsTriageContent";
import { TRIAGE_TITLE_ID } from "./OpenItemsTriageModalHeader";
import {
  OpenItemsTriageHelp,
  TRIAGE_HELP_DESCRIPTION_ID,
} from "./OpenItemsTriageHelp";
import { OpenItemsTriageCloseConfirmation } from "./OpenItemsTriageCloseConfirmation";
import {
  confirmingStopsRun,
  initialTriageReview,
  reduceTriageReview,
  type TriageActivity,
  type TriageStopResult,
} from "./openItemsTriageReview";

// The start screen is narrower than a review; the review keeps the dialog default.
const TRIAGE_START_DIALOG_WIDTH = 440;
/** Sessions and results use most of the window so the before/after comparison fits. */
const TRIAGE_SESSION_DIALOG_WIDTH = "80vw";
/** Once results show, the dialog takes the full available height so the
 * suggestion rail and the comparison can fill it. */
const TRIAGE_RESULTS_DIALOG_HEIGHT = "90vh";

/**
 * Owns one transient triage review for a single modal opening. Every close
 * path (× control, Escape, backdrop) goes through `handleRequestClose`.
 */
export function OpenItemsTriageReview({
  organizationId,
  projectId,
  open,
  onClosed,
  ownerKey,
}: {
  organizationId: string;
  projectId: string;
  open: boolean;
  onClosed: () => void;
  ownerKey: string;
}) {
  const { t } = useTranslation();
  const session = useOpenItemsTriageSession();
  const [state, dispatch] = useReducer(reduceTriageReview, initialTriageReview);
  const stop = useRef<(() => Promise<TriageStopResult>) | null>(null);
  const { closed, gate, phase, requestMessageIds } = state;
  const sessionId = phase.kind === "session" ? phase.agentSessionId : null;
  const currentSessionId = useRef(sessionId);
  currentSessionId.current = closed ? null : sessionId;
  // The dialog takes the full height only once a result is on screen, and a
  // follow-up run keeps it rather than shrinking back under the old results.
  const [resultsShownFor, setResultsShownFor] = useState<string | null>(null);
  const handleResultPresence = useCallback(
    (present: boolean) => {
      if (present && sessionId) setResultsShownFor(sessionId);
    },
    [sessionId],
  );
  const fillHeight =
    !!sessionId && resultsShownFor === sessionId && gate.kind === "none";

  useEffect(() => {
    if (closed) onClosed();
  }, [closed, onClosed]);

  const { mutate } = session;
  const resolveSession = useCallback(async () => {
    try {
      const result = await mutate({ organizationId, projectId });
      dispatch({ type: "resolved", agentSessionId: result.agentSessionId });
    } catch (cause) {
      dispatch({
        type: "resolveFailed",
        message:
          cause instanceof Error
            ? cause.message
            : t("triage.sessionError", "Unable to open cleanup."),
      });
    }
  }, [mutate, organizationId, projectId, t]);
  const handleRun = useCallback(
    (options: OpenItemsTriageRunOptions) => {
      dispatch({ type: "run", options });
      return resolveSession();
    },
    [resolveSession],
  );
  const handleRerun = useCallback(() => {
    dispatch({ type: "rerun" });
    return resolveSession();
  }, [resolveSession]);
  const handleKeepReviewing = useCallback(
    () => dispatch({ type: "keepReviewing" }),
    [],
  );
  const stopsRun = confirmingStopsRun(state);
  const handleConfirmClose = useCallback(async () => {
    dispatch({ type: "confirmClose" });
    if (!stopsRun) return;
    // Without a mounted page nothing was submitted, so there is nothing to stop.
    const result = stop.current ? await stop.current() : { ok: true as const };
    dispatch(
      result.ok
        ? { type: "stopAdmitted" }
        : { type: "stopFailed", message: result.error },
    );
  }, [stopsRun]);
  const gateKind = gate.kind;
  const handleRequestClose = useCallback(() => {
    // Dismissing the warning closes, the same as pressing Close.
    if (gateKind === "confirm") {
      void handleConfirmClose();
      return;
    }
    dispatch({ type: "requestClose" });
  }, [gateKind, handleConfirmClose]);
  const handleSessionFailed = useCallback(
    (message: string) => {
      if (sessionId && currentSessionId.current === sessionId)
        dispatch({ type: "sessionFailed", message });
    },
    [sessionId],
  );
  const handleFreshPassSubmitted = useCallback(
    (messageId: string) => {
      if (sessionId && currentSessionId.current === sessionId)
        dispatch({ type: "freshPassSubmitted", messageId });
    },
    [sessionId],
  );
  const handleFollowUpSubmitted = useCallback(
    (messageId: string) => {
      if (sessionId && currentSessionId.current === sessionId)
        dispatch({ type: "followUpSubmitted", messageId });
    },
    [sessionId],
  );
  const handleActivity = useCallback(
    (
      activity: TriageActivity,
      runActive: boolean,
      resultStatus: OpenItemsTriageResultStatus,
    ) => {
      if (sessionId && currentSessionId.current === sessionId)
        dispatch({ type: "activity", activity, runActive, resultStatus });
    },
    [sessionId],
  );
  const handleRegisterStop = useCallback(
    (next: (() => Promise<TriageStopResult>) | null) => {
      stop.current = next;
    },
    [],
  );

  const closeGate =
    gate.kind === "none" ? undefined : (
      <OpenItemsTriageCloseConfirmation
        gate={gate}
        onKeep={handleKeepReviewing}
        onConfirm={() => void handleConfirmClose()}
      />
    );
  const bindReview = (
    options: OpenItemsTriageRunOptions,
  ): OpenItemsTriageReviewBinding => ({
    options,
    requestMessageIds,
    onFreshPassSubmitted: handleFreshPassSubmitted,
    onFollowUpSubmitted: handleFollowUpSubmitted,
    onActivity: handleActivity,
    onResultPresence: handleResultPresence,
    onRunAgain: () => void handleRerun(),
    onLaunchFailed: handleSessionFailed,
    registerStop: handleRegisterStop,
    closeGate,
  });

  return (
    <PreviewModal
      ownerKey={ownerKey}
      workTitle={t("triage.title", "Open Items Cleanup")}
      closeControl={
        <IconButton
          aria-label={t("triage.close", "Close cleanup")}
          data-testid="open-items-triage-close"
          onClick={handleRequestClose}
        >
          <CloseIcon fontSize="small" />
        </IconButton>
      }
      open={open}
      onClose={handleRequestClose}
      layout="dialog"
      dialogWidth={
        phase.kind === "help"
          ? TRIAGE_START_DIALOG_WIDTH
          : TRIAGE_SESSION_DIALOG_WIDTH
      }
      dialogHeight={fillHeight ? TRIAGE_RESULTS_DIALOG_HEIGHT : undefined}
      labelledBy={TRIAGE_TITLE_ID}
      describedBy={
        phase.kind === "help" ? TRIAGE_HELP_DESCRIPTION_ID : undefined
      }
    >
      {phase.kind === "help" ? (
        <TriageModalState onClose={handleRequestClose}>
          <OpenItemsTriageHelp
            organizationId={organizationId}
            projectId={projectId}
            onRun={(options) => void handleRun(options)}
          />
        </TriageModalState>
      ) : phase.kind === "resolving" ? (
        <TriageModalState onClose={handleRequestClose}>
          <TriageLoading />
        </TriageModalState>
      ) : phase.kind === "resolveError" ? (
        <TriageModalState onClose={handleRequestClose}>
          <TriageError
            message={phase.message}
            onRetry={() => void handleRerun()}
          />
        </TriageModalState>
      ) : (
        <OpenItemsTriageSessionContent
          key={phase.agentSessionId}
          organizationId={organizationId}
          projectId={projectId}
          agentSessionId={phase.agentSessionId}
          onClose={handleRequestClose}
          onSessionFailed={handleSessionFailed}
          review={bindReview(phase.options)}
        />
      )}
    </PreviewModal>
  );
}
