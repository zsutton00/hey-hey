import { z } from 'zod/v4';
import { TestCheckedItemPart } from '@hey-hey/contracts/api/models';
import type {
  TestCheckedItem,
  TestRequirementCitation,
  TestRequirementCitations,
} from '@hey-hey/contracts/api/models';
import type { RequirementRecord } from '../entity-context/feature-requirements';

/** The registry key of the built-in Test work-item type. */
export const TEST_TYPE_KEY = 'TEST';
const DIAGRAM_ELEMENT_TYPE_KEY = 'DIAGRAM_ELEMENT';
export const MOCKUP_TYPE_KEY = 'mockup';

export interface AuthoringRequirement {
  id: string;
  statement: string;
  group?: string | undefined;
  /** Mockups, Diagrams and other items the Feature records as designing this requirement. */
  designedBy: RequirementRecord['designedBy'];
  /** Items the Feature records as fulfilling this requirement. */
  fulfilledBy: RequirementRecord['fulfilledBy'];
  /** Set when a person chose not to have Tests for this requirement. */
  testsNotWanted?: RequirementRecord['testsNotWanted'];
}

export interface AuthoringFeature {
  id: string;
  name: string;
  requirements: readonly AuthoringRequirement[];
}

/**
 * A Test that already exists in the project, wherever it sits, with the
 * requirements it cites. Other items it checks (Mockups, Diagrams, Feature
 * descriptions) do not count as requirement coverage and are left out.
 */
export interface ExistingTest {
  id: string;
  name: string;
  citations: TestRequirementCitation[];
  /** Whole items it checks, such as Mockups. */
  itemIds?: string[] | undefined;
  /** Set when this is a proposal still waiting for review; `id` is then the proposal id. */
  proposed?: boolean;
}

const text = z.string().trim();

interface TestDraftShape {
  key: string;
  name: string;
  requirementIds?: string[] | undefined;
  diagramElementIds?: string[] | undefined;
  mockupIds?: string[] | undefined;
  goal?: string | undefined;
  assumptions?: string | undefined;
  steps?: string | undefined;
  expectedOutcome?: string | undefined;
  purpose?: string | undefined;
  scope?: string | undefined;
  children?: TestDraftShape[] | undefined;
}

export const testDraftSchema: z.ZodType<TestDraftShape> = z.lazy(() =>
  z.strictObject({
    key: z
      .string()
      .min(1)
      .describe('A label of your choice that is unique among these drafts, e.g. "login-locked".'),
    name: text.describe('The Test title.'),
    requirementIds: z
      .array(z.uuid())
      .optional()
      .describe('Leaves only. Ids of every requirement of this Feature that the Test verifies.'),
    diagramElementIds: z
      .array(z.uuid())
      .optional()
      .describe(
        'Leaves only. Ids of single Diagram Elements the Test checks, beside the requirements it verifies.',
      ),
    mockupIds: z
      .array(z.uuid())
      .optional()
      .describe(
        'Leaves only. Ids of Mockups the Test checks, beside the requirements it verifies.',
      ),
    goal: text
      .optional()
      .describe('Leaves only. One or two sentences on what the Test sets out to show.'),
    assumptions: text
      .optional()
      .describe('Leaves only. What must already be true before step 1, such as being signed in.'),
    steps: text.optional().describe('Leaves only. Plain-language steps, one action per step.'),
    expectedOutcome: text
      .optional()
      .describe('Leaves only. What must be observably true, taken from the requirement wording.'),
    purpose: text.optional().describe('Suites only. What this group of Tests proves.'),
    scope: text.optional().describe('Suites only. What this group covers and leaves out.'),
    children: z
      .array(testDraftSchema)
      .optional()
      .describe('Child Tests. A draft with children is a suite; one without is a leaf.'),
  }),
);

export type TestDraft = z.infer<typeof testDraftSchema>;

export const checkTestDraftsInput = z.strictObject({
  drafts: z.array(testDraftSchema).min(1),
  duplicatesRequestedFor: z
    .array(z.uuid())
    .default([])
    .describe(
      'Requirement ids the person explicitly asked to get another Test even though an existing Test already cites them.',
    ),
});

export type CheckTestDraftsInput = z.input<typeof checkTestDraftsInput>;

export type DraftProblemCode =
  | 'duplicate_key'
  | 'missing_name'
  | 'leaf_missing_goal'
  | 'leaf_missing_assumptions'
  | 'leaf_missing_steps'
  | 'leaf_missing_expected_outcome'
  | 'leaf_has_suite_sections'
  | 'leaf_without_citation'
  | 'suite_missing_purpose'
  | 'suite_missing_scope'
  | 'suite_has_leaf_sections'
  | 'suite_cites_directly'
  | 'unknown_requirement'
  | 'requirement_cited_twice'
  | 'already_covered'
  | 'unknown_diagram_element'
  | 'diagram_element_cited_twice'
  | 'unknown_mockup'
  | 'mockup_cited_twice';

