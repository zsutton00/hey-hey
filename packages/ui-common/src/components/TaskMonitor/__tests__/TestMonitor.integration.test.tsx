import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axios from "axios";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentSessionStatus,
  AuthorizationProtocolVersion,
  CurrentControllerMachineEligibilityState,
  MachineExecutionReadinessState,
  WorkStatus,
  type MachineDto,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorStateProjection,
  type TestRunFreshness,
  type WorkItemTypeMonitorKind,
  type WorkItemTypeMonitorVerdict,
} from "../../../api";
import { createApiRuntime, registerApiRuntime } from "../../../clients";
import type { WorkItemExecutionStateResult } from "../../../data/hooks/useWorkItemExecutionState";
import { workItemHandlers } from "../../../test/workItemGraphQLHandlers";
import type { FakeWorkItem } from "../../../test/workItemGraphQLAnswers";
import { MonitorStartEntry } from "../MonitorStartEntry";
import { TaskMonitorRunSummary } from "../TaskMonitorRunSummary";
import {
  TaskMonitorWorkspace,
  type TaskMonitorWorkspaceProps,
} from "../TaskMonitorWorkspace";
import type { TaskMonitorProjectedNode } from "../useTaskMonitorProjection";
import { excludeTask, includeTask } from "../taskMonitorSelection";
import { createSession } from "./taskMonitorTestFixtures";

const publishedJson = (migration: string, tag: string): unknown => {
  const sql = readFileSync(
    resolve(__dirname, "../../../../../../apps/api/db/flyway", migration),
    "utf8",
  );
  const literal = new RegExp(`\\$${tag}\\$([\\s\\S]*?)\\$${tag}\\$`).exec(
    sql,
  )?.[1];
  if (!literal) {
    throw new Error(`${migration} publishes no $${tag}$ literal.`);
  }
  return JSON.parse(literal);
};

/** The Test kind exactly as the shipped migrations publish it. */
const testKind = (() => {
  const kind = publishedJson(
    "V2026.11.29.204257__publish_test_monitor_kind.sql",
    "kind",
  ) as WorkItemTypeMonitorKind;
  const setupNeeded = publishedJson(
    "V2026.12.13.072231__declare_test_monitor_setup_needed_verdict.sql",
    "verdict",
  ) as WorkItemTypeMonitorVerdict;
  const notRun = publishedJson(
    "V2026.12.27.193000__declare_test_monitor_not_run_verdict.sql",
    "verdict",
  ) as WorkItemTypeMonitorVerdict;
  return {
    ...kind,
    display: {
      ...kind.display!,
      // The migration lists Not run just before Blocked.
      verdicts: [
        ...kind.display!.verdicts.flatMap((declared) =>
          declared.verdict === "BLOCKED" ? [notRun, declared] : [declared],
        ),
        setupNeeded,
      ],
    },
  };
})();

const ORGANIZATION_ID = "org-1";
const PROJECT_ID = "project-1";
const MONITOR_ID = "66666666-6666-4666-8666-666666666666";
const CHECKOUT = "aaaaaaaa-0000-4000-8000-000000000001";
const LOGIN = "aaaaaaaa-0000-4000-8000-000000000002";
const [SAVED_CARD, EXPIRED_CARD, SIGN_IN] = [
  "bbbbbbbb-0000-4000-8000-000000000001",
  "bbbbbbbb-0000-4000-8000-000000000002",
  "bbbbbbbb-0000-4000-8000-000000000003",
];
const sessionIds = [
  "cccccccc-0000-4000-8000-000000000001",
  "cccccccc-0000-4000-8000-000000000002",
  "cccccccc-0000-4000-8000-000000000003",
];

