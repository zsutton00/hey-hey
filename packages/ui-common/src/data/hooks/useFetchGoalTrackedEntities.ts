import { useApolloClient } from "@apollo/client/react";
import { useCallback } from "react";
import { fetchGoalTrackedEntities } from "../collections/workItemLists";

/** Reads a Goal's tracked work when an action needs it, not while a view is open. */
export function useFetchGoalTrackedEntities(
  organizationId: string,
  projectId: string,
) {
  const client = useApolloClient();

  return useCallback(
    (goalId: string) =>
      fetchGoalTrackedEntities(client, { organizationId, projectId }, goalId),
    [client, organizationId, projectId],
  );
}
