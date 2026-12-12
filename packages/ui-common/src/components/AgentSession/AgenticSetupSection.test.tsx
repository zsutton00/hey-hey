import { http, HttpResponse } from "msw";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CurrentControllerMachineEligibilityState } from "../../api";
import { DEFAULT_STALE_TIME_MS } from "../../data/core/staleTime";
import { log } from "../../utils/logger";
import type {
  AgentProvider,
  ReasoningEffort,
  SessionMethodSelection,
} from "./runtime";
import type { SessionLaunchOptions } from "./AgenticSetupSection";

const useAgentSetupMock = vi.fn();
const showCreateServiceMock = vi.fn();
const startWalkthroughMock = vi.fn();
const exitWalkthroughMock = vi.fn();
const useWorkItemTypeByKeyMock = vi.fn();
const useProjectModeCatalogMock = vi.fn();
const mockEmptyProjectModeCatalog = () => {
  useProjectModeCatalogMock.mockReturnValue({
    catalog: [],
    isLoading: false,
    isFetching: false,
    isFetched: true,
    isReady: true,
    error: null,
  });
};

vi.mock("./runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./runtime")>();
  return {
    ...actual,
    useAgentSetup: (...args: unknown[]) => useAgentSetupMock(...args),
  };
});

vi.mock("./runtime/coding/useMachineResolution", () => ({
  useMachineResolution: () => ({
    machines: [
      {
        machineId: "machine-1",
        name: "My Machine",
        active: true,
        pairedAt: "2026-08-13T00:00:00.000Z",
        authorizationProtocolVersion: 2,
        executionReadiness: "READY",
        currentControllerEligibility:
          CurrentControllerMachineEligibilityState.Eligible,
        bindings: [],
      },
    ],
    executionReadyMachines: [],
    mode: "one",
    selectedMachine: {
      machineId: "machine-1",
      name: "My Machine",
      active: true,
      pairedAt: "2026-08-13T00:00:00.000Z",
      authorizationProtocolVersion: 2,
      executionReadiness: "READY",
      currentControllerEligibility:
        CurrentControllerMachineEligibilityState.Eligible,
      bindings: [],
    },
    setSelectedMachineId: vi.fn(),
  }),
}));

vi.mock("../../data/hooks/useWorkItemTypes", () => ({
  useWorkItemTypeByKey: (...args: unknown[]) =>
    useWorkItemTypeByKeyMock(...args),
}));

vi.mock("../../data/hooks/useProjectModeCatalog", () => ({
  useProjectModeCatalog: (...args: unknown[]) =>
    useProjectModeCatalogMock(...args),
}));

// The ancestry fallback is a REST read.
vi.mock("../../data/hooks/useFullEntityContext", () => ({
  useFullEntityContext: () => ({ data: null, error: null }),
}));

const submitMachinePingViaPlatformMock = vi.fn();

vi.mock("./runtime/hooks/submitMachinePingViaPlatform", () => ({
  submitMachinePingViaPlatform: (...args: unknown[]) =>
    submitMachinePingViaPlatformMock(...args),
}));

vi.mock("../../contexts/ModalService", () => ({
  useModalService: () => ({ showCreateService: showCreateServiceMock }),
}));

vi.mock("../GuidedWalkthrough", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../GuidedWalkthrough")>();
  return {
    ...actual,
    useGuidedWalkthroughControls: () => ({
      startWalkthrough: startWalkthroughMock,
      exitWalkthrough: exitWalkthroughMock,
    }),
  };
});

