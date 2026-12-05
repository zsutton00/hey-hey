import {
  ExternalRecordProvider,
  ExternalRecordType,
  type ExternalRecordDto,
} from "../../../api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { AxiosError, AxiosHeaders } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../../utils/logger";
import { externalRecordKeys } from "../../collections/externalRecords";
import { useExternalRecord } from "../useExternalRecord";
import { useExternalRecords } from "../useExternalRecords";

const { findOne, list } = vi.hoisted(() => ({
  findOne: vi.fn(),
  list: vi.fn(),
}));

vi.mock("../../../clients/serviceClients", () => ({
  unifiedApiClient: {
    findOneExternalRecord: findOne,
    listExternalRecords: list,
  },
}));

const record = {
  id: "record-1",
  organizationId: "org-1",
  projectId: "project-1",
  integrationId: "integration-1",
  provider: ExternalRecordProvider.Github,
  recordType: ExternalRecordType.GithubPullRequest,
  externalIdentity: "hey-hey/ui#314",
  sourceUrl: "https://github.com/hey-hey/ui/pull/314",
  displayLabel: "hey-hey/ui #314 Render merge activity",
  observedAt: "2026-08-19T05:30:00.000Z",
  revision: "rev-1",
  schemaVersion: 1,
  locator: {
    type: "GITHUB_PULL_REQUEST",
    repositoryName: "hey-hey/ui",
    pullRequestNumber: 314,
  },
} as unknown as ExternalRecordDto;

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return { client, wrapper };
}

beforeEach(() => {
  vi.resetAllMocks();
  findOne.mockResolvedValue({ data: { data: record } });
  list.mockResolvedValue({
    data: { data: { records: [record], nextCursor: null } },
  });
});

describe("externalRecordKeys", () => {
  it("gives equivalent filter sets one key", () => {
    expect(externalRecordKeys.list("org-1", "project-1", {})).toEqual(
      externalRecordKeys.list("org-1", "project-1", {
        provider: null,
        query: "   ",
        startDate: "",
      }),
    );
    expect(
      externalRecordKeys.list("org-1", "project-1", { query: " merge " }),
    ).toEqual(
      externalRecordKeys.list("org-1", "project-1", { query: "merge" }),
    );
    expect(
      externalRecordKeys.list("org-1", "project-1", { query: "merge" }),
    ).not.toEqual(externalRecordKeys.list("org-1", "project-1", {}));
  });
});

describe("useExternalRecords", () => {
  it("sends every discovery filter to the server", async () => {
    const { wrapper } = setup();
    const view = renderHook(
      () =>
        useExternalRecords("org-1", "project-1", {
          provider: ExternalRecordProvider.Github,
          recordType: ExternalRecordType.GithubPullRequest,
          startDate: "2026-08-01T00:00:00.000Z",
          endDate: "2026-08-31T23:59:59.999Z",
          query: "  merge ",
        }),
      { wrapper },
    );

    await waitFor(() => expect(view.result.current.isReady).toBe(true));
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        projectId: "project-1",
        provider: "GITHUB",
        recordType: "GITHUB_PULL_REQUEST",
        startDate: "2026-08-01T00:00:00.000Z",
        endDate: "2026-08-31T23:59:59.999Z",
        query: "merge",
      }),
      expect.anything(),
    );
    expect(view.result.current.data).toEqual([record]);
    expect(view.result.current.isEmpty).toBe(false);
  });

  it("makes no request without a project", () => {
    const { wrapper } = setup();
    const view = renderHook(() => useExternalRecords("org-1", undefined, {}), {
      wrapper,
    });

    expect(list).not.toHaveBeenCalled();
    expect(view.result.current.isReady).toBe(false);
    expect(view.result.current.isEmpty).toBe(false);
    expect(view.result.current.error).toBeNull();
  });

  it("distinguishes empty, refresh failure and refetched data", async () => {
    list.mockResolvedValueOnce({
      data: { data: { records: [], nextCursor: null } },
    });
    const { wrapper } = setup();
    const view = renderHook(
      () => useExternalRecords("org-1", "project-1", {}),
      { wrapper },
    );

    await waitFor(() => expect(view.result.current.isEmpty).toBe(true));
    expect(view.result.current.error).toBeNull();

    list.mockRejectedValue(new AxiosError("unavailable", "ERR_BAD_RESPONSE"));
    await act(async () => {
      await view.result.current.refetch();
    });
    list.mockResolvedValue({
      data: { data: { records: [record], nextCursor: null } },
    });
    // A failed refresh over a loaded empty result is not a first-load error.
    await waitFor(() =>
      expect(view.result.current.refreshError).not.toBeNull(),
    );
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.isEmpty).toBe(true);

    await act(async () => {
      expect(await view.result.current.refetch()).toEqual([record]);
    });
    await waitFor(() => expect(view.result.current.refreshError).toBeNull());
    expect(view.result.current.data).toEqual([record]);
  });
});

