import { useState, useMemo, useCallback, useEffect } from "react";
import { FEATURE_TASK_TYPE } from "../../constants/taskTypes";
import { selectLocalFeatureNeighborhood } from "../../components/Features/localFeatureNeighborhood";
import type { WorkItemResponseDto } from "../collections/workItems";
import { useFeatureHierarchy } from "./useFeatureHierarchy";
import { useFeatureChildCounts } from "./useFeatureChildCounts";
import { useWorkItems } from "./useWorkItems";

/** What a tree card shows of a Feature. */
export type FeatureTreeFeature = Pick<
  WorkItemResponseDto,
  "id" | "name" | "type" | "parentTaskId" | "tag" | "childCounts"
>;

export interface FeatureTreeNode {
  feature: FeatureTreeFeature;
  children: FeatureTreeNode[];
}

export interface UseFeatureTreeReturn {
  roots: FeatureTreeNode[];
  allFeatures: FeatureTreeFeature[];
  descendantsMap: Map<string, Set<string>>;
  isLoading: boolean;
  isFetched: boolean;
  isReady: boolean;
  error: Error | null;
  reparent: (featureId: string, newParentId: string | null) => Promise<void>;
  errorMap: Map<string, string>;
  clearError: (featureId: string) => void;
}

export interface LocalFeatureNeighborhoodContext {
  focusedFeatureId: string;
}

/** Upper bound on features fetched for the tree in a single page. */
const FEATURE_TREE_LIMIT = 500;

function buildTree(features: FeatureTreeFeature[]): FeatureTreeNode[] {
  const featureMap = new Map<string, FeatureTreeFeature>();
  const childrenMap = new Map<string, FeatureTreeFeature[]>();

  for (const f of features) {
    featureMap.set(f.id, f);
  }

  for (const f of features) {
    const parentId = f.parentTaskId;
    if (parentId && featureMap.has(parentId)) {
      const siblings = childrenMap.get(parentId) ?? [];
      siblings.push(f);
      childrenMap.set(parentId, siblings);
    }
  }

  function toTreeNode(feature: FeatureTreeFeature): FeatureTreeNode {
    const children = (childrenMap.get(feature.id) ?? []).map(toTreeNode);
    return { feature, children };
  }

  const roots = features.filter(
    (f) => !f.parentTaskId || !featureMap.has(f.parentTaskId),
  );

  return roots.map(toTreeNode);
}

/**
 * Builds the feature hierarchy for a project.
 *
 * Features are sourced from the shared work-item collection (`useWorkItems`
 * filtered to `"FEATURE"`) rather than a one-shot fetch. This keeps the
 * tree in sync automatically: creating a feature anywhere — via the New Feature
 * modal, the create-subfeature action, etc. — is reported by the server's
 * change event, which refreshes every shown work-item list, so the tree
 * renders the new feature without a remount (preserving the caller's
 * expand/collapse state).
 */
