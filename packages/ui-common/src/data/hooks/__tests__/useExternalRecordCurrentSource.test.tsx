import type { GitHubPullRequestCurrentSource } from "../../../api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { AxiosError, AxiosHeaders } from "axios";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../../utils/logger";
import { describeRequestFailure } from "../../query/requestFailure";
import { externalRecordKeys } from "../../collections/externalRecords";
import { externalRecordCurrentSourceKeys } from "../../collections/externalRecordCurrentSources";
import {
  useExternalRecordCurrentSource,
  type ExternalRecordCurrentSourceScope,
} from "../useExternalRecordCurrentSource";

const { currentSource } = vi.hoisted(() => ({ currentSource: vi.fn() }));

vi.mock("../../../clients/serviceClients", () => ({
  unifiedApiClient: { getExternalRecordCurrentSource: currentSource },
}));

const SENTINEL = "Provider secret title";

const source = {
  type: "GITHUB_PULL_REQUEST",
  // Branded identity; the brand exists only at compile time.
  externalRecordId:
    "record-1" as GitHubPullRequestCurrentSource["externalRecordId"],
  repositoryName: "hey-hey/ui",
  pullRequestNumber: 314,
  title: SENTINEL,
  body: "Body",
  state: "CLOSED",
  merged: true,
  authorLogin: "octo",
  mergedByLogin: "zac",
  headBranch: "feature/x",
  baseBranch: "main",
  headSha: "abcdef1234567",
  mergeCommitSha: "1234567abcdef",
  createdAt: "2026-08-18T05:30:00.000Z",
  updatedAt: "2026-08-19T05:30:00.000Z",
  mergedAt: "2026-08-19T05:30:00.000Z",
  closedAt: "2026-08-19T05:30:00.000Z",
  htmlUrl: "https://github.com/hey-hey/ui/pull/314",
} satisfies GitHubPullRequestCurrentSource;

const scope: ExternalRecordCurrentSourceScope = {
  organizationId: "org-1",
  projectId: "project-1",
  externalRecordId: "record-1",
  revision: "rev-1",
};

const httpError = (status: number) =>
  new AxiosError(
    `${SENTINEL} failed`,
    "ERR_BAD_RESPONSE",
    undefined,
    {},
    {
      status,
      statusText: "",
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: { code: "EXTERNAL_RECORD_SOURCE_UNAVAILABLE", message: SENTINEL },
    },
  );

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retryDelay: 0 } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return { client, wrapper };
}

beforeEach(() => {
  vi.resetAllMocks();
  currentSource.mockResolvedValue({ data: { data: source } });
});

