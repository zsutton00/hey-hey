import { ThemeProvider } from "@mui/material/styles";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import { legacyStatuses } from "../../../test/fixtures/workItemStatuses";
import { __resetForTests as resetProposalState } from "../proposalSelectedStateCache";
import { createPortal } from "react-dom";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProposalAction,
  ProposalGroupMemberExecutionState,
  type ProposalGroupMemberSnapshot,
  type DesignDocResponseDto,
  type FutureRevisionContent,
  type FutureRevisionResponse,
  type ProposalResponseDto,
  type TaskResponseDto,
  type WorkItemTypeDefinitionDto,
} from "../../../api";
import { UpdateProposal } from "../UpdateProposal";
import { FutureApplicationOfferDialog } from "../../ProposalDetail/FutureApplicationOfferDialog";
import { FutureApplyFooter } from "../FutureApplyFooter";
import { ProposalGroupMemberReview } from "../../ProposalGroupReview/ProposalGroupMemberReview";
import "../../../i18n";

const mocks = vi.hoisted(() => ({
  realControls: false,
  entities: {} as Record<
    string,
    | { type: "task"; data: TaskResponseDto }
    | { type: "designDoc"; data: DesignDocResponseDto }
  >,
  definitions: [] as WorkItemTypeDefinitionDto[],
  proposal: undefined as ProposalResponseDto | undefined,
  readiness: vi.fn(),
  refetch: vi.fn(),
  reconciliation: vi.fn(),
  offers: vi.fn(),
  apply: vi.fn(),
  proposals: new Map<string, ProposalResponseDto>(),
  workItems: new Map<string, TaskResponseDto>(),
}));

vi.mock(
  "../../shared/WorkflowMentionInlineRenderer",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../shared/WorkflowMentionInlineRenderer")
    >()),
    WorkflowGraphSurface: ({
      projection,
    }: {
      projection: {
        projectedRoot: { name: string };
        children: Array<{ name: string; deleted: boolean }>;
      };
    }) => (
      <div data-testid="captured-graph">
        {projection.projectedRoot.name}:{" "}
        {projection.children
          .filter((node) => !node.deleted)
          .map((node) => node.name)
          .join(", ")}
      </div>
    ),
  }),
);
vi.mock("../WorkItemGraphChangeSummary", () => ({
  WorkItemGraphChangeSummary: ({
    operations,
  }: {
    operations: Array<{ op: string }>;
  }) => (
    <div data-testid="graph-change-summary">
      {operations.map((operation) => operation.op).join(", ")}
    </div>
  ),
}));

vi.mock("../useEntityData", () => ({
  useEntityData: () => ({
    entities: mocks.entities,
    loading: false,
    error: null,
  }),
}));
vi.mock("../../../data/hooks/useWorkItemTypes", async (importOriginal) => {
  const { withTypeReadMocks } = await import("../../../test/typeReadMocks");
  const factory: (original: typeof importOriginal) => unknown = () => ({
    useMentionWorkItemTypeKey: (
      _org: string,
      _project: string,
      kind: string,
    ) => ({ typeKey: kind?.toUpperCase(), isResolved: true }),
    useWorkItemTypeTrackingEligibility: () => ({
      isAllowed: true,
      isReady: true,
      isLoading: false,
      error: null,
    }),
    useWorkItemTypeByKey: () => ({ workItemTypeSummary: undefined }),
    useWorkItemTypes: () => ({
      workItemTypes: mocks.definitions.map((definition) => ({
        definition,
        status: "ACTIVE",
        projectId: "project",
      })),
      isLoading: false,
      error: null,
    }),
  });
  return withTypeReadMocks(
    (await factory(importOriginal)) as Record<string, unknown>,
    await vi.importActual("../../../data/hooks/useWorkItemTypes"),
  );
});
vi.mock("../../../data/hooks/useProposal", () => ({
  useProposal: (_org: string, _project: string, proposalId: string) => ({
    proposal: mocks.proposals.get(proposalId) ?? mocks.proposal,
    isLoading: false,
    error: null,
    refetch: mocks.refetch,
  }),
}));
vi.mock("../../../clients/serviceClients", () => ({
  proposalsClient: {
    getProposalFutureApplicability: mocks.readiness,
    getProposalReconciliation: mocks.reconciliation,
    applyProposalFuture: mocks.apply,
    listProposalFutureOffers: mocks.offers,
  },
  unifiedApiClient: {},
}));
vi.mock("../../../data/hooks/useFeatureHierarchy", () => ({
  useFeatureLookup: () => ({
    isLoading: false,
    isReady: true,
    get: () => undefined,
  }),
}));
vi.mock("../../../contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "reviewer" } }),
}));
vi.mock("../../../contexts/PathServiceContext", () => ({
  usePathService: () => ({
    feature: ({ featureId }: { featureId: string }) => `/features/${featureId}`,
    task: ({ taskId }: { taskId: string }) => `/tasks/${taskId}`,
    designDoc: ({ designDocId }: { designDocId: string }) =>
      `/docs/${designDocId}`,
    plan: ({ planId }: { planId: string }) => `/plans/${planId}`,
    proposal: ({ proposalId }: { proposalId: string }) =>
      `/proposals/${proposalId}`,
  }),
}));
vi.mock("../../../data/hooks/useUsers", () => ({
  useUsers: () => ({ data: [] }),
}));
vi.mock("../../../data/hooks/useWorkItem", () => ({
  useWorkItem: (_org: string, _type: string, taskId: string) => ({
    workItem: mocks.workItems.get(taskId),
    isLoading: false,
    error: null,
  }),
}));
vi.mock("../../../data/hooks/useServices", () => ({
  useServices: () => ({ services: [], isLoading: false, error: null }),
}));
vi.mock("../modeAvailability", () => ({
  useModeAvailability: () => undefined,
}));
vi.mock("../ModeAvailabilitySummary", () => ({
  ModeAvailabilitySummary: () => null,
}));
vi.mock("../../Entity", () => ({
  EntityLinkWithPreview: ({
    label,
    testId,
    href,
  }: {
    label: string;
    testId?: string;
    href?: string;
  }) => (
    <a data-testid={testId} href={href}>
      {label}
    </a>
  ),
}));
vi.mock("../../SuggestedContent", () => ({
  DiffRenderer: ({
    oldContent,
    newContent,
  }: {
    oldContent: string;
    newContent: string;
  }) => (
    <div data-testid="general-diff">
      {oldContent} → {newContent}
    </div>
  ),
}));
vi.mock("../ProposalStateIndicator", async (original) => {
  const actual = await original<typeof import("../ProposalStateIndicator")>();
  return {
    ...actual,
    ProposalStateIndicator: (
      props: import("../ProposalStateIndicator").ProposalStateIndicatorProps,
    ) =>
      mocks.realControls ? (
        <actual.ProposalStateIndicator {...props} />
      ) : (
        <div data-testid="proposal-state" />
      ),
  };
});
vi.mock("../ProposalEdges", () => ({ ProposalEdges: () => null }));
vi.mock("../../InteractionComponent", async (original) => ({
  ...(await original<object>()),
  InteractionComponent: ({
    entityTitle,
    children,
  }: {
    entityTitle: string;
    children: React.ReactNode;
  }) => <section aria-label={entityTitle}>{children}</section>,
}));

