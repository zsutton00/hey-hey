import { WorkItemTypeEffectiveSource } from '@hey-hey/contracts/api/models';
import { WORK_ITEM_TYPE_KEYS } from './work-item-type-keys';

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
