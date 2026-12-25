import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TaskListField } from "../TaskListField";

const { updateTask, listing, items } = vi.hoisted(() => ({
  updateTask: vi.fn(),
  listing: { workItemTypes: [] as unknown[], isFetched: true },
  items: { current: [] as unknown[] },
}));

vi.mock("../../../../data/hooks/useWorkItems", () => ({
  useWorkItems: () => ({
    workItems: items.current,
    isLoading: false,
    error: null,
    updateTask,
    remove: vi.fn(),
  }),
}));

vi.mock("../../../../data/hooks/useWorkItemTypes", () => ({
  useWorkItemTypes: () => listing,
}));

const typeWithStatuses = (key: string, names: string[]) => ({
  definition: { key, statuses: names.map((name) => ({ name })) },
});

function renderGeneratedItem(type: string) {
  items.current = [
    {
      id: "item-1",
      name: "Generated item",
      type,
      status: "GENERATED",
      priority: "MEDIUM",
      sections: [],
    },
  ];
  const props = {
    config: { field: "tasks" },
    value: { generatedTaskIds: ["item-1"] },
    context: {
      organizationId: "org-1",
      projectId: "project-1",
      workflowAboutType: "initiative",
      workflowAboutId: "initiative-1",
    },
  } as unknown as ComponentProps<typeof TaskListField>;

  return render(<TaskListField {...props} />);
}

describe("TaskListField accept", () => {
  beforeEach(() => {
    updateTask.mockReset().mockResolvedValue({});
    listing.workItemTypes = [];
    listing.isFetched = true;
  });

  it.each([
    ["STANDARD", ["GENERATED", "ACTIVE", "BACKLOG"], "BACKLOG"],
    ["BUG", ["GENERATED", "TRIAGE", "COMPLETED"], "TRIAGE"],
    ["FEATURE", ["GENERATED", "BACKLOG"], "REFINING_DESCRIPTION"],
  ])("moves a generated %s defining %j to %s", async (type, names, status) => {
    listing.workItemTypes = [typeWithStatuses(type, names)];
    renderGeneratedItem(type);

    fireEvent.click(screen.getByTestId("task-accept-0"));

    await waitFor(() => {
      expect(updateTask).toHaveBeenCalledWith("item-1", { status });
    });
  });

  it("waits for the type definitions before offering Accept", () => {
    listing.isFetched = false;
    renderGeneratedItem("STANDARD");

    expect(screen.getByTestId("task-accept-0")).toBeDisabled();
  });
});
