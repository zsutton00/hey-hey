import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthorizationProtocolVersion,
  CurrentControllerMachineEligibilityState,
  MachineExecutionReadinessState,
  ServiceLinkDtoEntityTypeEnum,
  WorkStatus,
  type MachineDto,
  type ServiceDto,
  type TaskMonitorExecutionDefinition,
} from "../../../api";
import axios from "axios";
import { createApiRuntime, registerApiRuntime } from "../../../clients";
import { ProjectContext } from "../../../contexts";
import { workItemHandlers } from "../../../test/workItemGraphQLHandlers";
import type { FakeWorkItem } from "../../../test/workItemGraphQLAnswers";
import { CapsuleScreenButtonControl } from "../../ActionsCapsule/CapsuleScreenButtonControl";
import { useActionsCapsule } from "../../ActionsCapsule/ActionsCapsuleContext";
import { ActionsCapsuleProvider } from "../../ActionsCapsule/ActionsCapsuleProvider";
import {
  TASK_MONITOR_REVIEW_SURFACE_ID,
  writeSurfaceSelection,
} from "../../AgentSession/surfaceSelectionMemory";
import { TaskMonitor } from "../TaskMonitor";
import { createSession } from "./taskMonitorTestFixtures";

// Analytics only; it needs the signed-in organization stack, not this flow.
vi.mock("../../../contexts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../contexts")>()),
  useAuth: () => ({ user: { id: "user-1" } }),
  TrackingProvider: ({ children }: { children: ReactNode }) => children,
}));

// The project's monitor type declares the plain task kind this monitor runs.
vi.mock("../../../data/hooks/useWorkItemTypes", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../data/hooks/useWorkItemTypes")
  >()),
  useWorkItemTypeByKey: () => ({
    workItemTypeDefinition: {
      capabilities: {
        monitorKinds: [
          {
            key: "task",
            allowedNodeTypes: ["STANDARD"],
            allowedLaunchMethods: ["plan", "open", "quick"],
            allowedRuntimeProviders: ["claude", "codex"],
            allowedReasoningEfforts: ["medium", "high"],
            start: { type: "STATUS_TRANSITION", status: "ACTIVE" },
            done: { type: "ITEM_STATUS", status: "COMPLETED" },
            supervision: { type: "COORDINATOR_REVIEW" },
            acceptance: { type: "COMPLETE_ITEM" },
            setupSettings: [
              { setting: "machine", required: true },
              { setting: "review", required: false },
              { setting: "reviewerProvider", required: false },
              { setting: "reviewerModel", required: false },
              { setting: "reviewerEffort", required: false },
              { setting: "runMethod", required: false },
              { setting: "runProvider", required: false },
              { setting: "runModel", required: false },
              { setting: "runEffort", required: false },
            ],
          },
        ],
      },
    },
  }),
}));

// The launch catalog comes from the machine, which this flow does not exercise.
vi.mock("../../AgentSession/useRuntimeModelCatalog", () => ({
  useRuntimeModelCatalog: () => ({ status: "ready", catalog: [] }),
}));

const ORGANIZATION_ID = "org-1";
const PROJECT_ID = "project-1";
const MONITOR_ID = "66666666-6666-4666-8666-666666666666";
const SERVICE_ID = "77777777-7777-4777-8777-777777777777";
const taskIds = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
] as const;
const unservedTaskId = taskIds[2];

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

const service: ServiceDto = {
  id: SERVICE_ID,
  name: "hey-hey-cli",
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
} as ServiceDto;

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
  })),
  launchPolicy: { terminalSupervision: { mode: "AGENT_DECIDES" } },
  cursor: 0,
};

const relationTo = (taskId: string) => ({
  id: `relation-${taskId}`,
  serviceId: SERVICE_ID,
  taskId,
  createdAt: "2026-11-01T00:00:00.000Z",
});

