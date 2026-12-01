import {
  AgentSessionConfigV2TypeEnum,
  AgentSessionServicePlaceKind,
  type AgentSessionDto,
  type ServicePlaceChoice,
} from "../../api";
import {
  buildLaunchPlaces,
  type LaunchPlaces,
} from "../AgentSession/launchPlaceChoices";

export interface ReviewedSessionPlaces {
  /** Where the new session works, as the start sends and saves it. */
  places: LaunchPlaces;
  /** Services with no recorded or chosen place, which will use their main folder. */
  unrecordedServiceIds: string[];
}

const mainFolder = (serviceId: string): ServicePlaceChoice => ({
  serviceId,
  kind: "MAIN_FOLDER",
});

/** An existing branch only: a new session never creates the reviewed one again. */
const existingWorktree = (
  serviceId: string,
  branch: string,
): ServicePlaceChoice => ({
  serviceId,
  kind: "WORKTREE",
  branch,
  newBranch: false,
});

/** The place the session records for a Service now, including a later attach. */
const recordedPlace = (
  session: AgentSessionDto,
  serviceId: string,
): ServicePlaceChoice | null => {
  const place = session.servicePlaces?.find(
    (candidate) => candidate.serviceId === serviceId,
  );

  if (!place) {
    return null;
  }

  if (place.kind === AgentSessionServicePlaceKind.MainFolder) {
    return mainFolder(serviceId);
  }

  return place.branch ? existingWorktree(serviceId, place.branch) : null;
};

/** The choice the session was launched with, for a Service with no record. */
const launchPlace = (
  session: AgentSessionDto,
  serviceId: string,
): ServicePlaceChoice | null => {
  const { config } = session;

  if (config?.type !== AgentSessionConfigV2TypeEnum.CodingSession) {
    return null;
  }

  const choice = config.servicePlaceChoices?.find(
    (candidate) => candidate.serviceId === serviceId,
  );

  if (choice) {
    return choice.kind === "WORKTREE"
      ? existingWorktree(serviceId, choice.branch)
      : mainFolder(serviceId);
  }

  // Older and Plan-locked launches saved only the session-wide worktree.
  return config.worktree ? existingWorktree(serviceId, config.worktree) : null;
};

/** Where each of the reviewed session's Services works, for a follow-on session. */
export const resolveReviewedSessionPlaces = (
  session: AgentSessionDto,
): ReviewedSessionPlaces => {
  const serviceIds = session.serviceIds ?? [];
  const choices: Record<string, ServicePlaceChoice> = {};
  const unrecordedServiceIds: string[] = [];

  for (const serviceId of serviceIds) {
    const known =
      recordedPlace(session, serviceId) ?? launchPlace(session, serviceId);

    if (!known) {
      unrecordedServiceIds.push(serviceId);
    }

    choices[serviceId] = known ?? mainFolder(serviceId);
  }

  return {
    places: buildLaunchPlaces(serviceIds, {
      sessionChoice: null,
      perServiceChoices: choices,
      lockedBranch: null,
    }),
    unrecordedServiceIds,
  };
};
