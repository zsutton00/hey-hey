import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ModalProvider, ProjectContext } from "@hey-hey/ui-common/context";
import { renderMentionNode } from "@hey-hey/ui-common/components/shared/WorkflowMentionInlineRenderer";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithQueryClient } from "../test/renderWithQueryClient";
import { HeyHeyModal } from "./HeyHeyModal";
import { OpenItemsPreviewHost } from "./OpenItemsPreviewHost";
import { structuredMockupAcceptanceFixture } from "../../../../packages/ui-common/src/components/shared/structuredMockupAcceptanceFixture";
import capture from "../test/fixtures/review-proposed-change-visual-preview.json";

const boundary = vi.hoisted(() => ({
  item: vi.fn(),
  type: vi.fn(),
  graph: vi.fn(),
  element: vi.fn(),
}));
vi.mock("../contexts/OpenItemsContext", () => ({
  OpenItemsProvider: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock("@hey-hey/ui-common/context", async (original) => ({
  ...(await original<typeof import("@hey-hey/ui-common/context")>()),
  useAuth: () => ({ user: { id: "reviewer" } }),
}));
vi.mock("@hey-hey/ui-common/data", async (importOriginal) => {
  const { withTypeReadMocks } =
    await import("../../../../packages/ui-common/src/test/typeReadMocks");
  const factory: (original: typeof importOriginal) => unknown = async (
    original,
  ) => ({
    ...(await original<typeof import("@hey-hey/ui-common/data")>()),
    useWorkItem: boundary.item,
    useWorkItemTypeByKey: boundary.type,
    useWorkItemGraph: boundary.graph,
    useDiagramElementReferences: boundary.element,
    useEntityNames: () => ({ names: new Map() }),
  });
  return withTypeReadMocks(
    (await factory(importOriginal)) as Record<string, unknown>,
    await vi.importActual("@hey-hey/ui-common/data"),
  );
});
vi.mock("../../../../packages/ui-common/src/data/hooks/useWorkItem", () => ({
  useWorkItem: boundary.item,
}));
vi.mock(
  "../../../../packages/ui-common/src/data/hooks/useWorkItemGraph",
  () => ({
    useWorkItemGraph: boundary.graph,
  }),
);
vi.mock(
  "../../../../packages/ui-common/src/data/hooks/useWorkItemTypes",
  async (importOriginal) => {
    const { withTypeReadMocks } =
      await import("../../../../packages/ui-common/src/test/typeReadMocks");
    const factory: (original: typeof importOriginal) => unknown = async (
      original,
    ) => ({
      ...(await original<
        typeof import("../../../../packages/ui-common/src/data/hooks/useWorkItemTypes")
      >()),
      useWorkItemTypeByKey: boundary.type,
      useMentionWorkItemTypeKey: (
        _organization: string,
        _project: string,
        kind?: string,
      ) => ({
        typeKey:
          kind === "diagram" || kind === "diagram_element"
            ? kind.toUpperCase()
            : kind,
        isResolved: Boolean(kind),
      }),
    });
    return withTypeReadMocks(
      (await factory(importOriginal)) as Record<string, unknown>,
      await vi.importActual(
        "../../../../packages/ui-common/src/data/hooks/useWorkItemTypes",
      ),
    );
  },
);

const { graph, mockup } = capture;
const { organizationId, projectId } = graph.root;
const firstScreen = graph.children[0]!;
const originalPath = `/projects/${projectId}/features?tab=docs`;

const diagramDefinition = {
  key: "DIAGRAM",
  sections: [
    {
      key: "graphLayout",
      kind: "json",
      schemaRef: "work-item-graph-layout.v1",
    },
  ],
  capabilities: {
    rendersInline: true,
    graph: {
      nodeChildType: "DIAGRAM_ELEMENT",
      rendererKey: "work-item-graph",
      editorKey: "work-item-graph-editor",
      layout: {
        sectionKey: "graphLayout",
        schemaRef: "work-item-graph-layout.v1",
      },
      readableRelationships: [],
      editableRelationships: [],
      supportedActions: [],
    },
  },
};
const desktop = { width: 1440, height: 900 };
const mockupDefinition = {
  key: "mockup",
  capabilities: { rendersInline: true },
  sections: [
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
            { minContainerWidth: 0, page: desktop, inline: desktop },
          ],
        },
      ],
    },
  ],
};

const structuredMockup = {
  ...mockup,
  id: "structured-mockup",
  name: "Document notes workspace",
  type: "mockups_v3",
  sections: [
    {
      key: "screen",
      materializedMarkdown: JSON.stringify({
        ...structuredMockupAcceptanceFixture,
        sizeKey: "desktop",
      }),
    },
  ],
};
const structuredDefinition = {
  ...mockupDefinition,
  key: structuredMockup.type,
  sections: [
    {
      ...mockupDefinition.sections[0],
      key: "screen",
      kind: "structured-mockup",
      sizeProfiles: [
        {
          key: "desktop",
          label: "Desktop",
          breakpoints: [
            {
              minContainerWidth: 0,
              page: { width: 1120, height: 720 },
              inline: { width: 420, height: 300 },
            },
          ],
        },
      ],
    },
  ],
};

function CurrentLocation() {
  const location = useLocation();
  return (
    <output>
      {location.pathname}
      {location.search}
    </output>
  );
}