vi.mock("../AgentSessions", () => ({
  AgentSetupView: ({
    onAddService,
    onSubmitPrompt,
    lockedWorktreeBranch,
    compatibleSessionMethods,
    launchErrorMessages = [],
    designCoverage,
  }: {
    designCoverage: unknown;
    onAddService: (() => void) | null;
    onSubmitPrompt: () => void;
    lockedWorktreeBranch: string | null;
    compatibleSessionMethods: readonly string[];
    launchErrorMessages?: readonly string[];
  }) => (
    <>
      <div data-testid="stub-worktree-locked">
        {lockedWorktreeBranch !== null ? "true" : "false"}
      </div>
      <div data-testid="stub-worktree-branch">{lockedWorktreeBranch ?? ""}</div>
      <button
        type="button"
        data-testid="stub-add-service"
        onClick={() => onAddService?.()}
      >
        add service
      </button>
      <div data-testid="stub-design-coverage">
        {JSON.stringify(designCoverage)}
      </div>
      <div data-testid="stub-compatible-methods">
        {compatibleSessionMethods.join(",")}
      </div>
      <div data-testid="stub-submit-prompt-area">
        {launchErrorMessages.map((message) => (
          <div key={message} role="alert">
            {message}
          </div>
        ))}
        <button
          type="button"
          data-testid="stub-submit-prompt"
          onClick={onSubmitPrompt}
        >
          submit
        </button>
      </div>
    </>
  ),
}));

import { AgenticSetupSection } from "./AgenticSetupSection";

interface SetupOverrides {
  selectedProvider: AgentProvider | null;
  selectedModel: string | null;
  selectedReasoningEffort: ReasoningEffort | null;
  selectedFastMode?: boolean;
  lockedWorktreeBranch?: string | null;
  error?: string | null;
}

const baseSessionMethodSelection: SessionMethodSelection = {
  method: "plan",
  serviceIds: ["service-1"],
  services: [{ id: "service-1", name: "Service 1" }],
};

const buildSetup = (overrides: SetupOverrides) => ({
  services: [],
  repoBindings: [],
  selectedServiceId: "service-1",
  selectedServiceIds: ["service-1"],
  selectedProvider: overrides.selectedProvider,
  selectedBinding: null,
  directoryPath: "/tmp/repo",
  step: "selection" as const,
  sessionMethodSelection: baseSessionMethodSelection,
  isMultiServiceMode: false,
  canStart: true,
  loadingServices: false,
  servicesError: null,
  pickingDirectory: false,
  mappingDirectory: false,
  starting: false,
  error: overrides.error ?? null,
  selectService: vi.fn(),
  toggleService: vi.fn(),
  selectProvider: vi.fn(),
  selectedModel: overrides.selectedModel,
  selectModel: vi.fn(),
  selectedReasoningEffort: overrides.selectedReasoningEffort,
  selectReasoningEffort: vi.fn(),
  selectedFastMode: overrides.selectedFastMode ?? false,
  selectFastMode: vi.fn(),
  goToSessionMethod: vi.fn(),
  goToSelection: vi.fn(),
  goToPrompt: vi.fn(),
  selectSessionMethod: vi.fn(),
  selectProjectMode: vi.fn(),
  projectModeSelection: null,
  validateProjectModeSelection: vi.fn(() => true),
  promptDraft: "",
  setPromptDraft: vi.fn(),
  setDirectoryPath: vi.fn(),
  pickDirectory: vi.fn().mockResolvedValue(undefined),
  mapDirectory: vi.fn().mockResolvedValue(undefined),
  start: vi.fn().mockResolvedValue({ ok: true }),
  launchServiceId: "service-1",
  setLaunchServiceId: vi.fn(),
  repositoryPaths: {},
  setDirectoryPathForService: vi.fn(),
  pickDirectoryForService: vi.fn().mockResolvedValue(undefined),
  lockedWorktreeBranch: overrides.lockedWorktreeBranch ?? null,
  sessionPlaceChoice: null,
  perServicePlaceChoices: null,
  servicePlaces: { status: "idle" },
  branchQuery: "",
  setSessionPlaceChoice: vi.fn(),
  setServicePlaceChoice: vi.fn(),
  setPerServicePlaceChoicesEnabled: vi.fn(),
  setBranchQuery: vi.fn(),
});

