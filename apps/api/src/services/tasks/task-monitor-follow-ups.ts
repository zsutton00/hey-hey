import { isDeepStrictEqual } from 'node:util';
import { Logger, UnprocessableEntityException } from '@nestjs/common';
import {
  TaskMonitorFollowUpRejectionCode,
  TaskMonitorFollowUpState,
  type TaskMonitorFollowUp,
} from '@hey-hey/contracts/api/models';

const logger = new Logger('TaskMonitorFollowUps');

/** What never changes once a follow-up is saved. */
function fixedContent({
  id,
  kind,
  sourceTaskId,
  evidence,
  recordedAt,
}: TaskMonitorFollowUp) {
  return { id, kind, sourceTaskId, evidence, recordedAt };
}

/** What the monitor may update while the follow-up is OPEN with no pending proposal. */
function updatableContent({
  summary,
  whyNotBlocking,
  settledBy,
  addedEvidence,
  updateIds,
  updatedAt,
}: TaskMonitorFollowUp) {
  return {
    summary,
    whyNotBlocking,
    settledBy,
    addedEvidence,
    updateIds,
    updatedAt,
  };
}

/** Whether `after` keeps every entry of `before`, in order, and only adds more. */
function onlyAppended<T>(before: readonly T[], after: readonly T[]): boolean {
  return (
    after.length >= before.length &&
    isDeepStrictEqual(before, after.slice(0, before.length))
  );
}

/**
 * Why `next` is not an allowed update of `saved`, or null when it is: only
 * an OPEN follow-up that points at no pending proposal, before and after,
 * may be updated, and its added evidence is only appended to.
 */
function refusedUpdate(
  saved: TaskMonitorFollowUp,
  next: TaskMonitorFollowUp,
): string | null {
  if (saved.state !== TaskMonitorFollowUpState.Open) {
    return `is ${saved.state} and cannot be updated`;
  }
  if (saved.proposalId !== undefined) {
    return `points at pending proposal ${saved.proposalId} and cannot be updated`;
  }
  if (
    next.state !== TaskMonitorFollowUpState.Open ||
    next.proposalId !== undefined
  ) {
    return 'cannot be updated in the same save that resolves or proposes it';
  }

  const appended =
    onlyAppended(saved.addedEvidence ?? [], next.addedEvidence ?? []) &&
    onlyAppended(saved.updateIds ?? [], next.updateIds ?? []);
  return appended
    ? null
    : 'can only have evidence and update identities appended, not removed or changed';
}

/**
 * Why a follow-up's outcome fields do not fit its state, or null when they
 * do: only CONVERTED links a created item (and must, with its proposal and
 * resolver), only DONE and DISMISSED carry a note, and neither of those still
 * points at a proposal.
 */
function inconsistentOutcome(followUp: TaskMonitorFollowUp): string | null {
  const { state } = followUp;

  if (state === TaskMonitorFollowUpState.Converted) {
    const missing = (
      ['convertedItemId', 'proposalId', 'resolvedAt', 'resolvedBy'] as const
    ).filter((field) => followUp[field] === undefined);
    if (missing.length > 0) {
      return `is CONVERTED without ${missing.join(', ')}`;
    }
    if (followUp.resolutionNote !== undefined) {
      return 'is CONVERTED and cannot carry a note';
    }
    return null;
  }

  if (followUp.convertedItemId !== undefined) {
    return `is ${state} and cannot link a created item`;
  }
  if (state === TaskMonitorFollowUpState.Open) {
    return followUp.resolutionNote === undefined
      ? null
      : 'is OPEN and cannot carry a note';
  }
  return followUp.proposalId === undefined
    ? null
    : `is ${state} and cannot point at a proposal`;
}

/**
 * Rejects a write that would duplicate, remove, edit or reopen a follow-up,
 * change a resolved one, or give one outcome fields its state does not allow.
 * An OPEN follow-up may gain or lose its pending proposal, be resolved, or,
 * while it points at no pending proposal, be updated by the monitor. Every
 * writer of a monitor passes through here. Errors and logs
 * name the monitor and follow-up, never the follow-up's content.
 */
export function assertTaskMonitorFollowUpsPreserved(params: {
  projectId: string;
  monitorId?: string;
  stored: readonly TaskMonitorFollowUp[];
  next: readonly TaskMonitorFollowUp[];
}): void {
  const reject = (
    code: TaskMonitorFollowUpRejectionCode,
    followUpId: string,
    problem: string,
  ): never => {
    const message = `Task monitor ${params.monitorId ?? '(new)'} follow-up ${followUpId} ${problem}`;
    logger.warn(message, {
      code,
      projectId: params.projectId,
      monitorId: params.monitorId,
      followUpId,
    });
    throw new UnprocessableEntityException({ code, message });
  };

  const nextById = new Map<string, TaskMonitorFollowUp>();
  for (const followUp of params.next) {
    if (nextById.has(followUp.id)) {
      reject(
        TaskMonitorFollowUpRejectionCode.TaskMonitorFollowUpDuplicateId,
        followUp.id,
        'appears more than once',
      );
    }
    nextById.set(followUp.id, followUp);
  }

  const storedById = new Map(
    params.stored.map((followUp) => [followUp.id, followUp]),
  );

  for (const saved of params.stored) {
    const next = nextById.get(saved.id);
    if (next === undefined) {
      reject(
        TaskMonitorFollowUpRejectionCode.TaskMonitorFollowUpRemoved,
        saved.id,
        'is saved and cannot be removed',
      );
    } else if (!isDeepStrictEqual(fixedContent(saved), fixedContent(next))) {
      reject(
        TaskMonitorFollowUpRejectionCode.TaskMonitorFollowUpChanged,
        saved.id,
        'is saved and its identity, kind, first source and first evidence cannot change',
      );
    } else if (
      !isDeepStrictEqual(updatableContent(saved), updatableContent(next))
    ) {
      const problem = refusedUpdate(saved, next);
      if (problem !== null) {
        reject(
          TaskMonitorFollowUpRejectionCode.TaskMonitorFollowUpChanged,
          saved.id,
          problem,
        );
      }
    }
    if (next !== undefined && saved.state !== TaskMonitorFollowUpState.Open) {
      if (next.state === TaskMonitorFollowUpState.Open) {
        reject(
          TaskMonitorFollowUpRejectionCode.TaskMonitorFollowUpReopened,
          saved.id,
          `is ${saved.state} and cannot be reopened`,
        );
      }
      if (!isDeepStrictEqual(saved, next)) {
        reject(
          TaskMonitorFollowUpRejectionCode.TaskMonitorFollowUpChanged,
          saved.id,
          `is ${saved.state} and its resolution cannot change`,
        );
      }
    }
  }

  // Follow-ups saved before these rules are left as they were stored.
  for (const followUp of params.next) {
    const saved = storedById.get(followUp.id);
    if (saved !== undefined && isDeepStrictEqual(saved, followUp)) {
      continue;
    }
    const problem = inconsistentOutcome(followUp);
    if (problem !== null) {
      reject(
        TaskMonitorFollowUpRejectionCode.TaskMonitorFollowUpInconsistentState,
        followUp.id,
        problem,
      );
    }
  }
}
