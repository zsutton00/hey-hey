import React, { useContext } from "react";
import {
  act,
  fireEvent,
  render as renderBare,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { createHeyTheme } from "../../../contexts/ThemeContext";

const render = (ui: React.ReactElement) =>
  renderBare(
    <ThemeProvider theme={createHeyTheme("light")}>{ui}</ThemeProvider>,
  );

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  InlineReconciliationBodyContext,
  ProposalReconciliationContext,
  ProposalReconciliationReview,
} from "../ProposalReconciliationReview";
import { invalidateProposalReconciliation } from "../reconciliationInvalidation";
import { records } from "../scopedResolution";
import { proposalsClient } from "../../../clients/serviceClients";
import type {
  ProposalResponseDto,
  ProposalReconciliationState,
} from "../../../api";
// Modal tests exercise the adapter; shared editor mention parsing is covered by its own suite.
vi.mock("../../SmarterTextAreaCard/SmarterTextAreaEditor", () => ({
  SmarterTextAreaEditor: ({
    initialValue,
    onChange,
    presentation,
  }: {
    initialValue: string;
    onChange: (value: string) => void;
    presentation: { contentEditableAriaLabel: string };
  }) => (
    <textarea
      aria-label={presentation.contentEditableAriaLabel}
      defaultValue={initialValue}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));
vi.mock("../../../data/hooks/useInvalidateProposalReview", () => ({
  useInvalidateProposalReview: () => vi.fn(),
}));
vi.mock("../../../data/hooks/useWorkItemTypes", async (importOriginal) => {
  const { withTypeReadMocks } = await import("../../../test/typeReadMocks");
  const factory: (original: typeof importOriginal) => unknown = () => ({
    useWorkItemTypes: () => ({
      workItemTypes: [
        {
          definition: {
            key: "STANDARD",
            sections: [],
            capabilities: { supportsSupersession: true },
            statuses: [
              {
                name: "BACKLOG",
                meaning: { kind: "CUSTOM" as const, text: "Backlog" },
              },
              { name: "QA", meaning: { kind: "IN_PROGRESS" as const } },
            ],
          },
        },
        {
          definition: {
            key: "FEATURE",
            sections: [
              {
                key: "requirements",
                label: "Requirements",
                kind: "json",
                schemaRef: "#/components/schemas/FeatureRequirementsSection",
              },
              { key: "description", label: "Description", kind: "markdown" },
              { key: "settings", label: "Settings", kind: "json" },
              { key: "preview", label: "Preview", kind: "html/css" },
            ],
          },
        },
      ],
      isLoading: false,
      error: null,
    }),
  });
  return withTypeReadMocks(
    (await factory(importOriginal)) as Record<string, unknown>,
    await vi.importActual("../../../data/hooks/useWorkItemTypes"),
  );
});
vi.mock("../../../data/hooks/useMentionEntitySearch", () => ({
  useMentionEntitySearch: () => ({ searchEntities: vi.fn() }),
}));
vi.mock("../../../clients/serviceClients", () => ({
  proposalsClient: {
    getProposalReconciliation: vi.fn(),
    createProposalReconciliationCandidate: vi.fn(),
  },
}));
vi.mock("../../ProposalDispatchers/FutureApplyFooter", () => ({
  FutureApplyFooter: () => <button disabled>Apply</button>,
}));
vi.mock("../AgentFixConfirmDialog", () => ({
  AgentFixConfirmDialog: ({
    proposal,
    item,
    onClose,
    onStarted,
  }: {
    proposal: ProposalResponseDto;
    item?: { path: string; label: string };
    onClose: () => void;
    onStarted: (request: object) => void;
  }) => (
    <div data-testid="proposal-agent-fix-confirm">
      Agent fix starts an agent session for {proposal.id}
      <button onClick={onClose}>Cancel</button>
      <button
        onClick={() => {
          onStarted({
            organizationId: "org",
            projectId: "project",
            agentSessionId: item ? "merge-session" : "session",
            conversationId: item ? "merge-conversation" : "conversation",
            payload: {
              promptType: item ? "proposal_item_merge" : "proposal_refiner",
              item,
            },
          });
          onClose();
        }}
      >
        {item ? `Launch merge of ${item.label}` : "Launch recorded session"}
      </button>
    </div>
  ),
}));
// The Ask agent conversation, as the conversation read would deliver it.
const agentMessages = vi.hoisted(() => {
  let messages: unknown[] = [];
  const listeners = new Set<() => void>();
  return {
    read: () => messages,
    write: (next: unknown[]) => {
      messages = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});
vi.mock("../../../data/hooks/useConversationMessages", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useConversationMessages: () => ({
      orderedData: useSyncExternalStore(
        agentMessages.subscribe,
        agentMessages.read,
      ),
    }),
  };
});
vi.mock("../../AgentSession/AgentConversationView", () => ({
  AgentConversationView: ({
    agentSessionId,
    conversationId,
    onProposalsAccepted,
  }: {
    agentSessionId: string;
    conversationId: string;
    onProposalsAccepted: () => void;
  }) => (
    <div>
      Conversation {conversationId} for {agentSessionId}
      <button onClick={onProposalsAccepted}>Accept proposed fix</button>
      <button onClick={onProposalsAccepted}>Reject proposed fix</button>
    </div>
  ),
}));
vi.mock("../ReconciliationRefinementReview", () => ({
  ReconciliationRefinementReview: ({
    onReviewed,
  }: {
    onReviewed: () => void;
  }) => <button onClick={onReviewed}>Review saved refinement</button>,
}));
vi.mock("../../SmarterTextAreaCard/MentionBadge", () => ({
  MentionBadgeInner: ({
    mention,
  }: {
    mention: { entityId: string; entityName: string };
  }) => <a href={`/items/${mention.entityId}`}>{mention.entityName}</a>,
}));
const proposal = {
  id: "proposal",
  targetEntityId: "target",
  targetEntityType: "TASK",
  action: "UPDATE",
  organizationId: "org",
  projectId: "project",
  updates: {},
  status: "DRAFT",
  updatedAt: "2026-09-28T00:00:00Z",
} as ProposalResponseDto;
const basis = {
  entityType: "TASK" as const,
  entityId: "target",
  version: "current",
  content: { type: "FEATURE", name: "Current", preserved: "Intervening work" },
};
const ready: ProposalReconciliationState = {
  status: "READY_FOR_REVIEW",
  currentBases: [basis],
  candidateRevisionId: "revision",
  conflictingPaths: [],
  writtenAt: "2026-09-27T00:00:00Z",
  interveningProposals: [],
  overlaps: [],
  revisions: [
    {
      id: "revision",
      proposalId: "proposal",
      source: "MERGE",
      bases: [basis],
      proposedResult: { name: "Candidate", preserved: "Intervening work" },
      intent: "Rename",
      createdAt: "2026-09-28T00:00:00Z",
    },
  ],
};
function Approve() {
  const review = useContext(ProposalReconciliationContext)!;
  return (
    <button disabled={review.approvalDisabled} onClick={review.submit}>
      Approve displayed revision
    </button>
  );
}
function InlineHost() {
  const body = useContext(InlineReconciliationBodyContext);
  return (
    <>
      <div>Proposal title and approval history</div>
      {body ?? <Approve />}
    </>
  );
}
function mount(state: ProposalReconciliationState, inlineBody = false) {
  vi.mocked(proposalsClient.getProposalReconciliation).mockResolvedValue({
    data: { data: state },
  } as never);
  const apply = vi.fn();
  render(
    <ProposalReconciliationReview
      proposal={proposal}
      onApply={apply}
      inlineBody={inlineBody}
    >
      {inlineBody ? <InlineHost /> : <Approve />}
    </ProposalReconciliationReview>,
  );
  return apply;
}
beforeEach(() => {
  vi.clearAllMocks();
  agentMessages.write([]);
});
describe("complete reconciliation review", () => {
  it("shows complete content and binds approval to the displayed immutable revision", async () => {
    const apply = mount(ready);
    await waitFor(() =>
      expect(screen.getByText("Approve displayed revision")).toBeEnabled(),
    );
    expect(
      screen.getByTestId("proposal-reconciliation-merged-result"),
    ).toBeVisible();
    expect(screen.queryByText(/"preserved"/)).toBeNull();
    fireEvent.click(screen.getByText("Approve displayed revision"));
    expect(apply).toHaveBeenCalledWith({
      reviewedReconciliationRevisionId: "revision",
    });
  });
  it("withdraws approval immediately when refreshed content has drifted", async () => {
    const apply = mount(ready);
    await waitFor(() =>
      expect(screen.getByText("Approve displayed revision")).toBeEnabled(),
    );
    vi.mocked(proposalsClient.getProposalReconciliation).mockResolvedValue({
      data: { data: { ...ready, status: "RECONCILIATION_REQUIRED" } },
    } as never);
    act(() => invalidateProposalReconciliation(proposal.id));
    await waitFor(() =>
      expect(
        screen.getByTestId("proposal-reconciliation-agent-fix"),
      ).toBeVisible(),
    );
    expect(screen.queryByText("Approve displayed revision")).toBeNull();
    expect(apply).not.toHaveBeenCalled();
  });
  it("shows a clean result on load without Merge or a replacement link", async () => {
    mount(ready);
    await screen.findByTestId("proposal-reconciliation-merged-result");
    expect(screen.queryByTestId("proposal-reconciliation-merge")).toBeNull();
    expect(
      screen.queryByTestId("proposal-reconciliation-open-replacement"),
    ).toBeNull();
    expect(
      proposalsClient.createProposalReconciliationCandidate,
    ).not.toHaveBeenCalled();
  });
  it("approves the reviewed result on the same standalone proposal", async () => {
    const apply = mount(ready);
    await waitFor(() =>
      expect(screen.getByText("Approve displayed revision")).toBeEnabled(),
    );
    expect(
      screen.queryByTestId("proposal-reconciliation-open-replacement"),
    ).toBeNull();
    fireEvent.click(screen.getByText("Approve displayed revision"));
    expect(apply).toHaveBeenCalledWith({
      reviewedReconciliationRevisionId: "revision",
    });
  });
  it("retains grouped Merge and replacement review", async () => {
    vi.mocked(proposalsClient.getProposalReconciliation).mockResolvedValue({
      data: { data: { ...ready, status: "RECONCILIATION_REQUIRED" } },
    } as never);
    vi.mocked(
      proposalsClient.createProposalReconciliationCandidate,
    ).mockResolvedValue({
      data: {
        data: {
          ...ready,
          replacementProposalId: "replacement",
          replacementGroupId: "group",
        },
      },
    } as never);
    const apply = vi.fn();
    render(
      <ProposalReconciliationReview grouped proposal={proposal} onApply={apply}>
        <Approve />
      </ProposalReconciliationReview>,
    );
    fireEvent.click(await screen.findByTestId("proposal-reconciliation-merge"));
    await screen.findByTestId("proposal-reconciliation-open-replacement");
    expect(screen.getByText("Approve displayed revision")).toBeDisabled();
    expect(apply).not.toHaveBeenCalled();
  });
  it("routes unsupported changes to Agent fix without enabling approval", async () => {
    mount({ ...ready, status: "AGENT_FIX_REQUIRED" });
    await screen.findByTestId("proposal-reconciliation-agent-fix");
    expect(screen.queryByTestId("proposal-reconciliation-merge")).toBeNull();
    expect(screen.queryByText("Approve displayed revision")).toBeNull();
  });
  it("explains both resolution choices without approving or applying", async () => {
    const apply = mount({ ...ready, status: "AGENT_FIX_REQUIRED" });
    const card = await screen.findByTestId("proposal-reconciliation-choices");
    expect(card).toHaveAttribute("data-tone", "needsAnswer");
    expect(card).toHaveTextContent("Choose sections:");
    expect(card).toHaveTextContent("Work with agent:");
    expect(card).toHaveTextContent(
      "Neither choice approves or applies anything.",
    );
    fireEvent.click(screen.getByTestId("proposal-reconciliation-agent-fix"));
    expect(screen.getByTestId("proposal-agent-fix-confirm")).toBeVisible();
    expect(screen.queryByText("Approve displayed revision")).toBeNull();
    expect(apply).not.toHaveBeenCalled();
  });
  it("warns that Agent fix starts a session instead of linking to the proposal page", async () => {
    const apply = mount({ ...ready, status: "AGENT_FIX_REQUIRED" });
    const button = await screen.findByTestId(
      "proposal-reconciliation-agent-fix",
    );
    expect(button).not.toHaveAttribute("href");
    expect(screen.queryByTestId("proposal-agent-fix-confirm")).toBeNull();
    fireEvent.click(button);
    expect(screen.getByTestId("proposal-agent-fix-confirm")).toHaveTextContent(
      "Agent fix starts an agent session for proposal",
    );
    fireEvent.click(screen.getByText("Cancel"));
    expect(screen.queryByTestId("proposal-agent-fix-confirm")).toBeNull();
    expect(screen.queryByText("Approve displayed revision")).toBeNull();
    expect(apply).not.toHaveBeenCalled();
  });
});

const intervening = {
  proposalId: "dessert",
  title: "Change the dessert",
  approvedById: "user",
  approvedByName: "Zac",
  approvedAt: "2026-09-27T12:00:00Z",
  changedPaths: ["sections.description"],
  overlappingPaths: [],
  changes: [{ path: "sections.description", before: "Cake", after: "Sorbet" }],
};

describe("out-of-date review", () => {
  it("shows the three-way review for disjoint drift without a changed-since list", async () => {
    mount({
      ...ready,
      status: "RECONCILIATION_REQUIRED",
      interveningProposals: Array.from({ length: 5 }, (_, index) => ({
        ...intervening,
        proposalId: `approval-${index}`,
      })),
    });
    expect(
      await screen.findByTestId("proposal-three-way-review"),
    ).toBeVisible();
    expect(screen.queryByTestId("proposal-reconciliation-heads-up")).toBeNull();
    expect(
      screen.queryByTestId("proposal-reconciliation-changed-since"),
    ).toBeNull();
    expect(screen.queryByText("Approve displayed revision")).toBeNull();
  });

  it("shows only the proposed change when reconciliation is not required", async () => {
    mount({ ...ready, interveningProposals: [intervening] });
    await waitFor(() =>
      expect(screen.getByText("Approve displayed revision")).toBeEnabled(),
    );
    expect(screen.queryByTestId("proposal-three-way-review")).toBeNull();
    expect(screen.queryByTestId("proposal-reconciliation-heads-up")).toBeNull();
    expect(
      screen.queryByTestId("proposal-reconciliation-changed-since"),
    ).toBeNull();
  });

  it("shows overlapping values side by side and keeps Approve and Merge unavailable", async () => {
    mount({
      ...ready,
      status: "RECONCILIATION_REQUIRED",
      currentBases: [
        { ...basis, content: { ...basis.content, status: "ACTIVE" } },
      ],
      revisions: [
        { ...ready.revisions[0], proposedResult: { status: "COMPLETED" } },
      ],
      conflictingPaths: ["status"],
      interveningProposals: [
        {
          ...intervening,
          changedPaths: ["status"],
          overlappingPaths: ["status"],
        },
      ],
      overlaps: [
        {
          path: "status",
          currentValue: "ACTIVE",
          proposedValue: "COMPLETED",
          interveningProposalId: "dessert",
        },
      ],
    });
    const overlap = await screen.findByTestId("proposal-three-way-review");
    expect(overlap).toHaveTextContent("ACTIVE");
    expect(overlap).toHaveTextContent("COMPLETED");
    expect(screen.queryByText("Approval history")).toBeNull();
    expect(
      screen.getByTestId("proposal-reconciliation-edit-by-hand"),
    ).toBeVisible();
    expect(screen.queryByTestId("proposal-reconciliation-merge")).toBeNull();
    expect(
      screen.queryByTestId("proposal-reconciliation-merged-result"),
    ).toBeNull();
    expect(screen.queryByText("Approve displayed revision")).toBeNull();
  });

  it("shows no out-of-date review on an approved proposal", async () => {
    const apply = vi.fn();
    render(
      <ProposalReconciliationReview
        proposal={{ ...proposal, status: "APPROVED" } as ProposalResponseDto}
        onApply={apply}
      >
        <div>Approved content</div>
      </ProposalReconciliationReview>,
    );
    expect(screen.getByText("Approved content")).toBeVisible();
    expect(screen.queryByTestId("proposal-reconciliation-review")).toBeNull();
    expect(proposalsClient.getProposalReconciliation).not.toHaveBeenCalled();
  });
});

describe("approved future recovery", () => {
  it("does not nest a pending correction inside the current future review", async () => {
    vi.mocked(proposalsClient.getProposalReconciliation).mockResolvedValue({
      data: {
        data: {
          ...ready,
          status: "RECONCILIATION_REQUIRED",
          replacementProposalId: "pending-correction",
        },
      },
    } as never);
    render(
      <ProposalReconciliationReview
        proposal={
          {
            ...proposal,
            action: "VERSIONED_UPDATE",
            status: "APPROVED",
            reviewedFuture: { outcome: "STAGED" },
          } as ProposalResponseDto
        }
        onApply={vi.fn()}
      >
        <span>Previously approved</span>
      </ProposalReconciliationReview>,
    );
    await screen.findByTestId("proposal-three-way-review");
    expect(
      screen.getAllByTestId("proposal-reconciliation-stages"),
    ).toHaveLength(1);
    expect(screen.queryByText("Review saved refinement")).toBeNull();
    expect(screen.queryByText("Review the fix")).toBeNull();
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
    expect(screen.queryByText("Approval history")).toBeNull();
    expect(
      screen.getByTestId("proposal-reconciliation-edit-by-hand"),
    ).toBeVisible();
  });
  it("shows no suggestion cards or decisions even when the state carries old suggestions", async () => {
    const suggestion = {
      organizationId: "org",
      projectId: "project",
      proposalId: "proposal",
      candidateRevisionId: "revision",
      proposedResult: { name: "Suggested" },
      createdAt: "2026-09-28T00:00:00Z",
    };
    vi.mocked(proposalsClient.getProposalReconciliation).mockResolvedValue({
      data: {
        data: {
          ...ready,
          status: "RECONCILIATION_REQUIRED",
          suggestions: [
            {
              ...suggestion,
              id: "retired",
              status: "RETIRED",
              legacyProposalId: "old",
            },
            {
              ...suggestion,
              id: "pending",
              status: "PENDING",
              legacyProposalId: "old-2",
            },
            {
              ...suggestion,
              id: "agent",
              status: "PENDING",
              messageId: "message",
            },
          ],
        },
      },
    } as never);
    render(
      <ProposalReconciliationReview
        proposal={
          {
            ...proposal,
            action: "VERSIONED_UPDATE",
            status: "APPROVED",
            reviewedFuture: { outcome: "STAGED" },
          } as ProposalResponseDto
        }
        onApply={vi.fn()}
      >
        <span>Previously approved</span>
      </ProposalReconciliationReview>,
    );
    await screen.findByTestId("proposal-three-way-review");
    expect(screen.queryByTestId("proposal-suggestion-review")).toBeNull();
    expect(screen.queryByTestId("proposal-suggestion-accept")).toBeNull();
    expect(screen.queryByTestId("proposal-suggestion-reject")).toBeNull();
  });
  it("goes straight to ordinary review when the future and later changes touch different content", async () => {
    vi.mocked(proposalsClient.getProposalReconciliation).mockResolvedValue({
      data: {
        data: {
          ...ready,
          status: "CURRENT",
          interveningProposals: [intervening],
          mergedResult: {
            name: "Candidate",
            preserved: "Intervening work",
          },
        },
      },
    } as never);
    render(
      <ProposalReconciliationReview
        proposal={
          {
            ...proposal,
            action: "VERSIONED_UPDATE",
            status: "APPROVED",
            reviewedFuture: { outcome: "STAGED" },
          } as ProposalResponseDto
        }
        onApply={vi.fn()}
      >
        <span>Saved comparison</span>
      </ProposalReconciliationReview>,
    );
    const notice = await screen.findByTestId(
      "proposal-reconciliation-clean-merge",
    );
    expect(notice).toHaveTextContent("Change the dessert");
    expect(notice).toHaveTextContent(/Written Sep/);
    const history = within(notice).getByTestId(
      "proposal-reconciliation-intervening-diff",
    );
    expect(history.closest("details")).not.toHaveAttribute("open");
    fireEvent.click(history);
    expect(history.closest("details")).toHaveAttribute("open");
    expect(within(notice).getByText("Cake")).toBeVisible();
    expect(within(notice).getByText("Sorbet")).toBeVisible();
    expect(screen.getByText("Saved comparison")).toBeVisible();
    expect(screen.queryByTestId("proposal-three-way-review")).toBeNull();
    expect(screen.queryByTestId("proposal-reconciliation-choices")).toBeNull();
    expect(screen.queryByTestId("proposal-reconciliation-stages")).toBeNull();
    expect(screen.queryByText(/already matches/)).toBeNull();
    expect(
      proposalsClient.createProposalReconciliationCandidate,
    ).not.toHaveBeenCalled();
  });
  it("shows a verified match without conflict controls", async () => {
    mount({ ...ready, alreadyMatches: true });

    expect(await screen.findByText(/already matches/)).toBeVisible();
    expect(screen.queryByTestId("proposal-reconciliation-choices")).toBeNull();
    expect(screen.queryByTestId("proposal-three-way-review")).toBeNull();
    expect(screen.queryByTestId("proposal-reconciliation-stages")).toBeNull();
  });
  it("never claims a match or offers Merge on a future conflict with no located overlap", async () => {
    vi.mocked(proposalsClient.getProposalReconciliation).mockResolvedValue({
      data: {
        data: { ...ready, status: "RECONCILIATION_REQUIRED", overlaps: [] },
      },
    } as never);
    render(
      <ProposalReconciliationReview
        proposal={
          {
            ...proposal,
            action: "VERSIONED_UPDATE",
            status: "APPROVED",
            reviewedFuture: { outcome: "STAGED" },
          } as ProposalResponseDto
        }
        onApply={vi.fn()}
      >
        <span>Saved comparison</span>
      </ProposalReconciliationReview>,
    );
    const review = await screen.findByTestId("proposal-three-way-review");
    // The differing field is shown for decision instead of a false match.
    expect(within(review).getByRole("heading", { name: "Name" })).toBeVisible();
    expect(review).not.toHaveTextContent(/already matches/);
    expect(screen.queryByTestId("proposal-reconciliation-merge")).toBeNull();
    expect(
      screen.getByTestId("proposal-reconciliation-edit-by-hand"),
    ).toBeVisible();
  });
  it("exposes manual resolution after earlier approval and submits the displayed bases and future revision", async () => {
    const future = {
      ...proposal,
      action: "VERSIONED_UPDATE",
      status: "APPROVED",
      reviewedFuture: {
        outcome: "STAGED",
        latestProposalId: proposal.id,
        baseline: { content: basis.content },
        result: ready.revisions[0].proposedResult,
      },
    } as unknown as ProposalResponseDto;
    const stale = {
      ...ready,
      status: "RECONCILIATION_REQUIRED",
      futureRevision: 3,
      overlaps: [],
    } as ProposalReconciliationState;
    vi.mocked(proposalsClient.getProposalReconciliation).mockResolvedValue({
      data: { data: stale },
    } as never);
    vi.mocked(
      proposalsClient.createProposalReconciliationCandidate,
    ).mockResolvedValue({
      data: { data: ready },
    } as never);
    render(
      <ProposalReconciliationReview proposal={future} onApply={vi.fn()}>
        <span>Saved comparison</span>
      </ProposalReconciliationReview>,
    );
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit", exact: true }));
    fireEvent.change(screen.getByLabelText("Merged content"), {
      target: { value: "Resolved by hand" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save edit" }));
    fireEvent.click(screen.getByTestId("proposal-reconciliation-manual-save"));
    await waitFor(() =>
      expect(
        proposalsClient.createProposalReconciliationCandidate,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          createProposalReconciliationCandidate: {
            method: "MANUAL",
            expectedFutureRevision: 3,
            expectedCandidateRevisionId: stale.candidateRevisionId,
            expectedCurrentBases: stale.currentBases,
            proposedResult: {
              name: "Resolved by hand",
              preserved: "Intervening work",
            },
          },
        }),
      ),
    );
    expect(
      await screen.findByTestId("proposal-reconciliation-stages"),
    ).toHaveTextContent("Resolve conflict");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.queryByTestId("proposal-reconciliation-open-replacement"),
    ).toBeNull();
    expect(screen.getByText("Saved comparison")).toBeVisible();
    expect(screen.queryByTestId("proposal-three-way-review")).toBeNull();
    expect(
      screen.getByText(/Proposal updated; reconciliation resolved/),
    ).toBeVisible();
  });
  it("discards modal edits on Cancel before preparing the result", async () => {
    mount({ ...ready, status: "RECONCILIATION_REQUIRED" });
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit", exact: true }));
    fireEvent.change(screen.getByLabelText("Merged content"), {
      target: { value: "Discard this" },
    });
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Discard this")).toBeNull();
    expect(
      proposalsClient.createProposalReconciliationCandidate,
    ).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Edit", exact: true }));
    expect(screen.getByLabelText("Merged content")).toHaveValue("Candidate");
  });
  it("cancels manual editing without submitting", async () => {
    mount({ ...ready, status: "RECONCILIATION_REQUIRED" });
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
    );
    fireEvent.click(screen.getByText("Cancel"));
    expect(
      screen.queryByTestId("proposal-reconciliation-manual-editor"),
    ).toBeNull();
    expect(
      proposalsClient.createProposalReconciliationCandidate,
    ).not.toHaveBeenCalled();
  });
});

const requirement = (id: string, statement: string, group?: string) => ({
  id,
  statement,
  ...(group ? { group } : {}),
  designedBy: [],
  contracts: [],
  fulfilledBy: [
    {
      entityType: "TASK",
      entityId: "00000000-0000-4000-8000-000000000099",
      entityTitle: "Implement readable review",
    },
  ],
});
const first = requirement(
  "00000000-0000-4000-8000-000000000001",
  "Show dated history",
  "Review",
);
const unchanged = requirement(
  "00000000-0000-4000-8000-000000000002",
  "Preserve explicit Apply",
  "Application",
);
const intended = {
  ...first,
  statement: "Show readable dated history",
  group: "Recovery",
};

it("shows only conflicting requirements as decisions", async () => {
  const added = requirement(
    "00000000-0000-4000-8000-000000000003",
    "Show import progress",
  );
  const original = { ...first, statement: "Original history" };
  const content = (records: ReturnType<typeof requirement>[]) => ({
    type: "FEATURE",
    sections: { requirements: { records } },
  });
  const stale: ProposalReconciliationState = {
    ...ready,
    status: "RECONCILIATION_REQUIRED",
    currentBases: [{ ...basis, content: content([first, unchanged]) }],
    revisions: [
      {
        ...ready.revisions[0],
        bases: [{ ...basis, content: content([original, unchanged]) }],
        proposedResult: content([intended, unchanged, added]),
      },
    ],
    conflictingPaths: [`sections.requirements.records.${first.id}`],
    overlaps: [
      {
        path: `sections.requirements.records.${first.id}`,
        currentValue: [first, unchanged],
        proposedValue: [intended, unchanged, added],
        interveningProposalId: null,
      },
    ],
  };
  const apply = mount(stale);
  const comparison = await screen.findByTestId("proposal-three-way-review");
  expect(comparison).toHaveTextContent("When this was proposed");
  expect(comparison).toHaveTextContent("Current");
  expect(screen.queryByTestId("proposal-reconciliation-heads-up")).toBeNull();
  expect(comparison).toHaveTextContent("been applied since this was proposed");
  expect(comparison).toHaveTextContent(
    "prevent applying it without confirmation",
  );
  expect(comparison).toHaveTextContent("Proposal");
  expect(comparison).toHaveTextContent("Original history");
  expect(comparison).not.toHaveTextContent(added.statement);
  expect(comparison).not.toHaveTextContent(unchanged.statement);
  const cells = comparison.querySelectorAll(
    `[data-testid="three-way-requirement-cell"][data-requirement-id="${first.id}"]`,
  );
  expect(cells).toHaveLength(3);
  expect(cells[1]).toHaveTextContent("Review");
  expect(cells[2]).toHaveTextContent("Recovery");
  expect(comparison.querySelector("a")).toHaveAttribute(
    "href",
    "/items/00000000-0000-4000-8000-000000000099",
  );
  expect(screen.queryByText("Future under review")).toBeNull();
  expect(screen.queryByText("What’s changed since the baseline")).toBeNull();
  expect(cells[1]).toHaveTextContent(first.statement);
  expect(cells[2]).toHaveTextContent(intended.statement);
  expect(screen.queryByText("Approve displayed revision")).toBeNull();
  expect(apply).not.toHaveBeenCalled();
});

it("uses three-way Design Doc review without a separate changed-since list", async () => {
  vi.mocked(proposalsClient.getProposalReconciliation).mockResolvedValue({
    data: {
      data: {
        ...ready,
        status: "RECONCILIATION_REQUIRED",
        interveningProposals: [intervening],
      },
    },
  } as never);
  render(
    <ProposalReconciliationReview
      proposal={
        { ...proposal, targetEntityType: "DESIGN_DOC" } as ProposalResponseDto
      }
      onApply={vi.fn()}
    >
      <Approve />
    </ProposalReconciliationReview>,
  );
  expect(await screen.findByTestId("proposal-three-way-review")).toBeVisible();
  expect(
    screen.queryByTestId("proposal-reconciliation-changed-since"),
  ).toBeNull();
});

describe("same-page staged recovery", () => {
  const conflict = {
    ...ready,
    status: "AGENT_FIX_REQUIRED" as const,
    currentBases: [
      { ...basis, content: { ...basis.content, name: "Current name" } },
    ],
    revisions: [
      { ...ready.revisions[0], proposedResult: { name: "Future name" } },
    ],
    overlaps: [
      {
        path: "name",
        currentValue: "Current name",
        proposedValue: "Future name",
        interveningProposalId: null,
      },
    ],
  };
  it.each(["Accept proposed fix", "Reject proposed fix"])(
    "keeps the conflict beside the agent until a persisted review outcome: %s",
    async (action) => {
      const apply = mount(conflict);
      fireEvent.click(
        await screen.findByTestId("proposal-reconciliation-agent-fix"),
      );
      fireEvent.click(screen.getByText("Launch recorded session"));
      const panel = await screen.findByTestId(
        "proposal-reconciliation-agent-panel",
      );
      await waitFor(() =>
        expect(panel).toHaveTextContent(
          "Conversation conversation for session",
        ),
      );
      expect(screen.getByTestId("proposal-three-way-review")).toHaveTextContent(
        "Current name",
      );
      expect(screen.queryByText("Approve displayed revision")).toBeNull();
      expect(
        within(screen.getByTestId("proposal-reconciliation-stages")).getByText(
          "Resolve conflict",
        ),
      ).toBeVisible();
      const result = action === "Accept proposed fix" ? ready : conflict;
      vi.mocked(proposalsClient.getProposalReconciliation).mockResolvedValue({
        data: { data: result },
      } as never);
      const readsBefore = vi.mocked(proposalsClient.getProposalReconciliation)
        .mock.calls.length;
      fireEvent.click(within(panel).getByText(action));
      await waitFor(() =>
        expect(proposalsClient.getProposalReconciliation).toHaveBeenCalledTimes(
          readsBefore + 1,
        ),
      );
      if (action === "Accept proposed fix") {
        await waitFor(() =>
          expect(screen.getByText("Approve displayed revision")).toBeEnabled(),
        );
        expect(screen.queryByTestId("proposal-three-way-review")).toBeNull();
        expect(
          screen.getByTestId("proposal-reconciliation-stages"),
        ).toHaveTextContent("Apply");
        // Another writer can still send the same page back to Resolve.
        vi.mocked(proposalsClient.getProposalReconciliation).mockResolvedValue({
          data: { data: conflict },
        } as never);
        act(() => invalidateProposalReconciliation(proposal.id));
        await screen.findByTestId("proposal-three-way-review");
      }
      expect(screen.queryByText("Approve displayed revision")).toBeNull();
      expect(apply).not.toHaveBeenCalled();
    },
  );
  it("renders manual previews through registered section presentation", async () => {
    const sections = (
      settings: object,
      unknown: object,
      description: string,
    ) => ({
      sections: {
        settings,
        unregistered: unknown,
        description,
        preview: { html: `<main>${description}</main>`, css: "" },
      },
    });
    const live = sections({ mode: "live" }, { a: 1 }, "Live text");
    const intended = sections({ mode: "proposed" }, { a: 2 }, "Proposed text");
    mount({
      ...conflict,
      currentBases: [{ ...basis, content: { ...basis.content, ...live } }],
      revisions: [{ ...ready.revisions[0], proposedResult: intended }],
      overlaps: ["settings", "unregistered", "description", "preview"].map(
        (key) => ({
          path: `sections.${key}`,
          currentValue: live.sections[key as keyof typeof live.sections],
          proposedValue:
            intended.sections[key as keyof typeof intended.sections],
          interveningProposalId: null,
        }),
      ),
    });
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
    );
    const editor = screen.getByTestId("proposal-reconciliation-manual-editor");
    const items = within(editor).getAllByTestId("resolution-item");
    const item = (label: string) =>
      items.find((entry) => within(entry).queryByText(label))!;
    const settings = within(item("Settings"));
    expect(settings.getAllByTestId("json-section-renderer")).toHaveLength(2);
    expect(settings.queryByText(/specialized presentation/)).toBeNull();
    const description = within(item("Description"));
    expect(description.getByText("Live text")).toBeVisible();
    expect(description.getByText("Proposed text")).toBeVisible();
    expect(
      within(item("Section change")).getAllByText(
        "This content requires its specialized presentation.",
      ),
    ).toHaveLength(2);
    fireEvent.click(
      settings.getByRole("button", { name: "Edit", exact: true }),
    );
    const json = screen.getByRole("textbox", { name: "Merged JSON" });
    fireEvent.change(json, { target: { value: "{" } });
    expect(screen.getByRole("button", { name: "Save edit" })).toBeDisabled();
    fireEvent.change(json, { target: { value: '{"mode":"merged"}' } });
    fireEvent.click(screen.getByRole("button", { name: "Save edit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(settings.getByRole("radio", { name: "Use merged" })).toBeChecked();
    const preview = within(item("Preview"));
    fireEvent.click(preview.getByRole("button", { name: "Edit", exact: true }));
    fireEvent.click(
      screen.getByRole("button", { name: "Edit HTML/CSS source" }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "HTML source" }), {
      target: { value: "<main>Merged</main>" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save edit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(preview.getByRole("radio", { name: "Use merged" })).toBeChecked();
    expect(
      proposalsClient.createProposalReconciliationCandidate,
    ).not.toHaveBeenCalled();
    vi.mocked(
      proposalsClient.createProposalReconciliationCandidate,
    ).mockResolvedValue({
      data: { data: ready },
    } as never);
    fireEvent.click(screen.getByTestId("proposal-reconciliation-manual-save"));
    await waitFor(() =>
      expect(
        proposalsClient.createProposalReconciliationCandidate,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          createProposalReconciliationCandidate: expect.objectContaining({
            proposedResult: expect.objectContaining({
              sections: expect.objectContaining({
                settings: { mode: "merged" },
                preview: expect.objectContaining({
                  html: "<main>Merged</main>",
                  css: "",
                }),
              }),
            }),
          }),
        }),
      ),
    );
  });
  it("scrolls the conversation panel into view once when Agent fix starts", async () => {
    const scrollIntoView = vi.mocked(Element.prototype.scrollIntoView);
    mount(conflict);
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-agent-fix"),
    );
    expect(scrollIntoView).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Launch recorded session"));
    await screen.findByTestId("proposal-reconciliation-agent-panel");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("proposal-reconciliation-edit-by-hand"));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });
  it("keeps the agent conversation open during manual editing", async () => {
    mount(conflict);
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-agent-fix"),
    );
    fireEvent.click(screen.getByText("Launch recorded session"));
    await screen.findByTestId("proposal-reconciliation-agent-panel");
    fireEvent.click(screen.getByTestId("proposal-reconciliation-edit-by-hand"));
    expect(
      screen.getByTestId("proposal-reconciliation-agent-panel"),
    ).toBeVisible();
    expect(
      screen.getByTestId("proposal-reconciliation-manual-editor"),
    ).toBeVisible();
    expect(screen.queryByTestId("proposal-three-way-review")).toBeNull();
  });
  it("replaces the inline review while keeping its host chrome", async () => {
    mount(conflict, true);
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
    );
    expect(
      screen.getByTestId("proposal-reconciliation-manual-editor"),
    ).toBeVisible();
    expect(
      screen.getByText("Proposal title and approval history"),
    ).toBeVisible();
    expect(screen.queryByTestId("proposal-three-way-review")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel", exact: true }),
    );
    expect(screen.getByTestId("proposal-three-way-review")).toBeVisible();
  });
  it("keeps Current and Proposal fixed while choosing, and keeps a hand merge when switching away and back", async () => {
    mount(conflict);
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
    );
    const item = screen.getByRole("group", { name: "Name" });
    const version = (choice: string) =>
      item.querySelector(
        `[data-testid="resolution-version"][data-version="${choice}"]`,
      )!;
    const current = within(item).getByRole("radio", { name: "Use current" });
    const proposed = within(item).getByRole("radio", { name: "Use proposal" });
    expect(proposed).toBeChecked();
    expect(version("proposal")).toHaveAttribute("data-selected", "true");

    fireEvent.click(current);
    expect(current).toBeChecked();
    expect(proposed).not.toBeChecked();
    expect(version("current")).toHaveAttribute("data-selected", "true");
    // Choosing never rewrites either version, so both stay comparable.
    expect(version("current")).toHaveTextContent("Current name");
    expect(version("proposal")).toHaveTextContent("Future name");
    expect(
      within(item).queryByRole("radio", { name: "Use merged" }),
    ).toBeNull();

    fireEvent.click(within(item).getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Merged content")).toHaveValue("Current name");
    fireEvent.change(screen.getByLabelText("Merged content"), {
      target: { value: "Merged name" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save edit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const merged = within(item).getByRole("radio", { name: "Use merged" });
    expect(merged).toBeChecked();
    expect(version("merged")).toHaveTextContent("Merged name");
    expect(version("current")).toHaveTextContent("Current name");
    expect(version("proposal")).toHaveTextContent("Future name");

    fireEvent.click(proposed);
    expect(proposed).toBeChecked();
    expect(version("merged")).toHaveTextContent("Merged name");
    fireEvent.click(merged);
    expect(merged).toBeChecked();
    expect(
      proposalsClient.createProposalReconciliationCandidate,
    ).not.toHaveBeenCalled();

    vi.mocked(
      proposalsClient.createProposalReconciliationCandidate,
    ).mockResolvedValue({ data: { data: ready } } as never);
    fireEvent.click(screen.getByTestId("proposal-reconciliation-manual-save"));
    await waitFor(() =>
      expect(
        proposalsClient.createProposalReconciliationCandidate,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          createProposalReconciliationCandidate: expect.objectContaining({
            method: "MANUAL",
            proposedResult: { name: "Merged name" },
          }),
        }),
      ),
    );
  });
  it("names additions and removals by what will happen and saves the chosen requirements", async () => {
    const added = requirement(
      "00000000-0000-4000-8000-000000000003",
      "Added requirement",
    );
    const dropped = requirement(
      "00000000-0000-4000-8000-000000000004",
      "Requirement the proposal removes",
    );
    const content = (records: ReturnType<typeof requirement>[]) => ({
      type: "FEATURE",
      sections: { requirements: { records } },
    });
    mount({
      ...conflict,
      currentBases: [{ ...basis, content: content([first, dropped]) }],
      revisions: [
        {
          ...ready.revisions[0],
          bases: [
            {
              ...basis,
              content: content([{ ...first, statement: "Original" }, dropped]),
            },
          ],
          proposedResult: content([intended, added]),
        },
      ],
      conflictingPaths: ["sections.requirements"],
      overlaps: [
        {
          path: "sections.requirements",
          currentValue: content([first, dropped]).sections.requirements,
          proposedValue: content([intended, added]).sections.requirements,
          interveningProposalId: null,
        },
      ],
    });
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
    );
    const items = screen.getAllByRole("group", { name: "Requirement" });
    const itemWith = (text: string) =>
      items.find((entry) => within(entry).queryAllByText(text).length > 0)!;
    const change = itemWith(intended.statement);
    expect(
      within(change).getByRole("radio", { name: "Use proposal" }),
    ).toBeChecked();
    fireEvent.click(within(change).getByRole("radio", { name: "Use current" }));

    const addition = itemWith(added.statement);
    expect(addition).toHaveTextContent("Not in the current version.");
    expect(
      within(addition).getByRole("radio", { name: "Add it" }),
    ).toBeChecked();
    fireEvent.click(
      within(addition).getByRole("radio", { name: "Leave it out" }),
    );
    expect(
      within(addition).getByRole("radio", { name: "Leave it out" }),
    ).toBeChecked();

    const removal = itemWith(dropped.statement);
    expect(removal).toHaveTextContent("Not in the proposal.");
    expect(
      within(removal).getByRole("radio", { name: "Remove it" }),
    ).toBeChecked();
    fireEvent.click(within(removal).getByRole("radio", { name: "Keep it" }));

    vi.mocked(
      proposalsClient.createProposalReconciliationCandidate,
    ).mockResolvedValue({ data: { data: ready } } as never);
    fireEvent.click(screen.getByTestId("proposal-reconciliation-manual-save"));
    await waitFor(() =>
      expect(
        proposalsClient.createProposalReconciliationCandidate,
      ).toHaveBeenCalled(),
    );
    const saved = vi.mocked(
      proposalsClient.createProposalReconciliationCandidate,
    ).mock.calls[0]![0].createProposalReconciliationCandidate as {
      proposedResult: { sections: { requirements: unknown } };
    };
    const statements = (
      records(saved.proposedResult.sections.requirements) ?? []
    ).map((record) => record.statement);
    expect(statements).toEqual(
      expect.arrayContaining([first.statement, dropped.statement]),
    );
    expect(statements).not.toContain(added.statement);
    expect(statements).not.toContain(intended.statement);
  });
  it("returns an agent's merge for one item to the Merged card without saving, and shows a failed run with Try again", async () => {
    mount(conflict);
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
    );
    const item = screen.getByRole("group", { name: "Name" });
    fireEvent.click(within(item).getByRole("button", { name: "Ask agent" }));
    fireEvent.click(screen.getByText("Launch merge of Name"));
    const panel = await screen.findByTestId(
      "proposal-reconciliation-agent-panel",
    );
    expect(panel).toHaveTextContent("Ask agent");
    await waitFor(() =>
      expect(panel).toHaveTextContent(
        "Conversation merge-conversation for merge-session",
      ),
    );
    expect(
      within(item).getByTestId("resolution-agent-status"),
    ).toHaveTextContent("An agent is merging this item");
    expect(
      within(item).getByRole("button", { name: "Ask agent" }),
    ).toBeDisabled();

    act(() =>
      agentMessages.write([
        {
          id: "merge-1",
          type: "SYSTEM",
          status: "OPEN",
          data: {
            type: "AGENT",
            response: "Merged version ready in the editor.",
            proposalItemMerge: { path: "name", value: "Agent name" },
          },
        },
      ]),
    );
    const merged = await within(item).findByRole("radio", {
      name: "Use merged",
    });
    expect(merged).toBeChecked();
    expect(item).toHaveTextContent("Agent name");
    expect(item).toHaveTextContent("Current name");
    expect(item).toHaveTextContent("Future name");

    // A revised merge from the same conversation replaces the Merged card.
    act(() =>
      agentMessages.write([
        ...agentMessages.read(),
        {
          id: "merge-2",
          type: "SYSTEM",
          status: "OPEN",
          data: {
            type: "AGENT",
            response: "Merged version ready in the editor.",
            proposalItemMerge: { path: "name", value: "Revised agent name" },
          },
        },
      ]),
    );
    await waitFor(() => expect(item).toHaveTextContent("Revised agent name"));

    act(() =>
      agentMessages.write([
        ...agentMessages.read(),
        {
          id: "failed-turn",
          type: "SYSTEM",
          status: "FAILED",
          data: { type: "ERROR", response: "The provider stopped." },
        },
      ]),
    );
    const failure = await within(item).findByTestId("resolution-agent-failed");
    expect(failure).toHaveTextContent("The provider stopped.");
    // The earlier merge stays chosen.
    expect(
      within(item).getByRole("radio", { name: "Use merged" }),
    ).toBeChecked();
    fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
    expect(screen.getByText("Launch merge of Name")).toBeVisible();
    fireEvent.click(
      within(screen.getByTestId("proposal-agent-fix-confirm")).getByText(
        "Cancel",
      ),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Cancel", exact: true }),
    );
    expect(
      screen.queryByTestId("proposal-reconciliation-agent-panel"),
    ).toBeNull();
    expect(
      proposalsClient.createProposalReconciliationCandidate,
    ).not.toHaveBeenCalled();
    // Cancel discarded the merge: the editor starts from the saved proposal again.
    fireEvent.click(screen.getByTestId("proposal-reconciliation-edit-by-hand"));
    expect(screen.queryByRole("radio", { name: "Use merged" })).toBeNull();
  });
  it("keeps a hand edit when the agent asked about the same item answers later", async () => {
    mount(conflict);
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
    );
    const item = screen.getByRole("group", { name: "Name" });
    fireEvent.click(within(item).getByRole("button", { name: "Ask agent" }));
    fireEvent.click(screen.getByText("Launch merge of Name"));
    fireEvent.click(within(item).getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Merged content"), {
      target: { value: "My own name" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save edit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(item).queryByTestId("resolution-agent-status")).toBeNull();
    act(() =>
      agentMessages.write([
        {
          id: "late",
          type: "SYSTEM",
          status: "OPEN",
          data: {
            type: "AGENT",
            response: "Merged version ready in the editor.",
            proposalItemMerge: { path: "name", value: "Agent name" },
          },
        },
      ]),
    );
    expect(item).toHaveTextContent("My own name");
    expect(item).not.toHaveTextContent("Agent name");
  });
  it("offers only the item type's own statuses plus Archived when resolving a status", async () => {
    const statusBasis = {
      ...basis,
      content: { type: "STANDARD", name: "Same", status: "BACKLOG" },
    };
    mount({
      ...conflict,
      currentBases: [statusBasis],
      revisions: [{ ...ready.revisions[0], proposedResult: { status: "QA" } }],
      overlaps: [
        {
          path: "status",
          currentValue: "BACKLOG",
          proposedValue: "QA",
          interveningProposalId: null,
        },
      ],
    });
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
    );
    const statusItem = screen
      .getAllByTestId("resolution-item")
      .find((item) => within(item).queryByText("Status"))!;
    expect(within(statusItem).getAllByText("QA").length).toBeGreaterThan(0);

    fireEvent.click(
      within(statusItem).getByRole("button", { name: "Edit", exact: true }),
    );
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "Status" }));

    const options = within(screen.getByRole("listbox"))
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(options).toEqual(["BACKLOG", "QA", "Archived"]);
  });
  it("replaces the conflict review with the editor and restores it on Cancel", async () => {
    mount(conflict);
    fireEvent.click(
      await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByTestId("proposal-reconciliation-manual-editor"),
    ).toBeVisible();
    for (const testId of [
      "proposal-three-way-review",
      "proposal-reconciliation-edit-by-hand",
      "proposal-reconciliation-agent-fix",
      "proposal-reconciliation-stages",
      "proposal-reconciliation-heads-up",
    ]) {
      expect(screen.queryByTestId(testId)).toBeNull();
    }
    expect(screen.queryByText("Approve displayed revision")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Use current" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel", exact: true }),
    );
    expect(screen.getByTestId("proposal-three-way-review")).toHaveTextContent(
      "Future name",
    );
    expect(screen.getByTestId("proposal-reconciliation-stages")).toBeVisible();
    expect(screen.queryByText("Approve displayed revision")).toBeNull();
    fireEvent.click(screen.getByTestId("proposal-reconciliation-edit-by-hand"));
    expect(screen.getByRole("radio", { name: "Use proposal" })).toBeChecked();
    expect(
      proposalsClient.createProposalReconciliationCandidate,
    ).not.toHaveBeenCalled();
  });
});