describe("useExternalRecordCurrentSource", () => {
  it("isolates organization, project, record and revision in its key", () => {
    const base = externalRecordCurrentSourceKeys.detail(
      "org-1",
      "project-1",
      "record-1",
      "rev-1",
    );
    for (const other of [
      externalRecordCurrentSourceKeys.detail(
        "org-2",
        "project-1",
        "record-1",
        "rev-1",
      ),
      externalRecordCurrentSourceKeys.detail(
        "org-1",
        "project-2",
        "record-1",
        "rev-1",
      ),
      externalRecordCurrentSourceKeys.detail(
        "org-1",
        "project-1",
        "record-2",
        "rev-1",
      ),
      externalRecordCurrentSourceKeys.detail(
        "org-1",
        "project-1",
        "record-1",
        "rev-2",
      ),
    ]) {
      expect(other).not.toEqual(base);
    }
    // Never shares a prefix with the durable record collection.
    expect(base[0]).not.toEqual(externalRecordKeys.root()[0]);
  });

  it("sends nothing for an incomplete or disabled scope, including on refetch", async () => {
    const { wrapper } = setup();
    for (const partial of [
      { ...scope, organizationId: undefined },
      { ...scope, projectId: undefined },
      { ...scope, externalRecordId: undefined },
      { ...scope, revision: undefined },
    ]) {
      const { result } = renderHook(
        () => useExternalRecordCurrentSource(partial),
        { wrapper },
      );
      expect(result.current.status).toBe("disabled");
      await act(() => result.current.refetch());
    }
    const { result } = renderHook(
      () => useExternalRecordCurrentSource(scope, { enabled: false }),
      { wrapper },
    );
    await act(() => result.current.refetch());
    expect(result.current.status).toBe("disabled");
    expect(currentSource).not.toHaveBeenCalled();
  });

  it("moves through loading and success, and keeps content out of the record cache", async () => {
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useExternalRecordCurrentSource(scope), {
      wrapper,
    });
    expect(result.current.status).toBe("loading");

    await waitFor(() => expect(result.current.status).toBe("success"));
    expect(result.current.data).toEqual(source);
    expect(result.current.retrievedAt).toEqual(expect.any(Number));
    expect(currentSource).toHaveBeenCalledWith(
      {
        organizationId: "org-1",
        projectId: "project-1",
        externalRecordId: "record-1",
      },
      expect.anything(),
    );
    const recordQueries = client
      .getQueryCache()
      .findAll({ queryKey: externalRecordKeys.root() });
    expect(recordQueries).toHaveLength(0);
  });

  it("reads again for a new record revision", async () => {
    const { wrapper } = setup();
    const { result, rerender } = renderHook(
      (revision: string) =>
        useExternalRecordCurrentSource({ ...scope, revision }),
      { wrapper, initialProps: "rev-1" },
    );
    await waitFor(() => expect(result.current.status).toBe("success"));
    rerender("rev-2");
    await waitFor(() => expect(currentSource).toHaveBeenCalledTimes(2));
  });

  it("reads again on a second visit at the same record revision", async () => {
    const { wrapper } = setup();
    const first = renderHook(() => useExternalRecordCurrentSource(scope), {
      wrapper,
    });
    await waitFor(() => expect(first.result.current.status).toBe("success"));
    first.unmount();

    currentSource.mockResolvedValue({
      data: { data: { ...source, title: "Changed on GitHub" } },
    });
    const second = renderHook(() => useExternalRecordCurrentSource(scope), {
      wrapper,
    });

    await waitFor(() =>
      expect(second.result.current.data?.title).toBe("Changed on GitHub"),
    );
  });

  it("hides earlier content after a failed refetch until a read succeeds, logging each failure once without content", async () => {
    const warn = vi.spyOn(logger, "warn");
    const { wrapper } = setup();
    const { result } = renderHook(
      () => [
        useExternalRecordCurrentSource(scope),
        useExternalRecordCurrentSource(scope),
      ],
      { wrapper },
    );
    await waitFor(() => expect(result.current[0].status).toBe("success"));

    // A transient failure is retried by the shared policy; fail every try.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      currentSource.mockRejectedValueOnce(httpError(502));
    }
    await act(() => result.current[0].refetch());
    await waitFor(() => expect(result.current[0].status).toBe("error"));
    expect(result.current[0].data).toBeNull();
    expect(result.current[1].data).toBeNull();

    // A retry that also fails keeps it hidden.
    currentSource.mockRejectedValueOnce(httpError(404)); // Not retried.
    await act(() => result.current[0].refetch());
    await waitFor(() =>
      expect(describeRequestFailure(result.current[0].error).status).toBe(404),
    );
    expect(result.current[0].status).toBe("error");
    expect(result.current[0].data).toBeNull();

    await act(() => result.current[0].refetch());
    await waitFor(() => expect(result.current[0].status).toBe("success"));
    expect(result.current[0].data?.title).toBe(SENTINEL);

    const failures = warn.mock.calls.filter(
      ([, message]) => message === "External Record current source read failed",
    );
    expect(failures).toHaveLength(2);
    expect(failures.map(([, , data]) => data)).toEqual([
      expect.objectContaining({
        operation: "getExternalRecordCurrentSource.refetch",
        organizationId: "org-1",
        projectId: "project-1",
        externalRecordId: "record-1",
        status: 502,
        code: "EXTERNAL_RECORD_SOURCE_UNAVAILABLE",
      }),
      expect.objectContaining({ status: 404 }),
    ]);
    const logged = JSON.stringify(failures);
    expect(logged).not.toContain(SENTINEL);
    expect(logged).not.toContain("github.com");
    warn.mockRestore();
  });
});
