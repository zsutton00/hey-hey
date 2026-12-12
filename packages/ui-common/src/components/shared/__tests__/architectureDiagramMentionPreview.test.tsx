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

const { graphState, SHIPPED_ROLES } = vi.hoisted(() => ({
  graphState: {
    kind: "ARCHITECTURE",
    level: "CONTAINER",
    role: "CONTAINER",
    /** Elements by id; the packed three share `role` when unset. */
    elements: undefined as
      | Record<string, { role?: string; position: { x: number; y: number } }>
      | undefined,
    groups: undefined as unknown[] | undefined,
  },
  /** The seeded Diagram Element roles, plus a project's own cylinder role. */
  SHIPPED_ROLES: [
    ["GENERIC", "box"],
    ["PERSON", "person"],
    ["AGENT", "box"],
    ["START", "box"],
    ["END", "box"],
    ["SOFTWARE_SYSTEM", "box"],
    ["CONTAINER", "box"],
    ["COMPONENT", "box"],
    ["CODE", "box"],
    ["DATABASE", "cylinder"],
    ["UI", "box"],
    ["UI_START", "box"],
    ["PRODUCT", "box"],
    ["DECISION", "diamond"],
    ["EXTERNAL_SYSTEM", "box"],
    ["DIAGRAM_REFERENCE", "frame"],
    ["QUEUE", "cylinder"],
  ].map(([key, notation]) => ({ key, label: key, notation })),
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

const elements = () =>
  graphState.elements ??
  Object.fromEntries(
    Object.entries(PACKED).map(([id, position]) => [
      id,
      { role: graphState.role, position },
    ]),
  );

const element = (id: string) => ({
  id,
  name: `Element ${id}`,
  type: "DIAGRAM_ELEMENT",
  parentTaskId: "diagram-1",
  organizationId: ORG,
  projectId: PROJECT,
  edges: [],
  sections: elements()[id]!.role
    ? [
        {
          key: "diagramElementMetadata",
          content: JSON.stringify({ role: elements()[id]!.role }),
        },
      ]
    : [],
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
          ...(graphState.groups
            ? [
                {
                  key: "diagramGroups",
                  content: JSON.stringify({
                    schemaVersion: "diagram-groups.v1",
                    groups: graphState.groups,
                  }),
                },
              ]
            : []),
        ],
      },
      children: Object.keys(elements()).map(element),
      relationships: [],
      participation: null,
      layout: {
        nodes: Object.entries(elements()).map(([id, { position }]) => ({
          node: { kind: "persistedWorkItem", workItemId: id },
          position,
        })),
      },
    },
  }),
}));

vi.mock("../../../data/hooks/useWorkItemTypes", async (importOriginal) => {
  const { withTypeReadMocks } = await import("../../../test/typeReadMocks");
  const factory: (original: typeof importOriginal) => unknown = async (
    importOriginal,
  ) => ({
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
                  diagramElementPolicy: { roles: SHIPPED_ROLES },
                },
              ],
            }
          : { key, name: key, statuses: [], sections: [] },
    }),
  });
  return withTypeReadMocks(
    (await factory(importOriginal)) as Record<string, unknown>,
    await vi.importActual("../../../data/hooks/useWorkItemTypes"),
  );
});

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
      Object.keys(elements()).length,
    ),
  );
  return screen.getAllByTestId("workflow-graph-thumbnail-node").map((rect) => ({
    x: Number(rect.getAttribute("x")),
    y: Number(rect.getAttribute("y")),
    width: Number(rect.getAttribute("width")),
    height: Number(rect.getAttribute("height")),
    fill: rect.getAttribute("fill"),
    stroke: rect.getAttribute("stroke"),
    presentation: rect.getAttribute("data-diagram-presentation"),
  }));
};

type Block = Awaited<ReturnType<typeof thumbnailBlocks>>[number];

const overlaps = (left: Block, right: Block) =>
  left.x < right.x + right.width &&
  right.x < left.x + left.width &&
  left.y < right.y + right.height &&
  right.y < left.y + left.height;

