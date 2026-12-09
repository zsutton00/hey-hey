import { render, screen, waitFor, within } from "@testing-library/react";
import axios from "axios";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthorizationProtocolVersion,
  CurrentControllerMachineEligibilityState,
  MachineExecutionReadinessState,
  WorkStatus,
  type MachineDto,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorStateProjection,
  type WorkItemExecutionState,
} from "../../../api";
import { createApiRuntime, registerApiRuntime } from "../../../clients";
import { ProjectContext } from "../../../contexts";
import { workItemHandlers } from "../../../test/workItemGraphQLHandlers";
import type { FakeWorkItem } from "../../../test/workItemGraphQLAnswers";
import { CapsuleScreenButtonControl } from "../../ActionsCapsule/CapsuleScreenButtonControl";
import { useActionsCapsule } from "../../ActionsCapsule/ActionsCapsuleContext";
import { ActionsCapsuleProvider } from "../../ActionsCapsule/ActionsCapsuleProvider";
import { TaskMonitor } from "../TaskMonitor";
import { createSession } from "./taskMonitorTestFixtures";

// Analytics only; it needs the signed-in organization stack, not this flow.
vi.mock("../../../contexts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../contexts")>()),
  useAuth: () => ({ user: { id: "user-1" } }),
  TrackingProvider: ({ children }: { children: ReactNode }) => children,
}));

// The conversation reads and surface have their own tests; here the
// coordinator conversation only has to appear where the question is asked.
vi.mock("../useTaskMonitorSessionReports", () => ({
  useTaskMonitorCoordinatorConversation: () => ({
    session: {
      ...createSession(),
      id: "77777777-7777-4777-8777-777777777777",
      conversationId: "coordinator-conversation",
    },
    conversation: null,
    project: null,
    loading: false,
    fetched: true,
    errorMessage: null,
  }),
  useTaskMonitorConversation: () => ({
    conversation: null,
    project: null,
    loading: false,
    fetched: true,
    errorMessage: null,
  }),
}));
vi.mock("../../AgentSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../AgentSession")>()),
  AgentConversationView: ({ conversationId }: { conversationId: string }) => (
    <div data-testid="coordinator-conversation" data-id={conversationId} />
  ),
}));

const ORGANIZATION_ID = "org-1";
const PROJECT_ID = "project-1";
const MONITOR_ID = "66666666-6666-4666-8666-666666666666";
const taskIds = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
] as const;
const waitingTaskId = taskIds[1];
const firstSessionId = "44444444-4444-4444-8444-444444444444";
const waitingSessionId = "55555555-5555-4555-8555-555555555555";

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

// The saved cursor still points at the first task; only the live snapshot
// knows the monitor has moved on to the second.
const definition: TaskMonitorExecutionDefinition = {
  kind: "task",
  executionPlan: taskIds.map((taskId, position) => ({
    taskId,
    dependsOnTaskIds: position === 0 ? [] : [taskIds[position - 1]],
    launchConfiguration: {
      method: "quick",
      provider: "claude",
      model: "claude-sonnet-5-5",
      reasoningEffort: "medium",
    },
    ...(position === 0 ? { agentSessionId: firstSessionId } : {}),
    ...(position === 1 ? { agentSessionId: waitingSessionId } : {}),
  })),
  launchPolicy: { terminalSupervision: { mode: "AGENT_DECIDES" } },
  cursor: 0,
};

const items: FakeWorkItem[] = [
  {
    id: MONITOR_ID,
    name: "Release monitor",
    type: "TASK_MONITOR",
    status: WorkStatus.Active,
    sections: [
      {
        id: "section-1",
        key: "executionDefinition",
        order: 0,
        materializedMarkdown: JSON.stringify(definition),
      },
    ],
  },
  ...taskIds.map((id, position) => ({
    id,
    name: ["Route requests", "Ship the release", "Verify end to end"][position],
    type: "STANDARD",
    status: position === 0 ? WorkStatus.Completed : WorkStatus.Active,
    serviceRelations: [],
  })),
];

const question =
  "The tests pass but review found a gap in the rollback. Accept the task?";

// Published by the CLI: paused by the user while a judgment is waiting.
const snapshot: TaskMonitorStateProjection = {
  execution: {
    lifecycle: "RUNNING",
    control: "PAUSED",
    work: "OUTCOME_JUDGMENT",
    intervention: "CLEAR",
  },
  availableActions: [
    { kind: "STOP", command: "STOP" },
    { kind: "PAUSED_CONTINUATION", command: "RESUME" },
  ],
  outstandingPermissions: [],
  pendingJudgment: {
    request: question,
    guidance:
      "Reply to the coordinator's request in the monitor's coordinator conversation to continue the work, or stop the monitor.",
  },
  activeTaskId: waitingTaskId,
};

