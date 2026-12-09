import {
  AgentSessionConfigV2TypeEnum,
  AgentSessionConfigV2VersionEnum,
  AgentSessionType,
  EntityType,
  WorkflowName,
  type AgentSessionConfigV2,
} from "../../api";
import {
  buildTaskEntity,
  getHandlerDispatch,
} from "../../agents/coordination/sessionMethodRegistry";
import { supportsFastMode } from "../AgentSession/capabilityCatalog";
import type { AgentSessionLaunchBinding } from "../AgentSession/operations/launchAgentSession";
import type { SurfaceSelection } from "../AgentSession/surfaceSelectionMemory";
import type { FollowOnPlace } from "./followOnPlace";
import { FOLLOW_ON_METHOD } from "./followedSession";

/**
 * The first message of a follow-on session: what to do, then only the chosen
 * items and the person's notes, so the agent works on those items rather than
 * whatever else their source mentioned.
 */
export const buildFollowOnPrompt = ({
  instruction,
  items,
  notes,
  notesHeading,
}: {
  instruction: string;
  items: readonly string[];
  notes: string;
  notesHeading: string;
}): string => {
  const trimmedNotes = notes.trim();

  return [
    instruction,
    ...items,
    ...(trimmedNotes ? [`**${notesHeading}**`, trimmedNotes] : []),
  ].join("\n\n");
};

/**
 * A Quick session on the place's Task, working where the place says. Only the
 * model choice comes from the person.
 */
export const buildFollowOnLaunchBinding = ({
  organizationId,
  projectId,
  place,
  selection,
}: {
  organizationId: string;
  projectId: string;
  place: FollowOnPlace;
  selection: SurfaceSelection;
}): AgentSessionLaunchBinding => {
  const dispatch = getHandlerDispatch(FOLLOW_ON_METHOD);

  if (!dispatch) {
    throw new Error("Quick sessions cannot be started from a message.");
  }

  const { taskId, serviceIds, launchServiceId, places } = place;
  const fastMode = supportsFastMode(selection.provider, selection.model)
    ? (selection.fastMode ?? false)
    : undefined;
  const config = {
    type: AgentSessionConfigV2TypeEnum.CodingSession,
    version: AgentSessionConfigV2VersionEnum.V2,
    method: FOLLOW_ON_METHOD,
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
      title: place.taskName,
      ...(serviceIds.length > 0 ? { serviceIds: [...serviceIds] } : {}),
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
