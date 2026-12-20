import type {
  TaskMonitorExecutionNodeLaunchConfiguration,
  WorkItemTypeMonitorKind,
} from "../../api";
import { supportsFastMode } from "../AgentSession/capabilityCatalog";
import { buildDefaultSurfaceSelection } from "../AgentSession/surfaceSelectionMemory";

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

  const [method] = kind.allowedLaunchMethods;
  return {
    ...(kind.fixedAgentMode === undefined && method ? { method } : {}),
    provider: selection.provider,
    model: selection.model,
    reasoningEffort: selection.reasoningEffort,
    ...(supportsFastMode(selection.provider, selection.model)
      ? { fastMode: selection.fastMode ?? false }
      : {}),
  };
};
