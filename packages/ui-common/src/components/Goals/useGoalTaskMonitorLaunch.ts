import { useMemo, useState } from "react";
import type { TrackedEntitySnapshot } from "../../api";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import { useWorkItems } from "../../data/hooks/useWorkItems";
import { useWorkItemTypeByKey } from "../../data/hooks/useWorkItemTypes";
import { getErrorMessage } from "../../utils/errorUtils";
import { useMachineResolution } from "../AgentSession/runtime/coding/useMachineResolution";
import { useRuntimeModelCatalog } from "../AgentSession/useRuntimeModelCatalog";
import { relateMonitorToItem } from "../TaskMonitor/monitorItemSource";
import { defaultLaunchConfiguration } from "../TaskMonitor/taskMonitorLaunchDefaults";
import {
  monitorKindByKey,
  TASK_MONITOR_TYPE_KEY,
} from "../TaskMonitor/useMonitorKind";
import {
  composeGoalTaskMonitorSetup,
  GOAL_TASK_MONITOR_KIND_KEY,
} from "./goalTaskMonitorSetup";

export interface UseGoalTaskMonitorLaunchOptions {
  organizationId: string;
  projectId: string;
  goal: { id: string; name: string };
  /** The goal's tracked entities, in the order the goal lists them. */
  trackedEntities: readonly TrackedEntitySnapshot[];
  /** The tracked work items with their DEPENDS_ON edges. */
  trackedTasks: readonly WorkItemResponseDto[];
  /** True while the tracked work items are still loading. */
  isTrackedWorkLoading: boolean;
  /** Called once the new monitor is linked to the goal and can be opened. */
  onLaunched: (monitorId: string) => void;
}

export interface GoalTaskMonitorLaunchError {
  message: string;
  /** A monitor that was created but not fully linked, so it can still be opened. */
  unlinkedMonitorId: string | null;
}

/**
 * Starts a fresh Task Monitor from a goal's tracked work. Every launch
 * creates a new monitor with the goal as its parent, links it to the goal
 * (the relationship the goal page lists monitors by) and to each selected
 * item, and only then reports it as ready to open. The goal itself is never
 * written.
 */
export function useGoalTaskMonitorLaunch({
  organizationId,
  projectId,
  goal,
  trackedEntities,
  trackedTasks,
  isTrackedWorkLoading,
  onLaunched,
}: UseGoalTaskMonitorLaunchOptions) {
  const { workItemTypeDefinition } = useWorkItemTypeByKey(
    organizationId,
    projectId,
    TASK_MONITOR_TYPE_KEY,
  );
  const kind = monitorKindByKey(
    workItemTypeDefinition?.capabilities?.monitorKinds,
    GOAL_TASK_MONITOR_KIND_KEY,
  );
  const machine = useMachineResolution();
  const machineId = machine.selectedMachine?.machineId ?? null;
  const catalogSource = useMemo(
    () => (machineId ? { organizationId, projectId, machineId } : null),
    [organizationId, projectId, machineId],
  );
  const catalog = useRuntimeModelCatalog(catalogSource);
  const { createTask } = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    { enabled: false },
  );
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<GoalTaskMonitorLaunchError | null>(null);

  const launchConfiguration =
    kind && catalog.status === "ready"
      ? defaultLaunchConfiguration(kind)
      : null;
  const noMachine = machine.isReady && !machineId;
  const noRuntime = catalog.status === "ready" && kind && !launchConfiguration;

  /** Why a monitor cannot be started now, or null when it can. */
  const unavailableReason: string | null = noMachine
    ? "Connect a machine to set up a Task monitor."
    : catalog.status === "error"
      ? catalog.error
      : noRuntime
        ? "This machine has no runtime a Task monitor can use."
        : null;

  const fail = (message: string, unlinkedMonitorId: string | null = null) =>
    setError({ message, unlinkedMonitorId });

  const launch = async (): Promise<void> => {
    if (!kind || !launchConfiguration || launching || isTrackedWorkLoading) {
      return;
    }

    setError(null);
    const setup = composeGoalTaskMonitorSetup({
      trackedEntities,
      trackedTasks,
      allowedNodeTypes: kind.allowedNodeTypes,
      launchConfiguration,
    });
    if (!setup.ok) {
      fail(
        setup.code === "no-executable-work"
          ? "This goal has no unfinished tracked tasks or bugs."
          : `These tracked items depend on each other in a loop: ${setup.itemNames.join(", ")}.`,
      );
      return;
    }

    setLaunching(true);
    let monitorId: string;
    try {
      const monitor = await createTask({
        name: `${goal.name} monitor`,
        type: TASK_MONITOR_TYPE_KEY,
        parentTaskId: goal.id,
        sections: [
          {
            key: "summary",
            content: `Runs the tasks chosen from ${goal.name}.`,
            order: 0,
          },
          {
            key: "executionDefinition",
            content: setup.definition,
            order: 1,
          },
        ],
      });
      monitorId = monitor.id;
    } catch (cause) {
      const reason = getErrorMessage(
        cause,
        "The monitor could not be created.",
      );
      console.error("Goal monitor creation failed", {
        goalId: goal.id,
        reason,
      });
      fail(reason);
      setLaunching(false);
      return;
    }

    try {
      // The goal page finds its monitors only through this link, so the
      // monitor is not opened until it is saved.
      await relateMonitorToItem({
        organizationId,
        projectId,
        monitorId,
        targetNodeId: goal.id,
        reasoning: "The monitor was started from this goal's tracked work.",
      });
    } catch (cause) {
      const reason = getErrorMessage(
        cause,
        "The monitor could not be linked to this goal.",
      );
      console.error("Goal monitor was created but not linked to its goal", {
        goalId: goal.id,
        monitorId,
        reason,
      });
      fail(
        `The monitor was created, but it could not be linked to this goal. ${reason}`,
      );
      setLaunching(false);
      return;
    }

    const links = await Promise.allSettled(
      setup.taskIds.map((targetNodeId) =>
        relateMonitorToItem({
          organizationId,
          projectId,
          monitorId,
          targetNodeId,
          reasoning: "The monitor's selected work includes this item.",
        }),
      ),
    );
    setLaunching(false);
    const failedLinks = links.filter((link) => link.status === "rejected");
    if (failedLinks.length > 0) {
      const reason = getErrorMessage(
        failedLinks[0].reason,
        "The link could not be saved.",
      );
      console.error("Goal monitor was created but tasks were not linked", {
        goalId: goal.id,
        monitorId,
        failed: failedLinks.length,
        reason,
      });
      fail(
        `The monitor was created, but ${failedLinks.length} of its tasks could not be linked. ${reason}`,
        monitorId,
      );
      return;
    }

    onLaunched(monitorId);
  };

  return {
    launch,
    launching,
    error,
    clearError: () => setError(null),
    canLaunch:
      launchConfiguration !== null && !launching && !isTrackedWorkLoading,
    unavailableReason,
  };
}
