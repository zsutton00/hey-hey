import {
  WorkItemTypeLifecycleStatus,
  type WorkItemTypeListingDto,
} from "@hey-hey/contracts/api";
import { useWorkItemTypes } from "@hey-hey/ui-common/data";
import { useMemo } from "react";
import { getWorkItemTypePluralDisplayName } from "../types/workItemTypes";

export interface ExplorerWorkItemSection {
  key: string;
  label: string;
  summary: WorkItemTypeListingDto;
}

export interface ExplorerSections {
  /** False until the work-item type registry has resolved. */
  isReady: boolean;
  isLoading: boolean;
  /** Registry-defined sections, in Explorer order. Empty until ready. */
  workItemSections: ExplorerWorkItemSection[];
  /** Every active type, whether or not it has a sidebar section. */
  activeTypes: ExplorerWorkItemSection[];
}

/**
 * The registry-defined sections the Explorer shows after Open Items, in the
 * Explorer's order and with its labels. The Explorer sidebar and the Search
 * modal tabs both read this so a newly configured type appears in both.
 */
export function useExplorerSections(
  organizationId: string,
  projectId: string | undefined,
  enabled = true,
): ExplorerSections {
  const { workItemTypes, isLoading, isReady } = useWorkItemTypes(
    organizationId,
    {
      projectId,
      status: WorkItemTypeLifecycleStatus.Active,
      enabled,
    },
  );

  const activeTypes = useMemo<ExplorerWorkItemSection[]>(
    () =>
      isReady
        ? workItemTypes
            .filter(
              (summary) =>
                summary.status === WorkItemTypeLifecycleStatus.Active,
            )
            .map((summary) => ({
              key: summary.definition.key,
              label:
                getWorkItemTypePluralDisplayName(summary.definition) ??
                summary.definition.name,
              summary,
            }))
        : [],
    [isReady, workItemTypes],
  );

  const workItemSections = useMemo(
    () =>
      activeTypes.filter(
        ({ summary }) =>
          summary.definition.capabilities?.showsInExplorerSidebar === true,
      ),
    [activeTypes],
  );

  return { isReady, isLoading, workItemSections, activeTypes };
}
