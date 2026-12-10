import { ConflictException, Logger } from '@nestjs/common';
import {
  WorkItemTypeEffectiveSource,
  WorkStatus,
  type ProjectedWorkItemChangeSetIssue,
  type WorkItemChangeSetOperation,
} from '@hey-hey/contracts/api/models';
import type { AnyTransactionClient } from 'src/prisma/prisma.service';
import type { WorkItemTypeRegistryService } from './work-item-type-registry.service';
import { WORK_ITEM_TYPE_KEYS } from './work-item-type-keys';

export const TEST_SUITE_CHILD_LIMIT = 500;
export const TEST_SUITE_FULL = 'TEST_SUITE_FULL';

const logger = new Logger('TestSuiteCapacity');

type CapacityContext = {
  db: AnyTransactionClient;
  registry: WorkItemTypeRegistryService;
  organizationId: string;
  projectId: string;
};

type TestPlacement = {
  childType: string;
  childStatus?: string;
  parentId: string;
  previousParentId?: string | null;
  field: string;
  operation: string;
};

export class TestSuiteFullException extends ConflictException {
  constructor(
    readonly issue: ProjectedWorkItemChangeSetIssue,
    readonly issues: readonly ProjectedWorkItemChangeSetIssue[] = [issue],
  ) {
    super({
      code: issue.code,
      message: issue.reason,
      ...(issues.length > 1 ? { errors: issues } : {}),
    });
  }
}

export async function testSuiteCapacityIssue(
  context: CapacityContext,
  placement: TestPlacement,
): Promise<ProjectedWorkItemChangeSetIssue | undefined> {
  const { db, registry, organizationId, projectId } = context;
  const { childType, childStatus, parentId, previousParentId } = placement;
  if (
    childType !== WORK_ITEM_TYPE_KEYS.Test ||
    childStatus === WorkStatus.Archived ||
    parentId === previousParentId ||
    !isBuiltInTestType(
      childType,
      registry.getDefinition(projectId, childType)?.effectiveSource,
    )
  ) {
    return;
  }

  const scope = {
    organizationId,
    projectId,
    archivedAt: null,
    status: { not: WorkStatus.Archived },
    type: WORK_ITEM_TYPE_KEYS.Test,
  };
  const suite = await db.task.findFirst({
    where: { ...scope, id: parentId },
    select: { name: true },
  });
  if (!suite) {
    return;
  }
  const count = await db.task.count({
    where: { ...scope, parentTaskId: parentId },
  });
  if (count < TEST_SUITE_CHILD_LIMIT) {
    return;
  }

  logger.warn('Test suite capacity conflict', {
    code: TEST_SUITE_FULL,
    operation: placement.operation,
    parentId,
    projectId,
    count,
    limit: TEST_SUITE_CHILD_LIMIT,
  });
  return {
    code: TEST_SUITE_FULL,
    field: placement.field,
    layer: 'referential',
    reason: `“${suite.name}” already holds at least ${TEST_SUITE_CHILD_LIMIT} direct Tests. Add the Test to another suite.`,
  };
}

export async function assertTestSuiteCapacity(
  context: CapacityContext,
  placement: TestPlacement,
): Promise<void> {
  const issue = await testSuiteCapacityIssue(context, placement);
  if (issue) {
    throw new TestSuiteFullException(issue);
  }
}

/** Check existing destinations before a proposed change starts applying. */
export async function proposedTestSuiteCapacityIssue(
  context: CapacityContext,
  operations: readonly WorkItemChangeSetOperation[],
): Promise<ProjectedWorkItemChangeSetIssue | undefined> {
  for (const [index, operation] of operations.entries()) {
    if (
      (operation.op !== 'workItem.create' &&
        operation.op !== 'workItem.update') ||
      operation.parent?.refType !== 'existing'
    ) {
      continue;
    }
    const current =
      operation.op === 'workItem.update' && operation.ref.refType === 'existing'
        ? await context.db.task.findFirst({
            where: {
              id: operation.ref.id,
              organizationId: context.organizationId,
              projectId: context.projectId,
              archivedAt: null,
              type: WORK_ITEM_TYPE_KEYS.Test,
            },
            select: { parentTaskId: true, status: true, type: true },
          })
        : null;
    const childType =
      operation.op === 'workItem.create' ? operation.type : current?.type;
    if (!childType) {
      continue;
    }
    const issue = await testSuiteCapacityIssue(context, {
      childType,
      childStatus: operation.status ?? current?.status,
      parentId: operation.parent.id,
      previousParentId: current?.parentTaskId,
      field: `operations[${index}].parent`,
      operation: operation.op,
    });
    if (issue) {
      return issue;
    }
  }
}

/**
 * Whether a type is the built-in Test type: its canonical key, in effect from
 * the canonical definition or a project's override of it. A project-owned type
 * that merely reuses the key, or any other type, is not.
 */
export function isBuiltInTestType(
  typeKey: string,
  effectiveSource: WorkItemTypeEffectiveSource | undefined,
): boolean {
  return (
    typeKey === WORK_ITEM_TYPE_KEYS.Test &&
    (effectiveSource === WorkItemTypeEffectiveSource.Canonical ||
      effectiveSource === WorkItemTypeEffectiveSource.CanonicalOverride)
  );
}

/**
 * The one place that decides what a suite is and how its children are
 * ordered. Suite expansion and suite results in later Test work reuse this.
 * The API reports the result to clients as `isTestSuite`, so no client
 * re-derives it.
 *
 * A Test with at least one child Test is a suite; one with none is a leaf.
 * Children of other types do not make a Test a suite.
 */
export function isTestSuite(childTestCount: number): boolean {
  return childTestCount > 0;
}

/**
 * Sibling Tests are ordered by creation time, then by id compared by code
 * point (not locale), so the order never depends on names and never changes
 * when a Test is edited. The Explorer applies the same rule
 * (`compareTestTreeOrder` in ui-common) to what it displays.
 */
export function compareTestTreeOrder(
  a: { id: string; createdAt: Date },
  b: { id: string; createdAt: Date },
): number {
  const byCreation = a.createdAt.getTime() - b.createdAt.getTime();
  if (byCreation !== 0) {
    return byCreation;
  }

  if (a.id === b.id) {
    return 0;
  }

  return a.id < b.id ? -1 : 1;
}

export interface TestTreeNode {
  readonly id: string;
  readonly createdAt: Date;
  readonly children: readonly TestTreeNode[];
}

/** Leaf Test ids beneath (or equal to) a Test, in tree order. */
export function leafTestIdsInTreeOrder(root: TestTreeNode): string[] {
  if (!isTestSuite(root.children.length)) {
    return [root.id];
  }

  return [...root.children]
    .sort(compareTestTreeOrder)
    .flatMap(leafTestIdsInTreeOrder);
}
