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
  const { state, resolvedAt, resolvedBy, ...content } = followUp;
  return content;
}

/**
 * Rejects a write that would duplicate, remove, edit or reopen a follow-up.
 * Every writer of a monitor passes through here. Errors and logs name the
 * monitor and follow-up, never the follow-up's content.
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
}