const executionState: WorkItemExecutionState = {
  workItemId: MONITOR_ID,
  revision: 7,
  ownerMachineId: machine.machineId,
  acceptedAt: "2026-11-29T08:00:00.000Z",
  state: { type: "TASK_MONITOR", projection: snapshot },
  freshness: { status: "CURRENT", changedAt: "2026-11-29T08:00:00.000Z" },
};

const ok = (data: unknown) =>
  HttpResponse.json({
    success: true,
    message: "ok",
    data,
    timestamp: "2026-11-29T08:00:00.000Z",
    statusCode: 200,
  });

const CapsuleScreenButtons = () => {
  const { screenButtons } = useActionsCapsule();
  return screenButtons.map((button) => (
    <CapsuleScreenButtonControl
      key={button.key}
      button={button}
      onClick={button.onClick}
    />
  ));
};

describe("Task Monitor waiting on a judgment while paused", () => {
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
    globalThis.mswServer.use(
      ...workItemHandlers(() => items),
      http.get("*/api/v1/machines", () => ok({ machines: [machine] })),
      http.post(
        "*/organizations/:organizationId/projects/:projectId/work-items/execution-state\\:batch",
        () =>
          ok({
            items: [
              { workItemId: MONITOR_ID, result: "RETAINED", executionState },
            ],
          }),
      ),
      http.get(
        "*/organizations/:organizationId/projects/:projectId/work-item-types/:typeKey",
        () => HttpResponse.json({ message: "Not found" }, { status: 404 }),
      ),
      http.get("*/organizations/:organizationId/services", () => ok([])),
      http.post(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions/current-state\\:batch",
        () => ok({ items: [] }),
      ),
      http.get(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions",
        ({ request }) => {
          const requested = new URL(request.url).searchParams
            .getAll("ids")
            .flatMap((value) => value.split(","));
          return ok(
            [
              { ...createSession(), id: firstSessionId, title: "First" },
              { ...createSession(), id: waitingSessionId, title: "Waiting" },
            ].filter((session) => requested.includes(session.id)),
          );
        },
      ),
    );
  });

  it("opens the monitor on the question, marks the waiting active task, and shows the monitor is paused", async () => {
    render(
      <MemoryRouter>
        <ProjectContext.Provider
          value={{
            organizationId: ORGANIZATION_ID,
            projectId: PROJECT_ID,
            navigate: vi.fn(),
          }}
        >
          <ActionsCapsuleProvider>
            <CapsuleScreenButtons />
            <TaskMonitor
              organizationId={ORGANIZATION_ID}
              projectId={PROJECT_ID}
              monitorId={MONITOR_ID}
            />
          </ActionsCapsuleProvider>
        </ProjectContext.Provider>
      </MemoryRouter>,
    );

    // Paused is stated; the question itself is not repeated above the panes,
    // because the conversation's request message is where it is read and answered.
    expect(
      await screen.findByTestId("task-monitor-paused"),
    ).toBeInTheDocument();
    expect(screen.queryByText(question, { exact: false })).toBeNull();

    // The monitor opened on its own beside the session, with the conversation
    // where the question is answered; the task list collapsed to its rail.
    const monitorPane = screen.getByTestId("task-monitor-coordinator-pane");
    expect(monitorPane).toHaveAttribute("data-open", "true");
    expect(
      within(monitorPane).getByTestId("coordinator-conversation"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("task-monitor-steps-surface"),
    ).not.toHaveAttribute("data-open");
    expect(screen.getByTestId("task-monitor-rail-active-task")).toHaveAttribute(
      "data-task-id",
      waitingTaskId,
    );

    // The active task is the snapshot's, not the saved cursor's, and it is
    // the one marked as waiting.
    expect(screen.getByTestId("task-monitor-active-task")).toHaveAttribute(
      "data-task-id",
      waitingTaskId,
    );
    const cards = screen.getAllByTestId("task-monitor-task-card");
    const waiting = cards.find((card) => card.dataset.taskId === waitingTaskId);
    expect(waiting).toHaveAttribute("data-active", "true");
    expect(waiting).toHaveAttribute("data-waiting", "true");
    expect(
      cards.filter((card) => card.dataset.active || card.dataset.waiting),
    ).toEqual([waiting]);

    // All three pane buttons; Active Session opens once its session is read.
    const segments = within(screen.getByTestId("pane-toggle")).getAllByTestId(
      "pane-toggle-segment",
    );
    expect(segments.map((segment) => segment.textContent)).toEqual([
      "Tasks",
      "Task Monitor",
      "Active Session",
      "Follow-ups0",
    ]);
    await waitFor(() =>
      expect(screen.getByTestId("task-monitor-inspector-pane")).toHaveAttribute(
        "data-open",
        "true",
      ),
    );

    // The monitor offers Resume, and the capsule says it needs the user.
    expect(screen.getByRole("button", { name: "Resume" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /needs your judgment/ }),
    ).toBeInTheDocument();
  });
});
