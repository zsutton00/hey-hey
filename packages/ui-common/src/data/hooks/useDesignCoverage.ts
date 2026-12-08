import { useEffect } from "react";
import { MOCKUP_TYPE_KEY } from "../../components/shared/visualArtifacts";
import { DIAGRAM_TASK_TYPE } from "../../constants/taskTypes";
import { log } from "../../utils/logger";
import type { FocalFeatures, FocalFeatureWorkItem } from "./useFocalFeatureIds";
import { useVisualArtifacts } from "./useVisualArtifacts";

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

/**
 * Whether a work item, or its nearest Feature, already has a Diagram and a
 * Mockup. A Feature checks only itself. Pass a null item to read nothing.
 */
export const useDesignCoverage = ({
  organizationId,
  projectId,
  workItem,
  focalFeatures,
}: {
  organizationId: string;
  projectId: string;
  workItem: (FocalFeatureWorkItem & { name: string }) | null;
  focalFeatures: FocalFeatures;
}): DesignCoverageRead => {
  const isFeature = workItem?.type === "FEATURE";
  const ancestryKnown = isFeature || focalFeatures.featureIds !== null;
  const feature = isFeature ? null : focalFeatures.nearestFeature;

  const own = useVisualArtifacts(
    organizationId,
    projectId,
    workItem?.id ?? "",
    workItem !== null,
  );
  const inherited = useVisualArtifacts(
    organizationId,
    projectId,
    feature?.id ?? "",
    workItem !== null && feature !== null,
  );

  const ancestryError = isFeature ? null : focalFeatures.error;
  const failure = workItem
    ? (own.error ?? inherited.error ?? ancestryError)
    : null;
  const failureMessage = failure
    ? failure instanceof Error
      ? failure.message
      : failure
    : null;
  const workItemId = workItem?.id;
  useEffect(() => {
    if (failureMessage === null) {
      return;
    }
    log.error("data_hooks", "Design coverage read failed", {
      workItemId,
      cause: failureMessage,
    });
  }, [failureMessage, workItemId]);

  if (failureMessage !== null) {
    return { status: "failed" };
  }
  if (
    !workItem ||
    !ancestryKnown ||
    own.status !== "ready" ||
    (feature && inherited.status !== "ready")
  ) {
    return { status: "loading" };
  }

  const sourceOf = (typeKey: string): DesignArtifactSource => {
    if (own.artifacts.some((artifact) => artifact.typeKey === typeKey)) {
      return isFeature
        ? { on: "feature", featureName: workItem.name }
        : { on: "item" };
    }
    if (
      feature &&
      inherited.artifacts.some((artifact) => artifact.typeKey === typeKey)
    ) {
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
