import { queryOptions } from "@tanstack/react-query";
import { useMemo } from "react";
import { ProjectChangeCommitRequestStatusEnum } from "../../api";
import { unifiedApiClient } from "../../clients/serviceClients";
import { useDataLayerQuery } from "../query/useDataLayerQuery";
import {
  dataLayerQueryPolicy,
  isClientErrorResponse,
} from "../query/queryPolicy";

const POLL_INTERVAL_MS = 3000;

/**
 * The caller's recent Changes page commit requests, or only the one named by
 * `requestId`, re-read while any is still running. A failed read is returned
 * as `error`; polling carries on through transient failures and stops on a
 * 4xx answer.
 */
export function useProjectChangeCommitRequests(params: {
  organizationId: string;
  projectId: string;
  enabled: boolean;
  requestId?: string;
}) {
  const { organizationId, projectId, enabled, requestId } = params;
  const options = useMemo(
    () =>
      queryOptions({
        ...dataLayerQueryPolicy,
        queryKey: [
          "reports",
          organizationId,
          "commit-requests",
          projectId,
          requestId ?? null,
        ],
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          const response =
            await unifiedApiClient.listProjectChangeCommitRequests(
              { organizationId, projectId, requestId },
              { signal },
            );
          return response.data.data;
        },
        refetchInterval: (query) => {
          // The cached list may predate a request just started, so a failed
          // read cannot tell whether anything is still running.
          if (query.state.status === "error") {
            return isClientErrorResponse(query.state.error)
              ? false
              : POLL_INTERVAL_MS;
          }
          const running = query.state.data?.requests.some(
            (request) =>
              request.status === ProjectChangeCommitRequestStatusEnum.Running,
          );
          return running ? POLL_INTERVAL_MS : false;
        },
      }),
    [organizationId, projectId, requestId],
  );
  const query = useDataLayerQuery(options, {
    enabled: enabled && !!organizationId && !!projectId,
    refetchOnMount: true,
  });
  return {
    ...query.state,
    requests: query.result.data?.requests ?? null,
    // Polling clears `error` while a read that never succeeded runs again.
    readFailed:
      query.result.isError ||
      (!query.result.data && query.result.errorUpdateCount > 0),
    // True while the mount refresh runs, when `requests` may still be cached.
    isFetching: query.result.isFetching,
    refetch: query.result.refetch,
  };
}
