import { ConflictException } from '@nestjs/common';
import type {
  FeatureRequirementOperation,
  FeatureRequirementsSection,
  FeatureRequirementTestsNotWanted,
  FeatureRequirementTestsNotWantedInput,
} from '@hey-hey/contracts/api/models';
import { z } from 'zod';
import type { AnyTransactionClient } from '../../prisma/prisma.service';
import { inspectFeatureRequirementsSection } from './feature-requirements-reader';

/**
 * A `testsNotWanted` choice, on a requirement or on a Mockup, belongs to a
 * person. Authors supply at most a reason; the person and time are written
 * here, at approval.
 */

const storedChoiceSchema = z.object({
  reason: z.string().optional(),
  recordedAt: z.string().optional(),
  recordedBy: z.string().optional(),
});

/** A Mockup's recorded choice as stored, or undefined when there is none. */
export function readStoredTestsNotWanted(
  stored: unknown,
  onUnreadable: (detail: string) => void,
): FeatureRequirementTestsNotWanted | undefined {
  if (stored === null || stored === undefined) {
    return undefined;
  }
  const parsed = storedChoiceSchema.safeParse(stored);
  if (!parsed.success) {
    onUnreadable(
      parsed.error.issues
        .map(({ path, code }) => `${path.join('.')}:${code}`)
        .join(', '),
    );
    return undefined;
  }
  return parsed.data;
}

/** The stored choice when it is already stamped and its reason is unchanged. */
function keptChoice(
  prior: FeatureRequirementTestsNotWanted | undefined,
  reason: string | undefined,
): FeatureRequirementTestsNotWanted | undefined {
  return prior?.recordedAt && prior.recordedBy && prior.reason === reason
    ? prior
    : undefined;
}

const stampedChoice = (
  reason: string | undefined,
  recordedAt: string,
  recordedBy: string | undefined,
): FeatureRequirementTestsNotWanted => ({
  ...(reason === undefined ? {} : { reason }),
  recordedAt,
  recordedBy,
});

/** What a Mockup stores when an approved change marks it as wanting no Tests. */
export async function stampMockupTestsNotWanted(params: {
  prior: FeatureRequirementTestsNotWanted | undefined;
  next: FeatureRequirementTestsNotWantedInput;
  recordedAt: Date;
  readPerson: () => Promise<string>;
}): Promise<FeatureRequirementTestsNotWanted> {
  const { reason } = params.next;
  return (
    keptChoice(params.prior, reason) ??
    stampedChoice(
      reason,
      params.recordedAt.toISOString(),
      await params.readPerson(),
    )
  );
}

type Choices = ReadonlyMap<
  string,
  FeatureRequirementTestsNotWanted | undefined
>;

/** Unreadable content carries no choice that can be recognised as recorded. */
function readChoices(content: unknown): Choices {
  const records =
    inspectFeatureRequirementsSection(content).section?.records ?? [];
  return new Map(records.map(({ id, testsNotWanted }) => [id, testsNotWanted]));
}

function isSameChoice(
  left: FeatureRequirementTestsNotWanted | undefined,
  right: FeatureRequirementTestsNotWanted | undefined,
): boolean {
  if (!left || !right) {
    return left === right;
  }
  return left.reason === right.reason;
}

/** Whether the content is a requirements collection holding such a choice. */
export function carriesTestsNotWanted(content: unknown): boolean {
  return [...readChoices(content).values()].some(Boolean);
}

/**
 * Whether replacing `prior` with `next` sets, rewords or removes a choice.
 * Deleting a requirement takes its choice with it and is not such a change.
 */
export function changesTestsNotWanted(prior: unknown, next: unknown): boolean {
  const priorChoices = readChoices(prior);
  return [...readChoices(next)].some(
    ([id, choice]) => !isSameChoice(priorChoices.get(id), choice),
  );
}

/** The same question for operations not yet turned into a section. */
export function operationsChangeTestsNotWanted(
  operations: readonly FeatureRequirementOperation[],
): boolean {
  return operations.some((operation) => {
    switch (operation.op) {
      case 'add':
        return operation.value.testsNotWanted !== undefined;
      case 'update':
        return operation.testsNotWanted !== undefined;
      case 'delete':
        return false;
    }
  });
}

/**
 * Write the person and time into every new or reworded choice. A choice that
 * was already recorded keeps its stored stamp, so editing the requirement's
 * wording, group or links never re-dates it. Stamps supplied by the author are
 * ignored. Returns undefined when the content carries no choice to stamp.
 */
export async function stampTestsNotWanted(params: {
  prior: unknown;
  next: unknown;
  recordedAt: Date;
  readPerson: () => Promise<string>;
}): Promise<string | undefined> {
  const section = inspectFeatureRequirementsSection(params.next).section;
  if (!section?.records.some(({ testsNotWanted }) => testsNotWanted)) {
    return undefined;
  }

  const priorChoices = readChoices(params.prior);
  const recordedChoice = (id: string, reason: string | undefined) =>
    keptChoice(priorChoices.get(id), reason);
  const needsStamp = section.records.some(
    ({ id, testsNotWanted }) =>
      testsNotWanted && !recordedChoice(id, testsNotWanted.reason),
  );
  const recordedBy = needsStamp ? await params.readPerson() : undefined;
  const recordedAt = params.recordedAt.toISOString();

  const stamped: FeatureRequirementsSection = {
    records: section.records.map((record) => {
      if (!record.testsNotWanted) {
        return record;
      }

      const { reason } = record.testsNotWanted;
      return {
        ...record,
        testsNotWanted:
          recordedChoice(record.id, reason) ??
          stampedChoice(reason, recordedAt, recordedBy),
      };
    }),
  };
  return JSON.stringify(stamped);
}

/**
 * The person behind an approved proposal's choice: the author of their own
 * change, or whoever gave an agent's suggestion its deciding approval.
 */
export async function readTestsNotWantedPerson(
  db: AnyTransactionClient,
  proposal: { id: string; requestorId: string; source: 'user' | 'agent' },
): Promise<string> {
  if (proposal.source === 'user') {
    const author = await db.user.findUniqueOrThrow({
      where: { id: proposal.requestorId },
      select: { name: true },
    });
    return author.name;
  }

  const approval = await db.proposalApprovalRecord.findFirst({
    where: { proposalId: proposal.id, type: 'APPROVAL' },
    orderBy: { createdAt: 'desc' },
    select: { user: { select: { name: true } } },
  });
  if (!approval) {
    throw new ConflictException(
      'Only a person can decide that something does not want Tests. Approve this proposal to record the choice.',
    );
  }
  return approval.user.name;
}
