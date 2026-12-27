import { useApolloClient } from "@apollo/client/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import {
  EntityType,
  type ContextRelatedEntityDto,
  type TaskResponseDto,
} from "../../api";
import { entityContextQueryOptions } from "../collections/entityContext";
import { fetchWorkItem } from "../collections/workItemLists";

export interface ItemForSessionStart {
  type: string;
  status: TaskResponseDto["status"];
  relatedEntities: readonly ContextRelatedEntityDto[];
}

/** Reads an item's current status and relationships at the moment a session is started. */
export function useReadItemForSessionStart(
  organizationId: string,
  projectId: string,
) {
  const apolloClient = useApolloClient();
  const queryClient = useQueryClient();

  return useCallback(
    async (itemId: string): Promise<ItemForSessionStart> => {
      const [item, context] = await Promise.all([
        fetchWorkItem(apolloClient, { organizationId, projectId }, itemId),
        queryClient.fetchQuery({
          ...entityContextQueryOptions({
            organizationId,
            projectId,
            entityType: EntityType.Task,
            entityId: itemId,
            includeRelatedEntities: true,
          }),
          staleTime: 0,
        }),
      ]);
      if (!context) {
        throw new Error("The item's relationships could not be read");
      }

      return {
        type: item.type,
        status: item.status,
        relatedEntities: context.relatedEntities ?? [],
      };
    },
    [apolloClient, queryClient, organizationId, projectId],
  );
}
