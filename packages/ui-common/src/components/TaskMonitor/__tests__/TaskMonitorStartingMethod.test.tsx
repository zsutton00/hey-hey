import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  TaskMonitorExecutionDefinition,
  WorkItemTypeMonitorKind,
} from "../../../api";
import { TaskMonitorAddItems } from "../TaskMonitorAddItems";
import { defaultLaunchConfiguration } from "../taskMonitorLaunchDefaults";

vi.mock("@apollo/client/react", async (importOriginal) => ({
  ...(await importOriginal()),
  useApolloClient: () => ({}),
}));
vi.mock("../../../data/hooks/useWorkItemTypes", () => ({
  useWorkItemTypes: () => ({
    workItemTypes: [{ definition: { key: "STANDARD", name: "Task" } }],
  }),
}));
vi.mock(
  "../../SmarterTextAreaCard/slashCommands/WorkItemReferencePickerDialog",
  () => ({
    WorkItemReferencePickerDialog: ({
      onSelect,
    }: {
      onSelect: (item: { id: string }) => void;
    }) => <button onClick={() => onSelect({ id: "added" })}>Pick</button>,
  }),
);
vi.mock("../monitorItemSource", () => ({
  expandMonitorItems: async ({ itemIds }: { itemIds: string[] }) => itemIds,
}));

// Open is listed first, so taking the first method would not give Quick.
const kind = {
  key: "task",
  allowedNodeTypes: ["STANDARD"],
  allowedLaunchMethods: ["open", "quick"],
  allowedRuntimeProviders: ["codex"],
  allowedReasoningEfforts: ["high"],
} as WorkItemTypeMonitorKind;

const current = {
  method: "open",
  provider: "codex",
  model: "gpt-5.6-sol",
  reasoningEffort: "high",
  fastMode: true,
} as const;

describe("Task Monitor starting method", () => {
  it("starts a new monitor's tasks in Quick", () => {
    expect(defaultLaunchConfiguration(kind)?.method).toBe("quick");
  });

  it("starts an added task in Quick with the current task's model settings", async () => {
    const onAppend = vi.fn().mockResolvedValue(undefined);
    render(
      <TaskMonitorAddItems
        organizationId="org-1"
        projectId="project-1"
        kind={kind}
        definition={
          {
            cursor: 0,
            executionPlan: [
              { taskId: "current", launchConfiguration: current },
            ],
          } as unknown as TaskMonitorExecutionDefinition
        }
        disabled={false}
        catalogSource={null}
        onAppend={onAppend}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add Tasks" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick" }));

    await waitFor(() =>
      expect(onAppend).toHaveBeenCalledWith("added", {
        ...current,
        method: "quick",
      }),
    );
  });
});
