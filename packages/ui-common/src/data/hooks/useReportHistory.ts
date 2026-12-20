import { useQueryClient, useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import type { ReportDto } from "../../api";
import {
  reportHistoryQueryOptions,
  type ReportsFilters,
} from "../collections/reports";
import { shouldRetryOnMount } from "../query/queryPolicy";
import { useCollectionQueryState } from "../query/useCollectionQueryState";
import type { CollectionQueryState } from "../query/useCollectionQueryState";

export interface UseReportHistoryReturn extends Pick<
  CollectionQueryState<unknown>,
  "isFetched" | "error" | "markStale"
> {
  /** Every report loaded so far, newest first. */
  reports: ReportDto[];
  hasOlder: boolean;
  isLoadingOlder: boolean;
  /** The last attempt to read an older page failed; loaded reports remain. */
  olderFailed: boolean;
  loadOlder: () => void;
}

/** Reports matching the filters, read newest first and paged on demand. */
export function useReportHistory(
  organizationId: string,
  filters: ReportsFilters & { limit: number },
): UseReportHistoryReturn {
  const queryClient = useQueryClient();
  const options = reportHistoryQueryOptions(organizationId, filters);
  const result = useInfiniteQuery({
    ...options,
    retryOnMount: shouldRetryOnMount(
      queryClient.getQueryState(options.queryKey),
    ),
    refetchOnMount: "always",
  });
  const state = useCollectionQueryState(result, options.queryKey, true);

  // A report recorded between two reads shifts the offsets, so a page can
  // repeat the last report of the page before it.
  const reports = useMemo(() => {
    const byId = new Map(
      result.data?.pages.flat().map((report) => [report.id, report]),
    );
    return [...byId.values()];
  }, [result.data]);

  const { fetchNextPage } = result;
  const loadOlder = useCallback(() => {
    void fetchNextPage({ cancelRefetch: false });
  }, [fetchNextPage]);

  return {
    reports,
    isFetched: state.isFetched,
    error: state.error,
    markStale: state.markStale,
    hasOlder: result.hasNextPage,
    isLoadingOlder: result.isFetchingNextPage,
    olderFailed: result.isFetchNextPageError,
    loadOlder,
  };
}
