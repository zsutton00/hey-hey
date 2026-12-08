import { useCallback } from "react";
import type { ExternalRecordDto } from "../../api";
import {
  externalRecordKeys,
  externalRecordQueryOptions,
} from "../collections/externalRecords";
import type { CollectionHookOptions, DataHookReturn } from "../core/types";
import { useDataLayerQuery } from "../query/useDataLayerQuery";
import { useSettledFailureLog } from "../query/useSettledFailureLog";

export type UseExternalRecordOptions = CollectionHookOptions<ExternalRecordDto>;

/**
 * Reads one durable External Record envelope. No request is made until the
 * organization, project and record identity are all known.
 *
 * A refused or missing answer (401, 403, 404) hides the record from any
 * earlier read until a later read succeeds; other failures keep it.
 */
export function useExternalRecord(
  organizationId: string | undefined,
  projectId: string | undefined,
  externalRecordId: string | undefined,
  options: UseExternalRecordOptions = {},
): DataHookReturn<ExternalRecordDto> {
  const isScoped = !!organizationId && !!projectId && !!externalRecordId;
  const enabled = isScoped && options.enabled !== false;
  const org = organizationId ?? "__noop__";
  const project = projectId ?? "__noop__";
  const recordId = externalRecordId ?? "__noop__";

  const { result, state: query } = useDataLayerQuery(
    externalRecordQueryOptions(org, project, recordId),
    { ...options, enabled },
  );

  const queryKey = externalRecordKeys.detail(org, project, recordId);
  const read = result.data;
  const refusal = read?.kind === "refused" ? read : null;
  const record = read?.kind === "found" ? read.record : null;

  useSettledFailureLog({
    queryKey,
    error: refusal?.error ?? null,
    settledAs: "refusal",
    settledRevision: result.dataUpdatedAt,
    message: "External Record read refused",
    operation: "findOneExternalRecord.refused",
    scope: { organizationId, projectId, externalRecordId },
  });
  useSettledFailureLog({
    queryKey,
    error: result.error,
    settledAs: "error",
    settledRevision: result.errorUpdateCount,
    message: "External Record read failed",
    operation:
      result.data === undefined
        ? "findOneExternalRecord.firstLoad"
        : "findOneExternalRecord.refetch",
    scope: { organizationId, projectId, externalRecordId },
  });

  const refetchRead = query.refetch;
  const refetch = useCallback(async () => {
    if (!enabled) {
      return null;
    }
    try {
      const next = await refetchRead();
      return next?.kind === "found" ? next.record : null;
    } catch {
      // The settled failure is logged once by useSettledFailureLog.
      return null;
    }
  }, [enabled, refetchRead]);

  // A cached refusal hides the record for every observer, through later
  // temporary failures and in-flight retries, until a read succeeds.
  return {
    ...query,
    data: record,
    error: refusal ? (query.error ?? refusal.error) : query.error,
    isReady: refusal ? false : query.isReady,
    refetch,
  };
}