export interface DraftProblem {
  draftKey: string | null;
  code: DraftProblemCode;
  message: string;
}

export interface TestProposalSection {
  key: 'purpose' | 'scope' | 'goal' | 'assumptions' | 'steps' | 'expectedOutcome' | 'requirements';
  content: string | TestRequirementCitations;
}

/** One `create_work_item` input. A parent draft key means the parent is proposed in the same group. */
export interface TestProposalInput {
  draftKey: string;
  type: typeof TEST_TYPE_KEY;
  name: string;
  parent: { featureId: string } | { draftKey: string };
  sections: TestProposalSection[];
}

export type TestSubmission =
  /** A leaf directly under the Feature: one ordinary proposal. */
  | { kind: 'standalone'; test: TestProposalInput }
  /** A suite and everything beneath it, suite before children, proposed as one group. */
  | { kind: 'suite_group'; tests: TestProposalInput[] };

export interface RequirementCoverage {
  requirementId: string;
  statement: string;
  /** Existing Tests that already cite this requirement. */
  existingTests: { id: string; name: string }[];
}

export interface CheckTestDraftsResult {
  status: 'ready' | 'needs_changes';
  problems: DraftProblem[];
  /** In proposal order. Empty unless every draft passes. */
  submissions: TestSubmission[];
  /**
   * Requirements of this Feature that neither an existing Test nor these drafts
   * cite. Excludes those a person marked as not wanting Tests.
   */
  uncoveredRequirements: { requirementId: string; statement: string }[];
  /** Uncited requirements a person marked as not wanting Tests. */
  testsNotWantedRequirements: {
    requirementId: string;
    statement: string;
    testsNotWanted: NonNullable<AuthoringRequirement['testsNotWanted']>;
  }[];
}

/** Which of the Feature's requirements an existing Test already cites, in requirement order. */
export function requirementCoverage(
  feature: AuthoringFeature,
  existingTests: readonly ExistingTest[],
): RequirementCoverage[] {
  return feature.requirements.map((requirement) => ({
    requirementId: requirement.id,
    statement: requirement.statement,
    existingTests: existingTests
      .filter((test) =>
        test.citations.some(
          (citation) =>
            citation.featureId === feature.id && citation.requirementId === requirement.id,
        ),
      )
      .map(({ id, name }) => ({ id, name })),
  }));
}

/** A draft with child drafts is a suite, as for saved Tests. */
const isSuiteDraft = (draft: TestDraft): boolean => (draft.children?.length ?? 0) > 0;

const isBlank = (value: string | undefined): boolean => !value?.trim();

const walkDrafts = (drafts: readonly TestDraft[]): TestDraft[] =>
  drafts.flatMap((draft) => [draft, ...walkDrafts(draft.children ?? [])]);

/** The Diagram Elements and Mockups one draft lists itself. */
const citedItemIds = (draft: TestDraft): string[] => [
  ...(draft.diagramElementIds ?? []),
  ...(draft.mockupIds ?? []),
];

/** Item ids cited by the leaves beneath a draft, first citation first, each once. */
const leafItemIds = (draft: TestDraft): string[] =>
  isSuiteDraft(draft)
    ? [...new Set((draft.children ?? []).flatMap(leafItemIds))]
    : [...new Set(citedItemIds(draft))];

/** Every Diagram Element and Mockup any of these drafts cites. */
export const draftedItemIds = (drafts: readonly TestDraft[]): string[] => [
  ...new Set(walkDrafts(drafts).flatMap(citedItemIds)),
];

/** Requirement ids cited by the leaves beneath a draft, first citation first, each once. */
const leafRequirementIds = (draft: TestDraft): string[] =>
  isSuiteDraft(draft)
    ? [...new Set((draft.children ?? []).flatMap(leafRequirementIds))]
    : [...new Set(draft.requirementIds ?? [])];

class DraftChecker {
  readonly problems: DraftProblem[] = [];
  private readonly requirementIds: ReadonlySet<string>;
  private readonly coveredBy: ReadonlyMap<string, RequirementCoverage>;

  constructor(
    feature: AuthoringFeature,
    coverage: readonly RequirementCoverage[],
    private readonly liveItemTypes: ReadonlyMap<string, string>,
    private readonly duplicatesRequestedFor: ReadonlySet<string>,
    /** Mockups a person chose to have tested: a Test of one needs no requirement. */
    private readonly chosenMockupIds: ReadonlySet<string>,
  ) {
    this.requirementIds = new Set(feature.requirements.map((requirement) => requirement.id));
    this.coveredBy = new Map(
      coverage
        .filter((entry) => entry.existingTests.length > 0)
        .map((entry) => [entry.requirementId, entry]),
    );
  }

