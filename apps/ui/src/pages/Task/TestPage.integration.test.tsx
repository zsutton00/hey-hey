import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  AgentSessionCurrentState,
  WorkItemTypeRole,
  WorkStatus,
  type TaskResponseDto,
  type WorkItemTypeDefinitionDto,
} from "@hey-hey/contracts/api";
import {
  ActionsCapsuleProvider,
  buildDefaultSurfaceSelection,
  resetCapabilityCatalogForTests,
  setCapabilityCatalogForTests,
  useActionsCapsule,
  type AgentSessionLaunchBinding,
} from "@hey-hey/ui-common/components";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { triageCatalog } from "../../test/openItemsTriageStart";
import { TaskPageView, type TaskPageViewProps } from "./TaskPageView";

const mocks = vi.hoisted(() => ({
  freshness: vi.fn(),
  leafFreshness: vi.fn(),
  launch: vi.fn(),
  navigate: vi.fn(),
  launcher: vi.fn(),
  history: vi.fn(),
  latestReports: vi.fn(),
  workItems: vi.fn(),
  monitorStart: vi.fn(),
  suiteResult: vi.fn(),
  suiteLeaves: vi.fn(),
  suiteRuns: vi.fn(),
  statusChange: vi.fn(),
  readServiceNeeds: vi.fn(),
  servicePlaces: vi.fn(),
  monitorType: vi.fn(),
}));

const machine = vi.hoisted(() => ({
  selectedMachine: {
    machineId: "local-cli",
    bindings: [
      { serviceId: "docs" },
      { serviceId: "web" },
      { serviceId: "e2e" },
    ],
  },
  executionReadyMachines: [{ machineId: "local-cli" }],
  isReady: true,
}));

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => mocks.navigate,
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("motion/react", () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  motion: {
    div: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  },
}));

type ReadViewSection = { key: string; schemaRef?: string };

vi.mock("@hey-hey/ui-common/components", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/components")>()),
  CapsuleAction: () => null,
  DiscussCapsuleAction: () => null,
  DependentFutures: () => null,
  MockupUxFlows: () => null,
  InteractionComponent: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  WorkItemUnsavedChangesBridge: ({
    children,
  }: {
    children: React.ReactNode;
  }) => <>{children}</>,
  WorkItemEditor: () => <div data-testid="work-item-editor" />,
  TestRequirementCitationsSection: ({
    changedKeys,
  }: {
    changedKeys?: ReadonlySet<string>;
  }) => (
    <div
      data-testid="checked-items"
      data-changed={[...(changedKeys ?? [])].join(",")}
    />
  ),
  TestFreshnessIndicator: () => null,
  WorkItemMetadata: ({
    fields,
  }: {
    fields: { status?: { value: string; onChange: (v: string) => void } };
  }) =>
    fields.status ? (
      <select
        data-testid="status-field"
        value={fields.status.value}
        onChange={(event) => fields.status?.onChange(event.target.value)}
      >
        {["Draft", "Ready", "Paused", "ACTIVE", "BACKLOG"].map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    ) : null,
  // Renders each declared section through the page's own renderer.
  WorkItemReadView: ({
    sections,
    sectionSelection,
    renderSection,
  }: {
    sections?: { key: string; content: string }[];
    sectionSelection: { sections: ReadViewSection[] };
    renderSection: (section: ReadViewSection, value: string) => React.ReactNode;
  }) => (
    <>
      {sectionSelection.sections.map((section) => {
        const value =
          sections?.find((candidate) => candidate.key === section.key)
            ?.content ?? "";
        const custom = renderSection(section, value);
        return (
          <React.Fragment key={section.key}>
            {custom === undefined ? (
              <div data-testid="read-section" data-section-key={section.key} />
            ) : (
              custom
            )}
          </React.Fragment>
        );
      })}
    </>
  ),
  useLaunchAgentSession: mocks.launcher,
  useMachineResolution: () => machine,
  useItemMonitorKinds: () => [{ key: "TEST" }],
  useMonitorStart: mocks.monitorStart,
  useSuiteTestResult: mocks.suiteResult,
  useSuiteLeaves: mocks.suiteLeaves,
  useSuiteMonitorRuns: mocks.suiteRuns,
}));

vi.mock("@hey-hey/ui-common/data", () => ({
  useProposals: () => ({ pagination: { total: 0 } }),
  useWorkItemStatusVocabularies: () => ({ definitions: [], statusOptions: [] }),
  useReportHistory: mocks.history,
  useReports: mocks.latestReports,
  useAgentSessionCurrentState: () => ({
    currentState: AgentSessionCurrentState.Idle,
    revision: 0,
  }),
  useConfirmTestFreshness: () => vi.fn(),
  useLeafTestFreshness: mocks.leafFreshness,
  useTestRunFreshness: () => mocks.freshness,
  useTestRunServiceNeedsReader: () => mocks.readServiceNeeds,
  useServices: () => ({
    services: [{ id: "docs" }, { id: "web" }, { id: "e2e" }],
    isLoading: false,
  }),
  useWorkItems: mocks.workItems,
  useWorkItemTypeByKey: mocks.monitorType,
}));

