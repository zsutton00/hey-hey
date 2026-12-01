import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import {
  AgentEdgeCategory,
  AgentEdgeDirection,
  AgentEdgeType,
  TaskSource,
  WorkStatus,
  type AgentEdgeResponseDto,
  type ProjectedWorkItem,
  type TaskResponseDto,
  type WorkItemChangeSetIdentity,
} from "../../../api";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import { ProjectContext } from "../../../contexts";
import {
  WorkflowGraphSurface,
  type WorkItemGraphProjectionData,
} from "../WorkflowMentionInlineRenderer";
import {
  SAVED_POSITION_SCALE,
  type SavedPositionSizeMode,
} from "../workflowGraphSavedPositions";

const SIZES: SavedPositionSizeMode[] = ["small", "medium", "large"];

/** Approved block sizes at medium, per C4 level. */
const MEDIUM_BLOCK = {
  CONTAINER: { width: 224, height: 150 },
  COMPONENT: { width: 168, height: 108 },
  CODE: { width: 158, height: 92 },
} as const;

const wrapperFor =
  (mode: "light" | "dark"): React.FC<{ children: React.ReactNode }> =>
  ({ children }) => (
    <MemoryRouter>
      <ThemeProvider theme={createHeyTheme(mode)}>
        <ProjectContext.Provider
          value={{
            organizationId: "org-1",
            projectId: "project-1",
            navigate: vi.fn(),
          }}
        >
          {children}
        </ProjectContext.Provider>
      </ThemeProvider>
    </MemoryRouter>
  );

const wrapper = wrapperFor("light");