const renderSection = (
  onPromptSubmitted: (
    selection: SessionMethodSelection,
    launchOptions: SessionLaunchOptions,
    promptDraft: string,
  ) => void,
  options: {
    lockedWorktreeBranch?: string | null;
    taskData?: WorkItemResponseDto | null;
  } = {},
) =>
  render(
    <AgenticSetupSection
      organizationId="org-1"
      projectId="proj-1"
      agentSessionId="session-1"
      userId="user-1"
      boundServiceId="service-1"
      taskServiceIds={["service-1"]}
      boundProvider={null}
      lockedWorktreeBranch={options.lockedWorktreeBranch}
      skipServiceSelection
      onPromptSubmitted={onPromptSubmitted}
      taskData={
        options.taskData === undefined
          ? ({
              id: "task-1",
              name: "Task 1",
              type: "STANDARD",
            } as WorkItemResponseDto)
          : options.taskData
      }
    />,
  );

describe("AgenticSetupSection lockedWorktreeBranch threading", () => {
  beforeEach(() => {
    globalThis.mswServer.use(
      http.get("*/api/local/repos", () =>
        HttpResponse.json({ machineId: "machine-1", bindings: [] }),
      ),
    );
    useAgentSetupMock.mockReset();
    submitMachinePingViaPlatformMock.mockReset();
    useProjectModeCatalogMock.mockReset();
    mockEmptyProjectModeCatalog();
    useWorkItemTypeByKeyMock.mockReturnValue({
      workItemTypeDefinition: { key: "STANDARD" },
      isFetched: true,
    });
    useAgentSetupMock.mockReturnValue(
      buildSetup({
        selectedProvider: "claude",
        selectedModel: "claude-opus-4-7",
        selectedReasoningEffort: "medium",
      }),
    );
  });

  it("passes an explicit lockedWorktreeBranch into useAgentSetup", () => {
    renderSection(vi.fn(), { lockedWorktreeBranch: "plan/shared-branch" });

    expect(useAgentSetupMock).toHaveBeenCalledWith(
      expect.objectContaining({
        lockedWorktreeBranch: "plan/shared-branch",
      }),
    );
  });

  it("passes null into useAgentSetup when lockedWorktreeBranch is omitted", () => {
    renderSection(vi.fn());

    expect(useAgentSetupMock).toHaveBeenCalledWith(
      expect.objectContaining({
        lockedWorktreeBranch: null,
      }),
    );
  });
});

describe("AgenticSetupSection onStarted launch payload", () => {
  beforeEach(() => {
    globalThis.mswServer.use(
      http.get("*/api/local/repos", () =>
        HttpResponse.json({ machineId: "machine-1", bindings: [] }),
      ),
    );
    useAgentSetupMock.mockReset();
    submitMachinePingViaPlatformMock.mockReset();
    useProjectModeCatalogMock.mockReset();
    mockEmptyProjectModeCatalog();
    submitMachinePingViaPlatformMock.mockResolvedValue({
      ok: true,
      acknowledged: true,
    });
    useWorkItemTypeByKeyMock.mockReturnValue({
      workItemTypeDefinition: { key: "STANDARD" },
      isFetched: true,
    });
  });

  it("does not materialize a run while setup is only being configured", () => {
    useAgentSetupMock.mockReturnValue(
      buildSetup({
        selectedProvider: "claude",
        selectedModel: "claude-opus-4-7",
        selectedReasoningEffort: "medium",
      }),
    );
    const onStarted = vi.fn();

    renderSection(onStarted);

    expect(onStarted).not.toHaveBeenCalled();
  });

  it("forwards provider 'claude' in the launchOptions payload after Submit Prompt", async () => {
    useAgentSetupMock.mockReturnValue(
      buildSetup({
        selectedProvider: "claude",
        selectedModel: "claude-opus-4-7",
        selectedReasoningEffort: "medium",
      }),
    );

    const onStarted = vi.fn();
    renderSection(onStarted);
    const user = userEvent.setup();

    // Submit Prompt is the only materialization action.
    await user.click(screen.getByTestId("stub-submit-prompt"));

    await waitFor(() =>
      expect(onStarted).toHaveBeenCalledWith(
        expect.objectContaining({ method: "plan" }),
        expect.objectContaining({
          provider: "claude",
          model: "claude-opus-4-7",
          reasoningEffort: "medium",
          machineId: "machine-1",
        }),
        "",
        [],
      ),
    );
  });

  it("forwards a non-Claude provider in the launchOptions payload after Submit Prompt", async () => {
    useAgentSetupMock.mockReturnValue(
      buildSetup({
        selectedProvider: "codex",
        selectedModel: "gpt-5-codex",
        selectedReasoningEffort: "high",
      }),
    );

    const onStarted = vi.fn();
    renderSection(onStarted);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("stub-submit-prompt"));

    await waitFor(() =>
      expect(onStarted).toHaveBeenCalledWith(
        expect.objectContaining({ method: "plan" }),
        expect.objectContaining({
          provider: "codex",
          model: "gpt-5-codex",
          reasoningEffort: "high",
          machineId: "machine-1",
        }),
        "",
        [],
      ),
    );
  });
});