// The Run dialog lives in the shared package and reads these from their own modules.
vi.mock(
  "../../../../../packages/ui-common/src/components/AgentSession/operations/useLaunchAgentSession",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useLaunchAgentSession: mocks.launcher,
  }),
);
vi.mock(
  "../../../../../packages/ui-common/src/components/AgentSession/runtime/coding/useMachineResolution",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useMachineResolution: () => machine,
  }),
);
vi.mock(
  "../../../../../packages/ui-common/src/data/hooks/useReportHistory",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useReportHistory: mocks.history,
  }),
);
vi.mock(
  "../../../../../packages/ui-common/src/data/hooks/useReports",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useReports: mocks.latestReports,
  }),
);
vi.mock(
  "../../../../../packages/ui-common/src/data/hooks/useAgentSessionCurrentState",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useAgentSessionCurrentState: () => ({
      currentState: AgentSessionCurrentState.Idle,
      revision: 0,
    }),
  }),
);
vi.mock(
  "../../../../../packages/ui-common/src/data/hooks/useTestRunFreshness",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useConfirmTestFreshness: () => vi.fn(),
    useLeafTestFreshness: mocks.leafFreshness,
    useTestRunFreshness: () => mocks.freshness,
  }),
);
vi.mock(
  "../../../../../packages/ui-common/src/data/hooks/useTestRunServiceNeeds",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useTestRunServiceNeedsReader: () => mocks.readServiceNeeds,
  }),
);
vi.mock(
  "../../../../../packages/ui-common/src/data/hooks/useServices",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useServices: () => ({
      services: [
        { id: "docs", name: "Docs" },
        { id: "web", name: "Storefront" },
        { id: "e2e", name: "Storefront tests" },
      ],
      isLoading: false,
    }),
  }),
);
// What the chosen machine reports about each Service's folders.
vi.mock(
  "../../../../../packages/ui-common/src/components/AgentSession/runtime/hooks/useServicePlaces",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useServicePlaces: mocks.servicePlaces,
  }),
);
vi.mock(
  "../../../../../packages/ui-common/src/components/AgentSession/runtime/hooks/useServicePlacesMachine",
  () => ({
    useServicePlacesMachine: () => ({ machinesQuery: {}, machine: null }),
  }),
);
vi.mock(
  "../../../../../packages/ui-common/src/data/hooks/useWorkItemTypes",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useWorkItemTypeByKey: mocks.monitorType,
  }),
);

vi.mock("@hey-hey/ui-common/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/context")>()),
  TrackingProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("../../components/Layout", () => ({
  MetadataPanel: () => null,
  DetailPageContainer: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  DetailPageBody: ({ content }: { content: React.ReactNode }) => <>{content}</>,
  DetailPageHeader: ({
    title,
    metadataComponent,
  }: {
    title: React.ReactNode;
    metadataComponent?: React.ReactNode;
  }) => (
    <header data-testid="page-header">
      <h1>{title}</h1>
      {metadataComponent}
    </header>
  ),
  DetailPageTabs: ({
    tabs,
    onChange,
  }: {
    tabs: { value: string; label: string }[];
    onChange: (value: string) => void;
  }) => (
    <nav data-testid="page-tabs">
      {tabs.map((tab) => (
        <button
          key={tab.value}
          type="button"
          data-tab-value={tab.value}
          onClick={() => onChange(tab.value)}
        >
          {tab.label}
        </button>
      ))}
    </nav>
  ),
}));
vi.mock("../../components/TaskBreadcrumbs", () => ({
  TaskBreadcrumbs: () => null,
}));
vi.mock("./TaskDetailSidebar", () => ({ TaskDetailSidebar: () => null }));
vi.mock("./SetReadyActionCapsule", () => ({
  SetReadyActionCapsule: () => null,
}));
vi.mock("../../components/Tabs/ConversationListTab", () => ({
  ConversationListTab: () => null,
}));

const CITATIONS_REF = "#/components/schemas/TestRequirementCitations";
const leafSections: ReadViewSection[] = [
  { key: "steps" },
  { key: "expectedOutcome" },
  { key: "purpose" },
  { key: "scope" },
  { key: "requirements", schemaRef: CITATIONS_REF },
];

const testType = {
  key: "TEST",
  name: "Test",
  role: WorkItemTypeRole.WorkItem,
  statuses: [
    { name: "Draft", meaning: { kind: "CUSTOM", text: "Still being written" } },
    { name: "Ready", meaning: { kind: "CUSTOM", text: "Ready to run" } },
    {
      name: "Paused",
      meaning: { kind: "CUSTOM", text: "Not being run for now" },
    },
  ],
} as unknown as WorkItemTypeDefinitionDto;
const monitorType = {
  key: "TASK_MONITOR",
  name: "Task Monitor",
  role: WorkItemTypeRole.Monitor,
  statuses: [],
} as unknown as WorkItemTypeDefinitionDto;
const standardType = {
  key: "STANDARD",
  name: "Task",
  role: WorkItemTypeRole.WorkItem,
  statuses: [{ key: "ACTIVE" }, { key: "BACKLOG" }],
} as unknown as WorkItemTypeDefinitionDto;

/** The project's Test monitor kind, as its TASK_MONITOR type declares it. */
const testMonitorKind = (allowedRuntimeProviders: string[]) => ({
  workItemTypeDefinition: {
    capabilities: {
      monitorKinds: [
        {
          key: "test",
          allowedRuntimeProviders,
          allowedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
        },
      ],
    },
  },
  isFetched: true,
  error: null,
});

