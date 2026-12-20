import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  confirmTestComparison,
  testRunFreshnessOptions,
} from "../collections/testRunFreshness";

export function useTestRunFreshness() {
  const client = useQueryClient();
  return (organizationId: string, projectId: string, workItemId: string) =>
    client.fetchQuery(
      testRunFreshnessOptions(organizationId, projectId, workItemId),
    );
}

export function useLeafTestFreshness(
  organizationId: string,
  projectId: string,
  taskId: string,
) {
  return useQuery(testRunFreshnessOptions(organizationId, projectId, taskId));
}

export function useConfirmTestFreshness() {
  const client = useQueryClient();
  return async (
    organizationId: string,
    projectId: string,
    taskId: string,
    revision: string,
  ) => {
    try {
      await confirmTestComparison(organizationId, projectId, taskId, revision);
    } finally {
      await client.invalidateQueries({
        queryKey: testRunFreshnessOptions(organizationId, projectId, taskId)
          .queryKey,
      });
    }
  };
}

export function useSelectedTestComparisons(
  organizationId: string,
  projectId: string,
  ids: readonly string[],
) {
  return useQueries({
    queries: ids.map((id) =>
      testRunFreshnessOptions(organizationId, projectId, id),
    ),
  });
}
