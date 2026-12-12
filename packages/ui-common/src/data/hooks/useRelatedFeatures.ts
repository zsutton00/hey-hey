import { useMemo } from "react";
import {
  FeatureHierarchyEntryDtoDirectionEnum,
  type FeatureHierarchyEntryDto,
  type FeatureTag,
} from "../../api";
import {
  GetRelatedFeaturesDocument,
  type EdgeType,
  type GetRelatedFeaturesQuery,
} from "../../graphql/generated/graphql";
import { edgeTypeValue } from "../graphql/records";
import { useGraphQLRead } from "../graphql/useGraphQLRead";
import { useWebsocketSubscriptions } from "./useWebsocketSubscriptions";

/** The authored link types the Feature Tree draws between Features. */
const RELATED_FEATURE_LINK_TYPES: EdgeType[] = [
  "RelatedTo",
  "DependsOn",
  "DerivesFrom",
  "Supersedes",
  "Contradicts",
  "Evolves",
];

const NO_ENTRIES: FeatureHierarchyEntryDto[] = [];

/** One entry per link whose other end is a Feature the server returned. */
const selectRelatedFeatures = ({
  workItem,
}: GetRelatedFeaturesQuery): FeatureHierarchyEntryDto[] => {
  const features = new Map(
    (workItem.linkedItems?.items ?? []).map((item) => [item.id, item]),
  );

  return (workItem.edges ?? []).flatMap((edge) => {
    const outbound = edge.source.entityId === workItem.id;
    const otherId = outbound ? edge.target.entityId : edge.source.entityId;
    const feature = otherId === workItem.id ? undefined : features.get(otherId);
    if (!feature) {
      return [];
    }

    return {
      id: feature.id,
      name: feature.name,
      parentTaskId: feature.parentTaskId,
      ...(feature.tag ? { tag: feature.tag as FeatureTag } : {}),
      relationshipType: edgeTypeValue(
        edge.type,
      ) as FeatureHierarchyEntryDto["relationshipType"],
      direction: outbound
        ? FeatureHierarchyEntryDtoDirectionEnum.Outbound
        : FeatureHierarchyEntryDtoDirectionEnum.Inbound,
      reasoning: edge.reasoning,
    };
  });
};

/** The Features related to a Feature outside the structural tree. */
export function useRelatedFeatures(
  organizationId: string,
  projectId: string,
  featureId: string | undefined,
) {
  const spec = useMemo(
    () => ({
      document: GetRelatedFeaturesDocument,
      scope: { organizationId, projectId },
      variables: {
        id: featureId ?? "",
        linkTypes: RELATED_FEATURE_LINK_TYPES,
      },
      select: selectRelatedFeatures,
    }),
    [organizationId, projectId, featureId],
  );
  const enabled = !!organizationId && !!projectId && !!featureId;
  const { data, isLoading, isFetched, error } = useGraphQLRead(spec, {
    enabled,
  });
  useWebsocketSubscriptions(
    { projectIds: projectId ? [projectId] : [], initiativeIds: [] },
    { enabled },
  );

  return {
    entries: data ?? NO_ENTRIES,
    isLoading,
    isFetched,
    error: error?.message ?? null,
  };
}
