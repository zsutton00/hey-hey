import { renderHook } from "@testing-library/react";
import axios from "axios";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApiRuntime, registerApiRuntime } from "../../../clients";
import type { FakeWorkItem } from "../../../test/workItemGraphQLAnswers";
import { workItemHandlers } from "../../../test/workItemGraphQLHandlers";
import { useTestRunServiceNeedsReader } from "../useTestRunServiceNeeds";

const scope = { organizationId: "org-1", projectId: "project-1" };
const ORDER_NUMBER = "7a1b2c3d-0000-4000-8000-000000000001";
const HELP_PAGE = "7a1b2c3d-0000-4000-8000-000000000002";
const ORDER_NUMBER_WORK = "7a1b2c3d-0000-4000-8000-000000000011";
const HELP_PAGE_WORK = "7a1b2c3d-0000-4000-8000-000000000012";

const section = (key: string, content: unknown) => ({
  id: `section-${key}`,
  key,
  order: 0,
  materializedMarkdown: JSON.stringify(content),
  contentRevision: 1,
});

const serviceRelation = (taskId: string, serviceId: string) => ({
  id: `relation-${taskId}-${serviceId}`,
  serviceId,
  taskId,
  relationType: "IMPLEMENTS",
  createdAt: "2026-12-01T00:00:00.000Z",
});

// The checkout Test cites a requirement fulfilled by work on `web`; `docs` work
// fulfils a requirement it does not cite.
const items: FakeWorkItem[] = [
  {
    id: "checkout-test",
    name: "Checkout shows the order number",
    type: "TEST",
    status: "ACTIVE",
    sections: [
      section("requirements", {
        citations: [{ featureId: "checkout", requirementId: ORDER_NUMBER }],
      }),
    ],
    serviceRelations: [],
  },
  {
    id: "checkout",
    name: "Checkout",
    type: "FEATURE",
    status: "ACTIVE",
    sections: [
      section("requirements", {
        records: [
          [ORDER_NUMBER, ORDER_NUMBER_WORK],
          [HELP_PAGE, HELP_PAGE_WORK],
        ].map(([id, workId]) => ({
          id,
          statement: `Requirement ${id}.`,
          designedBy: [],
          contracts: [],
          fulfilledBy: [
            { entityType: "TASK", entityId: workId, entityTitle: "Build it" },
          ],
        })),
      }),
    ],
  },
  {
    id: ORDER_NUMBER_WORK,
    name: "Build order number",
    type: "STANDARD",
    status: "COMPLETED",
    serviceRelations: [serviceRelation(ORDER_NUMBER_WORK, "web")],
  },
  {
    id: HELP_PAGE_WORK,
    name: "Build help page",
    type: "STANDARD",
    status: "COMPLETED",
    serviceRelations: [serviceRelation(HELP_PAGE_WORK, "docs")],
  },
];

const serveEdges = (status = 200) =>
  http.get(
    "*/organizations/:organizationId/projects/:projectId/agent-edges",
    ({ request }) =>
      status === 200
        ? HttpResponse.json({
            data: {
              content:
                new URL(request.url).searchParams.get("sourceNodeId") === "web"
                  ? [
                      {
                        id: "web-tested-by-e2e",
                        type: "TESTED_BY",
                        sourceNodeId: "web",
                        targetNodeId: "e2e",
                        reasoning: "End-to-end browser tests with Cypress.",
                      },
                    ]
                  : [],
              page: { totalPages: 1 },
            },
          })
        : HttpResponse.json({ message: "Graph unavailable" }, { status }),
  );

describe("what a Test run needs, read as it starts", () => {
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

  it("finds the Services behind the cited requirements and what tests them", async () => {
    globalThis.mswServer.use(...workItemHandlers(items), serveEdges());
    const { result } = renderHook(() => useTestRunServiceNeedsReader());

    await expect(result.current(scope, "checkout-test")).resolves.toEqual({
      underTest: ["web"],
      testerIds: ["e2e"],
    });
  });

  it("gives no answer when what tests them cannot be read", async () => {
    globalThis.mswServer.use(...workItemHandlers(items), serveEdges(503));
    const { result } = renderHook(() => useTestRunServiceNeedsReader());

    await expect(result.current(scope, "checkout-test")).resolves.toBeNull();
  });
});
