import { useEffect } from "react";
import { useAgentSession } from "../../data/hooks/useAgentSession";
import { useWorkItem } from "../../data/hooks/useWorkItem";
import { log } from "../../utils/logger";
import {
  checkFollowedSession,
  supportsQuickSessions,
  type FollowedSession,
} from "../FollowOnSession/followedSession";

export type ReviewedSessionState =
  | { status: "loading" }
  | { status: "unavailable"; reason: string }
  | ({ status: "ready"; taskName: string } & FollowedSession);

/**
 * The reviewed session read from the platform with its task, or why a Quick
 * session cannot follow on from it.
 */
export const useReviewedSession = ({
  organizationId,
  projectId,
  agentSessionId,
}: {
  organizationId: string;
  projectId: string;
  agentSessionId: string;
}): ReviewedSessionState => {
  const sessionRead = useAgentSession(
    organizationId,
    projectId,
    agentSessionId,
  );
  const check = sessionRead.agentSession
    ? checkFollowedSession(sessionRead.agentSession, {
        projectId,
        agentSessionId,
      })
    : null;
  const taskId = check?.eligible ? check.taskId : "";
  const taskRead = useWorkItem(organizationId, "task", taskId, {
    projectId,
    enabled: !!taskId,
  });
  const { workItem } = taskRead;

  const unavailable = ((): string | null => {
    if (check && !check.eligible) {
      return check.rejection;
    }
    if (!sessionRead.agentSession && sessionRead.error) {
      return `session_read_failed: ${sessionRead.error.message}`;
    }
    if (check && !workItem && taskRead.error) {
      return `task_read_failed: ${taskRead.error.message}`;
    }
    if (workItem && !supportsQuickSessions(workItem.type)) {
      return "unsupported_work_item_type";
    }
    return null;
  })();

  useEffect(() => {
    if (unavailable) {
      log.warn("conversation_viewer", "review_finding.session_unavailable", {
        agentSessionId,
        projectId,
        reason: unavailable,
      });
    }
  }, [agentSessionId, projectId, unavailable]);

  if (unavailable) {
    return { status: "unavailable", reason: unavailable };
  }
  if (!check?.eligible || !workItem || workItem.id !== check.taskId) {
    return { status: "loading" };
  }

  return {
    status: "ready",
    session: check.session,
    taskId: check.taskId,
    machineId: check.machineId,
    taskName: workItem.name,
  };
};
