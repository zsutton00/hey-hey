import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SearchModalTabs } from "./SearchModalTabs";

const {
  useExplorerSectionsMock,
  useWorkItemsMock,
  useServicesMock,
  useProjectChangesMock,
  useSessionsMock,
  usageViewMock,
} = vi.hoisted(() => ({
  useExplorerSectionsMock: vi.fn(),
  useWorkItemsMock: vi.fn(),
  useServicesMock: vi.fn(),
  useProjectChangesMock: vi.fn(),
  useSessionsMock: vi.fn(),
  usageViewMock: vi.fn(),
}));

vi.mock("../hooks/useExplorerSections", () => ({
  useExplorerSections: useExplorerSectionsMock,
}));

vi.mock("@hey-hey/ui-common/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/data")>()),
  useWorkItems: useWorkItemsMock,
  useServices: useServicesMock,
  useProjectChanges: useProjectChangesMock,
  usePaginatedAgentSessions: useSessionsMock,
}));

vi.mock("@hey-hey/ui-common/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/hooks")>()),
  useUserIdentity: () => ({ userId: "user-1" }),
}));

// The usage view reads provider usage when it mounts.
vi.mock("../pages/Project/views/UsageView", () => ({
  UsageView: (props: { userId: string }) => {
    usageViewMock(props);
    return <div data-testid="usage-view" />;
  },
}));

vi.mock("@hey-hey/ui-common/components/AdvancedSearch", () => ({
  AdvancedSearch: () => <div data-testid="advanced-search" />,
}));

vi.mock("@hey-hey/ui-common/components/shared/EntityHoverCard", () => ({
  EntityHoverCard: ({
    entityId,
    entityType,
  }: {
    entityId: string;
    entityType: string;
  }) => (
    <div data-testid="entity-hover-card">{`${entityType}:${entityId}`}</div>
  ),
}));

vi.mock("@hey-hey/ui-common/components", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/components")>()),
  FeaturePicker: ({
    inline,
    onChange,
  }: {
    inline?: boolean;
    onChange: (id: string, feature: { id: string }) => void;
  }) => (
    <button
      type="button"
      data-testid="inline-feature-picker"
      data-inline={String(inline)}
      onClick={() => onChange("feat-1", { id: "feat-1" })}
    >
      pick
    </button>
  ),
}));

const section = (key: string, label: string) => ({
  key,
  label,
  summary: { definition: { key, name: label, statuses: [] } } as never,
});

const LocationProbe = () => {
  const { pathname, search } = useLocation();
  return <div data-testid="path">{pathname + search}</div>;
};

const changeRecord = (id: string, sessionId: string, hash?: string) => ({
  report: {
    id,
    payload: { reportType: "IMPLEMENT", filesChanged: ["a.ts"] },
    entities: [
      { entityType: "AGENT_SESSION", entityId: sessionId },
      { entityType: "TASK", entityId: "t1", displayName: `Task ${id}` },
    ],
  },
  commits: hash ? [{ reportId: id, service: "s", hash }] : [],
});

