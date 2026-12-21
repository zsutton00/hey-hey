import { isToday } from "date-fns";
import type {
  TaskMonitorLifecycleAction,
  TaskMonitorStateFailure,
  TaskMonitorStateProjection,
  TaskMonitorStateProjectionPendingJudgment,
  TaskMonitorUsageLimitWait,
} from "../../api";
import { WorkStatus } from "../../api";
import type { TaskResponseDto } from "../../api/api";
import type { WorkItemExecutionStateResult } from "../../data/hooks/useWorkItemExecutionState";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

export type TaskMonitorPane = "tasks" | "monitor" | "session" | "followUps";

/** Panes always appear in this order. */
export const TASK_MONITOR_PANES: readonly TaskMonitorPane[] = [
  "tasks",
  "monitor",
  "session",
  "followUps",
];

export type TaskMonitorLifecycleCommand = "START" | "RESUME" | "PAUSE";

/** Commands the usage-limit cards send; Stop is offered only there. */
export type TaskMonitorUsageLimitCommand = "RESUME" | "PAUSE" | "STOP";

export type TaskMonitorCommandInFlight =
  TaskMonitorLifecycleCommand | TaskMonitorUsageLimitCommand;

/**
 * What the user chose in the workspace. Pane choices apply only to the
 * situation they were made in (`layoutKey`): when the monitor moves on, its
 * own layout for the new situation applies again.
 */
export interface TaskMonitorWorkspaceChoices {
  layoutKey: string | null;
  panes: Partial<Record<TaskMonitorPane, boolean>>;
  compactPane: TaskMonitorPane | null;
  clickedTaskId: string | null;
}

export const NO_TASK_MONITOR_CHOICES: TaskMonitorWorkspaceChoices = {
  layoutKey: null,
  panes: {},
  compactPane: null,
  clickedTaskId: null,
};

export interface TaskMonitorWorkspaceInput {
  /** The live execution state shared with Open Items. */
  execution: WorkItemExecutionStateResult;
  /**
   * The saved monitor record's status. Read only to tell a monitor that was
   * never started from one whose machine has not reported, when there is no
   * execution to read.
   */
  savedStatus: TaskResponseDto["status"] | null;
  nodes: readonly TaskMonitorProjectedNode[];
  commandInFlight: TaskMonitorCommandInFlight | null;
  /** Start was accepted and the monitor has not reported starting yet. */
  startAccepted: boolean;
  /** Why Start cannot be pressed before the monitor has started, if anything holds it. */
  startBlockedReason: string | null;
  layout: "wide" | "compact";
  choices: TaskMonitorWorkspaceChoices;
  /** Open follow-ups plus the run's pending proposals. */
  openFollowUpCount: number;
  resultsPane?: boolean;
}

/** Something only the user can resolve, or a reason the monitor cannot continue. */
export type TaskMonitorAttention =
  | {
      kind: "judgment";
      judgment: TaskMonitorStateProjectionPendingJudgment;
      /** The task waiting on the answer, when the snapshot identifies it. */
      taskId: string | null;
    }
  | { kind: "stuck"; reason: string };

/** The active task as the live snapshot reports it. */
export type TaskMonitorActiveTask =
  | { kind: "task"; taskId: string }
  | { kind: "none" }
  /** The monitor's machine runs a CLI that does not report its active task. */
  | { kind: "unreported" };

export type TaskMonitorStatus =
  | { kind: "loading" }
  | {
      kind: "unavailable";
      cause: "read_failed" | "not_reported" | "no_execution";
      reason: string;
    }
  | { kind: "setup"; starting: boolean }
  | {
      kind: "running";
      paused: boolean;
      attention: TaskMonitorAttention | null;
      failure: TaskMonitorStateFailure | null;
      awaitingApproval: boolean;
      /** A task's session stopped on a provider usage limit, as the monitor published it. */
      usageLimitWait: TaskMonitorUsageLimitWait | null;
    }
  | { kind: "completed" }
  | {
      kind: "halted";
      attention: TaskMonitorAttention | null;
      failure: TaskMonitorStateFailure | null;
    };

export interface TaskMonitorLifecycleControl {
  command: TaskMonitorLifecycleCommand;
  label: "Start" | "Resume" | "Pause";
  enabled: boolean;
  disabledReason: string | null;
  pending: boolean;
}

export interface TaskMonitorPaneButton {
  pane: TaskMonitorPane;
  label: string;
  open: boolean;
  enabled: boolean;
  disabledReason: string | null;
}

