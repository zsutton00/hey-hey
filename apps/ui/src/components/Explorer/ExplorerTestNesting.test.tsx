import { legacyStatuses } from "../../../../../packages/ui-common/src/test/fixtures/workItemStatuses";
import { http, HttpResponse } from "msw";
import { renderWithQueryClient as render } from "../../test/renderWithQueryClient";
import {
  installOpenItemsTestRuntime,
  openItemsTestUserId,
} from "../../test/openItemsTestRuntime";
import { OpenItemsProvider } from "../../contexts/OpenItemsContext";
import {
  TaskSource,
  WorkStatus,
  type TaskResponseDto,
} from "@hey-hey/contracts/api";
import {
  useFeatureHierarchy,
  useFeatureDocumentContent,
  useAgentSession,
  useAgentSessionCurrentStates,
  useAgentSessionOutputAttentions,
  usePlan,
  useProjectPlans,
  useProjects,
  useService,
  useServices,
  useWorkItemTypes,
  useWorkItem,
  useWorkItems,
  usePlatformAdminAccess,
} from "@hey-hey/ui-common/data";
import {
  useAuth,
  useOrganization,
  usePreviewHost,
  useTheme,
} from "@hey-hey/ui-common/context";
import { usePermissions } from "@hey-hey/ui-common/hooks";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ExplorerSidebar } from "./ExplorerSidebar";
import { useOpenItems } from "../../contexts/OpenItemsContext";

vi.mock("nuqs", () => ({
  parseAsString: { withDefault: (value: string) => value },
  useQueryState: () => React.useState(""),
}));

vi.mock("@hey-hey/ui-common/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/context")>()),
  useCurrentCanonicalPage: () => null,
  useAuth: vi.fn(),
  useOrganization: vi.fn(),
  usePreviewHost: vi.fn(),
  useTheme: vi.fn(),
}));

vi.mock("@hey-hey/ui-common/hooks", () => ({
  useCanHover: () => true,
  usePermissions: vi.fn(),
}));

vi.mock("@hey-hey/ui-common/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/data")>()),
  usePlatformAdminAccess: vi.fn(),
  useFeatureHierarchy: vi.fn(),
  useFeatureDocumentContent: vi.fn(),
  useConversation: vi.fn(() => ({
    conversation: null,
    isLoading: false,
    error: null,
  })),
  useProjectPlans: vi.fn(),
  useProjects: vi.fn(),
  useServices: vi.fn(),
  useWorkItemTypes: vi.fn(),
  useWorkItems: vi.fn(),
  useWorkItem: vi.fn(),
  useAgentSession: vi.fn(),
  useAgentSessionCurrentStates: vi.fn(),
  useAgentSessionOutputAttentions: vi.fn(),
  useConversationPhases: vi.fn(() => ({})),
  usePlan: vi.fn(),
  useService: vi.fn(),
}));

vi.mock(
  "@hey-hey/ui-common/components/InteractionComponent",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@hey-hey/ui-common/components/InteractionComponent")
    >()),
    useEntityDragSource: () => ({
      attributes: {},
      listeners: {},
      setNodeRef: () => undefined,
    }),
    InteractionComponent: ({ children }: { children: React.ReactNode }) => (
      <>{children}</>
    ),
    OpenItemInteractionComponent: ({
      children,
    }: {
      children: React.ReactNode;
    }) => <>{children}</>,
  }),
);

vi.mock("@hey-hey/ui-common/components/shared", () => ({
  EntityHoverCard: () => <div data-testid="entity-hover-card" />,
}));

vi.mock("@hey-hey/ui-common/components/Entity", () => ({
  EntityIcon: ({ entityType }: { entityType: string }) => (
    <span data-entity-type={entityType}>icon</span>
  ),
}));

vi.mock("@hey-hey/ui-common/components/Homepage", () => ({
  HeyHeyBranding: () => <div>HeyHey</div>,
}));

