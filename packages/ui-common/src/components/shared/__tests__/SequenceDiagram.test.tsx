import { legacyStatuses } from "../../../test/fixtures/workItemStatuses";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { blue, green } from "@mui/material/colors";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentEdgeCategory,
  AgentEdgeDirection,
  AgentEdgeEndpointEntityType,
  AgentEdgeType,
  TaskSource,
  WorkItemTypeGraphAction,
  WorkItemTypeGraphEndpointRole,
  WorkStatus,
  WorkflowTransitionRole,
  type DiagramGroup,
  type ProjectedWorkItem,
  type ProjectedWorkItemRelationship,
  type TaskResponseDto,
  type WorkItemTypeDefinitionDto,
} from "../../../api";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import "../../../i18n";
import { workItemHandlers } from "../../../test/workItemGraphQLHandlers";
import {
  useWorkItemGraphDraft,
  type UseWorkItemGraphDraftReturn,
} from "../../../data/hooks/useWorkItemGraphDraft";
import { ManualGraphResolutionEditor } from "../../ProposalReconciliation/ManualGraphResolutionEditor";
import { WorkItemGraphEditor } from "../WorkItemGraphEditor";
import {
  DiagramCloseup,
  SequenceThumbnail,
  WorkflowGraphSurface,
} from "../WorkflowMentionInlineRenderer";

/**
 * The approved report example: Reviewer opens a report, Report service checks
 * access on itself, reads the store, and two replies come back.
 */
const PARTICIPANTS = [
  // Listed out of order: saved x decides the left-to-right order.
  { id: "store", name: "Report store", x: 480 },
  { id: "reviewer", name: "Reviewer", x: 0 },
  { id: "service", name: "Report service", x: 240 },
] as const;
const MESSAGES = [
  {
    id: "open",
    from: "reviewer",
    to: "service",
    label: "Open report",
    order: 1,
  },
  { id: "read", from: "service", to: "store", label: "Read report", order: 2 },
  {
    id: "access",
    from: "service",
    to: "service",
    label: "Check access",
    order: 3,
  },
  {
    id: "data",
    from: "store",
    to: "service",
    label: "Report data",
    order: 4,
    reply: true,
  },
  {
    id: "preview",
    from: "service",
    to: "reviewer",
    label: "Report preview",
    order: 5,
    reply: true,
  },
] as const;
const REPORTING: DiagramGroup = {
  id: "reporting",
  label: "Reporting",
  meaning: "STRUCTURAL_BOUNDARY",
  members: [
    { kind: "persistedWorkItem", workItemId: "service" },
    { kind: "persistedWorkItem", workItemId: "store" },
  ],
};
const METADATA = { kind: "SEQUENCE", level: "OVERVIEW" };
const groupsValue = (groups: readonly DiagramGroup[]) => ({
  schemaVersion: "diagram-groups.v1",
  groups,
});
const LAYOUT = {
  schemaVersion: "work-item-graph-layout.v1",
  nodes: PARTICIPANTS.map(({ id, x }) => ({
    node: { kind: "persistedWorkItem" as const, workItemId: id },
    position: { x, y: 0 },
  })),
};

const section = (key: string, content: unknown) => ({
  id: key,
  key,
  order: 0,
  materializedMarkdown: JSON.stringify(content),
  crdtSnapshotSeq: null,
});

const item = (
  id: string,
  name: string,
  type: string,
  sections: TaskResponseDto["sections"] = [],
): TaskResponseDto => ({
  id,
  name,
  type,
  sections,
  organizationId: "org-1",
  projectId: "project-1",
  status: WorkStatus.Backlog,
  source: TaskSource.System,
});

const savedGraph = (groups: readonly DiagramGroup[] = [REPORTING]) => ({
  workflow: item("diagram", "Open a report", "DIAGRAM", [
    section("diagramMetadata", METADATA),
    section("diagramGroups", groupsValue(groups)),
  ]),
  steps: PARTICIPANTS.map(({ id, name }) => item(id, name, "DIAGRAM_ELEMENT")),
  edges: MESSAGES.map((message) => ({
    id: message.id,
    sourceNodeId: message.from,
    targetNodeId: message.to,
    actionLabel: message.label,
    messageOrder: message.order,
    transitionRole:
      "reply" in message ? WorkflowTransitionRole.Return : undefined,
    type: AgentEdgeType.Standard,
    category: AgentEdgeCategory.Flow,
    direction: AgentEdgeDirection.Forward,
    reasoning: "",
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
  })),
  participation: null,
  layout: { nodes: LAYOUT.nodes },
});

const projectedRoot: ProjectedWorkItem = {
  identity: { refType: "existing", id: "diagram" },
  label: "Open a report",
  name: "Open a report",
  type: "DIAGRAM",
  sections: [
    { key: "diagramMetadata", content: METADATA },
    { key: "diagramGroups", content: groupsValue([REPORTING]) },
    { key: "diagramLayout", content: LAYOUT },
  ],
  deleted: false,
};
const projectedChildren: ProjectedWorkItem[] = PARTICIPANTS.map(
  ({ id, name }) => ({
    identity: { refType: "existing", id },
    label: name,
    name,
    type: "DIAGRAM_ELEMENT",
    sections: [],
    deleted: false,
  }),
);
const projectedRelationships: ProjectedWorkItemRelationship[] = MESSAGES.map(
  (message) => ({
    identity: { refType: "existing", id: message.id },
    label: message.label,
    source: { refType: "existing", id: message.from },
    target: { refType: "existing", id: message.to },
    edgeType: AgentEdgeType.Standard,
    category: AgentEdgeCategory.Flow,
    direction: AgentEdgeDirection.Forward,
    actionLabel: message.label,
    messageOrder: message.order,
    ...("reply" in message
      ? { transitionRole: WorkflowTransitionRole.Return }
      : {}),
    deleted: false,
  }),
);

