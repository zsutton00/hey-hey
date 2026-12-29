import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { NuqsTestingAdapter, type UrlUpdateEvent } from "nuqs/adapters/testing";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@hey-hey/ui-common/i18n";
import type { ProjectChangeCommitRequest } from "@hey-hey/contracts/api";
import {
  ModalProvider,
  useModal,
  type ModalContextValue,
} from "@hey-hey/ui-common/context";
import { renderWithQueryClient } from "../../test/renderWithQueryClient";
import {
  serveTriageMachines,
  triageMachine,
} from "../../test/openItemsTriageStart";
import { ChangesView } from "./ChangesView";

// The record filters read their own catalogs; they are not under test here.
vi.mock("@hey-hey/ui-common/components", async (original) => ({
  ...(await original<typeof import("@hey-hey/ui-common/components")>()),
  ServiceSelector: () => null,
  TaskSelector: () => null,
  FeatureSelector: () => null,
}));

let host: ModalContextValue | null = null;
function HostProbe() {
  host = useModal();
  return null;
}

const organizationId = "66666666-6666-4666-8666-666666666666";
const projectId = "77777777-7777-4777-8777-777777777777";
const serviceId = "33333333-3333-4333-8333-333333333333";

const commitRequest = (
  overrides: Partial<ProjectChangeCommitRequest>,
): ProjectChangeCommitRequest => ({
  requestId: "44444444-4444-4444-8444-444444444444",
  agentSessionId: "55555555-5555-4555-8555-555555555555",
  machineId: triageMachine.machineId,
  serviceId,
  serviceName: "api",
  place: { kind: "MAIN_FOLDER", branch: "dev" },
  provider: "claude",
  model: "claude-opus-4-7",
  createdAt: "2026-12-15T10:00:00.000Z",
  status: "done",
  commits: [],
  unlinkedRecords: [],
  leftUncommitted: [],
  ...overrides,
});

const requests: ProjectChangeCommitRequest[] = [
  commitRequest({ requestId: "r-running", status: "running" }),
  commitRequest({ requestId: "r-done", status: "done" }),
  commitRequest({
    requestId: "r-failed",
    status: "failed",
    place: {
      kind: "WORKTREE",
      branch: "feature/billing",
      worktreePath: "/repos/api/billing",
    },
    instructions: "Split the tests out.",
    reason: "The working tree has a merge conflict.",
  }),
];

const renderPage = (searchParams = "") => {
  const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
  renderWithQueryClient(
    <I18nextProvider i18n={i18n}>
      <NuqsTestingAdapter
        searchParams={searchParams}
        onUrlUpdate={onUrlUpdate}
        hasMemory
      >
        <ModalProvider>
          <ChangesView organizationId={organizationId} projectId={projectId} />
          <HostProbe />
        </ModalProvider>
      </NuqsTestingAdapter>
    </I18nextProvider>,
  );
  return { onUrlUpdate };
};

beforeEach(() => {
  host = null;
  serveTriageMachines([triageMachine]);
  globalThis.mswServer.use(
    http.get("*/reports/changes", () =>
      HttpResponse.json({ data: { records: [], hasMore: false } }),
    ),
    http.get("*/reports/changes/places", () =>
      HttpResponse.json({ data: { places: [] } }),
    ),
    http.get("*/reports/changes/commit-requests", () =>
      HttpResponse.json({ data: { requests } }),
    ),
  );
});

describe("Changes page Commit requests", () => {
  it("keeps the selected sub-tab in the address and lists requests as reported", async () => {
    const user = userEvent.setup();
    const { onUrlUpdate } = renderPage();

    await user.click(screen.getByTestId("changes-tab-commit-requests"));
    expect(onUrlUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        queryString: expect.stringContaining("changesTab=commit-requests"),
      }),
    );
    expect(
      screen.queryByTestId("changes-commit-filter"),
    ).not.toBeInTheDocument();

    const rows = await screen.findAllByTestId("commit-request");
    expect(rows.map((row) => row.dataset.status)).toEqual([
      "running",
      "done",
      "failed",
    ]);
    expect(
      rows.map(
        (row) => within(row).getByText(/Running|Done|Failed/).textContent,
      ),
    ).toEqual(["Running", "Done", "Failed"]);
    expect(rows[2]).toHaveTextContent(
      "Local computer · api · Worktree: feature/billing",
    );
    expect(rows[2]).toHaveTextContent("The working tree has a merge conflict.");
    expect(rows[0]).toHaveTextContent(
      `Started ${new Date("2026-12-15T10:00:00.000Z").toLocaleString()}`,
    );
    // Only a failed request offers Retry.
    expect(
      rows.map((row) => !!within(row).queryByTestId("commit-request-retry")),
    ).toEqual([false, false, true]);
  });

  it("opens a request's results with View and a refilled form with Retry", async () => {
    const user = userEvent.setup();
    // Arriving from the address, as after a reload.
    renderPage("?changesTab=commit-requests");

    const rows = await screen.findAllByTestId("commit-request");
    await user.click(within(rows[0]!).getByTestId("commit-request-view"));
    expect(host?.modalInstances.at(-1)?.config).toEqual({
      type: "commit",
      organizationId,
      projectId,
      requestId: "r-running",
    });

    await user.click(within(rows[2]!).getByTestId("commit-request-retry"));
    expect(host?.modalInstances.at(-1)?.config).toEqual({
      type: "commit",
      organizationId,
      projectId,
      retry: {
        requestId: "r-failed",
        machineId: triageMachine.machineId,
        serviceId,
        serviceName: "api",
        place: {
          kind: "WORKTREE",
          branch: "feature/billing",
          worktreePath: "/repos/api/billing",
        },
        instructions: "Split the tests out.",
      },
    });
  });

  it("opens Commit changes through the shared host from either sub-tab", async () => {
    const user = userEvent.setup();
    renderPage("?changesTab=commit-requests");

    await user.click(screen.getByTestId("changes-commit-button"));
    expect(host?.modalInstances.at(-1)?.config).toEqual({
      type: "commit",
      organizationId,
      projectId,
    });
  });
});