const RUNTIME = "test-run-runtime";

/** Picks one runtime field in the run dialog's picker. */
const choose = async (
  field: "provider" | "model" | "effort",
  option: string,
) => {
  const control = await screen.findByTestId(`${RUNTIME}-${field}-select`);
  await userEvent.click(within(control).getByRole("combobox"));
  await userEvent.click(
    await screen.findByTestId(`${RUNTIME}-${field}-option-${option}`),
  );
};

/** Clicks Run once the dialog knows where the Test can work. */
const clickRun = async () => {
  await waitFor(() =>
    expect(screen.getByTestId("test-run-start")).toBeEnabled(),
  );
  fireEvent.click(screen.getByTestId("test-run-start"));
};

/** Picks a branch in the dialog's Branch or worktree field. */
const choosePlace = async (branch: string) => {
  const field = await screen.findByTestId("work-in");
  await userEvent.click(within(field).getByRole("combobox"));
  await userEvent.click(
    await screen.findByRole("option", { name: new RegExp(branch) }),
  );
};

/** What the run was launched with, and the start request it sends. */
const launched = () => {
  const [request, binding] = mocks.launch.mock.calls[0] as [
    { prompt: string },
    AgentSessionLaunchBinding,
  ];
  const [current] = mocks.launcher.mock.calls.at(-1) as [
    AgentSessionLaunchBinding,
  ];
  return {
    binding,
    start: current.start.payload(request.prompt, "conversation"),
  };
};

const mainFolder = (serviceId: string) => ({ serviceId, kind: "MAIN_FOLDER" });
const checkoutWorktree = {
  serviceId: "e2e",
  kind: "WORKTREE",
  branch: "tests/checkout",
  newBranch: false,
};

/** The runtime the run was launched with. */
const launchedRuntime = () =>
  (mocks.launch.mock.calls[0]?.[1] as AgentSessionLaunchBinding).runtime;

const workItem = (overrides: Partial<TaskResponseDto>): TaskResponseDto =>
  ({
    id: "checkout",
    name: "Checkout",
    type: "TEST",
    status: "Ready",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-28T10:00:00.000Z",
    sections: [{ key: "requirements", content: '{"citations":[]}' }],
    ...overrides,
  }) as TaskResponseDto;

const report = (
  id: string,
  outcome: "PASSED" | "FAILED",
  createdAt: string,
) => ({
  id,
  createdAt,
  payload: {
    reportType: "TEST_REPORT",
    testId: "checkout",
    testVersion: "2026-11-28T10:00:00.000Z",
    target: "https://staging.example.com",
    outcome,
    failureReason: outcome === "FAILED" ? "Confirmation did not appear." : null,
  },
});

function ScreenButtons() {
  const { screenButtons } = useActionsCapsule();
  return (
    <div data-testid="screen-buttons">
      {screenButtons.map((button) => (
        <button
          key={button.key}
          type="button"
          data-testid="screen-button"
          data-label={button.label}
          disabled={button.disabled}
          onClick={button.onClick}
        >
          {button.label}
        </button>
      ))}
    </div>
  );
}

function Page({
  task,
  type,
}: {
  task: TaskResponseDto;
  type: WorkItemTypeDefinitionDto;
}) {
  const [activeTab, setActiveTab] = useState("task");
  const isTest = type.key === "TEST";
  const props = {
    organizationId: "organization",
    projectId: "project",
    initiativeId: "",
    taskId: task.id,
    task,
    parent: null,
    children: [],
    project: { id: "project" },
    taskWithServiceRelations: null,
    taskServiceIds: [],
    workItemTypeDefinition: type,
    isBuiltInTest: isTest,
    workItemSectionSelection: {
      status: "resolved",
      typeKey: type.key,
      sections: isTest ? leafSections : [{ key: "description" }],
    },
    workItemTypeDefinitions: new Map([
      ["TEST", testType],
      ["TASK_MONITOR", monitorType],
    ]),
    activeWorkItemTypeDefinitions: new Map([
      ["TEST", testType],
      ["TASK_MONITOR", monitorType],
    ]),
    isPlatformAdmin: false,
    isTaskLoading: false,
    isRefining: false,
    isUpdatingTaskServices: false,
    childTaskCount: 0,
    codingSessionCount: 0,
    agentSessionCount: 0,
    taskGenerationAction: {},
    featureAncestors: [],
    relatedEntities: [],
    proposals: [],
    relationshipEntityId: task.id,
    relationshipEntityType: "task",
    conversationPathForId: (id: string) => id,
    allowedChildTypes: isTest ? ["TEST", "TASK_MONITOR"] : [],
    activeTab,
    activeType: null,
    isEditing: false,
    isNewTaskModalOpen: false,
    isCreatingChildTask: false,
    isDeleteDialogOpen: false,
    isDeletingTask: false,
    isTreeVisible: false,
    onEdit: vi.fn(),
    onTabChange: (value: string) => setActiveTab(value),
    onTitleChange: vi.fn(),
    onStatusChange: mocks.statusChange,
    onPriorityChange: vi.fn(),
    onDueDateChange: vi.fn(),
    onAssigneeChange: vi.fn(),
    onTaskServicesChange: vi.fn(),
    onOpenNewTaskModal: vi.fn(),
    onCloseNewTaskModal: vi.fn(),
    onSubmitNewTask: vi.fn(),
    onDeleteClick: vi.fn(),
    onCancelDelete: vi.fn(),
    onConfirmDelete: vi.fn(),
    onToggleTree: vi.fn(),
  } as unknown as TaskPageViewProps;

  return <TaskPageView {...props} />;
}

