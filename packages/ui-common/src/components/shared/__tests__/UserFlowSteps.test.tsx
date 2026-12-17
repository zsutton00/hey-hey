import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import { queryOptions } from "@tanstack/react-query";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentEdgeCategory,
  AgentEdgeType,
  TargetEntityType,
  type AgentEdgeResponseDto,
  type ProjectedWorkItem,
  type ProjectedWorkItemRelationship,
  type WorkItemTypeSummaryDto,
} from "../../../api";
import { unifiedApiClient as workItemRestClient } from "../../../clients/serviceClients";
import { legacyStatuses } from "../../../test/fixtures/workItemStatuses";
import { workItemHandlersFromClient } from "../../../test/workItemGraphQLHandlers";
import {
  projectWorkItemGraphForWorkflowSurface,
  type WorkItemGraphProjectionData,
  WorkflowGraphSurface,
} from "../WorkflowMentionInlineRenderer";

const apiMocks = vi.hoisted(() => ({
  getTask: vi.fn(),
  fetchType: vi.fn(),
}));

vi.mock("../../../clients/serviceClients", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../clients/serviceClients")>()),
  unifiedApiClient: { getTask: apiMocks.getTask },
}));

// Only the network read behind the real by-key hook is replaced.
vi.mock("../../../data/collections/workItemTypes", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../data/collections/workItemTypes")
    >();
  return {
    ...actual,
    workItemTypeByKeyQueryOptions: (
      _queryClient: unknown,
      organizationId: string,
      projectId: string,
      typeKey: string,
    ) =>
      queryOptions({
        queryKey: ["test-type-by-key", organizationId, projectId, typeKey],
        queryFn: () => apiMocks.fetchType(typeKey),
        retry: false,
      }),
  };
});

const ORG = "org-1";
const PROJECT = "project-1";
const CHECKOUT_MOCKUP = "11111111-1111-4111-8111-111111111111";
const RECEIPT_TASK = "22222222-2222-4222-8222-222222222222";

const mockupTypeSummary = {
  definition: {
    key: "mockup",
    name: "Mockup",
    role: "project-info",
    sections: [
      { key: "purpose", label: "Purpose", kind: "markdown" },
      {
        key: "mockup",
        label: "Mockup",
        kind: "html/css",
        defaultSizeKey: "desktop",
        sizeProfiles: [
          {
            key: "desktop",
            label: "Desktop",
            breakpoints: [
              {
                minContainerWidth: 0,
                inline: { width: 1280, height: 800 },
                page: { width: 1280, height: 800 },
              },
            ],
          },
        ],
      },
    ],
    statuses: legacyStatuses([]),
  },
} as unknown as WorkItemTypeSummaryDto;

const rootIdentity = { refType: "existing", id: "order-journey" } as const;

const step = (
  id: string,
  name: string,
  metadata: Record<string, unknown>,
  description?: string,
): ProjectedWorkItem => ({
  identity: { refType: "existing", id },
  label: name,
  name,
  type: "DIAGRAM_ELEMENT",
  parent: rootIdentity,
  sections: [
    { key: "diagramElementMetadata", content: metadata },
    ...(description ? [{ key: "description", content: description }] : []),
  ],
  deleted: false,
});

const transition = (
  id: string,
  source: string,
  target: string,
  actionLabel: string,
  transitionRole: ProjectedWorkItemRelationship["transitionRole"],
): ProjectedWorkItemRelationship => ({
  identity: { refType: "existing", id },
  label: actionLabel,
  source: { refType: "existing", id: source },
  target: { refType: "existing", id: target },
  sourceEntityType: TargetEntityType.Task,
  targetEntityType: TargetEntityType.Task,
  edgeType: AgentEdgeType.Standard,
  category: AgentEdgeCategory.Flow,
  direction: "forward",
  actionLabel,
  transitionRole,
  deleted: false,
});

