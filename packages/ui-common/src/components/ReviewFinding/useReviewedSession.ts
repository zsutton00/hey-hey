import { useEffect } from "react";
import { AgentSessionType, EntityType, type AgentSessionDto } from "../../api";
import { getMethodConfig } from "../../agents/coordination/sessionMethodRegistry";
import { useAgentSession } from "../../data/hooks/useAgentSession";
import { useWorkItem } from "../../data/hooks/useWorkItem";
import { log } from "../../utils/logger";
import { REVIEW_FINDING_METHOD } from "./reviewFindingLaunchBinding";

export type ReviewedSessionRejection =
  | "different_session"
  | "different_project"
  | "not_a_coding_session"
  | "no_task"
  | "no_machine"
  | "unsupported_work_item_type";

/** A coding session a Quick session can follow on from. */
export interface ReviewedSession {
  session: AgentSessionDto;
  taskId: string;
  machineId: string;
}

export type ReviewedSessionCheck =
  | ({ eligible: true } & ReviewedSession)
  | { eligible: false; rejection: ReviewedSessionRejection };

/** What the session record alone says; the work item's type is checked apart. */
export const checkReviewedSession = (
  session: AgentSessionDto,
  expected: { projectId: string; agentSessionId: string },
): ReviewedSessionCheck => {
  const reject = (
    rejection: ReviewedSessionRejection,
  ): ReviewedSessionCheck => ({ eligible: false, rejection });

  if (session.id !== expected.agentSessionId) {
    return reject("different_session");
  }
  if (session.projectId !== expected.projectId) {
    return reject("different_project");
  }
  if (session.type !== AgentSessionType.Coding) {
    return reject("not_a_coding_session");
  }
  if (session.entityType !== EntityType.Task || !session.entityId) {
    return reject("no_task");
  }
  if (!session.machineId) {
    return reject("no_machine");
  }

  return {
    eligible: true,
    session,
    taskId: session.entityId,
    machineId: session.machineId,
  };
};

export const supportsQuickSessions = (workItemTypeKey: string): boolean =>
  getMethodConfig(REVIEW_FINDING_METHOD).compatibleWorkItemTypeKeys.includes(
    workItemTypeKey,
  );

export type ReviewedSessionState =
  | { status: "loading" }
  | { status: "unavailable"; reason: string }
  | ({ status: "ready"; taskName: string } & ReviewedSession);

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
    ? checkReviewedSession(sessionRead.agentSession, {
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
