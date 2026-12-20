import { useQuery } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createStore } from "jotai/vanilla";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkStatus } from "../../../api";
import {
  FakeWorkItemServer,
  type FakeWorkItem,
} from "../../../test/workItemGraphQL";
import { entityContextKeys } from "../../collections/entityContext";
import { serviceTestingRelationshipKeys } from "../../collections/services";
import { featureContentKeys } from "../../collections/featureDocumentContent";
import { useTaskHierarchy } from "../../hooks/useTaskHierarchy";
import { useWorkItem } from "../../hooks/useWorkItem";
import { useWorkItemGraph } from "../../hooks/useWorkItemGraph";
import { useWorkItemReferences } from "../../hooks/useWorkItemReferences";
import {
  useVisualChildren,
  useWorkItemPage,
} from "../../hooks/useWorkItemPage";
import { useWorkItems } from "../../hooks/useWorkItems";
import { MOCKUP_TYPE_KEY } from "../../../components/shared/visualArtifacts";
import { WebSocketHandler } from "../handler";

vi.mock("../../../utils/logger", () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const ORG = "org-1";
const PROJECT = "project-1";
const scope = {
  timestamp: "2026-11-01T00:00:00.000Z",
  organizationId: ORG,
  projectId: PROJECT,
};

const parent: FakeWorkItem = {
  id: "p1",
  name: "Parent",
  type: "FEATURE",
  status: "ACTIVE",
};
const task: FakeWorkItem = {
  id: "t1",
  name: "First task",
  type: "STANDARD",
  status: WorkStatus.Backlog,
  parentTaskId: "p1",
};
const competitor: FakeWorkItem = {
  id: "c1",
  name: "Competitor profile",
  type: "competitor",
  status: "RESEARCHING",
  parentTaskId: "p1",
};

describe("work-item events over GraphQL", () => {
  let server: FakeWorkItemServer;
  let handler: WebSocketHandler;

  /** A list, a detail, a hierarchy, a graph and a reference list of the same data. */
  const mountViews = async (options: { statuses?: WorkStatus[] } = {}) => {
    const views = renderHook(
      () => ({
        list: useWorkItems(ORG, "task", PROJECT, undefined, {
          parentTaskId: "p1",
          ...(options.statuses ? { status: options.statuses } : {}),
        }),
        detail: useWorkItem(ORG, "task", "t1", { projectId: PROJECT }),
        hierarchy: useTaskHierarchy(ORG, PROJECT, "p1"),
        graph: useWorkItemGraph(ORG, PROJECT, "p1"),
        references: useWorkItemReferences({
          organizationId: ORG,
          projectId: PROJECT,
          workItemType: "STANDARD",
        }),
      }),
      { wrapper: server.wrapper },
    );
    await waitFor(() => {
      expect(views.result.current.list.isReady).toBe(true);
      expect(views.result.current.detail.isReady).toBe(true);
      expect(views.result.current.hierarchy.isReady).toBe(true);
      expect(views.result.current.graph.isReady).toBe(true);
      expect(views.result.current.references.status).not.toBe("loading");
    });

    return views;
  };

  const projectCache = () =>
    server.graphql.forProject({ organizationId: ORG, projectId: PROJECT })
      .cache;
  const cacheId = (id: string) =>
    projectCache().identify({ __typename: "WorkItem", id });
  /** Cache entries that are work items. */
  const cachedWorkItems = () =>
    Object.keys(projectCache().extract()).filter((key) =>
      key.startsWith("WorkItem:"),
    );

  beforeEach(() => {
    server = new FakeWorkItemServer([parent, task, competitor]);
    handler = new WebSocketHandler(
      createStore(),
      undefined,
      server.queryClient,
      server.graphql.apollo,
    );
  });

  it("holds one cached record that list, detail, hierarchy and graph views share", async () => {
    const views = await mountViews();

    expect(cachedWorkItems().sort()).toEqual(
      ["c1", "p1", "t1"].map(cacheId).sort(),
    );
    expect(views.result.current.list.workItems.map((item) => item.id)).toEqual([
      "t1",
      "c1",
    ]);
    expect(views.result.current.detail.workItem?.id).toBe("t1");
  });

  it("shows a changed work item in every view that holds it", async () => {
    const views = await mountViews();

    server.update("t1", { name: "Renamed task", status: WorkStatus.Active });
    act(() =>
      handler.handleEvent({ type: "task.updated", ...scope, taskId: "t1" }),
    );

    await waitFor(() => {
      const { list, detail, hierarchy, graph } = views.result.current;
      expect(list.workItems.find((item) => item.id === "t1")?.name).toBe(
        "Renamed task",
      );
      expect(detail.workItem?.name).toBe("Renamed task");
      expect(hierarchy.children.find((c) => c.id === "t1")?.name).toBe(
        "Renamed task",
      );
      expect(graph.data?.children.find((c) => c.id === "t1")?.name).toBe(
        "Renamed task",
      );
    });
  });

  it("removes a deleted work item from every view and from the cache", async () => {
    const views = await mountViews();

    server.remove("t1");
    act(() =>
      handler.handleEvent({ type: "task.deleted", ...scope, taskId: "t1" }),
    );

    await waitFor(() => {
      const { list, detail, hierarchy, graph } = views.result.current;
      expect(list.workItems.map((item) => item.id)).toEqual(["c1"]);
      expect(hierarchy.children.map((child) => child.id)).toEqual(["c1"]);
      expect(graph.data?.children.map((child) => child.id)).toEqual(["c1"]);
      expect(detail.workItem).toBeNull();
    });
    expect(cachedWorkItems()).not.toContain(cacheId("t1"));
  });

  it("adds an item to a list it now qualifies for when its status changes", async () => {
    const views = await mountViews({ statuses: [WorkStatus.Verifying] });
    expect(views.result.current.list.workItems).toEqual([]);

    server.update("t1", { status: WorkStatus.Verifying });
    act(() =>
      handler.handleEvent({
        type: "task.status_changed",
        ...scope,
        taskId: "t1",
        previousStatus: WorkStatus.Backlog,
        newStatus: WorkStatus.Verifying,
      }),
    );

    await waitFor(() =>
      expect(views.result.current.list.workItems.map((i) => i.id)).toEqual([
        "t1",
      ]),
    );
  });

  it("shows a created work item in lists, hierarchies and reference lists", async () => {
    const views = await mountViews();

    server.add({
      id: "t2",
      name: "Second task",
      type: "STANDARD",
      status: WorkStatus.Backlog,
      parentTaskId: "p1",
    });
    act(() =>
      handler.handleEvent({ type: "task.created", ...scope, taskId: "t2" }),
    );

    await waitFor(() => {
      const { list, hierarchy, references } = views.result.current;
      expect(list.workItems.map((item) => item.id)).toContain("t2");
      expect(hierarchy.children.map((child) => child.id)).toContain("t2");
      expect(references.references.map((ref) => ref.id)).toContain("t2");
    });
  });

  it("adds a created work item to an open graph of its parent", async () => {
    const views = await mountViews();

    server.add({
      id: "t2",
      name: "Second task",
      type: "STANDARD",
      status: WorkStatus.Backlog,
      parentTaskId: "p1",
    });
    act(() =>
      handler.handleEvent({ type: "task.created", ...scope, taskId: "t2" }),
    );

    await waitFor(() =>
      expect(
        views.result.current.graph.data?.children.map((c) => c.id),
      ).toContain("t2"),
    );
  });

  it("moves a work item between two open graphs", async () => {
    server.add({
      id: "p2",
      name: "Other parent",
      type: "FEATURE",
      status: "ACTIVE",
    });
    const graphs = renderHook(
      () => ({
        from: useWorkItemGraph(ORG, PROJECT, "p1"),
        to: useWorkItemGraph(ORG, PROJECT, "p2"),
      }),
      { wrapper: server.wrapper },
    );
    await waitFor(() => {
      expect(graphs.result.current.from.isReady).toBe(true);
      expect(graphs.result.current.to.isReady).toBe(true);
    });

    server.update("t1", { parentTaskId: "p2" });
    act(() =>
      handler.handleEvent({ type: "task.updated", ...scope, taskId: "t1" }),
    );

    await waitFor(() => {
      const { from, to } = graphs.result.current;
      expect(to.data?.children.map((c) => c.id)).toContain("t1");
      expect(from.data?.children.map((c) => c.id)).not.toContain("t1");
    });
  });

  it("shows a change made while a view was not mounted when it mounts again", async () => {
    const first = renderHook(
      () => useWorkItem(ORG, "task", "t1", { projectId: PROJECT }),
      { wrapper: server.wrapper },
    );
    await waitFor(() => expect(first.result.current.isReady).toBe(true));
    first.unmount();

    server.update("t1", { name: "Renamed while away" });
    act(() =>
      handler.handleEvent({ type: "task.updated", ...scope, taskId: "t1" }),
    );

    const second = renderHook(
      () => useWorkItem(ORG, "task", "t1", { projectId: PROJECT }),
      { wrapper: server.wrapper },
    );
    await waitFor(() =>
      expect(second.result.current.workItem?.name).toBe("Renamed while away"),
    );
  });

  it("never writes a record the server did not return", async () => {
    await mountViews();

    act(() =>
      handler.handleEvent({ type: "task.created", ...scope, taskId: "ghost" }),
    );
    await waitFor(() =>
      expect(server.received("GetWorkItems").length).toBeGreaterThan(1),
    );

    expect(cachedWorkItems()).not.toContain(cacheId("ghost"));
  });

  it("reads again every shown work-item read after a reconnect", async () => {
    await mountViews();
    const before = server.requests.length;

    act(() => handler.markAllStale());

    await waitFor(() => {
      for (const operation of [
        "GetWorkItems",
        "GetWorkItem",
        "GetWorkItemHierarchy",
        "GetWorkItemGraph",
        "GetAllWorkItemReferences",
      ]) {
        expect(
          server.received(operation).length,
          operation,
        ).toBeGreaterThanOrEqual(2);
      }
    });
    expect(server.requests.length).toBeGreaterThan(before);
  });

  it("still invalidates the TanStack data that depends on a work item", async () => {
    const contentKey = featureContentKeys.byId(ORG, PROJECT, "document", "t1");
    server.queryClient.setQueryData(contentKey, task);

    act(() =>
      handler.handleEvent({ type: "task.updated", ...scope, taskId: "t1" }),
    );

    expect(server.queryClient.getQueryState(contentKey)?.isInvalidated).toBe(
      true,
    );
  });

  it("serves a project-defined type the schema has never seen", async () => {
    const views = renderHook(
      () => useWorkItem(ORG, "task", "c1", { projectId: PROJECT }),
      { wrapper: server.wrapper },
    );

    await waitFor(() => expect(views.result.current.workItem).not.toBeNull());

    expect(views.result.current.workItem).toMatchObject({
      id: "c1",
      type: "competitor",
      status: "RESEARCHING",
    });
  });
});

describe("work-item edits with an open Task page", () => {
  const feature: FakeWorkItem = {
    id: "f1",
    name: "Billing",
    type: "FEATURE",
    status: "ACTIVE",
  };
  const pageTask: FakeWorkItem = {
    id: "t1",
    name: "Invoice export",
    type: "STANDARD",
    status: WorkStatus.Active,
    parentTaskId: "f1",
  };
  const otherTask: FakeWorkItem = {
    id: "t2",
    name: "Receipt layout",
    type: "competitor",
    status: "RESEARCHING",
    parentTaskId: "f2",
  };
  const otherFeature: FakeWorkItem = {
    id: "f2",
    name: "Reporting",
    type: "FEATURE",
    status: "ACTIVE",
  };
  /** A loose item with no Feature above it, shown on no open page. */
  const unrelated: FakeWorkItem = {
    id: "u1",
    name: "Unrelated decision",
    type: "decision",
    status: "ACTIVE",
  };
  const mockup: FakeWorkItem = {
    id: "m1",
    name: "Export screen",
    type: MOCKUP_TYPE_KEY,
    status: "ACTIVE",
    parentTaskId: "t1",
  };

  let server: FakeWorkItemServer;
  let handler: WebSocketHandler;

  /** The Task page's item and its Mockup and Diagram cards. */
  const usePage = (id: string) => ({
    page: useWorkItemPage(ORG, PROJECT, id),
    visuals: useVisualChildren(ORG, PROJECT, id),
  });

  const mountPage = async (id = "t1") => {
    const view = renderHook(() => usePage(id), { wrapper: server.wrapper });
    await waitFor(() => expect(view.result.current.page.isReady).toBe(true));

    return view;
  };

  const pageRequests = () =>
    server.received("GetWorkItemPage").length +
    server.received("GetVisualChildren").length;

  const edited = (taskId: string, changedFields: string[], total?: number) => ({
    type: "task.updated" as const,
    ...scope,
    taskId,
    changedFields,
    totalFieldsChanged: total ?? changedFields.length,
  });

  beforeEach(() => {
    server = new FakeWorkItemServer([
      feature,
      pageTask,
      otherFeature,
      otherTask,
      unrelated,
    ]);
    handler = new WebSocketHandler(
      createStore(),
      undefined,
      server.queryClient,
      server.graphql.apollo,
    );
  });

  it("asks nothing of an open Task page when an unrelated item is renamed", async () => {
    await mountPage();
    const elsewhere = renderHook(
      () => useWorkItem(ORG, "task", "u1", { projectId: PROJECT }),
      { wrapper: server.wrapper },
    );
    await waitFor(() => expect(elsewhere.result.current.isReady).toBe(true));
    const before = pageRequests();

    server.update("u1", { name: "Renamed decision" });
    act(() => handler.handleEvent(edited("u1", ["name"])));

    await waitFor(() =>
      expect(elsewhere.result.current.workItem?.name).toBe("Renamed decision"),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(pageRequests()).toBe(before);
  });

  it("shows the new name of the page's parent Feature", async () => {
    const view = await mountPage();

    server.update("f1", { name: "Payments" });
    act(() => handler.handleEvent(edited("f1", ["name"])));

    await waitFor(() =>
      expect(view.result.current.page.parent?.name).toBe("Payments"),
    );
  });

  it("shows a rename made while the page was closed when it opens again", async () => {
    const first = await mountPage();
    first.unmount();

    server.update("f1", { name: "Payments" });
    act(() => handler.handleEvent(edited("f1", ["name"])));

    const reopened = await mountPage();
    await waitFor(() =>
      expect(reopened.result.current.page.parent?.name).toBe("Payments"),
    );
  });

  it("reopens the Feature skeleton with the renamed label in its new position", async () => {
    const mountSkeleton = () =>
      renderHook(
        () =>
          useWorkItemReferences({
            organizationId: ORG,
            projectId: PROJECT,
            workItemType: "FEATURE",
          }),
        { wrapper: server.wrapper },
      );
    const first = mountSkeleton();
    await waitFor(() =>
      expect(first.result.current.references.map((ref) => ref.name)).toEqual([
        "Billing",
        "Reporting",
      ]),
    );
    first.unmount();

    server.update("f1", { name: "Subscriptions" });
    act(() => handler.handleEvent(edited("f1", ["name"])));

    const reopened = mountSkeleton();
    await waitFor(() =>
      expect(reopened.result.current.references.map((ref) => ref.name)).toEqual(
        ["Reporting", "Subscriptions"],
      ),
    );
  });

  it("reorders a list sorted by name when an item in it is renamed", async () => {
    const list = renderHook(
      () =>
        useWorkItems(ORG, "task", PROJECT, undefined, {
          parentTaskIds: ["f1", "f2"],
          sortBy: "title",
          sortDir: "asc",
        }),
      { wrapper: server.wrapper },
    );
    await waitFor(() =>
      expect(list.result.current.workItems.map(({ id }) => id)).toEqual([
        "t1",
        "t2",
      ]),
    );

    server.update("t1", { name: "Statement export" });
    act(() => handler.handleEvent(edited("t1", ["name"])));

    await waitFor(() =>
      expect(list.result.current.workItems.map(({ id }) => id)).toEqual([
        "t2",
        "t1",
      ]),
    );
  });

  it("shows the first Mockup on an open page, then drops it when archived", async () => {
    const view = await mountPage();
    expect(view.result.current.visuals).toEqual([]);

    server.add(mockup);
    act(() =>
      handler.handleEvent({ type: "task.created", ...scope, taskId: "m1" }),
    );
    await waitFor(() =>
      expect(view.result.current.visuals.map(({ id }) => id)).toEqual(["m1"]),
    );

    server.remove("m1");
    act(() =>
      handler.handleEvent({
        type: "task.status_changed",
        ...scope,
        taskId: "m1",
        previousStatus: "ACTIVE",
        newStatus: "ARCHIVED",
      }),
    );
    await waitFor(() => expect(view.result.current.visuals).toEqual([]));
  });

  it.each([
    ["names its move", edited("m1", ["parentTaskId"])],
    ["lists fewer fields than it changed", edited("m1", ["name"], 2)],
    [
      "names no fields",
      { type: "task.updated" as const, ...scope, taskId: "m1" },
    ],
  ])(
    "moves a Mockup between open pages when the event %s",
    async (_, event) => {
      server.add(mockup);
      const pages = renderHook(
        () => ({ from: usePage("t1"), to: usePage("t2") }),
        { wrapper: server.wrapper },
      );
      await waitFor(() =>
        expect(pages.result.current.from.visuals.map(({ id }) => id)).toEqual([
          "m1",
        ]),
      );
      await waitFor(() =>
        expect(pages.result.current.to.page.isReady).toBe(true),
      );

      server.update("m1", { parentTaskId: "t2", name: "Receipt screen" });
      act(() => handler.handleEvent(event));

      await waitFor(() => {
        expect(pages.result.current.from.visuals).toEqual([]);
        expect(pages.result.current.to.visuals.map(({ name }) => name)).toEqual(
          ["Receipt screen"],
        );
      });
    },
  );
});

describe("link events over GraphQL", () => {
  const linked: FakeWorkItem = {
    id: "a1",
    name: "API",
    type: "STANDARD",
    status: WorkStatus.Backlog,
    edges: [],
  };
  const dependency: FakeWorkItem = {
    id: "b1",
    name: "Schema",
    type: "STANDARD",
    status: WorkStatus.Backlog,
  };
  const unrelated: FakeWorkItem = {
    id: "u1",
    name: "Unrelated",
    type: "STANDARD",
    status: WorkStatus.Backlog,
    edges: [],
  };
  const link = {
    id: "edge-1",
    sourceNodeId: "a1",
    sourceEntityType: "TASK",
    targetNodeId: "b1",
    targetEntityType: "TASK",
    type: "DEPENDS_ON",
  };
  const linkEvent = {
    ...scope,
    edgeId: "edge-1",
    edgeType: "DEPENDS_ON",
    source: { entityId: "a1", entityType: "TASK" },
    target: { entityId: "b1", entityType: "TASK" },
  } as const;

  let server: FakeWorkItemServer;
  let handler: WebSocketHandler;
  const contextReads = { a1: 0, u1: 0 };

  /** Two items' link views: their GraphQL links and their REST context. */
  const mountLinkViews = async () => {
    const context = (entityId: "a1" | "u1") =>
      useQuery({
        queryKey: entityContextKeys.context({
          organizationId: ORG,
          projectId: PROJECT,
          entityType: "TASK",
          entityId,
          includeRelatedEntities: true,
        }),
        queryFn: () => {
          contextReads[entityId] += 1;
          return { entityId };
        },
      });
    const views = renderHook(
      () => ({
        linked: useWorkItem(ORG, "task", "a1", {
          projectId: PROJECT,
          includeEdges: true,
        }),
        unrelated: useWorkItem(ORG, "task", "u1", {
          projectId: PROJECT,
          includeEdges: true,
        }),
        linkedContext: context("a1"),
        unrelatedContext: context("u1"),
      }),
      { wrapper: server.wrapper },
    );
    await waitFor(() => {
      expect(views.result.current.linked.isReady).toBe(true);
      expect(views.result.current.unrelated.isReady).toBe(true);
      expect(views.result.current.linkedContext.isSuccess).toBe(true);
      expect(views.result.current.unrelatedContext.isSuccess).toBe(true);
    });

    return views;
  };

  beforeEach(() => {
    contextReads.a1 = 0;
    contextReads.u1 = 0;
    server = new FakeWorkItemServer([linked, dependency, unrelated]);
    handler = new WebSocketHandler(
      createStore(),
      undefined,
      server.queryClient,
      server.graphql.apollo,
    );
  });

  it.each(["edge.created", "edge.updated"] as const)(
    "shows the link an endpoint gained after %s, and leaves other items' reads alone",
    async (type) => {
      const views = await mountLinkViews();
      const unrelatedReads = server
        .received("GetWorkItem")
        .filter(({ id }) => id === "u1").length;

      server.update("a1", { edges: [link] });
      act(() => handler.handleEvent({ type, ...linkEvent }));

      await waitFor(() => {
        expect(
          views.result.current.linked.workItem?.edges?.map(({ id }) => id),
        ).toEqual(["edge-1"]);
        expect(contextReads.a1).toBe(2);
      });
      expect(
        server.received("GetWorkItem").filter(({ id }) => id === "u1"),
      ).toHaveLength(unrelatedReads);
      expect(contextReads.u1).toBe(1);
    },
  );

  it("drops a removed link from the endpoint that held it", async () => {
    server.update("a1", { edges: [link] });
    const views = await mountLinkViews();
    expect(views.result.current.linked.workItem?.edges).toHaveLength(1);

    server.update("a1", { edges: [] });
    act(() => handler.handleEvent({ type: "edge.deleted", ...linkEvent }));

    await waitFor(() =>
      expect(views.result.current.linked.workItem?.edges).toEqual([]),
    );
  });

  it("refreshes an open Service page's testing relationships when one is recorded", async () => {
    const reads = { tested: 0, other: 0 };
    const testing = (serviceId: "tested" | "other") =>
      useQuery({
        queryKey: serviceTestingRelationshipKeys.forService(
          ORG,
          PROJECT,
          serviceId,
        ),
        queryFn: () => {
          reads[serviceId] += 1;
          return [];
        },
      });
    const views = renderHook(
      () => ({ tested: testing("tested"), other: testing("other") }),
      { wrapper: server.wrapper },
    );
    await waitFor(() => {
      expect(views.result.current.tested.isSuccess).toBe(true);
      expect(views.result.current.other.isSuccess).toBe(true);
    });

    act(() =>
      handler.handleEvent({
        type: "edge.created",
        ...scope,
        edgeId: "testing-1",
        edgeType: "TESTED_BY",
        source: { entityId: "tested", entityType: "SERVICE" },
        target: { entityId: "tester", entityType: "SERVICE" },
      }),
    );

    await waitFor(() => expect(reads.tested).toBe(2));
    expect(reads.other).toBe(1);
  });

  it("refreshes the endpoint a reconnected link moved away from", async () => {
    server.update("a1", { edges: [link] });
    const views = await mountLinkViews();

    server.update("a1", { edges: [] });
    act(() =>
      handler.handleEvent({
        type: "edge.updated",
        ...linkEvent,
        source: { entityId: "u1", entityType: "TASK" },
        previousSource: { entityId: "a1", entityType: "TASK" },
      }),
    );

    await waitFor(() =>
      expect(views.result.current.linked.workItem?.edges).toEqual([]),
    );
  });
});
