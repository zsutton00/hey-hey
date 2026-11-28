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
        "completionDependencyId",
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
    await screen.findByText("No revisions are waiting on this item."),
  ).toBeVisible();
});

it("keeps the Plan caller on the same proposal-specific review route", async () => {
  globalThis.mswServer.use(
    http.get(proposalsEndpoint, ({ request }) => {
      expect(
        new URL(request.url).searchParams.get("completionDependencyId"),
      ).toBe("plan");
      return proposalPage([proposal]);
    }),
  );
  render(
    <DependentFutures organizationId="org" projectId="project" taskId="plan" />,
    {
      wrapper: withQueryClient(),
    },
  );
  expect(
    (await screen.findByText("Reviewed direction")).closest("a"),
  ).toHaveAttribute("href", "/projects/project/proposals/proposal");
});
