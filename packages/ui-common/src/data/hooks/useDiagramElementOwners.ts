import { useApolloClient } from "@apollo/client/react";
import { useQuery } from "@tanstack/react-query";
import { logger } from "../../utils/logger";
import { fetchWorkItemList } from "../collections/workItemLists";
import type { WorkItemResponseDto } from "../collections/workItems";

const DIAGRAM_ELEMENT_TYPE_KEY = "DIAGRAM_ELEMENT";
// GET tasks accepts at most 200 distinct taskIds per request.
const TASK_IDS_LIMIT = 200;
const NO_OWNERS: ReadonlyMap<string, DiagramElementOwner> = new Map();

/** The Diagram a Diagram Element belongs to. */
export interface DiagramElementOwner {
  id: string;
  name: string;
}

/**
 * The owning Diagram of each listed item that is a Diagram Element, by element
 * id. Other items, and everything while the read is pending or has failed, are
 * absent.
 */
export function useDiagramElementOwners(
  organizationId: string,
  projectId: string,
  itemIds: readonly string[],
): ReadonlyMap<string, DiagramElementOwner> {
  const client = useApolloClient();
  const ids = [...new Set(itemIds)].sort();

  const listItems = async (taskIds: string[]) => {
    const items: WorkItemResponseDto[] = [];
    for (let start = 0; start < taskIds.length; start += TASK_IDS_LIMIT) {
      const batch = taskIds.slice(start, start + TASK_IDS_LIMIT);
      items.push(
        ...(await fetchWorkItemList(
          client,
          { organizationId, projectId },
          { taskIds: batch, limit: batch.length },
        )),
      );
    }
    return items;
  };

  const { data } = useQuery({
    queryKey: ["diagramElementOwners", organizationId, projectId, ids],
    enabled: ids.length > 0,
    queryFn: async () => {
      try {
        const diagramIdByElement = new Map(
          (await listItems(ids)).flatMap((item) =>
            item.type === DIAGRAM_ELEMENT_TYPE_KEY && item.parentTaskId
              ? [[item.id, item.parentTaskId] as const]
              : [],
          ),
        );
        const diagrams = new Map(
          (await listItems([...new Set(diagramIdByElement.values())])).map(
            ({ id, name }) => [id, { id, name }] as const,
          ),
        );
        return new Map(
          [...diagramIdByElement].flatMap(([elementId, diagramId]) => {
            const diagram = diagrams.get(diagramId);
            return diagram ? [[elementId, diagram] as const] : [];
          }),
        );
      } catch (error) {
        logger.warn("data_hooks", "diagram_element_owners.unreadable", {
          projectId,
          reason: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    },
  });

  return data ?? NO_OWNERS;
}
