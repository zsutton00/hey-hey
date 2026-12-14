import { describe, expect, it } from "vitest";
import type {
  TaskMonitorExecutionDefinition,
  TaskMonitorExecutionNodeLaunchConfiguration,
} from "../../../api";
import {
  excludeTask,
  fullTaskOrder,
  includeTask,
} from "../taskMonitorSelection";

const [A, B, C, D] = [
  "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
];

const launch = (model: string) =>
  ({
    provider: "CLAUDE",
    model,
    reasoningEffort: "HIGH",
  }) as unknown as TaskMonitorExecutionNodeLaunchConfiguration;

/** A chain A <- B <- C plus an independent D, each with its own setup. */
const monitor = (): TaskMonitorExecutionDefinition =>
  ({
    kind: "task",
    launchPolicy: { terminalSupervision: { mode: "AGENT_DECIDES" } },
    cursor: 0,
    executionPlan: [
      { taskId: A, dependsOnTaskIds: [], launchConfiguration: launch("a") },
      { taskId: B, dependsOnTaskIds: [A], launchConfiguration: launch("b") },
      { taskId: C, dependsOnTaskIds: [B], launchConfiguration: launch("c") },
      { taskId: D, dependsOnTaskIds: [], launchConfiguration: launch("d") },
    ],
  }) as unknown as TaskMonitorExecutionDefinition;

const ids = (definition: TaskMonitorExecutionDefinition) =>
  definition.executionPlan.map((node) => node.taskId);

describe("task monitor selection", () => {
  it("keeps a left-out task on the monitor and out of the run", () => {
    const result = excludeTask(monitor(), B);

    expect(ids(result)).toEqual([A, C, D]);
    expect(fullTaskOrder(result)).toEqual([
      { taskId: A, included: true },
      { taskId: B, included: false },
      { taskId: C, included: true },
      { taskId: D, included: true },
    ]);
    expect(result.executionPlan[1].dependsOnTaskIds).toEqual([]);
  });

  it("returns exactly to the start when a task is left out and included again", () => {
    expect(includeTask(excludeTask(monitor(), B), B)).toEqual(monitor());
  });

  it("returns to the start when several tasks come back in a different order", () => {
    const left = excludeTask(excludeTask(excludeTask(monitor(), C), A), B);

    const back = includeTask(includeTask(includeTask(left, B), C), A);

    expect(back).toEqual(monitor());
  });

  it("restores a link through a task that is still left out once it comes back", () => {
    const left = excludeTask(excludeTask(monitor(), B), A);

    const partial = includeTask(left, B);
    expect(partial.executionPlan.find((n) => n.taskId === B)).toMatchObject({
      dependsOnTaskIds: [],
    });

    expect(includeTask(partial, A)).toEqual(
      expect.objectContaining({
        executionPlan: expect.arrayContaining([
          expect.objectContaining({ taskId: B, dependsOnTaskIds: [A] }),
        ]),
      }),
    );
  });

  it("keeps a task's own setup while it is left out", () => {
    const left = excludeTask(monitor(), D);

    expect(left.excludedTasks?.[0].launchConfiguration).toEqual(launch("d"));
  });

  it("refuses to change the selection once a session has started", () => {
    const started = {
      ...monitor(),
      executionPlan: monitor().executionPlan.map((node) =>
        node.taskId === A
          ? { ...node, agentSessionId: "11111111-1111-4111-8111-111111111111" }
          : node,
      ),
    };

    expect(() => excludeTask(started, D)).toThrow(/before the monitor starts/);
  });
});
