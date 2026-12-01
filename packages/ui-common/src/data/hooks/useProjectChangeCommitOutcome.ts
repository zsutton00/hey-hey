import { queryOptions } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  ProjectChangeCommitOutcomeStatusEnum,
  type ReportsApiGetProjectChangeCommitOutcomeRequest,
} from "../../api";
import { unifiedApiClient } from "../../clients/serviceClients";
import { useDataLayerQuery } from "../query/useDataLayerQuery";
import { dataLayerQueryPolicy } from "../query/queryPolicy";

const POLL_INTERVAL_MS = 3000;

/**
 * The outcome of one commit request, re-read until it is no longer pending.
 * A failed read stops polling and is returned as `error`, so the caller can
 * say so and offer to read again instead of waiting forever.
 */
export function useProjectChangeCommitOutcome(
  params: ReportsApiGetProjectChangeCommitOutcomeRequest | null,
) {
  const options = useMemo(
    () =>
      queryOptions({
        ...dataLayerQueryPolicy,
        queryKey: ["reports", params?.organizationId, "commit-outcome", params],
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          if (!params) {
            throw new Error("A commit request is required.");
          }
          const response = await unifiedApiClient.getProjectChangeCommitOutcome(
            params,
            { signal },
          );
          return response.data.data;
        },
        refetchInterval: (query) => {
          if (query.state.status === "error") {
            return false;
          }
          const pending =
            query.state.data === undefined ||
            query.state.data.status ===
              ProjectChangeCommitOutcomeStatusEnum.Pending;
          return pending ? POLL_INTERVAL_MS : false;
        },
      }),
    [
      params?.organizationId,
      params?.projectId,
      params?.agentSessionId,
      params?.serviceId,
      params?.requestId,
    ],
  );
  const query = useDataLayerQuery(options, {
    enabled: params !== null,
    refetchOnMount: true,
  });
  return { ...query.state, outcome: query.result.data ?? null };
}