export interface TaskMonitorCapsuleStatus {
  state: "running" | "waiting" | "paused" | "needs-you" | "done";
  text: string;
  summary: string;
}

export interface TaskMonitorWorkspaceState {
  status: TaskMonitorStatus;
  showStaleWarning: boolean;
  activeTask: TaskMonitorActiveTask;
  /** The task marked as waiting on the user. */
  waitingTaskId: string | null;
  /** The task whose session the Active Session pane shows. */
  sessionTaskId: string | null;
  lifecycle: TaskMonitorLifecycleControl | null;
  panes: readonly TaskMonitorPaneButton[];
  /** The pane shown on a narrow screen, where only one fits. */
  compactPane: TaskMonitorPane;
  /** Pane choices made now are kept for this situation only. */
  layoutKey: string;
  /** The Action Capsule's monitor button; null before Start. */
  capsule: TaskMonitorCapsuleStatus | null;
}

const PANE_LABELS: Record<TaskMonitorPane, string> = {
  tasks: "Tasks",
  monitor: "Task Monitor",
  session: "Active Session",
  followUps: "Follow-ups",
};

const JUDGMENT_WORK = new Set(["LAUNCH_JUDGMENT", "OUTCOME_JUDGMENT"]);

const STUCK_INTERVENTIONS: Record<string, string> = {
  APPLICATION_FAILED:
    "The decision on a request could not be applied to the session.",
  APPLICATION_STALE:
    "The decision on a request no longer matches the session's request.",
  APPLICATION_UNCERTAIN:
    "It is not known whether the decision on a request reached the session.",
};

const STUCK_WORK: Record<string, string> = {
  LAUNCH_JUDGMENT:
    "The monitor is waiting on a launch judgment, but offers no way to give one here.",
  OUTCOME_JUDGMENT:
    "The monitor is waiting on a judgment about the task's outcome, but has not posted the question yet.",
  SUPERVISION_FAILED: "The monitor could not supervise the session.",
  MONITOR_LOAD_FAILED: "The monitor could not load its own record.",
  REVIEW_REQUEST_FAILED: "The monitor could not request a review.",
};

export const isCurrentExecution = (
  execution: WorkItemExecutionStateResult,
): boolean =>
  execution.status === "retained" &&
  execution.delivery === "LIVE" &&
  execution.freshness.status === "CURRENT";

const taskIdForSession = (
  nodes: readonly TaskMonitorProjectedNode[],
  agentSessionId: string,
): string | null =>
  nodes.find(
    (node) =>
      node.session.kind === "loaded" &&
      node.session.session.id === agentSessionId,
  )?.taskId ?? null;

const activeTaskOf = (
  snapshot: TaskMonitorStateProjection,
): TaskMonitorActiveTask => {
  if (snapshot.activeTaskId === undefined) {
    return { kind: "unreported" };
  }
  if (snapshot.activeTaskId === null) {
    return { kind: "none" };
  }
  return { kind: "task", taskId: snapshot.activeTaskId };
};

const attentionOf = (
  snapshot: TaskMonitorStateProjection,
  nodes: readonly TaskMonitorProjectedNode[],
  activeTask: TaskMonitorActiveTask,
): TaskMonitorAttention | null => {
  const { execution, pendingJudgment, failure } = snapshot;
  if (pendingJudgment) {
    const sessionTaskId =
      "agentSessionId" in pendingJudgment
        ? taskIdForSession(nodes, pendingJudgment.agentSessionId)
        : null;
    return {
      kind: "judgment",
      judgment: pendingJudgment,
      taskId:
        sessionTaskId ??
        (activeTask.kind === "task" ? activeTask.taskId : null),
    };
  }

  const stuckReason =
    (execution.intervention && STUCK_INTERVENTIONS[execution.intervention]) ??
    (execution.work && STUCK_WORK[execution.work]) ??
    null;
  if (!stuckReason) {
    return null;
  }

  // The owner's corrective guidance says more than the generic reason.
  const guidance =
    failure && execution.work && JUDGMENT_WORK.has(execution.work)
      ? failure.correctiveGuidance
      : null;
  return { kind: "stuck", reason: guidance ?? stuckReason };
};

