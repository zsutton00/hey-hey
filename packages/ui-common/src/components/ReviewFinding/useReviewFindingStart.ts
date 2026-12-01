import { useApolloClient } from "@apollo/client/react";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { usePathService } from "../../contexts/PathServiceContext";
import { reconcileAcceptedAgentLaunch } from "../../data/agentLaunchReconciliation";
import { agentSessionQueryOptions } from "../../data/collections/agentSessions";
import { log } from "../../utils/logger";
import type { AgentSessionLaunchResult } from "../AgentSession/operations/launchAgentSession";
import { useLaunchAgentSession } from "../AgentSession/operations/useLaunchAgentSession";
import type { SurfaceSelection } from "../AgentSession/surfaceSelectionMemory";
import type { ReviewFindingOpeningRequest } from "../../contexts/types/persistentModalRequest";
import {
  buildReviewFindingLaunchBinding,
  buildReviewFindingPrompt,
} from "./reviewFindingLaunchBinding";
import { resolveReviewedSessionPlaces } from "./reviewedSessionPlaces";
import { checkReviewedSession } from "./useReviewedSession";

/** What the window is showing when the person presses start. */
export interface ShownStart {
  machineId: string;
  taskName: string;
  unrecordedServiceIds: readonly string[];
  selection: SurfaceSelection;
  notes: string;
}

export interface UseReviewFindingStartResult {
  start: (shown: ShownStart) => Promise<void>;
  starting: boolean;
  error: string | null;
  /** True once an attempt created a session, which later retries keep. */
  sessionPrepared: boolean;
}

/**
 * Starts the finding's session through the shared launch operation. One window
 * is one submission: a retry follows the session it already prepared.
 */
export const useReviewFindingStart = (
  request: ReviewFindingOpeningRequest,
  onStarted: () => void,
): UseReviewFindingStartResult => {
  const { organizationId, projectId, agentSessionId, reportId, reportTitle } =
    request;
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const graphqlClient = useApolloClient();
  const navigate = useNavigate();
  const pathService = usePathService();
  const launcher = useLaunchAgentSession();
  const pending = useRef(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionPrepared, setSessionPrepared] = useState(false);

  const finish = (result: AgentSessionLaunchResult) => {
    if (result.session) {
      setSessionPrepared(true);
    }
    if (!result.ok) {
      log.warn("api", "review_finding.start_failed", {
        reportId,
        reviewedSessionId: agentSessionId,
        sessionId: result.session?.id,
        stage: result.stage,
        code:
          result.operation && "code" in result.operation
            ? result.operation.code
            : undefined,
        error: result.error,
      });
      setError(result.error);
      return;
    }

    const sessionId = result.session.id;
    reconcileAcceptedAgentLaunch(queryClient, graphqlClient, {
      organizationId,
      projectId,
      agentSessionId: sessionId,
      conversationId: result.conversationId,
    });
    onStarted();
    navigate(
      pathService.agentSession({ projectId, agentSessionId: sessionId }),
    );
  };

  const submit = async (shown: ShownStart) => {
    // Whatever became of an earlier start decides before anything new starts.
    const earlier = await launcher.prepareRetry();
    if (earlier) {
      finish(earlier);
      return;
    }

    // A worktree may have been attached since the window opened.
    const current = await queryClient.fetchQuery({
      ...agentSessionQueryOptions(organizationId, projectId, agentSessionId),
      staleTime: 0,
    });
    const check = checkReviewedSession(current, { projectId, agentSessionId });
    if (!check.eligible) {
      log.warn("api", "review_finding.session_no_longer_eligible", {
        reportId,
        reviewedSessionId: agentSessionId,
        reason: check.rejection,
      });
      setError(t("reviewFinding.unavailable"));
      return;
    }
    const { places, unrecordedServiceIds } =
      resolveReviewedSessionPlaces(current);
    const newlyUnrecorded = unrecordedServiceIds.some(
      (id) => !shown.unrecordedServiceIds.includes(id),
    );
    if (check.machineId !== shown.machineId || newlyUnrecorded) {
      setError(t("reviewFinding.workspaceChanged"));
      return;
    }

    const prompt = buildReviewFindingPrompt({
      reportId,
      reportTitle,
      finding: request.findingMarkdown,
      notes: shown.notes,
      notesHeading: t("reviewFinding.notesHeading"),
    });
    const binding = buildReviewFindingLaunchBinding({
      organizationId,
      projectId,
      reviewedSession: current,
      taskId: check.taskId,
      taskName: shown.taskName,
      places,
      selection: shown.selection,
    });
    finish(
      await launcher.launch({ machineId: check.machineId, prompt }, binding),
    );
  };

  const start = async (shown: ShownStart) => {
    if (pending.current) {
      return;
    }
    pending.current = true;
    setStarting(true);
    setError(null);
    try {
      await submit(shown);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      log.error("api", "review_finding.start_threw", {
        reportId,
        reviewedSessionId: agentSessionId,
        error: reason,
      });
      setError(`${t("reviewFinding.startFailed")} ${reason}`);
    } finally {
      pending.current = false;
      setStarting(false);
    }
  };

  return { start, starting, error, sessionPrepared };
};
