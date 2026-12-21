import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkStatus, type TaskMonitorStateProjection } from "../../../api";
import type { WorkItemExecutionStateResult } from "../../../data/hooks/useWorkItemExecutionState";
import {
  NO_TASK_MONITOR_CHOICES,
  resolveTaskMonitorWorkspaceState,
  usageLimitContinueTime,
  type TaskMonitorWorkspaceInput,
  type TaskMonitorWorkspaceState,
} from "../taskMonitorWorkspaceState";
import { taskMonitorRowStatus } from "../taskMonitorRowSignal";
import type { TaskMonitorProjectedNode } from "../useTaskMonitorProjection";
import {
  createSession,
  createTask,
  firstTaskId,
  secondTaskId,
  sessionId,
} from "./taskMonitorTestFixtures";

/** Snapshots captured from the CLI publisher, shared with the API's tests. */
const captured: Record<
  "running" | "paused" | "failed" | "completed",
  TaskMonitorStateProjection
> = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../../../apps/api/src/services/work-item-execution-state/__tests__/fixtures/task-monitor-state-projections.json",
    ),
    "utf8",
  ),
);

const node = (
  taskId: string,
  position: number,
  session: TaskMonitorProjectedNode["session"],
): TaskMonitorProjectedNode => ({
  position,
  taskId,
  dependsOnTaskIds: [],
  isCursor: false,
  task: { kind: "loaded", task: createTask(taskId, `Task ${position + 1}`) },
  session,
  visualStatus: position === 0 ? "completed" : "active",
  launchConfiguration: {
    method: "quick",
    provider: "codex",
    model: "gpt-5.5",
    reasoningEffort: "high",
  },
});

// The first task is done and has no session record left to show; the second
// is active with its session.
const nodes = [
  node(firstTaskId, 0, { kind: "none" }),
  node(secondTaskId, 1, { kind: "loaded", session: createSession() }),
];

const retained = (
  projection: TaskMonitorStateProjection,
  { live = true }: { live?: boolean } = {},
): WorkItemExecutionStateResult => ({
  status: "retained",
  delivery: live ? "LIVE" : "INTERRUPTED",
  freshness: { status: "CURRENT", changedAt: "2026-11-29T00:00:00.000Z" },
  state: { type: "TASK_MONITOR", projection },
  revision: 3,
  ownerMachineId: "machine-1",
  acceptedAt: "2026-11-29T00:00:00.000Z",
});

const reporting = (
  projection: TaskMonitorStateProjection,
  activeTaskId: string | null = secondTaskId,
): TaskMonitorStateProjection => ({ ...projection, activeTaskId });

const outcomeJudgment = {
  request: "The tests pass but the review found a gap. Accept the task?",
  guidance: "Reply in the coordinator conversation.",
};

const permissionJudgment = {
  interventionId: "44444444-4444-4444-8444-444444444444",
  providerActionId: "action-1",
  runId: "run-1",
  agentSessionId: sessionId,
  action: "Bash",
  target: "pnpm publish",
  fingerprint: "f",
  reason: "Publishing needs a person.",
  answer: { command: "HUMAN_DECISION", choices: ["APPROVE", "DENY"] },
} satisfies TaskMonitorStateProjection["pendingJudgment"];

const input = (
  overrides: Partial<TaskMonitorWorkspaceInput>,
): TaskMonitorWorkspaceInput => ({
  execution: { status: "loading" },
  savedStatus: WorkStatus.Active,
  nodes,
  commandInFlight: null,
  startAccepted: false,
  startBlockedReason: null,
  layout: "wide",
  choices: NO_TASK_MONITOR_CHOICES,
  openFollowUpCount: 0,
  ...overrides,
});

