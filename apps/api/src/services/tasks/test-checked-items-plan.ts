import type { Logger } from '@nestjs/common';
import type { TestCheckedItem } from '@hey-hey/contracts/api/models';
import {
  type CheckedItemFingerprinter,
  type TestChecksEdge,
  type TestChecksEdgeDiff,
  TestCheckedItemsReadError,
  diffTestChecksEdges,
  readTestCheckedItems,
  stampTestCheckedItems,
} from './test-checked-items';

/** One approved write of a Test's checked-item section. */
export type TestCheckedItemsWrite = {
  testId: string;
  priorContent: unknown;
  /** `undefined` when the write clears the section. */
  nextContent: unknown;
};

/**
 * What an approval stores before it applies anything: the stamped section
 * content written for each Test, and the CHECKS links to add and remove.
 * Planned once, so retries reuse the same snapshots and links.
 */
export type StoredTestCheckedItems = {
  sections: Record<string, string>;
  edges: TestChecksEdgeDiff;
};

function readPrior(
  write: TestCheckedItemsWrite,
  logger: Logger,
  proposalId: string,
): TestCheckedItem[] {
  try {
    return readTestCheckedItems(write.priorContent);
  } catch (error) {
    if (!(error instanceof TestCheckedItemsReadError)) {
      throw error;
    }
    // Unreadable stored content names nothing we can safely unlink. Every
    // entry in the next list is treated as new and gets a fresh snapshot.
    logger.warn(
      'Stored Test checked items are unreadable; no CHECKS links will be removed and every entry is snapshotted afresh',
      {
        proposalId,
        testId: write.testId,
        code: error.code,
        reason: error.message,
      },
    );
    return [];
  }
}

export async function planTestCheckedItems(params: {
  proposalId: string;
  writes: readonly TestCheckedItemsWrite[];
  fingerprint: CheckedItemFingerprinter;
  takenAt: Date;
  logger: Logger;
}): Promise<StoredTestCheckedItems | undefined> {
  if (params.writes.length === 0) {
    return undefined;
  }

  const sections: Record<string, string> = {};
  const creates: TestChecksEdge[] = [];
  const deletes: TestChecksEdge[] = [];
  for (const write of params.writes) {
    const prior = readPrior(write, params.logger, params.proposalId);
    const next = readTestCheckedItems(write.nextContent);

    if (write.nextContent !== undefined) {
      const stamped = await stampTestCheckedItems({
        prior,
        next,
        fingerprint: params.fingerprint,
        takenAt: params.takenAt,
      });
      sections[write.testId] = JSON.stringify(stamped);
    }

    const diff = diffTestChecksEdges(write.testId, prior, next);
    creates.push(...diff.creates);
    deletes.push(...diff.deletes);
    params.logger.log('Planned Test checked items', {
      proposalId: params.proposalId,
      testId: write.testId,
      entries: next.length,
      linkCreates: diff.creates.length,
      linkDeletes: diff.deletes.length,
    });
  }
  return { sections, edges: { creates, deletes } };
}