const featureDefinition: WorkItemTypeDefinitionDto = {
  key: "FEATURE",
  name: "Feature",
  sections: [
    { key: "description", label: "Description" },
    {
      key: "requirements",
      label: "Requirements",
      kind: "json",
      schemaRef: "#/components/schemas/FeatureRequirementsSection",
    },
  ],
  statuses: legacyStatuses([]),
};

const requirement = (id: string, statement: string) => ({
  id,
  statement,
  designedBy: [],
  fulfilledBy: [],
  contracts: [],
});
const req1 = "00000000-0000-4000-8000-000000000001";
const req2 = "00000000-0000-4000-8000-000000000002";
const requirements = (records: ReturnType<typeof requirement>[]) =>
  JSON.stringify({ records });

const live: FutureRevisionContent = {
  id: "feature",
  organizationId: "org",
  projectId: "project",
  type: "FEATURE",
  name: "Open Items",
  status: "ACTIVE",
  source: "user",
  sections: [
    {
      id: "s1",
      key: "description",
      order: 0,
      materializedMarkdown: "Unchanged description",
      materializedProposalId: "p0",
    },
    {
      id: "s2",
      key: "requirements",
      order: 1,
      materializedMarkdown: requirements([requirement(req1, "Existing rule")]),
      materializedProposalId: "p0",
    },
  ],
};
const result: FutureRevisionContent = {
  ...live,
  sections: [
    live.sections[0],
    {
      ...live.sections[1],
      materializedMarkdown: requirements([
        requirement(req1, "Existing rule"),
        requirement(req2, "Cap Open Items at 100"),
      ]),
    },
  ],
};
const reviewedFuture: FutureRevisionResponse = {
  id: "future",
  organizationId: "org",
  projectId: "project",
  targetEntityType: "TASK",
  targetEntityId: "feature",
  revision: 1,
  outcome: "STAGED",
  originatingProposalId: "future-proposal",
  latestProposalId: "future-proposal",
  baseline: { kind: "LIVE", revision: "r1", content: live },
  result,
  dependencyPresentation: [
    {
      availability: "AVAILABLE",
      targetEntityId: "cap-task",
      title: "Cap Open Items at 100",
      workItemType: "STANDARD",
      status: "ACTIVE",
    },
  ],
  dependencies: [
    {
      edgeType: "DEPENDS_ON",
      targetEntityType: "TASK",
      targetEntityId: "cap-task",
    },
  ],
  history: [],
  completionEligibility: {
    eligible: false,
    blockers: [
      {
        dependency: {
          edgeType: "DEPENDS_ON",
          targetEntityType: "TASK",
          targetEntityId: "cap-task",
        },
        reason: "INCOMPLETE",
        status: "ACTIVE",
      },
    ],
  },
  outstandingRefinementProposalIds: new Set(),
};
const futureProposal = (
  extra: Partial<ProposalResponseDto> = {},
): ProposalResponseDto =>
  ({
    id: "future-proposal",
    organizationId: "org",
    projectId: "project",
    type: "SINGLE",
    action: ProposalAction.VersionedUpdate,
    status: "DRAFT",
    targetEntityId: "feature",
    targetEntityType: "TASK",
    title: "Open Items cap requirement",
    updates: {
      operation: "REVISE",
      futureId: "future",
      expectedRevision: 0,
      baseline: { kind: "LIVE", revision: "r1", content: live },
      result,
      dependencies: new Set(reviewedFuture.dependencies),
    },
    dependencyPresentation: [
      {
        availability: "AVAILABLE",
        targetEntityId: "cap-task",
        title: "Cap Open Items at 100",
        workItemType: "STANDARD",
      },
    ],
    requestorId: "user",
    requiredApprovals: 1,
    approvals: [],
    createdAt: "2026-10-22T00:00:00Z",
    updatedAt: "2026-10-22T00:00:00Z",
    ...extra,
  }) as ProposalResponseDto;

const themeWrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider theme={createHeyTheme("light")}>{children}</ThemeProvider>
);

const mount = (
  proposal: ProposalResponseDto,
  footerTarget?: HTMLElement,
  onApply = vi.fn(),
) => {
  mocks.proposal = proposal;
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter>
        <UpdateProposal
          renderMode={footerTarget ? "future-review" : undefined}
          renderFutureFooter={
            footerTarget
              ? (content) => createPortal(content, footerTarget)
              : undefined
          }
          proposals={[proposal]}
          onApply={onApply}
          onReject={vi.fn()}
          organizationId="org"
          projectId="project"
        />
      </MemoryRouter>
    </QueryClientProvider>,
    { wrapper: themeWrapper },
  );
};