/** The parts of the result a person sees, in one comparable shape. */
const seen = (state: TaskMonitorWorkspaceState) => ({
  status: state.status,
  showStaleWarning: state.showStaleWarning,
  activeTask: state.activeTask,
  waitingTaskId: state.waitingTaskId,
  sessionTaskId: state.sessionTaskId,
  lifecycle: state.lifecycle && {
    command: state.lifecycle.command,
    enabled: state.lifecycle.enabled,
    pending: state.lifecycle.pending,
    reason: state.lifecycle.disabledReason,
  },
  open: state.panes.filter((pane) => pane.open).map((pane) => pane.pane),
  disabled: Object.fromEntries(
    state.panes
      .filter((pane) => !pane.enabled)
      .map((pane) => [pane.pane, pane.disabledReason]),
  ),
  capsule: state.capsule?.state ?? null,
});

const running = (paused: boolean, extra: object = {}) => ({
  kind: "running",
  paused,
  attention: null,
  failure: null,
  awaitingApproval: false,
  usageLimitWait: null,
  ...extra,
});

const WAITING = "Waiting for the monitor to confirm the command.";
const STALE =
  "Updates from the monitor's machine are unavailable, so its controls are off until they return.";
const NO_SESSION_BEFORE_START = "Sessions start once the monitor is started.";

