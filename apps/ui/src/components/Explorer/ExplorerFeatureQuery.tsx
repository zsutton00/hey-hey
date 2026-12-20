import React, { useEffect, useMemo } from "react";
import { WorkStatus } from "@hey-hey/contracts/api";
import { useFeatureHierarchy } from "@hey-hey/ui-common/data";
import type { ExplorerWorkItemQueryProps } from "./ExplorerWorkItemQuery";

export const ExplorerFeatureQuery: React.FC<ExplorerWorkItemQueryProps> = ({
  organizationId,
  projectId,
  definition,
  enabled,
  onStateChange,
}) => {
  const hierarchy = useFeatureHierarchy(
    organizationId,
    enabled ? projectId : "",
  );
  const workItems = useMemo(
    () =>
      enabled
        ? hierarchy.roots.flatMap(({ feature, children }) =>
            feature.status === WorkStatus.Active
              ? [
                  {
                    ...feature,
                    status: feature.status,
                    parentTaskId: feature.parentTaskId ?? undefined,
                    hasFeatureChildren: children.length > 0,
                  },
                ]
              : [],
          )
        : [],
    [enabled, hierarchy.roots],
  );
  const { error } = hierarchy;
  const isLoading = enabled && !error && hierarchy.isLoading;
  useEffect(() => {
    onStateChange(definition.key, { workItems, isLoading, error });
  }, [definition.key, workItems, isLoading, error, onStateChange]);
  return null;
};
