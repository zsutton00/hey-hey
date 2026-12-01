import path from 'node:path';
import {
  AgentSessionServicePlaceKind,
  type CommitTargetScope,
} from '@hey-hey/contracts/api/models';

import { canonicalWorktreePath, type CheckedOutPlace } from '../../git/worktree';
import type { ServerLogger } from '../../server/logger';
import { CommitScopeChangedError, CommitValidationError } from './commit-git-error';

interface CommitScopedPayload {
  commitScope: CommitTargetScope;
}

/** The commit payload was validated at the trigger boundary; this only narrows the runner's `unknown`. */
const isCommitScopedPayload = (payload: unknown): payload is CommitScopedPayload =>
  typeof payload === 'object' && payload !== null && 'commitScope' in payload;

export const readCommitScope = (payload: unknown): CommitTargetScope | undefined =>
  isCommitScopedPayload(payload) ? payload.commitScope : undefined;

const placeName = (place: CommitTargetScope['place'] | CheckedOutPlace): string => {
  const branch = place.branch ?? 'a detached HEAD';
  return place.kind === AgentSessionServicePlaceKind.Worktree
    ? `worktree ${path.basename(place.worktreePath ?? '')} on ${branch}`
    : `the main folder on ${branch}`;
};

const sameWorktreeFolder = async (
  checkedOut: string | undefined,
  expected: string | undefined,
): Promise<boolean> => {
  if (checkedOut === undefined || expected === undefined) {
    return false;
  }

  const [resolvedCheckedOut, resolvedExpected] = await Promise.all([
    canonicalWorktreePath(checkedOut),
    canonicalWorktreePath(expected),
  ]);
  return resolvedCheckedOut === resolvedExpected;
};

/**
 * Stops a scoped commit before staging when the Service's active workspace is
 * no longer the place the user confirmed. Worktree folders are compared with
 * symlinks followed, so two spellings of one folder count as the same place.
 */
export const assertCommitPlace = async (
  scope: CommitTargetScope,
  checkedOut: CheckedOutPlace,
): Promise<void> => {
  const expected = scope.place;
  const samePlace =
    checkedOut.kind === expected.kind &&
    checkedOut.branch === expected.branch &&
    (checkedOut.kind === AgentSessionServicePlaceKind.MainFolder ||
      (await sameWorktreeFolder(checkedOut.worktreePath, expected.worktreePath)));

  if (!samePlace) {
    throw new CommitValidationError(
      `The Service now works in ${placeName(checkedOut)}, not ${placeName(expected)}. Nothing was staged. Refresh the Changes list and confirm again.`,
    );
  }
};

/**
 * Stops a scoped commit before staging unless the Service's uncommitted change
 * records are exactly the ones the user confirmed. A record added after the
 * preview, or one committed some other way, both stop it.
 */
export const assertConfirmedRecords = (
  scope: CommitTargetScope,
  uncommittedImplementReportIds: readonly string[],
  runId: string,
  logger: ServerLogger,
): void => {
  const confirmed = new Set(scope.implementReportIds);
  const current = new Set(uncommittedImplementReportIds);
  const added = [...current].filter((id) => !confirmed.has(id));
  const missing = [...confirmed].filter((id) => !current.has(id));

  if (added.length === 0 && missing.length === 0) {
    return;
  }

  logger.warn('local.commit_runtime.confirmed_records_changed', {
    runId,
    serviceId: scope.serviceId,
    requestId: scope.requestId,
    addedImplementReportIds: added,
    missingImplementReportIds: missing,
  });
  throw new CommitScopeChangedError();
};
