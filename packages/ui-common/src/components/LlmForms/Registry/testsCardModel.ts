import {
  ProposalStatus,
  type ProposalResponseDto,
  type RequirementTestsCoveringTest,
  type TaskResponseDto,
  type TestsCardPayload,
} from "../../../api";
import type { ProposalTargetRead } from "../../../data/hooks/proposalTargetRead";
import {
  isRequirementCitation,
  readTestRequirementCitations,
} from "../../../utils/testItem";

/** Existing means the Test was there before this session, or came from another one. */
export type TestsCardEntryKind = "new" | "updated" | "existing";

/** One Test on the card, as the stored payload names it. */
export interface TestsCardEntry {
  /** Null for an existing Test named by itself, not by a proposal. */
  proposalId: string | null;
  kind: TestsCardEntryKind;
  /** The live Test an update changes or an existing entry names; null for a proposed Test. */
  testId: string | null;
}

/** An item with no Test: a requirement or a Mockup of a Feature. */
export interface TestsCardGap {
  kind: "requirement" | "mockup";
  featureId: string;
  /** The requirement or Mockup id. */
  itemId: string;
  /** Why a request for a Test gave none. */
  reason?: string | undefined;
  /** What a Test of the item would check. */
  plan?: string | undefined;
}

export const gapKey = ({
  featureId,
  itemId,
}: Pick<TestsCardGap, "featureId" | "itemId">): string =>
  `${featureId}:${itemId}`;

/** Whether an entry is the Test a covered item names. */
export const isCoveringTest = (
  { proposalId, testId }: RequirementTestsCoveringTest,
  entry: TestsCardEntry,
  liveTestId: string | null,
): boolean =>
  proposalId ? entry.proposalId === proposalId : liveTestId === testId;

/**
 * Every Test on the card: the session's own first, then the others that check its work. An existing
 * Test this session proposed a change to is both: the proposal, and the Test as it is now.
 */
export const testsCardEntries = ({
  testsAdded,
  testsUpdated,
  requirementsWithTests = [],
  mockupsWithTests = [],
}: TestsCardPayload): TestsCardEntry[] => {
  const own: TestsCardEntry[] = [
    ...testsAdded.map(({ proposalId }) => ({
      proposalId,
      kind: "new" as const,
      testId: null,
    })),
    ...testsUpdated.map(({ proposalId, testId }) => ({
      proposalId,
      kind: "updated" as const,
      testId,
    })),
  ];
  const existing: TestsCardEntry[] = [];
  const covering = [...requirementsWithTests, ...mockupsWithTests].flatMap(
    ({ tests }) => tests,
  );
  for (const { proposalId, testId } of covering) {
    const known = proposalId
      ? [...own, ...existing].some((entry) => entry.proposalId === proposalId)
      : existing.some((entry) => entry.testId === testId);
    if (!known) {
      existing.push({
        proposalId: proposalId ?? null,
        kind: "existing",
        testId: testId ?? null,
      });
    }
  }
  return [...own, ...existing];
};

interface SectionInput {
  key: string;
  content: unknown;
}

/** Where a Test stands with the person, read from its proposal. */
export type TestsCardDecision = "waiting" | "approved" | "rejected";

export const DECISION_LABEL: Record<TestsCardDecision, string> = {
  approved: "Approved",
  waiting: "Waiting for approval",
  rejected: "Rejected",
};

export type TestsCardView =
  | { state: "loading"; entry: TestsCardEntry }
  | { state: "unavailable"; entry: TestsCardEntry; reason: string }
  | {
      state: "ready";
      entry: TestsCardEntry;
      /** Null for an existing Test named by itself. */
      proposal: ProposalResponseDto | null;
      decision: TestsCardDecision;
      /** The live Test, once it exists: the updated Test, or a new one after approval. */
      testId: string | null;
      name: string;
      goal: string;
      assumptions: string;
      /** The stored checked-item section, JSON text or decoded. */
      checkedItems: unknown;
    };

/** A proposal's `updates` is untrusted JSON: read only the sections it proposes. */
const readProposedSections = (updates: unknown): SectionInput[] => {
  const sections = (updates as { sections?: unknown } | null)?.sections;
  if (!Array.isArray(sections)) {
    return [];
  }

  return sections.flatMap((section: unknown) => {
    const { key, content } = (section ?? {}) as Record<string, unknown>;
    return typeof key === "string" ? [{ key, content }] : [];
  });
};

