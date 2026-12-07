import { useEffect, useState } from "react";
import type {
  ProjectedWorkItemChangeSetResponse,
  WorkItemTypeDefinitionDto,
} from "../../api";
import { useWorkItemGraphDraft } from "../../data/hooks/useWorkItemGraphDraft";
import { WorkItemGraphEditor } from "../shared/WorkItemGraphEditor";
import {
  renderSequenceSavedElementsState,
  useSequenceSavedElements,
} from "../shared/WorkflowMentionInlineRenderer";

/** The shared graph editor owns typed node, section and relationship editing. */
export function ManualGraphResolutionEditor({
  graph,
  definition,
  childDefinition,
  organizationId,
  projectId,
  disabled,
  onChange,
}: {
  graph: ProjectedWorkItemChangeSetResponse;
  definition: WorkItemTypeDefinitionDto;
  childDefinition: WorkItemTypeDefinitionDto;
  organizationId: string;
  projectId: string;
  disabled: boolean;
  onChange: (graph: ProjectedWorkItemChangeSetResponse) => void;
}) {
  const [input] = useState(() => ({ ...graph, typeDefinition: definition }));
  const draft = useWorkItemGraphDraft(input);
  // The draft lives here, so an unavailable saved read never discards edits.
  const savedElements = useSequenceSavedElements(
    organizationId,
    projectId,
    draft.projected,
    undefined,
  );
  useEffect(() => {
    if (draft.isDirty) onChange(draft.projectedGraph);
  }, [draft.isDirty, draft.projectedGraph, onChange]);
  if (savedElements.status !== "ready") {
    return renderSequenceSavedElementsState(savedElements);
  }
  return (
    <WorkItemGraphEditor
      draft={draft}
      childTypeDefinition={childDefinition}
      organizationId={organizationId}
      projectId={projectId}
      participation={null}
      savedElements={savedElements.elements}
      disabled={disabled}
    />
  );
}
