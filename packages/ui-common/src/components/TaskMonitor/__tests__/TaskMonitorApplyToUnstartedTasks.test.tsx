import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  TaskMonitorExecutionNodeLaunchConfiguration,
  WorkItemTypeMonitorKind,
} from "../../../api";
import {
  readStoredSurfaceSelection,
  TASK_MONITOR_SETUP_SURFACE_ID,
} from "../../AgentSession/surfaceSelectionMemory";
import { TaskMonitorApplyToUnstartedTasks } from "../TaskMonitorApplyToUnstartedTasks";

// The catalog comes from the machine's CLI; the fixture catalog is installed.
vi.mock("../../AgentSession/useRuntimeModelCatalog", () => ({
  useRuntimeModelCatalog: () => ({ status: "ready", catalog: [] }),
}));

const monitorKind = {
  key: "task",
  allowedNodeTypes: ["STANDARD"],
  allowedLaunchMethods: ["plan", "open", "quick"],
  allowedRuntimeProviders: ["claude", "codex"],
  allowedReasoningEfforts: ["medium", "high"],
  start: { type: "STATUS_TRANSITION", status: "ACTIVE" },
  done: { type: "ITEM_STATUS", status: "COMPLETED" },
  supervision: { type: "COORDINATOR_REVIEW" },
  acceptance: { type: "COMPLETE_ITEM" },
} as const satisfies WorkItemTypeMonitorKind;

const chosen: TaskMonitorExecutionNodeLaunchConfiguration = {
  method: "quick",
  provider: "claude",
  model: "claude-sonnet-5-5",
  reasoningEffort: "high",
};

const renderCard = (
  onApply: (
    configuration: TaskMonitorExecutionNodeLaunchConfiguration,
  ) => Promise<{ updatedTaskIds: string[]; skippedTaskIds: string[] }>,
) =>
  render(
    <TaskMonitorApplyToUnstartedTasks
      seed={chosen}
      unstartedConfigurations={[{ ...chosen, reasoningEffort: "medium" }]}
      monitorKind={monitorKind}
      showMethod={false}
      visibleRuntimeFields={undefined}
      catalogSource={{
        organizationId: "org-1",
        projectId: "project-1",
        machineId: "machine-1",
      }}
      onApply={onApply}
    />,
  );

describe("Default model Apply", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("remembers the applied choice for the next new monitor's tasks", async () => {
    const onApply = vi.fn(async () => ({
      updatedTaskIds: ["task-1"],
      skippedTaskIds: [],
    }));
    renderCard(onApply);

    await userEvent.click(
      screen.getByTestId("task-monitor-apply-unstarted-submit"),
    );

    await waitFor(() =>
      expect(
        screen.getByTestId("task-monitor-apply-unstarted-result"),
      ).toBeInTheDocument(),
    );
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({ model: "claude-sonnet-5-5" }),
    );
    expect(readStoredSurfaceSelection(TASK_MONITOR_SETUP_SURFACE_ID)).toEqual(
      expect.objectContaining({
        provider: "claude",
        model: "claude-sonnet-5-5",
        reasoningEffort: "high",
      }),
    );
  });

  it("remembers nothing when Apply fails", async () => {
    renderCard(async () => {
      throw new Error("Apply refused");
    });

    await userEvent.click(
      screen.getByTestId("task-monitor-apply-unstarted-submit"),
    );

    expect(
      await screen.findByTestId("task-monitor-apply-unstarted-error"),
    ).toBeInTheDocument();
    expect(
      readStoredSurfaceSelection(TASK_MONITOR_SETUP_SURFACE_ID),
    ).toBeNull();
  });
});
