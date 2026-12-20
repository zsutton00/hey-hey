import { useMemo } from "react";
import type { WorkItemTypeMonitorKind } from "../../api";
import { useWorkItems } from "../../data/hooks/useWorkItems";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

/** Consecutive nodes that sit under the same parent of a node type. */
export interface MonitorNodeGroup {
  /** Null for nodes that do not sit under such a parent. */
  suite: { id: string; name: string } | null;
  nodes: TaskMonitorProjectedNode[];
}

/**
 * Groups the nodes, in run order, by the suite each one sits in. A parent counts
 * as a suite when it is itself one of the kind's node types.
 */
export const useMonitorSuites = ({
  organizationId,
  projectId,
  kind,
  nodes,
}: {
  organizationId: string;
  projectId: string;
  kind: Pick<WorkItemTypeMonitorKind, "allowedNodeTypes">;
  nodes: readonly TaskMonitorProjectedNode[];
}): MonitorNodeGroup[] => {
  const parentIds = useMemo(
    () => [
      ...new Set(
        nodes.flatMap((node) =>
          node.task.kind === "loaded" && node.task.task.parentTaskId
            ? [node.task.task.parentTaskId]
            : [],
        ),
      ),
    ],
    [nodes],
  );
  const { workItems: parents } = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    { taskIds: parentIds, enabled: parentIds.length > 0 },
  );

  return useMemo(() => {
    const suites = new Map(
      parents
        .filter((parent) => kind.allowedNodeTypes.includes(parent.type))
        .map((parent) => [parent.id, { id: parent.id, name: parent.name }]),
    );
    const groups: MonitorNodeGroup[] = [];
    for (const node of nodes) {
      const parentId =
        node.task.kind === "loaded" ? node.task.task.parentTaskId : null;
      const suite = (parentId ? suites.get(parentId) : null) ?? null;
      const current = groups.at(-1);
      if (current && current.suite?.id === suite?.id) {
        current.nodes.push(node);
      } else {
        groups.push({ suite, nodes: [node] });
      }
    }
    return groups;
  }, [kind.allowedNodeTypes, nodes, parents]);
};
