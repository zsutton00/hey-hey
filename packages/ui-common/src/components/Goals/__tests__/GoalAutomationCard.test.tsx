import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TaskSource, WorkStatus } from "../../../api";
import type { WorkItemResponseDto } from "../../../data/collections/workItems";
import { useWorkItems } from "../../../data/hooks/useWorkItems";
import { useWorkItemTypeDefinitions } from "../../../data/hooks/useWorkItemTypes";
import { legacyStatuses } from "../../../test/fixtures/workItemStatuses";
import { useTaskMonitorRowSignals } from "../../TaskMonitor/useTaskMonitorRowSignals";
import { GoalAutomationCard } from "../GoalAutomationCard";

vi.mock("../../../data/hooks/useWorkItems", () => ({ useWorkItems: vi.fn() }));
vi.mock("../../../data/hooks/useWorkItemTypes", () => ({
  useWorkItemTypeDefinitions: vi.fn(),
}));
// Live monitor state arrives over the project websocket.
vi.mock("../../TaskMonitor/useTaskMonitorRowSignals", () => ({
  useTaskMonitorRowSignals: vi.fn(),
}));

const ORGANIZATION_ID = "0b6f2f2e-8f0b-4a8a-9d55-0d8b7f1e2c10";
const PROJECT_ID = "6a1c2a3e-77a1-4e0e-9b52-4b8f6f2d9e21";
const GOAL_ID = "9f1e0c55-2c1b-4c3e-8a6f-1d2b3c4d5e6f";
const doneTaskId = "1a2b3c4d-1111-4111-8111-111111111111";
const openBugId = "1a2b3c4d-2222-4222-8222-222222222222";

const workItem = (
  fields: Partial<WorkItemResponseDto> & Pick<WorkItemResponseDto, "id">,
): WorkItemResponseDto =>
  ({
    name: "Item",
    type: "STANDARD",
    status: WorkStatus.Active,
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    source: TaskSource.User,
    ...fields,
  }) as WorkItemResponseDto;

const executionDefinition = JSON.stringify({
  kind: "task",
  executionPlan: [doneTaskId, openBugId].map((taskId) => ({
    taskId,
    dependsOnTaskIds: [],
    launchConfiguration: {
      method: "quick",
      provider: "claude",
      model: "claude-opus-5-5",
      reasoningEffort: "high",
    },
  })),
  launchPolicy: { terminalSupervision: { mode: "AGENT_DECIDES" } },
  cursor: 0,
});

const runningMonitor = workItem({
  id: "5e6f7a8b-0000-4000-8000-000000000002",
  name: "Ship imports v1 monitor",
  type: "TASK_MONITOR",
  createdAt: "2026-12-12T10:00:00.000Z",
  sections: [
    {
      key: "executionDefinition",
      materializedMarkdown: executionDefinition,
    },
  ] as WorkItemResponseDto["sections"],
});
const brokenMonitor = workItem({
  id: "5e6f7a8b-0000-4000-8000-000000000001",
  name: "Broken monitor",
  type: "TASK_MONITOR",
  createdAt: "2026-12-10T10:00:00.000Z",
  sections: [
    { key: "executionDefinition", materializedMarkdown: "{not json" },
  ] as WorkItemResponseDto["sections"],
});

let monitors: WorkItemResponseDto[] = [];

const renderCard = () =>
  render(
    <MemoryRouter>
      <GoalAutomationCard
        organizationId={ORGANIZATION_ID}
        projectId={PROJECT_ID}
        goalId={GOAL_ID}
        buildMonitorPath={(monitorId) =>
          `/projects/${PROJECT_ID}/tasks/${monitorId}`
        }
      />
    </MemoryRouter>,
  );

describe("GoalAutomationCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    monitors = [];
    vi.mocked(useWorkItems).mockImplementation(
      (_organizationId, _kind, _projectId, _initiativeId, options) =>
        ({
          workItems: options?.relatedEntityId
            ? monitors
            : [
                workItem({
                  id: doneTaskId,
                  status: WorkStatus.Completed,
                }),
                workItem({ id: openBugId, type: "BUG" }),
              ],
          isLoading: false,
          isFetched: true,
          error: null,
        }) as unknown as ReturnType<typeof useWorkItems>,
    );
    vi.mocked(useWorkItemTypeDefinitions).mockReturnValue({
      workItemTypes: ["STANDARD", "BUG"].map((key) => ({
        definition: {
          key,
          statuses: legacyStatuses([WorkStatus.Active, WorkStatus.Completed]),
        },
      })),
    } as unknown as ReturnType<typeof useWorkItemTypeDefinitions>);
    vi.mocked(useTaskMonitorRowSignals).mockReturnValue({
      [runningMonitor.id]: { kind: "status", status: "running", stale: false },
      [brokenMonitor.id]: { kind: "none", reason: "not_started" },
    });
  });

  it("reads only monitors linked directly to the goal", () => {
    renderCard();

    expect(useWorkItems).toHaveBeenCalledWith(
      ORGANIZATION_ID,
      "task",
      PROJECT_ID,
      undefined,
      expect.objectContaining({
        taskType: "TASK_MONITOR",
        relatedEntityId: GOAL_ID,
        relatedEntityType: "TASK",
        edgeTypes: ["RELATED_TO"],
      }),
    );
  });

  it("lists each monitor newest first with state, progress and an Open link", () => {
    monitors = [brokenMonitor, runningMonitor];

    renderCard();

    const rows = screen.getAllByTestId("goal-automation-monitor");
    expect(rows.map((row) => row.getAttribute("data-monitor-id"))).toEqual([
      runningMonitor.id,
      brokenMonitor.id,
    ]);

    const [running, broken] = rows;
    expect(within(running).getByText("Ship imports v1 monitor")).toBeVisible();
    expect(
      within(running).getByTestId("goal-automation-monitor-state"),
    ).toHaveTextContent("Running");
    expect(
      within(running).getByTestId("goal-automation-monitor-progress"),
    ).toHaveTextContent("1 of 2 tasks");
    expect(
      within(running).getByTestId("goal-automation-monitor-open"),
    ).toHaveAttribute(
      "href",
      `/projects/${PROJECT_ID}/tasks/${runningMonitor.id}`,
    );

    // An unreadable saved setup still leaves the monitor reachable.
    expect(within(broken).getByText("Broken monitor")).toBeVisible();
    expect(
      within(broken).getByTestId("goal-automation-monitor-state"),
    ).toHaveTextContent("Not started");
    expect(
      within(broken).queryByTestId("goal-automation-monitor-progress"),
    ).not.toBeInTheDocument();
    expect(
      within(broken).getByTestId("goal-automation-monitor-open"),
    ).toHaveAttribute(
      "href",
      `/projects/${PROJECT_ID}/tasks/${brokenMonitor.id}`,
    );
  });

  it("renders nothing before the goal has a monitor", () => {
    renderCard();

    expect(
      screen.queryByTestId("goal-automation-card"),
    ).not.toBeInTheDocument();
  });
});