describe("useExternalRecords while a new read loads", () => {
  it("carries rows over to a new search only, never to another project", async () => {
    const { wrapper } = setup();
    const view = renderHook(
      ({ projectId, query }) =>
        useExternalRecords("org-1", projectId, { query }),
      { wrapper, initialProps: { projectId: "project-1", query: "" } },
    );
    await waitFor(() => expect(view.result.current.data).toEqual([record]));
    list.mockReturnValue(new Promise(() => {}));

    view.rerender({ projectId: "project-1", query: "merge" });
    expect(view.result.current).toMatchObject({
      data: [record],
      isShowingPreviousSearch: true,
      isLoading: false,
      isReady: false,
      hasMore: false,
    });

    view.rerender({ projectId: "project-1", query: "merged" });
    expect(view.result.current).toMatchObject({
      data: [record],
      isShowingPreviousSearch: true,
    });

    view.rerender({ projectId: "project-2", query: "merged" });
    expect(view.result.current).toMatchObject({
      data: [],
      isShowingPreviousSearch: false,
      isLoading: true,
    });
  });

  it("does not bring earlier rows back after a failed search", async () => {
    const { wrapper } = setup();
    const view = renderHook(
      ({ query }) => useExternalRecords("org-1", "project-1", { query }),
      { wrapper, initialProps: { query: "" } },
    );
    await waitFor(() => expect(view.result.current.data).toEqual([record]));

    list.mockRejectedValue(
      Object.assign(new Error("server error"), { status: 500 }),
    );
    view.rerender({ query: "merge" });
    await waitFor(() => expect(view.result.current.error).not.toBeNull());
    expect(view.result.current.data).toEqual([]);
    list.mockReturnValue(new Promise(() => {}));

    view.rerender({ query: "merged" });

    expect(view.result.current).toMatchObject({
      data: [],
      isShowingPreviousSearch: false,
      isLoading: true,
    });
  });

  it("does not report an earlier empty result for a search still loading", async () => {
    list.mockResolvedValueOnce({
      data: { data: { records: [], nextCursor: null } },
    });
    const { wrapper } = setup();
    const view = renderHook(
      ({ query }) => useExternalRecords("org-1", "project-1", { query }),
      { wrapper, initialProps: { query: "nothing" } },
    );
    await waitFor(() => expect(view.result.current.isEmpty).toBe(true));
    list.mockReturnValue(new Promise(() => {}));

    view.rerender({ query: "merge" });

    expect(view.result.current).toMatchObject({
      isEmpty: false,
      isLoading: true,
    });
  });
});

describe("useExternalRecords first load", () => {
  it("reports a failed first load as a list error, not a refresh error", async () => {
    list.mockRejectedValueOnce(
      Object.assign(new Error("forbidden"), { status: 403 }),
    );
    const { wrapper } = setup();
    const view = renderHook(
      () => useExternalRecords("org-1", "project-1", {}),
      { wrapper },
    );

    await waitFor(() => expect(view.result.current.error).not.toBeNull());
    expect(view.result.current.refreshError).toBeNull();
    expect(view.result.current.isEmpty).toBe(false);
  });
});

describe("useExternalRecord", () => {
  it("makes no request until organization, project and record are known", () => {
    const { wrapper } = setup();
    renderHook(
      () => ({
        noRecord: useExternalRecord("org-1", "project-1", undefined),
        noProject: useExternalRecord("org-1", undefined, "record-1"),
        noOrg: useExternalRecord(undefined, "project-1", "record-1"),
      }),
      { wrapper },
    );

    expect(findOne).not.toHaveBeenCalled();
  });

  it("loads the durable envelope by identity and reports failures", async () => {
    const { wrapper } = setup();
    const view = renderHook(
      () => useExternalRecord("org-1", "project-1", "record-1"),
      { wrapper },
    );

    expect(view.result.current.isLoading).toBe(true);
    await waitFor(() => expect(view.result.current.data).toEqual(record));
    expect(findOne).toHaveBeenCalledWith(
      {
        organizationId: "org-1",
        projectId: "project-1",
        externalRecordId: "record-1",
      },
      expect.anything(),
    );

    findOne.mockRejectedValueOnce(
      Object.assign(new Error("forbidden"), { status: 403 }),
    );
    await act(async () => {
      await view.result.current.refetch();
    });
    await waitFor(() => expect(view.result.current.error).not.toBeNull());
  });
});

