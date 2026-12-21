import {
  ProposalStatus,
  type ProposalResponseDto,
  type TaskResponseDto,
  type TestReportPayload,
} from "../../../api";
import type { ProposalTargetRead } from "../../../data/hooks/proposalTargetRead";
import {
  isRequirementCitation,
  readTestRequirementCitations,
} from "../../../utils/testItem";

export type TestsCardEntryKind = "new" | "updated";

/** One Test on the card, as the stored payload names it. */
export interface TestsCardEntry {
  proposalId: string;
  kind: TestsCardEntryKind;
  /** The existing Test an update changes; null for a new Test. */
  testId: string | null;
}

interface SectionInput {
  key: string;
  content: unknown;
}

/** Where a Test stands with the person, read from its proposal. */
export type TestsCardDecision = "waiting" | "approved" | "rejected";

export type TestsCardView =
  | { state: "loading"; entry: TestsCardEntry }
  | { state: "unavailable"; entry: TestsCardEntry; reason: string }
  | {
      state: "ready";
      entry: TestsCardEntry;
      proposal: ProposalResponseDto;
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
    goal: textOf(sections, "goal"),
    assumptions: textOf(sections, "assumptions"),
    checkedItems: sections.find(({ key }) => key === "requirements")?.content,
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
    .map(({ featureId, requirementId }) => `${featureId}:${requirementId}`);
};

/** A Test's latest result; Not run when it has none. */
export type TestsCardResult = TestReportPayload["outcome"] | "NOT_RUN";
