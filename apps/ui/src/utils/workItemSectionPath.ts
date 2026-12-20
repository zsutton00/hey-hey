import { WORK_ITEM_TYPE_KEYS } from "../types/workItemTypes";

/** The full page for a work-item type, as its Explorer section opens it. */
export function getWorkItemSectionPath(
  typeKey: string,
  projectId: string,
): string {
  switch (typeKey) {
    case WORK_ITEM_TYPE_KEYS.Feature:
      return `/projects/${projectId}/features`;
    case WORK_ITEM_TYPE_KEYS.Goal:
      return `/projects/${projectId}/goals`;
    case "PLAN":
      return `/projects/${projectId}/plans`;
    default:
      return `/projects/${projectId}/collections/${typeKey}`;
  }
}
