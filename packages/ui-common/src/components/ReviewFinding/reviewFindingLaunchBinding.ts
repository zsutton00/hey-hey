import {
  AgentSessionConfigV2TypeEnum,
  AgentSessionConfigV2VersionEnum,
  AgentSessionType,
  EntityType,
  WorkflowName,
  type AgentSessionConfigV2,
  type AgentSessionDto,
} from "../../api";
import { getHandlerDispatch } from "../../agents/coordination/sessionMethodRegistry";
import { supportsFastMode } from "../AgentSession/capabilityCatalog";
import type { AgentSessionLaunchBinding } from "../AgentSession/operations/launchAgentSession";
import type { SurfaceSelection } from "../AgentSession/surfaceSelectionMemory";
import type { LaunchPlaces } from "../AgentSession/launchPlaceChoices";

export const REVIEW_FINDING_METHOD = "quick";

/** The first message of the new session: the finding, its report and the notes. */
export const buildReviewFindingPrompt = ({
  reportId,
  reportTitle,
  finding,
  notes,
  notesHeading,
}: {
  reportId: string;
  reportTitle: string;
  finding: string;
  notes: string;
  notesHeading: string;
}): string => {
  const trimmedNotes = notes.trim();

  return [
    `Address this finding from @[report:${reportId}|${reportTitle}].`,
    finding,
    ...(trimmedNotes ? [`**${notesHeading}**`, trimmedNotes] : []),
  ].join("\n\n");
};

/**
 * A Quick session on the reviewed session's task, working where that session
 * works. Only the model choice comes from the person.
 */
export const buildReviewFindingLaunchBinding = ({
  organizationId,
  projectId,
  reviewedSession,
  taskId,
  taskName,
  places,
  selection,
}: {
  organizationId: string;
  projectId: string;
  reviewedSession: AgentSessionDto;
  taskId: string;
  taskName: string;
  places: LaunchPlaces;
  selection: SurfaceSelection;
}): AgentSessionLaunchBinding => {
  const dispatch = getHandlerDispatch(REVIEW_FINDING_METHOD);

  if (!dispatch) {
    throw new Error("Quick sessions cannot be started from a message.");
  }

  const serviceIds = reviewedSession.serviceIds ?? [];
  // A session saved with one Service and no launch Service launches against it.
  const launchServiceId =
    reviewedSession.launchServiceId ??
    (serviceIds.length === 1 ? serviceIds[0] : undefined);
  const fastMode = supportsFastMode(selection.provider, selection.model)
    ? (selection.fastMode ?? false)
    : undefined;
  const config = {
    type: AgentSessionConfigV2TypeEnum.CodingSession,
    version: AgentSessionConfigV2VersionEnum.V2,
    method: REVIEW_FINDING_METHOD,
    model: selection.model,
    ...(selection.reasoningEffort ? { effort: selection.reasoningEffort } : {}),
    ...(fastMode === undefined ? {} : { fastMode }),
    ...(places.worktree ? { worktree: places.worktree } : {}),
    ...(places.servicePlaceChoices?.length
      ? { servicePlaceChoices: places.servicePlaceChoices }
      : {}),
  } satisfies AgentSessionConfigV2;

  return {
    organizationId,
    projectId,
    session: {
      type: AgentSessionType.Coding,
      entityType: EntityType.Task,
      entityId: taskId,
      title: taskName,
      ...(serviceIds.length > 0 ? { serviceIds } : {}),
      ...(launchServiceId ? { launchServiceId } : {}),
    },
    runtime: {
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort
        ? { reasoningEffort: selection.reasoningEffort }
        : {}),
      ...(fastMode === undefined ? {} : { fastMode }),
      config,
    },
    places,
    conversation: {
      kind: "new",
      body: { workflowType: WorkflowName.AgentSession },
    },
    start: {
      handlerPromptType: dispatch.handlerPromptType,
      payload: (prompt) =>
        dispatch.buildPayload({ launch: { taskId }, userMessage: prompt }),
      initialMessage: true,
    },
  };
};
