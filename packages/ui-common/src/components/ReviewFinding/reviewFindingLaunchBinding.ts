import {
  AgentSessionConfigV2TypeEnum,
  AgentSessionConfigV2VersionEnum,
  AgentSessionType,
  EntityType,
  WorkflowName,
  type AgentSessionConfigV2,
  type AgentSessionDto,
} from "../../api";
import {
  buildTaskEntity,
  getHandlerDispatch,
} from "../../agents/coordination/sessionMethodRegistry";
import { supportsFastMode } from "../AgentSession/capabilityCatalog";
import type { AgentSessionLaunchBinding } from "../AgentSession/operations/launchAgentSession";
import type { SurfaceSelection } from "../AgentSession/surfaceSelectionMemory";
import type { LaunchPlaces } from "../AgentSession/launchPlaceChoices";

export const REVIEW_FINDING_METHOD = "quick";

/**
 * The first message of the new session: only the chosen finding and the
 * person's notes. The rest of the report is left out so the agent fixes this
 * finding rather than whatever else the review mentioned.
 */
export const buildReviewFindingPrompt = ({
  finding,
  notes,
  notesHeading,
}: {
  finding: string;
  notes: string;
  notesHeading: string;
}): string => {
  const trimmedNotes = notes.trim();

  return [
    [
      "A review of this task's work found the problem below. Fix this finding and only this finding.",
      "Apply the Correction it describes, check that the Evidence no longer holds, and leave other issues, including related ones, alone. If you notice another issue, mention it in your reply instead of fixing it.",
    ].join(" "),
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
        dispatch.buildPayload({
          entity: buildTaskEntity({ taskId }),
          userMessage: prompt,
        }),
      initialMessage: true,
    },
  };
};
