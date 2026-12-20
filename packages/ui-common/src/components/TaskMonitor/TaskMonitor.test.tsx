import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkStatus } from "../../api";
import { TaskMonitor } from "./TaskMonitor";
import type { TaskMonitorWorkspaceProps } from "./TaskMonitorWorkspace";

const mocks = vi.hoisted(() => ({
  trackingProvider: vi.fn(),
  useExecutionState: vi.fn(),
  useTaskMonitorProjection: vi.fn(),
  useTaskMonitorStart: vi.fn(),
  useTaskMonitorPauseResume: vi.fn(),
  workspaceProps: vi.fn(),
}));

const lastWorkspaceProps = (): TaskMonitorWorkspaceProps => {
  const props = mocks.workspaceProps.mock.calls.at(-1)?.[0];
  if (!props) {
    throw new Error("Task Monitor workspace props were not captured.");
  }
  return props;
};

const projection = (overrides: object = {}) => ({
  definition: { executionPlan: [], cursor: 0 },
  monitor: {
    name: "Release monitor",
    status: WorkStatus.Active,
    createdAt: "2026-11-18T12:00:00Z",
  },
  nodes: [],
  isLoading: false,
  isFetched: true,
  errorMessage: null,
  isSavingLaunchConfiguration: false,
  saveLaunchConfiguration: vi.fn(),
  reconcileAfterCommand: vi.fn(),
  ...overrides,
});

vi.mock("../../data/hooks/useWorkItemExecutionState", () => ({
  useWorkItemExecutionState: mocks.useExecutionState,
}));
vi.mock("../../contexts", () => ({
  useAuth: () => ({ user: { id: "user-1" } }),
  TrackingProvider: ({
    children,
    ...props
  }: {
    children: ReactNode;
    context: unknown;
  }) => {
    mocks.trackingProvider(props);
    return children;
  },
}));

// The unit under test is the wiring; what setup hides is covered with real reads.
vi.mock("./useSetupVisibleTasks", () => ({
  useSetupVisibleTasks: (input: { nodes: []; excludedNodes: [] }) => ({
    isLoading: false,
    errorMessage: null,
    nodes: input.nodes,
    excludedNodes: input.excludedNodes,
    hiddenTaskIds: new Set(),
  }),
}));

vi.mock("./useTaskMonitorProjection", () => ({
  useTaskMonitorProjection: mocks.useTaskMonitorProjection,
}));

vi.mock("./useTaskMonitorStart", () => ({
  useTaskMonitorStart: mocks.useTaskMonitorStart,
}));

vi.mock("./useTaskMonitorPauseResume", () => ({
  useTaskMonitorPauseResume: mocks.useTaskMonitorPauseResume,
}));

vi.mock("./TaskMonitorWorkspace", () => ({
  TaskMonitorWorkspace: (props: TaskMonitorWorkspaceProps) => {
    mocks.workspaceProps(props);
    return <div data-testid="task-monitor-workspace-stub" />;
  },
}));

