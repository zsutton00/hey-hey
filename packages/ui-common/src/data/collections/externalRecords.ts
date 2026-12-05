import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import {
  ExternalRecordRetrievalErrorDtoMessageEnum,
  type ExternalRecordDto,
  type ExternalRecordListResponseDto,
  type ExternalRecordProvider,
  type ExternalRecordRetrievalErrorDto,
  type ExternalRecordType,
} from "../../api";
import { unifiedApiClient } from "../../clients/serviceClients";
import { captureRequestOptions } from "../core/requestInitiator";
import { dataLayerQueryPolicy } from "../query/queryPolicy";
import { isRefusedOrMissing } from "../query/requestFailure";

/** Server-applied discovery filters for the project External Record list. */
export interface ExternalRecordFilters {
  provider?: ExternalRecordProvider | null;
  recordType?: ExternalRecordType | null;
  /** Inclusive lower bound on observed time, ISO date-time. */
  startDate?: string | null;
  /** Inclusive upper bound on observed time, ISO date-time. */
  endDate?: string | null;
  /** Discovery text matched against display label and external identity. */
  query?: string | null;
}

export interface NormalizedExternalRecordFilters {
  provider: ExternalRecordProvider | null;
  recordType: ExternalRecordType | null;
  startDate: string | null;
  endDate: string | null;
  query: string | null;
}

const blankToNull = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
};

/**
 * Collapses equivalent filter sets (missing, empty, whitespace-only) into one
 * shape so they share a query key and a request.
 */
export const normalizeExternalRecordFilters = (
  filters: ExternalRecordFilters = {},
): NormalizedExternalRecordFilters => ({
  provider: filters.provider ?? null,
  recordType: filters.recordType ?? null,
  startDate: blankToNull(filters.startDate),
  endDate: blankToNull(filters.endDate),
  query: blankToNull(filters.query),
});

export const externalRecordKeys = {
  root: () => ["externalRecords"] as const,
  project: (organizationId: string, projectId: string) =>
    ["externalRecords", organizationId, projectId] as const,
  lists: (organizationId: string, projectId: string) =>
    [...externalRecordKeys.project(organizationId, projectId), "list"] as const,
  list: (
    organizationId: string,
    projectId: string,
    filters: ExternalRecordFilters = {},
  ) =>
    [
      ...externalRecordKeys.lists(organizationId, projectId),
      normalizeExternalRecordFilters(filters),
    ] as const,
  detail: (
    organizationId: string,
    projectId: string,
    externalRecordId: string,
  ) =>
    [
      ...externalRecordKeys.project(organizationId, projectId),
      "detail",
      externalRecordId,
    ] as const,
};

/**
 * True when the server answered a record read with the shared retrieval error:
 * the record exists but cannot be read, so retrying will not help.
 */
export function isExternalRecordRetrievalError(error: unknown): boolean {
  return (
    isAxiosError<ExternalRecordRetrievalErrorDto>(error) &&
    error.response?.data?.message ===
      ExternalRecordRetrievalErrorDtoMessageEnum.WeEncounteredAnErrorRetrievingTheDataForThisExternalRecord
  );
}

/** Upper bound the contract allows for one page. */
export const EXTERNAL_RECORD_LIST_LIMIT = 100;

/**
 * What one read settled to. A refused or missing answer (401, 403, 404) is
 * cached as the result itself, so it replaces any earlier content for every
 * observer and survives later temporary failures until a read succeeds.
 */
export type ExternalRecordRead =
  | { kind: "found"; record: ExternalRecordDto }
  | { kind: "refused"; error: Error };

export type ExternalRecordListPage =
  | { kind: "page"; page: ExternalRecordListResponseDto }
  | { kind: "refused"; error: Error };

/** Runs a read, settling refusals as results and rethrowing other failures. */
async function settleRefusal<T, R>(
  read: () => Promise<T>,
  found: (value: T) => R,
  refused: (error: Error) => R,
): Promise<R> {
  try {
    return found(await read());
  } catch (error) {
    if (error instanceof Error && isRefusedOrMissing(error)) {
      return refused(error);
    }
    throw error;
  }
}

export const externalRecordQueryOptions = (
  organizationId: string,
  projectId: string,
  externalRecordId: string,
) =>
  queryOptions({
    ...dataLayerQueryPolicy,
    queryKey: externalRecordKeys.detail(
      organizationId,
      projectId,
      externalRecordId,
    ),
    queryFn: (): Promise<ExternalRecordRead> =>
      settleRefusal(
        async () =>
          (
            await unifiedApiClient.findOneExternalRecord(
              { organizationId, projectId, externalRecordId },
              captureRequestOptions(),
            )
          ).data.data,
        (record): ExternalRecordRead => ({ kind: "found", record }),
        (error): ExternalRecordRead => ({ kind: "refused", error }),
      ),
  });

/**
 * Pages through a project's External Records with the server continuation
 * cursor. Every page shares one key, so changing filters starts from page one.
 * A refused page ends the chain and hides every page loaded before it.
 */
export const externalRecordsQueryOptions = (
  organizationId: string,
  projectId: string,
  filters: ExternalRecordFilters = {},
) => {
  const normalized = normalizeExternalRecordFilters(filters);

  return infiniteQueryOptions({
    ...dataLayerQueryPolicy,
    queryKey: externalRecordKeys.list(organizationId, projectId, normalized),
    initialPageParam: null as string | null,
    getNextPageParam: (last: ExternalRecordListPage) =>
      last.kind === "page" ? (last.page.nextCursor ?? undefined) : undefined,
    queryFn: ({ pageParam }): Promise<ExternalRecordListPage> =>
      settleRefusal(
        async () =>
          (
            await unifiedApiClient.listExternalRecords(
              {
                organizationId,
                projectId,
                provider: normalized.provider ?? undefined,
                recordType: normalized.recordType ?? undefined,
                startDate: normalized.startDate ?? undefined,
                endDate: normalized.endDate ?? undefined,
                query: normalized.query ?? undefined,
                cursor: pageParam ?? undefined,
                limit: EXTERNAL_RECORD_LIST_LIMIT,
              },
              captureRequestOptions(),
            )
          ).data.data,
        (page): ExternalRecordListPage => ({ kind: "page", page }),
        (error): ExternalRecordListPage => ({ kind: "refused", error }),
      ),
  });
};
