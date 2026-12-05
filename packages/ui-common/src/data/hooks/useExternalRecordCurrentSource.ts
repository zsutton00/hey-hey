import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import {
  externalRecordCurrentSourceKeys,
  externalRecordCurrentSourceQueryOptions,
  type ExternalRecordCurrentSource,
} from "../collections/externalRecordCurrentSources";
import { shouldRetryOnMount } from "../query/queryPolicy";
import { useSettledFailureLog } from "../query/useSettledFailureLog";

export interface ExternalRecordCurrentSourceScope {
  organizationId: string | undefined;
  projectId: string | undefined;
  externalRecordId: string | undefined;
  /** Durable record revision; freshness context only. */
  revision: string | undefined;
}

export type ExternalRecordCurrentSourceStatus =
  "disabled" | "loading" | "success" | "error";

export interface UseExternalRecordCurrentSourceReturn {
  status: ExternalRecordCurrentSourceStatus;
  /** Current content, or null unless the latest read succeeded. */
  data: ExternalRecordCurrentSource | null;
  error: Error | null;
  /** When the shown content was received, epoch ms; null without content. */
  retrievedAt: number | null;
  /** True while any read (first load, retry or refetch) is in flight. */
  isFetching: boolean;
  /** Re-reads the source. Sends nothing while the scope is incomplete. */
  refetch: () => Promise<void>;
}

/**
 * Reads the provider's current content for one External Record on demand.
 * The content lives only in this query; it is never written to the durable
 * record collection.
 *
 * A failed read, including a refetch after content was shown, hides that
 * earlier content until a later read succeeds, so stale provider content is
 * never presented as current.
 */
export function useExternalRecordCurrentSource(
  scope: ExternalRecordCurrentSourceScope,
  options: { enabled?: boolean } = {},
): UseExternalRecordCurrentSourceReturn {
  const { organizationId, projectId, externalRecordId, revision } = scope;
  const enabled =
    !!organizationId &&
    !!projectId &&
    !!externalRecordId &&
    !!revision &&
    options.enabled !== false;
  const org = organizationId ?? "__noop__";
  const project = projectId ?? "__noop__";
  const recordId = externalRecordId ?? "__noop__";
  const recordRevision = revision ?? "__noop__";
  const queryKey = externalRecordCurrentSourceKeys.detail(
    org,
    project,
    recordId,
    recordRevision,
  );
  const client = useQueryClient();

  const result = useQuery({
    ...externalRecordCurrentSourceQueryOptions(
      org,
      project,
      recordId,
      recordRevision,
    ),
    enabled,
    retryOnMount: shouldRetryOnMount(
      enabled ? client.getQueryState(queryKey) : undefined,
    ),
  });

  useSettledFailureLog({
    queryKey,
    error: enabled ? result.error : null,
    settledAs: "error",
    settledRevision: result.errorUpdateCount,
    message: "External Record current source read failed",
    operation:
      result.data === undefined
        ? "getExternalRecordCurrentSource.firstLoad"
        : "getExternalRecordCurrentSource.refetch",
    scope: { organizationId, projectId, externalRecordId, revision },
  });

  const { refetch: refetchRead } = result;
  const refetch = useCallback(async () => {
    if (!enabled) {
      return;
    }
    // A failed read settles into the query state and is logged once there.
    await refetchRead();
  }, [enabled, refetchRead]);

  if (!enabled) {
    return {
      status: "disabled",
      data: null,
      error: null,
      retrievedAt: null,
      isFetching: false,
      refetch,
    };
  }

  // `isError` stays true through a retry until a read succeeds.
  if (result.isError) {
    return {
      status: "error",
      data: null,
      error: result.error,
      retrievedAt: null,
      isFetching: result.isFetching,
      refetch,
    };
  }

  if (result.data === undefined) {
    return {
      status: "loading",
      data: null,
      error: null,
      retrievedAt: null,
      isFetching: true,
      refetch,
    };
  }

  return {
    status: "success",
    data: result.data,
    error: null,
    retrievedAt: result.dataUpdatedAt,
    isFetching: result.isFetching,
    refetch,
  };
}
