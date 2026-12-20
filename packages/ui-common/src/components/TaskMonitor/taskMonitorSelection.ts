import type {
  TaskMonitorExcludedTask,
  TaskMonitorExecutionDefinition,
  TaskMonitorExecutionPlanNode,
} from "../../api";

/** One task in the monitor's full order, whether or not the run includes it. */
export interface TaskMonitorOrderedTask {
  taskId: string;
  included: boolean;
}

const excludedOf = (
  definition: TaskMonitorExecutionDefinition,
): readonly TaskMonitorExcludedTask[] => definition.excludedTasks ?? [];

/** Included and not-included tasks merged back into their original order. */
export const fullTaskOrder = (
  definition: TaskMonitorExecutionDefinition,
): TaskMonitorOrderedTask[] => {
  const ordered: TaskMonitorOrderedTask[] = definition.executionPlan.map(
    (node) => ({ taskId: node.taskId, included: true }),
  );
  const byPosition = [...excludedOf(definition)].sort(
    (a, b) => a.position - b.position,
  );
  for (const entry of byPosition) {
    ordered.splice(Math.min(entry.position, ordered.length), 0, {
      taskId: entry.taskId,
      included: false,
    });
  }
  return ordered;
};

/** A task can only be left out or brought back before the monitor starts. */
export const monitorHasStarted = (
  definition: TaskMonitorExecutionDefinition,
): boolean =>
  definition.cursor > 0 ||
  definition.executionPlan.some((node) => node.agentSessionId);

const withExcludedTasks = (
  definition: TaskMonitorExecutionDefinition,
  excludedTasks: TaskMonitorExcludedTask[],
): TaskMonitorExecutionDefinition => {
  const { excludedTasks: _previous, ...rest } = definition;
  return excludedTasks.length > 0 ? { ...rest, excludedTasks } : rest;
};

/**
 * Leaves a task out of the run but keeps it on the monitor, with everything
 * needed for `includeTask` to put it back exactly.
 */
export const excludeTask = (
  definition: TaskMonitorExecutionDefinition,
  taskId: string,
): TaskMonitorExecutionDefinition => {
  const node = definition.executionPlan.find(
    (candidate) => candidate.taskId === taskId,
  );
  if (!node) {
    return definition;
  }
  if (monitorHasStarted(definition)) {
    throw new Error("Tasks can only be left out before the monitor starts.");
  }

  const position = fullTaskOrder(definition).findIndex(
    (item) => item.taskId === taskId,
  );
  const remaining = definition.executionPlan.filter(
    (candidate) => candidate.taskId !== taskId,
  );
  const dependentTaskIds = remaining
    .filter((candidate) => candidate.dependsOnTaskIds.includes(taskId))
    .map((candidate) => candidate.taskId);
  const entry: TaskMonitorExcludedTask = {
    taskId,
    launchConfiguration: node.launchConfiguration,
    dependsOnTaskIds: node.dependsOnTaskIds,
    dependentTaskIds,
    position,
  };

  return withExcludedTasks(
    {
      ...definition,
      executionPlan: remaining.map((candidate) =>
        dependentTaskIds.includes(candidate.taskId)
          ? {
              ...candidate,
              dependsOnTaskIds: candidate.dependsOnTaskIds.filter(
                (dependencyId) => dependencyId !== taskId,
              ),
            }
          : candidate,
      ),
    },
    [...excludedOf(definition), entry],
  );
};

const addOnce = (values: readonly string[], value: string): string[] =>
  values.includes(value) ? [...values] : [...values, value];

/** Puts a left-out task back in its original place with its own setup. */
export const includeTask = (
  definition: TaskMonitorExecutionDefinition,
  taskId: string,
): TaskMonitorExecutionDefinition => {
  const entry = excludedOf(definition).find(
    (candidate) => candidate.taskId === taskId,
  );
  if (!entry) {
    return definition;
  }

  const order = fullTaskOrder(definition);
  const index = order.findIndex((item) => item.taskId === taskId);
  const earlier = order.slice(0, index);
  const earlierIncludedIds = new Set(
    earlier.filter((item) => item.included).map((item) => item.taskId),
  );
  const earlierExcludedIds = new Set(
    earlier.filter((item) => !item.included).map((item) => item.taskId),
  );
  const planIndex = earlierIncludedIds.size;

  const dependsOnTaskIds = entry.dependsOnTaskIds.filter((dependencyId) =>
    earlierIncludedIds.has(dependencyId),
  );
  const stillExcludedDependencies = entry.dependsOnTaskIds.filter(
    (dependencyId) => earlierExcludedIds.has(dependencyId),
  );
  const laterIncludedIds = new Set(
    definition.executionPlan.slice(planIndex).map((node) => node.taskId),
  );
  const restoredDependents = entry.dependentTaskIds.filter((dependentId) =>
    laterIncludedIds.has(dependentId),
  );

  const restoredNode: TaskMonitorExecutionPlanNode = {
    taskId,
    dependsOnTaskIds,
    launchConfiguration: entry.launchConfiguration,
  };
  const plan = definition.executionPlan.map((node) =>
    restoredDependents.includes(node.taskId)
      ? {
          ...node,
          dependsOnTaskIds: addOnce(node.dependsOnTaskIds, taskId),
        }
      : node,
  );
  plan.splice(planIndex, 0, restoredNode);

  const excludedTasks = excludedOf(definition)
    .filter((candidate) => candidate.taskId !== taskId)
    .map((candidate) => {
      // A dependency that is still left out is restored when it comes back.
      if (stillExcludedDependencies.includes(candidate.taskId)) {
        return {
          ...candidate,
          dependentTaskIds: addOnce(candidate.dependentTaskIds, taskId),
        };
      }
      // A later task that is itself left out depends on this one again.
      if (
        entry.dependentTaskIds.includes(candidate.taskId) &&
        !laterIncludedIds.has(candidate.taskId)
      ) {
        return {
          ...candidate,
          dependsOnTaskIds: addOnce(candidate.dependsOnTaskIds, taskId),
        };
      }
      return candidate;
    });

  return withExcludedTasks(
    { ...definition, executionPlan: plan },
    excludedTasks,
  );
};
