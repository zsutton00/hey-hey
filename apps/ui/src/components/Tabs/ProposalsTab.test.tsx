import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import type { SetupServer } from "msw/node";
import { NuqsTestingAdapter, type UrlUpdateEvent } from "nuqs/adapters/testing";
import type React from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithQueryClient } from "../../test/renderWithQueryClient";
import { ProposalsTab } from "./ProposalsTab";

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: vi.fn() },
  useTranslation: () => ({ t: (key: string) => key }),
}));

// The row's context-menu wrapper reads entity context; it is not under test here.
vi.mock("@hey-hey/ui-common/components/InteractionComponent", () => ({
  InteractionComponent: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

const server = (globalThis as unknown as { mswServer: SetupServer }).mswServer;

const LIST_URL = "*/organizations/org-1/projects/proj-1/proposals";

/** The server's side of the split: future revisions vs everything else. */
const proposalRow = (overrides: Record<string, unknown>) => ({
  organizationId: "org-1",
  projectId: "proj-1",
  type: "SINGLE",
  targetEntityType: "TASK",
  targetEntityId: "task-1",
  requestorId: "user-1",
  requiredApprovals: 1,
  approvals: [],
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...overrides,
});

const standardRow = proposalRow({
  id: "standard-1",
  action: "UPDATE",
  status: "DRAFT",
  title: "Rename the task",
});

const cancelledFutureRow = proposalRow({
  id: "future-1",
  action: "VERSIONED_UPDATE",
  status: "APPROVED",
  title: "Later rename",
  groupMembership: { groupId: "group-1" },
  reviewedFuture: {
    latestProposalId: "future-1",
    outcome: "CANCELLED",
    revision: 1,
    completionEligibility: { eligible: true },
  },
});

let requests: URLSearchParams[] = [];
let futureRows: unknown[] = [];

beforeEach(() => {
  requests = [];
  futureRows = [cancelledFutureRow];
  server.use(
    http.get(LIST_URL, ({ request }) => {
      const params = new URL(request.url).searchParams;
      requests.push(params);
      const data =
        params.get("futureRevision") === "true" ? futureRows : [standardRow];
      return HttpResponse.json({
        success: true,
        data: { data, total: data.length, limit: 20, offset: 0 },
      });
    }),
  );
});

function renderTab(searchParams = "") {
  const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
  renderWithQueryClient(
    <MemoryRouter>
      <NuqsTestingAdapter
        searchParams={searchParams}
        onUrlUpdate={onUrlUpdate}
        hasMemory
      >
        <ProposalsTab organizationId="org-1" projectId="proj-1" />
      </NuqsTestingAdapter>
    </MemoryRouter>,
  );
  return { onUrlUpdate };
}

const lastRequest = () => requests[requests.length - 1];

describe("ProposalsTab subtabs", () => {
  it("opens Standard by default and lists only proposals that are not future revisions", async () => {
    renderTab();

    expect(await screen.findByText("Rename the task")).toBeInTheDocument();
    expect(lastRequest().get("futureRevision")).toBe("false");
    expect(
      screen.getByRole("button", { name: "proposals.subTabs.standard" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("Later rename")).not.toBeInTheDocument();
  });

  it("falls back to Standard for an unknown subtab in the URL", async () => {
    renderTab("?proposalSubTab=bogus");

    expect(await screen.findByText("Rename the task")).toBeInTheDocument();
    expect(lastRequest().get("futureRevision")).toBe("false");
  });

  it("restores Future Revisions from the URL, with row state and grouped review links", async () => {
    renderTab("?proposalSubTab=future-revisions");

    const title = await screen.findByText("Later rename");
    expect(lastRequest().get("futureRevision")).toBe("true");
    expect(screen.getByText("futureRevisionRow.cancelled")).toBeInTheDocument();
    expect(title.closest("a")).toHaveAttribute(
      "href",
      expect.stringContaining("group-1"),
    );
    expect(screen.queryByText("Rename the task")).not.toBeInTheDocument();
  });

  it("says there are no future revisions when that subtab is empty", async () => {
    futureRows = [];
    renderTab("?proposalSubTab=future-revisions");

    expect(
      await screen.findByText("proposals.subTabs.noFutureRevisions"),
    ).toBeInTheDocument();
  });

  it("keeps filters and sort, returns to the first page and records the switch in history", async () => {
    const user = userEvent.setup();
    const { onUrlUpdate } = renderTab(
      "?proposalStatus=APPROVED&proposalSort=oldest&proposalPage=3",
    );
    expect(await screen.findByText("Rename the task")).toBeInTheDocument();
    onUrlUpdate.mockClear();

    await user.click(
      screen.getByRole("button", { name: "proposals.subTabs.futureRevisions" }),
    );

    await waitFor(() =>
      expect(lastRequest().get("futureRevision")).toBe("true"),
    );
    expect(lastRequest().get("status")).toBe("APPROVED");
    expect(lastRequest().get("offset")).toBe("0");

    const update = onUrlUpdate.mock.calls.at(-1)![0];
    expect(update.searchParams.get("proposalSubTab")).toBe("future-revisions");
    expect(update.searchParams.get("proposalStatus")).toBe("APPROVED");
    expect(update.searchParams.get("proposalSort")).toBe("oldest");
    expect(update.searchParams.get("proposalPage")).toBeNull();
    expect(update.options.history).toBe("push");
    expect(await screen.findByText("Later rename")).toBeInTheDocument();
  });

  it("ignores a slow response for a superseded subtab", async () => {
    const user = userEvent.setup();
    let releaseStandard: () => void = () => undefined;
    const standardGate = new Promise<void>((resolve) => {
      releaseStandard = resolve;
    });
    server.use(
      http.get(LIST_URL, async ({ request }) => {
        const params = new URL(request.url).searchParams;
        requests.push(params);
        const future = params.get("futureRevision") === "true";
        if (!future) {
          await standardGate;
        }
        const data = future ? [cancelledFutureRow] : [standardRow];
        return HttpResponse.json({
          success: true,
          data: { data, total: data.length, limit: 20, offset: 0 },
        });
      }),
    );
    renderTab();
    await waitFor(() => expect(requests.length).toBeGreaterThan(0));

    await user.click(
      screen.getByRole("button", { name: "proposals.subTabs.futureRevisions" }),
    );
    expect(await screen.findByText("Later rename")).toBeInTheDocument();

    releaseStandard();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.getByText("Later rename")).toBeInTheDocument();
    expect(screen.queryByText("Rename the task")).not.toBeInTheDocument();
  });

  it("hides the other subtab's rows when a switch fails", async () => {
    const user = userEvent.setup();
    server.use(
      http.get(LIST_URL, ({ request }) => {
        if (
          new URL(request.url).searchParams.get("futureRevision") === "true"
        ) {
          return HttpResponse.error();
        }
        return HttpResponse.json({
          success: true,
          data: { data: [standardRow], total: 1, limit: 20, offset: 0 },
        });
      }),
    );
    renderTab();
    expect(await screen.findByText("Rename the task")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "proposals.subTabs.futureRevisions" }),
    );

    await waitFor(() =>
      expect(screen.queryByText("Rename the task")).not.toBeInTheDocument(),
    );
  });
});