export function useFeatureTree(
  organizationId: string,
  projectId: string,
  suppliedTree?: UseFeatureTreeReturn,
  localNeighborhood?: LocalFeatureNeighborhoodContext,
): UseFeatureTreeReturn {
  const hierarchy = useFeatureHierarchy(
    organizationId,
    localNeighborhood ? projectId : "",
  );
  const localSelection = useMemo(
    () =>
      localNeighborhood
        ? selectLocalFeatureNeighborhood(
            localNeighborhood.focusedFeatureId,
            hierarchy.nodes,
          )
        : null,
    [localNeighborhood?.focusedFeatureId, hierarchy.nodes],
  );
  const localFeatureIds = localSelection?.featureIds;
  const { workItems, isLoading, isFetched, isReady, error, updateTask } =
    useWorkItems(organizationId, "task", projectId, undefined, {
      taskType: FEATURE_TASK_TYPE,
      taskIds: localFeatureIds,
      limit: localFeatureIds ? localFeatureIds.length : FEATURE_TREE_LIMIT,
      includeSectionKeys: localNeighborhood
        ? undefined
        : ["description", "requirements"],
      enabled:
        !localNeighborhood && !suppliedTree && !!organizationId && !!projectId,
    });

  const childCounts = useFeatureChildCounts(
    organizationId,
    projectId,
    localFeatureIds ?? [],
  );
  // A move is shown from the drop until the server's change event brings the
  // new parent in; it is a view overlay, never a write to the shared records.
  const [moves, setMoves] = useState(new Map<string, string | null>());
  const dropMove = useCallback(
    (featureId: string) =>
      setMoves((previous) => {
        if (!previous.has(featureId)) return previous;
        const next = new Map(previous);
        next.delete(featureId);
        return next;
      }),
    [],
  );
  useEffect(() => {
    setMoves((previous) => {
      const next = new Map(previous);
      for (const [id, parent] of previous) {
        const item = workItems.find((candidate) => candidate.id === id);
        if (!item || (item.parentTaskId ?? null) === parent) next.delete(id);
      }
      return next.size === previous.size ? previous : next;
    });
  }, [workItems]);
  const allFeatures = useMemo(
    (): FeatureTreeFeature[] =>
      localFeatureIds
        ? localFeatureIds.flatMap((id) => {
            const feature = hierarchy.nodes.get(id)?.feature;
            // A Feature the count read does not return is gone.
            const total = childCounts.counts?.get(id);
            return feature && total !== undefined
              ? [
                  {
                    ...feature,
                    parentTaskId: feature.parentTaskId ?? undefined,
                    childCounts: { total },
                  },
                ]
              : [];
          })
        : workItems.map((item) =>
            moves.has(item.id)
              ? { ...item, parentTaskId: moves.get(item.id) ?? undefined }
              : item,
          ),
    [localFeatureIds, childCounts.counts, hierarchy.nodes, workItems, moves],
  );
  const [errorMap, setErrorMap] = useState<Map<string, string>>(new Map());

  const roots = useMemo(() => buildTree(allFeatures), [allFeatures]);

  const descendantsMap = useMemo(() => {
    const map = new Map<string, Set<string>>();
    function walk(node: FeatureTreeNode): Set<string> {
      const desc = new Set<string>();
      for (const child of node.children) {
        desc.add(child.feature.id);
        for (const d of walk(child)) {
          desc.add(d);
        }
      }
      map.set(node.feature.id, desc);
      return desc;
    }
    for (const root of roots) {
      walk(root);
    }
    return map;
  }, [roots]);

  const clearError = useCallback((featureId: string) => {
    setErrorMap((prev) => {
      if (!prev.has(featureId)) return prev;
      const next = new Map(prev);
      next.delete(featureId);
      return next;
    });
  }, []);

  const reparent = useCallback(
    async (featureId: string, newParentId: string | null) => {
      const dragged = allFeatures.find((f) => f.id === featureId);
      if (!dragged) {
        throw new Error(`Feature ${featureId} not found`);
      }

      if (newParentId === featureId) {
        throw new Error("Cannot drop a feature onto itself");
      }

      if (newParentId && descendantsMap.get(featureId)?.has(newParentId)) {
        throw new Error("Cannot drop a feature into one of its descendants");
      }

      const currentParentId = dragged.parentTaskId ?? null;
      if (currentParentId === newParentId) {
        return;
      }

      setErrorMap((prev) => {
        if (!prev.has(featureId)) return prev;
        const next = new Map(prev);
        next.delete(featureId);
        return next;
      });

      setMoves((previous) => new Map(previous).set(featureId, newParentId));
      try {
        await updateTask(
          featureId,
          { parentTaskId: newParentId },
          // A staged change leaves the feature where it was.
          { onPendingProposal: () => dropMove(featureId) },
        );
      } catch (err) {
        dropMove(featureId);
        const message =
          err instanceof Error ? err.message : "Failed to move feature";
        setErrorMap((prev) => {
          const next = new Map(prev);
          next.set(featureId, message);
          return next;
        });
        throw err;
      }
    },
    [allFeatures, descendantsMap, updateTask, dropMove],
  );

  const localError = hierarchy.error ?? childCounts.error;
  const localReady =
    hierarchy.isReady && (localFeatureIds?.length === 0 || childCounts.isReady);
  return (
    suppliedTree ?? {
      roots,
      allFeatures,
      descendantsMap,
      isLoading: localNeighborhood ? !localReady && !localError : isLoading,
      isFetched: localNeighborhood ? localReady || !!localError : isFetched,
      isReady: localNeighborhood ? localReady && !localError : isReady,
      error: localNeighborhood ? localError : error,
      reparent,
      errorMap,
      clearError,
    }
  );
}
