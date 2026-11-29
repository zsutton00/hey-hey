import type { TestRequirementCitation } from "../api";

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
  typeKey === BUILT_IN_TEST_TYPE_KEY &&
  (effectiveSource === "CANONICAL" || effectiveSource === "CANONICAL_OVERRIDE");
export const TEST_REQUIREMENT_CITATIONS_SCHEMA_REF =
  "#/components/schemas/TestRequirementCitations" as const;

/** Sections only a leaf Test (no child Tests) offers. */
const LEAF_ONLY_SECTION_KEYS: readonly string[] = ["steps", "expectedOutcome"];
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
  | { status: "valid"; citations: TestRequirementCitation[] }
  | { status: "invalid" };

const isCitation = (value: unknown): value is TestRequirementCitation =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Record<string, unknown>).featureId === "string" &&
  typeof (value as Record<string, unknown>).requirementId === "string";

/** Reads stored citations (JSON text or decoded). An empty section has none. */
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
  if (!Array.isArray(citations) || !citations.every(isCitation)) {
    return { status: "invalid" };
  }

  return { status: "valid", citations };
};

export const serializeTestRequirementCitations = (
  citations: readonly TestRequirementCitation[],
): string => JSON.stringify({ citations });
