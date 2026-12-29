import { useApolloClient } from "@apollo/client/react";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { usePathService } from "../../contexts/PathServiceContext";
import type { ConversationSourceCard } from "../AgentSession/operations/launchAgentSession";
import { reconcileAcceptedAgentLaunch } from "../../data/agentLaunchReconciliation";
import { agentSessionQueryOptions } from "../../data/collections/agentSessions";
import { refreshConversation } from "../../data/graphql/conversationCache";
import { log } from "../../utils/logger";
import type { AgentSessionLaunchResult } from "../AgentSession/operations/launchAgentSession";
import { useLaunchAgentSession } from "../AgentSession/operations/useLaunchAgentSession";
import type { SurfaceSelection } from "../AgentSession/surfaceSelectionMemory";
import type { FollowOnCopy } from "./followOnCopy";
import { buildFollowOnLaunchBinding } from "./followOnLaunch";
import { placeFromSession, type FollowOnPlace } from "./followOnPlace";
import { checkFollowedSession } from "./followedSession";

/** What the window is showing when the person presses start. */
export interface ShownStart {
  place: FollowOnPlace;
  selection: SurfaceSelection;
  prompt: string;
}

export interface UseFollowOnSessionStartResult {
  start: (shown: ShownStart) => Promise<void>;
  starting: boolean;
  error: string | null;
  /** True once an attempt created a session, which later retries keep. */
  sessionPrepared: boolean;
}

/**
 * Starts a follow-on Quick session through the shared launch operation. One
 * window is one submission: a retry follows the session it already prepared.
 */
export const useFollowOnSessionStart = ({
  organizationId,
  projectId,
  copy,
  logEvent,
  logContext,
  sourceCard,
  onStarted,
}: {
  organizationId: string;
  projectId: string;
  copy: FollowOnCopy;
  /** Prefix of every log event, such as "review_finding". */
  logEvent: string;
  /** What identifies this window in every log line. */
  logContext: Record<string, unknown>;
  /** The card the session is started from, which then shows it. */
  sourceCard?: ConversationSourceCard;
  /** Called once a session has started, before it opens. */
  onStarted: (agentSessionId: string) => void;
}): UseFollowOnSessionStartResult => {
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
      log.warn("api", `${logEvent}.start_failed`, {
        ...logContext,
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
    if (sourceCard) {
      void refreshConversation(graphqlClient, sourceCard.conversationId);
    }
    onStarted(sessionId);
    navigate(
      pathService.agentSession({ projectId, agentSessionId: sessionId }),
    );
  };

  /** The place as it is now: a worktree may have been attached since opening. */
  const currentPlace = async (
    shown: FollowOnPlace,
  ): Promise<FollowOnPlace | null> => {
    const agentSessionId = shown.followedSessionId;

    if (!agentSessionId) {
      return shown;
    }

    const current = await queryClient.fetchQuery({
      ...agentSessionQueryOptions(organizationId, projectId, agentSessionId),
      staleTime: 0,
    });
    const check = checkFollowedSession(current, { projectId, agentSessionId });
    if (!check.eligible || check.taskId !== shown.taskId) {
      log.warn("api", `${logEvent}.session_no_longer_eligible`, {
        ...logContext,
        followedSessionId: agentSessionId,
        reason: check.eligible ? "different_task" : check.rejection,
      });
      setError(t(`${copy}.unavailable`));
      return null;
    }

    const place = placeFromSession(check, shown.taskName);
    const newlyUnrecorded = place.unrecordedServiceIds.some(
      (id) => !shown.unrecordedServiceIds.includes(id),
    );
    if (place.machineId !== shown.machineId || newlyUnrecorded) {
      setError(t(`${copy}.workspaceChanged`));
      return null;
    }

    return place;
  };

  const submit = async (shown: ShownStart) => {
    // Whatever became of an earlier start decides before anything new starts.
    const earlier = await launcher.prepareRetry();
    if (earlier) {
      finish(earlier);
      return;
    }

    const place = await currentPlace(shown.place);
    if (!place) {
      return;
    }

    const binding = buildFollowOnLaunchBinding({
      organizationId,
      projectId,
      place,
      selection: shown.selection,
    });
    finish(
      await launcher.launch(
        { machineId: place.machineId, prompt: shown.prompt },
        { ...binding, ...(sourceCard ? { sourceCard } : {}) },
      ),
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
      log.error("api", `${logEvent}.start_threw`, {
        ...logContext,
        error: reason,
      });
      setError(`${t(`${copy}.startFailed`)} ${reason}`);
    } finally {
      pending.current = false;
      setStarting(false);
    }
  };

  return { start, starting, error, sessionPrepared };
};
