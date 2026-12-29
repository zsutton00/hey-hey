import { unifiedApiClient as workItemFixtureClient } from "../../../clients/serviceClients";
import { workItemHandlersFromClient } from "../../../test/workItemGraphQLHandlers";
import { stripIgnoredCharacters } from "graphql";
import { http } from "msw";
import { legacyStatuses } from "../../../test/fixtures/workItemStatuses";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentEdgeEndpointEntityType,
  AgentEdgeType,
  ProposalAction,
  ProposalEdgeTargetType,
  ProposalEdgeType,
  ProposalStatus,
  ProposalType,
  TargetEntityType,
} from "../../../api";
import type {
  AgentEdgeResponseDto,
  ProposalResponseDto,
  TaskResponseDto,
  WorkItemTypeDefinitionDto,
} from "../../../api";
import { TaskUpdateRenderer } from "../TaskUpdateRenderer";
import type { UpdateTaskProposalUpdates } from "../types";
import {
  cardCitation,
  checkedItems,
  mockupCitation,
  receiptCitation,
  testTypeDefinition,
} from "./fixtures/testCheckedItems";

vi.mock("../../../data/hooks/useFeatureDocumentContent", async () => {
  const { featureContent } = await import("./fixtures/testCheckedItems");
  return { useFeatureDocumentContent: featureContent };
});
vi.mock("../../../data/hooks/useEntityNames", async () => {
  const { entityNames } = await import("./fixtures/testCheckedItems");
  return { useEntityNames: entityNames };
});
vi.mock("../../../data/hooks/useDiagramElementOwners", () => ({
  useDiagramElementOwners: () => new Map(),
}));

const getTaskMock = vi.hoisted(() => vi.fn());

vi.mock("../../../clients/serviceClients", () => ({
  unifiedApiClient: { getTask: getTaskMock },
}));

const { featureLookup } = vi.hoisted(() => ({
  featureLookup: { isLoading: false, isReady: true, get: () => undefined },
}));
vi.mock("../../../data/hooks/useFeatureHierarchy", () => ({
  useFeatureLookup: () => featureLookup,
}));

vi.mock("../../../contexts/PathServiceContext", () => ({
  usePathService: () => ({
    feature: ({ featureId }: { featureId: string }) => `/features/${featureId}`,
    task: ({ taskId }: { taskId: string }) => `/tasks/${taskId}`,
  }),
}));

vi.mock("../../../data/hooks/useUsers", () => ({
  useUsers: () => ({ data: [] }),
}));

vi.mock("../../../data/hooks/useWorkItem", () => ({
  useWorkItem: () => ({ workItem: undefined }),
}));

vi.mock("../../../data/hooks/useServices", () => ({
  useServices: () => ({ services: [], isLoading: false, error: null }),
}));

vi.mock("../../Selectors/TaskTreePicker", () => ({
  TaskTreePicker: () => <div data-testid="task-tree-picker" />,
}));

vi.mock("../../shared/MarkdownRenderer", () => ({
  MarkdownRenderer: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}));

vi.mock("../ProposalStateIndicator", () => ({
  ProposalStateIndicator: () => <div data-testid="proposal-state" />,
}));

vi.mock("../../SuggestedContent", () => ({
  DiffRenderer: ({ newContent }: { newContent: string }) => (
    <div data-testid="diff-renderer">{newContent}</div>
  ),
}));

vi.mock("../../SmarterTextAreaCard/EntityHoverCard", () => ({
  EntityHoverCard: () => null,
}));

const modeId = "mode-1";
const makeGraphEdge = (
  overrides: Partial<AgentEdgeResponseDto>,
): AgentEdgeResponseDto =>
  ({
    id: "edge-1",
    sourceNodeId: modeId,
    targetNodeId: "feature-existing",
    sourceEntityType: AgentEdgeEndpointEntityType.Task,
    targetEntityType: AgentEdgeEndpointEntityType.Task,
    targetNodeType: "FEATURE",
    targetNodeName: "Existing Feature",
    type: AgentEdgeType.DependsOn,
    reasoning: "",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  }) as AgentEdgeResponseDto;

const existing: TaskResponseDto = {
  id: modeId,
  name: "Agent Mode",
  type: "MODE",
  status: "ACTIVE",
  organizationId: "org-1",
  projectId: "project-1",
  sections: [
    { key: "description", materializedMarkdown: "Current mode guidance" },
  ],
} as TaskResponseDto;

const workItemTypeDefinition: WorkItemTypeDefinitionDto = {
  key: "MODE",
  name: "Agent Mode",
  sections: [{ key: "description", label: "Guidance" }],
  statuses: legacyStatuses([]),
};

