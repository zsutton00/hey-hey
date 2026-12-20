import {
  EntityType,
  TaskMonitorReviewMode,
  WorkStatus,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorExecutionNodeLaunchConfiguration,
  type TrackedEntitySnapshot,
} from "../../api";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import {
  dependencyIdsFor,
  orderByDependencies,
} from "../../data/plans/canonicalPlan";
import { isFinishedMeaning } from "../../utils/workItemStatusMeaning";

/** Goal monitors select Tasks, so they are always Task monitors. */
export const GOAL_TASK_MONITOR_KIND_KEY = "task";

export interface GoalTaskMonitorSetupInput {
  /** The goal's tracked entities, in the order the goal lists them. */
  trackedEntities: readonly TrackedEntitySnapshot[];
  /** The tracked work items, with their DEPENDS_ON edges. */
  trackedTasks: readonly WorkItemResponseDto[];
  /** Types the Task kind accepts: the project's work-item role types. */
  allowedNodeTypes: readonly string[];
  launchConfiguration: TaskMonitorExecutionNodeLaunchConfiguration;
}

export type GoalTaskMonitorSetupResult =
  | { ok: true; definition: TaskMonitorExecutionDefinition; taskIds: string[] }
  | { ok: false; code: "no-executable-work" }
  | { ok: false; code: "dependency-cycle"; itemNames: string[] };

const isClosedStatus = (status: string | null | undefined): boolean =>
  status === WorkStatus.Archived || status === WorkStatus.Superseded;

/** Unfinished, by the meaning the item's own type gives its status. */
const isUnfinished = (
  entity: TrackedEntitySnapshot,
  task: WorkItemResponseDto,
): boolean =>
  !isClosedStatus(entity.status) &&
  !isClosedStatus(task.status) &&
  !task.archivedAt &&
  !isFinishedMeaning(entity.statusMeaning);

/**
 * The goal's directly tracked work a Task monitor can run, as a fresh
 * execution definition. Only unfinished items whose type the Task kind
 * allows are kept; Plans are not expanded. Order is DEPENDS_ON between the
 * kept items first, then the goal's listed order.
 */
export const composeGoalTaskMonitorSetup = ({
  trackedEntities,
  trackedTasks,
  allowedNodeTypes,
  launchConfiguration,
}: GoalTaskMonitorSetupInput): GoalTaskMonitorSetupResult => {
  const tasksById = new Map(trackedTasks.map((task) => [task.id, task]));
  const listedPosition = new Map<string, number>();
  const selected: WorkItemResponseDto[] = [];

  for (const entity of trackedEntities) {
    const task = tasksById.get(entity.targetEntityId);
    if (
      entity.targetEntityType !== EntityType.Task ||
      !task ||
      listedPosition.has(task.id) ||
      !allowedNodeTypes.includes(task.type) ||
      !isUnfinished(entity, task)
    ) {
      continue;
    }
    listedPosition.set(task.id, selected.length);
    selected.push(task);
  }

  if (selected.length === 0) {
    return { ok: false, code: "no-executable-work" };
  }

  const selectedIds = new Set(selected.map((task) => task.id));
  const dependenciesById = new Map(
    selected.map((task) => [task.id, dependencyIdsFor(task, selectedIds)]),
  );
  const order = orderByDependencies(
    selected,
    dependenciesById,
    (first, second) =>
      (listedPosition.get(first.id) ?? 0) -
      (listedPosition.get(second.id) ?? 0),
  );
  if (!order.ok) {
    return {
      ok: false,
      code: "dependency-cycle",
      itemNames: order.unresolved.map((task) => task.name),
    };
  }

  return {
    ok: true,
    taskIds: order.ordered.map((task) => task.id),
    definition: {
      kind: GOAL_TASK_MONITOR_KIND_KEY,
      executionPlan: order.ordered.map((task) => ({
        taskId: task.id,
        dependsOnTaskIds: dependenciesById.get(task.id) ?? [],
        launchConfiguration,
      })),
      launchPolicy: {
        terminalSupervision: { mode: TaskMonitorReviewMode.AgentDecides },
      },
      cursor: 0,
    },
  };
};
