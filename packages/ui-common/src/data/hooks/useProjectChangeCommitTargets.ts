import { queryOptions } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ReportsApiListProjectChangeCommitTargetsRequest } from "../../api";
import { unifiedApiClient } from "../../clients/serviceClients";
import { useDataLayerQuery } from "../query/useDataLayerQuery";
import { dataLayerQueryPolicy } from "../query/queryPolicy";

/**
 * The sessions and Services a bulk commit of the filtered Changes list would
 * commit, across every page of the list.
 */
export function useProjectChangeCommitTargets(
  params: ReportsApiListProjectChangeCommitTargetsRequest,
) {
  const options = useMemo(
    () =>
      queryOptions({
        ...dataLayerQueryPolicy,
        queryKey: ["reports", params.organizationId, "commit-targets", params],
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          const response =
            await unifiedApiClient.listProjectChangeCommitTargets(params, {
              signal,
            });
          return response.data.data;
        },
      }),
    [
      params.organizationId,
      params.projectId,
      params.agentSessionId,
      params.serviceId,
      params.taskId,
      params.featureId,
      params.committed,
      params.placeKey,
    ],
  );
  const query = useDataLayerQuery(options, {
    enabled: !!params.organizationId && !!params.projectId,
    refetchOnMount: true,
  });
  return {
    ...query.state,
    targets: query.result.data?.targets ?? null,
    hasMore: query.result.data?.hasMore ?? false,
    refetch: query.result.refetch,
  };
}