describe("TaskMonitor", () => {
  beforeEach(() => {
    mocks.useExecutionState.mockReturnValue({
      status: "missing",
      delivery: "LIVE",
    });
    mocks.trackingProvider.mockClear();
    mocks.useTaskMonitorProjection.mockReturnValue(projection());
    mocks.useTaskMonitorStart.mockReturnValue({
      isCatalogLoading: false,
      isCatalogFetched: true,
      isSubmitting: false,
      acceptedAwaitingRefresh: false,
      start: vi.fn(),
      errorMessage: null,
      commandOutcome: null,
    });
    mocks.useTaskMonitorPauseResume.mockReturnValue({
      pendingAction: null,
      pause: vi.fn(),
      resume: vi.fn(),
      errorMessage: null,
      commandOutcome: null,
    });
    mocks.workspaceProps.mockClear();
  });

  it("mounts tracking context for every Task Monitor surface", () => {
    render(
      <TaskMonitor
        organizationId="org-1"
        projectId="project-1"
        monitorId="monitor-1"
      />,
    );

    expect(screen.getByTestId("task-monitor-workspace-stub")).toBeVisible();
    expect(mocks.trackingProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          page: expect.objectContaining({
            name: "task-monitor",
            section: "task-monitor",
          }),
          attentionEntity: {
            type: "task",
            id: "monitor-1",
            projectId: "project-1",
            name: "Task Monitor",
          },
        }),
      }),
    );
  });

  it("shares canonical reconciliation with Pause and Resume orchestration", () => {
    const reconcileAfterCommand = vi.fn();
    mocks.useTaskMonitorProjection.mockReturnValue(
      projection({ reconcileAfterCommand }),
    );

    render(
      <TaskMonitor
        organizationId="org-1"
        projectId="project-1"
        monitorId="monitor-1"
      />,
    );

    expect(mocks.useTaskMonitorPauseResume).toHaveBeenCalledWith(
      expect.objectContaining({ reconcileProjection: reconcileAfterCommand }),
    );
  });

  it.each([
    ["START", "start"],
    ["RESUME", "resume"],
    ["PAUSE", "pause"],
  ] as const)(
    "sends the offered %s command to its hook and nothing else",
    async (command, hook) => {
      const calls = {
        start: vi.fn().mockResolvedValue(true),
        resume: vi.fn().mockResolvedValue(true),
        pause: vi.fn().mockResolvedValue(true),
      };
      mocks.useTaskMonitorStart.mockReturnValue({
        isCatalogLoading: false,
        isCatalogFetched: true,
        isSubmitting: false,
        acceptedAwaitingRefresh: false,
        start: calls.start,
        errorMessage: null,
        commandOutcome: null,
      });
      mocks.useTaskMonitorPauseResume.mockReturnValue({
        pendingAction: null,
        pause: calls.pause,
        resume: calls.resume,
        errorMessage: null,
        commandOutcome: null,
      });

      render(
        <TaskMonitor
          organizationId="org-1"
          projectId="project-1"
          monitorId="monitor-1"
        />,
      );

      await expect(lastWorkspaceProps().onCommand(command)).resolves.toBe(true);
      for (const [name, call] of Object.entries(calls)) {
        expect(call).toHaveBeenCalledTimes(name === hook ? 1 : 0);
      }
    },
  );

  it("passes a command in flight to the workspace", () => {
    mocks.useTaskMonitorPauseResume.mockReturnValue({
      pendingAction: "PAUSE",
      pause: vi.fn(),
      resume: vi.fn(),
      errorMessage: null,
      commandOutcome: null,
    });

    render(
      <TaskMonitor
        organizationId="org-1"
        projectId="project-1"
        monitorId="monitor-1"
      />,
    );

    expect(lastWorkspaceProps().commandInFlight).toBe("PAUSE");
  });

  it("shows why the workspace cannot load instead of a partial workspace", () => {
    mocks.useTaskMonitorProjection.mockReturnValue(
      projection({ definition: null }),
    );

    render(
      <TaskMonitor
        organizationId="org-1"
        projectId="project-1"
        monitorId="monitor-1"
      />,
    );

    expect(screen.getByTestId("task-monitor-load-error")).toHaveTextContent(
      "The Task Monitor status or execution data is unavailable.",
    );
    expect(mocks.workspaceProps).not.toHaveBeenCalled();
  });

  it("keeps the workspace mounted while the launch catalog reloads", () => {
    const props = {
      organizationId: "org-1",
      projectId: "project-1",
      monitorId: "monitor-1",
    } satisfies React.ComponentProps<typeof TaskMonitor>;
    const { rerender } = render(<TaskMonitor {...props} />);
    const workspace = screen.getByTestId("task-monitor-workspace-stub");
    const start = mocks.useTaskMonitorStart.mock.results.at(-1)?.value;
    mocks.useTaskMonitorStart.mockReturnValue({
      ...start,
      isCatalogLoading: true,
      isCatalogFetched: false,
    });
    rerender(<TaskMonitor {...props} />);
    expect(screen.getByTestId("task-monitor-workspace-stub")).toBe(workspace);
    expect(mocks.workspaceProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ isStartCatalogLoading: true }),
    );
  });
});