const statusOf = (
  input: TaskMonitorWorkspaceInput,
  activeTask: TaskMonitorActiveTask,
): TaskMonitorStatus => {
  const { execution, savedStatus, nodes, commandInFlight, startAccepted } =
    input;
  const neverStarted = savedStatus === WorkStatus.Backlog;
  const setup: TaskMonitorStatus = {
    kind: "setup",
    starting: commandInFlight === "START" || startAccepted,
  };

  if (execution.status === "loading") {
    return { kind: "loading" };
  }
  if (execution.status === "error") {
    return {
      kind: "unavailable",
      cause: "read_failed",
      reason: `The monitor's state could not be read: ${execution.error.message}`,
    };
  }
  if (execution.status === "missing") {
    return neverStarted
      ? setup
      : {
          kind: "unavailable",
          cause: "not_reported",
          reason: "The monitor's machine has not reported its state yet.",
        };
  }

  const snapshot = execution.state.projection;
  const failure = snapshot.failure ?? null;
  switch (snapshot.execution.lifecycle) {
    case "ABSENT":
      return neverStarted
        ? setup
        : {
            kind: "unavailable",
            cause: "no_execution",
            reason: "The monitor's machine holds no run for this monitor.",
          };
    case "DONE_WITH_FAILURES":
    case "COMPLETED":
      return { kind: "completed" };
    case "HALTED":
      return {
        kind: "halted",
        attention: attentionOf(snapshot, nodes, activeTask),
        failure,
      };
    case "RUNNING": {
      const attention = attentionOf(snapshot, nodes, activeTask);
      const { control } = snapshot.execution;
      return {
        kind: "running",
        paused: control === "PAUSED" || control === "PAUSING",
        attention,
        failure,
        awaitingApproval:
          attention?.kind !== "judgment" &&
          (snapshot.outstandingPermissions ?? []).some(
            (permission) => permission.owner === "HUMAN",
          ),
        usageLimitWait: snapshot.usageLimitWait ?? null,
      };
    }
  }
};

const LABELS: Record<
  TaskMonitorLifecycleCommand,
  "Start" | "Resume" | "Pause"
> = { START: "Start", RESUME: "Resume", PAUSE: "Pause" };

const control = (
  command: TaskMonitorLifecycleCommand,
  pending: boolean,
  disabledReason: string | null,
): TaskMonitorLifecycleControl => ({
  command,
  label: LABELS[command],
  enabled: !pending && disabledReason === null,
  disabledReason: pending
    ? "Waiting for the monitor to confirm the command."
    : disabledReason,
  pending,
});

/** Pause wins while it is offered; otherwise Start (including a retry), then Resume. */
const offeredCommand = (
  actions: readonly TaskMonitorLifecycleAction[],
): TaskMonitorLifecycleCommand | null => {
  const commands = actions.map((action) => action.command);
  if (commands.includes("PAUSE")) {
    return "PAUSE";
  }
  if (commands.includes("START")) {
    return "START";
  }
  if (commands.includes("RESUME")) {
    return "RESUME";
  }
  return null;
};

const lifecycleOf = (
  input: TaskMonitorWorkspaceInput,
  status: TaskMonitorStatus,
  current: boolean,
): TaskMonitorLifecycleControl | null => {
  const { execution, commandInFlight, startBlockedReason } = input;
  if (status.kind === "setup") {
    return control("START", status.starting, startBlockedReason);
  }
  if (status.kind !== "running" && status.kind !== "halted") {
    return null;
  }
  if (execution.status !== "retained") {
    return null;
  }

  const command = offeredCommand(execution.state.projection.availableActions);
  if (!command) {
    return null;
  }
  return control(
    command,
    commandInFlight !== null,
    current
      ? null
      : "Updates from the monitor's machine are unavailable, so its controls are off until they return.",
  );
};

/** One key per situation that has its own layout; a new judgment is a new situation. */
const layoutKeyOf = (status: TaskMonitorStatus): string => {
  if (status.kind !== "running" && status.kind !== "halted") {
    return status.kind;
  }
  const attention = status.attention;
  if (attention?.kind === "judgment") {
    const { judgment } = attention;
    return `judgment:${"interventionId" in judgment ? judgment.interventionId : judgment.request}`;
  }
  if (status.kind === "halted") {
    return "halted";
  }
  return status.paused ? "paused" : "running";
};

const isFinished = (status: TaskMonitorStatus): boolean =>
  status.kind === "completed" || status.kind === "halted";

const needsJudgment = (status: TaskMonitorStatus): boolean =>
  (status.kind === "running" || status.kind === "halted") &&
  status.attention?.kind === "judgment";