vi.mock("../../../data/hooks/useWorkItemTypes", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../data/hooks/useWorkItemTypes")
  >()),
  useWorkItemTypeByKey: () => ({
    workItemTypeDefinition: { capabilities: { monitorKinds: [testKind] } },
  }),
  useWorkItemTypes: () => ({ workItemTypes: [] }),
}));
vi.mock("../useTaskMonitorSessionReports", () => ({
  useTaskMonitorCoordinatorConversation: () => ({
    session: null,
    loading: false,
    errorMessage: null,
  }),
}));
vi.mock("../TaskMonitorInspectorView", () => ({
  TaskMonitorInspectorView: () => null,
}));
vi.mock("../../AgentSession/runtime/coding/useMachineResolution", () => ({
  useMachineResolution: () => ({
    machines: [machine],
    selectedMachine: machine,
    setSelectedMachineId: vi.fn(),
    isReady: true,
  }),
}));
vi.mock("../../AgentSession/useRuntimeModelCatalog", () => ({
  useRuntimeModelCatalog: () => ({ status: "ready", catalog: [] }),
}));

const machine: MachineDto = {
  machineId: "machine-1",
  name: "Ready machine",
  pairedAt: "2026-08-13T00:00:00.000Z",
  active: true,
  authorizationProtocolVersion: AuthorizationProtocolVersion.NUMBER_2,
  executionReadiness: MachineExecutionReadinessState.Ready,
  currentControllerEligibility:
    CurrentControllerMachineEligibilityState.Eligible,
  bindings: [],
};

const testItem = (
  id: string,
  name: string,
  parentTaskId: string | null,
  createdAt: string,
): FakeWorkItem => ({
  id,
  name,
  type: "TEST",
  status: WorkStatus.Backlog,
  parentTaskId,
  createdAt,
  isTestSuite: id === CHECKOUT || id === LOGIN,
});

// Listed out of order, so tree order has to come from creation time.
const items: FakeWorkItem[] = [
  testItem(SIGN_IN, "Valid user signs in", LOGIN, "2026-11-01T00:00:05.000Z"),
  testItem(
    EXPIRED_CARD,
    "Expired card shows an error",
    CHECKOUT,
    "2026-11-01T00:00:03.000Z",
  ),
  testItem(CHECKOUT, "Checkout", null, "2026-11-01T00:00:00.000Z"),
  testItem(
    SAVED_CARD,
    "Pays with a saved card",
    CHECKOUT,
    "2026-11-01T00:00:02.000Z",
  ),
  testItem(LOGIN, "Login", CHECKOUT, "2026-11-01T00:00:04.000Z"),
];

const leafIds = [SAVED_CARD, EXPIRED_CARD, SIGN_IN];

const launchConfiguration = {
  provider: "claude",
  model: "claude-sonnet-5-5",
  reasoningEffort: "medium",
} as const;

const definition = (
  patch: (taskId: string, index: number) => object,
  cursor: number,
): TaskMonitorExecutionDefinition => ({
  kind: "test",
  executionPlan: leafIds.map((taskId, index) => ({
    taskId,
    dependsOnTaskIds: [],
    launchConfiguration,
    ...patch(taskId, index),
  })),
  launchPolicy: { terminalSupervision: { mode: "AGENT_DECIDES" } },
  cursor,
});

const nodesFor = (
  executionDefinition: TaskMonitorExecutionDefinition,
): TaskMonitorProjectedNode[] =>
  executionDefinition.executionPlan.map((entry, position) => {
    const item = items.find((candidate) => candidate.id === entry.taskId)!;
    return {
      position,
      taskId: entry.taskId,
      dependsOnTaskIds: [],
      isCursor: position === executionDefinition.cursor,
      task: {
        kind: "loaded",
        task: item as unknown as Extract<
          TaskMonitorProjectedNode["task"],
          { kind: "loaded" }
        >["task"],
      },
      session: entry.agentSessionId
        ? {
            kind: "loaded",
            session: {
              ...createSession(),
              id: entry.agentSessionId,
              status:
                position === executionDefinition.cursor
                  ? AgentSessionStatus.InProgress
                  : AgentSessionStatus.Completed,
            },
          }
        : { kind: "none" },
      visualStatus: "idle",
      launchConfiguration,
    };
  });

const executionState = (
  lifecycle: TaskMonitorStateProjection["execution"]["lifecycle"],
  work: TaskMonitorStateProjection["execution"]["work"] = null,
): WorkItemExecutionStateResult =>
  ({
    status: "retained",
    delivery: "LIVE",
    ownerMachineId: machine.machineId,
    state: {
      projection: {
        execution: {
          lifecycle,
          control: null,
          work,
          intervention: null,
        },
        availableActions: [],
      },
    },
    freshness: { status: "CURRENT" },
  }) as unknown as WorkItemExecutionStateResult;