/** An order journey: a screen, a described step, a decision and its outcomes. */
const orderJourney = (layoutSource: "authored" | "canonical" = "authored") => {
  const children = [
    step("checkout", "Checkout", {
      role: "UI",
      canonicalReference: { entityType: "TASK", entityId: CHECKOUT_MOCKUP },
    }),
    step(
      "email",
      "Receives receipt email",
      { role: "START" },
      "The receipt arrives with a link to cancel within an hour.",
    ),
    step("keep", "Keep the order?", { role: "DECISION" }),
    step(
      "refund",
      "Gets a refund",
      { role: "GENERIC" },
      "The payment is returned to the original card.",
    ),
  ];
  const projection: WorkItemGraphProjectionData = {
    layoutSource,
    projectedRoot: {
      identity: rootIdentity,
      label: "Order journey",
      name: "Order journey",
      type: "DIAGRAM",
      sections: [
        {
          key: "diagramMetadata",
          content: { kind: "UX_FLOW", level: "OVERVIEW" },
        },
      ],
      deleted: false,
    },
    children,
    incidentRelationships: [
      transition(
        "t1",
        "email",
        "keep",
        "Reads the receipt",
        "PRIMARY_PROGRESSION",
      ),
      transition("t2", "keep", "refund", "Cancels it", "PRIMARY_PROGRESSION"),
      transition("t3", "keep", "checkout", "Changes the order", "RETURN"),
      transition(
        "t4",
        "checkout",
        "email",
        "Places the order",
        "PRIMARY_PROGRESSION",
      ),
    ],
    effectiveLayout: {
      nodes: children.map((child, index) => ({
        node: child.identity,
        position: { x: index * 300, y: 0 },
      })),
    },
  };
  const graphData = projectWorkItemGraphForWorkflowSurface(projection, {
    organizationId: ORG,
    projectId: PROJECT,
  });
  const linkedTask: AgentEdgeResponseDto = {
    id: "link-receipt",
    type: AgentEdgeType.RelatedTo,
    category: AgentEdgeCategory.Meta,
    sourceNodeId: "email",
    sourceEntityType: TargetEntityType.Task,
    targetNodeId: RECEIPT_TASK,
    targetEntityType: TargetEntityType.Task,
    targetNodeName: "Send the receipt",
    targetNodeType: "STANDARD",
    reasoning: "",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };

  return { ...graphData, edges: [...graphData.edges, linkedTask] };
};

const Wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <MemoryRouter>
    <ThemeProvider theme={createTheme()}>{children}</ThemeProvider>
  </MemoryRouter>
);

