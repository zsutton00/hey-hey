import type { ApolloClient } from "@apollo/client";
import {
  AgentEdgeEndpointEntityType,
  AgentEdgeType,
  TaskSortBy,
  TaskSortDir,
  WorkItemTypeMonitorItemSourceExpansionEnum,
  WorkStatus,
  type WorkItemTypeMonitorKind,
} from "../../api";
import { unifiedApiClient } from "../../clients/serviceClients";
import { fetchWorkItemList } from "../../data/collections/workItemLists";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import type { GraphQLProjectScope } from "../../data/graphql/client";
import { compareTestTreeOrder } from "../../utils/testItem";

/** The largest page the work-item list serves. */
const PAGE_SIZE = 500;

const readChildren = async (
  client: ApolloClient,
  scope: GraphQLProjectScope,
  parentTaskIds: string[],
): Promise<WorkItemResponseDto[]> => {
  const children: WorkItemResponseDto[] = [];
  for (let page = 1; ; page += 1) {
    const batch = await fetchWorkItemList(client, scope, {
      parentTaskIds,
      page,
      limit: PAGE_SIZE,
      sortBy: TaskSortBy.CreatedAt,
      sortDir: TaskSortDir.Asc,
    });
    children.push(...batch);
    if (batch.length < PAGE_SIZE) {
      return children;
    }
  }
};

/**
 * The nodes the chosen items stand for under the kind's item source, in the
 * order chosen and without repeats. A kind that takes leaf descendants runs a
 * suite as its leaves in tree order.
 */
export const expandMonitorItems = async ({
  client,
  scope,
  kind,
  itemIds,
  onChild,
}: {
  client: ApolloClient;
  scope: GraphQLProjectScope;
  kind: Pick<WorkItemTypeMonitorKind, "allowedNodeTypes" | "itemSource">;
  itemIds: readonly string[];
  onChild?: (child: WorkItemResponseDto) => void;
}): Promise<string[]> => {
  if (
    kind.itemSource?.expansion !==
    WorkItemTypeMonitorItemSourceExpansionEnum.LeafDescendants
  ) {
    return [...new Set(itemIds)];
  }

  const childrenByParent = new Map<string, WorkItemResponseDto[]>();
  const visited = new Set(itemIds);
  let parents = [...visited];
  while (parents.length > 0) {
    const children = (await readChildren(client, scope, parents)).filter(
      (child) =>
        kind.allowedNodeTypes.includes(child.type) &&
        child.status !== WorkStatus.Archived &&
        !visited.has(child.id),
    );
    for (const child of children) {
      onChild?.(child);
      const parentId = child.parentTaskId as string;
      childrenByParent.set(parentId, [
        ...(childrenByParent.get(parentId) ?? []),
        child,
      ]);
      visited.add(child.id);
    }
    parents = children.map((child) => child.id);
  }

  const leaves = (itemId: string): string[] => {
    const children = childrenByParent.get(itemId);
    if (!children) {
      return [itemId];
    }
    return [...children]
      .sort(compareTestTreeOrder)
      .flatMap((child) => leaves(child.id));
  };

  return [...new Set(itemIds.flatMap(leaves))];
};

/** Records that a monitor's selected work includes an item. */
export const relateMonitorToItem = async ({
  organizationId,
  projectId,
  monitorId,
  targetNodeId,
  reasoning,
  createdBySessionId = null,
}: {
  organizationId: string;
  projectId: string;
  monitorId: string;
  targetNodeId: string;
  reasoning: string;
  createdBySessionId?: string | null;
}): Promise<void> => {
  await unifiedApiClient.createAgentEdge({
    organizationId,
    projectId,
    request: {
      sourceNodeId: monitorId,
      sourceEntityType: AgentEdgeEndpointEntityType.Task,
      targetNodeId,
      targetEntityType: AgentEdgeEndpointEntityType.Task,
      type: AgentEdgeType.RelatedTo,
      reasoning,
      createdBySessionId,
    },
  });
};