const report = (id: string, outcome: "PASSED" | "FAILED") => ({
  id,
  title: "Test report",
  reportType: "TEST_REPORT",
  createdAt: "2026-11-27T00:00:00.000Z",
  payload: { reportType: "TEST_REPORT", outcome },
});

const ok = (data: unknown) =>
  HttpResponse.json({
    success: true,
    message: "ok",
    data,
    timestamp: "2026-11-29T00:00:00.000Z",
    statusCode: 200,
  });

const workspace = (
  executionDefinition: TaskMonitorExecutionDefinition,
  props: Partial<TaskMonitorWorkspaceProps>,
) => (
  <MemoryRouter>
    <TaskMonitorWorkspace
      organizationId={ORGANIZATION_ID}
      projectId={PROJECT_ID}
      monitorId={MONITOR_ID}
      monitorSessionDate="2026-11-29T00:00:00.000Z"
      monitorName="Checkout — Test monitor"
      savedStatus={WorkStatus.Active}
      definition={executionDefinition}
      nodes={nodesFor(executionDefinition)}
      excludedNodes={[]}
      onSetTaskIncluded={vi.fn()}
      executionState={{ status: "missing", delivery: "LIVE" }}
      commandInFlight={null}
      startAccepted={false}
      isStartCatalogLoading={false}
      onLinkFollowUps={vi.fn()}
      onResolveFollowUp={vi.fn()}
      onSaveTestDecisions={vi.fn()}
      operationalErrorMessage={null}
      commandOutcome={null}
      machines={[machine]}
      selectedMachineId={machine.machineId}
      onSelectMachine={vi.fn()}
      onCommand={vi.fn().mockResolvedValue(true)}
      onUsageLimitCommand={vi.fn().mockResolvedValue(true)}
      isSavingLaunchConfiguration={false}
      onSaveLaunchConfiguration={vi.fn()}
      onSaveCoordinatorRuntime={vi.fn()}
      onSaveReviewRuntime={vi.fn()}
      onSaveLaunchPolicy={vi.fn()}
      onAppendItem={vi.fn()}
      onApplyToUnstartedTasks={vi.fn()}
      startMessage=""
      onChangeStartMessage={vi.fn()}
      taskServices={{
        updatingTaskIds: [],
        errorsByTaskId: {},
        onChange: vi.fn(),
      }}
      {...props}
    />
  </MemoryRouter>
);

const renderWorkspace = (...args: Parameters<typeof workspace>) =>
  render(workspace(...args));

const rows = () => screen.getAllByTestId("task-monitor-verdict-row");