  check(drafts: readonly TestDraft[]): void {
    const seenKeys = new Set<string>();
    for (const draft of walkDrafts(drafts)) {
      if (seenKeys.has(draft.key)) {
        this.add(draft.key, 'duplicate_key', `The key "${draft.key}" is used by another draft.`);
      }
      seenKeys.add(draft.key);

      if (isBlank(draft.name)) {
        this.add(draft.key, 'missing_name', 'Give the Test a name.');
      }

      if (isSuiteDraft(draft)) {
        this.checkSuite(draft);
      } else {
        this.checkLeaf(draft);
      }
    }

    for (const requirementId of this.duplicatesRequestedFor) {
      this.checkKnownRequirement(null, requirementId);
    }
  }

  private checkSuite(draft: TestDraft): void {
    if (isBlank(draft.purpose)) {
      this.add(draft.key, 'suite_missing_purpose', 'A suite needs a purpose.');
    }
    if (isBlank(draft.scope)) {
      this.add(draft.key, 'suite_missing_scope', 'A suite needs a scope.');
    }
    const leafSections = [draft.goal, draft.assumptions, draft.steps, draft.expectedOutcome];
    if (leafSections.some((section) => !isBlank(section))) {
      this.add(
        draft.key,
        'suite_has_leaf_sections',
        'A suite holds purpose and scope only. Move the goal, assumptions, steps and expected outcome into a leaf Test.',
      );
    }
    if ((draft.requirementIds?.length ?? 0) > 0 || citedItemIds(draft).length > 0) {
      this.add(
        draft.key,
        'suite_cites_directly',
        'A suite cites what its leaf Tests cite. Put the requirement, Diagram Element and Mockup ids on the leaves.',
      );
    }
  }

  private checkLeaf(draft: TestDraft): void {
    if (isBlank(draft.goal)) {
      this.add(draft.key, 'leaf_missing_goal', 'Say in one or two sentences what the Test shows.');
    }
    if (isBlank(draft.assumptions)) {
      this.add(
        draft.key,
        'leaf_missing_assumptions',
        'Say what must be true before step 1, or that nothing is needed.',
      );
    }
    if (isBlank(draft.steps)) {
      this.add(draft.key, 'leaf_missing_steps', 'A leaf Test needs steps.');
    }
    if (isBlank(draft.expectedOutcome)) {
      this.add(
        draft.key,
        'leaf_missing_expected_outcome',
        'A leaf Test needs an expected outcome.',
      );
    }
    if (!isBlank(draft.purpose) || !isBlank(draft.scope)) {
      this.add(
        draft.key,
        'leaf_has_suite_sections',
        'A leaf Test holds a goal, assumptions, steps and an expected outcome only. Purpose and scope belong to a suite.',
      );
    }

    this.checkDiagramElements(draft);
    this.checkMockups(draft);

    const cited = draft.requirementIds ?? [];
    const checksChosenMockup = (draft.mockupIds ?? []).some((id) => this.chosenMockupIds.has(id));
    if (cited.length === 0 && !checksChosenMockup) {
      this.add(
        draft.key,
        'leaf_without_citation',
        'Cite at least one of this Feature’s requirements that the Test verifies.',
      );
    }

    const seen = new Set<string>();
    for (const requirementId of cited) {
      if (seen.has(requirementId)) {
        this.add(
          draft.key,
          'requirement_cited_twice',
          `Requirement ${requirementId} is cited more than once.`,
        );
      }
      seen.add(requirementId);

      if (!this.checkKnownRequirement(draft.key, requirementId)) {
        continue;
      }

      const covered = this.coveredBy.get(requirementId);
      if (covered && !this.duplicatesRequestedFor.has(requirementId)) {
        const names = covered.existingTests.map((test) => `"${test.name}"`).join(', ');
        this.add(
          draft.key,
          'already_covered',
          `Requirement ${requirementId} is already cited by ${names}. Leave it out, or list it in duplicatesRequestedFor only if the person asked for another Test.`,
        );
      }
    }
  }

  private checkDiagramElements(draft: TestDraft): void {
    const seen = new Set<string>();
    for (const elementId of draft.diagramElementIds ?? []) {
      if (seen.has(elementId)) {
        this.add(
          draft.key,
          'diagram_element_cited_twice',
          `Diagram Element ${elementId} is cited more than once.`,
        );
      } else if (this.liveItemTypes.get(elementId) !== DIAGRAM_ELEMENT_TYPE_KEY) {
        this.add(
          draft.key,
          'unknown_diagram_element',
          `${elementId} is not a live Diagram Element in this project.`,
        );
      }
      seen.add(elementId);
    }
  }

