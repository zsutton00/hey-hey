import {
  TaskMonitorLaunchMethod,
  type TaskMonitorExecutionNodeLaunchConfiguration,
  type WorkItemTypeMonitorKind,
} from "../../api";
import { supportsFastMode } from "../AgentSession/capabilityCatalog";
import { buildDefaultSurfaceSelection } from "../AgentSession/surfaceSelectionMemory";

/**
 * The method a new node starts with: Quick when the kind allows it. None when
 * the kind fixes its agent mode.
 */
export const defaultLaunchMethod = (
  kind: WorkItemTypeMonitorKind,
): TaskMonitorLaunchMethod | undefined => {
  if (kind.fixedAgentMode !== undefined) {
    return undefined;
  }

  return kind.allowedLaunchMethods.includes(TaskMonitorLaunchMethod.Quick)
    ? TaskMonitorLaunchMethod.Quick
    : kind.allowedLaunchMethods[0];
};

/**
 * The runtime every new node starts with, limited to what the kind allows.
 * Null when the loaded runtime catalog offers nothing the kind can use.
 */
export const defaultLaunchConfiguration = (
  kind: WorkItemTypeMonitorKind,
): TaskMonitorExecutionNodeLaunchConfiguration | null => {
  const selection = buildDefaultSurfaceSelection(undefined, kind);
  if (!selection?.reasoningEffort) {
    return null;
  }

  const method = defaultLaunchMethod(kind);
  return {
    ...(method ? { method } : {}),
    provider: selection.provider,
    model: selection.model,
    reasoningEffort: selection.reasoningEffort,
    ...(supportsFastMode(selection.provider, selection.model)
      ? { fastMode: selection.fastMode ?? false }
      : {}),
  };
};