const initialItems = (): FakeWorkItem[] => [
  {
    id: MONITOR_ID,
    name: "Release monitor",
    type: "TASK_MONITOR",
    status: WorkStatus.Backlog,
    sections: [
      {
        id: "section-1",
        key: "executionDefinition",
        order: 0,
        materializedMarkdown: JSON.stringify(definition),
      },
    ],
  },
  {
    id: taskIds[0],
    name: "Route Service scope requests",
    type: "STANDARD",
    status: WorkStatus.Backlog,
    serviceRelations: [relationTo(taskIds[0])],
  },
  {
    id: taskIds[1],
    name: "Every permission request ends answered",
    type: "STANDARD",
    status: WorkStatus.Backlog,
    serviceRelations: [relationTo(taskIds[1])],
  },
  {
    id: unservedTaskId,
    name: "Verify end to end",
    type: "STANDARD",
    status: WorkStatus.Backlog,
    serviceRelations: [],
  },
];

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

const ok = (data: unknown) =>
  HttpResponse.json({
    success: true,
    message: "ok",
    data,
    timestamp: "2026-11-22T00:00:00.000Z",
    statusCode: 200,
  });

describe("Task Monitor Service readiness", () => {
  let items: FakeWorkItem[];
  let releaseLink: () => void;
  const linkRequests: { serviceId: string; body: unknown }[] = [];

  beforeEach(() => {
    // The browser's API runtime, sending every REST request to the network.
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
    items = initialItems();
    linkRequests.length = 0;
    localStorage.clear();
    globalThis.mswServer.use(
      ...workItemHandlers(() => items),
      http.get("*/api/v1/machines", () => ok({ machines: [machine] })),
      // Nothing has run yet, so the monitor has no execution state.
      http.post(
        "*/organizations/:organizationId/projects/:projectId/work-items/execution-state\\:batch",
        () => ok({ items: [{ workItemId: MONITOR_ID, result: "MISSING" }] }),
      ),
      http.get(
        "*/organizations/:organizationId/projects/:projectId/work-item-type-summaries",
        () => ok([]),
      ),
      // Setup reads each type's statuses to know which mean Completed.
      http.get(
        "*/organizations/:organizationId/projects/:projectId/work-item-types",
        () => ok([]),
      ),
      // The coordinator exists but has no conversation until Start.
      http.post(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions/work-item-coordinator",
        () =>
          ok({ agentSession: { ...createSession(), conversationId: null } }),
      ),
      http.get("*/organizations/:organizationId/services", () => ok([service])),
      http.post(
        "*/organizations/:organizationId/services/:serviceId/links",
        async ({ params, request }) => {
          const body = (await request.json()) as {
            entityType: string;
            entityId: string;
          };
          linkRequests.push({ serviceId: String(params.serviceId), body });
          // Held open so the card can be seen saving.
          await new Promise<void>((resolve) => {
            releaseLink = resolve;
          });
          items = items.map((item) =>
            item.id === body.entityId
              ? { ...item, serviceRelations: [relationTo(body.entityId)] }
              : item,
          );
          return ok({});
        },
      ),
    );
  });

  const renderMonitor = () =>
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

  const cardOf = (taskId: string) =>
    screen
      .getAllByTestId("task-monitor-task-card")
      .find((card) => card.dataset.taskId === taskId) as HTMLElement;

  it("holds Start until the task without a Service gets one on its card", async () => {
    renderMonitor();
    const user = userEvent.setup();

    const row = await screen.findByTestId("task-monitor-task-missing-service");
    expect(row).toHaveAttribute("data-task-id", unservedTaskId);
    expect(row).toHaveTextContent("Needs a Service before Start");
    expect(
      within(cardOf(unservedTaskId)).getByTestId(
        "task-monitor-task-setup-summary",
      ),
    ).toHaveTextContent(/^No Service ·/);
    // Setup appears once the monitor's state has been read.
    const readyCard = await screen.findByTestId(
      "task-monitor-coordinator-prestart",
    );
    expect(readyCard).toHaveTextContent("Not ready to start");
    expect(readyCard).toHaveTextContent("3. Verify end to end");
    const capsuleStart = screen.getByRole("button", { name: "Start" });
    const readyStart = screen.getByTestId("task-monitor-ready-start");
    expect(capsuleStart).toBeDisabled();
    expect(readyStart).toBeDisabled();

    // Cards name their Services once the project's Service list has loaded.
    await waitFor(() =>
      expect(
        within(cardOf(taskIds[0])).getByTestId(
          "task-monitor-task-setup-summary",
        ),
      ).toHaveTextContent(
        /^hey-hey-cli · Claude · Sonnet 5\.5 · Medium · Quick/,
      ),
    );
    await user.click(
      within(screen.getByTestId("task-monitor-task-service-picker")).getByRole(
        "combobox",
      ),
    );
    await user.click(
      await screen.findByRole("option", { name: /hey-hey-cli/ }),
    );

    await waitFor(() => expect(linkRequests).toHaveLength(1));
    expect(linkRequests[0]).toEqual({
      serviceId: SERVICE_ID,
      body: {
        entityType: ServiceLinkDtoEntityTypeEnum.Task,
        entityId: unservedTaskId,
      },
    });
    expect(
      screen.getByTestId("task-monitor-task-missing-service"),
    ).toHaveTextContent("Saving…");
    expect(capsuleStart).toBeDisabled();

    releaseLink();

    await waitFor(() =>
      expect(
        screen.queryByTestId("task-monitor-task-missing-service"),
      ).not.toBeInTheDocument(),
    );
    expect(
      within(cardOf(unservedTaskId)).getByTestId(
        "task-monitor-task-setup-summary",
      ),
    ).toHaveTextContent(/^hey-hey-cli ·/);
    expect(
      screen.getByTestId("task-monitor-coordinator-prestart"),
    ).toHaveTextContent("Ready to start");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Start" })).toBeEnabled(),
    );
    expect(screen.getByTestId("task-monitor-ready-start")).toBeEnabled();
  });

  it("leaves a task out of the run, keeps it across reopening, and brings it back in place", async () => {
    const saveDefinitions = () =>
      globalThis.mswServer.use(
        http.patch(
          "*/organizations/:organizationId/projects/:projectId/work-items/:taskId",
          async ({ request }) => {
            const body = (await request.json()) as {
              sections: { content: TaskMonitorExecutionDefinition }[];
            };
            const { content } = body.sections[0];
            items = items.map((item) =>
              item.id === MONITOR_ID
                ? {
                    ...item,
                    sections: [
                      {
                        id: "section-1",
                        key: "executionDefinition",
                        order: 0,
                        materializedMarkdown: JSON.stringify(content),
                      },
                    ],
                  }
                : item,
            );
            return ok({});
          },
        ),
      );
    saveDefinitions();
    const first = renderMonitor();
    const user = userEvent.setup();
    const includeBox = (taskId: string) =>
      within(cardOf(taskId)).getByTestId("task-monitor-task-include");

    // The task without a Service blocks Start until it is left out.
    expect(
      await screen.findByTestId("task-monitor-ready-start"),
    ).toBeDisabled();
    expect(includeBox(taskIds[0])).toBeChecked();

    await user.click(includeBox(unservedTaskId));

    await waitFor(() => expect(includeBox(unservedTaskId)).not.toBeChecked());
    expect(
      within(cardOf(unservedTaskId)).getByTestId(
        "task-monitor-task-not-included",
      ),
    ).toHaveTextContent("Not included");
    expect(
      screen.queryByTestId("task-monitor-task-missing-service"),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("task-monitor-ready-start")).toBeEnabled(),
    );
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();

    // Reopening reads the saved selection back.
    first.unmount();
    renderMonitor();
    await waitFor(() => expect(includeBox(unservedTaskId)).not.toBeChecked());
    expect(
      screen
        .getAllByTestId("task-monitor-task-card")
        .map((card) => card.dataset.taskId),
    ).toEqual([...taskIds]);

    // Checking it again returns it to its place and holds Start again.
    await user.click(includeBox(unservedTaskId));
    await waitFor(() => expect(includeBox(unservedTaskId)).toBeChecked());
    await waitFor(() =>
      expect(screen.getByTestId("task-monitor-ready-start")).toBeDisabled(),
    );

    // With every task left out, neither Start button is available.
    await user.click(includeBox(taskIds[2]));
    await waitFor(() => expect(includeBox(taskIds[2])).not.toBeChecked());
    await user.click(includeBox(taskIds[1]));
    await waitFor(() => expect(includeBox(taskIds[1])).not.toBeChecked());
    await user.click(includeBox(taskIds[0]));
    await waitFor(() => expect(includeBox(taskIds[0])).not.toBeChecked());
    expect(screen.getByTestId("task-monitor-ready-start")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
  });

  it("hides Completed and Superseded tasks and brings a reopened one back as it was", async () => {
    const [shipped, replaced, replacedUnchecked, dropped, open] = [
      1, 2, 3, 4, 5,
    ]
      .map(String)
      .map((digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`);
    const launchConfiguration = definition.executionPlan[0].launchConfiguration;
    const node = (taskId: string, dependsOnTaskIds: string[] = []) => ({
      taskId,
      dependsOnTaskIds,
      launchConfiguration,
    });
    const settled: TaskMonitorExecutionDefinition = {
      ...definition,
      executionPlan: [
        node(shipped),
        node(replaced, [shipped]),
        node(dropped),
        node(open, [replaced]),
      ],
      excludedTasks: [
        {
          taskId: replacedUnchecked,
          position: 2,
          dependsOnTaskIds: [],
          dependentTaskIds: [],
          launchConfiguration: { ...launchConfiguration, method: "plan" },
        },
      ],
    };
    const task = (id: string, status: string, served = true): FakeWorkItem => ({
      id,
      name: `Task ${id.slice(0, 1)}`,
      type: "STANDARD",
      status,
      serviceRelations: served ? [relationTo(id)] : [],
    });
    const monitorItem: FakeWorkItem = {
      ...initialItems()[0],
      sections: [
        {
          id: "section-1",
          key: "executionDefinition",
          order: 0,
          materializedMarkdown: JSON.stringify(settled),
        },
      ],
    };
    const tasks = (replacedUncheckedStatus: string, openStatus: string) => [
      monitorItem,
      // This type calls its Completed status SHIPPED.
      task(shipped, "SHIPPED", false),
      task(replaced, WorkStatus.Superseded, false),
      task(replacedUnchecked, replacedUncheckedStatus),
      task(dropped, openStatus === "SHIPPED" ? "SHIPPED" : "CANCELLED"),
      task(open, openStatus, false),
    ];
    items = tasks(WorkStatus.Superseded, WorkStatus.Backlog);
    globalThis.mswServer.use(
      http.get(
        "*/organizations/:organizationId/projects/:projectId/work-item-types",
        () =>
          ok([
            {
              status: "ACTIVE",
              definition: {
                key: "STANDARD",
                name: "Task",
                role: "work-item",
                sections: [],
                statuses: [
                  { name: "BACKLOG", meaning: { kind: "CUSTOM" } },
                  { name: "SHIPPED", meaning: { kind: "COMPLETED" } },
                  { name: "CANCELLED", meaning: { kind: "CANCELLED" } },
                ],
              },
            },
          ]),
      ),
    );
    const shownTaskIds = () =>
      screen
        .getAllByTestId("task-monitor-task-card")
        .map((card) => card.dataset.taskId);

    const first = renderMonitor();

    await screen.findByTestId("task-monitor-ready-start");
    expect(shownTaskIds()).toEqual([dropped, open]);
    expect(
      await screen.findByTestId("task-monitor-apply-unstarted-submit"),
    ).toHaveTextContent("Apply to 2 tasks");
    expect(
      screen
        .getAllByTestId("task-monitor-task-missing-service")
        .map((row) => row.dataset.taskId),
    ).toEqual([open]);

    // Nothing left to run.
    first.unmount();
    items = tasks(WorkStatus.Superseded, "SHIPPED");
    const second = renderMonitor();
    await waitFor(() =>
      expect(
        screen.queryByTestId("task-monitor-task-card"),
      ).not.toBeInTheDocument(),
    );
    expect(
      await screen.findByTestId("task-monitor-ready-start"),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();

    // Reopened: still unchecked, with its own launch setup.
    second.unmount();
    items = tasks(WorkStatus.Backlog, "SHIPPED");
    renderMonitor();
    await waitFor(() => expect(shownTaskIds()).toEqual([replacedUnchecked]));
    const card = within(cardOf(replacedUnchecked));
    expect(
      await card.findByTestId("task-monitor-task-include"),
    ).not.toBeChecked();
    await waitFor(() =>
      expect(
        card.getByTestId("task-monitor-task-setup-summary"),
      ).toHaveTextContent(/· Plan/),
    );
  });

  it("opens and saves a monitor saved with the retired full-verification choice, with no control for it", async () => {
    const legacy: TaskMonitorExecutionDefinition = {
      ...definition,
      launchPolicy: {
        terminalSupervision: {
          mode: "AGENT_DECIDES",
          requireFullVerification: true,
        },
      },
    };
    items = items.map((item) =>
      item.id === MONITOR_ID
        ? {
            ...item,
            sections: [
              {
                id: "section-1",
                key: "executionDefinition",
                order: 0,
                materializedMarkdown: JSON.stringify(legacy),
              },
            ],
          }
        : item,
    );
    const saved: TaskMonitorExecutionDefinition[] = [];
    globalThis.mswServer.use(
      http.patch(
        "*/organizations/:organizationId/projects/:projectId/work-items/:taskId",
        async ({ request }) => {
          const body = (await request.json()) as {
            sections: { content: TaskMonitorExecutionDefinition }[];
          };
          const { content } = body.sections[0];
          saved.push(content);
          items = items.map((item) =>
            item.id === MONITOR_ID
              ? {
                  ...item,
                  sections: [
                    {
                      id: "section-1",
                      key: "executionDefinition",
                      order: 0,
                      materializedMarkdown: JSON.stringify(content),
                    },
                  ],
                }
              : item,
          );
          return ok({});
        },
      ),
    );
    renderMonitor();
    const user = userEvent.setup();

    const requireReview = await screen.findByRole("radio", {
      name: /Require review/,
    });
    expect(
      screen.queryByRole("checkbox", { name: "Require full verification" }),
    ).not.toBeInTheDocument();

    await user.click(requireReview);

    await waitFor(() =>
      expect(saved.at(-1)?.launchPolicy.terminalSupervision.mode).toBe(
        "REQUIRE_REVIEW",
      ),
    );
  });

  it("starts required Review on the reviewer the user last chose, and keeps it on reopening", async () => {
    writeSurfaceSelection(TASK_MONITOR_REVIEW_SURFACE_ID, {
      provider: "claude",
      model: "claude-opus-5-5",
      reasoningEffort: "high",
    });
    const saved: TaskMonitorExecutionDefinition[] = [];
    globalThis.mswServer.use(
      http.patch(
        "*/organizations/:organizationId/projects/:projectId/work-items/:taskId",
        async ({ request }) => {
          const body = (await request.json()) as {
            sections: { content: TaskMonitorExecutionDefinition }[];
          };
          const { content } = body.sections[0];
          saved.push(content);
          items = items.map((item) =>
            item.id === MONITOR_ID
              ? {
                  ...item,
                  sections: [
                    {
                      id: "section-1",
                      key: "executionDefinition",
                      order: 0,
                      materializedMarkdown: JSON.stringify(content),
                    },
                  ],
                }
              : item,
          );
          return ok({});
        },
      ),
    );
    const first = renderMonitor();
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("radio", { name: /Require review/ }),
    );

    await waitFor(() =>
      expect(saved.at(-1)?.launchPolicy.terminalSupervision).toMatchObject({
        mode: "REQUIRE_REVIEW",
        reviewRuntime: {
          provider: "claude",
          model: "claude-opus-5-5",
          reasoningEffort: "high",
        },
      }),
    );

    // Reopened, the monitor shows its own saved reviewer, not later memory.
    writeSurfaceSelection(TASK_MONITOR_REVIEW_SURFACE_ID, {
      provider: "codex",
      model: "gpt-5.6-sol",
      reasoningEffort: "medium",
    });
    first.unmount();
    renderMonitor();
    expect(
      await screen.findByTestId("task-monitor-review-runtime"),
    ).toBeInTheDocument();
    expect(
      saved.at(-1)?.launchPolicy.terminalSupervision.reviewRuntime?.model,
    ).toBe("claude-opus-5-5");
    expect(
      screen.getByTestId("task-monitor-review-runtime"),
    ).not.toHaveTextContent(/gpt-5\.6-sol|GPT/);
  });
});
