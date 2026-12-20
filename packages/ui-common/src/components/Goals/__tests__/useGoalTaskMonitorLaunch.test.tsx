import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EntityType,
  TaskSource,
  WorkStatus,
  type TrackedEntitySnapshot,
} from "../../../api";
import { unifiedApiClient } from "../../../clients/serviceClients";
import type { WorkItemResponseDto } from "../../../data/collections/workItems";
import { useWorkItems } from "../../../data/hooks/useWorkItems";
import { useWorkItemTypeByKey } from "../../../data/hooks/useWorkItemTypes";
import { useMachineResolution } from "../../AgentSession/runtime/coding/useMachineResolution";
import { useRuntimeModelCatalog } from "../../AgentSession/useRuntimeModelCatalog";
import { useGoalTaskMonitorLaunch } from "../useGoalTaskMonitorLaunch";

vi.mock("../../../data/hooks/useWorkItems", () => ({ useWorkItems: vi.fn() }));
vi.mock("../../../data/hooks/useWorkItemTypes", () => ({
  useWorkItemTypeByKey: vi.fn(),
}));
vi.mock("../../../clients/serviceClients", () => ({
  unifiedApiClient: { createAgentEdge: vi.fn() },
}));
vi.mock("../../AgentSession/runtime/coding/useMachineResolution", () => ({
  useMachineResolution: vi.fn(),
}));
vi.mock("../../AgentSession/useRuntimeModelCatalog", () => ({
  useRuntimeModelCatalog: vi.fn(),
}));
// The runtime catalog comes from the machine's CLI; pin what it offers.
vi.mock("../../TaskMonitor/taskMonitorLaunchDefaults", () => ({
  defaultLaunchConfiguration: () => ({
    method: "quick",
    provider: "claude",
    model: "claude-opus-5-5",
    reasoningEffort: "high",
  }),
}));

const ORGANIZATION_ID = "0b6f2f2e-8f0b-4a8a-9d55-0d8b7f1e2c10";
const PROJECT_ID = "6a1c2a3e-77a1-4e0e-9b52-4b8f6f2d9e21";
const goal = {
  id: "9f1e0c55-2c1b-4c3e-8a6f-1d2b3c4d5e6f",
  name: "Ship imports v1",
};
const taskId = "1a2b3c4d-1111-4111-8111-111111111111";
const bugId = "1a2b3c4d-2222-4222-8222-222222222222";

const trackedEntities: TrackedEntitySnapshot[] = [
  {
    targetEntityId: taskId,
    targetEntityType: EntityType.Task,
    title: "Write the importer",
    status: WorkStatus.Active,
  },
  {
    targetEntityId: bugId,
    targetEntityType: EntityType.Task,
    title: "Fix the empty export",
    status: WorkStatus.Backlog,
  },
];
const trackedTasks = [
  { id: taskId, name: "Write the importer", type: "STANDARD" },
  { id: bugId, name: "Fix the empty export", type: "BUG" },
].map(
  (task) =>
    ({
      ...task,
      status: WorkStatus.Active,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      source: TaskSource.User,
      edges: [],
    }) as WorkItemResponseDto,
);

const mockCreateAgentEdge = vi.mocked(unifiedApiClient.createAgentEdge);
let createdCount = 0;
const createTask = vi.fn(async () => ({
  id: `5e6f7a8b-0000-4000-8000-00000000000${++createdCount}`,
}));

const renderLaunch = (onLaunched = vi.fn()) =>
  renderHook(() =>
    useGoalTaskMonitorLaunch({
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      goal,
      trackedEntities,
      trackedTasks,
      isTrackedWorkLoading: false,
      onLaunched,
    }),
  );

const edgeTargets = (): string[] =>
  mockCreateAgentEdge.mock.calls.map(([call]) => call.request.targetNodeId);

describe("useGoalTaskMonitorLaunch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createdCount = 0;
    mockCreateAgentEdge.mockResolvedValue({} as never);
    vi.mocked(useWorkItems).mockReturnValue({
      createTask,
    } as unknown as ReturnType<typeof useWorkItems>);
    vi.mocked(useWorkItemTypeByKey).mockReturnValue({
      workItemTypeDefinition: {
        capabilities: {
          monitorKinds: [
            {
              key: "task",
              allowedNodeTypes: ["STANDARD", "BUG"],
              allowedLaunchMethods: ["quick"],
            },
          ],
        },
      },
    } as unknown as ReturnType<typeof useWorkItemTypeByKey>);
    vi.mocked(useMachineResolution).mockReturnValue({
      isReady: true,
      selectedMachine: { machineId: "machine-1" },
    } as unknown as ReturnType<typeof useMachineResolution>);
    vi.mocked(useRuntimeModelCatalog).mockReturnValue({
      status: "ready",
    } as unknown as ReturnType<typeof useRuntimeModelCatalog>);
  });

  it("creates the monitor under the goal, links it to the goal, then opens it", async () => {
    const onLaunched = vi.fn();
    const { result } = renderLaunch(onLaunched);

    await act(() => result.current.launch());

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "TASK_MONITOR",
        parentTaskId: goal.id,
        sections: expect.arrayContaining([
          expect.objectContaining({
            key: "executionDefinition",
            content: expect.objectContaining({
              kind: "task",
              executionPlan: [
                expect.objectContaining({ taskId }),
                expect.objectContaining({ taskId: bugId }),
              ],
            }),
          }),
        ]),
      }),
    );
    // The goal link is saved first and on its own, before the task links.
    expect(edgeTargets()[0]).toBe(goal.id);
    expect(new Set(edgeTargets())).toEqual(new Set([goal.id, taskId, bugId]));
    expect(onLaunched).toHaveBeenCalledWith(
      "5e6f7a8b-0000-4000-8000-000000000001",
    );
    expect(result.current.error).toBeNull();
  });

  it("does not open the monitor when the goal link cannot be saved", async () => {
    mockCreateAgentEdge.mockRejectedValueOnce(new Error("Edge store offline"));
    const onLaunched = vi.fn();
    const { result } = renderLaunch(onLaunched);

    await act(() => result.current.launch());

    expect(onLaunched).not.toHaveBeenCalled();
    expect(result.current.error?.message).toContain("Edge store offline");
    // No task links are attempted for a monitor the goal cannot find.
    expect(edgeTargets()).toEqual([goal.id]);
    expect(result.current.launching).toBe(false);
  });

  it("creates a new monitor on every press", async () => {
    const onLaunched = vi.fn();
    const { result } = renderLaunch(onLaunched);

    await act(() => result.current.launch());
    await act(() => result.current.launch());

    expect(createTask).toHaveBeenCalledTimes(2);
    expect(onLaunched.mock.calls.map(([monitorId]) => monitorId)).toEqual([
      "5e6f7a8b-0000-4000-8000-000000000001",
      "5e6f7a8b-0000-4000-8000-000000000002",
    ]);
  });
});
