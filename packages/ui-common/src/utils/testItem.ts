import type {
  TestCheckedItem,
  TestItemCitation,
  TestRequirementCitation,
} from "../api";
import { isBuiltInSource } from "./builtInTypes";

/** The canonical key of the built-in Test type. */
export const BUILT_IN_TEST_TYPE_KEY = "TEST" as const;

/**
 * Whether a type is the built-in Test type: its canonical key, in effect from
 * the canonical definition or a project's override of it. A project-owned type
 * that merely reuses a key, whatever its name, is not.
 */
export const isBuiltInTestType = (
  typeKey: string | undefined,
  effectiveSource: string | undefined,
): boolean =>
  typeKey === BUILT_IN_TEST_TYPE_KEY && isBuiltInSource(effectiveSource);
export const TEST_REQUIREMENT_CITATIONS_SCHEMA_REF =
  "#/components/schemas/TestRequirementCitations" as const;

/** Sections only a leaf Test (no child Tests) offers. */
const LEAF_ONLY_SECTION_KEYS: readonly string[] = [
  "goal",
  "assumptions",
  "steps",
  "expectedOutcome",
];
/** Sections only a suite (a Test with child Tests) offers. */
const SUITE_ONLY_SECTION_KEYS: readonly string[] = ["purpose", "scope"];

/**
 * Whether a Test offers a section. The API decides what a suite is and reports
 * it as `isTestSuite`; this only maps that answer to sections. A suite hides the
 * leaf-only fields and a leaf hides the suite-only ones. While the answer is
 * unknown (`undefined`) neither shape's fields are offered, so a Test is never
 * shown as a leaf by default. Other sections, such as the requirements it
 * cites, are always offered.
 */
export const testOffersSection = (
  sectionKey: string,
  isTestSuite: boolean | undefined,
): boolean => {
  if (LEAF_ONLY_SECTION_KEYS.includes(sectionKey)) {
    return isTestSuite === false;
  }

  if (SUITE_ONLY_SECTION_KEYS.includes(sectionKey)) {
    return isTestSuite === true;
  }

  return true;
};

interface TestTreeOrderKey {
  id: string;
  createdAt?: Date | string;
}

const createdAtMillis = (key: TestTreeOrderKey): number =>
  key.createdAt === undefined
    ? Number.POSITIVE_INFINITY
    : new Date(key.createdAt).getTime();

/**
 * Sibling Tests are ordered by creation time, then id by code point, never by
 * name. This is the API's tree order (`compareTestTreeOrder` in the API's
 * test-suite module) applied to what the Explorer displays.
 */
export const compareTestTreeOrder = (
  a: TestTreeOrderKey,
  b: TestTreeOrderKey,
): number => {
  const byCreation = createdAtMillis(a) - createdAtMillis(b);
  if (byCreation !== 0 && !Number.isNaN(byCreation)) {
    return byCreation;
  }

  if (a.id === b.id) {
    return 0;
  }

  return a.id < b.id ? -1 : 1;
};

export type TestRequirementCitationsState =
  { status: "valid"; citations: TestCheckedItem[] } | { status: "invalid" };

export const isRequirementCitation = (
  entry: TestCheckedItem,
): entry is TestRequirementCitation => "requirementId" in entry;

export const isItemCitation = (
  entry: TestCheckedItem,
): entry is TestItemCitation => "itemId" in entry;

/** Stored JSON is untrusted: one guard decides whether an entry is readable. */
const isCheckedItem = (value: unknown): value is TestCheckedItem => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const entry = value as Record<string, unknown>;
  const isRequirement =
    typeof entry.featureId === "string" &&
    typeof entry.requirementId === "string";
  const isItem =
    typeof entry.itemId === "string" &&
    (entry.part === "CONTENT" || entry.part === "DESCRIPTION");
  return isRequirement || isItem;
};

/** Identity of an entry; the snapshot Hey Hey stores in it is not part of it. */
export const checkedItemKey = (entry: TestCheckedItem): string =>
  isRequirementCitation(entry)
    ? `requirement:${entry.featureId}:${entry.requirementId}`
    : `item:${entry.itemId}:${entry.part}`;

/**
 * Reads what a Test checks (JSON text or decoded). An empty section has none.
 * Entries keep the snapshot Hey Hey stored in them, so writing the list back
 * never drops it.
 */
export const readTestRequirementCitations = (
  content: unknown,
): TestRequirementCitationsState => {
  if (content === undefined || content === null || content === "") {
    return { status: "valid", citations: [] };
  }

  let decoded = content;
  if (typeof content === "string") {
    try {
      decoded = JSON.parse(content);
    } catch {
      return { status: "invalid" };
    }
  }

  const citations = (decoded as { citations?: unknown } | null)?.citations;
  if (!Array.isArray(citations) || !citations.every(isCheckedItem)) {
    return { status: "invalid" };
  }

  return { status: "valid", citations };
};

export const serializeTestRequirementCitations = (
  citations: readonly TestCheckedItem[],
): string => JSON.stringify({ citations });

/** How one version of a Test's checked items differs from another, by entry. */
export interface CheckedItemsDiff {
  added: TestCheckedItem[];
  removed: TestCheckedItem[];
}

/**
 * The entries added and removed between two versions of what a Test checks.
 * Snapshots are platform bookkeeping, so a change that only re-took them has
 * neither. `null` when either version cannot be read, so nothing is claimed
 * about it.
 */
export const diffCheckedItems = (
  before: unknown,
  after: unknown,
): CheckedItemsDiff | null => {
  const beforeState = readTestRequirementCitations(before);
  const afterState = readTestRequirementCitations(after);
  if (beforeState.status === "invalid" || afterState.status === "invalid") {
    return null;
  }

  const beforeKeys = new Set(beforeState.citations.map(checkedItemKey));
  const afterKeys = new Set(afterState.citations.map(checkedItemKey));

  return {
    added: afterState.citations.filter(
      (entry) => !beforeKeys.has(checkedItemKey(entry)),
    ),
    removed: beforeState.citations.filter(
      (entry) => !afterKeys.has(checkedItemKey(entry)),
    ),
  };
};

/** Whether two readable versions list the same entries, whatever their snapshots. */
export const sameCheckedItems = (before: unknown, after: unknown): boolean => {
  const diff = diffCheckedItems(before, after);
  return diff !== null && diff.added.length === 0 && diff.removed.length === 0;
};
