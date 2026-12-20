import {
  WorkItemTypeLifecycleStatus,
  WorkItemTypeRole,
  type WorkItemTypeListingDto,
} from "@hey-hey/contracts/api";
import { WORK_ITEM_TYPE_KEYS } from "../../types/workItemTypes";

export function selectProjectEvalType(
  summaries: readonly WorkItemTypeListingDto[],
  projectId: string,
  isReady: boolean,
): WorkItemTypeListingDto | undefined {
  if (!isReady) return undefined;
  return summaries.find(
    (summary) =>
      summary.projectId === projectId &&
      summary.status === WorkItemTypeLifecycleStatus.Active &&
      summary.definition.key === WORK_ITEM_TYPE_KEYS.Eval &&
      summary.definition.role === WorkItemTypeRole.Monitor,
  );
}