it("saves a manually edited design-document status without a work-item definition", async () => {
  const state: ProposalReconciliationState = {
    ...ready,
    status: "RECONCILIATION_REQUIRED",
    currentBases: [
      { ...basis, entityType: "DESIGN_DOC", content: { status: "DRAFT" } },
    ],
    revisions: [{ ...ready.revisions[0], proposedResult: { status: "READY" } }],
    conflictingPaths: ["status"],
    overlaps: [
      {
        path: "status",
        currentValue: "DRAFT",
        proposedValue: "READY",
        interveningProposalId: null,
      },
    ],
  };
  vi.mocked(proposalsClient.getProposalReconciliation).mockResolvedValue({
    data: { data: state },
  } as never);
  vi.mocked(
    proposalsClient.createProposalReconciliationCandidate,
  ).mockResolvedValue({ data: { data: ready } } as never);
  render(
    <ProposalReconciliationReview
      proposal={{ ...proposal, targetEntityType: "DESIGN_DOC" }}
      onApply={vi.fn()}
    >
      <Approve />
    </ProposalReconciliationReview>,
  );
  fireEvent.click(
    await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit", exact: true }));
  fireEvent.change(screen.getByLabelText("Merged content"), {
    target: { value: "ARCHIVED" },
  });
  expect(screen.getByRole("button", { name: "Save edit" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Save edit" }));
  fireEvent.click(screen.getByTestId("proposal-reconciliation-manual-save"));
  await waitFor(() =>
    expect(
      proposalsClient.createProposalReconciliationCandidate,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        createProposalReconciliationCandidate: expect.objectContaining({
          proposedResult: { status: "ARCHIVED" },
        }),
      }),
    ),
  );
});
