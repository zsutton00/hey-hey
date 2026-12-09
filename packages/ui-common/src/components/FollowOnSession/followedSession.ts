import { AgentSessionType, EntityType, type AgentSessionDto } from "../../api";
import { getMethodConfig } from "../../agents/coordination/sessionMethodRegistry";

/** A follow-on session is always a Quick session. */
export const FOLLOW_ON_METHOD = "quick";

export type FollowedSessionRejection =
  | "different_session"
  | "different_project"
  | "not_a_coding_session"
  | "no_task"
  | "no_machine"
  | "unsupported_work_item_type";

/** A coding session a Quick session can follow on from. */
export interface FollowedSession {
  session: AgentSessionDto;
  taskId: string;
  machineId: string;
}

export type FollowedSessionCheck =
  | ({ eligible: true } & FollowedSession)
  | { eligible: false; rejection: FollowedSessionRejection };

/** What the session record alone says; the work item's type is checked apart. */
export const checkFollowedSession = (
  session: AgentSessionDto,
  expected: { projectId: string; agentSessionId: string },
): FollowedSessionCheck => {
  const reject = (
    rejection: FollowedSessionRejection,
  ): FollowedSessionCheck => ({ eligible: false, rejection });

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
  getMethodConfig(FOLLOW_ON_METHOD).compatibleWorkItemTypeKeys.includes(
    workItemTypeKey,
  );