describe("AgenticSetupSection session methods by deployment", () => {
  beforeEach(() => {
    globalThis.mswServer.use(
      http.get("*/api/local/repos", () =>
        HttpResponse.json({ machineId: "machine-1", bindings: [] }),
      ),
    );
    useAgentSetupMock.mockReset();
    useAgentSetupMock.mockReturnValue(
      buildSetup({
        selectedProvider: "claude",
        selectedModel: "claude-opus-4-7",
        selectedReasoningEffort: "medium",
      }),
    );
    mockEmptyProjectModeCatalog();
    useWorkItemTypeByKeyMock.mockReturnValue({
      workItemTypeDefinition: { key: "STANDARD" },
      isFetched: true,
    });
  });

  afterEach(() => {
    delete window.__HEY_HEY_RUNTIME_CONFIG__;
  });

  it.each([
    ["local", false],
    ["hosted", true],
  ])("on a %s installation offers Plan: %s", (deployment, offersPlan) => {
    window.__HEY_HEY_RUNTIME_CONFIG__ = { deployment };

    renderSection(vi.fn());

    const methods = screen
      .getByTestId("stub-compatible-methods")
      .textContent?.split(",");
    expect(methods).toContain("open");
    expect(methods?.includes("plan")).toBe(offersPlan);
  });
});

describe("AgenticSetupSection ping error Alert", () => {
  beforeEach(() => {
    globalThis.mswServer.use(
      http.get("*/api/local/repos", () =>
        HttpResponse.json({ machineId: "machine-1", bindings: [] }),
      ),
    );
    useAgentSetupMock.mockReset();
    submitMachinePingViaPlatformMock.mockReset();
    useProjectModeCatalogMock.mockReset();
    mockEmptyProjectModeCatalog();
    useAgentSetupMock.mockReturnValue(
      buildSetup({
        selectedProvider: "claude",
        selectedModel: "claude-opus-4-7",
        selectedReasoningEffort: "medium",
      }),
    );
    useWorkItemTypeByKeyMock.mockReturnValue({
      workItemTypeDefinition: { key: "STANDARD" },
      isFetched: true,
    });
  });

  it("shows a machine-unreachable Alert and does not call onStarted when ping is not acknowledged", async () => {
    submitMachinePingViaPlatformMock.mockResolvedValue({
      ok: true,
      acknowledged: false,
    });

    const onStarted = vi.fn();
    renderSection(onStarted);
    const user = userEvent.setup();

    // Ping now lives on Submit Prompt (step 3), not on Next (step 2).
    await user.click(screen.getByTestId("stub-submit-prompt"));

    expect(onStarted).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        within(screen.getByTestId("stub-submit-prompt-area")).getByRole(
          "alert",
        ),
      ).toHaveTextContent(/not reachable/i),
    );
  });

  it("places setup launch errors beside Submit Prompt", () => {
    useAgentSetupMock.mockReturnValue(
      buildSetup({
        selectedProvider: "claude",
        selectedModel: "claude-opus-4-7",
        selectedReasoningEffort: "medium",
        error: "Agent session update was rejected.",
      }),
    );

    renderSection(vi.fn());

    expect(
      within(screen.getByTestId("stub-submit-prompt-area")).getByRole("alert"),
    ).toHaveTextContent("Agent session update was rejected.");
  });
});

