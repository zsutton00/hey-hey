import { ModalProvider, useModal } from "@hey-hey/ui-common/context";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  within,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import i18n from "@hey-hey/ui-common/i18n";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationItem } from "@hey-hey/ui-common/components/Notifications";
import { WebPathService } from "@hey-hey/ui-common/services";
import type {
  ConversationResponseDto,
  ExternalRecordDto,
  GitHubIssueCurrentSource,
  GitHubPullRequestCurrentSource,
  PullRequestMergedNotificationDto,
  UnifiedGraphSearchResult,
} from "@hey-hey/contracts/api";
import { mapNotificationDto } from "../../../../../packages/ui-common/src/data/collections/notifications";
import { ExternalRecordConversation } from "./ExternalRecordConversation";
import { ExternalRecordPage } from "./ExternalRecordPage";
import { ExternalRecordsPage } from "./ExternalRecordsPage";

const api = vi.hoisted(() => ({
  findOneExternalRecord: vi.fn(),
  listExternalRecords: vi.fn(),
  getExternalRecordCurrentSource: vi.fn(),
}));

const platform = vi.hoisted(() => ({ getTopologyEntityGraph: vi.fn() }));

const conversations = vi.hoisted(() => ({ useConversations: vi.fn() }));

vi.mock(
  "../../../../../packages/ui-common/src/clients/serviceClients",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    unifiedApiClient: api,
    platformClient: platform,
  }),
);

vi.mock("@hey-hey/ui-common/hooks", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUserIdentity: () => ({ currentOrgId: "org-1" }),
}));

vi.mock("@hey-hey/ui-common/data", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProject: () => ({ data: { id: "project-1", name: "Hey Hey" } }),
  useConversations: conversations.useConversations,
}));

vi.mock("../../components/Layout", () => ({
  DetailPageContainer: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DetailPageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
  PageBreadcrumbs: ({ items }: { items: Array<{ label: string }> }) => (
    <nav data-testid="breadcrumbs">
      {items.map((item) => item.label).join(" / ")}
    </nav>
  ),
}));

const buildRecord = (
  index: number,
  overrides: Partial<ExternalRecordDto> = {},
): ExternalRecordDto => ({
  id: `record-${index}` as ExternalRecordDto["id"],
  organizationId: "org-1" as ExternalRecordDto["organizationId"],
  projectId: "project-1" as ExternalRecordDto["projectId"],
  integrationId: "integration-1",
  provider: "GITHUB",
  recordType: "GITHUB_PULL_REQUEST",
  externalIdentity: `${1000 + index}`,
  sourceUrl: `https://github.com/hey-hey/ui/pull/${index}`,
  displayLabel: `hey-hey/ui #${index}: Render merge activity`,
  observedAt: "2026-08-19T05:30:00.000Z",
  revision: "1",
  schemaVersion: 1,
  locator: {
    type: "GITHUB_PULL_REQUEST",
    repositoryName: "hey-hey/ui",
    pullRequestNumber: index,
  },
  ...overrides,
});

const record = buildRecord(314);

const page = (records: ExternalRecordDto[], nextCursor: string | null) => ({
  data: { data: { records, nextCursor } },
});

const httpError = (status: number) =>
  Object.assign(new Error(`HTTP ${status}`), {
    isAxiosError: true,
    response: { status },
  });

const Location = () => (
  <div data-testid="location">{useLocation().pathname}</div>
);

// The shared policy retries transient failures; no delay keeps tests quick.
const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });

/** A failure that may pass: the first try and every transient retry. */
const TRANSIENT_ATTEMPTS = 4;

function ActiveDiscussion() {
  const request = useModal()?.currentModal;
  return request?.type === "discuss" ? (
    <output data-testid="active-discussion">{request.entityId}</output>
  ) : null;
}

const mount = (
  path: string,
  extra?: React.ReactNode,
  client: QueryClient = newClient(),
) => {
  const view = render(
    <ModalProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/projects/:projectId/external-records"
              element={<ExternalRecordsPage />}
            />
            <Route
              path="/projects/:projectId/external-records/:externalRecordId"
              element={<ExternalRecordPage />}
            />
            <Route path="*" element={extra ?? null} />
          </Routes>
          <Location />
        </MemoryRouter>
      </QueryClientProvider>
      <ActiveDiscussion />
    </ModalProvider>,
  );
  return { ...view, client };
};

const failTransiently = (mock: typeof api.listExternalRecords) => {
  for (let attempt = 0; attempt < TRANSIENT_ATTEMPTS; attempt += 1) {
    mock.mockRejectedValueOnce(httpError(503));
  }
};

