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

const placesFrom = (
  serviceIds: readonly string[],
  known: (serviceId: string) => ServicePlaceChoice | null,
): ReviewedSessionPlaces => {
  const choices: Record<string, ServicePlaceChoice> = {};
  const unrecordedServiceIds: string[] = [];

  for (const serviceId of serviceIds) {
    const choice = known(serviceId);

    if (!choice) {
      unrecordedServiceIds.push(serviceId);
    }

    choices[serviceId] = choice ?? mainFolder(serviceId);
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

/** Where each of the reviewed session's Services works, for a follow-on session. */
export const resolveReviewedSessionPlaces = (
  session: AgentSessionDto,
): ReviewedSessionPlaces =>
  placesFrom(
    session.serviceIds ?? [],
    (serviceId) =>
      recordedPlace(session, serviceId) ?? launchPlace(session, serviceId),
  );

/**
 * Everything a follow-on Quick session needs to know about where it works: the
 * Task, the machine, the Services and each Service's place.
 */
export interface FollowOnPlace extends ReviewedSessionPlaces {
  taskId: string;
  taskName: string;
  machineId: string;
  /** The session whose place is followed, or null when none is known. */
  followedSessionId: string | null;
  serviceIds: readonly string[];
  launchServiceId: string | undefined;
}

/** A session saved with one Service and no launch Service launches against it. */
const launchServiceFor = (
  serviceIds: readonly string[],
  launchServiceId: string | null | undefined,
): string | undefined =>
  launchServiceId ?? (serviceIds.length === 1 ? serviceIds[0] : undefined);

/** Works where an earlier session on the Task works, on that session's machine. */
export const placeFromSession = (
  followed: { session: AgentSessionDto; taskId: string; machineId: string },
  taskName: string,
): FollowOnPlace => {
  const serviceIds = followed.session.serviceIds ?? [];

  return {
    ...resolveReviewedSessionPlaces(followed.session),
    taskId: followed.taskId,
    taskName,
    machineId: followed.machineId,
    followedSessionId: followed.session.id,
    serviceIds,
    launchServiceId: launchServiceFor(
      serviceIds,
      followed.session.launchServiceId,
    ),
  };
};

/** No earlier session is known, so every Service works in its main folder. */
export const mainFolderPlace = ({
  taskId,
  taskName,
  machineId,
  serviceIds,
}: {
  taskId: string;
  taskName: string;
  machineId: string;
  serviceIds: readonly string[];
}): FollowOnPlace => ({
  ...placesFrom(serviceIds, () => null),
  taskId,
  taskName,
  machineId,
  followedSessionId: null,
  serviceIds,
  launchServiceId: launchServiceFor(serviceIds, null),
});