const liveSections = (item: TaskResponseDto | undefined): SectionInput[] =>
  (item?.sections ?? []).map(({ key, materializedMarkdown }) => ({
    key,
    content: materializedMarkdown,
  }));

const textOf = (sections: readonly SectionInput[], key: string): string => {
  const content = sections.find((section) => section.key === key)?.content;
  return typeof content === "string" ? content.trim() : "";
};

const contentOf = (sections: readonly SectionInput[]) => ({
  goal: textOf(sections, "goal"),
  assumptions: textOf(sections, "assumptions"),
  checkedItems: sections.find(({ key }) => key === "requirements")?.content,
});

const decisionOf = ({ status }: ProposalResponseDto): TestsCardDecision => {
  if (status === ProposalStatus.Approved) {
    return "approved";
  }

  return status === ProposalStatus.Draft ? "waiting" : "rejected";
};

/** The live Test a proposal stands for, once there is one. */
export const liveTestIdOf = (
  entry: TestsCardEntry,
  proposal: ProposalResponseDto | null | undefined,
): string | null => {
  if (entry.testId) {
    return entry.testId;
  }

  return proposal?.status === ProposalStatus.Approved
    ? proposal.targetEntityId
    : null;
};

/** An approved Test this session did not propose, as it is now. */
const existingTestView = (
  entry: TestsCardEntry,
  liveRead: ProposalTargetRead<TaskResponseDto> | undefined,
): TestsCardView => {
  if (!liveRead || liveRead.state === "loading") {
    return { state: "loading", entry };
  }
  if (liveRead.state === "unavailable") {
    return { state: "unavailable", entry, reason: liveRead.failure.message };
  }

  const sections = liveSections(liveRead.item);
  return {
    state: "ready",
    entry,
    proposal: null,
    decision: "approved",
    testId: entry.testId,
    name: liveRead.item.name,
    ...contentOf(sections),
  };
};

/**
 * What the card shows for one Test. An approved Test shows its live content;
 * a waiting or rejected one shows what was proposed, over the live Test it
 * updates, so wording is always current and never a stored copy.
 */
export const resolveTestsCardView = (
  entry: TestsCardEntry,
  proposalRead: {
    proposal: ProposalResponseDto | null | undefined;
    isLoading: boolean;
    error: Error | null;
  },
  liveRead: ProposalTargetRead<TaskResponseDto> | undefined,
): TestsCardView => {
  if (entry.proposalId === null) {
    return existingTestView(entry, liveRead);
  }

  const { proposal, isLoading, error } = proposalRead;
  if (error) {
    return { state: "unavailable", entry, reason: error.message };
  }
  if (!proposal) {
    return isLoading
      ? { state: "loading", entry }
      : { state: "unavailable", entry, reason: "The proposal was not found." };
  }

  const decision = decisionOf(proposal);
  const testId = liveTestIdOf(entry, proposal);
  if (testId && liveRead?.state === "loading") {
    return { state: "loading", entry };
  }
  // An approved Test that can't be read shows its own message, never a stale proposal.
  if (decision === "approved" && liveRead?.state === "unavailable") {
    return {
      state: "unavailable",
      entry,
      reason: liveRead.failure.message,
    };
  }

  const live = liveRead?.state === "ready" ? liveRead.item : undefined;
  const proposed = readProposedSections(proposal.updates);
  const sections =
    decision === "approved"
      ? liveSections(live)
      : [
          ...liveSections(live).filter(
            ({ key }) => !proposed.some((section) => section.key === key),
          ),
          ...proposed,
        ];

  return {
    state: "ready",
    entry,
    proposal,
    decision,
    testId,
    name:
      (decision === "approved" ? live?.name : undefined) ??
      proposal.title ??
      live?.name ??
      "Test",
    ...contentOf(sections),
  };
};

/** Requirement keys (`featureId:requirementId`) a Test says it checks. */
export const requirementKeysOf = (checkedItems: unknown): string[] => {
  const read = readTestRequirementCitations(checkedItems);
  if (read.status !== "valid") {
    return [];
  }

  return read.citations
    .filter(isRequirementCitation)
    .map(({ featureId, requirementId }) =>
      gapKey({ featureId, itemId: requirementId }),
    );
};