const renderTabs = (onClose = vi.fn()) => {
  render(
    <MemoryRouter>
      <SearchModalTabs
        config={{ organizationId: "org-1", onSelect: vi.fn() }}
        projectId="p1"
        onClose={onClose}
      />
      <Routes>
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
  return { onClose };
};

describe("SearchModalTabs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    const sections = [
      section("FEATURE", "Features"),
      section("STANDARD", "Tasks"),
      section("RISK", "Risks"),
      section("BUG", "Bugs"),
    ];
    useExplorerSectionsMock.mockReturnValue({
      isReady: true,
      isLoading: false,
      workItemSections: sections,
      activeTypes: sections,
    });
    useProjectChangesMock.mockReturnValue({
      page: {
        records: [
          changeRecord("c1", "session-1"),
          changeRecord("c2", "session-2", "abc"),
        ],
      },
      isLoading: false,
      error: null,
    });
    useSessionsMock.mockReturnValue({
      items: [
        {
          agentSession: {
            id: "session-9",
            title: "My session",
            type: "CODING",
            currentState: "IDLE",
            createdAt: "2026-01-01T00:00:00Z",
          },
          parentEntity: null,
          lastMessage: null,
        },
      ],
      isLoading: false,
      error: null,
      refetch: vi.fn().mockResolvedValue("applied"),
    });
    useWorkItemsMock.mockReturnValue({
      workItems: [
        { id: "r2", name: "Zeta risk", type: "RISK", updatedAt: "2026-02-02" },
        { id: "r1", name: "Alpha risk", type: "RISK", updatedAt: "2026-01-01" },
        { id: "t1", name: "Build it", type: "STANDARD", status: "ACTIVE" },
        { id: "b1", name: "Broken thing", type: "BUG", status: "ACTIVE" },
      ],
      isLoading: false,
      error: null,
    });
    useServicesMock.mockReturnValue({
      services: [{ id: "s1", name: "API" }],
      isLoading: false,
      error: null,
    });
  });

  const tabIds = () =>
    screen
      .getAllByTestId("search-modal-tab")
      .map((tab) => tab.getAttribute("data-tab-id"));

  it("follows Explorer order with tasks and bugs folded into Work, including custom types", () => {
    renderTabs();

    expect(tabIds()).toEqual([
      "search",
      "work-item:FEATURE",
      "work",
      "work-item:RISK",
      "services",
      "changes",
      "sessions",
      "usage",
    ]);
  });

  it("switches the Work tab between tasks and bugs and filters the shown type", () => {
    renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "Work" }));
    expect(screen.getByTestId("search-browse-row")).toHaveTextContent(
      "Build it",
    );

    fireEvent.click(screen.getByRole("button", { name: "Bugs" }));
    expect(screen.getByTestId("search-browse-row")).toHaveTextContent(
      "Broken thing",
    );

    fireEvent.change(screen.getByTestId("search-browse-filter"), {
      target: { value: "nothing" },
    });
    expect(screen.queryByTestId("search-browse-row")).not.toBeInTheDocument();
  });

  it.each(["work-item:BUG", "work-item:STANDARD"])(
    "reopens a saved %s tab on Work",
    (stored) => {
      localStorage.setItem("search_modal_last_tab:p1", stored);
      renderTabs();

      expect(screen.getByRole("tab", { name: "Work" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    },
  );

  it.each([
    ["Features", "/projects/p1/features"],
    ["Work", "/projects/p1/collections/STANDARD"],
    ["Risks", "/projects/p1/collections/RISK"],
    ["Services", "/projects/p1/services"],
    ["Changes", "agentsSubTab=changes"],
    ["Sessions", "tab=agents"],
  ])("links the %s tab to its full page", (tab, path) => {
    const { onClose } = renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: tab }));
    fireEvent.click(screen.getByTestId("quick-access-page-link"));

    expect(onClose).toHaveBeenCalled();
    expect(screen.getByTestId("path")).toHaveTextContent(path);
  });

  it("asks for the most recently updated tasks, nested ones included", () => {
    renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "Work" }));

    const options = useWorkItemsMock.mock.lastCall?.[4];
    expect(options).toMatchObject({ sortBy: "updatedAt", sortDir: "desc" });
    expect(options).not.toHaveProperty("parentTaskId");
  });

  it("shows the hover preview when the mouse rests on an entry", async () => {
    renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "Risks" }));

    fireEvent.pointerEnter(screen.getByText("Zeta risk").closest("a")!);

    expect(await screen.findByTestId("entity-hover-card")).toHaveTextContent(
      "task:r2",
    );
  });

  it("marks recent changes and opens the session's changes", () => {
    const { onClose } = renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "Changes" }));

    const rows = screen.getAllByTestId("quick-access-change-row");
    expect(rows[0]).toHaveTextContent("Uncommitted");
    expect(rows[1]).toHaveTextContent("Committed");

    fireEvent.click(rows[0]);
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByTestId("path")).toHaveTextContent(
      "agentSessionId=session-1",
    );
  });

  it("lists only the current user's sessions and opens the chosen one", () => {
    const { onClose } = renderTabs();
    expect(useSessionsMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("tab", { name: "Sessions" }));
    expect(useSessionsMock).toHaveBeenLastCalledWith(
      "org-1",
      "p1",
      expect.objectContaining({ userId: "user-1", sort: "LAST_MESSAGE" }),
    );

    fireEvent.click(screen.getByTestId("quick-access-session-row"));
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByTestId("path")).toHaveTextContent("session-9");
  });

  it("reads provider usage only while the Usage tab is shown", () => {
    renderTabs();
    expect(usageViewMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("tab", { name: "Usage" }));
    expect(screen.getByTestId("usage-view")).toBeInTheDocument();
  });

  it("shows only Search with a loading indicator until the registry is ready", () => {
    useExplorerSectionsMock.mockReturnValue({
      isReady: false,
      isLoading: true,
      workItemSections: [],
    });
    renderTabs();

    expect(tabIds()).toEqual(["search"]);
    expect(screen.getByTestId("search-modal-tabs-loading")).toBeInTheDocument();
  });

  it("restores the last-used tab per project and falls back to Search when it is gone", () => {
    localStorage.setItem("search_modal_last_tab:p1", "work-item:RISK");
    renderTabs();
    expect(screen.getByTestId("search-browse-list")).toBeInTheDocument();
  });

  it("falls back to Search when the remembered tab no longer exists", () => {
    localStorage.setItem("search_modal_last_tab:p1", "work-item:GONE");
    renderTabs();
    expect(screen.queryByTestId("search-browse-list")).not.toBeInTheDocument();
    expect(screen.getByTestId("advanced-search")).toBeVisible();
  });

  it("remembers the chosen tab", () => {
    renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "Services" }));
    expect(localStorage.getItem("search_modal_last_tab:p1")).toBe("services");
  });

  it("browses a type tab newest first, filters by title, and navigates and closes on choose", () => {
    const { onClose } = renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "Risks" }));

    const rows = screen.getAllByTestId("search-browse-row");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Zeta risk",
      "Alpha risk",
    ]);

    fireEvent.change(screen.getByTestId("search-browse-filter"), {
      target: { value: "zeta" },
    });
    expect(screen.getAllByTestId("search-browse-row")).toHaveLength(1);

    fireEvent.change(screen.getByTestId("search-browse-filter"), {
      target: { value: "" },
    });
    expect(screen.getAllByTestId("search-browse-row")).toHaveLength(2);

    fireEvent.click(screen.getAllByTestId("search-browse-row")[0]);
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByTestId("path").textContent).toContain("r2");
  });

  it("shows the feature tree inline on the Features tab and opens the chosen feature", () => {
    const { onClose } = renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "Features" }));

    const picker = screen.getByTestId("inline-feature-picker");
    expect(picker).toHaveAttribute("data-inline", "true");

    fireEvent.click(picker);
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByTestId("path").textContent).toContain("feat-1");
  });
});
