import type { TaskMonitorStateProjection } from "../../api";
import type { WorkItemExecutionStateResult } from "../../data/hooks/useWorkItemExecutionState";
import {
  isCurrentExecution,
  NO_TASK_MONITOR_CHOICES,
  resolveTaskMonitorWorkspaceState,
  type TaskMonitorStatus,
} from "./taskMonitorWorkspaceState";

export type TaskMonitorRowStatus =
  | "running"
  | "waiting_usage_limit"
  | "paused"
  | "needs_feedback"
  | "awaiting_approval"
  | "failed"
  | "completed"
  | "halted";

/**
 * Render-ready monitor signal for one Open Items row. `none` carries why
 * nothing is shown, so a missing record, a monitor that has not started and a
 * read still in flight stay distinguishable without guessing a status.
 */
export type TaskMonitorRowSignal =
  | { kind: "none"; reason: "loading" | "missing" | "not_started" }
  | {
      kind: "status";
      status: TaskMonitorRowStatus;
      /** The owner's last report; newer reports may exist. */
      stale: boolean;
    };

export const TASK_MONITOR_ROW_LABELS: Record<TaskMonitorRowStatus, string> = {
  running: "Running",
  waiting_usage_limit: "Waiting for usage limit",
  paused: "Paused",
  needs_feedback: "Needs feedback",
  awaiting_approval: "Awaiting approval",
  failed: "Failed",
  completed: "Completed",
  halted: "Halted",
};

/** Rows read only the live snapshot: no saved record, tasks or sessions. */
const rowMonitorStatus = (
  execution: WorkItemExecutionStateResult,
): TaskMonitorStatus =>
  resolveTaskMonitorWorkspaceState({
    execution,
    savedStatus: null,
    nodes: [],
    commandInFlight: null,
    startAccepted: false,
    startBlockedReason: null,
    layout: "wide",
    choices: NO_TASK_MONITOR_CHOICES,
    openFollowUpCount: 0,
  }).status;

/** A judgment first, then a monitor that cannot continue, then a request awaiting a person. */
const rowStatusOf = (
  status: TaskMonitorStatus,
): TaskMonitorRowStatus | null => {
  switch (status.kind) {
    case "loading":
    case "unavailable":
    case "setup":
      return null;
    case "completed":
      return "completed";
    case "halted":
      return status.attention?.kind === "judgment"
        ? "needs_feedback"
        : "halted";
    case "running":
      if (status.attention?.kind === "judgment") {
        return "needs_feedback";
      }
      if (status.attention || status.failure) {
        return "failed";
      }
      if (status.awaitingApproval) {
        return "awaiting_approval";
      }
      if (status.paused) {
        return "paused";
      }
      return status.usageLimitWait?.status === "WAITING"
        ? "waiting_usage_limit"
        : "running";
  }
};

export function taskMonitorRowStatus(
  snapshot: TaskMonitorStateProjection,
): TaskMonitorRowStatus | null {
  return rowStatusOf(
    rowMonitorStatus({
      status: "retained",
      delivery: "LIVE",
      freshness: { status: "CURRENT", changedAt: "" },
      state: { type: "TASK_MONITOR", projection: snapshot },
      revision: 0,
      ownerMachineId: "",
      acceptedAt: "",
    }),
  );
}

export function taskMonitorRowSignal(
  execution: WorkItemExecutionStateResult,
): TaskMonitorRowSignal {
  const status = rowMonitorStatus(execution);
  if (status.kind === "loading") {
    return { kind: "none", reason: "loading" };
  }
  if (status.kind === "unavailable") {
    if (status.cause === "read_failed") {
      return { kind: "none", reason: "loading" };
    }
    return status.cause === "not_reported"
      ? { kind: "none", reason: "missing" }
      : { kind: "none", reason: "not_started" };
  }

  const rowStatus = rowStatusOf(status);
  if (!rowStatus) {
    return { kind: "none", reason: "not_started" };
  }

  return {
    kind: "status",
    status: rowStatus,
    stale: !isCurrentExecution(execution),
  };
}