describe("AgenticSetupSection worktree prop threading", () => {
  beforeEach(() => {
    globalThis.mswServer.use(
      http.get("*/api/local/repos", () =>
        HttpResponse.json({ machineId: "machine-1", bindings: [] }),
      ),
    );
    useAgentSetupMock.mockReset();
    submitMachinePingViaPlatformMock.mockReset();
    useProjectModeCatalogMock.mockReset();
    mockEmptyProjectModeCatalog();
    useWorkItemTypeByKeyMock.mockReturnValue({
      workItemTypeDefinition: { key: "STANDARD" },
      isFetched: true,
    });
  });

  it("forwards the worktree state to AgentSetupView", () => {
    useAgentSetupMock.mockReturnValue(
      buildSetup({
        selectedProvider: "claude",
        selectedModel: "claude-opus-4-7",
        selectedReasoningEffort: "medium",
        lockedWorktreeBranch: "feature/worktree",
      }),
    );

    renderSection(vi.fn());

    expect(screen.getByTestId("stub-worktree-branch")).toHaveTextContent(
      "feature/worktree",
    );
    expect(screen.getByTestId("stub-worktree-locked")).toHaveTextContent(
      "true",
    );
  });

  it("keeps the inherited Plan branch and lock visible at the section boundary", () => {
    useAgentSetupMock.mockReturnValue(
      buildSetup({
        selectedProvider: "claude",
        selectedModel: "claude-opus-4-7",
        selectedReasoningEffort: "medium",
        lockedWorktreeBranch: "plan/shared-branch",
      }),
    );

    renderSection(vi.fn(), { lockedWorktreeBranch: "plan/shared-branch" });

    expect(useAgentSetupMock).toHaveBeenCalledWith(
      expect.objectContaining({
        lockedWorktreeBranch: "plan/shared-branch",
      }),
    );
    expect(screen.getByTestId("stub-worktree-branch")).toHaveTextContent(
      "plan/shared-branch",
    );
    expect(screen.getByTestId("stub-worktree-locked")).toHaveTextContent(
      "true",
    );
  });

  it("fails closed while the selected work-item type is unresolved", () => {
    useWorkItemTypeByKeyMock.mockReturnValue({
      workItemTypeDefinition: undefined,
      isFetched: false,
    });
    useAgentSetupMock.mockReturnValue(buildSetup({}));

    renderSection(vi.fn());

    expect(screen.getByTestId("stub-compatible-methods")).toBeEmptyDOMElement();
  });

  it("preserves the full method catalog when the session has no work item", () => {
    useWorkItemTypeByKeyMock.mockReturnValue({
      workItemTypeDefinition: undefined,
      isFetched: false,
    });
    useAgentSetupMock.mockReturnValue(buildSetup({}));

    renderSection(vi.fn(), { taskData: null });

    expect(screen.getByTestId("stub-compatible-methods")).toHaveTextContent(
      "plan,open,quick,design,debug,split_by_service,split_by_function",
    );
  });
});