describe("inline Diagram mention card", () => {
  beforeEach(() => {
    graphState.elements = undefined;
    graphState.groups = undefined;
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

  it("colors roles from the Architecture palette on other kinds", async () => {
    const colored = {
      SOFTWARE_SYSTEM: "#1D4ED8",
      CONTAINER: "#1D4ED8",
      COMPONENT: "#0F766E",
      CODE: "#334155",
      PERSON: "#1E293B",
      AGENT: "#5B21B6",
      UI: "#2563EB",
      DATABASE: "#1E40AF",
      EXTERNAL_SYSTEM: "#64748B",
      QUEUE: "#1E40AF",
    };
    const neutral = [
      "GENERIC",
      "START",
      "END",
      "DIAGRAM_REFERENCE",
      "UI_START",
      "PRODUCT",
      "DECISION",
      "RETIRED_ROLE",
      undefined,
    ];
    const roles = [...Object.keys(colored), ...neutral];
    graphState.kind = "PROCESS";
    graphState.level = "OVERVIEW";
    graphState.elements = Object.fromEntries(
      roles.map((role, index) => [
        `element-${index}`,
        { role, position: { x: index * 200, y: 0 } },
      ]),
    );
    renderMentionCard();

    // Left to right is the order the elements were laid out in.
    const blocks = (await thumbnailBlocks()).sort((a, b) => a.x - b.x);
    expect(blocks.map(({ fill, stroke }) => [fill, stroke])).toEqual([
      ...Object.values(colored).map((color) => [color, color]),
      ...neutral.map(() => ["#ffffff", "#94A3B8"]),
    ]);
    // Start and End glyphs sit on their own badge; see the test below.
    const iconColors = screen
      .getAllByTestId("diagram-thumbnail-role-icon")
      .filter((icon) => !icon.closest("[data-diagram-marker]"))
      .map((icon) => getComputedStyle(icon.parentElement!).color);
    expect(
      iconColors.filter((color) => color === "rgb(255, 255, 255)"),
    ).toHaveLength(Object.keys(colored).length);
  });

  it("marks Start and End with green and red badges on neutral elements", async () => {
    graphState.kind = "PROCESS";
    graphState.level = "OVERVIEW";
    graphState.elements = {
      start: { role: "START", position: { x: 0, y: 0 } },
      step: { role: "GENERIC", position: { x: 200, y: 0 } },
      end: { role: "END", position: { x: 400, y: 0 } },
    };
    renderMentionCard();

    const blocks = await thumbnailBlocks();
    for (const block of blocks) {
      expect(block).toMatchObject({
        width: 140,
        height: 140,
        fill: "#ffffff",
        stroke: "#94A3B8",
      });
    }

    const badges = screen.getAllByTestId("diagram-thumbnail-marker-badge");
    expect(
      badges.map((badge) => badge.getAttribute("data-diagram-marker")).sort(),
    ).toEqual(["END", "START"]);
    const genericIcon = screen
      .getAllByTestId("diagram-thumbnail-role-icon")
      .find((icon) => !icon.closest("[data-diagram-marker]"))!;
    const iconSize = getComputedStyle(genericIcon).fontSize;
    for (const badge of badges) {
      const marker = badge.getAttribute("data-diagram-marker");
      // Sized to the role icon it replaces, so the card height is unchanged.
      expect(badge).toHaveStyle({
        width: iconSize,
        height: iconSize,
        borderRadius: "50%",
        backgroundColor: marker === "START" ? "#2E7D32" : "#C62828",
        color: "#FFFFFF",
      });
    }
  });
});

const member = (workItemId: string) => ({
  kind: "persistedWorkItem",
  workItemId,
});

const group = (
  id: string,
  label: string,
  meaning: string,
  memberIds: string[],
  extra: { color?: string; parentGroupId?: string } = {},
) => ({ id, label, meaning, members: memberIds.map(member), ...extra });

const boundaries = () =>
  screen.getAllByTestId("diagram-thumbnail-boundary").map((boundary) => ({
    element: boundary,
    id: boundary.getAttribute("data-group-id"),
    style: getComputedStyle(boundary),
  }));

const groupName = (label: string) => screen.getByText(label);

describe("groups on a Diagram preview card", () => {
  beforeEach(() => {
    vi.stubGlobal("IntersectionObserver", EagerIntersectionObserver);
    graphState.kind = "SYSTEM";
    graphState.level = "OVERVIEW";
    // jsdom measures nothing: a name is 6px a letter on one 14px line.
    const spies = [
      vi
        .spyOn(HTMLElement.prototype, "clientWidth", "get")
        .mockReturnValue(400),
      vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockReturnValue({ width: 400 } as DOMRect),
      vi
        .spyOn(HTMLElement.prototype, "offsetWidth", "get")
        .mockImplementation(function (this: HTMLElement) {
          return (this.textContent?.length ?? 0) * 6;
        }),
      vi
        .spyOn(HTMLElement.prototype, "offsetHeight", "get")
        .mockReturnValue(14),
    ];
    onTestFinished(() => {
      spies.forEach((spy) => spy.mockRestore());
      vi.unstubAllGlobals();
    });
  });

  it("draws nested and association groups, uncut, beneath the elements", async () => {
    graphState.elements = {
      a: { role: "CONTAINER", position: { x: 0, y: 0 } },
      b: { role: "DATABASE", position: { x: 300, y: 0 } },
      c: { role: "GENERIC", position: { x: 0, y: 400 } },
    };
    graphState.groups = [
      group("region", "Region", "STRUCTURAL_BOUNDARY", ["a", "b"], {
        parentGroupId: "cloud",
      }),
      group("cloud", "Cloud", "DEPLOYMENT_BOUNDARY", []),
      group("path", "Path", "VISUAL_ASSOCIATION", ["c"], { color: "green" }),
    ];
    renderMentionCard();
    await thumbnailBlocks();

    const drawn = boundaries();
    expect(
      drawn.map(({ element, id }) => ({
        id,
        depth: element.getAttribute("data-depth"),
        color: element.getAttribute("data-color"),
        border: getComputedStyle(element).borderStyle,
      })),
    ).toEqual([
      { id: "cloud", depth: "0", color: "blue", border: "solid" },
      { id: "path", depth: "0", color: "green", border: "dashed" },
      { id: "region", depth: "1", color: "orange", border: "solid" },
    ]);
    const svg = screen
      .getAllByTestId("workflow-graph-thumbnail-node")[0]!
      .closest("svg")!;
    for (const { element, style } of drawn) {
      const left = parseFloat(style.left);
      const top = parseFloat(style.top);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(left + parseFloat(style.width)).toBeLessThanOrEqual(400);
      // The card's preview area is 242px tall.
      expect(top + parseFloat(style.height)).toBeLessThanOrEqual(242);
      expect(
        element.compareDocumentPosition(svg) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it("names a group only where the name fits inside it", async () => {
    graphState.elements = {
      a: { role: "UI", position: { x: 0, y: 0 } },
      b: { role: "UI", position: { x: 220, y: 0 } },
    };
    const long = "A boundary name far too long for its own group";
    graphState.groups = [
      group("client", "Client", "STRUCTURAL_BOUNDARY", ["a"]),
      group("long", long, "STRUCTURAL_BOUNDARY", ["b"]),
    ];
    renderMentionCard();
    await thumbnailBlocks();

    await waitFor(() => expect(groupName("Client")).toBeVisible());
    expect(groupName(long)).not.toBeVisible();
    expect(boundaries()).toHaveLength(2);
  });

  it("leaves out a name that would cover an element", async () => {
    // Far apart, so the scaled band above the members is thinner than a name.
    graphState.elements = {
      a: { role: "UI", position: { x: 0, y: 0 } },
      b: { role: "UI", position: { x: 2000, y: 1200 } },
    };
    graphState.groups = [
      group("client", "Client", "STRUCTURAL_BOUNDARY", ["a", "b"]),
    ];
    renderMentionCard();
    await thumbnailBlocks();

    expect(boundaries()).toHaveLength(1);
    expect(groupName("Client")).not.toBeVisible();
  });

  it("leaves out a name that would cover a shown name or cross a border", async () => {
    graphState.elements = {
      a: { role: "UI", position: { x: 0, y: 0 } },
      b: { role: "UI", position: { x: 220, y: 0 } },
    };
    graphState.groups = [
      group("first", "First", "VISUAL_ASSOCIATION", ["a"]),
      // The same members, so the same boundary and the same name position.
      group("second", "Second", "VISUAL_ASSOCIATION", ["a"]),
      group("other", "Other", "VISUAL_ASSOCIATION", ["b"]),
      // Starts partway along the name of "other".
      group("crossed", "In", "VISUAL_ASSOCIATION", ["c"]),
    ];
    graphState.elements.c = { role: "UI", position: { x: 240, y: -10 } };
    renderMentionCard();
    await thumbnailBlocks();

    await waitFor(() => expect(groupName("First")).toBeVisible());
    expect(groupName("Second")).not.toBeVisible();
    expect(groupName("Other")).not.toBeVisible();
    expect(groupName("In")).not.toBeVisible();
  });
});
