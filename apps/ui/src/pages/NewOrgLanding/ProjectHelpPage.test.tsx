import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ProjectConfigVersionEnum,
  ProjectExistingWorkIntent,
} from "@hey-hey/contracts/api";
import { buildHelpDemoMap } from "../Project/help/helpDemoMap";
import { ProjectHelpPage } from "./ProjectHelpPage";
import { isProjectGuideOpened } from "../Project/help/projectGuideOpenedStorage";

const mockUseHelpCapabilities = vi.hoisted(() => vi.fn());
const mocks = vi.hoisted(() => ({
  project: null as { config?: unknown } | null,
  deepHelpView: vi.fn(),
  introHelpView: vi.fn(),
}));

vi.mock("../Project/help/ProjectHelpProvider", () => ({
  ProjectHelpProvider: ({
    children,
    organizationId,
    projectId,
  }: {
    children: React.ReactNode;
    organizationId: string;
    projectId: string;
  }) => {
    mockUseHelpCapabilities(organizationId, projectId);
    return <div data-testid="help-provider">{children}</div>;
  },
}));

vi.mock("../Project/help/useHelpCapabilities", () => ({
  useHelpCapabilities: (...args: unknown[]) => mockUseHelpCapabilities(...args),
}));

vi.mock("@hey-hey/ui-common/components", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/components")>()),
  HelpProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="help-provider">{children}</div>
  ),
  IntroHelpView: (props: { variant?: "generic" | "existing-work" }) => {
    mocks.introHelpView(props);
    return <div data-testid="intro-help-view" data-variant={props.variant} />;
  },
  DeepHelpView: (props: {
    rootSection?: string;
    excludedTopicIds?: readonly string[];
  }) => {
    mocks.deepHelpView(props);
    return (
      <div data-testid="deep-help-view" data-root-section={props.rootSection} />
    );
  },
}));

vi.mock("@hey-hey/ui-common/data", () => ({
  useProject: () => ({ data: mocks.project }),
}));

vi.mock("../Project/help/demos/CreateTaskStepDemo", () => ({
  CreateTaskStepDemo: () => <div data-testid="create-task-demo" />,
}));
vi.mock("../Project/help/demos/FirstAgentSessionStepDemo", () => ({
  FirstAgentSessionStepDemo: () => <div data-testid="first-session-demo" />,
}));

const setCompactViewport = (matches: boolean): void => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
};

let intersect: ((isIntersecting: boolean) => void) | undefined;

class ControlledIntersectionObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {
    intersect = (isIntersecting) =>
      this.callback(
        [{ isIntersecting } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    intersect = undefined;
  }
}

const renderPage = ({
  searchParams = "",
  hash = "",
  onUrlUpdate = vi.fn(),
}: {
  searchParams?: string;
  hash?: string;
  onUrlUpdate?: ReturnType<typeof vi.fn>;
} = {}) => {
  render(
    <MemoryRouter
      initialEntries={[`/projects/project-1${searchParams}${hash}`]}
    >
      <NuqsTestingAdapter searchParams={searchParams} onUrlUpdate={onUrlUpdate}>
        <ProjectHelpPage
          organizationId="organization-1"
          projectId="project-1"
        />
      </NuqsTestingAdapter>
    </MemoryRouter>,
  );

  return { onUrlUpdate };
};

const selectedExistingWork = {
  config: {
    version: ProjectConfigVersionEnum.NUMBER_1,
    existingWorkIntent: ProjectExistingWorkIntent.Selected,
  },
};

describe("ProjectHelpPage", () => {
  beforeEach(() => {
    localStorage.clear();
    setCompactViewport(false);
    mockUseHelpCapabilities.mockReturnValue({});
    mocks.project = null;
    mocks.deepHelpView.mockReset();
    mocks.introHelpView.mockReset();
    vi.stubGlobal("IntersectionObserver", ControlledIntersectionObserver);
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders Getting started and Help, defaulting to the setup steps followed by the guide", () => {
    renderPage();

    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Getting started", "Help"]);
    expect(mockUseHelpCapabilities).toHaveBeenCalledWith(
      "organization-1",
      "project-1",
    );
    expect(mocks.introHelpView).toHaveBeenCalledWith({ variant: "generic" });

    const intro = screen.getByTestId("intro-help-view");
    const guide = screen.getByTestId("getting-started-guide");
    expect(screen.getByTestId("help-provider")).toContainElement(intro);
    expect(
      intro.compareDocumentPosition(guide) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(guide).getByTestId("deep-help-view")).toHaveAttribute(
      "data-root-section",
      "getting-started",
    );
  });

  it("normalizes an invalid URL selection to Getting started", () => {
    renderPage({ searchParams: "?helpSubTab=first-project" });

    expect(screen.getByTestId("intro-help-view")).toBeInTheDocument();
    expect(screen.getByTestId("deep-help-view")).toHaveAttribute(
      "data-root-section",
      "getting-started",
    );
  });

  it("shows the existing-work setup steps and hides Your features are ready from the guide", () => {
    mocks.project = selectedExistingWork;

    renderPage({ searchParams: "?helpSubTab=getting-started" });

    expect(mocks.introHelpView).toHaveBeenCalledWith({
      variant: "existing-work",
    });
    expect(mocks.deepHelpView).toHaveBeenCalledWith({
      excludedTopicIds: ["features-ready"],
      rootSection: "getting-started",
    });
  });

  it.each([
    ["missing config", undefined],
    [
      "declined intent",
      {
        version: ProjectConfigVersionEnum.NUMBER_1,
        existingWorkIntent: ProjectExistingWorkIntent.Declined,
      },
    ],
    [
      "unanswered intent",
      {
        version: ProjectConfigVersionEnum.NUMBER_1,
        existingWorkIntent: ProjectExistingWorkIntent.Unanswered,
      },
    ],
    [
      "unsupported legacy config",
      {
        version: 0,
        existingWorkIntent: ProjectExistingWorkIntent.Selected,
      },
    ],
  ])("keeps generic guidance for %s", (_label, config) => {
    mocks.project = { config };

    renderPage();

    expect(mocks.introHelpView).toHaveBeenCalledWith({ variant: "generic" });
    expect(mocks.deepHelpView).toHaveBeenCalledWith({
      excludedTopicIds: undefined,
      rootSection: "getting-started",
    });
  });

  it("restores the Help library directly from URL state", () => {
    renderPage({ searchParams: "?helpSubTab=help" });

    expect(screen.getByTestId("deep-help-view")).toHaveAttribute(
      "data-root-section",
      "help",
    );
    expect(screen.queryByTestId("intro-help-view")).not.toBeInTheDocument();
  });

  it("pushes selection into isolated Help URL state", async () => {
    const user = userEvent.setup();
    const { onUrlUpdate } = renderPage();

    await user.click(screen.getByRole("button", { name: "Help" }));

    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalledOnce());
    const update = onUrlUpdate.mock.calls[0][0];
    expect(update.searchParams.get("helpSubTab")).toBe("help");
    expect(update.options.history).toBe("push");
    expect(screen.getByTestId("deep-help-view")).toHaveAttribute(
      "data-root-section",
      "help",
    );
  });

  it("records the guide as read when it scrolls into view, not when the subtab opens", () => {
    renderPage();

    expect(isProjectGuideOpened("project-1")).toBe(false);

    act(() => intersect?.(false));
    expect(isProjectGuideOpened("project-1")).toBe(false);

    act(() => intersect?.(true));
    expect(isProjectGuideOpened("project-1")).toBe(true);
    expect(isProjectGuideOpened("project-2")).toBe(false);
  });

  it("scrolls to the guide and records it as read when a link to the guide is followed", () => {
    renderPage({
      searchParams: "?helpSubTab=getting-started",
      hash: "#getting-started-guide",
    });

    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(isProjectGuideOpened("project-1")).toBe(true);
  });

  it("does not record the guide as read from the Help subtab", () => {
    renderPage({ searchParams: "?helpSubTab=help" });

    expect(intersect).toBeUndefined();
    expect(isProjectGuideOpened("project-1")).toBe(false);
  });

  it("presents both selections through the mobile dropdown", async () => {
    const user = userEvent.setup();
    setCompactViewport(true);
    const { onUrlUpdate } = renderPage();

    const dropdown = screen.getByRole("combobox", { name: "Select view" });
    expect(dropdown).toHaveTextContent("Getting started");
    fireEvent.mouseDown(dropdown);

    const listbox = screen.getByRole("listbox");
    expect(
      within(listbox)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Getting started", "Help"]);

    await user.click(within(listbox).getByRole("option", { name: "Help" }));
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalledOnce());
    expect(onUrlUpdate.mock.calls[0][0].searchParams.get("helpSubTab")).toBe(
      "help",
    );
  });

  it("keeps the existing platform demo mapped for UI Common presentation", () => {
    const demos = buildHelpDemoMap("organization-1", "project-1");
    const demo = demos["create-a-task"];
    expect(React.isValidElement(demo)).toBe(true);

    render(<>{demo}</>);
    expect(screen.getByTestId("create-task-demo")).toBeInTheDocument();
  });
});
