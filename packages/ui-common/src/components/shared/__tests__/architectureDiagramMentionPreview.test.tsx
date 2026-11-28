import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { EagerIntersectionObserver } from "../../../test/eagerIntersectionObserver";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import { ProjectContext } from "../../../contexts";
import { MentionExpansionProvider } from "../MentionExpansionContext";
import { WorkflowMentionInlineRenderer } from "../WorkflowMentionInlineRenderer";

const ORG = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";

const { graphState } = vi.hoisted(() => ({
  graphState: {
    kind: "ARCHITECTURE",
    level: "CONTAINER",
    role: "CONTAINER",
  },
}));

/**
 * Packed for the default 140x140 card: "a" and "b" touch side by side, "c"
 * touches "a" from below.
 */
const PACKED = {
  a: { x: 0, y: 0 },
  b: { x: 140, y: 0 },
  c: { x: 0, y: 140 },
};

const element = (id: string) => ({
  id,
  name: `Element ${id}`,
  type: "DIAGRAM_ELEMENT",
  parentTaskId: "diagram-1",
  organizationId: ORG,
  projectId: PROJECT,
  edges: [],
  sections: [
    {
      key: "diagramElementMetadata",
      content: JSON.stringify({ role: graphState.role }),
    },
  ],
});

vi.mock("../../../data/hooks/useWorkItemGraph", () => ({
  useWorkItemGraph: () => ({
    isFetched: true,
    error: null,
    data: {
      root: {
        id: "diagram-1",
        name: "Runtime",
        type: "DIAGRAM",
        organizationId: ORG,
        projectId: PROJECT,
        edges: [],
        sections: [
          {
            key: "diagramMetadata",
            content: JSON.stringify({
              kind: graphState.kind,
              level: graphState.level,
            }),
          },
        ],
      },
      children: Object.keys(PACKED).map(element),
      relationships: [],
      participation: null,
      layout: {
        nodes: Object.entries(PACKED).map(([id, position]) => ({
          node: { kind: "persistedWorkItem", workItemId: id },
          position,
        })),
      },
    },
  }),
}));

vi.mock("../../../data/hooks/useWorkItemTypes", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../data/hooks/useWorkItemTypes")
  >()),
  useWorkItemTypeByKey: (_org: string, _project: string, key: string) => ({
    isFetched: true,
    error: null,
    workItemTypeDefinition:
      key === "DIAGRAM_ELEMENT"
        ? {
            key,
            name: "Diagram Element",
            statuses: [],
            sections: [
              {
                key: "diagramElementMetadata",
                diagramElementPolicy: {
                  roles: [
                    { key: "CONTAINER", label: "Container", notation: "box" },
                    { key: "CODE", label: "Code", notation: "box" },
                    { key: "GENERIC", label: "Generic", notation: "box" },
                  ],
                },
              },
            ],
          }
        : { key, name: key, statuses: [], sections: [] },
  }),
}));

vi.mock("../../../data/hooks/useWorkItem", () => ({
  useWorkItem: () => ({
    isFetched: true,
    isLoading: false,
    workItem: { name: "Runtime", type: "DIAGRAM", sections: [] },
  }),
}));

const renderMentionCard = () =>
  render(
    <MemoryRouter>
      <ThemeProvider theme={createHeyTheme("light")}>
        <ProjectContext.Provider
          value={{
            organizationId: ORG,
            projectId: PROJECT,
            navigate: vi.fn(),
          }}
        >
          <MentionExpansionProvider presentation="card">
            <WorkflowMentionInlineRenderer
              mention={{
                entityType: "diagram",
                entityId: "diagram-1",
                entityName: "Runtime",
              }}
            />
          </MentionExpansionProvider>
        </ProjectContext.Provider>
      </ThemeProvider>
    </MemoryRouter>,
  );

const thumbnailBlocks = async () => {
  await waitFor(() =>
    expect(screen.getAllByTestId("workflow-graph-thumbnail-node")).toHaveLength(
      3,
    ),
  );
  return screen.getAllByTestId("workflow-graph-thumbnail-node").map((rect) => ({
    x: Number(rect.getAttribute("x")),
    y: Number(rect.getAttribute("y")),
    width: Number(rect.getAttribute("width")),
    height: Number(rect.getAttribute("height")),
    fill: rect.getAttribute("fill"),
    presentation: rect.getAttribute("data-diagram-presentation"),
  }));
};

type Block = Awaited<ReturnType<typeof thumbnailBlocks>>[number];

const overlaps = (left: Block, right: Block) =>
  left.x < right.x + right.width &&
  right.x < left.x + left.width &&
  left.y < right.y + right.height &&
  right.y < left.y + left.height;

describe("inline Diagram mention card for an Architecture Diagram", () => {
  beforeEach(() => {
    // The card loads its preview once it nears the viewport.
    vi.stubGlobal("IntersectionObserver", EagerIntersectionObserver);
    const clientWidth = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(400);
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 400 } as DOMRect);
    onTestFinished(() => {
      clientWidth.mockRestore();
      rect.mockRestore();
      vi.unstubAllGlobals();
    });
  });

  it("previews Container blocks at their C4 footprint, color and spacing", async () => {
    graphState.kind = "ARCHITECTURE";
    graphState.level = "CONTAINER";
    graphState.role = "CONTAINER";
    renderMentionCard();

    const blocks = await thumbnailBlocks();
    for (const block of blocks) {
      expect(block).toMatchObject({
        width: 224,
        height: 150,
        fill: "#1D4ED8",
        presentation: "architecture",
      });
    }
    const [a, b, c] = blocks;
    expect(overlaps(a!, b!)).toBe(false);
    expect(overlaps(a!, c!)).toBe(false);
    expect(overlaps(b!, c!)).toBe(false);
  });

  it("previews Code blocks at the smaller Code footprint", async () => {
    graphState.kind = "ARCHITECTURE";
    graphState.level = "CODE";
    graphState.role = "CODE";
    renderMentionCard();

    for (const block of await thumbnailBlocks()) {
      expect(block).toMatchObject({
        width: 158,
        height: 92,
        fill: "#334155",
        presentation: "architecture",
      });
    }
  });

  it("keeps square cards at their saved positions for other kinds", async () => {
    graphState.kind = "PROCESS";
    graphState.level = "OVERVIEW";
    graphState.role = "GENERIC";
    renderMentionCard();

    const blocks = await thumbnailBlocks();
    for (const block of blocks) {
      expect(block).toMatchObject({
        width: 140,
        height: 140,
        presentation: "default",
      });
    }
    expect(blocks.map(({ x, y }) => ({ x, y }))).toEqual(Object.values(PACKED));
  });
});