describe("resolveTaskMonitorWorkspaceState", () => {
  it.each<{
    name: string;
    given: Partial<TaskMonitorWorkspaceInput>;
    expected: Partial<ReturnType<typeof seen>>;
  }>([
    {
      name: "no snapshot read yet is loading, never running or not started",
      given: {},
      expected: {
        status: { kind: "loading" },
        lifecycle: null,
        open: ["tasks"],
        capsule: null,
      },
    },
    {
      name: "an unreadable snapshot is unavailable with its cause",
      given: { execution: { status: "error", error: new Error("timeout") } },
      expected: {
        status: {
          kind: "unavailable",
          cause: "read_failed",
          reason: "The monitor's state could not be read: timeout",
        },
        lifecycle: null,
      },
    },
    {
      name: "a started monitor whose machine never reported is unavailable",
      given: { execution: { status: "missing", delivery: "LIVE" } },
      expected: {
        status: {
          kind: "unavailable",
          cause: "not_reported",
          reason: "The monitor's machine has not reported its state yet.",
        },
        lifecycle: null,
        capsule: "needs-you",
      },
    },
    {
      name: "a monitor never started is set up with Start offered",
      given: {
        execution: { status: "missing", delivery: "LIVE" },
        savedStatus: WorkStatus.Backlog,
      },
      expected: {
        status: { kind: "setup", starting: false },
        showStaleWarning: false,
        lifecycle: {
          command: "START",
          enabled: true,
          pending: false,
          reason: null,
        },
        open: ["tasks", "monitor"],
        disabled: { session: NO_SESSION_BEFORE_START },
        capsule: null,
      },
    },
    {
      name: "setup that is not ready says why Start is off",
      given: {
        execution: retained(
          {
            ...captured.running,
            execution: {
              lifecycle: "ABSENT",
              control: null,
              work: null,
              intervention: null,
            },
            availableActions: [],
          },
          { live: false },
        ),
        savedStatus: WorkStatus.Backlog,
        startBlockedReason: "No tasks are selected.",
      },
      expected: {
        status: { kind: "setup", starting: false },
        showStaleWarning: false,
        lifecycle: {
          command: "START",
          enabled: false,
          pending: false,
          reason: "No tasks are selected.",
        },
      },
    },
    {
      name: "an accepted Start waits for the monitor to report",
      given: {
        execution: { status: "missing", delivery: "LIVE" },
        savedStatus: WorkStatus.Backlog,
        startAccepted: true,
      },
      expected: {
        status: { kind: "setup", starting: true },
        lifecycle: {
          command: "START",
          enabled: false,
          pending: true,
          reason: WAITING,
        },
      },
    },
    {
      name: "running shows the active task and its session, monitor docked",
      given: { execution: retained(reporting(captured.running)) },
      expected: {
        status: running(false),
        showStaleWarning: false,
        activeTask: { kind: "task", taskId: secondTaskId },
        sessionTaskId: secondTaskId,
        lifecycle: {
          command: "PAUSE",
          enabled: true,
          pending: false,
          reason: null,
        },
        open: ["tasks", "session"],
        disabled: {},
        capsule: "running",
      },
    },
    {
      name: "an active task without a session keeps Active Session shown but disabled",
      given: { execution: retained(reporting(captured.running, firstTaskId)) },
      expected: {
        activeTask: { kind: "task", taskId: firstTaskId },
        sessionTaskId: null,
        open: ["tasks"],
        disabled: { session: "This task has no session yet." },
      },
    },
    {
      name: "a CLI that does not report its active task never falls back to the saved cursor",
      given: { execution: retained(captured.running) },
      expected: {
        activeTask: { kind: "unreported" },
        sessionTaskId: null,
        disabled: {
          session:
            "The monitor's machine does not report its active task. Choose a task to see its session.",
        },
      },
    },
    {
      name: "a stale snapshot keeps its label but turns the control off",
      given: {
        execution: retained(reporting(captured.running), { live: false }),
      },
      expected: {
        status: running(false),
        showStaleWarning: true,
        lifecycle: {
          command: "PAUSE",
          enabled: false,
          pending: false,
          reason: STALE,
        },
        capsule: "needs-you",
      },
    },
    {
      name: "a command in flight is pending",
      given: {
        execution: retained(reporting(captured.running)),
        commandInFlight: "PAUSE",
      },
      expected: {
        lifecycle: {
          command: "PAUSE",
          enabled: false,
          pending: true,
          reason: WAITING,
        },
      },
    },
    {
      name: "paused and waiting on a judgment shows both, with the question first",
      given: {
        execution: retained(
          reporting({
            ...captured.paused,
            execution: {
              ...captured.paused.execution,
              work: "OUTCOME_JUDGMENT",
            },
            pendingJudgment: outcomeJudgment,
          }),
        ),
      },
      expected: {
        status: running(true, {
          attention: {
            kind: "judgment",
            judgment: outcomeJudgment,
            taskId: secondTaskId,
          },
        }),
        activeTask: { kind: "task", taskId: secondTaskId },
        waitingTaskId: secondTaskId,
        sessionTaskId: secondTaskId,
        lifecycle: {
          command: "RESUME",
          enabled: true,
          pending: false,
          reason: null,
        },
        open: ["monitor", "session"],
        capsule: "needs-you",
      },
    },
    {
      name: "a permission judgment marks the task whose session asked",
      given: {
        execution: retained(
          reporting(
            {
              ...captured.running,
              execution: {
                ...captured.running.execution,
                intervention: "PENDING",
              },
              pendingJudgment: permissionJudgment,
            },
            null,
          ),
        ),
      },
      expected: {
        status: running(false, {
          attention: {
            kind: "judgment",
            judgment: permissionJudgment,
            taskId: secondTaskId,
          },
        }),
        activeTask: { kind: "none" },
        waitingTaskId: secondTaskId,
        sessionTaskId: secondTaskId,
        open: ["monitor", "session"],
      },
    },
    {
      name: "a request the monitor is still deciding is not the user's to answer",
      given: {
        execution: retained(
          reporting({
            ...captured.running,
            execution: {
              ...captured.running.execution,
              intervention: "PENDING",
            },
          }),
        ),
      },
      expected: { status: running(false), waitingTaskId: null },
    },
    {
      name: "a launch judgment with no way to give it is stuck, not a question",
      given: {
        execution: retained(
          reporting({
            ...captured.running,
            execution: {
              ...captured.running.execution,
              work: "LAUNCH_JUDGMENT",
            },
          }),
        ),
      },
      expected: {
        status: running(false, {
          attention: {
            kind: "stuck",
            reason:
              "The monitor is waiting on a launch judgment, but offers no way to give one here.",
          },
        }),
        waitingTaskId: null,
        open: ["tasks", "session"],
        capsule: "needs-you",
      },
    },
    {
      name: "a retryable launch failure offers Start to retry",
      given: { execution: retained(reporting(captured.failed)) },
      expected: {
        status: running(true, { failure: captured.failed.failure }),
        lifecycle: {
          command: "START",
          enabled: true,
          pending: false,
          reason: null,
        },
        capsule: "needs-you",
      },
    },
    {
      name: "a person-owned request with no judgment pending awaits approval",
      given: {
        execution: retained(
          reporting({
            ...captured.running,
            outstandingPermissions: [
              {
                ...permissionJudgment,
                providerSessionId: "p",
                owner: "HUMAN",
                answerable: false,
              },
            ],
          }),
        ),
      },
      expected: { status: running(false, { awaitingApproval: true }) },
    },
    {
      name: "completed shows the results and nothing to run",
      given: { execution: retained(reporting(captured.completed, null)) },
      expected: {
        status: { kind: "completed" },
        activeTask: { kind: "none" },
        lifecycle: null,
        open: ["tasks"],
        capsule: "done",
      },
    },
    {
      name: "a finished run lists the follow-ups still open beside its results",
      given: {
        execution: retained(reporting(captured.completed, null)),
        openFollowUpCount: 2,
      },
      expected: { status: { kind: "completed" }, open: ["tasks", "followUps"] },
    },
    {
      name: "the user can hide the open follow-ups of a finished run",
      given: {
        execution: retained(reporting(captured.completed, null)),
        openFollowUpCount: 2,
        choices: {
          ...NO_TASK_MONITOR_CHOICES,
          layoutKey: "completed",
          panes: { followUps: false },
        },
      },
      expected: { open: ["tasks"] },
    },
    {
      name: "open follow-ups do not take space from a running monitor until asked for",
      given: {
        execution: retained(reporting(captured.running)),
        openFollowUpCount: 1,
      },
      expected: { open: ["tasks", "session"], disabled: {} },
    },
    {
      name: "halted while a person must decide a request still asks for it",
      given: {
        execution: retained(
          reporting({
            ...captured.completed,
            execution: { ...captured.completed.execution, lifecycle: "HALTED" },
            pendingJudgment: permissionJudgment,
          }),
        ),
      },
      expected: {
        status: {
          kind: "halted",
          attention: {
            kind: "judgment",
            judgment: permissionJudgment,
            taskId: secondTaskId,
          },
          failure: null,
        },
        lifecycle: null,
        open: ["monitor", "session"],
      },
    },
    {
      name: "the user's pane choice applies in the situation it was made in",
      given: {
        execution: retained(reporting(captured.running)),
        choices: {
          ...NO_TASK_MONITOR_CHOICES,
          layoutKey: "running",
          panes: { tasks: false, monitor: true },
        },
      },
      expected: { open: ["monitor", "session"] },
    },
    {
      name: "a choice from an earlier situation no longer applies",
      given: {
        execution: retained(
          reporting({
            ...captured.running,
            execution: {
              ...captured.running.execution,
              work: "OUTCOME_JUDGMENT",
            },
            pendingJudgment: outcomeJudgment,
          }),
        ),
        choices: {
          ...NO_TASK_MONITOR_CHOICES,
          layoutKey: "running",
          panes: { monitor: false },
        },
      },
      expected: { open: ["monitor", "session"] },
    },
    {
      name: "the task the user clicked decides the session shown",
      given: {
        execution: retained(reporting(captured.running, firstTaskId)),
        choices: { ...NO_TASK_MONITOR_CHOICES, clickedTaskId: secondTaskId },
      },
      expected: {
        activeTask: { kind: "task", taskId: firstTaskId },
        sessionTaskId: secondTaskId,
        open: ["tasks", "session"],
      },
    },
    {
      name: "a narrow screen shows one pane: the session while running",
      given: {
        execution: retained(reporting(captured.running)),
        layout: "compact",
      },
      expected: { open: ["session"] },
    },
    {
      name: "a narrow screen shows the question when a judgment is needed",
      given: {
        execution: retained(
          reporting({
            ...captured.paused,
            execution: {
              ...captured.paused.execution,
              work: "OUTCOME_JUDGMENT",
            },
            pendingJudgment: outcomeJudgment,
          }),
        ),
        layout: "compact",
      },
      expected: { open: ["monitor"] },
    },
  ])("$name", ({ given, expected }) => {
    const state = resolveTaskMonitorWorkspaceState(input(given));

    expect(state.panes.map((pane) => pane.label)).toEqual([
      "Tasks",
      "Task Monitor",
      "Active Session",
      "Follow-ups",
    ]);
    expect(seen(state)).toMatchObject(expected);
  });

  it("moves a narrow screen to the open follow-ups when the run completes", () => {
    const narrow = {
      layout: "compact",
      openFollowUpCount: 1,
      // The user was reading the task list while the monitor ran.
      choices: {
        ...NO_TASK_MONITOR_CHOICES,
        layoutKey: "running",
        compactPane: "tasks",
      },
    } satisfies Partial<TaskMonitorWorkspaceInput>;
    const during = resolveTaskMonitorWorkspaceState(
      input({ ...narrow, execution: retained(reporting(captured.running)) }),
    );
    const after = resolveTaskMonitorWorkspaceState(
      input({
        ...narrow,
        execution: retained(reporting(captured.completed, null)),
      }),
    );

    expect(seen(during).open).toEqual(["tasks"]);
    expect(seen(after).open).toEqual(["followUps"]);
  });
});

