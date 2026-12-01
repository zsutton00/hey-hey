import { queryOptions } from "@tanstack/react-query";
import { captureRequestOptions } from "../core/requestInitiator";
import { unifiedApiClient } from "../../clients/serviceClients";

export function testRunFreshnessOptions(
  organizationId: string,
  projectId: string,
  workItemId: string,
) {
  return queryOptions({
    queryKey: ["testRunFreshness", organizationId, projectId, workItemId],
    staleTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await unifiedApiClient.getTestRunFreshness(
        { organizationId, projectId, workItemId },
        { ...captureRequestOptions(), signal },
      );
      if (!response.data.data) {
        throw new Error("Missing Test freshness comparison");
      }
      return response.data.data;
    },
  });
}

export async function confirmTestComparison(
  organizationId: string,
  projectId: string,
  workItemId: string,
  revision: string,
) {
  await unifiedApiClient.confirmTestRunFreshness(
    {
      organizationId,
      projectId,
      workItemId,
      confirmTestRunFreshnessRequest: { revision },
    },
    captureRequestOptions(),
  );
}
