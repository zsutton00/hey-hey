import {
  hashKey,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import once from "lodash/once.js";
import sumBy from "lodash/sumBy.js";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ExternalRecordDto } from "../../api";
import {
  externalRecordKeys,
  externalRecordsQueryOptions,
  type ExternalRecordFilters,
  type ExternalRecordListPage,
} from "../collections/externalRecords";
import type {
  CollectionHookOptions,
  DataCollectionHookReturn,
} from "../core/types";
import { dataLayerQueryPolicy, shouldRetryOnMount } from "../query/queryPolicy";
import { useSettledFailureLog } from "../query/useSettledFailureLog";
import { useCollectionQueryState } from "../query/useCollectionQueryState";

export type UseExternalRecordsOptions =
  CollectionHookOptions<ExternalRecordDto>;

export interface UseExternalRecordsReturn extends DataCollectionHookReturn<ExternalRecordDto> {
  /**
   * The rows of `data`, one array per loaded page. A page keeps its array while
   * its rows are unchanged, so render from these: reading `data` copies every
   * loaded row into one list.
   */
  recordPages: ExternalRecordDto[][];
  /** Number of rows across `recordPages`. */
  recordCount: number;
  /**
   * True while `data` still holds the rows of an earlier search term and the
   * current one has not been read yet.
   */
  isShowingPreviousSearch: boolean;
  /** True only after a successful read that matched no records. */
  isEmpty: boolean;
  /** True when the server holds matches beyond the pages loaded so far. */
  hasMore: boolean;
  isFetchingNextPage: boolean;
  /** Failure of a later page; rows already loaded stay in `data`. */
  nextPageError: Error | null;
  /** Failure of a refresh over loaded rows; those rows stay in `data`. */
  refreshError: Error | null;
  /** Loads the next page under the same scope and filters. */
  fetchNextPage: () => void;
}

type RefusedPage = Extract<ExternalRecordListPage, { kind: "refused" }>;

const findRefusal = (pages: ExternalRecordListPage[]): RefusedPage | null =>
  pages.find((page): page is RefusedPage => page.kind === "refused") ?? null;

/** Each loaded page's own rows, or null when any page was refused or missing. */
const selectRecordPages = (
  pages: ExternalRecordListPage[],
): ExternalRecordDto[][] | null => {
  if (findRefusal(pages)) {
    return null;
  }
  return pages.flatMap((page) =>
    page.kind === "page" ? [page.page.records] : [],
  );
};

type ExternalRecordListKey = ReturnType<typeof externalRecordKeys.list>;

/** Identifies a list's scope and filters, ignoring its search text. */
const hashWithoutSearch = ([
  ,
  organizationId,
  projectId,
  ,
  filters,
]: ExternalRecordListKey): string =>
  hashKey(
    externalRecordKeys.list(organizationId, projectId, {
      ...filters,
      query: null,
    }),
  );

/** Whether a read left rows that are safe to keep on screen. */
const hasRows = (data: InfiniteData<ExternalRecordListPage>): boolean =>
  sumBy(selectRecordPages(data.pages), "length") > 0;

/**
 * Lists a project's External Records with server-applied discovery filters,
 * one cursor page at a time. No request is made until organization and
 * project are known. While a new search term loads, rows that were in `data`
 * just before the change stay there; a change of scope or filter never carries
 * rows over.
 */
