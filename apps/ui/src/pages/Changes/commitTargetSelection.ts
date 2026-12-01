import type {
  AgentSessionServiceLocation,
  MachineDto,
  ProjectChangeCommitTarget,
} from "@hey-hey/ui-common/api";
import { placeIdentity, placeLabel } from "./changePlaces";

export interface CommitPlaceOption {
  key: string;
  place: AgentSessionServiceLocation;
  label: string;
}

/** Why a target is not part of this request. */
export type ExternalReason =
  | { kind: "machine_unknown" }
  | { kind: "machine_unavailable"; machineName: string | null }
  | { kind: "other_machine"; machineName: string | null }
  | { kind: "no_conversation" }
  | { kind: "place_unknown" }
  | { kind: "place_mixed" }
  | { kind: "other_place"; placeLabel: string }
  | { kind: "active_place_mismatch"; placeLabel: string | null };

export interface ExternalTarget {
  target: ProjectChangeCommitTarget;
  reason: ExternalReason;
}

export interface CommitTargetPartition {
  included: ProjectChangeCommitTarget[];
  external: ExternalTarget[];
}

export const targetKey = (target: ProjectChangeCommitTarget): string =>
  `${target.agentSessionId}:${target.serviceId}`;

/**
 * The ready machine that ran the most distinct listed sessions. Ties keep the
 * shared picker order, so the first ready machine of the tied ones wins.
 */
export const defaultCommitMachineId = (
  targets: readonly ProjectChangeCommitTarget[],
  readyMachines: readonly MachineDto[],
): string | null => {
  const sessionsByMachine = new Map<string, Set<string>>();
  for (const target of targets) {
    if (!target.machineId) {
      continue;
    }
    const sessions = sessionsByMachine.get(target.machineId) ?? new Set();
    sessions.add(target.agentSessionId);
    sessionsByMachine.set(target.machineId, sessions);
  }

  let best: { machineId: string; count: number } | null = null;
  for (const machine of readyMachines) {
    const count = sessionsByMachine.get(machine.machineId)?.size ?? 0;
    if (count > 0 && (!best || count > best.count)) {
      best = { machineId: machine.machineId, count };
    }
  }
  return best?.machineId ?? null;
};

/**
 * The branches and worktrees the chosen machine's listed work was recorded
 * in, sorted by their label. Only a pair whose pending edits all share one
 * recorded place offers that place.
 */
export const commitPlaceOptions = (
  targets: readonly ProjectChangeCommitTarget[],
  machineId: string | null,
  detachedLabel: string,
): CommitPlaceOption[] => {
  const options = new Map<string, CommitPlaceOption>();
  for (const target of targets) {
    const place = target.pendingPlace.place;
    if (
      !machineId ||
      target.machineId !== machineId ||
      target.pendingPlace.status !== "recorded" ||
      !place
    ) {
      continue;
    }
    const key = placeIdentity(place);
    options.set(key, { key, place, label: placeLabel(place, detachedLabel) });
  }
  return [...options.values()].sort(
    (left, right) =>
      left.label.localeCompare(right.label) ||
      left.key.localeCompare(right.key),
  );
};

/**
 * Splits targets into the ones this request commits and External work. A
 * pair is included only when it ran on the chosen ready machine, all of its
 * pending edits were recorded in the chosen place, and its Service still
 * works there.
 */
export const partitionCommitTargets = (
  targets: readonly ProjectChangeCommitTarget[],
  selection: {
    machineId: string | null;
    place: CommitPlaceOption | null;
    machines: readonly MachineDto[];
    readyMachineIds: ReadonlySet<string>;
    detachedLabel: string;
  },
): CommitTargetPartition => {
  const machineName = (machineId: string) =>
    selection.machines.find((machine) => machine.machineId === machineId)
      ?.name ?? null;
  const included: ProjectChangeCommitTarget[] = [];
  const external: ExternalTarget[] = [];

  const reasonFor = (
    target: ProjectChangeCommitTarget,
  ): ExternalReason | null => {
    if (!target.machineId) {
      return { kind: "machine_unknown" };
    }
    if (!selection.readyMachineIds.has(target.machineId)) {
      return {
        kind: "machine_unavailable",
        machineName: machineName(target.machineId),
      };
    }
    if (target.machineId !== selection.machineId) {
      return {
        kind: "other_machine",
        machineName: machineName(target.machineId),
      };
    }
    if (!target.conversationId) {
      return { kind: "no_conversation" };
    }
    if (target.pendingPlace.status === "unknown") {
      return { kind: "place_unknown" };
    }
    if (target.pendingPlace.status === "mixed" || !target.pendingPlace.place) {
      return { kind: "place_mixed" };
    }
    const pendingPlace = target.pendingPlace.place;
    if (
      !selection.place ||
      placeIdentity(pendingPlace) !== selection.place.key
    ) {
      return {
        kind: "other_place",
        placeLabel: placeLabel(pendingPlace, selection.detachedLabel),
      };
    }
    if (
      !target.activePlace ||
      placeIdentity(target.activePlace) !== selection.place.key
    ) {
      return {
        kind: "active_place_mismatch",
        placeLabel: target.activePlace
          ? placeLabel(target.activePlace, selection.detachedLabel)
          : null,
      };
    }
    return null;
  };

  for (const target of targets) {
    const reason = reasonFor(target);
    if (reason) {
      external.push({ target, reason });
    } else {
      included.push(target);
    }
  }
  return { included, external };
};

/**
 * Checks a confirmed target against a fresh read just before it is sent.
 * Null means it is still the same pending work in the same place.
 */
export const revalidateCommitTarget = (
  confirmed: ProjectChangeCommitTarget,
  fresh: readonly ProjectChangeCommitTarget[],
  selection: Parameters<typeof partitionCommitTargets>[1],
): {
  status: "skipped" | "changed" | "failed";
  reason: ExternalReason | "already_committed" | "changed";
} | null => {
  const current = fresh.find(
    (candidate) => targetKey(candidate) === targetKey(confirmed),
  );
  if (!current) {
    return { status: "skipped", reason: "already_committed" };
  }
  const confirmedIds = new Set(confirmed.implementReportIds);
  const currentIds = new Set(current.implementReportIds);
  const sameRecords =
    confirmedIds.size === currentIds.size &&
    [...currentIds].every((id) => confirmedIds.has(id));
  if (!sameRecords) {
    return { status: "changed", reason: "changed" };
  }
  const { external } = partitionCommitTargets([current], selection);
  return external[0] ? { status: "failed", reason: external[0].reason } : null;
};
