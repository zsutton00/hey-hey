import { useApolloClient } from "@apollo/client/react";
import { useMemo, useState } from "react";
import {
  TaskMonitorReviewMode,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorExecutionNodeLaunchConfiguration,
  type WorkItemTypeMonitorKind,
} from "../../api";
import { useWorkItems } from "../../data/hooks/useWorkItems";
import { useWorkItemTypeByKey } from "../../data/hooks/useWorkItemTypes";
import { getErrorMessage } from "../../utils/errorUtils";
import { supportsFastMode } from "../AgentSession/capabilityCatalog";
import { useMachineResolution } from "../AgentSession/runtime/coding/useMachineResolution";
import { buildDefaultSurfaceSelection } from "../AgentSession/surfaceSelectionMemory";
import { useRuntimeModelCatalog } from "../AgentSession/useRuntimeModelCatalog";
import { monitorWords } from "./monitorKindDisplay";
import { expandMonitorItems, relateMonitorToItem } from "./monitorItemSource";
import { TASK_MONITOR_TYPE_KEY } from "./useMonitorKind";

export interface MonitorStartItem {
  id: string;
  name: string;
  type: string;
}

/** The runtime every new node starts with, limited to what the kind allows. */
const defaultLaunchConfiguration = (
  kind: WorkItemTypeMonitorKind,
): TaskMonitorExecutionNodeLaunchConfiguration | null => {
  const selection = buildDefaultSurfaceSelection(undefined, kind);
  if (!selection?.reasoningEffort) {
    return null;
  }

  const [method] = kind.allowedLaunchMethods;
  return {
    ...(kind.fixedAgentMode === undefined && method ? { method } : {}),
    provider: selection.provider,
    model: selection.model,
    reasoningEffort: selection.reasoningEffort,
    ...(supportsFastMode(selection.provider, selection.model)
      ? { fastMode: selection.fastMode ?? false }
      : {}),
  };
};

/** Every declared monitor kind that takes this type of item as its source. */
export function useItemMonitorKinds(
  organizationId: string,
  projectId: string,
  itemType: string,
): WorkItemTypeMonitorKind[] {
  const { workItemTypeDefinition } = useWorkItemTypeByKey(
    organizationId,
    projectId,
    TASK_MONITOR_TYPE_KEY,
  );
  return (
    workItemTypeDefinition?.capabilities?.monitorKinds?.filter(
      (kind) =>
        kind.itemSource !== undefined &&
        kind.allowedNodeTypes.includes(itemType),
    ) ?? []
  );
}

export interface UseMonitorStartOptions {
  organizationId: string;
  projectId: string;
  /** The item the monitor starts from; it becomes the monitor's parent. */
  item: MonitorStartItem;
  /** The kind to start; while it is unknown nothing can start. */
  kind: WorkItemTypeMonitorKind | undefined;
  onCreated: (monitorId: string) => void;
}

/**
 * Creates a monitor of one kind from an item, with the item already chosen,
 * and links it to every node the item expands to.
 */
export function useMonitorStart({
  organizationId,
  projectId,
  item,
  kind,
  onCreated,
}: UseMonitorStartOptions) {
  const client = useApolloClient();
  const machine = useMachineResolution();
  const machineId = machine.selectedMachine?.machineId ?? null;
  const source = useMemo(
    () => (machineId ? { organizationId, projectId, machineId } : null),
    [organizationId, projectId, machineId],
  );
  const catalog = useRuntimeModelCatalog(source);
  const { createTask } = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    { enabled: false },
  );
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unlinkedMonitorId, setUnlinkedMonitorId] = useState<string | null>(
    null,
  );
  const launchConfiguration =
    kind && catalog.status === "ready"
      ? defaultLaunchConfiguration(kind)
      : null;
  const words = kind ? monitorWords(kind.display) : null;
  const noMachine = machine.isReady && !machineId;
  const noRuntime = catalog.status === "ready" && !launchConfiguration;

  const start = async (): Promise<void> => {
    if (!kind || !words || !launchConfiguration || creating) {
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const nodeIds = await expandMonitorItems({
        client,
        scope: { organizationId, projectId },
        kind,
        itemIds: [item.id],
      });
      const definition: TaskMonitorExecutionDefinition = {
        kind: kind.key,
        executionPlan: nodeIds.map((taskId) => ({
          taskId,
          dependsOnTaskIds: [],
          launchConfiguration,
        })),
        // The schema requires a Review mode; only coordinator kinds read it.
        launchPolicy: {
          terminalSupervision: { mode: TaskMonitorReviewMode.AgentDecides },
        },
        cursor: 0,
      };
      const monitor = await createTask({
        name: `${item.name} — ${words.item} monitor`,
        type: TASK_MONITOR_TYPE_KEY,
        parentTaskId: item.id,
        sections: [
          {
            key: "summary",
            content: `Runs the ${words.items} chosen from ${item.name}.`,
            order: 0,
          },
          { key: "executionDefinition", content: definition, order: 1 },
        ],
      });
      const links = await Promise.allSettled(
        // The chosen item is already the monitor's parent.
        nodeIds
          .filter((nodeId) => nodeId !== item.id)
          .map((targetNodeId) =>
            relateMonitorToItem({
              organizationId,
              projectId,
              monitorId: monitor.id,
              targetNodeId,
              reasoning: "The monitor's selected work includes this item.",
            }),
          ),
      );
      const failedLinks = links.filter((link) => link.status === "rejected");
      if (failedLinks.length > 0) {
        const reason = getErrorMessage(
          failedLinks[0].reason,
          "The link could not be saved.",
        );
        console.error("Monitor was created but items were not linked", {
          monitorId: monitor.id,
          kind: kind.key,
          failed: failedLinks.length,
          reason,
        });
        setUnlinkedMonitorId(monitor.id);
        setError(
          `The monitor was created, but ${failedLinks.length} of its ${words.items} could not be linked. ${reason}`,
        );
        return;
      }
      onCreated(monitor.id);
    } catch (cause) {
      const reason = getErrorMessage(
        cause,
        "The monitor could not be created.",
      );
      console.error("Monitor creation failed", {
        itemId: item.id,
        kind: kind.key,
        reason,
      });
      setError(reason);
    } finally {
      setCreating(false);
    }
  };

  /** Why the monitor cannot start now, or null when it can. */
  const unavailableReason: string | null = !words
    ? null
    : noMachine
      ? `Connect a machine to set up a ${words.item} monitor.`
      : catalog.status === "error"
        ? catalog.error
        : noRuntime
          ? `This machine has no runtime a ${words.item} monitor can use.`
          : null;

  return {
    start,
    creating,
    error,
    unlinkedMonitorId,
    canStart:
      launchConfiguration !== null && !creating && unlinkedMonitorId === null,
    unavailableReason,
    noMachine,
    noRuntime,
    catalog,
    words,
  };
}