const makeProposal = (): ProposalResponseDto =>
  ({
    id: "proposal-mode-update",
    organizationId: "org-1",
    projectId: "project-1",
    type: ProposalType.Single,
    action: ProposalAction.Update,
    status: ProposalStatus.Pending,
    targetEntityId: modeId,
    targetEntityType: TargetEntityType.Task,
    updates: {
      sections: [{ key: "description", content: "Updated mode guidance" }],
    },
    edges: [
      {
        targetEntityId: "feature-new",
        targetEntityType: ProposalEdgeTargetType.Task,
        targetEntityTitle: "New Feature",
        edgeType: ProposalEdgeType.DependsOn,
      },
      {
        targetEntityId: "feature-existing",
        targetEntityType: ProposalEdgeTargetType.Task,
        targetEntityTitle: "Existing Feature",
        edgeType: ProposalEdgeType.DependsOn,
      },
      {
        targetEntityId: "feature-related",
        targetEntityType: ProposalEdgeTargetType.Task,
        targetEntityTitle: "Related Feature",
        edgeType: ProposalEdgeType.RelatedTo,
      },
      {
        targetEntityId: "task-proposed",
        targetEntityType: ProposalEdgeTargetType.Task,
        targetEntityTitle: "Ordinary task",
        edgeType: ProposalEdgeType.DependsOn,
      },
    ],
    requestorId: "user-1",
    requiredApprovals: 1,
    approvals: [],
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
  }) as unknown as ProposalResponseDto;

const featureNames: Record<string, string> = {
  "feature-existing": "Existing Feature",
  "feature-new": "New Feature",
  "feature-related": "Related Feature",
};

beforeEach(() => {
  getTaskMock.mockReset();
  getTaskMock.mockImplementation(async ({ taskId }: { taskId: string }) => ({
    data: {
      data:
        taskId === modeId
          ? {
              ...existing,
              edges: [
                makeGraphEdge({ targetNodeId: "feature-existing" }),
                makeGraphEdge({
                  id: "incoming-feature",
                  sourceNodeId: "feature-related",
                  targetNodeId: modeId,
                }),
                makeGraphEdge({
                  id: "related-feature",
                  type: AgentEdgeType.RelatedTo,
                  targetNodeId: "feature-related",
                }),
                makeGraphEdge({
                  id: "ordinary-dependency",
                  targetNodeId: "task-existing",
                  targetNodeType: "STANDARD",
                  targetNodeName: "Ordinary task",
                }),
              ],
            }
          : taskId === "task-existing" || taskId === "task-proposed"
            ? { id: taskId, name: "Ordinary task", type: "STANDARD" }
            : {
                id: taskId,
                name: featureNames[taskId] ?? "Feature name unavailable",
                type: "FEATURE",
              },
    },
  }));
});

describe("TaskUpdateRenderer Agent Mode availability", () => {
  it("shows the resulting persisted and proposed Feature scope while preserving relationship details", async () => {
    const modeQueries: string[] = [];
    const fixtureHandlers = workItemHandlersFromClient(
      workItemFixtureClient as unknown as Record<string, unknown>,
    );
    globalThis.mswServer.use(
      http.post("*/graphql", async ({ request }) => {
        const body = await request.clone().json();
        if (body.operationName === "GetModeAvailability") {
          modeQueries.push(body.query);
        }
      }),
      ...fixtureHandlers,
    );

    render(
      <MemoryRouter>
        <TaskUpdateRenderer
          proposal={
            makeProposal() as ProposalResponseDto & {
              updates: UpdateTaskProposalUpdates;
            }
          }
          existing={existing}
          status={{ state: "pending" }}
          onApply={() => {}}
          siblingProposals={new Map()}
          workItemTypeDefinition={workItemTypeDefinition}
        />
      </MemoryRouter>,
    );

    const featureLinks = await screen.findAllByTestId(
      "mode-availability-feature-link",
    );
    expect(featureLinks).toHaveLength(2);
    const availability = screen.getByTestId("mode-availability-summary");
    expect(
      within(availability).getByRole("link", { name: "Existing Feature" }),
    ).toHaveAttribute("href", "/features/feature-existing");
    expect(
      within(availability).getByRole("link", { name: "New Feature" }),
    ).toHaveAttribute("href", "/features/feature-new");
    expect(
      screen.queryByRole("link", { name: "Related Feature" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Relationships")).toBeInTheDocument();
    expect(screen.getByTestId("diff-renderer")).toHaveTextContent(
      "Updated mode guidance",
    );

    expect(
      modeQueries.map((query) =>
        stripIgnoredCharacters(query.replace(/\b__typename\b/g, "")),
      ),
    ).toEqual([
      stripIgnoredCharacters(`
        query GetModeAvailability($id: ID!, $edgeTypes: [EdgeType!]!) {
          workItem(id: $id) {
            id
            type
            edges(types: $edgeTypes) {
              type
              targetNodeType
              source { entityId }
              target { entityId name }
            }
          }
        }
      `),
    ]);
    expect(getTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        projectId: "project-1",
        taskId: modeId,
        includeEdges: true,
        edgeTypes: [AgentEdgeType.DependsOn],
      }),
      expect.anything(),
    );
    expect(getTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        projectId: "project-1",
        taskId: "feature-existing",
      }),
      expect.anything(),
    );
    expect(getTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        projectId: "project-1",
        taskId: "feature-new",
      }),
      expect.anything(),
    );
    expect(getTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        projectId: "project-1",
        taskId: "task-proposed",
      }),
      expect.anything(),
    );
  });
});

