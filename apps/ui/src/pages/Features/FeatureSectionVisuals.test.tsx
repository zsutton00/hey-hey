import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createStore } from "jotai/vanilla";
import { WebSocketHandler } from "../../../../../packages/ui-common/src/data/websockets/handler";
import { FakeWorkItemServer } from "../../../../../packages/ui-common/src/test/workItemGraphQL";

import { FeatureSectionVisuals } from "./FeatureSectionVisuals";

const { artifactsRead } = vi.hoisted(() => ({ artifactsRead: vi.fn() }));
vi.mock("@hey-hey/ui-common/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/data")>()),
  useVisualArtifacts: artifactsRead,
}));
vi.mock("@hey-hey/ui-common/components", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/components")>()),
  VisualArtifactCard: ({
    artifact,
  }: {
    artifact: { entityId: string; displayName: string };
  }) => (
    <div data-testid={`artifact-${artifact.entityId}`}>
      {artifact.displayName}
    </div>
  ),
}));

let intersect: (near: boolean) => void;
let options: IntersectionObserverInit | undefined;
const disconnect = vi.fn();
class Observer {
  constructor(
    callback: IntersectionObserverCallback,
    init?: IntersectionObserverInit,
  ) {
    options = init;
    intersect = (isIntersecting) =>
      callback(
        [{ isIntersecting } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
  }
  observe() {}
  disconnect = disconnect;
}

const section = (featureId: string, suspended: boolean) => (
  <div data-testid="features-wiki-document-panel">
    <FeatureSectionVisuals
      organizationId="org"
      projectId="project"
      featureId={featureId}
      suspended={suspended}
    />
  </div>
);
const renderSection = (featureId = "feature", suspended = false) =>
  render(section(featureId, suspended));
const near = () => act(() => intersect(true));

describe("FeatureSectionVisuals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("IntersectionObserver", Observer);
    artifactsRead.mockReturnValue({ artifacts: [] });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads nothing until near, then reads this section's artifacts", () => {
    renderSection();
    expect(options).toEqual({
      root: screen.getByTestId("features-wiki-document-panel"),
      rootMargin: "240px 0px",
    });
    act(() => intersect(false));
    expect(artifactsRead).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("feature-section-visuals-anchor-feature"),
    ).toBeEmptyDOMElement();
    near();
    expect(artifactsRead).toHaveBeenLastCalledWith(
      "org",
      "project",
      "feature",
      true,
    );
    expect(disconnect).toHaveBeenCalled();
    expect(screen.queryByTestId("feature-section-visuals-feature")).toBeNull();
  });

  it("lays out the section's artifacts in the order they were selected", () => {
    artifactsRead.mockReturnValue({
      artifacts: [
        { entityId: "mockup", typeKey: "mockup", displayName: "Mockup" },
        { entityId: "diagram", typeKey: "DIAGRAM", displayName: "Diagram" },
      ],
    });
    renderSection();
    near();
    const grid = screen.getByTestId("feature-section-visuals-feature");
    expect(Array.from(grid.children).map((el) => el.textContent)).toEqual([
      "Mockup",
      "Diagram",
    ]);
    expect(grid).toHaveStyle({
      display: "grid",
      gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
      gap: "16px",
    });
  });

  it.each([false, true])(
    "shows the first linked diagram after a link event (remount: %s)",
    async (remount) => {
      const { useVisualArtifacts } = await vi.importActual<
        typeof import("@hey-hey/ui-common/data")
      >("@hey-hey/ui-common/data");
      const server = new FakeWorkItemServer([]);
      const handler = new WebSocketHandler(
        createStore(),
        undefined,
        server.queryClient,
        server.graphql.apollo,
      );
      artifactsRead.mockImplementation(useVisualArtifacts);

      const mount = () =>
        render(section("feature", false), { wrapper: server.wrapper });
      const view = mount();
      near();
      await waitFor(() =>
        expect(artifactsRead).toHaveLastReturnedWith(
          expect.objectContaining({ status: "ready", artifacts: [] }),
        ),
      );

      if (remount) {
        view.unmount();
      }

      server.add({
        id: "linked-diagram",
        name: "Linked diagram",
        type: "DIAGRAM",
        status: "ACTIVE",
      });
      act(() =>
        handler.handleEvent({
          type: "edge.created",
          timestamp: "2026-11-01T00:00:00.000Z",
          organizationId: "org",
          projectId: "project",
          edgeId: "visual-link",
          edgeType: "RELATED_TO",
          source: { entityId: "feature", entityType: "TASK" },
          target: { entityId: "linked-diagram", entityType: "TASK" },
        }),
      );

      if (remount) {
        mount();
        near();
      }

      expect(
        await screen.findByTestId("artifact-linked-diagram"),
      ).toBeVisible();
    },
  );

  it("never reads while the Document is positioning, then loads once it settles", () => {
    const view = renderSection("feature", true);
    near();
    expect(artifactsRead).not.toHaveBeenCalled();
    view.rerender(section("feature", false));
    expect(artifactsRead).toHaveBeenCalled();
  });
});
