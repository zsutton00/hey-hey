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
  useActionsCapsule,
  type AgentSessionLaunchBinding,
} from "@hey-hey/ui-common/components";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TaskPageView, type TaskPageViewProps } from "./TaskPageView";

const mocks = vi.hoisted(() => ({
  freshness: vi.fn(),
  leafFreshness: vi.fn(),
  launch: vi.fn(),
  launcher: vi.fn(),
  history: vi.fn(),
  latestReports: vi.fn(),
  workItems: vi.fn(),
  monitorStart: vi.fn(),
  suiteResult: vi.fn(),
  statusChange: vi.fn(),
  readServiceNeeds: vi.fn(),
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
        <option value="ACTIVE">ACTIVE</option>
        <option value="BACKLOG">BACKLOG</option>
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
  useMachineResolution: () => ({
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
  }),
  useRuntimeModelCatalog: () => ({ status: "ready" }),
  buildDefaultSurfaceSelection: () => ({ provider: "codex", model: "model" }),
  useItemMonitorKinds: () => [{ key: "TEST" }],
  useMonitorStart: mocks.monitorStart,
  useSuiteTestResult: mocks.suiteResult,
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
}));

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
  statuses: [{ key: "ACTIVE" }, { key: "BACKLOG" }],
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

const workItem = (overrides: Partial<TaskResponseDto>): TaskResponseDto =>
  ({
    id: "checkout",
    name: "Checkout",
    type: "TEST",
    status: WorkStatus.Active,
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

const view = (
  task: TaskResponseDto,
  type: WorkItemTypeDefinitionDto = testType,
) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ActionsCapsuleProvider>
          <ScreenButtons />
          <Page task={task} type={type} />
        </ActionsCapsuleProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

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
    // The Test checks work on `web`, which `e2e` is recorded as testing.
    mocks.readServiceNeeds.mockResolvedValue({
      underTest: ["web"],
      testerIds: ["e2e"],
    });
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
    fireEvent.change(screen.getByTestId("status-field"), {
      target: { value: "BACKLOG" },
    });
    expect(mocks.statusChange).toHaveBeenCalledWith("BACKLOG");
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
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "Use the staging app." },
    });
    fireEvent.click(within(dialog).getByTestId("test-run-start"));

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
    expect(
      await within(dialog).findByTestId("test-run-session-link"),
    ).toBeVisible();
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
    fireEvent.click(screen.getByTestId("test-run-start"));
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

  it("pages through a suite's runs, newest first, while older runs remain", () => {
    const monitorsOnPage = (page: number, count: number) =>
      Array.from({ length: count }, (_, index) =>
        workItem({
          id: `run-${page}-${index}`,
          name: `Run ${page}-${index}`,
          type: "TASK_MONITOR",
        }),
      );
    const pages: Record<number, ReturnType<typeof workItem>[]> = {
      1: monitorsOnPage(1, 50),
      2: monitorsOnPage(2, 3),
    };
    mocks.workItems.mockImplementation(
      (
        _org,
        _kind,
        _project,
        _conversation,
        options: { taskType: string; page?: number },
      ) => ({
        workItems:
          options.taskType === "TASK_MONITOR"
            ? (pages[options.page ?? 1] ?? [])
            : [],
        isLoading: false,
      }),
    );
    view(workItem({ id: "suite", name: "Placing Tests", isTestSuite: true }));

    openTab("runs");
    expect(mocks.workItems).toHaveBeenCalledWith(
      "organization",
      "task",
      "project",
      undefined,
      expect.objectContaining({
        parentTaskId: "suite",
        page: 1,
        limit: 50,
        sortBy: "createdAt",
        sortDir: "desc",
      }),
    );

    fireEvent.click(screen.getByTestId("suite-runs-load-older"));

    expect(screen.getByText("Run 2-2")).toBeVisible();
    expect(screen.getByText("Run 1-0")).toBeVisible();
    expect(screen.queryByTestId("suite-runs-load-older")).toBeNull();
  });

  it("keeps a plain Task's header status and adds no screen buttons", () => {
    view(workItem({ type: "STANDARD", sections: [] }), standardType);

    expect(
      within(screen.getByTestId("page-header")).getByTestId("status-field"),
    ).toBeVisible();
    expect(screen.queryByTestId("test-header-chips")).toBeNull();
    expect(tabValues()).not.toContain("runs");
    expect(screenButtonLabels()).toEqual([]);
  });
});