const expectListHidden = () => {
  expect(screen.queryByTestId("external-record-row")).not.toBeInTheDocument();
  expect(
    screen.queryByTestId("external-record-row-link"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByTestId("external-records-count"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByTestId("external-records-load-more"),
  ).not.toBeInTheDocument();
  expect(screen.queryByText(record.displayLabel)).not.toBeInTheDocument();
};

const expectRecordHidden = () => {
  expect(
    screen.queryByTestId("external-record-envelope"),
  ).not.toBeInTheDocument();
  // No provider content, related entities or conversation for a hidden record.
  expect(
    screen.queryByTestId("external-record-viewer-shell"),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  expect(screen.getByTestId("breadcrumbs")).not.toHaveTextContent(
    record.displayLabel,
  );
};

const buildSource = (
  overrides: Partial<GitHubPullRequestCurrentSource> = {},
): GitHubPullRequestCurrentSource => ({
  type: "GITHUB_PULL_REQUEST",
  externalRecordId: record.id,
  repositoryName: "hey-hey/ui",
  pullRequestNumber: 314,
  title: "Render merge activity",
  body: "Adds the merge activity card.",
  state: "CLOSED",
  merged: true,
  draft: false,
  authorLogin: "octo",
  mergedByLogin: "zac",
  headBranch: "feature/merge-activity",
  baseBranch: "main",
  headSha: "abcdef0123456789",
  mergeCommitSha: "0123456abcdef",
  createdAt: "2026-08-18T05:30:00.000Z",
  updatedAt: "2026-08-19T05:30:00.000Z",
  mergedAt: "2026-08-19T05:30:00.000Z",
  closedAt: "2026-08-19T05:30:00.000Z",
  htmlUrl: "https://github.com/hey-hey/ui/pull/314",
  ...overrides,
});

const sourceResponse = (source: GitHubPullRequestCurrentSource) => ({
  data: { data: source },
});

const graphResponse = (results: UnifiedGraphSearchResult[]) => ({
  data: { data: { results, relationships: [] } },
});

const seedNode: UnifiedGraphSearchResult = {
  entityId: record.id,
  entityType: "EXTERNAL_RECORD",
  node: { title: record.displayLabel },
  path: { depth: 0 },
};

const relatedTask: UnifiedGraphSearchResult = {
  entityId: "task-9",
  entityType: "TASK",
  node: { title: "Define External Record contracts" },
  path: { depth: 1 },
};

const relatedArtifact: UnifiedGraphSearchResult = {
  entityId: "artifact-5",
  entityType: "ARTIFACT",
  node: { title: "Merge activity implementation" },
  path: { depth: 1 },
};

const conversationsResult = (data: ConversationResponseDto[] | null) => ({
  data,
  isLoading: false,
  isReady: data !== null,
  error: null,
  refetch: vi.fn(),
});

const recordConversation = {
  id: "conversation-1" as ConversationResponseDto["id"],
  restricted: false,
  createdBy: "user-1",
  projectId: "project-1" as ConversationResponseDto["projectId"],
  organizationId: "org-1" as ConversationResponseDto["organizationId"],
  initiatedBy: "USER",
  status: "COMPLETED",
  version: 1,
  workflowName:
    "external_record_agent" as ConversationResponseDto["workflowName"],
  workflowAboutType: "EXTERNAL_RECORD",
  workflowAboutId: record.id,
  title: "What changed in this merge?",
  createdAt: "2026-08-19T06:00:00.000Z",
  updatedAt: "2026-08-19T06:10:00.000Z",
} satisfies ConversationResponseDto;

const CURRENT_SOURCE_ERROR =
  "We encountered an error retrieving the data for this external record.";

const setViewport = (desktop: boolean) => {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: desktop && query.includes("min-width"),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
};

beforeEach(() => {
  vi.clearAllMocks();
  setViewport(true);
  api.getExternalRecordCurrentSource.mockResolvedValue(
    sourceResponse(buildSource()),
  );
  platform.getTopologyEntityGraph.mockResolvedValue(
    graphResponse([seedNode, relatedTask]),
  );
  conversations.useConversations.mockReturnValue(conversationsResult([]));
  api.findOneExternalRecord.mockResolvedValue({ data: { data: record } });
  api.listExternalRecords.mockResolvedValue({
    data: { data: { records: [record], nextCursor: null } },
  });
});

describe("External Records list", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("applies every filter on the server and links rows by record identity", async () => {
    mount("/projects/project-1/external-records");

    const row = await screen.findByTestId("external-record-row");
    expect(row).toHaveAttribute("data-external-record-id", "record-314");
    expect(screen.getByTestId("external-record-row-link")).toHaveAttribute(
      "href",
      "/projects/project-1/external-records/record-314",
    );
    expect(row).toHaveTextContent("hey-hey/ui · #314");
    expect(screen.getByTestId("external-records-search")).toHaveAttribute(
      "placeholder",
      "Title or owner/repo #314",
    );
    expect(screen.getByTestId("external-records-count")).toHaveTextContent(
      "1 record",
    );
    expect(screen.getByTestId("breadcrumbs")).toHaveTextContent(
      "Projects / Hey Hey / External records",
    );

    fireEvent.change(screen.getByTestId("external-records-provider-filter"), {
      target: { value: "GITHUB" },
    });
    fireEvent.change(screen.getByTestId("external-records-type-filter"), {
      target: { value: "GITHUB_PULL_REQUEST" },
    });
    fireEvent.change(screen.getByTestId("external-records-start-date-filter"), {
      target: { value: "2026-08-01" },
    });
    fireEvent.change(screen.getByTestId("external-records-end-date-filter"), {
      target: { value: "2026-08-31" },
    });
    fireEvent.change(screen.getByTestId("external-records-search"), {
      target: { value: "merge" },
    });

    await waitFor(() =>
      expect(api.listExternalRecords).toHaveBeenLastCalledWith(
        expect.objectContaining({
          organizationId: "org-1",
          projectId: "project-1",
          provider: "GITHUB",
          recordType: "GITHUB_PULL_REQUEST",
          startDate: new Date("2026-08-01T00:00:00.000").toISOString(),
          endDate: new Date("2026-08-31T23:59:59.999").toISOString(),
          query: "merge",
        }),
        expect.anything(),
      ),
    );
  });

  it("loads the 101st match on request, keeps rows when a later page fails, and opens it", async () => {
    const firstHundred = Array.from({ length: 100 }, (_, index) =>
      buildRecord(index),
    );
    const hundredAndFirst = buildRecord(100);
    api.listExternalRecords.mockResolvedValueOnce(
      page(firstHundred, "cursor-100"),
    );
    for (let attempt = 0; attempt < TRANSIENT_ATTEMPTS; attempt += 1) {
      api.listExternalRecords.mockRejectedValueOnce(httpError(503));
    }
    api.listExternalRecords.mockResolvedValueOnce(
      page([hundredAndFirst], null),
    );

    mount("/projects/project-1/external-records");

    await waitFor(() =>
      expect(screen.getAllByTestId("external-record-row")).toHaveLength(100),
    );
    expect(screen.getByTestId("external-records-count")).toHaveTextContent(
      "100 shown · more available",
    );

    fireEvent.click(screen.getByTestId("external-records-load-more"));
    expect(
      await screen.findByTestId("external-records-next-page-error"),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId("external-record-row")).toHaveLength(100);

    fireEvent.click(screen.getByTestId("external-records-next-page-retry"));
    await waitFor(() =>
      expect(screen.getAllByTestId("external-record-row")).toHaveLength(101),
    );
    expect(api.listExternalRecords).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: "cursor-100" }),
      expect.anything(),
    );
    expect(screen.getByTestId("external-records-count")).toHaveTextContent(
      "101 records",
    );
    expect(
      screen.queryByTestId("external-records-load-more"),
    ).not.toBeInTheDocument();

    const links = screen.getAllByTestId("external-record-row-link");
    fireEvent.click(links[100]);
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/projects/project-1/external-records/record-100",
    );
    expect(
      await screen.findByTestId("external-record-envelope"),
    ).toBeInTheDocument();
  });

  it("renders only the new rows as ten pages of 100 are appended", async () => {
    const PAGE_COUNT = 10;
    const PAGE_SIZE = 100;
    let renamed = new Map<number, string>();
    api.listExternalRecords.mockImplementation(
      async ({ cursor }: { cursor?: string }) => {
        const pageIndex = Number(cursor ?? 0);
        const records = Array.from({ length: PAGE_SIZE }, (_, offset) => {
          const index = pageIndex * PAGE_SIZE + offset;
          const displayLabel = renamed.get(index);
          return buildRecord(index, displayLabel ? { displayLabel } : {});
        });
        const isLast = pageIndex === PAGE_COUNT - 1;
        return page(records, isLast ? null : `${pageIndex + 1}`);
      },
    );
    // Each row builds its own link once per render.
    const rowRenders = vi.spyOn(WebPathService, "externalRecord");
    const expectCount = (text: string) =>
      waitFor(
        () =>
          expect(
            screen.getByTestId("external-records-count"),
          ).toHaveTextContent(text),
        { timeout: 10_000 },
      );
    const renderedRecordIds = () =>
      [...document.querySelectorAll("[data-external-record-id]")].map((row) =>
        row.getAttribute("data-external-record-id"),
      );
    const expectedIds = Array.from(
      { length: PAGE_COUNT * PAGE_SIZE },
      (_, index) => `record-${index}`,
    );

    mount("/projects/project-1/external-records");
    await expectCount("100 shown");

    for (let loaded = 2; loaded <= PAGE_COUNT; loaded += 1) {
      rowRenders.mockClear();
      const loadMore = screen.getByTestId("external-records-load-more");
      // A repeat click before the list re-renders must not restart the read.
      fireEvent.click(loadMore);
      fireEvent.click(loadMore);
      await expectCount(
        loaded === PAGE_COUNT ? "1000 records" : `${loaded * PAGE_SIZE} shown`,
      );

      expect(api.listExternalRecords).toHaveBeenCalledTimes(loaded);
      expect(rowRenders).toHaveBeenCalledTimes(PAGE_SIZE);
    }
    expect(renderedRecordIds()).toEqual(expectedIds);

    renamed = new Map([[250, "Renamed after refresh"]]);
    rowRenders.mockClear();
    fireEvent.click(screen.getByTestId("external-records-refresh"));

    expect(
      await screen.findByText("Renamed after refresh", {}, { timeout: 10_000 }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("external-records-refresh")).toBeEnabled(),
    );
    expect(api.listExternalRecords).toHaveBeenCalledTimes(PAGE_COUNT * 2);
    // Only the page holding the changed row renders again.
    expect(rowRenders).toHaveBeenCalledTimes(PAGE_SIZE);
    expect(renderedRecordIds()).toEqual(expectedIds);
    rowRenders.mockRestore();
  }, 60_000);

  /**
   * Two loaded pages with `record-2` focused at the end of the first. The
   * returned refresh reads a newer record, which pushes it onto the second.
   */
  const focusPageBoundaryRecord = async () => {
    let newer: ExternalRecordDto[] = [];
    api.listExternalRecords.mockImplementation(
      async ({ cursor }: { cursor?: string }) => {
        const records = [
          ...newer,
          buildRecord(1),
          buildRecord(2),
          buildRecord(3),
        ];
        return cursor === "page-2"
          ? page(records.slice(2), null)
          : page(records.slice(0, 2), "page-2");
      },
    );
    const { client } = mount("/projects/project-1/external-records");
    fireEvent.click(await screen.findByTestId("external-records-load-more"));
    await waitFor(() =>
      expect(screen.getAllByTestId("external-record-row")).toHaveLength(3),
    );
    act(() => screen.getAllByTestId("external-record-row-link")[1].focus());

    // A background read, which unlike the Refresh button leaves focus alone.
    return async () => {
      newer = [buildRecord(0)];
      await act(() => client.refetchQueries());
      await waitFor(() =>
        expect(screen.getAllByTestId("external-record-row")).toHaveLength(4),
      );
    };
  };

  it("keeps a focused record's link focused when a refresh moves it to the next page", async () => {
    const refresh = await focusPageBoundaryRecord();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");

    await refresh();

    const link = screen.getAllByTestId("external-record-row-link")[2];
    expect(link).toHaveFocus();
    expect(link).toHaveAttribute(
      "href",
      "/projects/project-1/external-records/record-2",
    );
    // Restoring focus must not scroll the view.
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    focus.mockRestore();

    fireEvent.click(link);
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/projects/project-1/external-records/record-2",
    );
  });

  it.each([
    [
      "to another control",
      () => screen.getByTestId("external-records-search").focus(),
      () => screen.getByTestId("external-records-search"),
    ],
    [
      "out of every control",
      () => screen.getAllByTestId("external-record-row-link")[1].blur(),
      () => document.body,
    ],
  ])(
    "does not take focus back after the user moves it %s",
    async (_destination, moveFocus, expectedFocus) => {
      const refresh = await focusPageBoundaryRecord();
      act(moveFocus);

      await refresh();

      expect(expectedFocus()).toHaveFocus();
    },
  );

  it("keeps loaded rows openable when Refresh fails, then retries without duplicates", async () => {
    const firstPage = [buildRecord(1), buildRecord(2)];
    const secondPage = [buildRecord(3)];
    let failuresLeft = 0;
    api.listExternalRecords.mockImplementation(
      async ({ cursor }: { cursor?: string }) => {
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          throw httpError(503);
        }
        return cursor === "cursor-2"
          ? page(secondPage, null)
          : page(firstPage, "cursor-2");
      },
    );

    mount("/projects/project-1/external-records");
    await waitFor(() =>
      expect(screen.getAllByTestId("external-record-row")).toHaveLength(2),
    );
    fireEvent.click(screen.getByTestId("external-records-load-more"));
    await waitFor(() =>
      expect(screen.getAllByTestId("external-record-row")).toHaveLength(3),
    );

    failuresLeft = TRANSIENT_ATTEMPTS;
    fireEvent.click(screen.getByTestId("external-records-refresh"));

    expect(
      await screen.findByTestId("external-records-refresh-error"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("external-records-error"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("external-records-empty"),
    ).not.toBeInTheDocument();
    expect(screen.getAllByTestId("external-record-row")).toHaveLength(3);
    expect(
      screen.getAllByTestId("external-record-row-link")[2],
    ).toHaveAttribute("href", "/projects/project-1/external-records/record-3");

    fireEvent.click(screen.getByTestId("external-records-refresh-retry"));
    await waitFor(() =>
      expect(
        screen.queryByTestId("external-records-refresh-error"),
      ).not.toBeInTheDocument(),
    );
    const ids = screen
      .getAllByTestId("external-record-row")
      .map((row) => row.getAttribute("data-external-record-id"));
    expect(ids).toEqual(["record-1", "record-2", "record-3"]);
  });

  it("hides loaded rows, links and count when Refresh is refused, also after remount", async () => {
    api.listExternalRecords.mockResolvedValueOnce(page([record], null));
    const client = newClient();
    const view = mount("/projects/project-1/external-records", null, client);
    await screen.findByTestId("external-record-row");

    api.listExternalRecords.mockRejectedValueOnce(httpError(403));
    fireEvent.click(screen.getByTestId("external-records-refresh"));

    expect(
      await screen.findByTestId("external-records-error"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("external-record-row")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("external-record-row-link"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("external-records-count"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(record.displayLabel)).not.toBeInTheDocument();

    view.unmount();
    mount("/projects/project-1/external-records", null, client);
    expect(
      await screen.findByTestId("external-records-error"),
    ).toBeInTheDocument();
    expect(screen.queryByText(record.displayLabel)).not.toBeInTheDocument();

    api.listExternalRecords.mockResolvedValueOnce(page([record], null));
    fireEvent.click(screen.getByTestId("external-records-retry"));
    expect(
      await screen.findByTestId("external-record-row"),
    ).toBeInTheDocument();
  });

  it("shows not-found and hides every loaded row when Load more answers 404", async () => {
    api.listExternalRecords
      .mockResolvedValueOnce(page([record], "cursor-2"))
      .mockRejectedValueOnce(httpError(404));
    mount("/projects/project-1/external-records");
    await screen.findByTestId("external-record-row");

    fireEvent.click(screen.getByTestId("external-records-load-more"));

    expect(
      await screen.findByTestId("external-records-not-found"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("external-record-row")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("external-records-load-more"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("external-records-next-page-error"),
    ).not.toBeInTheDocument();
  });

  it("hides loaded rows when a Load more retry is refused", async () => {
    api.listExternalRecords.mockResolvedValueOnce(page([record], "cursor-2"));
    for (let attempt = 0; attempt < TRANSIENT_ATTEMPTS; attempt += 1) {
      api.listExternalRecords.mockRejectedValueOnce(httpError(503));
    }
    api.listExternalRecords.mockRejectedValueOnce(httpError(403));
    mount("/projects/project-1/external-records");
    await screen.findByTestId("external-record-row");

    fireEvent.click(screen.getByTestId("external-records-load-more"));
    await screen.findByTestId("external-records-next-page-error");
    expect(screen.getByTestId("external-record-row")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("external-records-next-page-retry"));
    expect(
      await screen.findByTestId("external-records-error"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("external-record-row")).not.toBeInTheDocument();
  });

  it("keeps refused rows hidden through a temporary failure and an in-flight retry, until a read succeeds", async () => {
    api.listExternalRecords.mockResolvedValueOnce(page([record], null));
    mount("/projects/project-1/external-records");
    await screen.findByTestId("external-record-row");

    api.listExternalRecords.mockRejectedValueOnce(httpError(403));
    fireEvent.click(screen.getByTestId("external-records-refresh"));
    await screen.findByTestId("external-records-error");
    expectListHidden();

    failTransiently(api.listExternalRecords);
    fireEvent.click(screen.getByTestId("external-records-retry"));
    await waitFor(() =>
      expect(api.listExternalRecords).toHaveBeenCalledTimes(
        2 + TRANSIENT_ATTEMPTS,
      ),
    );
    await screen.findByTestId("external-records-error");
    expectListHidden();

    let release: (value: ReturnType<typeof page>) => void = () => {};
    api.listExternalRecords.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    fireEvent.click(screen.getByTestId("external-records-retry"));
    await waitFor(() =>
      expect(api.listExternalRecords).toHaveBeenCalledTimes(
        3 + TRANSIENT_ATTEMPTS,
      ),
    );
    expectListHidden();

    await act(async () => {
      release(page([record], null));
    });
    expect(
      await screen.findByTestId("external-record-row"),
    ).toBeInTheDocument();
  });

  it("keeps rows hidden after Load more is refused, through a temporary failure, until a refresh succeeds", async () => {
    let failuresLeft = 0;
    let refuseNextPage = true;
    api.listExternalRecords.mockImplementation(
      async ({ cursor }: { cursor?: string }) => {
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          throw httpError(503);
        }
        if (cursor === "cursor-2") {
          if (refuseNextPage) {
            throw httpError(403);
          }
          return page([buildRecord(2)], null);
        }
        return page([record], "cursor-2");
      },
    );
    mount("/projects/project-1/external-records");
    await screen.findByTestId("external-record-row");

    fireEvent.click(screen.getByTestId("external-records-load-more"));
    await screen.findByTestId("external-records-error");
    expectListHidden();

    failuresLeft = TRANSIENT_ATTEMPTS;
    fireEvent.click(screen.getByTestId("external-records-retry"));
    await waitFor(() => expect(failuresLeft).toBe(0));
    await screen.findByTestId("external-records-error");
    expectListHidden();

    refuseNextPage = false;
    fireEvent.click(screen.getByTestId("external-records-retry"));
    await waitFor(() =>
      expect(screen.getAllByTestId("external-record-row")).toHaveLength(2),
    );
  });

  it("treats a 401 refresh as refused access", async () => {
    api.listExternalRecords.mockResolvedValueOnce(page([record], null));
    mount("/projects/project-1/external-records");
    await screen.findByTestId("external-record-row");

    api.listExternalRecords.mockRejectedValueOnce(httpError(401));
    fireEvent.click(screen.getByTestId("external-records-refresh"));

    await screen.findByTestId("external-records-error");
    expectListHidden();
  });

  it("recovers from a first-load 404, seen again after remount, with the same filters", async () => {
    api.listExternalRecords.mockResolvedValueOnce(page([record], null));
    const client = newClient();
    const first = mount("/projects/project-1/external-records", null, client);
    await screen.findByTestId("external-record-row");

    api.listExternalRecords.mockRejectedValueOnce(httpError(404));
    fireEvent.change(screen.getByTestId("external-records-search"), {
      target: { value: "merge" },
    });
    await screen.findByTestId("external-records-not-found");
    expectListHidden();
    first.unmount();

    // Returning to the page: the unfiltered list is cached; the refused
    // filtered read is still remembered when the same filter is applied.
    mount("/projects/project-1/external-records", null, client);
    await screen.findByTestId("external-record-row");
    fireEvent.change(screen.getByTestId("external-records-search"), {
      target: { value: "merge" },
    });
    await screen.findByTestId("external-records-not-found");
    expectListHidden();

    api.listExternalRecords.mockResolvedValueOnce(page([record], null));
    fireEvent.click(screen.getByTestId("external-records-not-found-retry"));

    expect(
      await screen.findByTestId("external-record-row"),
    ).toBeInTheDocument();
    expect(api.listExternalRecords).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "merge" }),
      expect.anything(),
    );
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/projects/project-1/external-records",
    );
  });

  it("starts again from the first page when filters change", async () => {
    api.listExternalRecords.mockResolvedValue(page([record], "cursor-next"));
    mount("/projects/project-1/external-records");
    await screen.findByTestId("external-record-row");

    fireEvent.change(screen.getByTestId("external-records-search"), {
      target: { value: "merge" },
    });

    await waitFor(() =>
      expect(api.listExternalRecords).toHaveBeenLastCalledWith(
        expect.objectContaining({ query: "merge", cursor: undefined }),
        expect.anything(),
      ),
    );
  });

  const type = (value: string) =>
    fireEvent.change(screen.getByTestId("external-records-search"), {
      target: { value },
    });

  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it("searches once after typing pauses, keeping current rows until the results arrive", async () => {
    mount("/projects/project-1/external-records");
    await screen.findByTestId("external-record-row");
    api.listExternalRecords.mockClear();
    const match = buildRecord(7);
    let answer: (value: ReturnType<typeof page>) => void = () => {};
    api.listExternalRecords.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    vi.useFakeTimers();

    const typed = "hey-hey/ui #7";
    for (let length = 1; length <= typed.length; length += 1) {
      type(typed.slice(0, length));
      await advance(100);
    }
    expect(api.listExternalRecords).not.toHaveBeenCalled();

    await advance(300);
    expect(api.listExternalRecords).toHaveBeenCalledTimes(1);
    expect(api.listExternalRecords).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: typed }),
      expect.anything(),
    );
    expect(screen.getByTestId("external-record-row")).toHaveAttribute(
      "data-external-record-id",
      record.id,
    );
    expect(screen.getByTestId("external-records-list")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(
      screen.getByTestId("external-records-searching"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("external-records-count")).toBeNull();
    expect(screen.queryByTestId("external-records-loading")).toBeNull();

    answer(page([match], null));
    await advance(10);
    expect(screen.getByTestId("external-record-row")).toHaveAttribute(
      "data-external-record-id",
      match.id,
    );
    expect(screen.getByTestId("external-records-list")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    expect(screen.queryByTestId("external-records-searching")).toBeNull();

    type("");
    await advance(300);
    expect(screen.getByTestId("external-record-row")).toHaveAttribute(
      "data-external-record-id",
      record.id,
    );
  });

  it("applies a filter change at once, without the previous selection's rows", async () => {
    mount("/projects/project-1/external-records");
    await screen.findByTestId("external-record-row");
    api.listExternalRecords.mockReturnValueOnce(new Promise(() => {}));
    vi.useFakeTimers();

    fireEvent.change(screen.getByTestId("external-records-provider-filter"), {
      target: { value: "GITHUB" },
    });
    await advance(0);

    expect(api.listExternalRecords).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: "GITHUB" }),
      expect.anything(),
    );
    expect(screen.getByTestId("external-records-loading")).toBeInTheDocument();
    expectListHidden();
  });

  it.each([
    ["external-records-provider-filter", "GITHUB", { provider: "GITHUB" }],
    [
      "external-records-type-filter",
      "GITHUB_PULL_REQUEST",
      { recordType: "GITHUB_PULL_REQUEST" },
    ],
    [
      "external-records-start-date-filter",
      "2026-08-01",
      { startDate: new Date("2026-08-01T00:00:00.000").toISOString() },
    ],
    [
      "external-records-end-date-filter",
      "2026-08-31",
      { endDate: new Date("2026-08-31T23:59:59.999").toISOString() },
    ],
  ])(
    "sends one request with the pending text when %s changes",
    async (filterTestId, value, expected) => {
      mount("/projects/project-1/external-records");
      await screen.findByTestId("external-record-row");
      api.listExternalRecords.mockClear();
      vi.useFakeTimers();

      type("#314");
      await advance(100);
      expect(api.listExternalRecords).not.toHaveBeenCalled();

      fireEvent.change(screen.getByTestId(filterTestId), {
        target: { value },
      });
      await advance(0);
      expect(api.listExternalRecords).toHaveBeenCalledTimes(1);

      await advance(1000);
      expect(api.listExternalRecords).toHaveBeenCalledTimes(1);
      expect(api.listExternalRecords.mock.calls[0][0]).toEqual({
        organizationId: "org-1",
        projectId: "project-1",
        query: "#314",
        limit: 100,
        ...expected,
      });
    },
  );

  it.each([403, 500])(
    "drops the previous rows when a new search fails with %s, and loads the next one from skeletons",
    async (status) => {
      mount("/projects/project-1/external-records");
      await screen.findByTestId("external-record-row");

      api.listExternalRecords.mockRejectedValue(httpError(status));
      type("merge");
      await screen.findByTestId("external-records-error");
      expectListHidden();

      api.listExternalRecords.mockReturnValueOnce(new Promise(() => {}));
      type("merged");
      await screen.findByTestId("external-records-loading");
      expectListHidden();
    },
  );

  it("labels the observation date it filters on, separately from the source update", async () => {
    const observedAt = "2026-08-19T12:00:00.000Z";
    const sourceUpdatedAt = "2026-08-16T12:00:00.000Z";
    api.listExternalRecords.mockResolvedValue(
      page([buildRecord(7, { observedAt, sourceUpdatedAt })], null),
    );
    mount("/projects/project-1/external-records");

    const observed = await screen.findByTestId("external-record-row-observed");
    expect(new Date(observedAt).toDateString()).not.toBe(
      new Date(sourceUpdatedAt).toDateString(),
    );
    expect(observed).toHaveTextContent(
      `Last observed ${new Date(observedAt).toLocaleString()}`,
    );
    expect(observed).toHaveTextContent(
      `Updated at source ${new Date(sourceUpdatedAt).toLocaleString()}`,
    );
    expect(screen.getByLabelText("Observed from")).toBeInTheDocument();
    expect(screen.getByLabelText("Observed to")).toBeInTheDocument();
  });

  it("refreshes the results and the empty state", async () => {
    api.listExternalRecords.mockResolvedValueOnce(page([], null));
    mount("/projects/project-1/external-records");
    await screen.findByTestId("external-records-empty");

    api.listExternalRecords.mockResolvedValueOnce(page([record], null));
    fireEvent.click(screen.getByTestId("external-records-refresh"));

    expect(
      await screen.findByTestId("external-record-row"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("external-records-refresh")).toBeInTheDocument();
  });

  it("shows empty and retryable error states", async () => {
    api.listExternalRecords.mockResolvedValueOnce({
      data: { data: { records: [], nextCursor: null } },
    });
    const view = mount("/projects/project-1/external-records");
    expect(
      await screen.findByTestId("external-records-empty"),
    ).toBeInTheDocument();
    view.unmount();

    api.listExternalRecords.mockRejectedValueOnce(httpError(403));
    mount("/projects/project-1/external-records");
    expect(
      await screen.findByTestId("external-records-error"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("external-records-retry"));
    expect(
      await screen.findByTestId("external-record-row"),
    ).toBeInTheDocument();
  });
});

