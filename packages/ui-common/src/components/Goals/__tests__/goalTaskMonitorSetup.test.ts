import { describe, expect, it } from "vitest";
import {
  AgentEdgeEndpointEntityType,
  AgentEdgeType,
  EntityType,
  TaskSource,
  WorkStatus,
  type AgentEdgeResponseDto,
  type TrackedEntitySnapshot,
} from "../../../api";
import type { WorkItemResponseDto } from "../../../data/collections/workItems";
import { composeGoalTaskMonitorSetup } from "../goalTaskMonitorSetup";

const ORGANIZATION_ID = "0b6f2f2e-8f0b-4a8a-9d55-0d8b7f1e2c10";
const PROJECT_ID = "6a1c2a3e-77a1-4e0e-9b52-4b8f6f2d9e21";

const launchConfiguration = {
  method: "quick" as const,
  provider: "claude" as const,
  model: "claude-opus-5-5",
  reasoningEffort: "high" as const,
};

/** The project's work-item role types, including a custom one. */
const allowedNodeTypes = ["STANDARD", "BUG", "SPIKE"];

let sequence = 0;
const id = (): string =>
  `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;

const dependsOn = (sourceId: string, targetId: string): AgentEdgeResponseDto =>
  ({
    id: id(),
    sourceNodeId: sourceId,
    sourceEntityType: AgentEdgeEndpointEntityType.Task,
    targetNodeId: targetId,
    targetEntityType: AgentEdgeEndpointEntityType.Task,
    type: AgentEdgeType.DependsOn,
    reasoning: "Needs the earlier work.",
  }) as AgentEdgeResponseDto;

interface TrackedItem {
  entity: TrackedEntitySnapshot;
  task?: WorkItemResponseDto;
}

const trackedTask = (
  name: string,
  type: string,
  options: {
    status?: string;
    meaning?: TrackedEntitySnapshot["statusMeaning"];
    edges?: (selfId: string) => AgentEdgeResponseDto[];
    archivedAt?: string;
  } = {},
): TrackedItem => {
  const taskId = id();
  const status = options.status ?? WorkStatus.Active;
  return {
    entity: {
      targetEntityId: taskId,
      targetEntityType: EntityType.Task,
      title: name,
      status: status as TrackedEntitySnapshot["status"],
      ...(options.meaning ? { statusMeaning: options.meaning } : {}),
    },
    task: {
      id: taskId,
      name,
      type,
      status: status as WorkItemResponseDto["status"],
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      source: TaskSource.User,
      createdAt: `2026-12-0${(sequence % 9) + 1}T10:00:00.000Z`,
      edges: options.edges?.(taskId) ?? [],
      ...(options.archivedAt ? { archivedAt: options.archivedAt } : {}),
    } as WorkItemResponseDto,
  };
};

const compose = (items: TrackedItem[]) =>
  composeGoalTaskMonitorSetup({
    trackedEntities: items.map((item) => item.entity),
    trackedTasks: items.flatMap((item) => (item.task ? [item.task] : [])),
    allowedNodeTypes,
    launchConfiguration,
  });

describe("composeGoalTaskMonitorSetup", () => {
  it("keeps only unfinished tracked work whose type has the work-item role", () => {
    const task = trackedTask("Write the importer", "STANDARD");
    const bug = trackedTask("Fix the empty export", "BUG");
    const spike = trackedTask("Measure the import cost", "SPIKE");
    const plan = trackedTask("Release plan", "PLAN");
    const feature = trackedTask("Imports", "FEATURE");
    const mockup = trackedTask("Import screen", "mockup");
    const finished = trackedTask("Draft the schema", "STANDARD", {
      status: WorkStatus.Completed,
      meaning: { kind: "COMPLETED" },
    });
    const customDone = trackedTask("Ship the beta", "STANDARD", {
      status: "Shipped",
      meaning: { kind: "COMPLETED" },
    });
    const cancelled = trackedTask("Old approach", "BUG", {
      status: WorkStatus.Cancelled,
      meaning: { kind: "CANCELLED" },
    });
    const archived = trackedTask("Abandoned idea", "STANDARD", {
      status: WorkStatus.Archived,
    });
    const superseded = trackedTask("Replaced task", "STANDARD", {
      status: WorkStatus.Superseded,
    });
    const designDoc: TrackedItem = {
      entity: {
        targetEntityId: id(),
        targetEntityType: EntityType.DesignDoc,
        title: "Import design",
      },
    };
    const customInProgress = trackedTask("Review in testing", "BUG", {
      status: "Testing",
      meaning: { kind: "CUSTOM", text: "Being tested" },
    });

    const result = compose([
      task,
      plan,
      bug,
      feature,
      designDoc,
      finished,
      customDone,
      cancelled,
      archived,
      superseded,
      mockup,
      spike,
      customInProgress,
    ]);

    expect(result.ok && result.taskIds).toEqual([
      task.task?.id,
      bug.task?.id,
      spike.task?.id,
      customInProgress.task?.id,
    ]);
  });

  it("puts dependencies first, then keeps the goal's listed order", () => {
    const docs = trackedTask("Document the importer", "STANDARD");
    const api = trackedTask("Expose the import API", "STANDARD");
    const parser = trackedTask("Write the parser", "STANDARD");
    const outside = trackedTask("Unrelated cleanup", "BUG");
    const external = id();
    // Listed: docs, api, parser, outside. docs needs api; api needs parser.
    docs.task!.edges = [dependsOn(docs.task!.id, api.task!.id)];
    api.task!.edges = [
      dependsOn(api.task!.id, parser.task!.id),
      dependsOn(api.task!.id, external),
    ];

    const result = compose([docs, api, parser, outside]);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    // Each item waits for what it depends on; otherwise listed order wins.
    expect(result.taskIds).toEqual([
      parser.task!.id,
      api.task!.id,
      docs.task!.id,
      outside.task!.id,
    ]);
    expect(result.definition).toMatchObject({
      kind: "task",
      cursor: 0,
      launchPolicy: { terminalSupervision: { mode: "AGENT_DECIDES" } },
    });
    expect(
      Object.fromEntries(
        result.definition.executionPlan.map((node) => [
          node.taskId,
          node.dependsOnTaskIds,
        ]),
      ),
    ).toEqual({
      [parser.task!.id]: [],
      // The dependency on work outside the selection is dropped.
      [api.task!.id]: [parser.task!.id],
      [docs.task!.id]: [api.task!.id],
      [outside.task!.id]: [],
    });
  });

  it("names the items when their dependencies loop", () => {
    const first = trackedTask("Migrate accounts", "STANDARD");
    const second = trackedTask("Migrate invoices", "STANDARD");
    const free = trackedTask("Update the changelog", "STANDARD");
    first.task!.edges = [dependsOn(first.task!.id, second.task!.id)];
    second.task!.edges = [dependsOn(second.task!.id, first.task!.id)];

    expect(compose([first, second, free])).toEqual({
      ok: false,
      code: "dependency-cycle",
      itemNames: ["Migrate accounts", "Migrate invoices"],
    });
  });

  it("reports when nothing can run", () => {
    expect(
      compose([
        trackedTask("Done already", "STANDARD", {
          status: WorkStatus.Completed,
          meaning: { kind: "COMPLETED" },
        }),
        trackedTask("Release plan", "PLAN"),
      ]),
    ).toEqual({ ok: false, code: "no-executable-work" });
  });
});
