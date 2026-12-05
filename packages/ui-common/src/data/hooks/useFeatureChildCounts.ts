import { useEffect, useMemo } from "react";
import {
  GetFeatureChildCountsDocument,
  type GetFeatureChildCountsQuery,
} from "../../graphql/generated/graphql";
import { log } from "../../utils/logger";
import { useGraphQLRead } from "../graphql/useGraphQLRead";

const selectCounts = (data: GetFeatureChildCountsQuery) =>
  new Map(
    data.workItems.map((item) => [item.id, item.childCounts?.total ?? 0]),
  );

/** Total child work items of each Feature, of any type. */
export function useFeatureChildCounts(
  organizationId: string,
  projectId: string,
  featureIds: readonly string[],
) {
  const idsKey = [...featureIds].sort().join("|");
  const spec = useMemo(
    () => ({
      document: GetFeatureChildCountsDocument,
      scope: { organizationId, projectId },
      variables: { ids: idsKey ? idsKey.split("|") : [] },
      select: selectCounts,
    }),
    [organizationId, projectId, idsKey],
  );
  const enabled = !!organizationId && !!projectId && !!idsKey;
  const { data, error, isReady } = useGraphQLRead(spec, { enabled });

  useEffect(() => {
    if (error) {
      log.error("data_hooks", "Feature child count read failed", {
        projectId,
        cause: error.message,
      });
    }
  }, [error, projectId]);

  return { counts: data, error, isReady };
}