const graphNodeEndpoint = {
  role: WorkItemTypeGraphEndpointRole.GraphNode,
  entityTypes: [AgentEdgeEndpointEntityType.Task],
  workItemTypeKeys: ["DIAGRAM_ELEMENT"],
};
const childTypeDefinition: WorkItemTypeDefinitionDto = {
  key: "DIAGRAM_ELEMENT",
  name: "Diagram Element",
  sections: [],
  statuses: legacyStatuses([]),
  forbiddenScalars: ["dueDate", "tag"],
};
const editorInput = {
  root: projectedRoot,
  children: projectedChildren,
  incidentRelationships: projectedRelationships,
  typeDefinition: {
    key: "DIAGRAM",
    name: "Diagram",
    statuses: legacyStatuses([]),
    sections: [
      {
        key: "diagramMetadata",
        kind: "json" as const,
        schemaRef: "#/components/schemas/DiagramMetadata",
      },
      { key: "diagramLayout", kind: "json" as const, schemaRef: "layout.v1" },
    ],
    capabilities: {
      graph: {
        nodeChildType: "DIAGRAM_ELEMENT",
        layout: { sectionKey: "diagramLayout", schemaRef: "layout.v1" },
        groups: { sectionKey: "diagramGroups" },
        supportedActions: Object.values(WorkItemTypeGraphAction),
        readableRelationships: [],
        editableRelationships: [
          {
            edgeType: AgentEdgeType.Standard,
            category: AgentEdgeCategory.Flow,
            sourceEndpoint: graphNodeEndpoint,
            targetEndpoint: graphNodeEndpoint,
            direction: {
              required: true,
              allowedDirections: [AgentEdgeDirection.Forward],
            },
          },
          {
            edgeType: AgentEdgeType.Conditional,
            category: AgentEdgeCategory.Flow,
            sourceEndpoint: graphNodeEndpoint,
            targetEndpoint: graphNodeEndpoint,
          },
        ],
        rendererKey: "work-item-graph",
        editorKey: "work-item-graph-editor",
      },
    },
  },
};

beforeEach(() => {
  globalThis.mswServer.use(
    ...workItemHandlers([]),
    http.get("*/work-item-types/:typeKey", () =>
      HttpResponse.json({ data: null }),
    ),
  );
});

const inLightTheme = (children: React.ReactNode) => (
  <MemoryRouter>
    <ThemeProvider theme={createHeyTheme("light")}>{children}</ThemeProvider>
  </MemoryRouter>
);

const participantNames = () =>
  screen
    .getAllByTestId("sequence-participant")
    .map((participant) => participant.textContent);
const messageTexts = () =>
  screen
    .getAllByTestId("sequence-message")
    .map((message) => message.textContent);

const EXPECTED_MESSAGES = [
  "1Open report",
  "2Read report",
  "3Check access",
  "4Report data",
  "5Report preview",
];