describe("a session stopped on a provider usage limit", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const continueAt = "2026-11-29T15:40:00.000Z";
  const usageLimitWait = {
    taskId: secondTaskId,
    agentSessionId: sessionId,
    provider: "claude",
    stoppedAt: "2026-11-29T14:02:00.000Z",
  } as const;
  const waiting: TaskMonitorStateProjection = {
    ...reporting(captured.running),
    usageLimitWait: { ...usageLimitWait, status: "WAITING", continueAt },
    availableActions: [
      ...captured.running.availableActions,
      { kind: "USAGE_LIMIT_CONTINUATION", command: "RESUME" },
    ],
  };
  const pausedWithoutReset: TaskMonitorStateProjection = {
    ...reporting(captured.paused),
    usageLimitWait: { ...usageLimitWait, status: "PAUSED_NO_RESET_TIME" },
  };

  it("waits with an amber capsule that says when the session continues, and nothing has failed", () => {
    const state = resolveTaskMonitorWorkspaceState(
      input({ execution: retained(waiting) }),
    );

    expect(state.status).toEqual(
      running(false, { usageLimitWait: waiting.usageLimitWait }),
    );
    expect(state.lifecycle?.command).toBe("PAUSE");
    expect(state.capsule).toMatchObject({
      state: "waiting",
      summary: expect.stringContaining(
        `waiting for the Claude usage limit to reset. Continues at ${usageLimitContinueTime(continueAt)}.`,
      ),
    });
    expect(taskMonitorRowStatus(waiting)).toBe("waiting_usage_limit");
  });

  it("names the day in the capsule when a weekly limit resets days away", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 21, 9, 0) });
    const weeklyReset = new Date(2026, 11, 28, 15, 40).toISOString();
    const state = resolveTaskMonitorWorkspaceState(
      input({
        execution: retained({
          ...waiting,
          usageLimitWait: {
            ...usageLimitWait,
            status: "WAITING",
            continueAt: weeklyReset,
          },
        }),
      }),
    );

    expect(state.capsule?.summary).toMatch(/Continues at .*\b28\b.*\b40\b/);
  });

  it("is paused, not failed, when the reset time is unknown", () => {
    const state = resolveTaskMonitorWorkspaceState(
      input({ execution: retained(pausedWithoutReset) }),
    );

    expect(state.status).toEqual(
      running(true, { usageLimitWait: pausedWithoutReset.usageLimitWait }),
    );
    expect(state.lifecycle?.command).toBe("RESUME");
    expect(state.capsule).toMatchObject({
      state: "paused",
      summary: expect.stringContaining(
        "paused: Claude usage limit with no known reset time.",
      ),
    });
    expect(taskMonitorRowStatus(pausedWithoutReset)).toBe("paused");
  });
});
