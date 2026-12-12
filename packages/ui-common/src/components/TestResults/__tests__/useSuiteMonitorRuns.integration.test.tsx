import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { randomUUID } from "node:crypto";
import { http, HttpResponse } from "msw";
import React from "react";
import { describe, expect, it } from "vitest";
import { nodeOf } from "../../../test/workItemGraphQLAnswers";
import { useSuiteMonitorRuns } from "../useSuiteMonitorRuns";

// Plans name their Tests by UUID, as the saved ones do.
const SIGN_IN = randomUUID();
const SAVED = randomUUID();

const SCOPE = { organizationId: "org", projectId: "project" };

interface FakeMonitor {
  id: string;
  /** The item the monitor was started from. */
  parentTaskId: string;
  createdAt: string;
  /** The Tests in its plan, and whether each started a session. */
  plan: { taskId: string; ran: boolean }[];
  status?: string;
}

const node = (monitor: FakeMonitor) =>
  nodeOf(
    {
      id: monitor.id,
      name: `${monitor.id} monitor`,
      type: "TASK_MONITOR",
      status: monitor.status ?? "ACTIVE",
      parentTaskId: monitor.parentTaskId,
      createdAt: monitor.createdAt,
      isTestSuite: false,
      directTestCount: 0,
      sections: [
        {
          id: `${monitor.id}-plan`,
          key: "executionDefinition",
          order: 1,
          contentRevision: 1,
          materializedMarkdown: JSON.stringify({
            kind: "test",
            cursor: 0,
            launchPolicy: { terminalSupervision: { mode: "AGENT_DECIDES" } },
            executionPlan: monitor.plan.map(({ taskId, ran }) => ({
              taskId,
              dependsOnTaskIds: [],
              launchConfiguration: {
                provider: "claude",
                model: "claude-sonnet-5-5",
                reasoningEffort: "medium",
              },
              ...(ran ? { agentSessionId: randomUUID() } : {}),
            })),
          }),
        },
      ],
    },
    {},
  );

/**
 * Answers the suite-runs read the way the server does: a Test's monitors are
 * the ones started from it and the ones linked to it, and a monitor is linked
 * to every Test in its plan except the item it started from.
 */
const serveMonitors = (monitors: FakeMonitor[]) =>
  globalThis.mswServer.use(
    http.post("*/graphql", async ({ request }) => {
      const { operationName, variables } = (await request.clone().json()) as {
        operationName: string;
        variables: { suiteId: string; leafIds: string[] };
      };
      if (operationName !== "GetSuiteMonitorRuns") {
        return;
      }

      return HttpResponse.json({
        data: {
          suite: {
            __typename: "WorkItem",
            id: variables.suiteId,
            children: monitors
              .filter((monitor) => monitor.parentTaskId === variables.suiteId)
              .map(node),
          },
          leaves: variables.leafIds.map((leafId) => ({
            __typename: "WorkItem",
            id: leafId,
            children: monitors
              .filter((monitor) => monitor.parentTaskId === leafId)
              .map(node),
            linkedItems: {
              __typename: "LinkedWorkItems",
              truncated: false,
              items: monitors
                .filter(
                  (monitor) =>
                    monitor.parentTaskId !== leafId &&
                    monitor.plan.some((entry) => entry.taskId === leafId),
                )
                .map(node),
            },
          })),
        },
      });
    }),
  );

const renderRuns = (suiteId: string, leafIds: string[]) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return renderHook(() => useSuiteMonitorRuns({ ...SCOPE, suiteId, leafIds }), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
};

describe("the Test monitors that covered a suite", () => {
  const monitors: FakeMonitor[] = [
    {
      // Run from the parent suite, so it sits under "checkout".
      id: "from-parent",
      parentTaskId: "checkout",
      createdAt: "2026-12-02T00:00:00Z",
      plan: [
        { taskId: SIGN_IN, ran: true },
        { taskId: SAVED, ran: true },
      ],
    },
    {
      // Started from one Test of the suite, then given another during setup.
      id: "from-a-test",
      parentTaskId: SIGN_IN,
      createdAt: "2026-12-03T00:00:00Z",
      plan: [
        { taskId: SIGN_IN, ran: true },
        { taskId: SAVED, ran: true },
      ],
    },
    {
      // Set up from the suite and not started yet.
      id: "set-up-here",
      parentTaskId: "login",
      createdAt: "2026-12-04T00:00:00Z",
      plan: [{ taskId: SIGN_IN, ran: false }],
    },
    {
      // Covered a Test outside the suite only.
      id: "elsewhere",
      parentTaskId: "checkout",
      createdAt: "2026-12-01T00:00:00Z",
      plan: [{ taskId: SAVED, ran: true }],
    },
    {
      // Planned the suite's Test but never ran it.
      id: "never-ran-it",
      parentTaskId: "checkout",
      createdAt: "2026-12-05T00:00:00Z",
      plan: [{ taskId: SIGN_IN, ran: false }],
    },
    {
      id: "archived",
      parentTaskId: "checkout",
      createdAt: "2026-12-06T00:00:00Z",
      plan: [{ taskId: SIGN_IN, ran: true }],
      status: "ARCHIVED",
    },
  ];

  it("lists a nested suite's runs from its parent, newest first, and its own unstarted setups", async () => {
    serveMonitors(monitors);

    const { result } = renderRuns("login", [SIGN_IN]);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.map((monitor) => monitor.id)).toEqual([
      "set-up-here",
      "from-a-test",
      "from-parent",
    ]);
  });

  it("reads a suite with more Tests than one read takes in several reads", async () => {
    serveMonitors(monitors);
    const leafIds = Array.from({ length: 501 }, (_, index) => `test-${index}`);

    const { result } = renderRuns("login", [SIGN_IN, ...leafIds]);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.map((monitor) => monitor.id)).toEqual([
      "set-up-here",
      "from-a-test",
      "from-parent",
    ]);
  });
});