const mountGroupMember = (proposal: ProposalResponseDto) => {
  const member: ProposalGroupMemberSnapshot = {
    memberId: "member",
    memberOrder: 1,
    proposal,
    executionState: ProposalGroupMemberExecutionState.Applied,
    approvalProgress: {
      requiredApprovals: 1,
      receivedApprovals: 1,
      approvalSatisfied: true,
    },
    dependencies: [],
    attempt: null,
    terminalTimestamps: {
      appliedAt: proposal.updatedAt,
      rejectedAt: null,
      invalidatedAt: null,
      failedAt: null,
    },
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const renderMember = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ProposalGroupMemberReview
          member={member}
          members={[member]}
          organizationId="org"
          projectId="project"
          journeyFlow={false}
          isDeciding={false}
          onApprove={vi.fn()}
          onReject={vi.fn()}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(renderMember(), { wrapper: themeWrapper });
  return { client, rerender: () => view.rerender(renderMember()) };
};

beforeEach(() => {
  resetProposalState();
  mocks.realControls = false;
  mocks.reconciliation.mockResolvedValue({
    data: {
      data: {
        status: "CURRENT",
        currentBases: [],
        revisions: [],
        conflictingPaths: [],
        interveningProposals: [],
        overlaps: [],
      },
    },
  });
  mocks.readiness.mockReset();
  mocks.refetch.mockReset();
  mocks.proposals.clear();
  mocks.apply.mockReset();
  mocks.definitions.splice(0, mocks.definitions.length, featureDefinition);
  mocks.entities.feature = {
    type: "task",
    data: live as unknown as TaskResponseDto,
  };
  mocks.workItems.set("cap-task", {
    id: "cap-task",
    name: "Cap Open Items at 100",
    type: "STANDARD",
    status: "ACTIVE",
    organizationId: "org",
    projectId: "project",
    source: "user",
    sections: [],
  } as TaskResponseDto);
  mocks.readiness.mockResolvedValue({
    data: {
      data: {
        revision: 1,
        canApply: false,
        blockers: ["COMPLETION_INCOMPLETE"],
        completionEligibility: reviewedFuture.completionEligibility,
      },
    },
  });
});

describe("UpdateProposal future revisions", () => {
  it("renders a graph-only future from its captured baseline and complete result while live content has drifted", async () => {
    const graph = {
      valid: true,
      projectedRoot: {
        identity: { refType: "existing", id: "feature" },
        type: "DIAGRAM",
        name: "Captured Diagram",
        label: "Captured Diagram",
        sections: [],
        deleted: false,
      },
      children: [
        {
          identity: { refType: "existing", id: "element" },
          type: "DIAGRAM_ELEMENT",
          name: "Before element",
          label: "Before element",
          parent: { refType: "existing", id: "feature" },
          sections: [],
          deleted: false,
        },
      ],
      sections: [],
      incidentRelationships: [],
      identityLabels: {},
      issues: [],
      warnings: [],
    };
    const after = {
      ...graph,
      children: [{ ...graph.children[0], name: "After element" }],
    };
    const proposal = futureProposal({
      updates: {
        operation: "REVISE",
        futureId: "future",
        expectedRevision: 0,
        baseline: { kind: "LIVE", revision: "r1", content: { ...live, graph } },
        result: { ...live, graph: after },
        dependencies: [],
        graphChangeSet: {
          root: graph.projectedRoot.identity,
          operations: [
            {
              op: "workItem.update",
              ref: graph.children[0].identity,
              name: "After element",
            },
          ],
        },
      },
    });
    mocks.entities.feature = {
      type: "task",
      data: { ...live, name: "Concurrent live Diagram" },
    };
    mount(proposal);
    const review = await screen.findByTestId("future-graph-review");
    expect(
      within(review).getAllByTestId("captured-graph")[0],
    ).toHaveTextContent("Before element");
    expect(
      within(review).getAllByTestId("captured-graph")[1],
    ).toHaveTextContent("After element");
    expect(
      within(review).getByTestId("graph-change-summary"),
    ).toHaveTextContent("workItem.update");
    expect(review).not.toHaveTextContent("Concurrent live Diagram");
    expect(screen.getByTestId("proposal-state")).toBeInTheDocument();
  });

  it("collapses immediately after approval and stays collapsed after remount, preserving the diff for expansion", async () => {
    mocks.realControls = true;
    const initial = futureProposal();
    const approved = {
      ...initial,
      status: "APPROVED" as const,
      reviewedFuture,
    };
    const approve = vi.fn().mockImplementation(async () => {
      mocks.proposal = approved;
      return approved;
    });
    const view = mount(initial, undefined, approve);
    expect(
      screen.queryByRole("button", { name: "Expand update" }),
    ).not.toBeInTheDocument();
    const approveButton = screen.getByRole("button", { name: /Approve/ });
    await waitFor(() => expect(approveButton).toBeEnabled());
    fireEvent.click(approveButton);
    const expand = await screen.findByRole("button", { name: "Expand update" });
    expect(approve).toHaveBeenCalledOnce();
    expect(expand).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("future-apply-footer")).toBeVisible();
    expect(mocks.apply).not.toHaveBeenCalled();
    fireEvent.click(expand);
    expect(
      screen.getByRole("button", { name: "Collapse update" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("structured-requirements-diff")).toBeVisible();
    view.unmount();
    mount(approved);
    expect(
      await screen.findByRole("button", { name: "Expand update" }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  it("expands a staged group member once and refreshes its state after explicit Apply", async () => {
    const readyFuture: FutureRevisionResponse = {
      ...reviewedFuture,
      completionEligibility: { eligible: true, blockers: [] },
      dependencyPresentation: [
        { ...reviewedFuture.dependencyPresentation[0], status: "COMPLETED" },
      ],
    };
    const approved = futureProposal({
      status: "APPROVED",
      reviewedFuture: readyFuture,
      approvals: [
        {
          userId: "reviewer",
          type: "APPROVAL",
          createdAt: "2026-10-22T01:00:00Z",
        },
      ],
    });
    mocks.proposal = approved;
    mocks.readiness.mockResolvedValue({
      data: { data: { revision: 1, canApply: true, blockers: [] } },
    });
    const view = mountGroupMember(approved);
    const status = screen.getByTestId("proposal-group-member-status");
    const expand = screen.getByTestId("proposal-group-member-content-toggle");
    await waitFor(() => expect(status).toHaveTextContent("Ready to apply"));
    expect(expand).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("structured-requirements-diff")).toBeNull();
    expect(screen.queryByTestId("proposal-group-member-actions")).toBeNull();
    fireEvent.click(expand);
    expect(
      await screen.findByTestId("structured-requirements-diff"),
    ).toBeVisible();
    expect(screen.queryByTestId("update-proposal-expand")).toBeNull();
    await waitFor(() =>
      expect(screen.getByTestId("future-cancel")).toBeEnabled(),
    );
    const apply = screen.getByTestId("future-apply");
    await waitFor(() => expect(apply).toBeEnabled());
    expect(mocks.apply).not.toHaveBeenCalled();

    mocks.apply.mockImplementationOnce(async () => {
      const applied: FutureRevisionResponse = {
        ...readyFuture,
        outcome: "APPLIED",
        appliedRevision: 1,
      };
      mocks.proposal = { ...approved, reviewedFuture: applied };
      return { data: { data: { status: "APPLIED", future: applied } } };
    });
    fireEvent.click(apply);
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalled());
    view.rerender();
    expect(
      screen.getByTestId("proposal-group-member-status"),
    ).toHaveTextContent("Applied");
    expect(screen.getByTestId("structured-requirements-diff")).toBeVisible();
    expect(screen.queryByTestId("future-apply")).toBeNull();
    expect(screen.queryByTestId("future-cancel")).toBeNull();
  });

  it("disables Apply when a background readiness refresh fails after success", async () => {
    const approved = futureProposal({ status: "APPROVED", reviewedFuture });
    mocks.proposal = approved;
    mocks.readiness.mockResolvedValue({
      data: { data: { revision: 1, canApply: true, blockers: [] } },
    });
    const { client } = mountGroupMember(approved);
    fireEvent.click(screen.getByTestId("proposal-group-member-content-toggle"));

    const status = screen.getByTestId("proposal-group-member-status");
    const apply = await screen.findByTestId("future-apply");
    await waitFor(() => expect(apply).toBeEnabled());
    expect(status).toHaveTextContent("Ready to apply");

    mocks.readiness.mockRejectedValue(new Error("Readiness refresh failed"));
    await act(async () => {
      await client.refetchQueries({
        queryKey: ["proposal-future-applicability"],
      });
    });

    await waitFor(() =>
      expect(status).toHaveTextContent("Readiness unavailable"),
    );
    expect(screen.getByText("Readiness refresh failed")).toBeVisible();
    expect(apply).toBeDisabled();
    fireEvent.click(apply);
    expect(mocks.apply).not.toHaveBeenCalled();

    mocks.readiness.mockResolvedValue({
      data: { data: { revision: 1, canApply: true, blockers: [] } },
    });
    fireEvent.click(screen.getByTestId("future-refresh-readiness"));
    await waitFor(() => expect(apply).toBeEnabled());
    expect(status).toHaveTextContent("Ready to apply");
  });

  it("uses the newer applied group snapshot throughout the expanded card", async () => {
    mocks.proposal = futureProposal({ status: "APPROVED", reviewedFuture });
    const applied = futureProposal({
      status: "APPROVED",
      updatedAt: "2026-10-22T02:00:00Z",
      reviewedFuture: {
        ...reviewedFuture,
        outcome: "APPLIED",
        revision: 2,
        appliedRevision: 2,
        result: {
          ...result,
          sections: [
            result.sections[0],
            {
              ...result.sections[1],
              materializedMarkdown: requirements([
                requirement(req1, "Existing rule"),
                requirement(req2, "Cap Open Items at 200"),
              ]),
            },
          ],
        },
      },
    });
    mountGroupMember(applied);
    expect(
      screen.getByTestId("proposal-group-member-status"),
    ).toHaveTextContent("Applied");
    fireEvent.click(screen.getByTestId("proposal-group-member-content-toggle"));

    expect(await screen.findByText("✓ Applied")).toBeVisible();
    expect(
      screen.getByTestId("structured-requirements-diff"),
    ).toHaveTextContent("Cap Open Items at 200");
    expect(screen.queryByTestId("future-apply")).toBeNull();
    expect(screen.queryByTestId("future-cancel")).toBeNull();
  });

  it.each(["DRAFT", "APPROVED"] as const)(
    "keeps deferred timing and the Design Doc comparison available when %s",
    async (status) => {
      const doc = {
        id: "doc",
        name: "Review notes",
        organizationId: "org",
        projectId: "project",
        status: "DRAFT",
        template: "PLAN_DOCUMENT",
        tags: [],
        sections: [
          {
            id: "section",
            key: "content",
            order: 0,
            materializedMarkdown: "Before",
            materializedProposalId: "p0",
          },
        ],
      } as DesignDocResponseDto;
      mocks.entities.doc = { type: "designDoc", data: doc };
      mount(
        futureProposal({
          status,
          targetEntityType: "DESIGN_DOC",
          targetEntityId: "doc",
          updates: {
            operation: "REVISE",
            futureId: "doc-future",
            expectedRevision: 0,
            baseline: { kind: "LIVE", revision: "doc-r1", content: doc },
            result: {
              ...doc,
              sections: [{ ...doc.sections[0], materializedMarkdown: "After" }],
            },
            dependencies: new Set(reviewedFuture.dependencies),
          },
        }),
      );
      expect(screen.getByTestId("proposal-header-action")).toHaveTextContent(
        "Updates after linked work",
      );
      expect(screen.getByTestId("proposal-title")).toHaveTextContent(
        "Review notes",
      );
      // The live target still shows pre-revision content; the future lives on its proposal.
      expect(screen.getByTestId("proposal-title")).toHaveAttribute(
        "href",
        "/proposals/future-proposal",
      );
      if (status === "APPROVED") {
        const expand = await screen.findByRole("button", {
          name: "Expand update",
        });
        expect(expand).toHaveAttribute("aria-expanded", "false");
        fireEvent.click(expand);
      }
      expect(screen.getByTestId("general-diff")).toHaveTextContent(
        /Before.*→.*After/,
      );
    },
  );

  it("replaces the preview with approved work status when approval refreshes before the parent", async () => {
    const initial = futureProposal();
    mocks.proposal = initial;
    const ui = () => (
      <MemoryRouter>
        <FutureApplyFooter
          proposal={initial}
          approveControl={<button>Approve</button>}
        />
      </MemoryRouter>
    );
    const { rerender } = render(ui());
    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(mocks.readiness).not.toHaveBeenCalled();
    mocks.proposal = { ...initial, status: "APPROVED", reviewedFuture };
    rerender(ui());
    await waitFor(() =>
      expect(screen.getByText("✓ Approved")).toBeInTheDocument(),
    );
    expect(
      screen.queryByRole("button", { name: "Approve" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Once approved/)).not.toBeInTheDocument();
    expect(screen.getByTestId("mention-badge")).toHaveAttribute(
      "data-entity-type",
      "standard",
    );
    expect(screen.getByText("In progress")).toBeInTheDocument();
  });

  it("keeps multiple pending work identities distinct and leaves approval with the group", () => {
    const initial = futureProposal({
      dependencyPresentation: [
        {
          availability: "AVAILABLE",
          targetEntityId: "cap-task",
          title: "Cap Open Items at 100",
          workItemType: "STANDARD",
        },
        {
          availability: "AVAILABLE",
          targetEntityId: "bug",
          title: "Clarify hidden items",
          workItemType: "BUG",
        },
        {
          availability: "AVAILABLE",
          targetEntityId: "plan",
          title: "Deliver triage",
          workItemType: "PLAN",
        },
        { availability: "UNAVAILABLE", targetEntityId: "missing" },
      ],
    });
    mocks.proposal = initial;
    render(
      <MemoryRouter>
        <FutureApplyFooter
          proposal={initial}
          approveControl={<span>Needs approval</span>}
        />
      </MemoryRouter>,
    );
    expect(
      screen
        .getAllByTestId("mention-badge")
        .map((b) => b.getAttribute("data-entity-type")),
    ).toEqual(["standard", "bug", "plan"]);
    expect(screen.getByText("Linked work unavailable")).toBeInTheDocument();
    expect(screen.getByText("Needs approval")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Approve" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("future-apply")).toBeDisabled();
    expect(mocks.readiness).not.toHaveBeenCalled();
  });

  it("copies multiple linked badges with canonical identity and readable HTML", () => {
    const initial = futureProposal({
      dependencyPresentation: [
        {
          availability: "AVAILABLE",
          targetEntityId: "task",
          title: "Implement cap",
          workItemType: "STANDARD",
        },
        {
          availability: "AVAILABLE",
          targetEntityId: "bug",
          title: "Repair count",
          workItemType: "BUG",
        },
      ],
    });
    mocks.proposal = initial;
    render(
      <MemoryRouter>
        <FutureApplyFooter
          proposal={initial}
          approveControl={<span>Needs approval</span>}
        />
      </MemoryRouter>,
    );
    const linked = screen.getByTestId("future-linked-work");
    const range = document.createRange();
    range.selectNodeContents(linked);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const copied = new Map<string, string>();
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        setData: (type: string, value: string) => copied.set(type, value),
      },
    });
    linked.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(copied.get("text/plain")).toBe(
      "@[standard:task|Implement cap]@[bug:bug|Repair count]",
    );
    expect(copied.get("text/html")).toContain('data-entity-id="task"');
    expect(copied.get("text/html")).toContain('data-entity-id="bug"');
    selection?.removeAllRanges();
  });

  it("renders a pending future as an ordinary Feature update card", () => {
    mount(futureProposal());

    const card = screen.getByRole("region", { name: "Update Feature" });
    expect(
      within(card).getByTestId("proposal-header-action"),
    ).toHaveTextContent("Updates after linked work");
    expect(
      within(card).getByTestId("structured-requirements-diff"),
    ).toBeInTheDocument();
    expect(
      card.querySelector(`[data-requirement-id="${req2}"]`),
    ).toHaveAttribute("data-requirement-change", "added");
    // Nothing else changed, so no title/status/description diff appears.
    expect(screen.queryByTestId("general-diff")).not.toBeInTheDocument();
    expect(card.textContent).not.toContain('"records"');
    // 1. Approve, 2. Condition (named, no status), 3. greyed-out Apply.
    const footer = within(card).getByTestId("future-apply-footer");
    expect(footer).toHaveAttribute("data-state", "preview");
    expect(within(footer).getByTestId("proposal-state")).toBeInTheDocument();
    expect(within(footer).getByTestId("mention-badge")).toHaveTextContent(
      "Cap Open Items at 100",
    );
    expect(within(footer).queryByText("In progress")).not.toBeInTheDocument();
    expect(within(footer).getByTestId("future-apply")).toBeDisabled();
    expect(
      within(footer)
        .getAllByRole("listitem")
        .map((item) => item.textContent?.slice(0, 10)),
    ).toEqual(["1Approve", "2Condition", "3ApplyAppl"]);
    expect(within(footer).getByTestId("future-explainer")).toHaveTextContent(
      "An update that can be applied when the condition is met.",
    );
    expect(within(footer).queryByTestId("future-waiting")).toBeNull();
    expect(mocks.readiness).not.toHaveBeenCalled();
  });

  it("reviews mixed readiness in the real dialog and applies only the selected revision, retaining its comparison", async () => {
    const readyFuture = {
      ...reviewedFuture,
      completionEligibility: { eligible: true, blockers: [] },
    };
    const first = futureProposal({
      status: "APPROVED",
      reviewedFuture: readyFuture,
    });
    const second = futureProposal({
      id: "second-proposal",
      title: "Second revision",
      status: "APPROVED",
      reviewedFuture: { ...reviewedFuture, id: "second-future" },
    });
    const third = futureProposal({
      id: "third-proposal",
      title: "Third revision",
      status: "APPROVED",
      reviewedFuture: { ...readyFuture, id: "third-future" },
    });
    mocks.proposals.set(third.id, third);
    mocks.proposals.set(first.id, first);
    mocks.proposals.set(second.id, second);
    mocks.proposal = first;
    const offerList = [first, second, third].map((proposal, index) => ({
      futureId: proposal.reviewedFuture!.id,
      proposalId: proposal.id,
      proposalTitle: proposal.title,
      targetEntityType: "TASK",
      targetEntityId: "feature",
      applicability: {
        revision: 1,
        canApply: index !== 1,
        blockers: index !== 1 ? [] : ["COMPLETION_INCOMPLETE"],
        completionEligibility: proposal.reviewedFuture!.completionEligibility,
      },
    }));
    mocks.offers.mockResolvedValue({ data: { data: offerList } });
    mocks.readiness.mockImplementation(({ futureId }: { futureId: string }) =>
      Promise.resolve({
        data: {
          data: {
            revision: 1,
            canApply: futureId !== "second-future",
            blockers:
              futureId !== "second-future" ? [] : ["COMPLETION_INCOMPLETE"],
            completionEligibility: readyFuture.completionEligibility,
          },
        },
      }),
    );
    const currentReconciliation = mocks.reconciliation.getMockImplementation()!;
    const reconciliation = Promise.withResolvers<unknown>();
    mocks.reconciliation.mockImplementation((args: { proposalId: string }) =>
      args.proposalId === first.id
        ? reconciliation.promise
        : currentReconciliation(args),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <FutureApplicationOfferDialog
            organizationId="org"
            projectId="project"
            taskId="cap-task"
            open
            onClose={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(
        client.getQueryState([
          "proposal-future-applicability",
          "org",
          "project",
          readyFuture.id,
          readyFuture.revision,
          readyFuture.outcome,
          true,
        ])?.status,
      ).toBe("success"),
    );
    const pendingTab = await screen.findByRole("tab", {
      name: /Open Items cap requirement Not ready to apply/,
    });
    expect(pendingTab).toHaveAttribute("aria-selected", "true");
    expect(
      within(screen.getByRole("tabpanel")).getByTestId("future-apply"),
    ).toBeDisabled();
    reconciliation.resolve(
      await currentReconciliation({ proposalId: first.id }),
    );
    const firstTab = await screen.findByRole("tab", {
      name: /Open Items cap requirement Ready to apply/,
    });
    fireEvent.click(
      screen.getByRole("tab", {
        name: /Second revision Waiting for linked work/,
      }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("tabpanel")).getByTestId("future-apply"),
      ).toBeDisabled(),
    );
    fireEvent.click(firstTab);
    const panel = screen.getByRole("tabpanel");
    const apply = within(panel).getByTestId("future-apply");
    await waitFor(() => expect(apply).toBeEnabled());
    expect(
      within(panel).getByTestId("structured-requirements-diff"),
    ).toBeInTheDocument();
    mocks.apply.mockRejectedValueOnce(new Error("Application failed"));
    fireEvent.click(apply);
    await screen.findByText(/Application failed/);
    await waitFor(() => expect(apply).toBeEnabled());
    expect(
      within(panel).getByRole("button", { name: "Collapse update" }),
    ).toHaveAttribute("aria-expanded", "true");
    mocks.apply.mockImplementationOnce(async () => {
      const appliedFuture = {
        ...readyFuture,
        outcome: "APPLIED" as const,
        appliedRevision: 1,
      };
      mocks.proposals.set(first.id, {
        ...first,
        reviewedFuture: appliedFuture,
      });
      return { data: { data: { status: "APPLIED", future: appliedFuture } } };
    });
    mocks.offers.mockResolvedValue({ data: { data: offerList.slice(1) } });
    fireEvent.click(apply);
    await within(screen.getByRole("tabpanel")).findByText("✓ Applied");
    expect(mocks.apply).toHaveBeenLastCalledWith({
      organizationId: "org",
      projectId: "project",
      futureId: "future",
      futureApplyRequest: { expectedRevision: 1 },
    });
    expect(
      screen.getByRole("tab", { name: /Open Items cap requirement Applied/ }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("tabpanel")).getByRole("button", {
        name: "Collapse update",
      }),
    ).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(
      screen.getByRole("tab", { name: /Third revision Ready to apply/ }),
    );
    const thirdApply = within(screen.getByRole("tabpanel")).getByTestId(
      "future-apply",
    );
    await waitFor(() => expect(thirdApply).toBeEnabled());
    mocks.apply.mockRejectedValueOnce(
      new Error("Sibling remains independently actionable"),
    );
    fireEvent.click(thirdApply);
    await screen.findByText(/Sibling remains independently actionable/);
    expect(mocks.apply).toHaveBeenLastCalledWith({
      organizationId: "org",
      projectId: "project",
      futureId: "third-future",
      futureApplyRequest: { expectedRevision: 1 },
    });
  });

  it("starts the review expanded, lets the user collapse it, and keeps the single guarded action in a persistent footer", async () => {
    const footerTarget = document.createElement("div");
    document.body.appendChild(footerTarget);
    const view = mount(
      futureProposal({ status: "APPROVED", reviewedFuture }),
      footerTarget,
    );
    expect(
      screen.getByTestId("future-apply-footer").parentElement?.parentElement,
    ).toBeTruthy();
    expect(within(footerTarget).getByText("✓ Approved")).toBeInTheDocument();
    expect(screen.getAllByTestId("future-apply")).toHaveLength(1);
    await waitFor(() =>
      expect(within(footerTarget).getByTestId("future-apply")).toBeDisabled(),
    );
    expect(
      screen.getByTestId("structured-requirements-diff"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Collapse update" }),
    ).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Collapse update" }));
    expect(
      screen.getByRole("button", { name: "Expand update" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(
      within(footerTarget).getByTestId("future-apply"),
    ).toBeInTheDocument();
    view.unmount();
    footerTarget.remove();
  });

  it("shows the numbered Approved / Condition / Apply list once approved", async () => {
    mount(futureProposal({ status: "APPROVED", reviewedFuture }));

    const footer = screen.getByTestId("future-apply-footer");
    expect(screen.queryByTestId("proposal-state")).not.toBeInTheDocument();
    expect(within(footer).getByText("✓ Approved")).toBeInTheDocument();
    expect(within(footer).getByTestId("future-dependency")).toHaveTextContent(
      "Cap Open Items at 100In progress",
    );
    const sequence = within(footer).getByTestId("future-review-sequence");
    expect(sequence.querySelector("ol")).not.toBeNull();
    expect(
      within(sequence).getByTestId("future-step-approve"),
    ).toHaveTextContent("1Approve✓ Approved");
    const condition = within(sequence).getByTestId("future-step-condition");
    expect(condition).toHaveTextContent(/^2Condition/);
    expect(within(condition).getByTestId("future-dependency")).toBeVisible();
    expect(
      await within(condition).findByRole("button", {
        name: "Refresh linked work status",
      }),
    ).toBeInTheDocument();
    expect(
      within(within(sequence).getByTestId("future-step-apply")).getByTestId(
        "future-apply",
      ),
    ).toBeDisabled();
    expect(within(sequence).getByTestId("future-explainer")).toHaveTextContent(
      "An update that can be applied when the condition is met.",
    );
    expect(
      within(sequence).queryByTestId("future-waiting"),
    ).not.toBeInTheDocument();
    expect(footer.textContent).not.toMatch(/incomplete|readiness/i);
  });

  it.each(["pending", "approved", "applied"] as const)(
    "keeps multiple long linked mentions collapsed without scrolling when %s",
    (state) => {
      const linked = [0, 1].map((index) => ({
        ...reviewedFuture.dependencyPresentation[0],
        targetEntityId: `linked-work-${index}`,
        title: `Linked implementation ${index} with a deliberately long title that must truncate`,
      }));
      mount(
        futureProposal({
          status: state === "pending" ? "DRAFT" : "APPROVED",
          dependencyPresentation: linked.map(
            ({ status, ...dependency }) => dependency,
          ),
          reviewedFuture:
            state === "pending"
              ? undefined
              : {
                  ...reviewedFuture,
                  outcome: state === "applied" ? "APPLIED" : "STAGED",
                  appliedRevision: state === "applied" ? 1 : undefined,
                  dependencyPresentation: linked,
                },
        }),
      );
      const sequence = screen.getByTestId("future-review-sequence");
      const middle = within(sequence).getByTestId("future-linked-work");
      expect(getComputedStyle(middle).overflow).toBe("hidden");
      expect(getComputedStyle(sequence).overflow).toBe("hidden");
      expect(within(middle).getAllByTestId("mention-badge")).toHaveLength(2);
      expect(
        middle.querySelector('[data-testid="work-item-inline-mention"]'),
      ).toBeNull();
      expect(sequence).not.toHaveTextContent("Previously approved");
      expect(
        within(sequence).getByTestId("future-step-condition"),
      ).toHaveTextContent(/^2Conditions/);
      expect(
        within(sequence).getByTestId("future-explainer"),
      ).toHaveTextContent(
        "An update that can be applied when the conditions are met.",
      );
      expect(within(middle).queryAllByText(/In progress/)).toHaveLength(
        state === "pending" ? 0 : 2,
      );
      if (state === "applied") {
        expect(within(sequence).getByText("✓ Applied")).toBeVisible();
        expect(sequence).not.toHaveTextContent(/Applied version/);
      }
    },
  );

  it("shows a cancellation as one plain line on the ordinary card", () => {
    mount(
      futureProposal({
        updates: {
          operation: "CANCEL",
          futureId: "future",
          expectedRevision: 1,
        } as unknown as ProposalResponseDto["updates"],
        reviewedFuture,
      }),
    );
    expect(screen.getByTestId("future-cancel-notice")).toHaveTextContent(
      "Cancels this approved change.",
    );
    expect(screen.getByTestId("proposal-state")).toBeInTheDocument();
  });
});

it("shows approved future drift through real shared review and hides the unresolved comparison", async () => {
  const proposal = futureProposal({ status: "APPROVED", reviewedFuture });
  mocks.reconciliation.mockResolvedValue({
    data: {
      data: {
        status: "RECONCILIATION_REQUIRED",
        currentBases: [
          {
            entityType: "TASK",
            entityId: "feature",
            version: "v2",
            content: { name: "Current" },
          },
        ],
        revisions: [],
        conflictingPaths: ["name"],
        interveningProposals: [],
        overlaps: [
          {
            path: "name",
            currentValue: "Current",
            proposedValue: "Intended",
            interveningProposalId: null,
          },
        ],
      },
    },
  });
  mount(proposal);
  expect(
    await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
  ).toBeVisible();
  expect(screen.getByTestId("proposal-reconciliation-agent-fix")).toBeVisible();
  expect(screen.getByTestId("proposal-three-way-review")).toBeVisible();
  expect(screen.getByText("When this was proposed")).toBeVisible();
  expect(screen.queryByText(/Original evidence is unavailable/)).toBeNull();
  expect(screen.getByTestId("proposal-three-way-review")).toHaveTextContent(
    "Open Items",
  );
  expect(screen.getByText("Proposal")).toBeVisible();
  expect(
    screen.getByTestId("proposal-reconciliation-stages"),
  ).toHaveTextContent("Resolve conflict");
  expect(screen.queryByText("✓ Approved")).toBeNull();
  expect(screen.queryByTestId("future-linked-work")).toBeNull();
  expect(screen.queryByTestId("general-diff")).toBeNull();
  expect(screen.queryByTestId("future-apply")).toBeNull();
});

it("keeps previous approval and authoritative linked work visible while a revised future awaits review", async () => {
  const proposal = futureProposal({
    reviewedFuture: {
      ...reviewedFuture,
      latestProposalId: "previous",
      dependencyPresentation: reviewedFuture.dependencyPresentation.map(
        (dependency) => ({ ...dependency, status: "COMPLETED" }),
      ),
    },
  });
  mocks.proposal = proposal;
  mount(proposal);
  expect(await screen.findByText("✓ Approved")).toBeVisible();
  expect(screen.getByTestId("future-apply")).toBeDisabled();
  expect(screen.getByTestId("future-waiting")).toHaveTextContent(
    "Approval stores the same future and leaves live content unchanged",
  );
  expect(screen.getByTestId("proposal-state")).toBeVisible();
});

it.each(["APPROVED", "DRAFT"] as const)(
  "shows a retryable blocker when a %s future response omits linked-work presentation",
  async (status) => {
    // Reproduce a real response missing a field required by the current API contract.
    const incomplete = { ...reviewedFuture };
    Reflect.deleteProperty(incomplete, "dependencyPresentation");
    const proposal = futureProposal({ status, reviewedFuture: incomplete });
    mocks.proposal = proposal;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const tree = (current: ProposalResponseDto) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <FutureApplyFooter
            proposal={current}
            approveControl={
              status === "DRAFT" ? <button>Approve revision</button> : undefined
            }
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(tree(proposal));
    expect(
      screen.getByTestId("future-linked-work-unavailable"),
    ).toHaveTextContent("Linked work details are unavailable");
    expect(screen.queryByTestId("future-apply")).toBeNull();
    expect(screen.queryByText("Approve revision")).toBeNull();
    expect(mocks.readiness).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    const refreshed = { ...proposal, reviewedFuture };
    mocks.proposal = refreshed;
    view.rerender(tree(refreshed));
    expect(screen.queryByTestId("future-linked-work-unavailable")).toBeNull();
    expect(screen.getByTestId("future-linked-work")).toHaveTextContent(
      "Cap Open Items at 100",
    );
    expect(screen.getByTestId("future-apply")).toBeDisabled();
  },
);

it("reviews a reconciliation refinement with the real shared comparison and approval controls inside Resolve", async () => {
  mocks.realControls = true;
  const proposal = futureProposal({ reviewedFuture });
  mocks.proposal = proposal;
  const approve = vi.fn();
  const applied = vi.fn();
  render(
    <MemoryRouter>
      <UpdateProposal
        organizationId="org"
        projectId="project"
        proposals={[proposal]}
        renderMode="reconciliation-refinement"
        onApply={approve}
        onApplied={applied}
        onReject={vi.fn()}
      />
    </MemoryRouter>,
  );
  const approveButton = await screen.findByTestId("proposal-approve");
  await waitFor(() => expect(approveButton).toBeEnabled());
  expect(screen.queryByTestId("future-apply")).toBeNull();
  expect(screen.getByText("Cap Open Items at 100")).toBeVisible();
  fireEvent.click(approveButton);
  await waitFor(() => expect(approve).toHaveBeenCalledWith(proposal.id, {}));
  expect(applied).not.toHaveBeenCalled();
  expect(mocks.apply).not.toHaveBeenCalled();
});

describe("rejecting a conflicted proposal", () => {
  const conflicted = () =>
    futureProposal({
      action: ProposalAction.Update,
      updates: { name: "Intended" },
    });

  beforeEach(() => {
    mocks.realControls = true;
    mocks.reconciliation.mockResolvedValue({
      data: {
        data: {
          status: "RECONCILIATION_REQUIRED",
          currentBases: [
            {
              entityType: "TASK",
              entityId: "feature",
              version: "v2",
              content: { name: "Current" },
            },
          ],
          revisions: [],
          conflictingPaths: ["name"],
          interveningProposals: [],
          overlaps: [
            {
              path: "name",
              currentValue: "Current",
              proposedValue: "Intended",
              interveningProposalId: null,
            },
          ],
        },
      },
    });
  });

  const rejectWithReason = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    fireEvent.change(await screen.findByLabelText(/Reason for rejection/), {
      target: { value: "Obsolete" },
    });
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject" }));
  };

  it.each(["proposal page", "conversation"])(
    "offers only Reject beside the resolution choices on the %s, including in Choose sections",
    async (surface) => {
      const onReject = vi.fn();
      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <UpdateProposal
              renderMode={surface === "proposal page" ? "detail" : undefined}
              proposals={[conflicted()]}
              onApply={vi.fn()}
              onReject={onReject}
              organizationId="org"
              projectId="project"
            />
          </MemoryRouter>
        </QueryClientProvider>,
        { wrapper: themeWrapper },
      );

      fireEvent.click(
        await screen.findByTestId("proposal-reconciliation-edit-by-hand"),
      );
      expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
      expect(screen.queryByTestId("proposal-approve")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByTestId("proposal-approve")).toBeNull();
      await rejectWithReason();

      await waitFor(() =>
        expect(onReject).toHaveBeenCalledWith("future-proposal", "Obsolete"),
      );
    },
  );

  it("offers only Reject to a grouped member", async () => {
    const onReject = vi.fn().mockResolvedValue(undefined);
    const proposal = conflicted();
    const member: ProposalGroupMemberSnapshot = {
      memberId: "member",
      memberOrder: 1,
      proposal,
      executionState: ProposalGroupMemberExecutionState.PendingApproval,
      approvalProgress: {
        requiredApprovals: 1,
        receivedApprovals: 0,
        approvalSatisfied: false,
      },
      dependencies: [],
      attempt: null,
      terminalTimestamps: {
        appliedAt: null,
        rejectedAt: null,
        invalidatedAt: null,
        failedAt: null,
      },
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ProposalGroupMemberReview
            member={member}
            members={[member]}
            organizationId="org"
            projectId="project"
            journeyFlow={false}
            isDeciding={false}
            onApprove={vi.fn()}
            onReject={onReject}
          />
        </MemoryRouter>
      </QueryClientProvider>,
      { wrapper: themeWrapper },
    );

    await screen.findByTestId("proposal-reconciliation-choices");
    expect(screen.queryByTestId("proposal-group-member-approve")).toBeNull();
    await rejectWithReason();

    await waitFor(() =>
      expect(onReject).toHaveBeenCalledWith("future-proposal", "Obsolete"),
    );
  });
});