/** The layout each situation opens with, before any user choice. */
const defaultPanes = (
  status: TaskMonitorStatus,
  sessionEnabled: boolean,
  openFollowUpCount: number,
  resultsPane: boolean,
): Record<TaskMonitorPane, boolean> => {
  if (status.kind === "setup") {
    return { tasks: true, monitor: true, session: false, followUps: false };
  }
  if (needsJudgment(status)) {
    // The question comes first; the task list collapses to its rail.
    return {
      tasks: false,
      monitor: true,
      session: sessionEnabled,
      followUps: false,
    };
  }
  if (status.kind === "running") {
    return {
      tasks: true,
      monitor: resultsPane,
      session: sessionEnabled && !resultsPane,
      followUps: false,
    };
  }
  // A finished run shows its results beside what is still left for the user.
  return {
    tasks: true,
    monitor: resultsPane,
    session: false,
    followUps: isFinished(status) && openFollowUpCount > 0,
  };
};

const defaultCompactPane = (
  status: TaskMonitorStatus,
  sessionEnabled: boolean,
  openFollowUpCount: number,
  resultsPane: boolean,
): TaskMonitorPane => {
  if (status.kind === "setup" || needsJudgment(status)) {
    return "monitor";
  }
  if (status.kind === "running" && resultsPane) {
    return "tasks";
  }
  if (status.kind === "running" && sessionEnabled) {
    return "session";
  }
  // One pane fits, so what is still left for the user comes before the results.
  if (isFinished(status) && openFollowUpCount > 0) {
    return "followUps";
  }
  return "tasks";
};

const sessionTaskOf = (
  nodes: readonly TaskMonitorProjectedNode[],
  clickedTaskId: string | null,
  waitingTaskId: string | null,
  activeTask: TaskMonitorActiveTask,
): TaskMonitorProjectedNode | null => {
  const candidates = [
    clickedTaskId,
    waitingTaskId,
    activeTask.kind === "task" ? activeTask.taskId : null,
  ];
  for (const taskId of candidates) {
    const node = taskId ? nodes.find((item) => item.taskId === taskId) : null;
    if (node) {
      return node;
    }
  }
  return null;
};

const sessionDisabledReason = (
  status: TaskMonitorStatus,
  node: TaskMonitorProjectedNode | null,
  activeTask: TaskMonitorActiveTask,
): string | null => {
  if (status.kind === "setup") {
    return "Sessions start once the monitor is started.";
  }
  if (!node) {
    return activeTask.kind === "unreported"
      ? "The monitor's machine does not report its active task. Choose a task to see its session."
      : "No task is active. Choose a task to see its session.";
  }
  if (node.session.kind === "none") {
    return "This task has no session yet.";
  }
  return null;
};

const USAGE_LIMIT_PROVIDER_NAMES: Record<
  TaskMonitorUsageLimitWait["provider"],
  string
> = { claude: "Claude", codex: "Codex", opencode: "OpenCode" };

export const usageLimitProviderName = (
  wait: TaskMonitorUsageLimitWait,
): string => USAGE_LIMIT_PROVIDER_NAMES[wait.provider];

/**
 * The continue time in the viewer's local time, such as "15:40". A reset on
 * another day includes its date, such as "Mon, Dec 28, 15:40".
 */
export const usageLimitContinueTime = (continueAt: string): string => {
  const continueDate = new Date(continueAt);
  const time = { hour: "2-digit", minute: "2-digit" } as const;

  if (isToday(continueDate)) {
    return continueDate.toLocaleTimeString([], time);
  }

  return continueDate.toLocaleString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...time,
  });
};

const usageLimitWaitSentence = (wait: TaskMonitorUsageLimitWait): string => {
  const waiting = `waiting for the ${usageLimitProviderName(wait)} usage limit to reset.`;
  return wait.continueAt
    ? `${waiting} Continues at ${usageLimitContinueTime(wait.continueAt)}.`
    : waiting;
};

