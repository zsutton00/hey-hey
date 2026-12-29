import { render as renderBare, screen, within } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it, vi } from "vitest";
import type {
  ProposalReconciliationState,
  ProposalResponseDto,
} from "../../../api";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import {
  cardCitation,
  checkedItems,
  mockupCitation,
  receiptCitation,
  testTypeDefinition,
} from "../../ProposalDispatchers/__tests__/fixtures/testCheckedItems";
import { ReconciliationFieldComparison } from "../ReconciliationFieldComparison";
import { ThreeWayReview } from "../ThreeWayReview";

vi.mock("../../../data/hooks/useFeatureDocumentContent", async () => {
  const { featureContent } =
    await import("../../ProposalDispatchers/__tests__/fixtures/testCheckedItems");
  return { useFeatureDocumentContent: featureContent };
});
vi.mock("../../../data/hooks/useEntityNames", async () => {
  const { entityNames } =
    await import("../../ProposalDispatchers/__tests__/fixtures/testCheckedItems");
  return { useEntityNames: entityNames };
});
vi.mock("../../../data/hooks/useDiagramElementOwners", () => ({
  useDiagramElementOwners: () => new Map(),
}));

vi.mock("../../../data/hooks/useWorkItemTypes", async (importOriginal) => {
  const { testTypeDefinition: definition } =
    await import("../../ProposalDispatchers/__tests__/fixtures/testCheckedItems");
  return {
    ...(await importOriginal<object>()),
    useWorkItemTypeDefinitions: () => ({ workItemTypes: [{ definition }] }),
  };
});
vi.mock("../../../contexts/PathServiceContext", () => ({
  usePathService: () => ({ proposal: () => "/proposal" }),
}));
vi.mock("../../shared/MarkdownRenderer", () => ({
  MarkdownRenderer: ({ children }: { children: string }) => (
    <span>{children}</span>
  ),
}));

const render = (ui: React.ReactElement) =>
  renderBare(
    <ThemeProvider theme={createHeyTheme("light")}>{ui}</ThemeProvider>,
  );

const content = (requirements: string) => ({
  type: "TEST",
  sections: { requirements },
});
const basis = (requirements: string) => ({
  entityId: "test",
  entityType: "TASK" as const,
  version: "v",
  content: content(requirements),
});

const diffs = () =>
  screen
    .queryAllByTestId("test-checked-item-diff")
    .map((chip) => chip.getAttribute("data-diff"));

describe("What a Test checks in the merge view", () => {
  it("shows each version readably, with what it added and dropped", () => {
    const { snapshot: _snapshot, ...resnapshotted } = cardCitation;
    render(
      <ThreeWayReview
        proposal={
          {
            id: "proposal",
            organizationId: "org",
            projectId: "project",
            targetEntityId: "test",
            targetEntityType: "TASK",
            action: "UPDATE",
            status: "DRAFT",
          } as ProposalResponseDto
        }
        state={
          {
            status: "RECONCILIATION_REQUIRED",
            candidateRevisionId: "revision",
            currentBases: [basis(checkedItems(resnapshotted))],
            revisions: [
              {
                id: "revision",
                proposalId: "proposal",
                source: "AUTHORED",
                bases: [basis(checkedItems(cardCitation))],
                proposedResult: content(checkedItems(receiptCitation)),
                intent: "Edit",
                createdAt: "2026-12-01T00:00:00Z",
              },
            ],
            interveningProposals: [],
            overlaps: [],
            conflictingPaths: [],
          } as unknown as ProposalReconciliationState
        }
      />,
    );

    expect(screen.getAllByTestId("test-requirement-citations")).toHaveLength(3);
    // Current only re-took a snapshot, so only the proposal's column is marked.
    expect(diffs()).toEqual(["added", "removed"]);
    expect(screen.getByText("Unchanged")).toBeVisible();
    const proposed = screen.getAllByTestId("test-requirement-citations")[2];
    expect(proposed).toHaveTextContent("A receipt is emailed");
    expect(proposed).toHaveTextContent("A shopper can pay by card");
    expect(screen.queryByText(/requirementId/)).toBeNull();
  });

  it("compares two versions side by side", () => {
    render(
      <ReconciliationFieldComparison
        path="sections.requirements"
        before={checkedItems(cardCitation, mockupCitation)}
        after={checkedItems(cardCitation, receiptCitation)}
        presentation={{ kind: "work-item", definition: testTypeDefinition }}
        labels={{ before: "Before approval", after: "After approval" }}
        mentionConfig={{ organizationId: "org", projectId: "project" }}
      />,
    );

    const [before, after] = screen.getAllByTestId(
      "test-requirement-citations-version",
    );
    expect(before).toHaveTextContent("Before approval");
    expect(within(before).getByTestId("test-checked-item")).toHaveTextContent(
      "Payment screen",
    );
    expect(after).toHaveTextContent("A receipt is emailed");
    expect(diffs()).toEqual(["removed", "added"]);
  });
});
