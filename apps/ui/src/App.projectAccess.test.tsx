import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppRouteShell } from "./App";
import { GoalsPage } from "./pages/Goals/GoalsPage";

const { useProjectMock } = vi.hoisted(() => ({ useProjectMock: vi.fn() }));

vi.mock("../../../packages/ui-common/src/data/hooks/useProject", () => ({
  useProject: useProjectMock,
}));

vi.mock("@hey-hey/ui-common/data", () => ({
  ControllerAuthorizationPromptHost: () => null,
  GraphQLProvider: ({ children }: { children: ReactNode }) => children,
  useProject: () => ({ data: { name: "Project" } }),
  useWorkItemTypeByKey: () => ({ error: null }),
  useWorkItems: () => ({ createTask: vi.fn() }),
}));

vi.mock("@hey-hey/ui-common/context", () => {
  const Passthrough = ({ children }: { children: ReactNode }) => children;

  return {
    AuthProvider: Passthrough,
    CanonicalPageProvider: Passthrough,
    DebugProvider: Passthrough,
    EntityActivationProvider: Passthrough,
    ModalProvider: Passthrough,
    OpenItemLocatorProvider: Passthrough,
    OrganizationProvider: Passthrough,
    WebSocketProvider: Passthrough,
    useOrganization: () => ({ currentOrganization: { id: "org-1" } }),
    useAuth: () => ({ user: { id: "user-1" } }),
  };
});

vi.mock("@hey-hey/ui-common/components", () => ({
  NewGoalModal: () => null,
  GoalProgressChip: () => null,
  entityCollectionQueryKeyPrefix: () => [],
  EntityCollectionPage: () => <div data-testid="goal-collection" />,
}));

vi.mock("@hey-hey/ui-common/hooks", () => ({
  useUserIdentity: () => ({ currentOrgId: "org-1" }),
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({}),
}));

vi.mock("@hey-hey/ui-common/components/ActionsCapsule", () => ({
  ActionsCapsule: () => null,
  ActionsCapsuleProvider: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@hey-hey/ui-common/components/GuidedWalkthrough", () => ({
  GuidedWalkthroughProvider: ({ children }: { children: ReactNode }) =>
    children,
  CanonicalWalkthroughEvents: () => null,
}));

vi.mock("./hooks/usePageMetadata", () => ({ usePageMetadata: vi.fn() }));

vi.mock("./hooks/useTabLocationRegistry", () => ({
  useTabLocationRegistry: vi.fn(),
}));

vi.mock("./contexts/OpenItemsContext", () => ({
  OpenItemsProvider: ({ children }: { children: ReactNode }) => children,
  useOpenItemsActivationSink: () => vi.fn(),
  useOpenItemLocatorHandler: () => vi.fn(),
}));

vi.mock("./components/OpenItemsPreviewHost", () => ({
  OpenItemsPreviewHost: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("./components/HeyHeyModal", () => ({ HeyHeyModal: () => null }));

vi.mock("./components/Layout", () => {
  const OutsideProjectPage = () => {
    const { changeContent } = useProjectAccess();
    return <div>{changeContent ? "can change" : "read only"}</div>;
  };

  return {
    Layout: () => (
      <Routes>
        <Route path="projects/:projectId/goals" element={<GoalsPage />} />
        <Route path="organizations" element={<OutsideProjectPage />} />
      </Routes>
    ),
    DetailPageContainer: ({ children }: { children: ReactNode }) => children,
    DetailPageHeader: () => null,
    PageBreadcrumbs: () => null,
  };
});

const renderAs = (role: "VIEWER" | "MEMBER", path: string) => {
  // Like the real hook, there is no project without a project ID.
  useProjectMock.mockImplementation((_organizationId, projectId) => ({
    data: projectId ? { currentUserRole: role } : null,
  }));

  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppRouteShell />
    </MemoryRouter>,
  );
};

describe("project access in the app shell", () => {
  beforeEach(() => {
    useProjectMock.mockReset();
  });

  // The router matches paths regardless of case.
  it.each(["/projects/project-1/goals", "/Projects/project-1/goals"])(
    "applies the project role on %s",
    (path) => {
      const viewer = renderAs("VIEWER", path);

      expect(screen.getByTestId("goal-collection")).toBeInTheDocument();
      expect(
        screen.queryByTestId("create-goal-button"),
      ).not.toBeInTheDocument();
      viewer.unmount();

      renderAs("MEMBER", path);

      expect(screen.getByTestId("create-goal-button")).toBeInTheDocument();
    },
  );

  it("withholds nothing outside a project", () => {
    renderAs("VIEWER", "/organizations");

    expect(screen.getByText("can change")).toBeInTheDocument();
  });
});
