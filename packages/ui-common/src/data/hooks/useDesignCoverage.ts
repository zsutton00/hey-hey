import { useEffect, useMemo } from "react";
import { AgentEdgeType } from "../../api";
import { MOCKUP_TYPE_KEY } from "../../components/shared/visualArtifacts";
import {
  DIAGRAM_TASK_TYPE,
  FEATURE_TASK_TYPE,
} from "../../constants/taskTypes";
import {
  GetDesignCoverageDocument,
  type DesignArtifactPresenceFragment,
  type GetDesignCoverageQuery,
} from "../../graphql/generated/graphql";
import { log } from "../../utils/logger";
import { edgeTypeName } from "../graphql/records";
import { useGraphQLRead } from "../graphql/useGraphQLRead";
import { VISUAL_EDGE_TYPES } from "./useVisualArtifacts";
import { useWebsocketSubscriptions } from "./useWebsocketSubscriptions";

/** Where an artifact type was found, or null when it is missing. */
export type DesignArtifactSource =
  { on: "item" } | { on: "feature"; featureName: string } | null;

export interface DesignCoverage {
  diagram: DesignArtifactSource;
  mockup: DesignArtifactSource;
}

export type DesignCoverageRead =
  | { status: "loading" }
  | { status: "failed" }
  | ({ status: "ready" } & DesignCoverage);

const ARTIFACT_TYPES = [MOCKUP_TYPE_KEY, DIAGRAM_TASK_TYPE];

// "Proposed together" links are added automatically, so an unrelated artifact
// could make an item look covered.
const COVERAGE_LINK_TYPES = VISUAL_EDGE_TYPES.filter(
  (type) => type !== AgentEdgeType.ProposedTogether,
).map(edgeTypeName);

const selectWorkItem = (data: GetDesignCoverageQuery) => data.workItem;

/** Whether the item has a direct child or linked item of this type. */
const hasArtifact = (
  item: DesignArtifactPresenceFragment,
  typeKey: string,
): boolean =>
  [...(item.children ?? []), ...(item.linkedItems?.items ?? [])].some(
    (artifact) => artifact.type === typeKey,
  );

/**
 * Whether a work item, or its nearest Feature, already has a Diagram and a
 * Mockup. A Feature checks only itself. Pass a null item to read nothing.
 */
export const useDesignCoverage = ({
  organizationId,
  projectId,
  workItem,
}: {
  organizationId: string;
  projectId: string;
  workItem: { id: string; type: string; name: string } | null;
}): DesignCoverageRead => {
  const workItemId = workItem?.id;
  const isFeature = workItem?.type === FEATURE_TASK_TYPE;
  const enabled = !!workItemId && !!organizationId && !!projectId;
  const spec = useMemo(
    () => ({
      document: GetDesignCoverageDocument,
      scope: { organizationId, projectId },
      variables: {
        id: workItemId ?? "",
        types: ARTIFACT_TYPES,
        linkTypes: COVERAGE_LINK_TYPES,
        includeNearestFeature: !isFeature,
      },
      select: selectWorkItem,
    }),
    [organizationId, projectId, workItemId, isFeature],
  );
  useWebsocketSubscriptions(
    { projectIds: [projectId], initiativeIds: [] },
    { enabled },
  );
  const { data, error, isReady, isFetching } = useGraphQLRead(spec, {
    enabled,
  });

  const missing = isReady && !data ? "Work item was not returned" : null;
  const failureMessage = error ? error.message : missing;
  useEffect(() => {
    if (failureMessage === null) {
      return;
    }
    log.error("data_hooks", "Design coverage read failed", {
      workItemId,
      cause: failureMessage,
    });
  }, [failureMessage, workItemId]);

  // A refetch retains the earlier answer, which may no longer be true.
  if (isFetching) {
    return { status: "loading" };
  }
  if (failureMessage !== null) {
    return { status: "failed" };
  }
  if (!workItem || !data) {
    return { status: "loading" };
  }

  const feature = data.nearestFeature ?? null;
  const sourceOf = (typeKey: string): DesignArtifactSource => {
    if (hasArtifact(data, typeKey)) {
      return isFeature
        ? { on: "feature", featureName: workItem.name }
        : { on: "item" };
    }
    if (feature && hasArtifact(feature, typeKey)) {
      return { on: "feature", featureName: feature.name };
    }
    return null;
  };

  return {
    status: "ready",
    diagram: sourceOf(DIAGRAM_TASK_TYPE),
    mockup: sourceOf(MOCKUP_TYPE_KEY),
  };
};