const queryClient = new QueryClient();
const pageTree = (
  task: TaskResponseDto,
  type: WorkItemTypeDefinitionDto = testType,
) => (
  <QueryClientProvider client={queryClient}>
    <MemoryRouter>
      <ActionsCapsuleProvider>
        <ScreenButtons />
        <Page task={task} type={type} />
      </ActionsCapsuleProvider>
    </MemoryRouter>
  </QueryClientProvider>
);
const view = (
  task: TaskResponseDto,
  type: WorkItemTypeDefinitionDto = testType,
) => render(pageTree(task, type));

const tabValues = () =>
  Array.from(
    screen.getByTestId("page-tabs").querySelectorAll("button"),
    (tab) => tab.dataset.tabValue,
  );
const screenButtonLabels = () =>
  screen
    .queryAllByTestId("screen-button")
    .map((button) => button.dataset.label);
const openTab = (value: string) =>
  fireEvent.click(
    screen
      .getByTestId("page-tabs")
      .querySelector(`[data-tab-value="${value}"]`)!,
  );

describe("Test and suite pages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetCapabilityCatalogForTests();
    setCapabilityCatalogForTests(triageCatalog);
    mocks.monitorType.mockReturnValue(
      testMonitorKind(["claude", "codex", "opencode", "antigravity"]),
    );
    // The Test checks work on `web`, which `e2e` is recorded as testing.
    mocks.readServiceNeeds.mockResolvedValue({
      underTest: ["web"],
      testerIds: ["e2e"],
    });
    mocks.servicePlaces.mockImplementation(
      ({ serviceIds }: { serviceIds: string[] }) => ({
        status: "ready",
        byServiceId: Object.fromEntries(
          serviceIds.map((serviceId) => [
            serviceId,
            {
              status: "ready",
              mainFolder: { path: `/code/${serviceId}`, branch: "main" },
              worktrees: [
                {
                  path: `/code/${serviceId}/.worktrees/checkout`,
                  branch: "tests/checkout",
                },
              ],
              recentBranches: [],
              branchMatches: [],
              branchMatchesTruncated: false,
            },
          ]),
        ),
        searching: false,
        searchError: null,
      }),
    );
    mocks.leafFreshness.mockReturnValue({
      data: {
        revision: "v1",
        changedItems: [],
        scriptState: "NONE",
      },
      refetch: vi.fn(),
    });
    mocks.freshness.mockResolvedValue({
      revision: "v1",
      changedItems: [],
      scriptState: "NONE",
    });
    mocks.history.mockReturnValue({
      reports: [],
      isFetched: true,
      markStale: vi.fn(),
    });
    mocks.latestReports.mockReturnValue({
      reports: [],
      isFetched: true,
      isFetching: false,
    });
    mocks.workItems.mockReturnValue({ workItems: [], isLoading: false });
    mocks.launch.mockResolvedValue({
      ok: true,
      session: { id: "run-session" },
    });
    mocks.launcher.mockReturnValue({
      launch: mocks.launch,
      resetLaunch: vi.fn(),
    });
    mocks.monitorStart.mockReturnValue({
      start: vi.fn(),
      creating: false,
      error: null,
      unlinkedMonitorId: null,
      canStart: true,
      unavailableReason: null,
    });
    mocks.suiteResult.mockReturnValue({
      status: "ready",
      result: { outcome: "FAILED", total: 3, passed: 1, failed: 1, notRun: 1 },
      leaves: [],
      notRunTests: [],
    });
    mocks.suiteLeaves.mockReturnValue({
      data: { ids: [], names: new Map() },
      isError: false,
    });
    mocks.suiteRuns.mockReturnValue({ data: [], isError: false });
  });

  it("shows a never-run leaf with only its result and script state in the header, and status on Admin", async () => {
    view(workItem({ isTestSuite: false }));

    const header = screen.getByTestId("page-header");
    expect(within(header).getByTestId("test-latest-result")).toHaveAttribute(
      "data-outcome",
      "NEVER_RUN",
    );
    expect(within(header).getByTestId("test-script-state")).toHaveAttribute(
      "data-state",
      "NONE",
    );
    expect(within(header).queryByTestId("status-field")).toBeNull();
    expect(tabValues().slice(0, 5)).toEqual([
      "task",
      "runs",
      "monitor",
      "conversations",
      "admin",
    ]);
    expect(screen.getByTestId("test-script-section")).toHaveTextContent(
      "testPage.scriptEmpty",
    );

    openTab("admin");
    expect(screen.getByTestId("status-field")).toHaveValue("Ready");
    fireEvent.change(screen.getByTestId("status-field"), {
      target: { value: "Paused" },
    });
    expect(mocks.statusChange).toHaveBeenCalledWith("Paused");
    await waitFor(() =>
      expect(screenButtonLabels()).toEqual([
        "testPage.run",
        "testPage.runWithOthers",
      ]),
    );
  });

  it("runs the leaf from the Run dialog with guidance, given only the Services it tests and what tests them", async () => {
    view(workItem({ isTestSuite: false }));

    fireEvent.click(
      await screen.findByRole("button", { name: "testPage.run" }),
    );
    const dialog = await screen.findByTestId("test-run-dialog");
    await screen.findByTestId(`${RUNTIME}-catalog-ready`);
    fireEvent.change(
      within(dialog)
        .getByTestId("test-run-guidance")
        .querySelector("textarea")!,
      {
        target: { value: "Use the staging app." },
      },
    );
    await clickRun();

    await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
    const [request] = mocks.launch.mock.calls[0];
    const [binding] = mocks.launcher.mock.calls.at(-1) as [
      AgentSessionLaunchBinding,
    ];
    expect(binding.start.payload(request.prompt, "conversation")).toEqual({
      promptType: "test_runner",
      testRun: { targetItemId: "checkout", guidance: "Use the staging app." },
    });
    const launched = mocks.launch.mock
      .calls[0]?.[1] as AgentSessionLaunchBinding;
    expect(launched.session).toMatchObject({
      serviceIds: ["e2e", "web"],
      launchServiceId: "e2e",
    });
    // Nothing was changed, so the run uses the machine's default runtime.
    const machineDefault = buildDefaultSurfaceSelection()!;
    expect(launched.runtime).toMatchObject({
      provider: machineDefault.provider,
      model: machineDefault.model,
      reasoningEffort: machineDefault.reasoningEffort,
    });
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(
        expect.stringContaining("/resolve-agent-session-by-id/"),
      ),
    );
  });

  it("leaves the choice between two bound testers to the agent", async () => {
    // Both testers are bound on this machine; the Test fits only one of them.
    mocks.readServiceNeeds.mockResolvedValue({
      underTest: ["web"],
      testerIds: ["e2e", "docs"],
    });
    view(workItem({ isTestSuite: false }));

    fireEvent.click(
      await screen.findByRole("button", { name: "testPage.run" }),
    );
    await screen.findByTestId(`${RUNTIME}-catalog-ready`);
    await clickRun();

    await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
    const launched = mocks.launch.mock
      .calls[0]?.[1] as AgentSessionLaunchBinding;
    expect(launched.session).toMatchObject({
      serviceIds: ["web"],
      launchServiceId: "web",
    });
  });

  it("runs the leaf with no Service when none is known for it", async () => {
    mocks.readServiceNeeds.mockResolvedValue({ underTest: [], testerIds: [] });
    view(workItem({ isTestSuite: false }));

    fireEvent.click(
      await screen.findByRole("button", { name: "testPage.run" }),
    );
    await screen.findByTestId(`${RUNTIME}-catalog-ready`);
    await clickRun();

    await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
    const launched = mocks.launch.mock
      .calls[0]?.[1] as AgentSessionLaunchBinding;
    expect(launched.session.serviceIds).toBeUndefined();
    expect(launched.session.launchServiceId).toBeUndefined();
  });

  it("checks a behind Test in the Run dialog and runs anyway with the reviewed comparison", async () => {
    const behind = {
      revision: "v2",
      changedItems: [
        {
          label: "Checkout mockup",
          item: { itemId: "mockup", part: "CONTENT" },
        },
      ],
      scriptState: "OLDER",
      scriptVersion: "2026-11-01T00:00:00.000Z",
      scriptPath: "tests/checkout.spec.ts",
      scriptCommit: "4f2a91c",
    };
    mocks.leafFreshness.mockReturnValue({ data: behind, refetch: vi.fn() });
    mocks.freshness.mockResolvedValue(behind);
    view(workItem({ isTestSuite: false }));

    expect(screen.getByTestId("test-review-banner")).toBeVisible();
    expect(screen.getByTestId("test-script-banner")).toBeVisible();
    expect(screen.getByTestId("checked-items")).toHaveAttribute(
      "data-changed",
      "item:mockup:CONTENT",
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "testPage.run" }),
    );
    await clickRun();
    expect(
      await screen.findByTestId("test-run-freshness-check"),
    ).toHaveTextContent("testRun.changedItem");
    expect(mocks.launch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("test-run-anyway"));
    await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
    const [binding] = mocks.launcher.mock.calls.at(-1) as [
      AgentSessionLaunchBinding,
    ];
    expect(binding.start.payload("", "conversation")).toMatchObject({
      testRun: { acceptedFreshnessRevision: "v2" },
    });
  });

  it("runs the leaf with the provider, model and effort the person picks", async () => {
    view(workItem({ isTestSuite: false }));

    fireEvent.click(
      await screen.findByRole("button", { name: "testPage.run" }),
    );
    await choose("provider", "codex");
    await choose("model", "gpt-6-luna");
    await choose("effort", "high");
    await clickRun();

    await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
    expect(launchedRuntime()).toMatchObject({
      provider: "codex",
      model: "gpt-6-luna",
      reasoningEffort: "high",
      fastMode: false,
      config: { model: "gpt-6-luna", effort: "high" },
    });
  });

  it.each([
    ["test-run-anyway", undefined],
    ["test-run-regenerate", "REGENERATE"],
  ])(
    "keeps the picked runtime, place and guidance through the check before running (%s)",
    async (button, scriptAction) => {
      const behind = {
        revision: "v2",
        changedItems: [],
        scriptState: "OLDER",
        scriptVersion: "2026-11-01T00:00:00.000Z",
        scriptPath: "tests/checkout.spec.ts",
        scriptCommit: "4f2a91c",
      };
      mocks.leafFreshness.mockReturnValue({ data: behind, refetch: vi.fn() });
      mocks.freshness.mockResolvedValue(behind);
      view(workItem({ isTestSuite: false }));

      fireEvent.click(
        await screen.findByRole("button", { name: "testPage.run" }),
      );
      await choose("provider", "codex");
      await choose("model", "gpt-6-sol");
      await choose("effort", "low");
      await choosePlace("tests/checkout");
      fireEvent.change(
        screen.getByTestId("test-run-guidance").querySelector("textarea")!,
        { target: { value: "Use the staging app." } },
      );
      await clickRun();
      await screen.findByTestId("test-run-freshness-check");
      expect(mocks.launch).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId(button));
      await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
      expect(launchedRuntime()).toMatchObject({
        provider: "codex",
        model: "gpt-6-sol",
        reasoningEffort: "low",
      });
      expect(launched().binding.places?.servicePlaceChoices).toEqual([
        checkoutWorktree,
        mainFolder("web"),
      ]);
      const [request] = mocks.launch.mock.calls[0];
      expect(request.prompt).toBe("Use the staging app.");
      const [binding] = mocks.launcher.mock.calls.at(-1) as [
        AgentSessionLaunchBinding,
      ];
      expect(binding.start.payload(request.prompt, "conversation")).toEqual({
        promptType: "test_runner",
        testRun: {
          targetItemId: "checkout",
          acceptedFreshnessRevision: "v2",
          guidance: "Use the staging app.",
          ...(scriptAction ? { scriptAction } : {}),
        },
      });
    },
  );

  it("runs where the testing repository's main folder is unless the person picks another place", async () => {
    view(workItem({ isTestSuite: false }));
    const openRun = async () =>
      fireEvent.click(
        await screen.findByRole("button", { name: "testPage.run" }),
      );

    await openRun();
    const place = await screen.findByTestId("services-work-in");
    // Only the repository that holds the tests asks; the one it reads does not.
    expect(place).toHaveTextContent("Storefront tests");
    expect(within(place).getAllByTestId("work-in")).toHaveLength(1);
    expect(within(place).getByRole("combobox")).toHaveValue(
      "main · main folder",
    );

    // An unaccepted new worktree name holds the run.
    await userEvent.click(
      within(place).getByRole("button", { name: /New worktree/ }),
    );
    expect(screen.getByTestId("test-run-start")).toBeDisabled();
    await userEvent.click(screen.getByTestId("work-in-new-cancel"));

    // A place picked in an opening that was cancelled is not carried over.
    await choosePlace("tests/checkout");
    fireEvent.click(screen.getByRole("button", { name: "testPage.cancel" }));
    await openRun();
    await clickRun();

    await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
    const servicePlaceChoices = [mainFolder("e2e"), mainFolder("web")];
    const { binding } = launched();
    expect(binding.places).toEqual({ servicePlaceChoices });
    expect(binding.runtime.config).toMatchObject({ servicePlaceChoices });
  });

  it("holds Run while the testing repository's places cannot be read", async () => {
    mocks.servicePlaces.mockReturnValue({
      status: "unavailable",
      message: "The machine did not answer.",
    });
    view(workItem({ isTestSuite: false }));

    fireEvent.click(
      await screen.findByRole("button", { name: "testPage.run" }),
    );
    expect(
      await screen.findByTestId("services-work-in-unavailable"),
    ).toBeVisible();
    await screen.findByTestId(`${RUNTIME}-catalog-ready`);
    expect(screen.getByTestId("test-run-start")).toBeDisabled();
  });

  it.each([
    ["the script banner", "test-script-banner-regenerate", "OLDER"],
    ["the Script section", "test-script-regenerate", "CURRENT"],
  ])(
    "regenerates from %s only once Run is clicked, in the place chosen",
    async (_from, button, scriptState) => {
      const comparison = {
        revision: "v3",
        changedItems: [],
        scriptState,
        scriptVersion: "2026-11-01T00:00:00.000Z",
        scriptPath: "tests/checkout.spec.ts",
        scriptCommit: "4f2a91c",
      };
      mocks.leafFreshness.mockReturnValue({
        data: comparison,
        refetch: vi.fn(),
      });
      mocks.freshness.mockResolvedValue(comparison);
      view(workItem({ isTestSuite: false }));

      fireEvent.click(screen.getByTestId(button));
      await choosePlace("tests/checkout");
      expect(mocks.launch).not.toHaveBeenCalled();

      await clickRun();
      await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId("test-run-freshness-check")).toBeNull();
      const { binding, start } = launched();
      expect(binding.places?.servicePlaceChoices).toContainEqual(
        checkoutWorktree,
      );
      expect(start).toMatchObject({
        testRun: {
          scriptAction: "REGENERATE",
          acceptedFreshnessRevision: "v3",
        },
      });
    },
  );

  it("does not regenerate from the ordinary Run after Regenerate script was cancelled", async () => {
    const comparison = {
      revision: "v3",
      changedItems: [],
      scriptState: "CURRENT",
      scriptVersion: "2026-11-01T00:00:00.000Z",
      scriptPath: "tests/checkout.spec.ts",
    };
    mocks.leafFreshness.mockReturnValue({ data: comparison, refetch: vi.fn() });
    mocks.freshness.mockResolvedValue(comparison);
    view(workItem({ isTestSuite: false }));

    expect(screen.getByTestId("test-script-section")).toHaveTextContent(
      "testRun.scriptNotSaved",
    );
    fireEvent.click(screen.getByTestId("test-script-regenerate"));
    await screen.findByTestId("work-in");
    fireEvent.click(screen.getByRole("button", { name: "testPage.cancel" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "testPage.run" }),
    );
    await clickRun();

    await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
    expect(launched().start).toEqual({
      promptType: "test_runner",
      testRun: { targetItemId: "checkout" },
    });
  });

  it("asks only about what the Test checks when regenerating a script that is also behind", async () => {
    const comparison = {
      revision: "v4",
      changedItems: [
        {
          label: "Checkout mockup",
          item: { itemId: "mockup", part: "CONTENT" },
        },
      ],
      scriptState: "OLDER",
      scriptVersion: "2026-11-01T00:00:00.000Z",
      scriptPath: "tests/checkout.spec.ts",
      scriptCommit: "4f2a91c",
    };
    mocks.leafFreshness.mockReturnValue({ data: comparison, refetch: vi.fn() });
    mocks.freshness.mockResolvedValue(comparison);
    view(workItem({ isTestSuite: false }));

    fireEvent.click(screen.getByTestId("test-script-banner-regenerate"));
    await clickRun();
    const check = await screen.findByTestId("test-run-freshness-check");
    expect(check).toHaveTextContent("testRun.changedItem");
    expect(check).not.toHaveTextContent("testRun.scriptOlder");
    expect(screen.queryByTestId("test-run-anyway")).toBeNull();

    fireEvent.click(screen.getByTestId("test-run-regenerate"));
    await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
    expect(launched().start).toMatchObject({
      testRun: { scriptAction: "REGENERATE", acceptedFreshnessRevision: "v4" },
    });
  });

  it("offers only the providers the project's Test monitor kind allows", async () => {
    mocks.monitorType.mockReturnValue(testMonitorKind(["claude", "codex"]));
    view(workItem({ isTestSuite: false }));

    fireEvent.click(
      await screen.findByRole("button", { name: "testPage.run" }),
    );
    const control = await screen.findByTestId(`${RUNTIME}-provider-select`);
    await userEvent.click(within(control).getByRole("combobox"));

    expect(
      await screen.findByTestId(`${RUNTIME}-provider-option-codex`),
    ).toBeVisible();
    expect(
      screen.queryByTestId(`${RUNTIME}-provider-option-opencode`),
    ).toBeNull();
  });

  it("offers no runtime while the Test limits cannot be read, then only the allowed ones after a retry", async () => {
    const refetch = vi.fn();
    mocks.monitorType.mockReturnValue({
      workItemTypeDefinition: undefined,
      isFetched: false,
      error: new Error("limits unavailable"),
      refetch,
    });
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const task = workItem({ isTestSuite: false });
    const { rerender } = view(task);

    fireEvent.click(
      await screen.findByRole("button", { name: "testPage.run" }),
    );
    const dialog = await screen.findByTestId("test-run-dialog");
    expect(
      await within(dialog).findByTestId(`${RUNTIME}-limits-error`),
    ).toBeVisible();
    expect(screen.queryByTestId(`${RUNTIME}-provider-select`)).toBeNull();
    expect(within(dialog).getByTestId("test-run-start")).toBeDisabled();

    fireEvent.click(
      screen.getByRole("button", { name: "testRun.limitsRetry" }),
    );
    expect(refetch).toHaveBeenCalled();

    mocks.monitorType.mockReturnValue(testMonitorKind(["claude", "codex"]));
    rerender(pageTree(task));
    const control = await screen.findByTestId(`${RUNTIME}-provider-select`);
    await userEvent.click(within(control).getByRole("combobox"));
    expect(
      await screen.findByTestId(`${RUNTIME}-provider-option-codex`),
    ).toBeVisible();
    expect(
      screen.queryByTestId(`${RUNTIME}-provider-option-opencode`),
    ).toBeNull();
    warn.mockRestore();
  });

  it("lists a leaf's past runs newest first on its Runs tab, or says it has not run", () => {
    const { unmount } = view(workItem({ isTestSuite: false }));
    openTab("runs");
    expect(screen.getByTestId("test-result-history")).toHaveTextContent(
      "testRun.historyEmpty",
    );
    unmount();

    mocks.history.mockReturnValue({
      reports: [
        report("older", "PASSED", "2026-11-21T12:00:00.000Z"),
        report("newer", "FAILED", "2026-11-30T08:00:00.000Z"),
      ],
      isFetched: true,
      markStale: vi.fn(),
    });
    view(workItem({ isTestSuite: false }));
    expect(screen.getByTestId("test-latest-result")).toHaveAttribute(
      "data-outcome",
      "PASSED",
    );
    openTab("runs");
    expect(
      screen
        .getAllByTestId("test-result-history-entry")
        .map((entry) => entry.dataset.reportId),
    ).toEqual(["newer", "older"]);
  });

  it("opens Test monitor setup from Run with others", async () => {
    const start = vi.fn();
    mocks.monitorStart.mockReturnValue({
      start,
      creating: false,
      error: null,
      unlinkedMonitorId: null,
      canStart: true,
      unavailableReason: null,
    });
    view(workItem({ isTestSuite: false }));

    fireEvent.click(
      await screen.findByRole("button", { name: "testPage.runWithOthers" }),
    );
    expect(start).toHaveBeenCalledTimes(1);
    expect(mocks.monitorStart).toHaveBeenLastCalledWith(
      expect.objectContaining({
        item: expect.objectContaining({ id: "checkout" }),
      }),
    );
  });

  it("shows a suite's derived result and its Tests in tree order, a child suite as one row", async () => {
    const children = [
      workItem({
        id: "c",
        name: "Third",
        createdAt: "2026-11-03T00:00:00.000Z",
        isTestSuite: false,
      }),
      workItem({
        id: "a",
        name: "First",
        createdAt: "2026-11-01T00:00:00.000Z",
        isTestSuite: false,
      }),
      workItem({
        id: "b",
        name: "Nested suite",
        createdAt: "2026-11-02T00:00:00.000Z",
        isTestSuite: true,
      }),
      workItem({
        id: "x",
        name: "Archived",
        status: WorkStatus.Archived,
        isTestSuite: false,
      }),
    ];
    mocks.workItems.mockImplementation(
      (
        _org,
        _kind,
        _project,
        _conversation,
        options: { taskType: string },
      ) => ({
        workItems: options.taskType === "TEST" ? children : [],
        isLoading: false,
      }),
    );
    view(
      workItem({
        id: "suite",
        name: "Placing Tests",
        isTestSuite: true,
        directTestCount: 3,
      }),
    );
    expect(screen.queryByTestId("suite-capacity-notice")).toBeNull();

    expect(
      within(screen.getByTestId("page-header")).getByTestId(
        "test-suite-result",
      ),
    ).toHaveAttribute("data-outcome", "FAILED");
    expect(tabValues().slice(0, 4)).toEqual([
      "task",
      "runs",
      "conversations",
      "admin",
    ]);
    expect(tabValues()).not.toContain("monitor");
    expect(screen.queryByTestId("checked-items")).toBeNull();

    const rows = screen.getAllByTestId("suite-test-row");
    expect(rows.map((row) => row.dataset.testId)).toEqual(["a", "b", "c"]);
    expect(rows[0]).toHaveAttribute("href", "/projects/project/tasks/a");
    expect(rows[1]).toHaveAttribute("data-suite", "true");
    expect(within(rows[1]!).getByTestId("test-suite-count")).toBeVisible();

    await waitFor(() => expect(screenButtonLabels()).toEqual(["testPage.run"]));

    expect(mocks.workItems).toHaveBeenCalledWith(
      "organization",
      "task",
      "project",
      undefined,
      expect.objectContaining({
        parentTaskId: "suite",
        taskType: "TEST",
        limit: 500,
        sortBy: "createdAt",
        sortDir: "asc",
      }),
    );

    openTab("runs");
    expect(screen.getByTestId("suite-runs-empty")).toBeVisible();
  });

  it.each([
    [500, "testSuite.capacityFull"],
    [532, "testSuite.capacityExceeded"],
  ])(
    "shows the right capacity notice for %i direct Tests",
    (directTestCount, notice) => {
      // The read can still be loading or return a short page. The notice
      // comes from the suite's count in either case.
      view(workItem({ id: "suite", isTestSuite: true, directTestCount }));
      expect(screen.getByTestId("suite-capacity-notice")).toHaveTextContent(
        notice,
      );
    },
  );

  it("lists the monitors that covered a suite, newest first, from its Tests", () => {
    mocks.suiteLeaves.mockReturnValue({
      data: { ids: ["suite", "test-a", "test-b"], names: new Map() },
    });
    mocks.suiteRuns.mockReturnValue({
      data: [
        workItem({ id: "run-2", name: "Run 2", type: "TASK_MONITOR" }),
        workItem({ id: "run-1", name: "Run 1", type: "TASK_MONITOR" }),
      ],
    });
    view(workItem({ id: "suite", name: "Placing Tests", isTestSuite: true }));

    openTab("runs");

    // The suite's own ID is not one of its Tests.
    expect(mocks.suiteRuns).toHaveBeenCalledWith(
      expect.objectContaining({
        suiteId: "suite",
        leafIds: ["test-a", "test-b"],
      }),
    );
    expect(
      within(screen.getByTestId("suite-runs-list"))
        .getAllByText(/^Run \d$/)
        .map((run) => run.textContent),
    ).toEqual(["Run 2", "Run 1"]);
  });

  it("keeps a plain Task's header status and adds no screen buttons", () => {
    view(
      workItem({ type: "STANDARD", status: WorkStatus.Active, sections: [] }),
      standardType,
    );

    expect(
      within(screen.getByTestId("page-header")).getByTestId("status-field"),
    ).toBeVisible();
    expect(screen.queryByTestId("test-header-chips")).toBeNull();
    expect(tabValues()).not.toContain("runs");
    expect(screenButtonLabels()).toEqual([]);
  });
});