const capsuleOf = (
  status: TaskMonitorStatus,
  current: boolean,
  nodes: readonly TaskMonitorProjectedNode[],
): TaskMonitorCapsuleStatus | null => {
  if (status.kind === "setup" || status.kind === "loading") {
    return null;
  }
  const done = nodes.filter((node) => node.visualStatus === "completed").length;
  const text = `${done}/${nodes.length}`;
  const progress = `${done} of ${nodes.length} tasks done`;
  const stale = current ? "" : " Updates are unavailable.";

  if (status.kind === "completed") {
    return { state: "done", text, summary: `done. ${progress}.${stale}` };
  }
  if (status.kind === "unavailable") {
    return { state: "needs-you", text, summary: status.reason };
  }
  if (status.attention?.kind === "judgment") {
    return {
      state: "needs-you",
      text,
      summary: `needs your judgment. ${progress}.${stale}`,
    };
  }
  if (status.kind === "halted" || status.attention || status.failure) {
    return {
      state: "needs-you",
      text,
      summary: `${status.kind === "halted" ? "halted" : "stuck"}. ${progress}.${stale}`,
    };
  }
  if (!current) {
    return { state: "needs-you", text, summary: `${progress}.${stale}` };
  }
  const wait = status.usageLimitWait;
  if (wait?.status === "WAITING" && !status.paused) {
    return {
      state: "waiting",
      text,
      summary: `${usageLimitWaitSentence(wait)} ${progress}.`,
    };
  }
  if (wait?.status === "PAUSED_NO_RESET_TIME") {
    return {
      state: "paused",
      text,
      summary: `paused: ${usageLimitProviderName(wait)} usage limit with no known reset time. ${progress}.`,
    };
  }
  return status.paused
    ? { state: "paused", text, summary: `paused. ${progress}.` }
    : { state: "running", text, summary: `running. ${progress}.` };
};

/**
 * The whole Task Monitor workspace from its inputs: what the monitor needs,
 * which task is active, the lifecycle control, and the pane buttons.
 * Every button, banner and pane renders from this result.
 */
export function resolveTaskMonitorWorkspaceState(
  input: TaskMonitorWorkspaceInput,
): TaskMonitorWorkspaceState {
  const { execution, nodes, layout, choices } = input;
  const current = isCurrentExecution(execution);
  const activeTask: TaskMonitorActiveTask =
    execution.status === "retained"
      ? activeTaskOf(execution.state.projection)
      : { kind: "unreported" };
  const status = statusOf(input, activeTask);
  const showStaleWarning =
    !current &&
    (status.kind === "running" ||
      status.kind === "halted" ||
      status.kind === "completed");
  const visibleActiveTask: TaskMonitorActiveTask =
    status.kind === "running" || status.kind === "halted"
      ? activeTask
      : { kind: "none" };
  const waitingTaskId =
    (status.kind === "running" || status.kind === "halted") &&
    status.attention?.kind === "judgment"
      ? status.attention.taskId
      : null;

  const sessionNode = sessionTaskOf(
    nodes,
    choices.clickedTaskId,
    waitingTaskId,
    visibleActiveTask,
  );
  const sessionReason = sessionDisabledReason(
    status,
    sessionNode,
    visibleActiveTask,
  );
  const enabled: Record<TaskMonitorPane, string | null> = {
    tasks: null,
    monitor: null,
    session: sessionReason,
    followUps: null,
  };

  const layoutKey = layoutKeyOf(status);
  const applies = choices.layoutKey === layoutKey;
  const defaults = defaultPanes(
    status,
    sessionReason === null,
    input.openFollowUpCount,
    input.resultsPane ?? false,
  );
  const open = (pane: TaskMonitorPane): boolean =>
    enabled[pane] === null &&
    ((applies ? choices.panes[pane] : undefined) ?? defaults[pane]);
  const anyOpen = TASK_MONITOR_PANES.some(open);

  const chosenCompact = applies ? choices.compactPane : null;
  const compactPane =
    chosenCompact && enabled[chosenCompact] === null
      ? chosenCompact
      : defaultCompactPane(
          status,
          sessionReason === null,
          input.openFollowUpCount,
          input.resultsPane ?? false,
        );

  const panes = TASK_MONITOR_PANES.map((pane): TaskMonitorPaneButton => ({
    pane,
    label: PANE_LABELS[pane],
    open:
      layout === "compact"
        ? pane === compactPane
        : open(pane) || (!anyOpen && pane === "tasks"),
    enabled: enabled[pane] === null,
    disabledReason: enabled[pane],
  }));

  return {
    status,
    showStaleWarning,
    activeTask: visibleActiveTask,
    waitingTaskId,
    sessionTaskId:
      sessionReason === null ? (sessionNode?.taskId ?? null) : null,
    lifecycle: lifecycleOf(input, status, current),
    panes,
    compactPane,
    layoutKey,
    capsule: capsuleOf(status, current, nodes),
  };
}
