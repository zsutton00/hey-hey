import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { PropsWithChildren } from "react";
import { describe, expect, it } from "vitest";
import {
  createTestGraphQLClient,
  TestGraphQLProvider,
} from "../../../test/TestGraphQLProvider";
import {
  refreshWorkItem,
  refreshWorkItemLists,
} from "../../graphql/workItemCache";
import { useWorkItem } from "../useWorkItem";
import { useVisualChildren, useWorkItemPage } from "../useWorkItemPage";

const scope = { organizationId: "org-1", projectId: "project-1" };

/** A project-defined type under a Plan stage, with one Diagram child. */
const serve = () => {
  const server = { operations: [] as string[], name: "First name" };
  globalThis.mswServer.use(
    http.post("*/graphql", async ({ request }) => {
      const { operationName } = (await request.json()) as {
        operationName: string;
      };
      server.operations.push(operationName);
      return HttpResponse.json({
        data: {
          workItem: {
            __typename: "WorkItem",
            id: "item-1",
            name: server.name,
            type: "custom_type",
            status: "ACTIVE",
            ...scope,
            initiativeId: null,
            parentTaskId: "stage-1",
            source: "USER",
            priority: null,
            tag: null,
            assigneeId: null,
            reporterId: null,
            dueDate: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            archivedAt: null,
            hasProposalSupport: true,
            config: null,
            childCounts: {
              __typename: "WorkItemChildCounts",
              total: 1,
              done: 0,
              inProgress: 0,
              backlog: 1,
            },
            sections: [],
            serviceRelations: [],
            designDocCount: 0,
            codingSessionCount: 0,
            agentSessionCount: 0,
            parent: {
              __typename: "WorkItem",
              id: "stage-1",
              name: "Stage",
              type: "PLAN_STAGE",
              projectId: scope.projectId,
              parentTaskId: "plan-1",
            },
            children: [
              {
                __typename: "WorkItem",
                id: "diagram-1",
                type: "DIAGRAM",
                name: "Flow",
              },
            ],
          },
        },
      });
    }),
  );
  return server;
};

const wrapperFor =
  (client: ReturnType<typeof createTestGraphQLClient>) =>
  ({ children }: PropsWithChildren) => (
    <TestGraphQLProvider client={client}>{children}</TestGraphQLProvider>
  );

const openRouter = (client: ReturnType<typeof createTestGraphQLClient>) =>
  renderHook(
    () =>
      useWorkItemPage(scope.organizationId, scope.projectId, "item-1", {
        revalidate: true,
      }),
    { wrapper: wrapperFor(client) },
  );

/** What mounts under the router once its read has answered. */
const openPage = (client: ReturnType<typeof createTestGraphQLClient>) =>
  renderHook(
    () => ({
      page: useWorkItemPage(scope.organizationId, scope.projectId, "item-1"),
      cards: useVisualChildren(scope.organizationId, scope.projectId, "item-1"),
      detail: useWorkItem(scope.organizationId, "task", "item-1", {
        projectId: scope.projectId,
        includeServiceRelations: true,
      }),
    }),
    { wrapper: wrapperFor(client) },
  );

describe("work-item page read", () => {
  it("answers the page, its visual cards and plain item reads from the router's one request", async () => {
    const server = serve();
    const client = createTestGraphQLClient();
    const router = openRouter(client);
    await waitFor(() => expect(router.result.current.task).not.toBeNull());

    const page = openPage(client);

    expect(page.result.current.page.parent?.type).toBe("PLAN_STAGE");
    expect(page.result.current.cards.map((card) => card.id)).toEqual([
      "diagram-1",
    ]);
    expect(page.result.current.detail.workItem?.name).toBe("First name");
    expect(server.operations).toEqual(["GetWorkItemPage"]);
  });

  it("follows updates and list changes, and re-reads when opened again", async () => {
    const server = serve();
    const client = createTestGraphQLClient();
    const router = openRouter(client);
    await waitFor(() => expect(router.result.current.task).not.toBeNull());

    server.name = "Updated";
    await refreshWorkItem(client, "item-1", scope);
    await waitFor(() =>
      expect(router.result.current.task?.name).toBe("Updated"),
    );

    server.name = "Re-parented";
    await refreshWorkItemLists(client, scope);
    await waitFor(() =>
      expect(router.result.current.task?.name).toBe("Re-parented"),
    );

    router.unmount();
    server.name = "Changed while away";
    const reopened = openRouter(client);
    await waitFor(() =>
      expect(reopened.result.current.task?.name).toBe("Changed while away"),
    );
  });
});
