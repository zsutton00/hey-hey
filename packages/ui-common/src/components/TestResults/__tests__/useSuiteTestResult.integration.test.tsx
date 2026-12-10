import { renderHook, waitFor } from "@testing-library/react";
import axios from "axios";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ReportType, WorkStatus } from "../../../api";
import { createApiRuntime, registerApiRuntime } from "../../../clients";
import type { FakeWorkItem } from "../../../test/workItemGraphQLAnswers";
import { workItemHandlers } from "../../../test/workItemGraphQLHandlers";
import { useSuiteTestResult } from "../useSuiteTestResult";

type Outcome = "PASSED" | "FAILED";

const testItem = (
  id: string,
  name: string,
  parentTaskId: string | null,
  createdAt: string,
  status: WorkStatus = WorkStatus.Backlog,
): FakeWorkItem => ({
  id,
  name,
  type: "TEST",
  status,
  parentTaskId,
  createdAt,
});

// A nested suite, listed out of order so tree order comes from creation time.
const items: FakeWorkItem[] = [
  testItem("sign-in", "Valid user signs in", "login", "2026-11-01T00:00:05Z"),
  testItem("expired", "Expired card", "checkout", "2026-11-01T00:00:03Z"),
  testItem("checkout", "Checkout", null, "2026-11-01T00:00:00Z"),
  testItem("saved", "Saved card", "checkout", "2026-11-01T00:00:02Z"),
  testItem("login", "Login", "checkout", "2026-11-01T00:00:04Z"),
  testItem(
    "retired",
    "Retired Test",
    "checkout",
    "2026-11-01T00:00:06Z",
    WorkStatus.Archived,
  ),
];

const renderSuiteResult = (
  latest: Record<string, Outcome>,
  suiteItems: FakeWorkItem[] = items,
) => {
  globalThis.mswServer.use(
    http.post("*/graphql", async ({ request }) => {
      const { variables } = (await request.clone().json()) as {
        variables?: { ids?: string[]; parentTaskIds?: string[] };
      };
      if (
        (variables?.ids?.length ?? 0) > 200 ||
        (variables?.parentTaskIds?.length ?? 0) > 200
      ) {
        return HttpResponse.json({ errors: [{ message: "Too many IDs" }] });
      }
    }),
    ...workItemHandlers(suiteItems),
    http.get("*/organizations/:organizationId/reports", ({ request }) => {
      const testId = new URL(request.url).searchParams.get("entityId") ?? "";
      const outcome = latest[testId];

      return HttpResponse.json({
        success: true,
        data: outcome
          ? [
              {
                id: `report-${testId}`,
                reportType: ReportType.TestReport,
                createdAt: "2026-11-27T00:00:00Z",
                payload: { reportType: ReportType.TestReport, outcome },
              },
            ]
          : [],
      });
    }),
  );

  return renderHook(() =>
    useSuiteTestResult({
      organizationId: "org",
      projectId: "project",
      suite: { id: "checkout", type: "TEST" },
    }),
  );
};

describe("a suite's result from its leaf Tests' latest reports", () => {
  beforeEach(() => {
    const network = axios.create({ baseURL: "http://localhost:3000/api/v1" });
    registerApiRuntime(
      createApiRuntime({
        baseUrl: "http://localhost:3000/api/v1",
        transport: {
          axios: network,
          request: (config) => network.request(config),
          setAuthToken: vi.fn(),
        },
      }),
    );
  });

  it("shows which leaf Tests have not run, in tree order", async () => {
    const { result } = renderSuiteResult({ expired: "PASSED" });

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current).toMatchObject({
      result: { outcome: "INCOMPLETE", total: 3, notRun: 2 },
      notRunTests: [
        { id: "saved", name: "Saved card" },
        { id: "sign-in", name: "Valid user signs in" },
      ],
    });
  });

  it("shows every unrun leaf in a large nested suite", async () => {
    const direct = Array.from({ length: 101 }, (_, index) =>
      testItem(
        `direct-${index}`,
        `Direct Test ${index}`,
        "checkout",
        "2026-11-01T00:00:01Z",
      ),
    );
    const nested = Array.from({ length: 100 }, (_, index) =>
      testItem(
        `nested-${index}`,
        `Nested Test ${index}`,
        "nested-suite",
        "2026-11-01T00:00:02Z",
      ),
    );
    const { result } = renderSuiteResult({}, [
      testItem("checkout", "Checkout", null, "2026-11-01T00:00:00Z"),
      ...direct,
      testItem(
        "nested-suite",
        "Nested suite",
        "checkout",
        "2026-11-01T00:00:03Z",
      ),
      ...nested,
    ]);

    await waitFor(() => expect(result.current.status).toBe("ready"), {
      timeout: 10000,
    });
    expect(result.current).toMatchObject({
      result: { outcome: "INCOMPLETE", total: 201, notRun: 201 },
      notRunTests: [direct, nested].flatMap((group) =>
        [...group]
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .map(({ id, name }) => ({ id, name })),
      ),
    });
  });

  it("fails when a leaf of a nested suite last failed", async () => {
    const { result } = renderSuiteResult({
      saved: "PASSED",
      "sign-in": "FAILED",
    });

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current).toMatchObject({
      result: { outcome: "FAILED", total: 3, failed: 1 },
      notRunTests: [],
    });
  });

  it("passes when every leaf last passed, ignoring archived Tests", async () => {
    const { result } = renderSuiteResult({
      saved: "PASSED",
      expired: "PASSED",
      "sign-in": "PASSED",
    });

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current).toMatchObject({
      result: { outcome: "PASSED", total: 3 },
      notRunTests: [],
    });
  });
});