const SENTINEL = "SENTINEL-search-7f3a";

/** The error axios raises for a 400 whose body echoes the search value. */
const rejectedSearch = () => {
  const config = {
    url: "/organizations/org-1/projects/project-1/external-records",
    params: { query: SENTINEL },
    headers: new AxiosHeaders(),
  };
  return new AxiosError(
    "Request failed with status code 400",
    AxiosError.ERR_BAD_REQUEST,
    config,
    null,
    {
      status: 400,
      statusText: "Bad Request",
      headers: {},
      config,
      data: {
        statusCode: 400,
        code: "INVALID_FILTER",
        message: `query ${SENTINEL} is not allowed`,
      },
    },
  );
};

describe("imperative reads while disabled", () => {
  it("sends nothing once a populated list with a cursor is disabled", async () => {
    list.mockResolvedValue({
      data: { data: { records: [record], nextCursor: "cursor-2" } },
    });
    const { wrapper } = setup();
    const view = renderHook(
      ({ enabled }) =>
        useExternalRecords("org-1", "project-1", {}, { enabled }),
      { wrapper, initialProps: { enabled: true } },
    );
    await waitFor(() => expect(view.result.current.hasMore).toBe(true));
    list.mockClear();

    view.rerender({ enabled: false });
    await act(async () => {
      view.result.current.fetchNextPage();
      expect(await view.result.current.refetch()).toBeNull();
    });

    expect(list).not.toHaveBeenCalled();
  });

  it("sends nothing from a disabled single-record refetch", async () => {
    const { wrapper } = setup();
    const view = renderHook(
      ({ enabled }) =>
        useExternalRecord("org-1", "project-1", "record-1", { enabled }),
      { wrapper, initialProps: { enabled: true } },
    );
    await waitFor(() => expect(view.result.current.data).toEqual(record));
    findOne.mockClear();

    view.rerender({ enabled: false });
    await act(async () => {
      expect(await view.result.current.refetch()).toBeNull();
    });

    expect(findOne).not.toHaveBeenCalled();
  });
});

describe("failure logging", () => {
  const loggedText = (spy: ReturnType<typeof vi.spyOn>) =>
    JSON.stringify(spy.mock.calls);

  it("logs refetch, next-page and retry failures with their reason but no request content", async () => {
    const warn = vi.spyOn(logger, "warn");
    list.mockResolvedValueOnce({
      data: { data: { records: [record], nextCursor: "cursor-2" } },
    });
    const { wrapper } = setup();
    const view = renderHook(
      () => useExternalRecords("org-1", "project-1", { query: SENTINEL }),
      { wrapper },
    );
    await waitFor(() => expect(view.result.current.hasMore).toBe(true));

    list.mockRejectedValue(rejectedSearch());
    await act(async () => {
      view.result.current.fetchNextPage();
    });
    await waitFor(() =>
      expect(view.result.current.nextPageError).not.toBeNull(),
    );
    expect(view.result.current.data).toEqual([record]);

    await act(async () => {
      view.result.current.fetchNextPage();
    });
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(2));

    await act(async () => {
      await view.result.current.refetch();
    });
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(3));

    const operations = warn.mock.calls.map(
      (call) => (call[2] as { operation: string }).operation,
    );
    expect(operations).toEqual([
      "listExternalRecords.nextPage",
      "listExternalRecords.nextPage",
      "listExternalRecords.refetch",
    ]);
    for (const call of warn.mock.calls) {
      expect(call[2]).toMatchObject({
        organizationId: "org-1",
        projectId: "project-1",
        status: 400,
        code: "INVALID_FILTER",
        errorName: "AxiosError",
      });
    }
    expect(loggedText(warn)).not.toContain(SENTINEL);
    expect(loggedText(warn)).not.toContain("not allowed");
    warn.mockRestore();
  });

  it("logs a failed single-record refetch with its scope and reason only", async () => {
    const warn = vi.spyOn(logger, "warn");
    const { wrapper } = setup();
    const view = renderHook(
      () => useExternalRecord("org-1", "project-1", "record-1"),
      { wrapper },
    );
    await waitFor(() => expect(view.result.current.data).toEqual(record));

    findOne.mockRejectedValueOnce(rejectedSearch());
    await act(async () => {
      expect(await view.result.current.refetch()).toBeNull();
    });

    await waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(warn.mock.calls[0][2]).toMatchObject({
      operation: "findOneExternalRecord.refetch",
      externalRecordId: "record-1",
      status: 400,
      code: "INVALID_FILTER",
    });
    expect(loggedText(warn)).not.toContain(SENTINEL);
    // The loaded record stays available after the failed refresh.
    expect(view.result.current.data).toEqual(record);
    warn.mockRestore();
  });
});