describe("AgenticSetupSection Add a service", () => {
  beforeEach(() => {
    globalThis.mswServer.use(
      http.get("*/api/local/repos", () =>
        HttpResponse.json({ machineId: "machine-1", bindings: [] }),
      ),
    );
    useAgentSetupMock.mockReset();
    showCreateServiceMock.mockReset();
    startWalkthroughMock.mockReset();
    exitWalkthroughMock.mockReset();
    useProjectModeCatalogMock.mockReset();
    mockEmptyProjectModeCatalog();
    useWorkItemTypeByKeyMock.mockReturnValue({
      workItemTypeDefinition: { key: "STANDARD" },
      isFetched: true,
    });
    useAgentSetupMock.mockReturnValue(
      buildSetup({
        selectedProvider: "claude",
        selectedModel: "claude-opus-4-7",
        selectedReasoningEffort: "medium",
      }),
    );
  });

  it("opens the Create Service modal for the project and starts the Add a service walkthrough", async () => {
    const onPromptSubmitted = vi.fn();
    renderSection(onPromptSubmitted);

    await userEvent.click(screen.getByTestId("stub-add-service"));

    expect(showCreateServiceMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ projectId: "proj-1" }),
    );
    expect(startWalkthroughMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: "Add a service" }),
    );
    expect(onPromptSubmitted).not.toHaveBeenCalled();
    expect(
      useAgentSetupMock.mock.results[0]?.value.start,
    ).not.toHaveBeenCalled();
  });

  it("ends the walkthrough when the modal closes", async () => {
    renderSection(vi.fn());
    await userEvent.click(screen.getByTestId("stub-add-service"));
    expect(exitWalkthroughMock).not.toHaveBeenCalled();

    showCreateServiceMock.mock.calls[0][0].onClose();

    expect(exitWalkthroughMock).toHaveBeenCalledOnce();
  });
});