vi.mock("@hey-hey/ui-common/i18n", () => ({
  KEYS: {
    auth: { login: "auth.login", logout: "auth.logout" },
    explorer: {
      error: "explorer.error",
      loading: "explorer.loading",
      treeAriaLabel: "explorer.treeAriaLabel",
    },
    navigation: { myProjects: "navigation.myProjects" },
  },
}));

vi.mock("@hey-hey/ui-common/services", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/services")>()),
  getAuthToken: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("./ExplorerMinimal", () => ({
  ExplorerMinimal: () => <div data-testid="explorer-minimal" />,
}));

vi.mock("./ExplorerSearch", () => ({
  ExplorerSearch: () => <div data-testid="explorer-search" />,
}));

const FEATURE_ID = "e8fcc19c-6e24-5444-8754-216f56ad8ca6";
const SUITE_ID = "00000000-0000-4000-8000-0000000000a1";
const ROOT_TEST_ID = "00000000-0000-4000-8000-0000000000a2";

/**
 * A suite whose children are named opposite to their creation order, plus two
 * siblings that share a timestamp and are ordered by id.
 */
const testRecord = (
  id: string,
  name: string,
  createdAt: string,
  extra: { parentTaskId?: string; isTestSuite?: boolean } = {},
) => ({
  id,
  name,
  type: "TEST",
  status: "ACTIVE",
  createdAt,
  updatedAt: createdAt,
  isTestSuite: false,
  ...extra,
});

const TESTS = [
  testRecord(SUITE_ID, "Checkout suite", "2026-11-24T10:00:00.000Z", {
    parentTaskId: FEATURE_ID,
    isTestSuite: true,
  }),
  testRecord(ROOT_TEST_ID, "Smoke at the top", "2026-11-24T10:01:00.000Z"),
  testRecord(
    "00000000-0000-4000-8000-0000000000b1",
    "Zulu created first",
    "2026-11-24T10:02:00.000Z",
    { parentTaskId: SUITE_ID },
  ),
  testRecord(
    "00000000-0000-4000-8000-0000000000b3",
    "Alpha same instant, higher id",
    "2026-11-24T10:03:00.000Z",
    { parentTaskId: SUITE_ID },
  ),
  testRecord(
    "00000000-0000-4000-8000-0000000000b2",
    "Mike same instant, lower id",
    "2026-11-24T10:03:00.000Z",
    { parentTaskId: SUITE_ID },
  ),
];

const registryEntry = (
  key: string,
  name: string,
  effectiveSource: "CANONICAL" | "PROJECT_CUSTOM" = "CANONICAL",
) => ({
  id: `${key}-type`,
  projectId: "project-1",
  status: "ACTIVE",
  effectiveSource,
  definition: {
    key,
    name,
    sections: [],
    statuses: legacyStatuses([]),
    capabilities: { showsInExplorerSidebar: true },
  },
});

const ProjectSidebar = () => (
  <OpenItemsProvider
    organizationId="org-1"
    userId={openItemsTestUserId()}
    projectId="project-1"
  >
    <ExplorerSidebar
      isMinimal={false}
      organizationId="org-1"
      projectId="project-1"
      width={320}
    />
    <OpenItemsReady />
  </OpenItemsProvider>
);

function OpenItemsReady() {
  const { isLoading, isFetching, pending } = useOpenItems();
  return (
    <span
      hidden
      data-testid="open-items-ready"
      data-ready={!isLoading && !isFetching && pending === 0}
    />
  );
}

const treeItemNames = () =>
  screen.getAllByRole("treeitem").map((item) => item.textContent ?? "");

const expand = (name: string) => {
  const item = screen
    .getAllByRole("treeitem")
    .find((candidate) => candidate.textContent?.includes(name));
  if (!item) {
    throw new Error(`No tree item contains "${name}"`);
  }
  fireEvent.click(within(item).getByLabelText("Expand"));
};

describe("Explorer nesting of Tests", () => {
  beforeEach(() => {
    globalThis.mswServer.use(
      http.get("*/api/v1/organizations/org-1/stars", () =>
        HttpResponse.json({ success: true, data: [] }),
      ),
    );
    localStorage.clear();
    localStorage.setItem(
      "explorer_expanded_groups",
      JSON.stringify(["work-item:FEATURE", "work-item:TEST"]),
    );
    installOpenItemsTestRuntime();
    vi.clearAllMocks();

    vi.mocked(useAuth).mockReturnValue({
      isAuthenticated: true,
      logout: vi.fn(),
      user: { email: "zac@example.com", name: "Zac" },
    } as ReturnType<typeof useAuth>);
    vi.mocked(useOrganization).mockReturnValue({
      currentOrganization: { id: "org-1", name: "Org One" },
      organizations: [{ id: "org-1", name: "Org One" }],
      switchOrganization: vi.fn(),
    } as ReturnType<typeof useOrganization>);
    vi.mocked(useTheme).mockReturnValue({
      mode: "light",
      toggleMode: vi.fn(),
    } as ReturnType<typeof useTheme>);
    vi.mocked(usePreviewHost).mockReturnValue({
      openPreview: vi.fn(),
    } as ReturnType<typeof usePreviewHost>);
    vi.mocked(usePlatformAdminAccess).mockReturnValue({
      isPlatformAdmin: false,
      isResolved: true,
    });
    vi.mocked(usePermissions).mockReturnValue({
      accessPlayground: false,
    } as ReturnType<typeof usePermissions>);
    vi.mocked(useProjectPlans).mockReturnValue({
      error: null,
      isLoading: false,
      plans: [],
    } as ReturnType<typeof useProjectPlans>);
    vi.mocked(useProjects).mockReturnValue({
      error: null,
      isFetched: true,
      isLoading: false,
      isReady: true,
      projects: [],
    } as ReturnType<typeof useProjects>);
    vi.mocked(useServices).mockReturnValue({
      error: null,
      isLoading: false,
      services: [],
    } as ReturnType<typeof useServices>);
    vi.mocked(useWorkItemTypes).mockReturnValue({
      error: null,
      isFetched: true,
      isLoading: false,
      isReady: true,
      workItemTypes: [
        registryEntry("FEATURE", "Feature"),
        registryEntry("TEST", "Test"),
      ],
    } as unknown as ReturnType<typeof useWorkItemTypes>);
    vi.mocked(useWorkItem).mockReturnValue({
      error: null,
      isLoading: false,
      workItem: null,
    } as unknown as ReturnType<typeof useWorkItem>);
    vi.mocked(useAgentSession).mockReturnValue({
      agentSession: null,
    } as unknown as ReturnType<typeof useAgentSession>);
    vi.mocked(useAgentSessionCurrentStates).mockReturnValue({
      currentStateById: {},
      isFetching: false,
    } as unknown as ReturnType<typeof useAgentSessionCurrentStates>);
    vi.mocked(useAgentSessionOutputAttentions).mockReturnValue({});
    vi.mocked(usePlan).mockReturnValue({
      data: undefined,
    } as ReturnType<typeof usePlan>);
    vi.mocked(useService).mockReturnValue({
      data: undefined,
    } as ReturnType<typeof useService>);

    const feature: TaskResponseDto = {
      id: FEATURE_ID,
      name: "Checkout",
      type: "FEATURE",
      status: WorkStatus.Active,
      source: TaskSource.User,
      organizationId: "organization-1",
      projectId: "project-1",
    };
    vi.mocked(useFeatureHierarchy).mockReturnValue({
      roots: [{ feature, children: [] }],
      nodes: new Map([[FEATURE_ID, { feature, children: [] }]]),
      isLoading: false,
      isFetching: false,
      isReady: true,
      error: null,
      resolveRoot: () => null,
    });
    vi.mocked(useFeatureDocumentContent).mockReturnValue({
      entries: new Map([
        [FEATURE_ID, { status: "ready" as const, data: feature }],
      ]),
      retry: vi.fn(),
    });

    // The Test query is the only work-item read here; like the real list it
    // returns every Test when no parent filter is given.
    vi.mocked(useWorkItems).mockImplementation(
      (_organizationId, _entityType, _projectId, _id, options) =>
        ({
          error: null,
          isLoading: false,
          workItems: options?.taskType === "TEST" ? TESTS : [],
        }) as unknown as ReturnType<typeof useWorkItems>,
    );
  });

  const renderSidebar = async () => {
    render(
      <MemoryRouter initialEntries={["/projects/project-1"]}>
        <Routes>
          <Route path="/projects/:projectId" element={<ProjectSidebar />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("open-items-ready")).toHaveAttribute(
        "data-ready",
        "true",
      ),
    );
  };

  it("shows a root Test at the top level and nests a suite under its Feature", async () => {
    await renderSidebar();

    expect(treeItemNames().join("|")).toContain("Smoke at the top");
    expect(treeItemNames().join("|")).not.toContain("Checkout suite");

    expand("Checkout");

    expect(treeItemNames().join("|")).toContain("Checkout suite");
  });

  it("opens Feature, suite and leaf, listing a suite's children in tree order rather than name order", async () => {
    await renderSidebar();

    expand("Checkout");
    expand("Checkout suite");

    const names = treeItemNames();
    const childOrder = [
      "Zulu created first",
      "Mike same instant, lower id",
      "Alpha same instant, higher id",
    ].map((name) => names.findIndex((text) => text.includes(name)));

    expect(childOrder.every((index) => index > -1)).toBe(true);
    expect([...childOrder].sort((a, b) => a - b)).toEqual(childOrder);
  });

  it("shows a suite created before more than a page of newer Tests, with every child, from paginated reads", async () => {
    const suite = testRecord(
      SUITE_ID,
      "Checkout suite",
      "2026-11-24T08:00:00.000Z",
      { parentTaskId: FEATURE_ID, isTestSuite: true },
    );
    const children = Array.from({ length: 520 }, (_, index) =>
      testRecord(
        `00000000-0000-4000-8000-${String(index + 1000).padStart(12, "0")}`,
        `Child ${String(index).padStart(3, "0")}`,
        new Date(Date.UTC(2026, 10, 24, 9, 0, index)).toISOString(),
        { parentTaskId: SUITE_ID },
      ),
    );

    // Like the API: sort (newest first unless asked otherwise), then one page.
    // The same request returns the same result object, as a settled read does.
    const everyTest = [suite, ...children];
    const results = new Map<string, ReturnType<typeof useWorkItems>>();
    const NO_TESTS: never[] = [];
    vi.mocked(useWorkItems).mockImplementation(
      (_organizationId, _entityType, _projectId, _id, options) => {
        const key = JSON.stringify([
          options?.taskType,
          options?.page,
          options?.limit,
          options?.sortBy,
          options?.sortDir,
        ]);
        const known = results.get(key);
        if (known) {
          return known;
        }

        const direction = options?.sortDir ?? "desc";
        const sorted = [...everyTest].sort(
          (a, b) =>
            (direction === "asc" ? 1 : -1) *
            (Date.parse(a.createdAt) - Date.parse(b.createdAt)),
        );
        const limit = options?.limit ?? 50;
        const page = options?.page ?? 1;

        const result = {
          error: null,
          isLoading: false,
          workItems:
            options?.taskType === "TEST"
              ? sorted.slice((page - 1) * limit, page * limit)
              : NO_TESTS,
        } as unknown as ReturnType<typeof useWorkItems>;
        results.set(key, result);

        return result;
      },
    );

    await renderSidebar();
    expand("Checkout");
    await waitFor(() =>
      expect(treeItemNames().join("|")).toContain("Checkout suite"),
    );
    expand("Checkout suite");

    await waitFor(() =>
      expect(
        treeItemNames().filter((name) => name.includes("Child ")),
      ).toHaveLength(520),
    );
  });
});