const mockFlowMeasurements = () => {
  const width = vi
    .spyOn(HTMLElement.prototype, "offsetWidth", "get")
    .mockReturnValue(224);
  const height = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockReturnValue(150);
  const clientWidth = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockReturnValue(1200);
  const clientHeight = vi
    .spyOn(HTMLElement.prototype, "clientHeight", "get")
    .mockReturnValue(700);
  const observers: Array<() => void> = [];
  vi.stubGlobal(
    "ResizeObserver",
    class implements ResizeObserver {
      private targets = new Set<Element>();
      private notify: () => void;
      constructor(callback: ResizeObserverCallback) {
        this.notify = () =>
          callback(
            [...this.targets].map((target) => ({
              target,
              contentRect: target.getBoundingClientRect(),
              borderBoxSize: [],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            })),
            this,
          );
        observers.push(this.notify);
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
  onTestFinished(() => {
    width.mockRestore();
    height.mockRestore();
    clientWidth.mockRestore();
    clientHeight.mockRestore();
    vi.unstubAllGlobals();
  });
  return () => act(() => observers.forEach((notify) => notify()));
};

const section = (key: string, content: unknown) => ({
  id: key,
  key,
  order: 0,
  materializedMarkdown: JSON.stringify(content),
  crdtSnapshotSeq: null,
});

const makeItem = (
  id: string,
  type: string,
  sections: TaskResponseDto["sections"],
  parentTaskId?: string,
): TaskResponseDto => ({
  id,
  name: `Item ${id}`,
  type,
  parentTaskId,
  sections,
  organizationId: "org-1",
  projectId: "project-1",
  status: WorkStatus.Backlog,
  source: TaskSource.System,
});

const flowEdge = (
  id: string,
  source: string,
  target: string,
): AgentEdgeResponseDto => ({
  id,
  sourceNodeId: source,
  targetNodeId: target,
  type: AgentEdgeType.Standard,
  category: AgentEdgeCategory.Flow,
  direction: AgentEdgeDirection.Forward,
  reasoning: "",
  createdAt: "2026-11-28T00:00:00.000Z",
  updatedAt: "2026-11-28T00:00:00.000Z",
});

/**
 * Packed for the default 140x140 card: "a" and "b" touch side by side, "c"
 * touches "a" from below. Larger blocks drawn at these coordinates would
 * overlap.
 */
const PACKED = {
  a: { x: 0, y: 0 },
  b: { x: 140, y: 0 },
  c: { x: 0, y: 140 },
};

const diagram = (
  kind: "ARCHITECTURE" | "PROCESS",
  level: "CONTAINER" | "COMPONENT" | "CODE" | "OVERVIEW",
  role: string,
) => {
  const workflow = makeItem("diagram", "DIAGRAM", [
    section("diagramMetadata", { kind, level }),
  ]);
  return {
    workflow,
    steps: Object.keys(PACKED).map((id) =>
      makeItem(
        id,
        "DIAGRAM_ELEMENT",
        [section("diagramElementMetadata", { role })],
        workflow.id,
      ),
    ),
    edges: [flowEdge("e1", "a", "b"), flowEdge("e2", "a", "c")],
    participation: null,
    layout: {
      nodes: Object.entries(PACKED).map(([id, position]) => ({
        node: { kind: "persistedWorkItem" as const, workItemId: id },
        position,
      })),
    },
  };
};

const nodeElement = (id: string) =>
  document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`);

const nodePosition = (id: string) => {
  const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(
    nodeElement(id)?.style.transform ?? "",
  );
  return match ? { x: Number(match[1]), y: Number(match[2]) } : undefined;
};

const cardFrame = (id: string) =>
  nodeElement(id)!.querySelector<HTMLElement>(
    "[data-testid='workflow-inline-step-frame']",
  )!;

const cardSize = (id: string) => {
  const style = getComputedStyle(cardFrame(id));
  return { width: parseFloat(style.width), height: parseFloat(style.height) };
};

const cardRect = (id: string) => ({ ...nodePosition(id)!, ...cardSize(id) });

const overlaps = (
  left: ReturnType<typeof cardRect>,
  right: ReturnType<typeof cardRect>,
) =>
  left.x < right.x + right.width &&
  right.x < left.x + left.width &&
  left.y < right.y + right.height &&
  right.y < left.y + left.height;

const renderDiagram = async (
  data: ReturnType<typeof diagram>,
  mode: "light" | "dark" = "light",
) => {
  const measure = mockFlowMeasurements();
  render(<WorkflowGraphSurface graphData={data} disableLinks />, {
    wrapper: wrapperFor(mode),
  });
  measure();
  await waitFor(() => expect(nodePosition("c")).toBeDefined());
  return measure;
};

describe("Architecture Diagram block sizes", () => {
  it("draws Container blocks at the top tier and keeps a packed layout from overlapping at every size", async () => {
    const measure = await renderDiagram(
      diagram("ARCHITECTURE", "CONTAINER", "CONTAINER"),
    );

    for (const size of SIZES) {
      fireEvent.click(
        screen.getByTestId(`workflow-inline-diagram-size-${size}`),
      );
      measure();
      const scale = SAVED_POSITION_SCALE[size];
      await waitFor(() =>
        expect(cardSize("a")).toEqual({
          width: Math.round(MEDIUM_BLOCK.CONTAINER.width * scale),
          height: Math.round(MEDIUM_BLOCK.CONTAINER.height * scale),
        }),
      );
      expect(cardFrame("a").dataset.diagramPresentation).toBe("architecture");

      const [a, b, c] = ["a", "b", "c"].map(cardRect);
      expect(overlaps(a!, b!)).toBe(false);
      expect(overlaps(a!, c!)).toBe(false);
      expect(overlaps(b!, c!)).toBe(false);
    }
  });

  it("steps block size down at Component and Code, and sets Code names in monospace", async () => {
    await renderDiagram(diagram("ARCHITECTURE", "COMPONENT", "COMPONENT"));
    expect(cardSize("a")).toEqual(MEDIUM_BLOCK.COMPONENT);
    document.body.innerHTML = "";

    await renderDiagram(diagram("ARCHITECTURE", "CODE", "CODE"));
    expect(cardSize("a")).toEqual(MEDIUM_BLOCK.CODE);
    const title = nodeElement("a")!.querySelector<HTMLElement>(
      "[data-testid='workflow-inline-step-title']",
    )!;
    expect(getComputedStyle(title).fontFamily).toMatch(/monospace/);
  });

  it("lists only the roles present in the legend", async () => {
    const data = diagram("ARCHITECTURE", "CONTAINER", "CONTAINER");
    data.steps[2]!.sections = [
      section("diagramElementMetadata", { role: "DATABASE" }),
    ];
    await renderDiagram(data);

    const legendRoles = screen
      .getAllByTestId("diagram-legend-role")
      .map((entry) => entry.dataset.roleKey);
    expect(legendRoles).toEqual(["CONTAINER", "DATABASE"]);
  });

  it("edges a dark-theme block in its own color and shows no connector stub", async () => {
    await renderDiagram(
      diagram("ARCHITECTURE", "CONTAINER", "CONTAINER"),
      "dark",
    );

    const card = nodeElement("a")!.querySelector<HTMLElement>(
      "[data-testid='workflow-inline-step']",
    )!;
    const cardStyle = getComputedStyle(card);
    expect(cardStyle.borderTopColor).toBe(cardStyle.backgroundColor);

    const sourceHandle = nodeElement("a")!.querySelector<HTMLElement>(
      ".react-flow__handle.source",
    )!;
    expect(sourceHandle.style.opacity).toBe("0");
  });

  it("leaves Process Diagrams on square cards at their saved positions", async () => {
    await renderDiagram(diagram("PROCESS", "OVERVIEW", "GENERIC"));

    expect(cardSize("a")).toEqual({ width: 140, height: 140 });
    expect(cardFrame("a").dataset.diagramPresentation).toBe("default");
    expect(nodePosition("b")).toEqual(PACKED.b);
    expect(nodePosition("c")).toEqual(PACKED.c);
    expect(screen.queryByTestId("diagram-legend-role")).toBeNull();
  });
});

describe("dragging an Architecture block", () => {
  const rootIdentity: WorkItemChangeSetIdentity = {
    refType: "existing",
    id: "diagram",
  };

  const projection = (): WorkItemGraphProjectionData => ({
    layoutSource: "authored",
    projectedRoot: {
      identity: rootIdentity,
      label: "Runtime",
      name: "Runtime",
      type: "DIAGRAM",
      sections: [
        {
          key: "diagramMetadata",
          content: { kind: "ARCHITECTURE", level: "CONTAINER" },
        },
      ],
      deleted: false,
    },
    children: Object.keys(PACKED).map((id): ProjectedWorkItem => ({
      identity: { refType: "existing", id },
      label: id,
      name: id,
      type: "DIAGRAM_ELEMENT",
      parent: rootIdentity,
      sections: [
        { key: "diagramElementMetadata", content: { role: "CONTAINER" } },
      ],
      deleted: false,
    })),
    incidentRelationships: [],
    effectiveLayout: {
      nodes: Object.entries(PACKED).map(([id, position]) => ({
        node: { refType: "existing" as const, id },
        position,
      })),
    },
  });

  /** d3-drag follows the pointer on `event.view`, which jsdom cannot set. */
  const mouse = async (
    target: EventTarget,
    type: string,
    at: { x: number; y: number },
  ) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      button: 0,
      clientX: at.x,
      clientY: at.y,
    });
    Object.defineProperty(event, "view", { value: window });
    await act(async () => {
      target.dispatchEvent(event);
    });
  };

  it("saves the position in medium-size reference units at every display size", async () => {
    const onNodeDragStop = vi.fn();
    const measure = mockFlowMeasurements();
    render(
      <WorkflowGraphSurface
        projection={projection()}
        mode="edit"
        allowNodeDragging
        onNodeDragStop={onNodeDragStop}
      />,
      { wrapper },
    );
    measure();
    await waitFor(() => expect(nodePosition("c")).toBeDefined());

    for (const size of SIZES) {
      fireEvent.click(
        screen.getByTestId(`workflow-inline-diagram-size-${size}`),
      );
      measure();
      await waitFor(() => expect(nodeElement("b")?.dataset.id).toBe("b"));
      onNodeDragStop.mockClear();
      const before = nodePosition("b")!;

      // Drag "b" right by 80 screen pixels at zoom 1.
      const from = { x: 400, y: 300 };
      await mouse(nodeElement("b")!, "mousedown", from);
      await mouse(window, "mousemove", { x: from.x + 40, y: from.y });
      await mouse(window, "mousemove", { x: from.x + 80, y: from.y });
      await mouse(window, "mouseup", { x: from.x + 80, y: from.y });

      await waitFor(() => expect(onNodeDragStop).toHaveBeenCalled());
      const [, saved] = onNodeDragStop.mock.calls[0]!;
      const dropped = nodePosition("b")!;
      expect(dropped.x).toBeGreaterThan(before.x);
      // Container positions are spread 1.6x across and 150/140 down when
      // drawn, so the saved position drawn again lands where it was dropped.
      const scale = SAVED_POSITION_SCALE[size];
      expect(saved.x * 1.6 * scale).toBeCloseTo(dropped.x, 3);
      expect(saved.y * (150 / 140) * scale).toBeCloseTo(dropped.y, 3);
      expect(saved.y).toBeCloseTo(PACKED.b.y, 3);
    }
  });
});
