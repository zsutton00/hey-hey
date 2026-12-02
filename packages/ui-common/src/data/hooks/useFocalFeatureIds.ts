import { useMemo } from "react";
import { EntityType } from "../../api";
import { useFeatureLookup } from "./useFeatureHierarchy";
import { useFullEntityContext } from "./useFullEntityContext";

export interface FocalFeatureWorkItem {
  id: string;
  type: string;
  parentTaskId?: string | null;
}

/**
 * The Features a work item sits under, itself included when it is a Feature.
 * Agent Modes limited to Features are offered only when one of these matches.
 * Returns null while the ancestry is still unknown.
 */
export const useFocalFeatureIds = ({
  organizationId,
  projectId,
  workItem,
}: {
  organizationId: string;
  projectId: string;
  workItem: FocalFeatureWorkItem | null;
}): ReadonlySet<string> | null => {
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
  return useMemo(() => {
    if (!workItem) return null;
    const ids = new Set<string>();
    if (workItem.type === "FEATURE") ids.add(workItem.id);
    if (cachedAncestorKey !== null) {
      for (const id of cachedAncestorKey.split(",")) if (id) ids.add(id);
      return ids;
    }
    if (!needsContextFallback || !taskContext.data) return null;
    for (const entry of taskContext.data.featureHierarchy ?? []) {
      if (
        entry.relationshipType === "structural" &&
        entry.relationship === "ancestor"
      ) {
        ids.add(entry.id);
      }
    }
    return ids;
  }, [cachedAncestorKey, needsContextFallback, taskContext.data, workItem]);
};
