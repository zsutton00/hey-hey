import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { PropsWithChildren } from "react";
import { describe, expect, it } from "vitest";
import {
  createTestGraphQLClient,
  TestGraphQLProvider,
} from "../../../test/TestGraphQLProvider";
import {
  evictWorkItem,
  refreshWorkItem,
  refreshWorkItemLists,
} from "../../graphql/workItemCache";
import { useDesignCoverage } from "../useDesignCoverage";

const scope = { organizationId: "org-1", projectId: "project-1" };
const workItem = { id: "task-1", type: "STANDARD", name: "Task 1" };

type Artifact = { __typename: "WorkItem"; id: string; type: string };
type CoverageVariables = {
  id: string;
  linkTypes: string[];
  includeNearestFeature: boolean;
};

const presence = (children: Artifact[]) => ({
  children,
  linkedItems: { __typename: "LinkedWorkItems", items: [] },
});

/** Answers as the endpoint does: nearestFeature only when it was asked for. */
const serve = (
  nearestFeature: {
    id: string;
    name: string;
    children: Artifact[];
  } | null = null,
) => {
  const server = {
    children: [] as Artifact[],
    linkTypes: [] as string[],
    requests: [] as CoverageVariables[],
  };
  globalThis.mswServer.use(
    http.post("*/graphql", async ({ request }) => {
      const { variables } = (await request.json()) as {
        variables: CoverageVariables;
      };
      server.linkTypes = variables.linkTypes;
      server.requests.push(variables);
      return HttpResponse.json({
        data: {
          workItem: {
            __typename: "WorkItem",
            id: variables.id,
            type: "ignored",
            ...presence(server.children),
            ...(variables.includeNearestFeature
              ? {
                  nearestFeature: nearestFeature && {
                    __typename: "WorkItem",
                    type: "FEATURE",
                    ...nearestFeature,
                    ...presence(nearestFeature.children),
                  },
                }
              : {}),
          },
        },
      });
    }),
  );
  return server;
};

const renderCoverage = (client = createTestGraphQLClient(), item = workItem) =>
  renderHook(() => useDesignCoverage({ ...scope, workItem: item }), {
    wrapper: ({ children }: PropsWithChildren) => (
      <TestGraphQLProvider client={client}>{children}</TestGraphQLProvider>
    ),
  });

const diagram = {
  __typename: "WorkItem" as const,
  id: "diagram-1",
  type: "DIAGRAM",
};
const missing = { status: "ready", diagram: null, mockup: null };
const covered = { status: "ready", diagram: { on: "item" }, mockup: null };

describe("useDesignCoverage", () => {
  it("asks for authored links except workflow flow and proposed-together", async () => {
    const server = serve();
    const { result } = renderCoverage();

    await waitFor(() => expect(result.current).toEqual(missing));
    expect(server.linkTypes).toEqual(
      expect.arrayContaining(["RelatedTo", "DependsOn"]),
    );
    for (const type of [
      "Standard",
      "Conditional",
      "Loop",
      "ProposedTogether",
    ]) {
      expect(server.linkTypes).not.toContain(type);
    }
  });

  it("follows creates, archives and re-parents, starting from empty coverage", async () => {
    const server = serve();
    const client = createTestGraphQLClient();
    const { result } = renderCoverage(client);
    await waitFor(() => expect(result.current).toEqual(missing));

    server.children = [diagram];
    await refreshWorkItemLists(client, scope);
    await waitFor(() => expect(result.current).toEqual(covered));

    server.children = [];
    await evictWorkItem(client, diagram.id, scope);
    await waitFor(() => expect(result.current).toEqual(missing));

    server.children = [diagram];
    await refreshWorkItem(client, diagram.id, scope);
    await waitFor(() => expect(result.current).toEqual(covered));
  });

  it("does not reuse closed coverage after a work item changed", async () => {
    const server = serve();
    const client = createTestGraphQLClient();
    const first = renderCoverage(client);
    await waitFor(() => expect(first.result.current).toEqual(missing));
    first.unmount();

    server.children = [diagram];
    await refreshWorkItemLists(client, scope);

    const reopened = renderCoverage(client);
    await waitFor(() => expect(reopened.result.current).toEqual(covered));
  });

  describe("with a Diagram only on the Feature above", () => {
    const parentFeature = {
      id: "feature-parent",
      name: "Billing",
      children: [diagram],
    };

    it("checks a selected Feature on its own, in one request", async () => {
      const server = serve(parentFeature);
      const nested = { id: "feature-1", type: "FEATURE", name: "Invoices" };

      const { result } = renderCoverage(createTestGraphQLClient(), nested);

      await waitFor(() => expect(result.current).toEqual(missing));
      expect(server.requests).toEqual([
        expect.objectContaining({
          id: nested.id,
          includeNearestFeature: false,
        }),
      ]);
    });

    it("finds the Diagram for a Task beneath that Feature, in one request", async () => {
      const server = serve(parentFeature);

      const { result } = renderCoverage();

      await waitFor(() =>
        expect(result.current).toEqual({
          status: "ready",
          diagram: { on: "feature", featureName: "Billing" },
          mockup: null,
        }),
      );
      expect(server.requests).toEqual([
        expect.objectContaining({
          id: workItem.id,
          includeNearestFeature: true,
        }),
      ]);
    });
  });

  it("reads a project-defined item with no Feature above it in one request", async () => {
    const server = serve(null);
    const loose = { id: "decision-1", type: "decision", name: "Use Postgres" };

    const { result } = renderCoverage(createTestGraphQLClient(), loose);

    await waitFor(() => expect(result.current).toEqual(missing));
    expect(server.requests).toEqual([
      expect.objectContaining({ includeNearestFeature: true }),
    ]);
  });
});