describe("Test monitor", () => {
  let createdMonitors: unknown[];
  let createdEdges: string[];

  beforeEach(() => {
    const network = axios.create({ baseURL: "http://localhost:3000/api/v1" });
    registerApiRuntime(
      createApiRuntime({
        baseUrl: "http://localhost:3000/api/v1",
        transport: {
          axios: network,
          request: (config) => network.request(config),
          setAuthToken: vi.fn(),
        },
      }),
    );
    createdMonitors = [];
    createdEdges = [];
    globalThis.mswServer.use(
      ...workItemHandlers(items),
      http.get(
        "*/organizations/:organizationId/projects/:projectId/work-items/:itemId/test-run-freshness",
        () =>
          ok({
            revision: "current-comparison",
            wordingFingerprint: "current-wording",
            changedItems: [],
            scriptState: "NONE",
          } satisfies TestRunFreshness),
      ),
      http.get("*/organizations/:organizationId/reports", ({ request }) => {
        const query = new URL(request.url).searchParams;
        const entityId = query.get("entityId");
        // Before a run a row reads its Test; after one, the node's session.
        const reports: Record<string, ReturnType<typeof report>[]> = {
          [SAVED_CARD]: [report("latest-saved", "PASSED")],
          [EXPIRED_CARD]: [report("latest-expired", "FAILED")],
          [sessionIds[0]]: [report("run-saved", "PASSED")],
          [sessionIds[1]]: [report("run-expired", "FAILED")],
        };
        return ok(reports[entityId ?? ""] ?? []);
      }),
      http.post(
        "*/organizations/:organizationId/projects/:projectId/work-items",
        async ({ request }) => {
          createdMonitors.push(await request.json());
          return ok({ id: MONITOR_ID, name: "Monitor", type: "TASK_MONITOR" });
        },
      ),
      http.post(
        "*/organizations/:organizationId/projects/:projectId/agent-edges",
        async ({ request }) => {
          const body = (await request.json()) as { targetNodeId: string };
          createdEdges.push(body.targetNodeId);
          return ok({});
        },
      ),
    );
  });

  it("starts from a suite with its leaf Tests as nodes in tree order", async () => {
    const onCreated = vi.fn();
    render(
      <MonitorStartEntry
        organizationId={ORGANIZATION_ID}
        projectId={PROJECT_ID}
        item={{ id: CHECKOUT, name: "Checkout", type: "TEST" }}
        onCreated={onCreated}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Start Test monitor" }),
    );

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(MONITOR_ID));
    expect(createdMonitors).toMatchObject([
      {
        type: "TASK_MONITOR",
        parentTaskId: CHECKOUT,
        sections: [
          { key: "summary" },
          {
            key: "executionDefinition",
            content: {
              kind: "test",
              cursor: 0,
              executionPlan: leafIds.map((taskId) => ({
                taskId,
                dependsOnTaskIds: [],
              })),
            },
          },
        ],
      },
    ]);
    expect(JSON.stringify(createdMonitors)).not.toContain('"method"');
    expect([...createdEdges].sort()).toEqual(leafIds);
  });

  it("sets up with latest results and optional guidance, and nothing a Task needs", async () => {
    const onStart = vi.fn();
    renderWorkspace(
      definition(() => ({}), 0),
      {
        savedStatus: WorkStatus.Backlog,
        onCommand: onStart.mockResolvedValue(true),
      },
    );

    expect(
      (await screen.findAllByTestId("task-monitor-suite-heading")).map(
        (heading) => heading.textContent,
      ),
    ).toEqual(["Checkout", "Login"]);
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("task-monitor-latest-result")
          .map((chip) => chip.textContent),
      ).toEqual([
        expect.stringMatching(/^Passed · /),
        expect.stringMatching(/^Failed · /),
        "Never run",
      ]),
    );
    expect(
      within(screen.getByTestId("task-monitor-guidance-section")).getByText(
        "optional",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("task-monitor-agent-section"),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("task-monitor-review")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("task-monitor-task-card"),
    ).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(
      /Acceptance criteria|No Service|Needs a Service|Plan Stage/,
    );

    await userEvent.click(screen.getByTestId("task-monitor-ready-start"));
    await waitFor(() => expect(onStart).toHaveBeenCalled());
  });

  it("leaves a Test out of the run, keeps it across reopening, and brings it back before Start", async () => {
    let saved = definition(() => ({}), 0);
    const onStart = vi.fn().mockResolvedValue(true);
    const excludedNodesFor = (
      executionDefinition: TaskMonitorExecutionDefinition,
    ): TaskMonitorProjectedNode[] =>
      (executionDefinition.excludedTasks ?? []).map((entry) => ({
        ...nodesFor({
          ...executionDefinition,
          executionPlan: [{ ...entry, launchConfiguration }],
        })[0],
        position: entry.position,
        isCursor: false,
      }));
    const SavedMonitor = () => {
      const [current, setCurrent] = useState(saved);
      return workspace(current, {
        savedStatus: WorkStatus.Backlog,
        onCommand: onStart,
        excludedNodes: excludedNodesFor(current),
        onSetTaskIncluded: async (taskId, included) => {
          saved = included
            ? includeTask(current, taskId)
            : excludeTask(current, taskId);
          setCurrent(saved);
        },
      });
    };
    const user = userEvent.setup();
    const rowOf = (taskId: string) =>
      rows().find((row) => row.dataset.taskId === taskId)!;
    const includeBox = (taskId: string) =>
      within(rowOf(taskId)).getByTestId("task-monitor-task-include");

    const first = render(<SavedMonitor />);
    await screen.findAllByTestId("task-monitor-suite-heading");
    expect(includeBox(EXPIRED_CARD)).toBeChecked();

    await user.click(includeBox(EXPIRED_CARD));

    await waitFor(() => expect(includeBox(EXPIRED_CARD)).not.toBeChecked());
    expect(
      within(rowOf(EXPIRED_CARD)).getByTestId("task-monitor-task-not-included"),
    ).toBeInTheDocument();
    expect(saved.executionPlan.map((node) => node.taskId)).toEqual([
      SAVED_CARD,
      SIGN_IN,
    ]);

    // Reopening reads the saved selection back, still grouped by suite.
    first.unmount();
    render(<SavedMonitor />);
    expect(
      (await screen.findAllByTestId("task-monitor-suite-heading")).map(
        (heading) => heading.textContent,
      ),
    ).toEqual(["Checkout", "Login"]);
    expect(rows().map((row) => row.dataset.taskId)).toEqual(leafIds);
    expect(includeBox(EXPIRED_CARD)).not.toBeChecked();

    await user.click(includeBox(EXPIRED_CARD));
    await waitFor(() => expect(includeBox(EXPIRED_CARD)).toBeChecked());
    expect(saved.executionPlan.map((node) => node.taskId)).toEqual(leafIds);
    expect(saved.excludedTasks ?? []).toEqual([]);

    await user.click(screen.getByTestId("task-monitor-ready-start"));
    await waitFor(() => expect(onStart).toHaveBeenCalled());
  });

  it("shows progress while a Test runs", () => {
    renderWorkspace(
      definition(
        (_taskId, index) =>
          index < 2 ? { agentSessionId: sessionIds[index] } : {},
        1,
      ),
      { executionState: executionState("RUNNING") },
    );

    expect(screen.getByTestId("task-monitor-run-progress")).toHaveTextContent(
      "1 passed · 1 running · 1 waiting",
    );
  });

  it("counts no pass for a completed session until the monitor accepts it", () => {
    const current = (patch: object) =>
      definition(
        (_taskId, index) =>
          index === 0 ? { agentSessionId: sessionIds[0], ...patch } : {},
        0,
      );
    // The runner has finished; the monitor is still reading its result.
    const completedRun = (patch: object) => {
      const executionDefinition = current(patch);
      const [first, ...rest] = nodesFor(executionDefinition);
      return workspace(executionDefinition, {
        executionState: executionState("RUNNING"),
        nodes: [
          {
            ...first,
            session: {
              kind: "loaded",
              session: {
                ...createSession(),
                id: sessionIds[0],
                status: AgentSessionStatus.Completed,
              },
            },
          },
          ...rest,
        ],
      });
    };

    const view = render(completedRun({}));

    expect(rows()[0].dataset.verdict).toBeUndefined();
    for (const id of [
      "task-monitor-run-progress",
      "task-monitor-run-summary",
    ]) {
      expect(screen.getByTestId(id)).toHaveTextContent(
        "0 passed · 1 running · 2 waiting",
      );
    }

    view.rerender(
      completedRun({
        outcome: { status: "FAILED", reason: "No result was recorded." },
      }),
    );

    expect(rows()[0].dataset.verdict).toBe("FAILED");
    for (const id of [
      "task-monitor-run-progress",
      "task-monitor-run-summary",
    ]) {
      expect(screen.getByTestId(id)).toHaveTextContent("0 passed · 1 failed");
    }
  });

  it("keeps an earlier pass while the next launch needs attention", () => {
    renderWorkspace(
      definition(
        (_taskId, index) =>
          index === 0 ? { agentSessionId: sessionIds[0] } : {},
        1,
      ),
      { executionState: executionState("RUNNING", "LAUNCH_JUDGMENT") },
    );

    expect(rows()[0].dataset.verdict).toBe("ACCEPTED");
    expect(rows()[1]).toHaveTextContent("Needs attention");
    expect(screen.getByTestId("task-monitor-run-progress")).toHaveTextContent(
      "1 passed · 1 needs attention · 1 waiting",
    );
  });

  it("counts each suite by the verdict meanings the kind declares", async () => {
    const display = testKind.display!;
    const executionDefinition = definition(
      (_taskId, index) => ({
        agentSessionId: sessionIds[index],
        ...(index === 1
          ? { outcome: { status: "FAILED", reason: "The error was shown." } }
          : {}),
      }),
      3,
    );

    // A kind where the expected result of a node is its failure.
    render(
      <TaskMonitorRunSummary
        organizationId={ORGANIZATION_ID}
        projectId={PROJECT_ID}
        kind={testKind}
        display={{
          ...display,
          verdicts: display.verdicts.map((declared) => ({
            ...declared,
            ...(declared.verdict === "ACCEPTED"
              ? { label: "unexpected", meaning: "FAILURE" as const }
              : {}),
            ...(declared.verdict === "FAILED"
              ? { label: "reproduced", meaning: "SUCCESS" as const }
              : {}),
          })),
        }}
        definition={executionDefinition}
        nodes={nodesFor(executionDefinition)}
        phase="done"
        finished
      />,
    );

    expect(screen.getByTestId("task-monitor-run-summary")).toHaveTextContent(
      "Done with 2 unexpected",
    );
    expect(screen.getByTestId("task-monitor-run-counts")).toHaveTextContent(
      "3 Tests: 1 reproduced, 2 unexpected, 0 setup needed, 0 not run, 0 blocked.",
    );
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("task-monitor-suite-result")
          .map((line) => line.textContent),
      ).toEqual([
        "Checkout: 1 of 2 reproduced · 1 unexpected",
        "Login: 0 of 1 reproduced · 1 unexpected",
      ]),
    );
  });

  it("gives a suite one result row when another suite runs between its Tests", async () => {
    const inOrder = definition(
      (taskId, index) => ({
        agentSessionId: sessionIds[index],
        ...(taskId === EXPIRED_CARD
          ? { outcome: { status: "FAILED", reason: "No error was shown." } }
          : {}),
      }),
      3,
    );
    const [saved, expired, signIn] = inOrder.executionPlan;
    renderWorkspace(
      { ...inOrder, executionPlan: [saved, signIn, expired] },
      { executionState: executionState("DONE_WITH_FAILURES") },
    );

    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("task-monitor-suite-result")
          .map((line) => line.textContent),
      ).toEqual(["Checkout: 1 of 2 passed · 1 failed", "Login: 1 of 1 passed"]),
    );
    expect(rows().map((row) => row.dataset.taskId)).toEqual([
      SAVED_CARD,
      SIGN_IN,
      EXPIRED_CARD,
    ]);
  });

  it("finishes as done with N failed, each with its reason and Test report", async () => {
    renderWorkspace(
      definition(
        (_taskId, index) => ({
          agentSessionId: sessionIds[index],
          ...(index === 1
            ? {
                outcome: {
                  status: "FAILED",
                  reason: "No error was shown for the expired card.",
                },
              }
            : {}),
        }),
        3,
      ),
      { executionState: executionState("DONE_WITH_FAILURES") },
    );

    expect(screen.getByTestId("task-monitor-run-summary")).toHaveTextContent(
      "Done with 1 failed",
    );
    expect(screen.getByTestId("task-monitor-run-counts")).toHaveTextContent(
      "3 Tests: 2 passed, 1 failed, 0 setup needed, 0 not run, 0 blocked.",
    );
    expect(rows().map((row) => row.dataset.verdict)).toEqual([
      "ACCEPTED",
      "FAILED",
      "ACCEPTED",
    ]);
    const failed = within(rows()[1]);
    expect(
      failed.getByText("No error was shown for the expired card."),
    ).toBeInTheDocument();
    expect(
      await failed.findByRole("link", { name: "Test report" }),
    ).toHaveAttribute("href", expect.stringContaining("run-expired"));
    // The third session recorded no Test report.
    expect(
      await within(rows()[2]).findByText("No Test report"),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("task-monitor-suite-result")
          .map((line) => line.textContent),
      ).toEqual(["Checkout: 1 of 2 passed · 1 failed", "Login: 1 of 1 passed"]),
    );
  });

  it("finishes with a Setup needed Test and the Test that was waiting on it", async () => {
    const reason = "No Service is recorded as testing Web.";
    renderWorkspace(
      definition(
        (_taskId, index) => ({
          agentSessionId: index === 2 ? null : sessionIds[index],
          ...(index === 1
            ? { outcome: { status: "SETUP_NEEDED", reason } }
            : index === 2
              ? {
                  outcome: {
                    status: "BLOCKED",
                    reason,
                    failedTaskId: EXPIRED_CARD,
                  },
                }
              : {}),
        }),
        3,
      ),
      { executionState: executionState("DONE_WITH_FAILURES") },
    );

    expect(screen.getByTestId("task-monitor-run-summary")).toHaveTextContent(
      "Done with 1 setup needed and 1 blocked",
    );
    expect(screen.getByTestId("task-monitor-run-counts")).toHaveTextContent(
      "3 Tests: 1 passed, 0 failed, 1 setup needed, 0 not run, 1 blocked.",
    );
    expect(rows().map((row) => row.dataset.verdict)).toEqual([
      "ACCEPTED",
      "SETUP_NEEDED",
      "BLOCKED",
    ]);
    const needsSetup = within(rows()[1]);
    expect(needsSetup.getByTestId("task-monitor-verdict")).toHaveTextContent(
      "Setup needed",
    );
    expect(needsSetup.getByText(reason)).toBeInTheDocument();
    expect(
      await needsSetup.findByRole("link", { name: "Test report" }),
    ).toBeInTheDocument();
    expect(
      within(rows()[2]).getByTestId("task-monitor-verdict-reason"),
    ).toHaveTextContent(/^Waiting on .+, which needs setup\.$/);
  });

  it.each([
    { definitionOwner: "the shipped definition", declaresNotRun: true },
    {
      definitionOwner: "a project definition that doesn't declare it",
      declaresNotRun: false,
    },
  ])(
    "finishes with a Test that did not run, its step and the Test waiting on it, under $definitionOwner",
    async ({ declaresNotRun }) => {
      const display = testKind.display!;
      const shippedVerdicts = display.verdicts;
      if (!declaresNotRun) {
        display.verdicts = shippedVerdicts.filter(
          ({ verdict }) => verdict !== "NOT_RUN" && verdict !== "SETUP_NEEDED",
        );
      }
      const reason = "The payments sandbox app isn't running.";
      const step = "Start it with `pnpm dev:payments`.";
      try {
        renderWorkspace(
          definition(
            (_taskId, index) => ({
              agentSessionId: index === 2 ? null : sessionIds[index],
              ...(index === 1
                ? { outcome: { status: "NOT_RUN", reason, step } }
                : index === 2
                  ? {
                      outcome: {
                        status: "BLOCKED",
                        reason,
                        failedTaskId: EXPIRED_CARD,
                      },
                    }
                  : {}),
            }),
            3,
          ),
          { executionState: executionState("DONE_WITH_FAILURES") },
        );

        expect(
          screen.getByTestId("task-monitor-run-summary"),
        ).toHaveTextContent("Done with 1 not run and 1 blocked");
        expect(screen.getByTestId("task-monitor-run-counts")).toHaveTextContent(
          declaresNotRun
            ? "3 Tests: 1 passed, 0 failed, 0 setup needed, 1 not run, 1 blocked."
            : "3 Tests: 1 passed, 0 failed, 1 not run, 1 blocked.",
        );
        const notRun = within(rows()[1]);
        expect(notRun.getByTestId("task-monitor-verdict")).toHaveTextContent(
          "Not run",
        );
        expect(notRun.getByText(reason)).toBeInTheDocument();
        expect(
          notRun.getByTestId("task-monitor-verdict-step"),
        ).toHaveTextContent(step);
        expect(
          notRun.getByRole("link", { name: "Open session" }),
        ).toHaveAttribute("href", expect.stringContaining(sessionIds[1]));
        expect(notRun.queryByText(/Test report/)).not.toBeInTheDocument();
        expect(
          within(rows()[2]).getByTestId("task-monitor-verdict-reason"),
        ).toHaveTextContent(/^Waiting on .+, which did not run\.$/);
        await waitFor(() =>
          expect(
            screen
              .getAllByTestId("task-monitor-suite-result")
              .map((line) => line.textContent),
          ).toEqual([
            "Checkout: 1 of 2 passed · 1 not run",
            "Login: 0 of 1 passed · 1 blocked",
          ]),
        );
      } finally {
        display.verdicts = shippedVerdicts;
      }
    },
  );
});
