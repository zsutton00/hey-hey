import { isDeepStrictEqual } from 'node:util';
import { Logger, UnprocessableEntityException } from '@nestjs/common';
import {
  TaskMonitorFollowUpRejectionCode,
  TaskMonitorFollowUpState,
  type TaskMonitorFollowUp,
} from '@hey-hey/contracts/api/models';

const logger = new Logger('TaskMonitorFollowUps');

/** Everything about a follow-up that is fixed once it has been saved. */
function savedContent(followUp: TaskMonitorFollowUp) {
  const {
    state,
    resolvedAt,
    resolvedBy,
    proposalId,
    convertedItemId,
    resolutionNote,
    ...content
  } = followUp;
  return content;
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
 * An OPEN follow-up may only gain or lose its pending proposal, or be
 * resolved. Every writer of a monitor passes through here. Errors and logs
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
    } else if (!isDeepStrictEqual(savedContent(saved), savedContent(next))) {
      reject(
        TaskMonitorFollowUpRejectionCode.TaskMonitorFollowUpChanged,
        saved.id,
        'is saved and its content cannot change',
      );
    } else if (saved.state !== TaskMonitorFollowUpState.Open) {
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
