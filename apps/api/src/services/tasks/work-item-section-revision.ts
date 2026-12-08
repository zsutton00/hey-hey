import { createHash } from 'node:crypto';
import { ConflictException, HttpException, Logger } from '@nestjs/common';
import { WorkItemSectionRevisionConflictCode } from '@hey-hey/contracts/api/models';
import { extractHttpExceptionCode } from '../../common/filters/exception-error-code';

const logger = new Logger('WorkItemSectionRevision');

/** Opaque revision of a section's stored content, used to refuse stale writes. */
export function workItemSectionContentRevision(
  storedContent: string | null | undefined,
): string {
  return createHash('sha256')
    .update(storedContent ?? '')
    .digest('hex');
}

/** Refuses a write based on a copy of the section that is no longer stored. */
export function assertWorkItemSectionRevision(params: {
  taskId: string;
  key: string;
  expectedContentRevision: string;
  storedContent: string | null | undefined;
}): void {
  const { taskId, key, expectedContentRevision } = params;
  const currentContentRevision = workItemSectionContentRevision(
    params.storedContent,
  );
  if (currentContentRevision === expectedContentRevision) {
    return;
  }

  const code =
    WorkItemSectionRevisionConflictCode.WorkItemSectionRevisionConflict;
  logger.warn('Rejected a section write based on an out-of-date copy', {
    code,
    taskId,
    sectionKey: key,
    expectedContentRevision,
    currentContentRevision,
  });
  throw new ConflictException({
    code,
    message: `Section "${key}" of work item ${taskId} changed since it was read. Read it again and reapply the change.`,
  });
}

export function isWorkItemSectionRevisionConflict(error: unknown): boolean {
  return (
    error instanceof HttpException &&
    extractHttpExceptionCode(error) ===
      WorkItemSectionRevisionConflictCode.WorkItemSectionRevisionConflict
  );
}