describe("AgenticSetupSection design coverage", () => {
  type Artifact = { type: string; owner: string; linked?: boolean };

  const artifact = (type: string, owner: string, linked = false) => ({
    type,
    owner,
    linked,
  });
  const names: Record<string, string> = { near: "Near", outer: "Outer" };

  /** Answers the coverage query as the server would for these artifacts. */
  const serve = (
    artifacts: Artifact[],
    {
      fail = false,
      nearestFeature = "near" as string | null,
      beforeAnswer,
    }: {
      fail?: boolean;
      nearestFeature?: string | null;
      /** Awaited before each coverage answer, so a test can hold it open. */
      beforeAnswer?: () => Promise<void> | undefined;
    } = {},
  ) => {
    const reads: string[] = [];
    const presence = (id: string) => {
      const owned = (linked: boolean) =>
        artifacts
          .filter((entry) => entry.owner === id && entry.linked === linked)
          .map((entry) => ({
            __typename: "WorkItem",
            id: `${id}-${entry.type}`,
            type: entry.type,
          }));
      return {
        __typename: "WorkItem",
        id,
        children: owned(false),
        linkedItems: { __typename: "LinkedWorkItems", items: owned(true) },
      };
    };
    globalThis.mswServer.use(
      http.post("*/graphql", async ({ request }) => {
        const { operationName, variables } = (await request.clone().json()) as {
          operationName: string;
          variables: { id: string };
        };
        reads.push(operationName);
        if (operationName !== "GetDesignCoverage") {
          return;
        }
        await beforeAnswer?.();
        if (fail) {
          return HttpResponse.json({ errors: [{ message: "read refused" }] });
        }
        return HttpResponse.json({
          data: {
            workItem: {
              ...presence(variables.id),
              type: variables.id === "near" ? "FEATURE" : "STANDARD",
              nearestFeature: nearestFeature && {
                ...presence(nearestFeature),
                type: "FEATURE",
                name: names[nearestFeature],
              },
            },
          },
        });
      }),
    );
    return reads;
  };

  const renderFor = (type: string, id = "task-1", parentTaskId = "near") => {
    useWorkItemTypeByKeyMock.mockReturnValue({
      workItemTypeDefinition: { key: type },
      isFetched: true,
    });
    renderSection(vi.fn(), {
      taskData: {
        id,
        name: id === "near" ? "Near" : "Task 1",
        type,
        parentTaskId,
      } as WorkItemResponseDto,
    });
  };
  const coverage = () =>
    JSON.parse(screen.getByTestId("stub-design-coverage").textContent ?? "");

  beforeEach(() => {
    useAgentSetupMock.mockReset();
    useAgentSetupMock.mockReturnValue(
      buildSetup({
        selectedProvider: "claude",
        selectedModel: "claude-opus-4-7",
        selectedReasoningEffort: "medium",
      }),
    );
    useProjectModeCatalogMock.mockReset();
    mockEmptyProjectModeCatalog();
    globalThis.mswServer.use(
      http.get("*/api/local/repos", () =>
        HttpResponse.json({ machineId: "machine-1", bindings: [] }),
      ),
    );
  });

  it.each(["STANDARD", "BUG"])(
    "combines a %s item with its nearest Feature in one read",
    async (type) => {
      const reads = serve([
        artifact("DIAGRAM", "task-1"),
        artifact("mockup", "near", true),
      ]);

      renderFor(type);

      await waitFor(() =>
        expect(coverage()).toMatchObject({
          diagram: { on: "item" },
          mockup: { on: "feature", featureName: "Near" },
        }),
      );
      expect(reads.filter((name) => name === "GetDesignCoverage")).toHaveLength(
        1,
      );
    },
  );

  it("reports both missing for an item with no Feature", async () => {
    serve([], { nearestFeature: null });

    renderFor("STANDARD");

    await waitFor(() =>
      expect(coverage()).toMatchObject({ diagram: null, mockup: null }),
    );
  });

  it("checks only the Feature itself when a Feature is selected", async () => {
    serve([artifact("DIAGRAM", "near"), artifact("mockup", "outer")], {
      nearestFeature: "outer",
    });

    renderFor("FEATURE", "near", "outer");

    await waitFor(() =>
      expect(coverage()).toMatchObject({
        diagram: { on: "feature", featureName: "Near" },
        mockup: null,
      }),
    );
  });

  it("shows nothing, logs the cause and keeps launch available when a read fails", async () => {
    const logged = vi.spyOn(log, "error");
    serve([], { fail: true });

    renderFor("STANDARD");

    await waitFor(() =>
      expect(logged).toHaveBeenCalledWith(
        "data_hooks",
        "Design coverage read failed",
        expect.objectContaining({
          cause: expect.stringContaining("read refused"),
        }),
      ),
    );
    expect(coverage()).toBeNull();
    expect(screen.getByTestId("stub-submit-prompt")).toBeEnabled();
    logged.mockRestore();
  });

  it("hides coverage while a stale tab refetches, without blocking launch", async () => {
    const artifacts = [artifact("DIAGRAM", "task-1")];
    const gate: { held?: Promise<void> } = {};
    let release = () => {};
    const reads = serve(artifacts, { beforeAnswer: () => gate.held });

    renderFor("STANDARD");
    await waitFor(() =>
      expect(coverage()).toMatchObject({
        diagram: { on: "item" },
        mockup: null,
      }),
    );

    gate.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    artifacts.push(artifact("mockup", "task-1"));
    const afterStaleTime = Date.now() + DEFAULT_STALE_TIME_MS;
    const clock = vi.spyOn(Date, "now").mockReturnValue(afterStaleTime);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await waitFor(() =>
      expect(reads.filter((name) => name === "GetDesignCoverage")).toHaveLength(
        2,
      ),
    );
    expect(coverage()).toBeNull();
    expect(screen.getByTestId("stub-submit-prompt")).toBeEnabled();

    release();
    await waitFor(() =>
      expect(coverage()).toMatchObject({
        diagram: { on: "item" },
        mockup: { on: "item" },
      }),
    );
    clock.mockRestore();
  });

  it("reads no coverage when System Design is not offered", () => {
    const reads = serve([]);

    renderFor("MARKETING");

    expect(coverage()).toBeNull();
    expect(reads).not.toContain("GetDesignCoverage");
  });
});
