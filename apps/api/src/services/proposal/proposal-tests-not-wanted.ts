import type {
  FutureRevisionContentOneOf,
  FutureRevisionMutation,
  TaskSectionInput,
} from '@hey-hey/contracts/api/models';
import type { AnyTransactionClient } from 'src/prisma/prisma.service';
import {
  featureRequirementInputSchema,
  featureRequirementOperationSchema,
} from '../tasks/feature-requirement-authoring.schemas';
import {
  carriesTestsNotWanted,
  changesTestsNotWanted,
  operationsChangeTestsNotWanted,
} from '../tasks/requirement-tests-not-wanted';
import type { EntityContextInput } from './entity-context-resolver';
import { isWorkItemChangeSetValidationRequest } from './task-proposal-change-set-conversion';

const REQUIREMENTS_KEY = 'requirements';

interface RequirementsWrite {
  /** Absent when the write creates the item. */
  targetId?: string;
  content: unknown;
}

function requirementsWrites(input: EntityContextInput): RequirementsWrite[] {
  if (isWorkItemChangeSetValidationRequest(input.updates)) {
    return input.updates.operations.flatMap((operation) =>
      operation.op === 'section.replace' && operation.key === REQUIREMENTS_KEY
        ? [
            {
              ...(operation.ref.refType === 'existing'
                ? { targetId: operation.ref.id }
                : {}),
              content: operation.content,
            },
          ]
        : [],
    );
  }

  const { sections } = (input.updates ?? {}) as { sections?: unknown };
  if (!Array.isArray(sections)) {
    return [];
  }
  return (sections as Array<TaskSectionInput | null>).flatMap((section) =>
    section?.key === REQUIREMENTS_KEY
      ? [
          {
            ...(input.action === 'CREATE'
              ? {}
              : { targetId: input.targetEntityId }),
            content: section.content,
          },
        ]
      : [],
  );
}

/** Malformed authoring input is left for proposal validation to reject. */
function unpreparedRequirementsChangeChoice(updates: unknown): boolean {
  const { initialRequirements, requirementOps } = (updates ?? {}) as {
    initialRequirements?: unknown;
    requirementOps?: unknown;
  };
  const initial = featureRequirementInputSchema
    .array()
    .safeParse(initialRequirements);
  const operations = featureRequirementOperationSchema
    .array()
    .safeParse(requirementOps);
  return (
    (initial.success &&
      initial.data.some(({ testsNotWanted }) => testsNotWanted)) ||
    (operations.success && operationsChangeTestsNotWanted(operations.data))
  );
}

function futureChangesChoice(mutation: FutureRevisionMutation): boolean {
  if (mutation.operation !== 'REVISE') {
    return false;
  }
  const requirementsOf = (content: unknown) =>
    (content as FutureRevisionContentOneOf).sections.find(
      ({ key }) => key === REQUIREMENTS_KEY,
    )?.materializedMarkdown;
  return changesTestsNotWanted(
    requirementsOf(mutation.baseline.content),
    requirementsOf(mutation.result),
  );
}

/** Whether the write sets or removes a Mockup's own Tests-not-wanted choice. */
function changesMockupChoice(updates: unknown): boolean {
  if (isWorkItemChangeSetValidationRequest(updates)) {
    return updates.operations.some(
      (operation) =>
        operation.op === 'workItem.update' &&
        operation.testsNotWanted !== undefined,
    );
  }
  return (
    (updates as { testsNotWanted?: unknown } | null | undefined)
      ?.testsNotWanted !== undefined
  );
}

/**
 * Whether the write sets, replaces or clears a Service's testing choice. It can
 * travel in a change set for any item, so the target does not matter.
 */
function changesServiceChoice(updates: unknown): boolean {
  return (
    isWorkItemChangeSetValidationRequest(updates) &&
    updates.operations.some(
      (operation) => operation.op === 'service.testing.update',
    )
  );
}

/**
 * Whether a proposal changes a choice about Tests that belongs to a person: a
 * requirement's or Mockup's Tests-not-wanted choice, or a Service's testing
 * choice.
 */
export async function proposalChangesTestsNotWanted(
  tx: AnyTransactionClient,
  input: EntityContextInput,
): Promise<boolean> {
  if (changesServiceChoice(input.updates)) {
    return true;
  }
  if (input.targetEntityType !== 'TASK' || input.action === 'DELETE') {
    return false;
  }
  if (input.action === 'VERSIONED_UPDATE') {
    return futureChangesChoice(input.updates as FutureRevisionMutation);
  }
  if (
    changesMockupChoice(input.updates) ||
    unpreparedRequirementsChangeChoice(input.updates)
  ) {
    return true;
  }

  for (const { targetId, content } of requirementsWrites(input)) {
    if (targetId === undefined) {
      if (carriesTestsNotWanted(content)) {
        return true;
      }
      continue;
    }

    const stored = await tx.taskSection.findFirst({
      where: { taskId: targetId, key: REQUIREMENTS_KEY },
      select: { materializedMarkdown: true },
    });
    if (changesTestsNotWanted(stored?.materializedMarkdown, content)) {
      return true;
    }
  }
  return false;
}