/** Axios's own shapes for failures that carry no status and no code. */
const sentWithoutResponse = () => {
  const config = {
    url: `/organizations/org-1/projects/project-1/external-records?query=${SENTINEL}`,
    headers: new AxiosHeaders(),
  };
  const error = new AxiosError(
    `socket hang up ${SENTINEL}`,
    undefined,
    config,
    {
      path: config.url,
    },
  );
  return error;
};

const failedDuringSetup = () =>
  new AxiosError(`could not build request for ${SENTINEL}`, undefined, {
    url: `/external-records?query=${SENTINEL}`,
    headers: new AxiosHeaders(),
  });

describe("settled failure logging", () => {
  it("logs a failed first load once for every observer, with its scope and reason", async () => {
    const warn = vi.spyOn(logger, "warn");
    list.mockRejectedValue(rejectedSearch());
    const { wrapper } = setup();
    const view = renderHook(
      () => ({
        first: useExternalRecords("org-1", "project-1", { query: SENTINEL }),
        second: useExternalRecords("org-1", "project-1", { query: SENTINEL }),
      }),
      { wrapper },
    );

    await waitFor(() => expect(view.result.current.first.error).not.toBeNull());
    view.rerender();
    view.rerender();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][2]).toMatchObject({
      operation: "listExternalRecords.firstLoad",
      organizationId: "org-1",
      projectId: "project-1",
      status: 400,
      code: "INVALID_FILTER",
      category: "RESPONSE",
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SENTINEL);
    warn.mockRestore();
  });

  it.each([
    ["NO_RESPONSE", sentWithoutResponse],
    ["REQUEST_SETUP", failedDuringSetup],
  ])(
    "records %s for a code-less failure without its message or URL",
    async (category, makeError) => {
      const warn = vi.spyOn(logger, "warn");
      list.mockRejectedValue(makeError());
      const { wrapper } = setup();
      const view = renderHook(
        () =>
          useExternalRecords("org-1", "project-1", {
            query: `${SENTINEL}-${category}`,
          }),
        { wrapper },
      );

      await waitFor(() => expect(view.result.current.error).not.toBeNull());

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][2]).toMatchObject({
        operation: "listExternalRecords.firstLoad",
        status: undefined,
        code: undefined,
        category,
        errorName: "AxiosError",
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain(SENTINEL);
      expect(JSON.stringify(warn.mock.calls)).not.toContain("query=");
      warn.mockRestore();
    },
  );
});

const refusedRead = () => {
  const config = { url: "/external-records", headers: new AxiosHeaders() };
  return new AxiosError(
    "Request failed with status code 403",
    "ERR_BAD_REQUEST",
    config,
    null,
    {
      status: 403,
      statusText: "Forbidden",
      headers: {},
      config,
      data: {
        statusCode: 403,
        code: "PROJECT_ACCESS_DENIED",
        message: SENTINEL,
      },
    },
  );
};

describe("refusal and repeat logging", () => {
  it("hides a refused list for every observer and logs the refusal once", async () => {
    const warn = vi.spyOn(logger, "warn");
    const { wrapper } = setup();
    const view = renderHook(
      () => ({
        first: useExternalRecords("org-1", "project-1", { query: SENTINEL }),
        second: useExternalRecords("org-1", "project-1", { query: SENTINEL }),
      }),
      { wrapper },
    );
    await waitFor(() =>
      expect(view.result.current.first.data).toEqual([record]),
    );

    list.mockRejectedValueOnce(refusedRead());
    await act(async () => {
      await view.result.current.first.refetch();
    });

    await waitFor(() => expect(view.result.current.second.data).toEqual([]));
    expect(view.result.current.second.error).not.toBeNull();
    expect(view.result.current.second.hasMore).toBe(false);
    view.rerender();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][2]).toMatchObject({
      operation: "listExternalRecords.refused",
      status: 403,
      code: "PROJECT_ACCESS_DENIED",
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SENTINEL);
    warn.mockRestore();
  });

  it("logs two failures that settle in the same millisecond", async () => {
    const warn = vi.spyOn(logger, "warn");
    const now = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const { wrapper } = setup();
    const view = renderHook(
      () => useExternalRecord("org-1", "project-1", "record-1"),
      { wrapper },
    );
    await waitFor(() => expect(view.result.current.data).toEqual(record));

    findOne.mockRejectedValueOnce(rejectedSearch());
    await act(async () => {
      await view.result.current.refetch();
    });
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(1));

    findOne.mockRejectedValueOnce(rejectedSearch());
    await act(async () => {
      await view.result.current.refetch();
    });

    await waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
    now.mockRestore();
    warn.mockRestore();
  });
});

