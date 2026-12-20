import { useEffect, useMemo } from "react";
import type { TaskMonitorFollowUp } from "../../api";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import { useAgentSession } from "../../data/hooks/useAgentSession";
import { log } from "../../utils/logger";
import type { FollowOnPlaceState } from "../FollowOnSession/FollowOnSessionDialog";
import {
  mainFolderPlace,
  placeFromSession,
} from "../FollowOnSession/followOnPlace";
import {
  checkFollowedSession,
  supportsQuickSessions,
} from "../FollowOnSession/followedSession";
import { followUpEvidenceEntries } from "./followUpSources";

/** The chosen Task as the window has read it. */
export type ChosenTaskRead =
  | { status: "unchosen" }
  | { status: "loading" }
  | { status: "failed"; reason: string }
  | { status: "loaded"; task: WorkItemResponseDto };

type Resolved = { state: FollowOnPlaceState; reason?: string };

const unavailable = (reason: string): Resolved => ({
  state: { status: "unavailable" },
  reason,
});

/**
 * Where a session about follow-ups works: where the session that ran the chosen
 * Task works. That session is the monitor's linked session for the Task, or
 * else the one a follow-up's evidence for that Task names, and is never guessed from the
 * Task. With neither, every Service works in its main folder on the monitor's
 * computer.
 */
export const useFollowUpSessionPlace = ({
  organizationId,
  projectId,
  monitorId,
  followUps,
  chosen,
  linkedSessionId,
  monitorMachineId,
}: {
  organizationId: string;
  projectId: string;
  monitorId: string;
  followUps: readonly TaskMonitorFollowUp[];
  chosen: ChosenTaskRead;
  linkedSessionId: string | null;
  monitorMachineId: string | null;
}): FollowOnPlaceState => {
  const taskId = chosen.status === "loaded" ? chosen.task.id : null;
  const evidenceSessionId =
    followUps
      .flatMap(followUpEvidenceEntries)
      .find((entry) => entry.sourceTaskId === taskId && entry.agentSessionId)
      ?.agentSessionId ?? null;
  const candidateId = taskId ? (linkedSessionId ?? evidenceSessionId) : null;
  const fromEvidence = candidateId !== null && linkedSessionId === null;
  const sessionRead = useAgentSession(
    organizationId,
    projectId,
    candidateId ?? undefined,
  );
  const session = sessionRead.agentSession;

  const resolved = useMemo((): Resolved => {
    if (chosen.status === "unchosen") {
      return { state: { status: "unchosen" } };
    }
    if (chosen.status === "failed") {
      return unavailable(chosen.reason);
    }
    if (chosen.status === "loading") {
      return { state: { status: "loading" } };
    }

    const { task } = chosen;
    if (!supportsQuickSessions(task.type)) {
      return unavailable("unsupported_work_item_type");
    }

    if (candidateId) {
      if (!session && sessionRead.error) {
        return unavailable(`session_read_failed: ${sessionRead.error.message}`);
      }
      if (!session || session.id !== candidateId) {
        return { state: { status: "loading" } };
      }

      const check = checkFollowedSession(session, {
        projectId,
        agentSessionId: candidateId,
      });
      if (check.eligible && check.taskId === task.id) {
        return {
          state: { status: "ready", place: placeFromSession(check, task.name) },
        };
      }
      // Evidence may come from a session that didn't run this Task; only the
      // monitor's own link is certain enough to refuse on.
      if (!fromEvidence) {
        return unavailable(
          check.eligible ? "linked_session_on_other_task" : check.rejection,
        );
      }
    }

    if (!monitorMachineId) {
      return unavailable("no_machine");
    }

    return {
      state: {
        status: "ready",
        place: mainFolderPlace({
          taskId: task.id,
          taskName: task.name,
          machineId: monitorMachineId,
          serviceIds: (task.serviceRelations ?? []).map(
            (relation) => relation.serviceId,
          ),
        }),
      },
    };
  }, [
    candidateId,
    chosen,
    fromEvidence,
    monitorMachineId,
    projectId,
    session,
    sessionRead.error,
  ]);

  const { reason } = resolved;
  useEffect(() => {
    if (reason) {
      log.warn("ui", "follow_up_session.unavailable", {
        monitorId,
        taskId,
        candidateSessionId: candidateId,
        reason,
      });
    }
  }, [candidateId, monitorId, reason, taskId]);

  return resolved.state;
};