const flush = async () => {
  for (let tick = 0; tick < 10; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
};

const cardOf = (stepId: string) =>
  document.querySelector<HTMLElement>(
    `[data-testid="journey-screen"][data-step-id="${stepId}"]`,
  )!;

beforeEach(() => {
  // Work-item reads go through GraphQL, answered from the mocked REST client.
  globalThis.mswServer.use(
    ...workItemHandlersFromClient(
      workItemRestClient as unknown as Record<string, unknown>,
    ),
  );
  apiMocks.getTask.mockReset();
  apiMocks.getTask.mockImplementation(async ({ taskId }) => ({
    data: {
      data:
        taskId === CHECKOUT_MOCKUP
          ? {
              id: CHECKOUT_MOCKUP,
              name: "Checkout screen",
              type: "mockup",
              organizationId: ORG,
              projectId: PROJECT,
              sections: [
                {
                  id: "s1",
                  key: "mockup",
                  order: 0,
                  materializedMarkdown: JSON.stringify({
                    html: "<main>Checkout</main>",
                    css: "",
                  }),
                },
              ],
            }
          : null,
    },
  }));
  apiMocks.fetchType.mockReset();
  apiMocks.fetchType.mockImplementation(async (typeKey: string) =>
    typeKey === "mockup" ? mockupTypeSummary : null,
  );
});

describe("a user flow with screen, described and decision steps", () => {
  it("draws every kind of step on the map", async () => {
    render(<WorkflowGraphSurface graphData={orderJourney()} />, {
      wrapper: Wrapper,
    });
    await flush();

    expect(screen.getAllByTestId("journey-screen")).toHaveLength(4);
    expect(
      await within(cardOf("checkout")).findByTestId("journey-screen-preview"),
    ).toBeInTheDocument();
    const kinds = ["email", "keep", "refund"].map((id) =>
      within(cardOf(id))
        .getByTestId("user-flow-step-card")
        .getAttribute("data-step-kind"),
    );
    expect(kinds).toEqual(["described", "decision", "described"]);
    expect(cardOf("email")).toHaveTextContent(
      "The receipt arrives with a link to cancel within an hour.",
    );
    expect(cardOf("keep")).toHaveTextContent("Decision");
    expect(screen.getAllByTestId("journey-transition")).toHaveLength(4);
  });

  it("anchors the map on a described step marked as the start", async () => {
    render(<WorkflowGraphSurface graphData={orderJourney("canonical")} />, {
      wrapper: Wrapper,
    });
    await flush();

    // The saved layout is empty, so the start takes the top-left cell.
    expect(cardOf("email")).toHaveStyle({ left: "0px", top: "0px" });
  });

  it("walks every kind of step, offering a decision's choices and showing the path and linked items", async () => {
    render(<WorkflowGraphSurface graphData={orderJourney()} />, {
      wrapper: Wrapper,
    });
    await flush();

    fireEvent.click(within(cardOf("email")).getByTestId("user-flow-step-open"));
    const walkthrough = await screen.findByTestId("ux-flow-walkthrough");
    expect(
      within(walkthrough).getByTestId("ux-flow-step-position"),
    ).toHaveTextContent(/^Step \d of 4 · Described step$/);
    expect(
      within(walkthrough).queryByTestId("ux-flow-screen-title-link"),
    ).toBeNull();
    const linked = within(walkthrough).getByTestId("ux-flow-linked-item");
    expect(linked).toHaveTextContent("Send the receipt");
    expect(linked.getAttribute("href")).toContain(RECEIPT_TASK);

    fireEvent.click(within(walkthrough).getByTestId("ux-flow-next-button"));
    expect(
      within(walkthrough).getByTestId("ux-flow-step-position"),
    ).toHaveTextContent(/· Decision$/);
    const choices = within(walkthrough).getAllByTestId(
      "user-flow-decision-choice",
    );
    expect(choices.map((choice) => choice.textContent)).toEqual([
      "Cancels it → Gets a refund",
      "Changes the order → Checkout",
    ]);
    expect(
      within(walkthrough).queryByTestId("ux-flow-linked-items"),
    ).toBeNull();

    fireEvent.click(choices[0]);
    const path = within(walkthrough).getAllByTestId("ux-flow-path-step");
    expect(path.map((node) => node.dataset.stepId)).toEqual([
      "email",
      "keep",
      "refund",
    ]);
    expect(
      within(walkthrough).getByTestId("user-flow-step-card"),
    ).toHaveTextContent("The payment is returned to the original card.");
    expect(
      within(walkthrough).getByTestId("ux-flow-next-button"),
    ).toBeDisabled();

    fireEvent.click(within(walkthrough).getByTestId("ux-flow-back-button"));
    fireEvent.click(
      within(walkthrough).getAllByTestId("user-flow-decision-choice")[1],
    );
    expect(
      within(walkthrough).getByTestId("ux-flow-screen-title-link"),
    ).toHaveTextContent("Checkout");
    expect(
      within(walkthrough).getByTestId("ux-flow-step-position"),
    ).toHaveTextContent(/^Step \d of 4$/);
  });
});

const asDiagramKind = (
  graphData: ReturnType<typeof orderJourney>,
  kind: string,
): ReturnType<typeof orderJourney> => ({
  ...graphData,
  workflow: {
    ...graphData.workflow,
    sections: [
      ...(graphData.workflow.sections ?? []).filter(
        ({ key }) => key !== "diagramMetadata",
      ),
      {
        key: "diagramMetadata",
        content: JSON.stringify({ kind, level: "OVERVIEW" }),
        materializedMarkdown: JSON.stringify({ kind, level: "OVERVIEW" }),
      },
    ] as never,
  },
});

describe("reading a Diagram as steps", () => {
  it("switches a user flow to Steps and back, and a step opens the same step window as the map", async () => {
    render(<WorkflowGraphSurface graphData={orderJourney()} />, {
      wrapper: Wrapper,
    });
    await flush();

    fireEvent.click(screen.getByTestId("diagram-view-steps"));
    const steps = screen.getByTestId("diagram-steps-view");
    const entries = within(steps).getAllByTestId("diagram-steps-entry");
    expect(entries.map((node) => node.dataset.stepId)).toEqual([
      "email",
      "keep",
      "refund",
      "checkout",
    ]);
    expect(screen.queryAllByTestId("journey-screen")).toHaveLength(0);

    fireEvent.click(
      within(
        within(steps)
          .getAllByTestId("diagram-steps-entry")
          .find((node) => node.dataset.stepId === "email")!,
      ).getByTestId("diagram-steps-open"),
    );
    const walkthrough = await screen.findByTestId("ux-flow-walkthrough");
    expect(
      within(walkthrough).getByTestId("ux-flow-linked-item"),
    ).toHaveTextContent("Send the receipt");

    fireEvent.keyDown(walkthrough, { key: "Escape" });
    fireEvent.click(screen.getByTestId("diagram-view-map"));
    await flush();
    expect(screen.getAllByTestId("journey-screen")).toHaveLength(4);
  });

  it("offers the switch on Process Diagrams and shows no main path when no connection is marked", async () => {
    const process = asDiagramKind(orderJourney(), "PROCESS");
    render(
      <WorkflowGraphSurface
        graphData={{
          ...process,
          edges: process.edges.map((edge) => ({
            ...edge,
            transitionRole: undefined,
          })),
        }}
      />,
      { wrapper: Wrapper },
    );
    await flush();

    fireEvent.click(screen.getByTestId("diagram-view-steps"));
    const steps = screen.getByTestId("diagram-steps-view");
    expect(within(steps).queryByText("Main path")).toBeNull();
    expect(within(steps).getByText("Steps")).toBeInTheDocument();
    expect(within(steps).getAllByTestId("diagram-steps-entry")).toHaveLength(4);
    expect(within(steps).getAllByTestId("diagram-steps-branch")).toHaveLength(
      4,
    );
  });

  it("offers no switch on other Diagram kinds", async () => {
    render(
      <WorkflowGraphSurface
        graphData={asDiagramKind(orderJourney(), "ARCHITECTURE")}
      />,
      { wrapper: Wrapper },
    );
    await flush();

    expect(screen.queryByTestId("diagram-view-toggle")).toBeNull();
  });
});
