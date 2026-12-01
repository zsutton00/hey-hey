import {
  AgentSessionServicePlaceKind,
  ProjectChangeCommitPendingPlaceStatusEnum,
  type AgentSessionServiceLocation,
  type ProjectChangeCommitPendingPlace,
} from '@hey-hey/contracts/api/models';

/** One uncommitted IMPLEMENT record as stored: its files and edits are raw JSON. */
export interface PendingChangeRow {
  id: string;
  agentSessionId: string;
  serviceId: string;
  files: unknown;
  edits: unknown;
}

export interface PendingPairSummary {
  agentSessionId: string;
  serviceId: string;
  implementReportIds: string[];
  fileCount: number;
  pendingPlace: ProjectChangeCommitPendingPlace;
}

const isPlaceKind = (value: unknown): value is AgentSessionServicePlaceKind =>
  value === AgentSessionServicePlaceKind.MainFolder ||
  value === AgentSessionServicePlaceKind.Worktree;

/**
 * Reads one stored edit's place. Stored payloads come from every CLI version,
 * so a missing or malformed place reads as unknown, never as a guess.
 */
const readEditPlace = (edit: unknown): AgentSessionServiceLocation | null => {
  if (typeof edit !== 'object' || edit === null || !('place' in edit)) {
    return null;
  }
  const place = edit.place;
  if (typeof place !== 'object' || place === null) {
    return null;
  }
  const { kind, branch, worktreePath } = place as Record<string, unknown>;
  if (!isPlaceKind(kind) || (branch !== null && typeof branch !== 'string')) {
    return null;
  }
  if (kind === AgentSessionServicePlaceKind.Worktree) {
    return typeof worktreePath === 'string'
      ? { kind, branch, worktreePath }
      : null;
  }
  return { kind, branch };
};

const placeKey = (place: AgentSessionServiceLocation): string =>
  [place.kind, place.branch ?? '', place.worktreePath ?? ''].join('\u0000');

/**
 * Groups every uncommitted record by session and Service. A commit takes the
 * pair's whole file set, so the place covers every pending edit of the pair:
 * any edit without a saved place makes it unknown, and edits in more than one
 * place make it mixed.
 */
export const summarizePendingPairs = (
  rows: readonly PendingChangeRow[],
): PendingPairSummary[] => {
  const pairs = new Map<
    string,
    {
      row: PendingChangeRow;
      ids: Set<string>;
      files: Set<string>;
      places: Map<string, AgentSessionServiceLocation>;
      unknown: boolean;
    }
  >();

  for (const row of rows) {
    const key = `${row.agentSessionId}:${row.serviceId}`;
    const pair = pairs.get(key) ?? {
      row,
      ids: new Set<string>(),
      files: new Set<string>(),
      places: new Map<string, AgentSessionServiceLocation>(),
      unknown: false,
    };
    pair.ids.add(row.id);

    if (Array.isArray(row.files)) {
      for (const file of row.files) {
        if (typeof file === 'string') {
          pair.files.add(file);
        }
      }
    }

    const edits = Array.isArray(row.edits) ? row.edits : [];
    if (edits.length === 0) {
      pair.unknown = true;
    }
    for (const edit of edits) {
      const place = readEditPlace(edit);
      if (!place) {
        pair.unknown = true;
        continue;
      }
      pair.places.set(placeKey(place), place);
    }

    pairs.set(key, pair);
  }

  return [...pairs.values()].map(({ row, ids, files, places, unknown }) => {
    const [onlyPlace] = places.values();
    const pendingPlace: ProjectChangeCommitPendingPlace = unknown
      ? { status: ProjectChangeCommitPendingPlaceStatusEnum.Unknown }
      : places.size > 1
        ? { status: ProjectChangeCommitPendingPlaceStatusEnum.Mixed }
        : onlyPlace
          ? {
              status: ProjectChangeCommitPendingPlaceStatusEnum.Recorded,
              place: onlyPlace,
            }
          : { status: ProjectChangeCommitPendingPlaceStatusEnum.Unknown };
    return {
      agentSessionId: row.agentSessionId,
      serviceId: row.serviceId,
      implementReportIds: [...ids].sort(),
      fileCount: files.size,
      pendingPlace,
    };
  });
};

/** The session's active place for a Service, from its stored place columns. */
export const toActivePlace = (relation: {
  placeKind: string | null;
  placeBranch: string | null;
  placeWorktreePath: string | null;
}): AgentSessionServiceLocation | null => {
  if (!isPlaceKind(relation.placeKind)) {
    return null;
  }
  if (relation.placeKind === AgentSessionServicePlaceKind.Worktree) {
    return relation.placeWorktreePath
      ? {
          kind: relation.placeKind,
          branch: relation.placeBranch,
          worktreePath: relation.placeWorktreePath,
        }
      : null;
  }
  return { kind: relation.placeKind, branch: relation.placeBranch };
};
