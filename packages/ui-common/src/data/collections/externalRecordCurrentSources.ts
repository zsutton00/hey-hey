import { queryOptions } from "@tanstack/react-query";
import type { GitHubPullRequestCurrentSource } from "../../api";
import { unifiedApiClient } from "../../clients/serviceClients";
import { captureRequestOptions } from "../core/requestInitiator";
import { dataLayerQueryPolicy } from "../query/queryPolicy";

/** Current provider content for one External Record, read live and never stored. */
export type ExternalRecordCurrentSource = GitHubPullRequestCurrentSource;

/**
 * Kept under its own root, apart from `externalRecordKeys`, so current
 * provider content never lands in (or is invalidated with) the durable record
 * collection. The record revision is only freshness context: a new revision
 * reads the source again.
 */
export const externalRecordCurrentSourceKeys = {
  root: () => ["externalRecordCurrentSources"] as const,
  detail: (
    organizationId: string,
    projectId: string,
    externalRecordId: string,
    revision: string,
  ) =>
    [
      "externalRecordCurrentSources",
      organizationId,
      projectId,
      externalRecordId,
      revision,
    ] as const,
};

export const externalRecordCurrentSourceQueryOptions = (
  organizationId: string,
  projectId: string,
  externalRecordId: string,
  revision: string,
) =>
  queryOptions({
    ...dataLayerQueryPolicy,
    queryKey: externalRecordCurrentSourceKeys.detail(
      organizationId,
      projectId,
      externalRecordId,
      revision,
    ),
    queryFn: async (): Promise<ExternalRecordCurrentSource> =>
      (
        await unifiedApiClient.getExternalRecordCurrentSource(
          { organizationId, projectId, externalRecordId },
          captureRequestOptions(),
        )
      ).data.data,
  });