function renderMentions() {
  renderWithQueryClient(
    <MemoryRouter initialEntries={[originalPath]}>
      <ProjectContext.Provider
        value={{ organizationId, projectId, navigate: vi.fn() }}
      >
        <OpenItemsPreviewHost
          organizationId={organizationId}
          projectId={projectId}
        >
          {renderMentionNode({
            entityType: "diagram",
            entityId: graph.root.id,
            entityName: graph.root.name,
          })}
          {renderMentionNode({
            entityType: "diagram_element",
            entityId: firstScreen.id,
            entityName: firstScreen.name,
          })}
          {renderMentionNode({
            entityType: structuredMockup.type,
            entityId: structuredMockup.id,
            entityName: structuredMockup.name,
          })}
          {renderMentionNode({
            entityType: "mockup",
            entityId: mockup.id,
            entityName: mockup.name,
          })}
        </OpenItemsPreviewHost>
        <HeyHeyModal />
        <CurrentLocation />
      </ProjectContext.Provider>
    </MemoryRouter>,
    { wrapper: ModalProvider },
  );
}

describe("Visual content Preview", () => {
  beforeEach(() => {
    boundary.item.mockImplementation((_organization, _kind, id) => ({
      isFetched: true,
      workItem: [graph.root, ...graph.children, mockup, structuredMockup].find(
        (item) => item.id === id,
      ),
    }));
    boundary.graph.mockImplementation((_organization, _project, id) => ({
      isFetched: true,
      data: id === graph.root.id ? graph : null,
    }));
    boundary.element.mockImplementation((_organization, _project, ids) => ({
      isLoading: false,
      references: ids.includes(firstScreen.id)
        ? [{ elementId: firstScreen.id, graph }]
        : [],
    }));
    boundary.type.mockImplementation((_organization, _project, key) => ({
      isFetched: true,
      workItemTypeDefinition: [
        diagramDefinition,
        mockupDefinition,
        structuredDefinition,
      ].find((definition) => definition.key === key),
    }));
  });

  afterEach(() => vi.restoreAllMocks());

  it("renders the saved journey from both mentions and links to the item selected", async () => {
    renderMentions();
    const diagram = screen.getByRole("button", {
      name: `Open ${graph.root.name}`,
    });
    await userEvent.click(diagram);
    const content = within(await screen.findByTestId("visual-preview-diagram"));
    await waitFor(() =>
      expect(content.getByTestId("journey-canvas")).toBeVisible(),
    );
    expect(content.getByText("Clicks Approve")).toBeVisible();
    const diagramDialog = screen.getByRole("dialog", { name: graph.root.name });
    expect(within(diagramDialog).getAllByText(graph.root.name)).toEqual([
      within(diagramDialog).getByRole("link", { name: graph.root.name }),
    ]);
    expect(screen.getByTestId("preview-modal-open")).toHaveAttribute(
      "href",
      `/projects/${projectId}/tasks/${graph.root.id}`,
    );
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("ux-flow-highlighted-screen"),
    ).not.toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByTestId("visual-preview-diagram"),
      ).not.toBeInTheDocument(),
    );
    expect(diagram).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent(originalPath);

    await userEvent.click(screen.getByRole("link", { name: firstScreen.name }));
    const highlighted = await screen.findByTestId("ux-flow-highlighted-screen");
    await waitFor(() =>
      expect(
        within(highlighted).getByTestId("journey-screen-preview"),
      ).toBeVisible(),
    );
    const title = screen.getByTestId("preview-modal-open");
    expect(title).toHaveTextContent(firstScreen.name);
    expect(title).toHaveAttribute(
      "href",
      `/projects/${projectId}/tasks/${firstScreen.id}`,
    );
    await userEvent.click(title);
    expect(screen.getByRole("status")).toHaveTextContent(
      `/projects/${projectId}/tasks/${firstScreen.id}`,
    );
  });

  it("renders the captured Mockup in its isolated document at its authored size", async () => {
    renderMentions();
    await userEvent.click(
      screen.getByRole("button", { name: `Open ${mockup.name}` }),
    );
    const modal = await screen.findByTestId("visual-preview-mockup");
    const mockupDialog = screen.getByRole("dialog", { name: mockup.name });
    expect(within(mockupDialog).getAllByText(mockup.name)).toEqual([
      within(mockupDialog).getByRole("link", { name: mockup.name }),
    ]);
    const frame = within(modal).getByTitle("Mockup mockup");
    expect(frame).toHaveAttribute("sandbox");
    expect(frame.getAttribute("srcdoc")).toContain("Content-Security-Policy");
    expect(frame.parentElement).toHaveStyle({
      marginInline: "auto",
      minWidth: "1440px",
      height: "900px",
    });
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  it("opens a project-defined structured Mockup at its page size", async () => {
    renderMentions();
    await userEvent.click(
      screen.getByRole("button", { name: `Open ${structuredMockup.name}` }),
    );
    const modal = await screen.findByTestId("visual-preview-mockup");
    expect(
      within(modal).getByTestId("structured-mockup-static-preview"),
    ).toHaveStyle({
      marginInline: "auto",
      width: "1120px",
      height: "720px",
    });
    expect(
      within(modal).getByRole("heading", { name: "Write your notes" }),
    ).toBeVisible();
  });

  it("shows an unavailable state for an element that no longer resolves", async () => {
    boundary.element.mockReturnValue({ isLoading: false, references: [] });
    renderMentions();
    fireEvent.click(screen.getByRole("link", { name: firstScreen.name }));
    expect(
      await screen.findByTestId("visual-preview-unavailable"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("preview-modal-open")).toHaveTextContent(
      firstScreen.name,
    );
  });
});
