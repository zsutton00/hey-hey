import sortBy from "lodash/sortBy.js";
import { useMemo } from "react";
import { EntityType } from "../../api";
import { useFeatureLookup } from "./useFeatureHierarchy";
import { useFullEntityContext } from "./useFullEntityContext";

export interface FocalFeatureWorkItem {
  id: string;
  type: string;
  parentTaskId?: string | null;
}

export interface FocalFeatures {
  /**
   * The Features the item sits under, itself included when it is a Feature.
   * Agent Modes limited to Features are offered only when one of these matches.
   * Null while the ancestry is still unknown.
   */
  featureIds: ReadonlySet<string> | null;
  /** The closest Feature above the item; null when none or still unknown. */
  nearestFeature: { id: string; name: string } | null;
  /** Why the ancestry could not be read. */
  error: string | null;
}
export const useFocalFeatureIds = ({
  organizationId,
  projectId,
  workItem,
}: {
  organizationId: string;
  projectId: string;
  workItem: FocalFeatureWorkItem | null;
}): FocalFeatures => {
  const featureLookup = useFeatureLookup(organizationId, projectId);
  const cachedAncestry =
    workItem && featureLookup.isReady
      ? featureLookup.resolveAncestry(workItem.parentTaskId ?? null)
      : null;
  // The entity-context read is only the fallback for ancestry the cached
  // hierarchy cannot resolve (non-feature parents or features newer than it).
  const needsContextFallback =
    Boolean(workItem?.id) &&
    !featureLookup.isLoading &&
    !cachedAncestry?.complete;
  const taskContext = useFullEntityContext({
    organizationId,
    projectId,
    entityType: EntityType.Task,
    entityId: workItem?.id ?? "",
    enabled: needsContextFallback,
    includeRelatedEntities: false,
    includeFeatureHierarchy: true,
    includeProposals: false,
    includeAvailableMcpTools: false,
  });
  const cachedAncestorKey = cachedAncestry?.complete
    ? cachedAncestry.ancestors.map((ancestor) => ancestor.id).join(",")
    : null;
  const cachedNearest = cachedAncestry?.complete
    ? cachedAncestry.ancestors.at(-1)
    : undefined;
  const cachedNearestId = cachedNearest?.id;
  const cachedNearestName = cachedNearest?.name;
  const error = needsContextFallback ? taskContext.error : null;
  return useMemo(() => {
    const unknown = { featureIds: null, nearestFeature: null, error };
    if (!workItem) return unknown;
    const ids = new Set<string>();
    if (workItem.type === "FEATURE") ids.add(workItem.id);
    if (cachedAncestorKey !== null) {
      for (const id of cachedAncestorKey.split(",")) if (id) ids.add(id);
      const nearestFeature =
        cachedNearestId && cachedNearestName !== undefined
          ? { id: cachedNearestId, name: cachedNearestName }
          : null;
      return { featureIds: ids, nearestFeature, error };
    }
    if (!needsContextFallback || !taskContext.data) return unknown;
    const ancestors = (taskContext.data.featureHierarchy ?? []).filter(
      (entry) =>
        entry.relationshipType === "structural" &&
        entry.relationship === "ancestor",
    );
    for (const entry of ancestors) ids.add(entry.id);
    // Distance counts hops from the item, so the nearest Feature is smallest.
    const [closest] = sortBy(ancestors, (entry) => entry.distance);
    const nearestFeature = closest
      ? { id: closest.id, name: closest.name }
      : null;
    return { featureIds: ids, nearestFeature, error };
  }, [
    cachedAncestorKey,
    cachedNearestId,
    cachedNearestName,
    error,
    needsContextFallback,
    taskContext.data,
    workItem,
  ]);
};
