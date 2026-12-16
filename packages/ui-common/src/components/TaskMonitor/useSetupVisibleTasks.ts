import { useEffect, useMemo } from "react";
import {
  WorkItemStatusMeaningKind,
  WorkStatus,
  type TaskMonitorExecutionDefinition,
  type WorkItemTypeSummaryDto,
} from "../../api";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import {
  useWorkItemTypeByKey,
  useWorkItemTypeDefinitions,
} from "../../data/hooks/useWorkItemTypes";
import { getErrorMessage } from "../../utils/errorUtils";
import { monitorKindByKey, TASK_MONITOR_TYPE_KEY } from "./useMonitorKind";
import { monitorHasStarted } from "./taskMonitorSelection";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

/**
 * True when nothing is left to do on a task: it was replaced, or its type says
 * its status means Completed. Superseded is the platform's own status and is in
 * no type's list. Cancelled is not settled here.
 */
export const isSettledTask = (
  task: WorkItemResponseDto,
  types: readonly WorkItemTypeSummaryDto[],
): boolean =>
  task.status === WorkStatus.Superseded ||
  Boolean(
    types
      .find(({ definition }) => definition.key === task.type)
      ?.definition.statuses.some(
        ({ name, meaning }) =>
          name === task.status &&
          meaning.kind === WorkItemStatusMeaningKind.Completed,
      ),
  );

export interface SetupVisibleTasks {
  isLoading: boolean;
  errorMessage: string | null;
  nodes: readonly TaskMonitorProjectedNode[];
  excludedNodes: readonly TaskMonitorProjectedNode[];
  hiddenTaskIds: ReadonlySet<string>;
}

const NONE_HIDDEN: ReadonlySet<string> = new Set();

/**
 * The tasks Task Monitor setup shows. Before Start, a monitor whose acceptance
 * completes items leaves out settled tasks. This only filters what is shown:
 * the saved definition keeps them, so a reopened task comes back as it was.
 */
export const useSetupVisibleTasks = ({
  organizationId,
  projectId,
  monitorId,
  definition,
  nodes,
  excludedNodes,
}: {
  organizationId: string;
  projectId: string;
  monitorId: string;
  definition: TaskMonitorExecutionDefinition | null;
  nodes: readonly TaskMonitorProjectedNode[];
  excludedNodes: readonly TaskMonitorProjectedNode[];
}): SetupVisibleTasks => {
  const beforeStart = definition !== null && !monitorHasStarted(definition);
  const monitorType = useWorkItemTypeByKey(
    organizationId,
    projectId,
    TASK_MONITOR_TYPE_KEY,
  );
  const completesItems =
    monitorKindByKey(
      monitorType.workItemTypeDefinition?.capabilities?.monitorKinds,
      definition?.kind ?? "",
    )?.acceptance?.type === "COMPLETE_ITEM";
  const filtering = beforeStart && completesItems;
  const types = useWorkItemTypeDefinitions(organizationId, {
    projectId,
    enabled: filtering,
  });

  const failure =
    filtering && types.workItemTypes.length === 0 ? types.error : null;
  useEffect(() => {
    if (failure) {
      console.error(
        `Task Monitor ${monitorId}: reading work item types for setup failed: ${getErrorMessage(failure, "unknown error")}`,
        failure,
      );
    }
  }, [failure, monitorId]);

  const visible = useMemo(() => {
    if (!filtering) {
      return { nodes, excludedNodes, hiddenTaskIds: NONE_HIDDEN };
    }
    const hiddenTaskIds = new Set(
      [...nodes, ...excludedNodes].flatMap((node) =>
        node.task.kind === "loaded" &&
        isSettledTask(node.task.task, types.workItemTypes)
          ? [node.taskId]
          : [],
      ),
    );
    const shown = (all: readonly TaskMonitorProjectedNode[]) =>
      all
        .filter((node) => !hiddenTaskIds.has(node.taskId))
        .map((node) => ({
          ...node,
          dependsOnTaskIds: node.dependsOnTaskIds.filter(
            (taskId) => !hiddenTaskIds.has(taskId),
          ),
        }));
    return {
      nodes: shown(nodes),
      excludedNodes: shown(excludedNodes),
      hiddenTaskIds,
    };
  }, [excludedNodes, filtering, nodes, types.workItemTypes]);

  return {
    ...visible,
    isLoading:
      beforeStart &&
      (monitorType.isLoading || (filtering && !types.isFetched && !failure)),
    errorMessage: failure
      ? "Unable to load the task types that setup needs."
      : null,
  };
};