describe("External Record detail", () => {
  it("loads the durable envelope, then the current source for that record", async () => {
    mount("/projects/project-1/external-records/record-314");

    expect(
      await screen.findByTestId("external-record-envelope"),
    ).toHaveAttribute("data-external-record-id", "record-314");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      record.displayLabel,
    );
    expect(api.findOneExternalRecord).toHaveBeenCalledWith(
      {
        organizationId: "org-1",
        projectId: "project-1",
        externalRecordId: "record-314",
      },
      expect.anything(),
    );
    await screen.findByTestId("github-pull-request-viewer");
    expect(api.getExternalRecordCurrentSource).toHaveBeenCalledWith(
      {
        organizationId: "org-1",
        projectId: "project-1",
        externalRecordId: "record-314",
      },
      expect.anything(),
    );
  });

  it("requests no current source, relationships or conversation for a refused record", async () => {
    api.findOneExternalRecord.mockRejectedValue(httpError(403));
    mount("/projects/project-1/external-records/record-314");

    await screen.findByTestId("external-record-error");
    expectRecordHidden();
    expect(api.getExternalRecordCurrentSource).not.toHaveBeenCalled();
    expect(platform.getTopologyEntityGraph).not.toHaveBeenCalled();
    expect(conversations.useConversations).not.toHaveBeenCalled();
  });

  it("keeps a loaded record on screen when its refresh fails", async () => {
    const { client } = mount("/projects/project-1/external-records/record-314");
    await screen.findByTestId("external-record-envelope");

    for (let attempt = 0; attempt < TRANSIENT_ATTEMPTS; attempt += 1) {
      api.findOneExternalRecord.mockRejectedValueOnce(httpError(503));
    }
    await act(async () => {
      await client.refetchQueries();
    });

    expect(
      await screen.findByTestId("external-record-refresh-error"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("external-record-envelope")).toHaveAttribute(
      "data-external-record-id",
      "record-314",
    );
    expect(
      screen.queryByTestId("external-record-error"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("external-record-refresh-retry"));
    await waitFor(() =>
      expect(
        screen.queryByTestId("external-record-refresh-error"),
      ).not.toBeInTheDocument(),
    );
  });

  it.each([
    [403, "external-record-error"],
    [404, "external-record-not-found"],
  ])(
    "hides a loaded record's title, label and details when a refresh answers %i",
    async (status, stateTestId) => {
      const { client } = mount(
        "/projects/project-1/external-records/record-314",
      );
      await screen.findByTestId("external-record-envelope");
      expect(screen.getByTestId("breadcrumbs")).toHaveTextContent(
        record.displayLabel,
      );

      api.findOneExternalRecord.mockRejectedValueOnce(httpError(status));
      await act(async () => {
        await client.refetchQueries();
      });

      expect(await screen.findByTestId(stateTestId)).toBeInTheDocument();
      expect(
        screen.queryByTestId("external-record-envelope"),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
      expect(screen.getByTestId("breadcrumbs")).not.toHaveTextContent(
        record.displayLabel,
      );
      expect(
        screen.queryByTestId("external-record-refresh-error"),
      ).not.toBeInTheDocument();
    },
  );

  it("keeps a refused record hidden through a temporary failure and an in-flight retry, until a read succeeds", async () => {
    const { client } = mount("/projects/project-1/external-records/record-314");
    await screen.findByTestId("external-record-envelope");

    api.findOneExternalRecord.mockRejectedValueOnce(httpError(403));
    await act(async () => {
      await client.refetchQueries();
    });
    await screen.findByTestId("external-record-error");
    expectRecordHidden();

    for (let attempt = 0; attempt < TRANSIENT_ATTEMPTS; attempt += 1) {
      api.findOneExternalRecord.mockRejectedValueOnce(httpError(503));
    }
    fireEvent.click(screen.getByTestId("external-record-retry"));
    await waitFor(() =>
      expect(api.findOneExternalRecord).toHaveBeenCalledTimes(
        2 + TRANSIENT_ATTEMPTS,
      ),
    );
    await screen.findByTestId("external-record-error");
    expectRecordHidden();

    let release: (value: {
      data: { data: ExternalRecordDto };
    }) => void = () => {};
    api.findOneExternalRecord.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    fireEvent.click(screen.getByTestId("external-record-retry"));
    await waitFor(() =>
      expect(api.findOneExternalRecord).toHaveBeenCalledTimes(
        3 + TRANSIENT_ATTEMPTS,
      ),
    );
    expectRecordHidden();

    await act(async () => {
      release({ data: { data: record } });
    });
    expect(
      await screen.findByTestId("external-record-envelope"),
    ).toBeInTheDocument();
  });

  it("treats a 401 refresh of a loaded record as refused access", async () => {
    const { client } = mount("/projects/project-1/external-records/record-314");
    await screen.findByTestId("external-record-envelope");

    api.findOneExternalRecord.mockRejectedValueOnce(httpError(401));
    await act(async () => {
      await client.refetchQueries();
    });

    await screen.findByTestId("external-record-error");
    expectRecordHidden();
  });

  it("recovers from a first-load 404, seen again after remount, on the same route", async () => {
    api.findOneExternalRecord.mockRejectedValueOnce(httpError(404));
    const client = newClient();
    const first = mount(
      "/projects/project-1/external-records/record-314",
      null,
      client,
    );
    await screen.findByTestId("external-record-not-found");
    first.unmount();

    mount("/projects/project-1/external-records/record-314", null, client);
    await screen.findByTestId("external-record-not-found");
    expectRecordHidden();

    fireEvent.click(screen.getByTestId("external-record-not-found-retry"));

    expect(
      await screen.findByTestId("external-record-envelope"),
    ).toHaveAttribute("data-external-record-id", "record-314");
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/projects/project-1/external-records/record-314",
    );
  });

  it("shows the shared retrieval message for a record that cannot be read", async () => {
    api.findOneExternalRecord.mockRejectedValue(
      Object.assign(httpError(502), {
        response: {
          status: 502,
          data: {
            externalRecordId: "record-314",
            message: CURRENT_SOURCE_ERROR,
          },
        },
      }),
    );
    mount("/projects/project-1/external-records/record-314");

    expect(
      await screen.findByTestId("external-record-unreadable"),
    ).toHaveTextContent(new RegExp(`^${CURRENT_SOURCE_ERROR}$`));
    expectRecordHidden();
    expect(
      screen.queryByTestId("external-record-error"),
    ).not.toBeInTheDocument();
    expect(api.getExternalRecordCurrentSource).not.toHaveBeenCalled();
  });

  it("distinguishes not-found from other failures", async () => {
    api.findOneExternalRecord.mockRejectedValueOnce(httpError(404));
    const view = mount("/projects/project-1/external-records/missing");
    expect(
      await screen.findByTestId("external-record-not-found"),
    ).toBeInTheDocument();
    view.unmount();

    api.findOneExternalRecord.mockRejectedValueOnce(httpError(403));
    mount("/projects/project-1/external-records/record-314");
    expect(
      await screen.findByTestId("external-record-error"),
    ).toBeInTheDocument();
  });

  it("opens from a reloaded merge notification with no task to the same record", async () => {
    // The shape the API reader returns for a persisted merge row with no task,
    // mapped by the same function the notification list uses.
    const readerOutput: PullRequestMergedNotificationDto = {
      id: "notif-pr-1",
      eventType: "pull_request.merged",
      entityId: record.id,
      entityType: "EXTERNAL_RECORD",
      entityTitle: record.displayLabel,
      affectedEntities: [
        { type: "PROJECT", id: "project-1" },
        { type: "EXTERNAL_RECORD", id: record.id },
      ],
      createdAt: "2026-08-19T05:30:00.000Z",
      status: "unread",
      readAt: null,
      acknowledgedAt: null,
      dismissedAt: null,
      payload: {
        externalRecordId: record.id,
        repositoryName: "hey-hey/ui",
        pullRequestNumber: 314,
        pullRequestTitle: "Render merge activity",
        pullRequestUrl: "https://github.com/hey-hey/ui/pull/314",
        mergedAt: "2026-08-19T05:30:00.000Z",
        actorLogin: "octocat",
      },
    };
    const reloaded = mapNotificationDto(readerOutput);
    const onAcknowledge = vi.fn();

    mount(
      "/projects/project-1",
      <NotificationItem
        notification={reloaded}
        onAcknowledge={onAcknowledge}
      />,
    );
    fireEvent.click(screen.getByTestId("notification-item-button-notif-pr-1"));

    expect(screen.getByTestId("location")).toHaveTextContent(
      "/projects/project-1/external-records/record-314",
    );
    expect(
      await screen.findByTestId("external-record-envelope"),
    ).toHaveAttribute("data-external-record-id", "record-314");
    expect(onAcknowledge).toHaveBeenCalledWith("notif-pr-1");
  });
});

describe("External Record viewer", () => {
  const detailPath = "/projects/project-1/external-records/record-314";

  it("shows a merged pull request's current details beside the conversation on desktop", async () => {
    const { client } = mount(detailPath);

    const viewer = await screen.findByTestId("github-pull-request-viewer");
    expect(screen.getByTestId("github-pull-request-title")).toHaveTextContent(
      "Render merge activity",
    );
    expect(screen.getByTestId("github-pull-request-state")).toHaveTextContent(
      "Merged",
    );
    expect(screen.getByTestId("github-pull-request-merged")).toHaveTextContent(
      "by zac",
    );
    expect(viewer).toHaveTextContent("octo");
    expect(viewer).toHaveTextContent("feature/merge-activity → main");
    expect(viewer).toHaveTextContent("abcdef0");
    expect(screen.getByTestId("github-pull-request-body")).toHaveTextContent(
      "Adds the merge activity card.",
    );
    expect(screen.getByTestId("external-record-source-link")).toHaveAttribute(
      "href",
      "https://github.com/hey-hey/ui/pull/314",
    );
    expect(
      screen.getByTestId("external-record-current-badge"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("external-record-retrieved-at"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("external-record-back")).toHaveAttribute(
      "href",
      "/projects/project-1/external-records",
    );
    expect(screen.getByTestId("external-record-split")).toHaveAttribute(
      "data-layout",
      "split",
    );

    // Provider content never lands in the durable record.
    const cachedRecord = client.getQueryData([
      "externalRecords",
      "org-1",
      "project-1",
      "detail",
      "record-314",
    ]);
    expect(JSON.stringify(cachedRecord)).not.toContain(
      "Adds the merge activity card.",
    );
  });

  it("shows an issue's current details, GitHub link and filter type", async () => {
    const issue = buildRecord(314, {
      recordType: "GITHUB_ISSUE",
      sourceUrl: "https://github.com/hey-hey/ui/issues/314",
      locator: {
        type: "GITHUB_ISSUE",
        repositoryName: "hey-hey/ui",
        issueNumber: 314,
      },
    });
    api.findOneExternalRecord.mockResolvedValue({ data: { data: issue } });
    api.getExternalRecordCurrentSource.mockResolvedValue({
      data: {
        data: {
          type: "GITHUB_ISSUE",
          externalRecordId: issue.id,
          repositoryName: "hey-hey/ui",
          issueNumber: 314,
          title: "List flickers on refresh",
          body: "Rows <b>jump</b>.",
          state: "CLOSED",
          stateReason: "not_planned",
          authorLogin: "octo",
          labels: ["bug"],
          assigneeLogins: ["zac"],
          commentCount: 4,
          createdAt: "2026-08-18T05:30:00.000Z",
          updatedAt: "2026-08-19T05:30:00.000Z",
          closedAt: "2026-08-19T05:30:00.000Z",
          htmlUrl: "https://github.com/hey-hey/ui/issues/314",
        } satisfies GitHubIssueCurrentSource,
      },
    });
    mount(detailPath);

    const viewer = await screen.findByTestId("github-issue-viewer");
    expect(viewer).toHaveTextContent("List flickers on refresh");
    expect(viewer).toHaveTextContent("Closed · not planned");
    expect(viewer).toHaveTextContent("Rows <b>jump</b>.");
    expect(screen.getByTestId("external-record-source-link")).toHaveAttribute(
      "href",
      "https://github.com/hey-hey/ui/issues/314",
    );
  });

  it("filters the list to issue records", async () => {
    mount("/projects/project-1/external-records");

    fireEvent.change(
      await screen.findByTestId("external-records-type-filter"),
      { target: { value: "GITHUB_ISSUE" } },
    );

    await waitFor(() =>
      expect(api.listExternalRecords).toHaveBeenLastCalledWith(
        expect.objectContaining({ recordType: "GITHUB_ISSUE" }),
        expect.anything(),
      ),
    );
  });

  it("stacks viewer and conversation in one column on small screens", async () => {
    setViewport(false);
    mount(detailPath);

    await screen.findByTestId("github-pull-request-viewer");
    expect(screen.getByTestId("external-record-split")).toHaveAttribute(
      "data-layout",
      "stacked",
    );
  });

  it("shows an open pull request with an empty body", async () => {
    api.getExternalRecordCurrentSource.mockResolvedValue(
      sourceResponse(
        buildSource({
          state: "OPEN",
          merged: false,
          body: null,
          mergedByLogin: null,
          mergedAt: null,
          mergeCommitSha: null,
          closedAt: null,
        }),
      ),
    );
    mount(detailPath);

    await screen.findByTestId("github-pull-request-viewer");
    expect(screen.getByTestId("github-pull-request-state")).toHaveTextContent(
      "Open",
    );
    expect(
      screen.queryByTestId("github-pull-request-merged"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("github-pull-request-body-empty"),
    ).toBeInTheDocument();
  });

  it("renders untrusted and long provider text as plain text", async () => {
    const longBody = `<img src=x onerror="alert(1)"> ${"Long line of change notes. ".repeat(800)}`;
    api.getExternalRecordCurrentSource.mockResolvedValue(
      sourceResponse(
        buildSource({
          title: `<script>alert("x")</script>${"Very long title ".repeat(40)}`,
          body: longBody,
        }),
      ),
    );
    const { container } = mount(detailPath);

    const body = await screen.findByTestId("github-pull-request-body");
    expect(body.textContent).toBe(longBody);
    expect(screen.getByTestId("github-pull-request-title")).toHaveTextContent(
      '<script>alert("x")</script>',
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
  });

  it("shows exactly the shared message when the first read fails", async () => {
    api.getExternalRecordCurrentSource.mockRejectedValue(httpError(404));
    mount(detailPath);

    expect(
      await screen.findByTestId("external-record-source-error"),
    ).toHaveTextContent(new RegExp(`^${CURRENT_SOURCE_ERROR}$`));
    expect(
      screen.queryByTestId("github-pull-request-viewer"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("external-record-source-link"),
    ).not.toBeInTheDocument();
    // The record's own relationships and conversation stay available.
    expect(
      screen.getByTestId("external-record-conversation"),
    ).toBeInTheDocument();
  });

  it("hides earlier content when a refresh fails, and recovers on a later success", async () => {
    mount(detailPath);
    await screen.findByTestId("github-pull-request-viewer");

    for (let attempt = 0; attempt < TRANSIENT_ATTEMPTS; attempt += 1) {
      api.getExternalRecordCurrentSource.mockRejectedValueOnce(httpError(503));
    }
    fireEvent.click(screen.getByTestId("external-record-source-refresh"));

    expect(
      await screen.findByTestId("external-record-source-error"),
    ).toHaveTextContent(CURRENT_SOURCE_ERROR);
    expect(
      screen.queryByTestId("github-pull-request-viewer"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("external-record-current-badge"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Render merge activity")).toBeNull();

    api.getExternalRecordCurrentSource.mockResolvedValueOnce(
      sourceResponse(buildSource({ title: "Renamed upstream" })),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("external-record-source-refresh"),
      ).not.toBeDisabled(),
    );
    fireEvent.click(screen.getByTestId("external-record-source-refresh"));
    expect(
      await screen.findByTestId("github-pull-request-title"),
    ).toHaveTextContent("Renamed upstream");
    expect(
      screen.queryByTestId("external-record-source-error"),
    ).not.toBeInTheDocument();
  });

  it("links one-hop related entities from the project graph", async () => {
    platform.getTopologyEntityGraph.mockResolvedValue(
      graphResponse([seedNode, relatedTask, relatedArtifact]),
    );
    mount(detailPath);

    const [task, artifact] = await screen.findAllByTestId(
      "external-record-related-entity",
    );
    expect(task).toHaveAttribute("data-entity-id", "task-9");
    expect(within(task).getByRole("link")).toHaveAttribute(
      "href",
      "/projects/project-1/tasks/task-9",
    );
    expect(artifact).toHaveAttribute("data-entity-id", "artifact-5");
    expect(within(artifact).getByRole("link")).toHaveAttribute(
      "href",
      "/projects/project-1/artifacts/artifact-5",
    );
    expect(platform.getTopologyEntityGraph).toHaveBeenCalledTimes(1);
    expect(platform.getTopologyEntityGraph).toHaveBeenCalledWith({
      organizationId: "org-1",
      projectId: "project-1",
      entityId: "record-314",
      depth: 1,
    });
  });

  it("says so when no entities are related", async () => {
    platform.getTopologyEntityGraph.mockResolvedValue(
      graphResponse([seedNode]),
    );
    mount(detailPath);

    expect(
      await screen.findByTestId("external-record-relationships-empty"),
    ).toBeInTheDocument();
  });

  it("keeps the viewer when relationships fail and reads again on Retry", async () => {
    platform.getTopologyEntityGraph.mockRejectedValueOnce(httpError(500));
    mount(detailPath);

    await screen.findByTestId("github-pull-request-viewer");
    await waitFor(() =>
      expect(
        screen.getByTestId("external-record-relationships-error"),
      ).toBeInTheDocument(),
    );
    expect(platform.getTopologyEntityGraph).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("external-record-relationships-retry"));
    expect(
      await screen.findByTestId("external-record-related-entity"),
    ).toBeInTheDocument();
    expect(platform.getTopologyEntityGraph).toHaveBeenCalledTimes(2);
    expect(
      screen.getByTestId("github-pull-request-viewer"),
    ).toBeInTheDocument();
  });

  it("reads conversations scoped to this External Record", async () => {
    conversations.useConversations.mockReturnValue(
      conversationsResult([
        recordConversation,
        // Never shown, even if a broader read returned it.
        {
          ...recordConversation,
          id: "conversation-other" as ConversationResponseDto["id"],
          workflowAboutType: "task",
        },
      ]),
    );
    mount(detailPath);

    const items = await screen.findAllByTestId(
      "external-record-conversation-item",
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveAttribute("data-conversation-id", "conversation-1");
    expect(within(items[0]).getByRole("link")).toHaveAttribute(
      "href",
      "/projects/project-1/resolve-agent-session/conversation-1",
    );
    expect(conversations.useConversations).toHaveBeenCalledWith(
      "org-1",
      "project-1",
      expect.objectContaining({
        workflowAboutType: "EXTERNAL_RECORD",
        workflowAboutId: "record-314",
      }),
    );
    fireEvent.click(screen.getByTestId("external-record-conversation-start"));
    expect(screen.getByTestId("active-discussion")).toHaveTextContent(
      "record-314",
    );
  });
  it("renders the record discussion start action in Spanish", async () => {
    const spanish = i18n.cloneInstance({ lng: "es" });
    render(
      <I18nextProvider i18n={spanish}>
        <ModalProvider>
          <MemoryRouter>
            <ExternalRecordConversation
              organizationId="org-1"
              projectId="project-1"
              externalRecordId={record.id}
            />
          </MemoryRouter>
        </ModalProvider>
      </I18nextProvider>,
    );

    expect(
      await screen.findByRole("button", { name: "Iniciar una conversación" }),
    ).toBeVisible();
  });
});
