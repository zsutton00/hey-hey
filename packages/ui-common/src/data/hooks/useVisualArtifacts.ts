import { AgentEdgeEndpointEntityType, AgentEdgeType } from "../../api";
import {
  isWorkflowFlowRelationship,
  MOCKUP_TYPE_KEY,
  selectVisualArtifacts,
  type VisualArtifact,
} from "../../components/shared/visualArtifacts";
import { DIAGRAM_TASK_TYPE } from "../../constants/taskTypes";
import { useWorkItems } from "./useWorkItems";

// Connected-item selection requires explicit labels. Match the visual selector's
// exclusion of workflow flow edges without fetching an entire entity context.
export const VISUAL_EDGE_TYPES = Object.values(AgentEdgeType).filter(
  (type) => !isWorkflowFlowRelationship(type),
);

export interface VisualArtifactsRead {
  status: "loading" | "failed" | "ready";
  /** Whatever has arrived so far; complete only when `status` is "ready". */
  artifacts: VisualArtifact[];
  error: Error | null;
}

/** One item's own Mockups and Diagrams: direct children, then edge-linked. */
export const useVisualArtifacts = (
  organizationId: string,
  projectId: string,
  itemId: string,
  enabled: boolean,
): VisualArtifactsRead => {
  const structuralOptions = {
    parentTaskId: itemId,
    includeEdges: false,
    enabled,
  };
  const connectedOptions = {
    relatedEntityId: itemId,
    relatedEntityType: AgentEdgeEndpointEntityType.Task,
    edgeTypes: VISUAL_EDGE_TYPES,
    includeEdges: false,
    enabled,
  };
  const mockups = useWorkItems(organizationId, "task", projectId, undefined, {
    ...structuralOptions,
    taskType: MOCKUP_TYPE_KEY,
  });
  const diagrams = useWorkItems(organizationId, "task", projectId, undefined, {
    ...structuralOptions,
    taskType: DIAGRAM_TASK_TYPE,
  });
  const linkedMockups = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    { ...connectedOptions, taskType: MOCKUP_TYPE_KEY },
  );
  const linkedDiagrams = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    { ...connectedOptions, taskType: DIAGRAM_TASK_TYPE },
  );

  if (!enabled) {
    return { status: "loading", artifacts: [], error: null };
  }

  const structural = [...mockups.workItems, ...diagrams.workItems].filter(
    (item) => item.parentTaskId === itemId,
  );
  // The connected endpoint selects direct graph neighbors before pagination;
  // it never traverses through children. Append them after the structural set
  // so the shared selector keeps structural names and removes duplicates.
  const artifacts = selectVisualArtifacts(
    [...structural, ...linkedMockups.workItems, ...linkedDiagrams.workItems],
    [],
  );

  const reads = [mockups, diagrams, linkedMockups, linkedDiagrams];
  const error = reads.find((read) => read.error)?.error ?? null;
  if (error) {
    return { status: "failed", artifacts, error };
  }
  const status = reads.every((read) => read.isFetched) ? "ready" : "loading";
  return { status, artifacts, error: null };
};
