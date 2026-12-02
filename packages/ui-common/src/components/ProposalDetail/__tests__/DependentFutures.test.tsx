import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type {
  FutureApplicability,
  FutureRevisionMutation,
  FutureRevisionResponse,
} from "../../../api";
import "../../../i18n";
import { DependentFutures } from "../DependentFutures";

const proposal = vi.hoisted(() => ({
  id: "proposal",
  title: "Reviewed direction",
  action: "UPDATE",
  type: "SINGLE",
  status: "DRAFT",
  targetEntityType: "TASK",
  targetEntityId: "target",
  requiredApprovals: 1,
  approvals: [],
  influences: [],
  updates: {},
  createdAt: "2026-01-01T00:00:00.000Z",
}));
vi.stubGlobal(
  "IntersectionObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
vi.mock("react-router-dom", () => ({ useNavigate: vi.fn(() => vi.fn()) }));
vi.mock("../../../data/hooks/useEntityContext", () => ({
  useEntityContext: vi.fn(() => ({
    data: null,
    isLoading: false,
    error: null,
    fetch: vi.fn(),
  })),
}));
vi.mock("../../InteractionComponent/useEntityConversationLauncher", () => ({
  useEntityConversationLauncher: vi.fn(() => ({
    launch: vi.fn().mockResolvedValue(true),
    isLoading: false,
    error: null,
  })),
}));
vi.mock("../../../contexts/PathServiceContext", () => ({
  usePathService: () => ({
    proposal: ({
      projectId,
      proposalId,
    }: {
      projectId: string;
      proposalId: string;
    }) => `/projects/${projectId}/proposals/${proposalId}`,
  }),
}));

const proposalsEndpoint =
  "*/api/v1/organizations/org/projects/project/proposals";
const applicabilityEndpoint = `${proposalsEndpoint}/futures/:futureId/applicability`;

const dependency = {
  edgeType: "DEPENDS_ON",
  targetEntityType: "TASK",
  targetEntityId: "work",
} satisfies FutureRevisionResponse["dependencies"][number];
const waiting = {
  eligible: false,
  blockers: [{ dependency, reason: "INCOMPLETE", status: "ACTIVE" }],
} satisfies FutureRevisionResponse["completionEligibility"];
const ready = {
  revision: 2,
  canApply: true,
  blockers: [],
  completionEligibility: { eligible: true, blockers: [] },
} satisfies FutureApplicability;

function approvedFuture(
  proposalId: string,
  overrides: Partial<FutureRevisionResponse> = {},
) {
  const content = {
    id: "target",
    name: "Workspace settings",
    type: "FEATURE",
    organizationId: "org",
    projectId: "project",
    status: "ACTIVE",
    source: "user",
    sections: [],
  } satisfies FutureRevisionResponse["result"];
  const id = `future-${proposalId}`;
  const baseline = {
    kind: "LIVE",
    revision: "basis",
    content,
  } satisfies FutureRevisionResponse["baseline"];
  const result = { ...content, name: "Workspace defaults" };
  const initialReview = {
    operation: "REVISE",
    futureId: id,
    expectedRevision: 0,
    baseline,
    result,
    dependencies: [dependency],
  } satisfies FutureRevisionMutation;
  const latestReview: FutureRevisionMutation =
    overrides.outcome === "CANCELLED"
      ? { operation: "CANCEL", futureId: id, expectedRevision: 1 }
      : { ...initialReview, expectedRevision: 1 };
  const future = {
    id,
    organizationId: "org",
    projectId: "project",
    targetEntityType: "TASK",
    targetEntityId: "target",
    revision: 2,
    outcome: "STAGED",
    originatingProposalId: "initial-review",
    latestProposalId: proposalId,
    baseline,
    result,
    dependencies: [dependency],
    dependencyPresentation: [],
    history: [
      {
        revision: 1,
        proposalId: "initial-review",
        reviewedAt: proposal.createdAt,
        mutation: initialReview,
      },
      {
        revision: 2,
        proposalId: overrides.latestProposalId ?? proposalId,
        reviewedAt: proposal.createdAt,
        mutation: latestReview,
      },
    ],
    completionEligibility: ready.completionEligibility,
    ...overrides,
    outstandingRefinementProposalIds: [],
  } satisfies Omit<
    FutureRevisionResponse,
    "outstandingRefinementProposalIds"
  > & {
    outstandingRefinementProposalIds: string[];
  };
  return {
    ...proposal,
    id: proposalId,
    title: `Review ${proposalId}`,
    action: "VERSIONED_UPDATE",
    status: "APPROVED",
    organizationId: "org",
    projectId: "project",
    updates: latestReview,
    reviewedFuture: future,
  };
}

function revisionLink(proposalId: string) {
  return screen
    .getByRole("heading", { name: `Review ${proposalId}` })
    .closest("a")!;
}

function versions(taskId: string) {
  return (
    <DependentFutures
      organizationId="org"
      projectId="project"
      taskId={taskId}
      inVersionsTab
    />
  );
}

function proposalPage(rows: object[], total = rows.length, offset = 0) {
  return HttpResponse.json({ data: { data: rows, total, limit: 20, offset } });
}

function allowEmptyNameLookup() {
  globalThis.mswServer.use(
    http.post("*/api/v1/organizations/org/entities/names", () =>
      HttpResponse.json([]),
    ),
  );
}

function withQueryClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

it("lists the item's own upcoming versions, not revisions waiting on its work", async () => {
  allowEmptyNameLookup();
  globalThis.mswServer.use(
    http.get(proposalsEndpoint, ({ request }) => {
      const params = new URL(request.url).searchParams;
      return params.get("futureTargetEntityId") === "work" &&
        !params.has("completionDependencyId")
        ? proposalPage([{ ...proposal, title: "Next version of this item" }])
        : proposalPage([{ ...proposal, title: "Another item's revision" }]);
    }),
  );
  render(versions("work"), { wrapper: withQueryClient() });
  expect(
    await screen.findByRole("heading", { name: "Next version of this item" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Another item's revision" }),
  ).not.toBeInTheDocument();
});

it("lists revisions of other items waiting on a task's work, named by the affected item", async () => {
  globalThis.mswServer.use(
    http.post("*/api/v1/organizations/org/entities/names", () =>
      HttpResponse.json([
        {
          entityId: "feature",
          entityType: "TASK",
          entityName: "Affected feature",
        },
      ]),
    ),
    http.get(proposalsEndpoint, ({ request }) => {
      const params = new URL(request.url).searchParams;
      return params.get("completionDependencyId") === "task" &&
        !params.has("futureTargetEntityId")
        ? proposalPage([
            {
              ...proposal,
              id: "dependent",
              targetEntityId: "feature",
              targetEntityType: "TASK",
            },
          ])
        : proposalPage([]);
    }),
  );
  render(
    <DependentFutures
      organizationId="org"
      projectId="project"
      taskId="task"
      inVersionsTab
      listsOwnVersions={false}
    />,
    { wrapper: withQueryClient() },
  );
  const row = (await screen.findByText("Affected feature")).closest("a")!;
  expect(row).toHaveAttribute("href", "/projects/project/proposals/dependent");
  expect(within(row).getByText("Reviewed direction")).toBeVisible();
});

it("refreshes linked versions once per activation and keeps cached rows visible", async () => {
  const requests: string[] = [];
  let finishRefresh!: () => void;
  const refresh = new Promise<void>((resolve) => {
    finishRefresh = resolve;
  });
  globalThis.mswServer.use(
    http.post(
      "*/api/v1/organizations/org/entities/names",
      async ({ request }) => {
        const body = await request.json();
        expect(body).toEqual({
          entities: expect.arrayContaining([
            { entityId: "target", entityType: "TASK" },
          ]),
        });
        return HttpResponse.json([
          {
            entityId: "target",
            entityType: "TASK",
            entityName: "Work item settings",
          },
          {
            entityId: "other",
            entityType: "TASK",
            entityName: "Project settings",
          },
        ]);
      },
    ),
    http.get(proposalsEndpoint, async ({ request }) => {
      const dependency = new URL(request.url).searchParams.get(
        "futureTargetEntityId",
      );
      requests.push(dependency ?? "");
      if (requests.length === 1) {
        return proposalPage([
          proposal,
          {
            ...proposal,
            id: "second",
            title: "Clarify defaults",
            status: "APPROVED",
          },
          { ...proposal, id: "third", targetEntityId: "other", title: null },
        ]);
      }

      await refresh;
      return proposalPage([{ ...proposal, status: "REJECTED" }]);
    }),
  );

  const view = render(versions("work"), { wrapper: withQueryClient() });
  const first = (await screen.findByText("Reviewed direction")).closest("a")!;
  const second = screen.getByText("Clarify defaults").closest("a")!;
  const third = (await screen.findByText("Project settings")).closest("a")!;
  expect(first).toHaveAttribute("href", "/projects/project/proposals/proposal");
  expect(second).toHaveAttribute("href", "/projects/project/proposals/second");
  expect(third).toHaveAttribute("href", "/projects/project/proposals/third");
  expect(within(first).getByText("Work item settings")).toBeVisible();
  expect(within(second).getByText("Work item settings")).toBeVisible();
  expect(within(first).getByText("Needs review")).toBeVisible();
  expect(within(second).getByText("Approved")).toBeVisible();
  expect(requests).toEqual(["work"]);

  view.rerender(<div />);
  view.rerender(versions("work"));
  await waitFor(() => expect(requests).toEqual(["work", "work"]));
  expect(screen.getByText("Reviewed direction")).toBeVisible();
  const cached = screen.getByText("Reviewed direction").closest("a")!;
  expect(within(cached).getByText("Needs review")).toBeVisible();

  finishRefresh();
  expect(await screen.findByText("Rejected")).toBeVisible();
  expect(screen.queryByText("Clarify defaults")).not.toBeInTheDocument();
  expect(requests).toEqual(["work", "work"]);
});

it("pages through the linked revisions", async () => {
  allowEmptyNameLookup();
  globalThis.mswServer.use(
    http.get(proposalsEndpoint, ({ request }) => {
      const offset = Number(new URL(request.url).searchParams.get("offset"));
      return offset === 20
        ? proposalPage([{ ...proposal, title: "Next revision" }], 21, offset)
        : proposalPage([proposal], 21);
    }),
  );
  render(versions("work"), { wrapper: withQueryClient() });
  fireEvent.click(await screen.findByRole("button", { name: "Next" }));
  expect(
    await screen.findByRole("heading", { name: "Next revision" }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Previous" }));
  expect(
    await screen.findByRole("heading", { name: "Reviewed direction" }),
  ).toBeVisible();
});

it("explains when no revisions are linked", async () => {
  globalThis.mswServer.use(http.get(proposalsEndpoint, () => proposalPage([])));
  render(versions("work"), { wrapper: withQueryClient() });
  expect(
    await screen.findByText("This item has no upcoming versions."),
  ).toBeVisible();
});

it("shows the application state of each approved version and reads only eligible staged revisions", async () => {
  allowEmptyNameLookup();
  const requests: string[] = [];
  const rows = [
    approvedFuture("waiting", { completionEligibility: waiting }),
    approvedFuture("ready"),
    approvedFuture("applied", {
      outcome: "APPLIED",
      appliedRevision: 2,
      completionEligibility: waiting,
    }),
    approvedFuture("cancelled", { outcome: "CANCELLED" }),
    approvedFuture("blocked"),
    approvedFuture("failed"),
    approvedFuture("different-revision"),
    approvedFuture("different-proposal", { latestProposalId: "newer-review" }),
    approvedFuture("different-application", {
      outcome: "APPLIED",
      appliedRevision: 1,
    }),
    approvedFuture("terminal-race"),
    { ...approvedFuture("missing"), reviewedFuture: null },
    proposal,
  ];
  globalThis.mswServer.use(
    http.get(proposalsEndpoint, () => proposalPage(rows)),
    http.get(applicabilityEndpoint, ({ params }) => {
      requests.push(String(params.futureId));
      if (params.futureId === "future-failed") {
        return HttpResponse.json({}, { status: 503 });
      }
      const response: FutureApplicability = { ...ready };
      if (params.futureId === "future-different-revision") {
        response.revision = 3;
      }
      if (params.futureId === "future-blocked") {
        response.canApply = false;
        response.blockers = ["BASELINE_CHANGED"];
      }
      if (params.futureId === "future-terminal-race") {
        response.canApply = false;
        response.blockers = ["APPLIED"];
      }
      return HttpResponse.json({ data: response });
    }),
  );

  render(versions("work"), { wrapper: withQueryClient() });
  expect(await screen.findByText("Ready to apply")).toBeInTheDocument();
  const expected = {
    waiting: "Waiting for linked work",
    ready: "Ready to apply",
    applied: "Applied",
    cancelled: "Cancelled",
    blocked: "Not ready to apply",
    failed: "Application status unavailable",
    "different-revision": "Application status unavailable",
    "different-proposal": "Application status unavailable",
    "different-application": "Application status unavailable",
    "terminal-race": "Application status unavailable",
    missing: "Application status unavailable",
  };
  for (const [id, status] of Object.entries(expected)) {
    const link = revisionLink(id);
    expect(link).toHaveAttribute("href", `/projects/project/proposals/${id}`);
    expect(within(link).getByText("Approved")).toBeInTheDocument();
    expect(await within(link).findByText(status)).toBeInTheDocument();
  }
  expect(requests.sort()).toEqual([
    "future-blocked",
    "future-different-revision",
    "future-failed",
    "future-ready",
    "future-terminal-race",
  ]);
  expect(screen.getByText("Needs review")).toBeInTheDocument();
});

it("rechecks readiness when Versions reopens and keeps Applied after linked work reopens", async () => {
  allowEmptyNameLookup();
  let selected = approvedFuture("selected", { completionEligibility: waiting });
  let applicability: FutureApplicability = ready;
  let finishCheck!: () => void;
  const check = new Promise<void>((resolve) => {
    finishCheck = resolve;
  });
  let readinessReads = 0;
  globalThis.mswServer.use(
    http.get(proposalsEndpoint, () => proposalPage([selected])),
    http.get(applicabilityEndpoint, async () => {
      readinessReads++;
      await check;
      return HttpResponse.json({ data: applicability });
    }),
  );
  const view = render(versions("work"), { wrapper: withQueryClient() });
  function reopenVersions() {
    view.rerender(<div />);
    view.rerender(versions("work"));
  }

  expect(
    await screen.findByText("Waiting for linked work"),
  ).toBeInTheDocument();
  expect(readinessReads).toBe(0);

  selected = approvedFuture("selected");
  reopenVersions();
  expect(await screen.findByText("Checking readiness…")).toBeInTheDocument();
  finishCheck();
  expect(
    await within(revisionLink("selected")).findByText("Ready to apply"),
  ).toBeInTheDocument();

  // The applicability read can observe reopened work before the list does.
  applicability = {
    ...ready,
    canApply: false,
    blockers: ["COMPLETION_INCOMPLETE"],
    completionEligibility: waiting,
  };
  reopenVersions();
  expect(
    await screen.findByText("Waiting for linked work"),
  ).toBeInTheDocument();
  expect(readinessReads).toBe(2);

  selected = approvedFuture("selected", {
    outcome: "APPLIED",
    appliedRevision: 2,
    completionEligibility: waiting,
  });
  reopenVersions();
  expect(
    await within(revisionLink("selected")).findByText("Applied"),
  ).toBeInTheDocument();
});

it("keeps the Plan caller on the same proposal-specific review route", async () => {
  globalThis.mswServer.use(
    http.get(proposalsEndpoint, ({ request }) => {
      expect(
        new URL(request.url).searchParams.get("completionDependencyId"),
      ).toBe("plan");
      return proposalPage([approvedFuture("plan")]);
    }),
  );
  render(
    <DependentFutures organizationId="org" projectId="project" taskId="plan" />,
    {
      wrapper: withQueryClient(),
    },
  );
  expect((await screen.findByText("Review plan")).closest("a")).toHaveAttribute(
    "href",
    "/projects/project/proposals/plan",
  );
  expect(screen.getByText("Approved")).toBeInTheDocument();
  expect(screen.queryByText("Ready to apply")).not.toBeInTheDocument();
  expect(screen.queryByText("Checking readiness…")).not.toBeInTheDocument();
});