export function useExternalRecords(
  organizationId: string | undefined,
  projectId: string | undefined,
  filters: ExternalRecordFilters = {},
  options: UseExternalRecordsOptions = {},
): UseExternalRecordsReturn {
  const org = organizationId ?? "__noop__";
  const project = projectId ?? "__noop__";
  const enabled = !!organizationId && !!projectId && options.enabled !== false;
  const queryKey = externalRecordKeys.list(org, project, filters);
  const client = useQueryClient();
  // Whether the last committed render had rows in `data`.
  const hadVisibleRows = useRef(false);

  const result = useInfiniteQuery({
    ...externalRecordsQueryOptions(org, project, filters),
    placeholderData: (previousData, previousQuery) => {
      const onlySearchChanged =
        previousQuery !== undefined &&
        hashWithoutSearch(previousQuery.queryKey) ===
          hashWithoutSearch(queryKey);

      // TanStack offers the last read that succeeded, which a failed search
      // may since have taken off screen.
      return onlySearchChanged &&
        hadVisibleRows.current &&
        previousData &&
        hasRows(previousData)
        ? previousData
        : undefined;
    },
    enabled,
    staleTime: options.staleTimeMs ?? dataLayerQueryPolicy.staleTime,
    retryOnMount: shouldRetryOnMount(
      enabled ? client.getQueryState(queryKey) : undefined,
      options.staleTimeMs,
    ),
    ...(options.refetchOnMount ? { refetchOnMount: "always" as const } : {}),
    ...(options.refetchOnWindowFocus
      ? { refetchOnWindowFocus: "always" as const }
      : {}),
  });
  const state = useCollectionQueryState(result, queryKey, enabled, options);

  const pages = result.data?.pages;
  const refusal = useMemo(() => (pages ? findRefusal(pages) : null), [pages]);
  const recordPages = useMemo(
    () => (pages ? (selectRecordPages(pages) ?? []) : []),
    [pages],
  );
  // Built only for a consumer that reads `data`.
  const flattenRecords = useMemo(
    () => once(() => recordPages.flat()),
    [recordPages],
  );

  useSettledFailureLog({
    queryKey,
    error: refusal?.error ?? null,
    settledAs: "refusal",
    settledRevision: result.dataUpdatedAt,
    message: "External Record list read refused",
    operation: "listExternalRecords.refused",
    scope: { organizationId, projectId },
  });
  useSettledFailureLog({
    queryKey,
    error: result.error,
    settledAs: "error",
    settledRevision: result.errorUpdateCount,
    message: "External Record list read failed",
    operation: result.isFetchNextPageError
      ? "listExternalRecords.nextPage"
      : result.data === undefined
        ? "listExternalRecords.firstLoad"
        : "listExternalRecords.refetch",
    scope: { organizationId, projectId },
  });

  const refetchRead = state.refetch;
  const refetch = useCallback(async () => {
    if (!enabled) {
      return null;
    }
    try {
      const next = await refetchRead();
      return next ? (selectRecordPages(next.pages)?.flat() ?? null) : null;
    } catch {
      // The settled failure is logged once by useSettledFailureLog.
      return null;
    }
  }, [enabled, refetchRead]);

  const { hasNextPage, isFetching, fetchNextPage: fetchNext } = result;
  const fetchNextPage = useCallback(() => {
    if (!enabled || !hasNextPage || isFetching) {
      return;
    }
    // A repeat call before the next render joins the request in flight. A
    // failed page settles into the query state and is logged there.
    void fetchNext({ cancelRefetch: false });
  }, [enabled, hasNextPage, isFetching, fetchNext]);

  // A refused or missing answer to any read is cached as the result, so it
  // hides everything loaded before it for every observer, through later
  // temporary failures and in-flight retries, until a read succeeds. Other
  // failures keep loaded rows usable; only a failed first read is a list error.
  const hasLoadedRows = pages !== undefined && refusal === null;
  const nextPageError =
    hasLoadedRows && result.isFetchNextPageError ? result.error : null;
  const refreshError =
    hasLoadedRows && !nextPageError && state.error ? state.error : null;
  const listError = hasLoadedRows
    ? null
    : refusal
      ? (result.error ?? refusal.error)
      : state.error;
  const isShowingPreviousSearch = result.isPlaceholderData;
  const isCurrentRead = hasLoadedRows && !isShowingPreviousSearch;
  const isReady = isCurrentRead ? true : refusal ? false : state.isReady;
  // A refused read leaves `recordPages` empty.
  const recordCount = sumBy(recordPages, "length");

  useEffect(() => {
    hadVisibleRows.current = recordCount > 0;
  });

  return {
    ...state,
    error: listError,
    isReady,
    get data() {
      return flattenRecords();
    },
    recordPages,
    recordCount,
    isShowingPreviousSearch,
    isEmpty: isReady && recordCount === 0,
    hasMore: hasLoadedRows && hasNextPage,
    isFetchingNextPage: result.isFetchingNextPage,
    nextPageError,
    refreshError,
    fetchNextPage,
    refetch,
  };
}