  private checkMockups(draft: TestDraft): void {
    const seen = new Set<string>();
    for (const mockupId of draft.mockupIds ?? []) {
      if (seen.has(mockupId)) {
        this.add(draft.key, 'mockup_cited_twice', `Mockup ${mockupId} is cited more than once.`);
      } else if (this.liveItemTypes.get(mockupId) !== MOCKUP_TYPE_KEY) {
        this.add(draft.key, 'unknown_mockup', `${mockupId} is not a live Mockup in this project.`);
      }
      seen.add(mockupId);
    }
  }

  private checkKnownRequirement(draftKey: string | null, requirementId: string): boolean {
    if (this.requirementIds.has(requirementId)) {
      return true;
    }
    this.add(
      draftKey,
      'unknown_requirement',
      `Requirement ${requirementId} is not one of this Feature’s requirements.`,
    );
    return false;
  }

  private add(draftKey: string | null, code: DraftProblemCode, message: string): void {
    this.problems.push({ draftKey, code, message });
  }
}

const toProposal = (
  draft: TestDraft,
  featureId: string,
  parent: TestProposalInput['parent'],
): TestProposalInput => {
  const requirements: TestCheckedItem[] = leafRequirementIds(draft).map((requirementId) => ({
    featureId,
    requirementId,
  }));
  const items: TestCheckedItem[] = leafItemIds(draft).map((itemId) => ({
    itemId,
    part: TestCheckedItemPart.Content,
  }));
  const citations: TestRequirementCitations = {
    citations: [...requirements, ...items],
  };
  const content = isSuiteDraft(draft)
    ? [
        { key: 'purpose' as const, content: draft.purpose?.trim() ?? '' },
        { key: 'scope' as const, content: draft.scope?.trim() ?? '' },
      ]
    : [
        { key: 'goal' as const, content: draft.goal?.trim() ?? '' },
        { key: 'assumptions' as const, content: draft.assumptions?.trim() ?? '' },
        { key: 'steps' as const, content: draft.steps?.trim() ?? '' },
        { key: 'expectedOutcome' as const, content: draft.expectedOutcome?.trim() ?? '' },
      ];
  return {
    draftKey: draft.key,
    type: TEST_TYPE_KEY,
    name: draft.name.trim(),
    parent,
    sections: [...content, { key: 'requirements', content: citations }],
  };
};

/** The draft and its descendants as proposal inputs, each parent before its children. */
const suiteTree = (
  draft: TestDraft,
  featureId: string,
  parent: TestProposalInput['parent'],
): TestProposalInput[] => [
  toProposal(draft, featureId, parent),
  ...(draft.children ?? []).flatMap((child) =>
    suiteTree(child, featureId, { draftKey: draft.key }),
  ),
];

/**
 * Checks drafted Tests against the Feature's requirements and the Tests that
 * already exist, and turns drafts that pass into the exact proposals to submit.
 * Nothing here creates anything: every Test still goes through review.
 */
export function checkTestDrafts(
  feature: AuthoringFeature,
  existingTests: readonly ExistingTest[],
  input: z.output<typeof checkTestDraftsInput>,
  /** The work-item type of each drafted item id that exists and is live. */
  liveItemTypes: ReadonlyMap<string, string>,
  chosenMockupIds: ReadonlySet<string> = new Set(),
): CheckTestDraftsResult {
  const coverage = requirementCoverage(feature, existingTests);
  const checker = new DraftChecker(
    feature,
    coverage,
    liveItemTypes,
    new Set(input.duplicatesRequestedFor),
    chosenMockupIds,
  );
  checker.check(input.drafts);

  const drafted = new Set(input.drafts.flatMap(leafRequirementIds));
  const cited = new Set([
    ...drafted,
    ...coverage
      .filter((entry) => entry.existingTests.length > 0)
      .map((entry) => entry.requirementId),
  ]);
  const uncited = feature.requirements.filter(({ id }) => !cited.has(id));
  const uncoveredRequirements = uncited
    .filter(({ testsNotWanted }) => !testsNotWanted)
    .map(({ id, statement }) => ({ requirementId: id, statement }));
  const testsNotWantedRequirements = uncited.flatMap(({ id, statement, testsNotWanted }) =>
    testsNotWanted ? [{ requirementId: id, statement, testsNotWanted }] : [],
  );

  if (checker.problems.length > 0) {
    return {
      status: 'needs_changes',
      problems: checker.problems,
      submissions: [],
      uncoveredRequirements,
      testsNotWantedRequirements,
    };
  }

  const submissions = input.drafts.map((draft): TestSubmission => {
    const parent = { featureId: feature.id };
    return isSuiteDraft(draft)
      ? { kind: 'suite_group', tests: suiteTree(draft, feature.id, parent) }
      : { kind: 'standalone', test: toProposal(draft, feature.id, parent) };
  });

  return {
    status: 'ready',
    problems: [],
    submissions,
    uncoveredRequirements,
    testsNotWantedRequirements,
  };
}