it("preserves complete before and after input lists for Eval Case updates", async () => {
  const { default: captured } = await import("./fixtures/evalCaseInputs.json");
  const before = {
    inputs: [
      ...captured.inputs,
      { kind: "text_message", text: "Removed request" },
      { kind: "text_message", text: "Original final request" },
    ],
  };
  const after = {
    inputs: [
      ...captured.inputs,
      { kind: "text_message", text: "Changed final request" },
      { kind: "text_message", text: "Added request" },
    ],
  };
  const proposal = {
    ...makeProposal(),
    edges: [],
    updates: { sections: [{ key: "inputs", content: JSON.stringify(after) }] },
  };
  const current = {
    ...existing,
    type: "EVAL_CASE",
    sections: [{ key: "inputs", materializedMarkdown: JSON.stringify(before) }],
  };
  const definition: WorkItemTypeDefinitionDto = {
    key: "EVAL_CASE",
    name: "Eval Case",
    allowedStatuses: [],
    sections: [
      {
        key: "inputs",
        label: "Inputs",
        kind: "json",
        schemaRef: "#/components/schemas/EvalCaseInputs",
      },
    ],
  };
  render(
    <MemoryRouter>
      <TaskUpdateRenderer
        proposal={proposal}
        existing={current}
        status={{ state: "pending" }}
        onApply={() => {}}
        workItemTypeDefinition={definition}
      />
    </MemoryRouter>,
  );
  const lists = screen.getAllByTestId("inputs-list");
  expect(lists).toHaveLength(2);
  expect(lists[0]).toHaveTextContent("Removed request");
  expect(lists[0]).toHaveTextContent("Original final request");
  expect(lists[1]).toHaveTextContent("Changed final request");
  expect(lists[1]).toHaveTextContent("Added request");
  for (const list of lists) {
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(within(list).getByTestId("input-3")).toContainElement(
      within(list).getByTestId("input-judged-badge"),
    );
  }
  expect(screen.queryByTestId("diff-renderer")).toBeNull();
});

describe("What an edited Test checks", () => {
  const renderEdit = (before: string, after: string, applied = false) =>
    render(
      <MemoryRouter>
        <TaskUpdateRenderer
          proposal={{
            ...makeProposal(),
            edges: [],
            updates: { sections: [{ key: "requirements", content: after }] },
          }}
          existing={{
            ...existing,
            type: "TEST",
            sections: [{ key: "requirements", materializedMarkdown: before }],
          }}
          status={{ state: applied ? "applied" : "pending" }}
          onApply={() => {}}
          overrides={applied ? { startExpanded: true } : undefined}
          workItemTypeDefinition={testTypeDefinition}
        />
      </MemoryRouter>,
    );

  it("marks the entries removed and added, and leaves the rest unmarked", () => {
    renderEdit(
      checkedItems(cardCitation, mockupCitation),
      checkedItems(receiptCitation, mockupCitation),
    );

    const [before, after] = screen.getAllByTestId(
      "test-requirement-citations-version",
    );
    const removed = within(before).getByTestId("test-requirement-citation");
    expect(removed).toHaveTextContent("A shopper can pay by card");
    expect(
      within(removed).getByTestId("test-checked-item-diff"),
    ).toHaveAttribute("data-diff", "removed");
    const added = within(after).getByTestId("test-requirement-citation");
    expect(added).toHaveTextContent("A receipt is emailed");
    expect(within(added).getByTestId("test-checked-item-diff")).toHaveAttribute(
      "data-diff",
      "added",
    );
    expect(screen.getAllByTestId("test-checked-item-diff")).toHaveLength(2);
    expect(screen.queryByTestId("diff-renderer")).toBeNull();
  });

  it("shows no change when only the stored snapshots differ", () => {
    const { snapshot: _snapshot, ...withoutSnapshot } = cardCitation;
    renderEdit(checkedItems(cardCitation), checkedItems(withoutSnapshot));

    expect(screen.queryByTestId("test-requirement-citation")).toBeNull();
    expect(screen.queryByTestId("diff-renderer")).toBeNull();
  });

  it("keeps showing the list once the edit is applied", () => {
    const list = checkedItems(cardCitation);
    renderEdit(list, list, true);

    expect(screen.getByTestId("test-requirement-citation")).toHaveTextContent(
      "A shopper can pay by card",
    );
  });

  it("warns about an unreadable list and claims nothing was added", () => {
    renderEdit("{broken", checkedItems(cardCitation));

    expect(screen.getByTestId("test-requirements-unavailable")).toBeVisible();
    expect(screen.queryByTestId("test-checked-item-diff")).toBeNull();
  });
});