describe("Sequence Diagram presentation", () => {
  it("draws the saved report example as ordered lifelines with numbered messages, dashed replies and a group band", () => {
    render(inLightTheme(<WorkflowGraphSurface graphData={savedGraph()} />));

    expect(participantNames()).toEqual([
      "Reviewer",
      "Report service",
      "Report store",
    ]);
    expect(screen.getAllByTestId("sequence-lifeline")).toHaveLength(3);
    expect(messageTexts()).toEqual(EXPECTED_MESSAGES);
    expect(
      screen
        .getAllByTestId("sequence-message-arrow")
        .map((arrow) => arrow.getAttribute("stroke-dasharray")),
    ).toEqual([null, null, null, "6 4", "6 4"]);
    expect(
      screen.getByRole("listitem", {
        name: "3. Check access. Report service to itself",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("listitem", {
        name: "4. Report data. Report store to Report service. Reply",
      }),
    ).toBeInTheDocument();

    const band = screen.getByTestId("sequence-group-band");
    expect(band).toHaveTextContent("Reporting");
    expect(band).toHaveAttribute("data-first-participant", "service");
    expect(band).toHaveAttribute("data-last-participant", "store");

    const legend = screen.getByTestId("sequence-legend");
    expect(
      within(legend).getByTestId("sequence-legend-call"),
    ).toHaveTextContent("Call");
    expect(
      within(legend).getByTestId("sequence-legend-reply"),
    ).toHaveTextContent("Reply");
  });

  it("draws a projected review preview in the same order as the saved Diagram", () => {
    render(
      inLightTheme(
        <WorkflowGraphSurface
          projection={{
            projectedRoot,
            children: [...projectedChildren].reverse(),
            incidentRelationships: [...projectedRelationships].reverse(),
            layoutSource: "authored",
            effectiveLayout: {
              nodes: PARTICIPANTS.map(({ id, x }) => ({
                node: { refType: "existing", id },
                position: { x, y: 0 },
              })),
            },
          }}
          currentElements={savedGraph().steps}
          organizationId="org-1"
          projectId="project-1"
        />,
      ),
    );

    expect(participantNames()).toEqual([
      "Reviewer",
      "Report service",
      "Report store",
    ]);
    expect(messageTexts()).toEqual(EXPECTED_MESSAGES);
  });

  describe("with realistic participant names and captions", () => {
    const EVENT_PARTICIPANTS = [
      { id: "mapper", name: "Antigravity event mapper", role: "COMPONENT" },
      {
        id: "normalizer",
        name: "Provider event normalizer",
        role: "COMPONENT",
      },
      {
        id: "dispatcher",
        name: "Event dispatcher and run store",
        role: "DATABASE",
      },
    ];
    const EVENT_MESSAGES = [
      {
        id: "map",
        from: "mapper",
        to: "normalizer",
        label: "Maps the raw event",
      },
      {
        id: "deliver",
        from: "normalizer",
        to: "dispatcher",
        label: "Delivers the normalized event",
      },
      {
        id: "ack",
        from: "dispatcher",
        to: "normalizer",
        label: "Acknowledges receipt (illustrative)",
        reply: true,
      },
    ];
    const roleSection = (role: string) =>
      section("diagramElementMetadata", { role });

    const savedEventGraph = () => ({
      ...savedGraph([]),
      steps: EVENT_PARTICIPANTS.map(({ id, name, role }) =>
        item(id, name, "DIAGRAM_ELEMENT", [roleSection(role)]),
      ),
      edges: EVENT_MESSAGES.map((message, index) => ({
        ...savedGraph([]).edges[0]!,
        id: message.id,
        sourceNodeId: message.from,
        targetNodeId: message.to,
        actionLabel: message.label,
        messageOrder: index + 1,
        transitionRole: message.reply
          ? WorkflowTransitionRole.Return
          : undefined,
      })),
      layout: {
        nodes: EVENT_PARTICIPANTS.map(({ id }, index) => ({
          node: { kind: "persistedWorkItem" as const, workItemId: id },
          position: { x: index * 240, y: 0 },
        })),
      },
    });

    const eventPreview = (
      <WorkflowGraphSurface
        projection={{
          projectedRoot: {
            ...projectedRoot,
            identity: { refType: "temporary", tempId: "diagram" },
            sections: [{ key: "diagramMetadata", content: METADATA }],
          },
          children: EVENT_PARTICIPANTS.map(({ id, name, role }, index) => ({
            identity: { refType: "temporary", tempId: id },
            label: name,
            name,
            type: "DIAGRAM_ELEMENT",
            sections: [{ key: "diagramElementMetadata", content: { role } }],
            deleted: false,
            creationIndex: index,
          })),
          incidentRelationships: EVENT_MESSAGES.map((message, index) => ({
            identity: { refType: "temporary", tempId: message.id },
            label: message.label,
            source: { refType: "temporary", tempId: message.from },
            target: { refType: "temporary", tempId: message.to },
            edgeType: AgentEdgeType.Standard,
            category: AgentEdgeCategory.Flow,
            direction: AgentEdgeDirection.Forward,
            actionLabel: message.label,
            messageOrder: index + 1,
            ...(message.reply
              ? { transitionRole: WorkflowTransitionRole.Return }
              : {}),
            deleted: false,
          })),
          layoutSource: "authored",
          effectiveLayout: { nodes: [] },
        }}
        currentElements={[]}
        // What a Diagram CREATE review passes: everything added, drawn as authored.
        diffElements={{
          added: {
            children: EVENT_PARTICIPANTS.map(({ id }) => ({
              refType: "temporary" as const,
              tempId: id,
            })),
            relationships: EVENT_MESSAGES.map(({ id }) => ({
              refType: "temporary" as const,
              tempId: id,
            })),
          },
          changed: { children: [], relationships: [] },
          deleted: { children: [], relationships: [] },
        }}
        presentationState="authored"
        organizationId="org-1"
        projectId="project-1"
      />
    );

    const box = (element: HTMLElement) => {
      const style = getComputedStyle(element);
      return {
        top: parseFloat(style.top),
        left: parseFloat(style.left),
        width: parseFloat(style.width),
        height: parseFloat(style.height),
      };
    };

    const expectReadable = () => {
      const names = screen.getAllByTestId("sequence-participant-name");
      expect(names.map((name) => name.textContent)).toEqual(
        EVENT_PARTICIPANTS.map(({ name }) => name),
      );
      expect(
        screen
          .getAllByTestId("sequence-participant-role")
          .map((role) => role.textContent),
      ).toEqual(["Component", "Component", "Database"]);
      const captions = screen.getAllByTestId("sequence-message-caption");
      expect(captions.map((caption) => caption.textContent)).toEqual([
        "1Maps the raw event",
        "2Delivers the normalized event",
        "3Acknowledges receipt (illustrative)",
      ]);
      // Nothing is cut short: every name and caption wraps in full.
      for (const text of [...names, ...captions]) {
        expect(text).not.toHaveStyle({ textOverflow: "ellipsis" });
        expect(text).not.toHaveStyle({ whiteSpace: "nowrap" });
      }

      // Rows follow message order without overlapping.
      const rows = screen.getAllByTestId("sequence-message").map(box);
      rows.slice(1).forEach((row, index) => {
        const previous = rows[index]!;
        expect(row.top).toBeGreaterThanOrEqual(previous.top + previous.height);
      });

      // Each lifeline runs down the middle of its participant.
      const lifelines = screen.getAllByTestId("sequence-lifeline");
      screen.getAllByTestId("sequence-participant").forEach((head, index) => {
        const { left, width } = box(head);
        expect(Number(lifelines[index]!.getAttribute("x1"))).toBe(
          left + width / 2,
        );
      });

      expect(
        screen
          .getAllByTestId("sequence-message-arrow")
          .map((arrow) => arrow.getAttribute("stroke-dasharray")),
      ).toEqual([null, null, "6 4"]);
    };

    it("shows every name and caption in full in the saved Diagram", () => {
      render(
        inLightTheme(<WorkflowGraphSurface graphData={savedEventGraph()} />),
      );
      expectReadable();
    });

    it("shows every name and caption in full in a new Diagram's review preview", () => {
      render(inLightTheme(eventPreview));
      expectReadable();

      // Everything in a new Diagram is new, so nothing is called out as such.
      const marked = [
        ...screen.getAllByTestId("sequence-participant"),
        ...screen.getAllByTestId("sequence-message"),
      ].filter((element) => element.dataset.highlighted === "true");
      expect(marked).toEqual([]);
    });
  });

  it("shows nested and overlapping groups by label instead of a band", () => {
    const outer: DiagramGroup = { ...REPORTING, id: "outer", label: "Outer" };
    const inner: DiagramGroup = {
      id: "inner",
      label: "Inner",
      meaning: "VISUAL_ASSOCIATION",
      parentGroupId: "outer",
      members: [{ kind: "persistedWorkItem", workItemId: "store" }],
    };
    const overlapping: DiagramGroup = {
      id: "edge",
      label: "Edge",
      meaning: "VISUAL_ASSOCIATION",
      members: [
        { kind: "persistedWorkItem", workItemId: "reviewer" },
        { kind: "persistedWorkItem", workItemId: "service" },
      ],
    };
    render(
      inLightTheme(
        <WorkflowGraphSurface
          graphData={savedGraph([outer, inner, overlapping])}
        />,
      ),
    );

    expect(screen.queryByTestId("sequence-group-band")).not.toBeInTheDocument();
    expect(
      screen
        .getAllByTestId("sequence-group-label")
        .map((label) => label.textContent),
    ).toEqual(["Outer", "Inner", "Edge"]);
  });

  it("reserves more height for group labels that wrap", () => {
    const heightWithLabel = (label: string) => {
      const outer: DiagramGroup = { ...REPORTING, id: "outer", label };
      const inner: DiagramGroup = {
        ...REPORTING,
        id: "inner",
        parentGroupId: "outer",
      };
      const { unmount } = render(
        inLightTheme(
          <WorkflowGraphSurface graphData={savedGraph([outer, inner])} />,
        ),
      );
      const { height } = getComputedStyle(
        screen.getByTestId("sequence-canvas"),
      );
      unmount();
      return parseFloat(height);
    };

    expect(heightWithLabel("Reporting boundary ".repeat(8))).toBeGreaterThan(
      heightWithLabel("Outer"),
    );
  });
});

describe("Sequence participants behave like other Diagram elements", () => {
  const withParticipantLinks = () => {
    const graph = savedGraph();
    return {
      ...graph,
      steps: graph.steps.map((step) =>
        step.id === "store"
          ? {
              ...step,
              sections: [
                section("diagramElementMetadata", {
                  role: "DIAGRAM_REFERENCE",
                  canonicalReference: {
                    entityType: "TASK",
                    entityId: "payments-diagram",
                  },
                }),
              ],
            }
          : step,
      ),
      edges: [
        ...graph.edges,
        {
          ...graph.edges[0]!,
          id: "service-contract",
          sourceNodeId: "service",
          targetNodeId: "access-contract",
          targetEntityType: AgentEdgeEndpointEntityType.Task,
          targetNodeName: "Report access contract",
          targetNodeType: "CONTRACT",
          category: AgentEdgeCategory.Reference,
          type: AgentEdgeType.RelatedTo,
          actionLabel: undefined,
          messageOrder: undefined,
        },
      ],
    };
  };

  it("opens the element page, shows linked items and leads to a linked Diagram", () => {
    render(
      inLightTheme(<WorkflowGraphSurface graphData={withParticipantLinks()} />),
    );

    const names = screen.getAllByTestId("sequence-participant-name");
    expect(names.map((name) => name.getAttribute("href"))).toEqual([
      expect.stringContaining("/reviewer"),
      expect.stringContaining("/service"),
      expect.stringContaining("/store"),
    ]);

    const service = screen
      .getAllByTestId("sequence-participant")
      .find((node) => node.dataset.participantId === "service")!;
    const link = within(service).getByTestId("diagram-element-direct-link");
    expect(link).toHaveAttribute("data-target-entity-id", "access-contract");
    expect(link).toHaveAccessibleName(
      "Preview Report access contract; Related to",
    );

    const open = screen.getByTestId("sequence-participant-open-diagram");
    expect(open.getAttribute("href")).toContain("/payments-diagram");
    expect(
      screen.getAllByTestId("sequence-participant-open-diagram"),
    ).toHaveLength(1);
  });

  it("offers no page to open where links are disabled", () => {
    render(
      inLightTheme(
        <WorkflowGraphSurface
          graphData={withParticipantLinks()}
          disableLinks
        />,
      ),
    );

    for (const name of screen.getAllByTestId("sequence-participant-name")) {
      expect(name).not.toHaveAttribute("href");
    }
    expect(
      screen.queryByTestId("sequence-participant-open-diagram"),
    ).not.toBeInTheDocument();
  });
});

describe("Sequence Diagram miniatures", () => {
  beforeEach(() => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(320);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("draws close-ups and thumbnails with the lifeline presentation", () => {
    render(
      inLightTheme(
        <>
          <DiagramCloseup
            graphData={savedGraph()}
            highlightedStepIds={["service"]}
          />
          <SequenceThumbnail graphData={savedGraph()} height={160} />
        </>,
      ),
    );

    const closeup = screen.getByTestId("diagram-closeup");
    expect(
      within(closeup)
        .getAllByTestId("sequence-message")
        .map((message) => message.textContent),
    ).toEqual(EXPECTED_MESSAGES);
    expect(
      within(closeup)
        .getAllByTestId("sequence-participant")
        .find((participant) => participant.dataset.participantId === "service"),
    ).toHaveAttribute("data-highlighted", "true");
    expect(
      within(screen.getByTestId("sequence-thumbnail")).getAllByTestId(
        "sequence-participant",
      ),
    ).toHaveLength(3);
  });
});

const draftRef = { current: null as UseWorkItemGraphDraftReturn | null };

const EditorHarness = ({
  input = editorInput,
  savedElements = savedGraph().steps,
}: {
  input?: typeof editorInput;
  savedElements?: ReturnType<typeof savedGraph>["steps"];
}) => {
  const draft = useWorkItemGraphDraft(input);
  draftRef.current = draft;
  return (
    <WorkItemGraphEditor
      draft={draft}
      childTypeDefinition={childTypeDefinition}
      organizationId="org-1"
      projectId="project-1"
      participation={null}
      savedElements={savedElements}
    />
  );
};

const messageOrderWrites = () =>
  draftRef.current!.operations.flatMap((operation) =>
    operation.op === "relationship.update" &&
    operation.ref.refType === "existing" &&
    operation.messageOrder !== undefined
      ? [[operation.ref.id, operation.messageOrder] as const]
      : [],
  );

const selectOption = (testId: string, option: string) => {
  fireEvent.mouseDown(within(screen.getByTestId(testId)).getByRole("combobox"));
  fireEvent.click(screen.getByRole("option", { name: option }));
};

describe("Sequence Diagram editor", () => {
  it("fixes the level at Overview for the Sequence kind", () => {
    render(inLightTheme(<EditorHarness />));

    expect(
      within(screen.getByTestId("diagram-kind-field")).getByRole("combobox"),
    ).toHaveTextContent("Sequence");
    expect(
      within(screen.getByTestId("diagram-level-field")).getByRole("combobox"),
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("moves Check access from third to second, keeping it selected and renumbering Read report", () => {
    render(inLightTheme(<EditorHarness />));

    fireEvent.click(
      screen.getByRole("button", {
        name: "3. Check access. Report service to itself",
      }),
    );
    selectOption("sequence-message-position", "2 of 5");

    const selected = screen
      .getAllByTestId("sequence-message")
      .find((message) => message.dataset.selected === "true");
    expect(selected).toHaveAttribute("data-message-id", "existing:access");
    expect(selected).toHaveAttribute("data-message-number", "2");
    expect(
      within(screen.getByTestId("sequence-message-position")).getByRole(
        "combobox",
      ),
    ).toHaveTextContent("2 of 5");
    expect(screen.getByTestId("sequence-move-feedback")).toHaveTextContent(
      "Moved from position 3 to 2.",
    );
    expect(messageTexts()).toEqual([
      "1Open report",
      "2Check access",
      "3Read report",
      "4Report data",
      "5Report preview",
    ]);
    // Only the two messages that changed position are written, by identity.
    expect(new Map(messageOrderWrites())).toEqual(
      new Map([
        ["access", 2],
        ["read", 3],
      ]),
    );
  });

  it("keeps a complete order when a message is added or removed", async () => {
    render(inLightTheme(<EditorHarness />));

    selectOption("sequence-add-message-from", "Report store");
    selectOption("sequence-add-message-to", "Report store");
    fireEvent.click(screen.getByTestId("sequence-add-message-submit"));
    fireEvent.change(
      screen.getByTestId("work-item-graph-relationship-action-label"),
      { target: { value: "Cache report" } },
    );
    fireEvent.click(screen.getByTestId("work-item-graph-relationship-commit"));

    expect(messageTexts()).toEqual([...EXPECTED_MESSAGES, "6Cache report"]);
    const created = draftRef.current!.operations.find(
      (operation) => operation.op === "relationship.create",
    );
    expect(created).toMatchObject({
      source: { refType: "existing", id: "store" },
      target: { refType: "existing", id: "store" },
      messageOrder: 6,
    });

    // The closing dialog hides the page until its transition ends.
    fireEvent.click(
      await screen.findByRole("button", {
        name: "2. Read report. Report service to Report store",
      }),
    );
    fireEvent.click(screen.getByTestId("work-item-graph-delete-relationship"));

    expect(messageTexts()).toEqual([
      "1Open report",
      "2Check access",
      "3Report data",
      "4Report preview",
      "5Cache report",
    ]);
    const projected = draftRef
      .current!.projected.incidentRelationships.filter(
        (relationship) => !relationship.deleted,
      )
      .map((relationship) => relationship.messageOrder)
      .sort();
    expect(projected).toEqual([1, 2, 3, 4, 5]);
  });

  it("reorders participants through the saved layout positions", () => {
    render(inLightTheme(<EditorHarness />));

    fireEvent.click(
      screen.getByRole("button", { name: "Move Report store left" }),
    );

    expect(participantNames()).toEqual([
      "Reviewer",
      "Report store",
      "Report service",
    ]);
    const layout = draftRef.current!.operations.find(
      (operation) => operation.op === "layout.replace",
    );
    expect(layout).toMatchObject({ sectionKey: "diagramLayout" });
  });
});

/**
 * Four participants whose ids, creation times and saved x disagree, so each
 * ordering rule shows: ids sort a, b, c, d; creation runs b, d, a, c.
 */
const CROWD = [
  { id: "a", name: "Gateway", createdAt: "2026-12-03T00:00:00.000Z" },
  { id: "b", name: "Browser", createdAt: "2026-12-01T00:00:00.000Z" },
  { id: "c", name: "Cache", createdAt: "2026-12-04T00:00:00.000Z" },
  { id: "d", name: "Database", createdAt: "2026-12-02T00:00:00.000Z" },
] as const;

const layoutValue = (positions: Readonly<Record<string, number>>) => ({
  schemaVersion: "work-item-graph-layout.v1",
  nodes: Object.entries(positions).map(([id, x]) => ({
    node: { kind: "persistedWorkItem" as const, workItemId: id },
    position: { x, y: 0 },
  })),
});

const crowdMessages = (
  messages: readonly { id: string; label: string; order: number }[],
) =>
  messages.map((message, index) => ({
    id: message.id,
    label: message.label,
    order: message.order,
    from: index % 2 === 0 ? "b" : "a",
    to: index % 2 === 0 ? "a" : "b",
  }));

const crowdGraph = (
  positions: Readonly<Record<string, number>>,
  messages = crowdMessages([{ id: "call", label: "Call", order: 1 }]),
) => {
  const base = savedGraph([]);
  return {
    ...base,
    steps: CROWD.map(({ id, name, createdAt }) => ({
      ...item(id, name, "DIAGRAM_ELEMENT"),
      createdAt,
    })),
    edges: messages.map((message) => ({
      ...base.edges[0]!,
      id: message.id,
      sourceNodeId: message.from,
      targetNodeId: message.to,
      actionLabel: message.label,
      messageOrder: message.order,
      transitionRole: undefined,
    })),
    layout: { nodes: layoutValue(positions).nodes },
  };
};

const crowdRoot = (
  positions: Readonly<Record<string, number>>,
): ProjectedWorkItem => ({
  ...projectedRoot,
  sections: [
    { key: "diagramMetadata", content: METADATA },
    ...(Object.keys(positions).length > 0
      ? [{ key: "diagramLayout", content: layoutValue(positions) }]
      : []),
  ],
});

// Listed by id, as projections list them; no creation time is carried.
const crowdChildren: ProjectedWorkItem[] = CROWD.map(({ id, name }) => ({
  identity: { refType: "existing", id },
  label: name,
  name,
  type: "DIAGRAM_ELEMENT",
  sections: [],
  deleted: false,
}));

const crowdRelationships = (
  messages = crowdMessages([{ id: "call", label: "Call", order: 1 }]),
): ProjectedWorkItemRelationship[] =>
  messages.map((message) => ({
    ...projectedRelationships[0]!,
    identity: { refType: "existing", id: message.id },
    label: message.label,
    source: { refType: "existing", id: message.from },
    target: { refType: "existing", id: message.to },
    actionLabel: message.label,
    messageOrder: message.order,
  }));

const crowdEditorInput = (
  positions: Readonly<Record<string, number>>,
  messages?: Parameters<typeof crowdRelationships>[0],
) => ({
  ...editorInput,
  root: crowdRoot(positions),
  children: crowdChildren,
  incidentRelationships: crowdRelationships(messages),
});

describe("Sequence participant order with a partial or empty layout", () => {
  it.each([
    {
      layout: "partial",
      positions: { b: 240, a: 0 },
      saved: ["Gateway", "Browser", "Database", "Cache"],
    },
    {
      layout: "empty",
      positions: {},
      saved: ["Browser", "Database", "Gateway", "Cache"],
    },
  ])(
    "orders the $layout layout the same in the saved, projected and draft views",
    ({ positions, saved }) => {
      const savedView = render(
        inLightTheme(
          <WorkflowGraphSurface graphData={crowdGraph(positions)} />,
        ),
      );
      expect(participantNames()).toEqual(saved);
      savedView.unmount();

      // A proposal adding two participants, listed out of creation order, with
      // a computed layout the generic graph would fall back to.
      const created = (
        tempId: string,
        name: string,
        creationIndex: number,
      ) => ({
        identity: { refType: "temporary" as const, tempId },
        label: name,
        name,
        type: "DIAGRAM_ELEMENT",
        sections: [],
        creationIndex,
        deleted: false,
      });
      const children = [
        ...crowdChildren,
        created("late", "Queue", 9),
        created("early", "Worker", 4),
      ];
      const projectedView = render(
        inLightTheme(
          <WorkflowGraphSurface
            projection={{
              projectedRoot: crowdRoot(positions),
              children,
              incidentRelationships: crowdRelationships(),
              layoutSource: "canonical",
              effectiveLayout: {
                nodes: children.map((child, index) => ({
                  node: child.identity,
                  position: { x: (children.length - index) * 100, y: 0 },
                })),
              },
            }}
            currentElements={crowdGraph(positions).steps}
            organizationId="org-1"
            projectId="project-1"
          />,
        ),
      );
      expect(participantNames()).toEqual([...saved, "Worker", "Queue"]);
      projectedView.unmount();

      render(
        inLightTheme(
          <EditorHarness
            input={crowdEditorInput(positions)}
            savedElements={crowdGraph(positions).steps}
          />,
        ),
      );
      expect(participantNames()).toEqual(saved);

      act(() => {
        draftRef.current!.create({ name: "Queue" });
        draftRef.current!.create({ name: "Worker" });
      });
      expect(participantNames()).toEqual([...saved, "Queue", "Worker"]);
    },
  );
});

describe("Sequence message numbers", () => {
  const SPARSE = crowdMessages([
    { id: "request", label: "Request", order: 2 },
    { id: "respond", label: "Respond", order: 4 },
  ]);
  const positions = { b: 0, a: 240 };

  it("draws the stored positions 2 and 4 in saved and projected views", () => {
    const savedView = render(
      inLightTheme(
        <WorkflowGraphSurface graphData={crowdGraph(positions, SPARSE)} />,
      ),
    );
    expect(messageTexts()).toEqual(["2Request", "4Respond"]);
    expect(
      screen.getByRole("listitem", { name: "4. Respond. Gateway to Browser" }),
    ).toBeInTheDocument();
    savedView.unmount();

    render(
      inLightTheme(
        <WorkflowGraphSurface
          projection={{
            projectedRoot: crowdRoot(positions),
            children: crowdChildren,
            incidentRelationships: crowdRelationships(SPARSE),
            layoutSource: "canonical",
            effectiveLayout: { nodes: [] },
          }}
          currentElements={crowdGraph(positions, SPARSE).steps}
          organizationId="org-1"
          projectId="project-1"
        />,
      ),
    );
    expect(messageTexts()).toEqual(["2Request", "4Respond"]);
  });

  it("draws stored numbers in the editor while the position control and moves use the rank", () => {
    render(
      inLightTheme(
        <EditorHarness
          input={crowdEditorInput(positions, SPARSE)}
          savedElements={crowdGraph(positions, SPARSE).steps}
        />,
      ),
    );
    expect(messageTexts()).toEqual(["2Request", "4Respond"]);

    fireEvent.click(
      screen.getByRole("button", { name: "4. Respond. Gateway to Browser" }),
    );
    expect(
      within(screen.getByTestId("sequence-message-position")).getByRole(
        "combobox",
      ),
    ).toHaveTextContent("2 of 2");

    selectOption("sequence-message-position", "1 of 2");

    expect(screen.getByTestId("sequence-move-feedback")).toHaveTextContent(
      "Moved from position 2 to 1.",
    );
    // Moving normalizes the order to ranks 1..N; Request already stores 2.
    expect(messageTexts()).toEqual(["1Respond", "2Request"]);
    expect(new Map(messageOrderWrites())).toEqual(new Map([["respond", 1]]));
  });
});

describe("Sequence message details", () => {
  it("shows label and transition role edits on the selected message in the live preview", () => {
    render(inLightTheme(<EditorHarness />));

    fireEvent.click(
      screen.getByRole("button", {
        name: "2. Read report. Report service to Report store",
      }),
    );
    const label = within(
      screen.getByTestId("sequence-message-label"),
    ).getByRole("textbox");
    fireEvent.change(label, { target: { value: "Fetch report" } });
    fireEvent.keyDown(label, { key: "Enter" });

    expect(messageTexts()[1]).toBe("2Fetch report");

    selectOption("sequence-message-role", "Reply (return)");

    const message = screen
      .getAllByTestId("sequence-message")
      .find((candidate) => candidate.dataset.messageId === "existing:read");
    expect(message).toHaveAttribute("data-reply", "true");
    expect(message).toHaveAttribute(
      "aria-label",
      "2. Fetch report. Report service to Report store. Reply",
    );
    expect(
      screen
        .getAllByTestId("sequence-message-arrow")
        .map((arrow) => arrow.getAttribute("stroke-dasharray")),
    ).toEqual([null, "6 4", null, "6 4", "6 4"]);
  });
});

describe("Sequence previews that read the saved Diagram for creation order", () => {
  // Saved Gateway and Browser are placed; Cache and Database are not, and the
  // projection lists them by id (Cache first) although Database was created
  // first.
  const positions = { b: 240, a: 0 };
  const SAVED_ORDER = ["Gateway", "Browser", "Database", "Cache"];

  beforeEach(() => {
    globalThis.mswServer.use(
      ...workItemHandlers([
        {
          ...item("diagram", "Open a report", "DIAGRAM"),
          createdAt: "2026-11-30T00:00:00.000Z",
        },
        ...CROWD.map(({ id, name, createdAt }) => ({
          ...item(id, name, "DIAGRAM_ELEMENT"),
          parentTaskId: "diagram",
          createdAt,
        })),
      ]),
    );
  });

  /** Fails the saved Diagram read until `recover` is called. */
  const failSavedDiagramRead = () => {
    const state = { failing: true };
    globalThis.mswServer.use(
      http.post("*/graphql", async ({ request }) => {
        const { operationName } = (await request.clone().json()) as {
          operationName: string;
        };
        if (operationName !== "GetWorkItemGraph" || !state.failing) {
          return undefined;
        }
        return HttpResponse.json(
          { errors: [{ message: "Saved Diagram read failed" }] },
          { status: 500 },
        );
      }),
    );
    return { recover: () => (state.failing = false) };
  };

  const crowdProjection = (root: ProjectedWorkItem = crowdRoot(positions)) => ({
    projectedRoot: root,
    children: crowdChildren,
    incidentRelationships: crowdRelationships(),
    layoutSource: "canonical" as const,
    effectiveLayout: { nodes: [] },
  });

  it("shows an unavailable state with a retry when the read fails, without blocking other Diagrams, and recovers the saved order", async () => {
    const read = failSavedDiagramRead();
    render(
      inLightTheme(
        <>
          <WorkflowGraphSurface
            mode="view"
            projection={crowdProjection()}
            organizationId="org-1"
            projectId="project-1"
            participation={null}
          />
          {/* Every saved participant placed: order needs no creation time. */}
          <WorkflowGraphSurface
            mode="view"
            projection={crowdProjection(
              crowdRoot({ a: 0, b: 240, c: 480, d: 720 }),
            )}
            organizationId="org-1"
            projectId="project-1"
            participation={null}
          />
        </>,
      ),
    );

    expect(
      await screen.findByTestId("sequence-diagram-unavailable"),
    ).toBeInTheDocument();
    // Only the second Diagram is drawn; the failed one shows no guessed order.
    expect(participantNames()).toEqual([
      "Gateway",
      "Browser",
      "Cache",
      "Database",
    ]);

    read.recover();
    fireEvent.click(screen.getByTestId("sequence-diagram-retry"));

    await waitFor(() =>
      expect(
        screen.queryByTestId("sequence-diagram-unavailable"),
      ).not.toBeInTheDocument(),
    );
    expect(participantNames()).toEqual([
      ...SAVED_ORDER,
      "Gateway",
      "Browser",
      "Cache",
      "Database",
    ]);
  });

  it("keeps the merge-conflict draft while the read is unavailable and resumes it after a retry", async () => {
    const read = failSavedDiagramRead();
    const onChange = vi.fn();
    render(
      inLightTheme(
        <ManualGraphResolutionEditor
          graph={{
            valid: true,
            ...crowdProjection({
              ...crowdRoot(positions),
              sections: [
                {
                  key: "diagramMetadata",
                  content: { kind: "GENERAL", level: "OVERVIEW" },
                },
                ...crowdRoot(positions).sections.filter(
                  ({ key }) => key !== "diagramMetadata",
                ),
              ],
            }),
            identityLabels: {},
            issues: [],
            warnings: [],
          }}
          definition={editorInput.typeDefinition}
          childDefinition={childTypeDefinition}
          organizationId="org-1"
          projectId="project-1"
          disabled={false}
          onChange={onChange}
        />,
      ),
    );

    // The edit that makes the order depend on creation times.
    selectOption("diagram-kind-field", "Sequence");

    expect(
      await screen.findByTestId("sequence-diagram-unavailable"),
    ).toBeInTheDocument();
    const lastResolution = () =>
      onChange.mock.calls.at(-1)![0] as { projectedRoot: ProjectedWorkItem };
    expect(
      lastResolution().projectedRoot.sections.find(
        ({ key }) => key === "diagramMetadata",
      )?.content,
    ).toMatchObject({ kind: "SEQUENCE" });

    read.recover();
    fireEvent.click(screen.getByTestId("sequence-diagram-retry"));

    await screen.findAllByTestId("sequence-participant");
    expect(participantNames()).toEqual(SAVED_ORDER);
    expect(
      within(screen.getByTestId("diagram-kind-field")).getByRole("combobox"),
    ).toHaveTextContent("Sequence");
  });

  it("orders unpositioned saved participants by creation in a proposal-group or future-graph preview", async () => {
    render(
      inLightTheme(
        <WorkflowGraphSurface
          mode="view"
          projection={{
            projectedRoot: crowdRoot(positions),
            children: crowdChildren,
            incidentRelationships: crowdRelationships(),
            layoutSource: "canonical",
            effectiveLayout: { nodes: [] },
          }}
          organizationId="org-1"
          projectId="project-1"
          participation={null}
        />,
      ),
    );

    expect(screen.getByTestId("sequence-diagram-loading")).toBeInTheDocument();
    await screen.findAllByTestId("sequence-participant");
    expect(participantNames()).toEqual(SAVED_ORDER);
  });

  it("orders unpositioned saved participants by creation in the merge-conflict editor", async () => {
    render(
      inLightTheme(
        <ManualGraphResolutionEditor
          graph={{
            valid: true,
            projectedRoot: crowdRoot(positions),
            children: crowdChildren,
            incidentRelationships: crowdRelationships(),
            identityLabels: {},
            issues: [],
            warnings: [],
          }}
          definition={editorInput.typeDefinition}
          childDefinition={childTypeDefinition}
          organizationId="org-1"
          projectId="project-1"
          disabled={false}
          onChange={vi.fn()}
        />,
      ),
    );

    await screen.findAllByTestId("sequence-participant");
    expect(participantNames()).toEqual(SAVED_ORDER);
  });

  it("keeps create-operation order for a Diagram the change set creates", () => {
    const created = (tempId: string, name: string, creationIndex: number) => ({
      identity: { refType: "temporary" as const, tempId },
      label: name,
      name,
      type: "DIAGRAM_ELEMENT",
      sections: [],
      creationIndex,
      deleted: false,
    });
    render(
      inLightTheme(
        <WorkflowGraphSurface
          mode="view"
          projection={{
            projectedRoot: {
              ...crowdRoot({}),
              identity: { refType: "temporary", tempId: "new-diagram" },
            },
            children: [
              created("cache", "Cache", 6),
              created("browser", "Browser", 2),
              created("database", "Database", 4),
            ],
            incidentRelationships: [],
            layoutSource: "canonical",
            effectiveLayout: { nodes: [] },
          }}
          organizationId="org-1"
          projectId="project-1"
          participation={null}
        />,
      ),
    );

    expect(participantNames()).toEqual(["Browser", "Database", "Cache"]);
  });
});

describe("Sequence group colors", () => {
  it("draws an authored color and distinct stable defaults on bands and label-only groups with solid fills", () => {
    // Reporting is authored purple and drawn as a band. Entry and its nested
    // Entry detail take defaults and, being nested, are shown by label only.
    const groups: DiagramGroup[] = [
      { ...REPORTING, color: "purple" },
      {
        id: "entry",
        label: "Entry",
        meaning: "VISUAL_ASSOCIATION",
        members: [{ kind: "persistedWorkItem", workItemId: "reviewer" }],
      },
      {
        id: "entry-detail",
        label: "Entry detail",
        meaning: "VISUAL_ASSOCIATION",
        parentGroupId: "entry",
        members: [{ kind: "persistedWorkItem", workItemId: "reviewer" }],
      },
    ];
    render(
      inLightTheme(<WorkflowGraphSurface graphData={savedGraph(groups)} />),
    );

    const band = screen.getByTestId("sequence-group-band");
    expect(band).toHaveTextContent("Reporting");
    expect(band).toHaveAttribute("data-group-color", "purple");
    expect(band).toHaveStyle({
      borderBottomColor: createHeyTheme("light").palette.diagramGroups.purple,
    });

    const labels = screen.getAllByTestId("sequence-group-label");
    expect(
      labels.map((label) => [label.textContent, label.dataset.groupColor]),
    ).toEqual([
      ["Entry", "blue"],
      ["Entry detail", "green"],
    ]);
    expect(labels[0]).toHaveStyle({ backgroundColor: blue[50] });
    expect(labels[1]).toHaveStyle({ backgroundColor: green[50] });
  });
});

describe("Sequence viewport controls", () => {
  const INLINE = "workflow-inline-diagram";
  const FULLSCREEN = "workflow-fullscreen-diagram";
  /** A window narrower than the report example, so fitting shrinks it. */
  const WINDOW = { width: 320, height: 260 };
  let resizeNotifiers: Array<() => void> = [];

  beforeEach(() => {
    resizeNotifiers = [];
    for (const [property, axis] of [
      ["offsetWidth", "width"],
      ["offsetHeight", "height"],
    ] as const) {
      vi.spyOn(HTMLElement.prototype, property, "get").mockImplementation(
        function (this: HTMLElement) {
          if (this.classList.contains("react-flow")) {
            return WINDOW[axis];
          }
          if (this.classList.contains("react-flow__node")) {
            return parseFloat(this.style[axis]) || 0;
          }
          return 0;
        },
      );
    }
    for (const [property, axis] of [
      ["clientWidth", "width"],
      ["clientHeight", "height"],
    ] as const) {
      vi.spyOn(Element.prototype, property, "get").mockImplementation(function (
        this: Element,
      ) {
        return this.getAttribute("data-testid")?.endsWith("-window")
          ? WINDOW[axis]
          : 0;
      });
    }
    vi.stubGlobal(
      "ResizeObserver",
      class implements ResizeObserver {
        private targets = new Set<Element>();
        private notify: () => void;
        constructor(callback: ResizeObserverCallback) {
          this.notify = () =>
            callback(
              [...this.targets].map(
                (target) => ({ target }) as ResizeObserverEntry,
              ),
              this,
            );
          resizeNotifiers.push(this.notify);
        }
        observe(target: Element) {
          this.targets.add(target);
          queueMicrotask(() => this.notify());
        }
        unobserve(target: Element) {
          this.targets.delete(target);
        }
        disconnect() {
          this.targets.clear();
        }
      },
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const settle = () =>
    act(async () => {
      resizeNotifiers.forEach((notify) => notify());
      await new Promise((resolve) => setTimeout(resolve, 220));
    });

  const transformOf = (prefix: string) =>
    screen
      .getByTestId(`${prefix}-viewport`)
      .querySelector<HTMLElement>(".react-flow__viewport")!.style.transform;
  const zoomOf = (prefix: string) =>
    Number(transformOf(prefix).match(/scale\(([^)]+)\)/)![1]);

  /** False when the Diagram took the wheel instead of letting it scroll. */
  const wheelUp = (prefix: string) =>
    fireEvent.wheel(
      screen
        .getByTestId(`${prefix}-viewport`)
        .querySelector(".react-flow__pane")!,
      { deltaY: -100 },
    );

  /** Reset-to-fit shrinks the drawing; zooming moves away and fit returns. */
  const expectZoomAndFit = async (prefix: string) => {
    fireEvent.click(screen.getByTestId(`${prefix}-fit-to-view`));
    await settle();
    const fitted = zoomOf(prefix);
    expect(fitted).toBeLessThan(1);

    fireEvent.click(screen.getByTestId(`${prefix}-zoom-in`));
    await settle();
    expect(zoomOf(prefix)).toBeGreaterThan(fitted);

    fireEvent.click(screen.getByTestId(`${prefix}-zoom-out`));
    await settle();
    fireEvent.click(screen.getByTestId(`${prefix}-zoom-out`));
    await settle();
    expect(zoomOf(prefix)).toBeLessThan(fitted);

    fireEvent.click(screen.getByTestId(`${prefix}-fit-to-view`));
    await settle();
    expect(zoomOf(prefix)).toBeCloseTo(fitted);
  };

  /** The report example with enough extra calls to outgrow the height limit. */
  const tallGraph = () => {
    const graph = savedGraph();
    const [call] = graph.edges;
    return {
      ...graph,
      edges: [
        ...graph.edges,
        ...Array.from({ length: 30 }, (_, index) => ({
          ...call!,
          id: `extra-${index}`,
          sourceNodeId: "service",
          targetNodeId: "store",
          actionLabel: `Read page ${index + 1}`,
          messageOrder: MESSAGES.length + index + 1,
        })),
      ],
    };
  };

  it("opens an oversized inline Sequence at natural size from its top-left, with reset-to-fit", async () => {
    render(
      inLightTheme(
        <WorkflowGraphSurface graphData={tallGraph()} allowFullscreen />,
      ),
    );
    await settle();

    const inlineWindow = screen.getByTestId(`${INLINE}-window`);
    const canvas = getComputedStyle(screen.getByTestId(`${INLINE}-canvas`));
    // Wider than the window and taller than the height limit.
    expect(parseFloat(canvas.minWidth)).toBeGreaterThan(WINDOW.width);
    expect(parseFloat(canvas.height)).toBeGreaterThan(760);
    expect(getComputedStyle(inlineWindow).height).toBe("760px");
    // Natural size, with the drawing's top-left at the usual margin.
    expect(
      transformOf(INLINE)
        .match(/-?\d+(\.\d+)?/g)!
        .map(Number),
    ).toEqual([24, 24, 1]);
    expect(
      screen.queryByTestId(`${INLINE}-size-controls`),
    ).not.toBeInTheDocument();

    await expectZoomAndFit(INLINE);
  });

  it("opens fullscreen fitted to the view", async () => {
    render(
      inLightTheme(
        <WorkflowGraphSurface graphData={savedGraph()} allowFullscreen />,
      ),
    );
    await settle();
    expect(zoomOf(INLINE)).toBe(1);
    // Inline, the wheel is left to scrolling.
    expect(wheelUp(INLINE)).toBe(true);
    await settle();
    expect(zoomOf(INLINE)).toBe(1);

    fireEvent.click(screen.getByTestId(`${INLINE}-open-fullscreen`));
    const dialog = await screen.findByRole("dialog");
    await settle();

    expect(zoomOf(FULLSCREEN)).toBeLessThan(1);
    expect(
      within(dialog).getByTestId("workflow-fullscreen-dialog-title-link"),
    ).toHaveTextContent("Open a report");
    expect(
      within(dialog)
        .getAllByTestId("sequence-message")
        .map((message) => message.textContent),
    ).toEqual(EXPECTED_MESSAGES);
    expect(
      within(dialog).queryByTestId(`${FULLSCREEN}-open-fullscreen`),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).queryByTestId(`${FULLSCREEN}-size-controls`),
    ).not.toBeInTheDocument();
    await expectZoomAndFit(FULLSCREEN);
    const fitted = zoomOf(FULLSCREEN);
    expect(wheelUp(FULLSCREEN)).toBe(false);
    await settle();
    expect(zoomOf(FULLSCREEN)).toBeGreaterThan(fitted);

    fireEvent.click(screen.getByTestId("workflow-fullscreen-dialog-close"));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("offers no fullscreen where the surface does not allow it", async () => {
    render(inLightTheme(<WorkflowGraphSurface graphData={savedGraph()} />));
    await settle();

    expect(screen.getByTestId(`${INLINE}-zoom-in`)).toBeEnabled();
    expect(
      screen.queryByTestId(`${INLINE}-open-fullscreen`),
    ).not.toBeInTheDocument();
  });

  it("selects messages in the editor preview when zoomed and in fullscreen, without Flow arrangement controls", async () => {
    render(inLightTheme(<EditorHarness />));
    await settle();

    expect(
      screen.queryByTestId("work-item-graph-reflow"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId(`${INLINE}-size-controls`),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId(`${INLINE}-zoom-in`));
    await settle();
    fireEvent.click(
      screen.getByRole("button", {
        name: "3. Check access. Report service to itself",
      }),
    );
    expect(
      within(screen.getByTestId("sequence-message-position")).getByRole(
        "combobox",
      ),
    ).toHaveTextContent("3 of 5");

    fireEvent.click(screen.getByTestId(`${INLINE}-open-fullscreen`));
    const dialog = await screen.findByRole("dialog");
    await settle();
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "2. Read report. Report service to Report store",
      }),
    );

    const selected = within(dialog)
      .getAllByTestId("sequence-message")
      .find((message) => message.dataset.selected === "true");
    expect(selected).toHaveAttribute("data-message-id", "existing:read");
  });
});