const temporaryFailure = () => sentWithoutResponse();

describe("refusal and thrown-error logs kept apart", () => {
  it("logs one refusal and one temporary failure on the list, then each new failure once", async () => {
    const warn = vi.spyOn(logger, "warn");
    const { wrapper } = setup();
    const view = renderHook(
      () => ({ first: useExternalRecords("org-1", "project-1", {}) }),
      { wrapper },
    );
    await waitFor(() =>
      expect(view.result.current.first.data).toEqual([record]),
    );

    list.mockRejectedValueOnce(refusedRead());
    await act(async () => {
      await view.result.current.first.refetch();
    });
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(1));

    list.mockRejectedValue(temporaryFailure());
    await act(async () => {
      await view.result.current.first.refetch();
    });
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(2));

    const another = renderHook(
      () => useExternalRecords("org-1", "project-1", {}),
      { wrapper },
    );
    another.rerender();
    view.rerender();
    await act(async () => {});
    expect(warn).toHaveBeenCalledTimes(2);

    await act(async () => {
      await view.result.current.first.refetch();
    });
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(3));
    expect(
      warn.mock.calls.map(
        (call) => (call[2] as { operation: string }).operation,
      ),
    ).toEqual([
      "listExternalRecords.refused",
      "listExternalRecords.refetch",
      "listExternalRecords.refetch",
    ]);
    warn.mockRestore();
  });

  it("logs one refusal and one temporary failure on a single record, then each new failure once", async () => {
    const warn = vi.spyOn(logger, "warn");
    const { wrapper } = setup();
    const view = renderHook(
      () => ({ first: useExternalRecord("org-1", "project-1", "record-1") }),
      { wrapper },
    );
    await waitFor(() => expect(view.result.current.first.data).toEqual(record));

    findOne.mockRejectedValueOnce(refusedRead());
    await act(async () => {
      await view.result.current.first.refetch();
    });
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(1));

    findOne.mockRejectedValue(temporaryFailure());
    await act(async () => {
      await view.result.current.first.refetch();
    });
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(2));

    const another = renderHook(
      () => useExternalRecord("org-1", "project-1", "record-1"),
      { wrapper },
    );
    another.rerender();
    view.rerender();
    await act(async () => {});
    expect(warn).toHaveBeenCalledTimes(2);

    findOne.mockRejectedValueOnce(refusedRead());
    await act(async () => {
      await view.result.current.first.refetch();
    });
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(3));
    expect(
      warn.mock.calls.map(
        (call) => (call[2] as { operation: string }).operation,
      ),
    ).toEqual([
      "findOneExternalRecord.refused",
      "findOneExternalRecord.refetch",
      "findOneExternalRecord.refused",
    ]);
    warn.mockRestore();
  });

  it("logs the first failure again after a filtered query is removed and recreated", async () => {
    const warn = vi.spyOn(logger, "warn");
    list.mockRejectedValue(rejectedSearch());
    const { client, wrapper } = setup();
    const filters = { query: SENTINEL };

    const first = renderHook(
      () => useExternalRecords("org-1", "project-1", filters),
      { wrapper },
    );
    await waitFor(() => expect(first.result.current.error).not.toBeNull());
    expect(warn).toHaveBeenCalledTimes(1);
    first.unmount();

    client.removeQueries({
      queryKey: externalRecordKeys.list("org-1", "project-1", filters),
      exact: true,
    });

    const second = renderHook(
      () => useExternalRecords("org-1", "project-1", filters),
      { wrapper },
    );
    await waitFor(() => expect(second.result.current.error).not.toBeNull());
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
    expect(warn.mock.calls[1][2]).toMatchObject({
      operation: "listExternalRecords.firstLoad",
    });
    warn.mockRestore();
  });
});
