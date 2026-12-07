import type { ApolloClient } from "@apollo/client";
import { useApolloClient } from "@apollo/client/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axios from "axios";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthorizationProtocolVersion,
  CurrentControllerMachineEligibilityState,
  MachineExecutionReadinessState,
  TaskMonitorFollowUpKind,
  TaskMonitorFollowUpState,
  WorkItemSectionRevisionConflictCode,
  WorkStatus,
  type MachineDto,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorFollowUp,
} from "../../../api";
import { createApiRuntime, registerApiRuntime } from "../../../clients";
import { getGraphQLClients } from "../../../data/graphql/client";
import { ProjectContext } from "../../../contexts";
import { workItemHandlers } from "../../../test/workItemGraphQLHandlers";
import type { FakeWorkItem } from "../../../test/workItemGraphQLAnswers";
import { ActionsCapsuleProvider } from "../../ActionsCapsule/ActionsCapsuleProvider";
import { TaskMonitor } from "../TaskMonitor";
import { createSession } from "./taskMonitorTestFixtures";

const USER_ID = "77777777-7777-4777-8777-777777777777";

vi.mock("../../../contexts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../contexts")>()),
  useAuth: () => ({ user: { id: USER_ID } }),
  TrackingProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../useTaskMonitorSessionReports", () => ({
  useTaskMonitorCoordinatorConversation: () => ({
    session: { ...createSession(), conversationId: "coordinator-conversation" },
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
  AgentConversationView: () => null,
}));

const ORGANIZATION_ID = "org-1";
const PROJECT_ID = "project-1";
const MONITOR_ID = "66666666-6666-4666-8666-666666666666";
const TASK_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "44444444-4444-4444-8444-444444444444";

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

const followUp = (
  id: string,
  overrides: Partial<TaskMonitorFollowUp> = {},
): TaskMonitorFollowUp => ({
  id,
  kind: TaskMonitorFollowUpKind.ProblemFound,
  summary: `Bell count stays at 4 after "Mark all read" (${id})`,
  whyNotBlocking: "The count comes from the existing inbox query.",
  settledBy: "Refresh unread counts when items are marked read.",
  sourceTaskId: TASK_ID,
  evidence: {
    summary: "Reproduced in the session",
    agentSessionId: SESSION_ID,
    messageId: "88888888-8888-4888-8888-888888888888",
  },
  state: TaskMonitorFollowUpState.Open,
  recordedAt: "2026-12-07T00:00:00.000Z",
  ...overrides,
});

const definitionWith = (
  followUps: TaskMonitorFollowUp[] | undefined,
): TaskMonitorExecutionDefinition => ({
  kind: "task",
  executionPlan: [
    {
      taskId: TASK_ID,
      dependsOnTaskIds: [],
      launchConfiguration: {
        method: "quick",
        provider: "claude",
        model: "claude-sonnet-5-5",
        reasoningEffort: "medium",
      },
      agentSessionId: SESSION_ID,
    },
  ],
  launchPolicy: { terminalSupervision: { mode: "AGENT_DECIDES" } },
  cursor: 0,
  ...(followUps ? { followUps } : {}),
});

/** The server's copy of the monitor: its definition and section revision. */
let stored: { definition: TaskMonitorExecutionDefinition; revision: number };

const items = (): FakeWorkItem[] => [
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
        materializedMarkdown: JSON.stringify(stored.definition),
        contentRevision: `rev-${String(stored.revision)}`,
      },
    ],
  },
  {
    id: TASK_ID,
    name: "Add a notifications bell",
    type: "STANDARD",
    status: WorkStatus.Active,
    serviceRelations: [],
  },
];

let graphql: ApolloClient | null = null;
const CaptureGraphQLClient = () => {
  graphql = useApolloClient();
  return null;
};

/** What a change notification does: every active read asks again. */
const readEverythingAgain = async (queryClient: QueryClient) => {
  if (!graphql) {
    throw new Error("The GraphQL client was not captured.");
  }
  await Promise.all([
    ...[...getGraphQLClients(graphql)].map((client) =>
      client.refetchQueries({ include: "active" }),
    ),
    queryClient.invalidateQueries(),
  ]);
};

const ok = (data: unknown) =>
  HttpResponse.json({
    success: true,
    message: "ok",
    data,
    timestamp: "2026-12-07T00:00:00.000Z",
    statusCode: 200,
  });

interface SaveRequest {
  content: TaskMonitorExecutionDefinition;
  expectedContentRevision?: string;
}

const renderMonitor = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <CaptureGraphQLClient />
      <MemoryRouter>
        <ProjectContext.Provider
          value={{
            organizationId: ORGANIZATION_ID,
            projectId: PROJECT_ID,
            navigate: vi.fn(),
          }}
        >
          <ActionsCapsuleProvider>
            <TaskMonitor
              organizationId={ORGANIZATION_ID}
              projectId={PROJECT_ID}
              monitorId={MONITOR_ID}
            />
          </ActionsCapsuleProvider>
        </ProjectContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { queryClient, unmount };
};

const showFollowUps = async (user: ReturnType<typeof userEvent.setup>) => {
  const segment = (await screen.findAllByTestId("pane-toggle-segment")).find(
    (candidate) => candidate.dataset.value === "followUps",
  );
  if (!segment) {
    throw new Error("The Follow-ups pane button is missing.");
  }
  await user.click(segment);
  await waitFor(() =>
    expect(screen.getByTestId("task-monitor-follow-ups-pane")).toHaveAttribute(
      "data-open",
      "true",
    ),
  );
  return screen.getByTestId("task-monitor-follow-ups-pane");
};

const cardFor = (pane: HTMLElement, id: string): HTMLElement => {
  const card = within(pane)
    .getAllByTestId("task-monitor-follow-up")
    .find((candidate) => candidate.dataset.followUpId === id);
  if (!card) {
    throw new Error(`Follow-up ${id} is not shown.`);
  }
  return card;
};

describe("Task Monitor Follow-ups pane", () => {
  let saves: SaveRequest[];
  /** Saves the server refuses because another writer saved first. */
  let concurrentWrites: (() => void)[];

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
    stored = { definition: definitionWith(undefined), revision: 1 };
    saves = [];
    concurrentWrites = [];
    globalThis.mswServer.use(
      ...workItemHandlers(items),
      http.get("*/api/v1/machines", () => ok({ machines: [machine] })),
      http.post(
        "*/organizations/:organizationId/projects/:projectId/work-items/execution-state\\:batch",
        () => ok({ items: [{ workItemId: MONITOR_ID, result: "MISSING" }] }),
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
        () => ok([{ ...createSession(), id: SESSION_ID }]),
      ),
      http.patch(
        "*/organizations/:organizationId/projects/:projectId/work-items/:taskId",
        async ({ request }) => {
          const body = (await request.json()) as { sections: SaveRequest[] };
          const save = body.sections[0];
          saves.push(save);

          const concurrent = concurrentWrites.shift();
          if (concurrent) {
            concurrent();
          }
          if (
            save.expectedContentRevision !== `rev-${String(stored.revision)}`
          ) {
            return HttpResponse.json(
              {
                success: false,
                code: WorkItemSectionRevisionConflictCode.WorkItemSectionRevisionConflict,
                message: "The section changed since it was read.",
                statusCode: 409,
              },
              { status: 409 },
            );
          }
          stored = {
            definition: save.content,
            revision: stored.revision + 1,
          };
          return ok({});
        },
      ),
    );
  });

  it("shows an empty state for a monitor that has never recorded a follow-up", async () => {
    renderMonitor();
    const pane = await showFollowUps(userEvent.setup());

    expect(
      within(pane).getByTestId("task-monitor-follow-ups-empty"),
    ).toBeInTheDocument();
    expect(within(pane).queryAllByTestId("task-monitor-follow-up")).toEqual([]);
  });

  it("shows each recorded field, and a follow-up recorded during the run appears", async () => {
    stored.definition = definitionWith([followUp("problem-1")]);
    const { queryClient } = renderMonitor();
    const pane = await showFollowUps(userEvent.setup());

    const card = cardFor(pane, "problem-1");
    expect(
      within(card).getByTestId("task-monitor-follow-up-kind"),
    ).toHaveTextContent("Problem found");
    expect(
      within(card).getByTestId("task-monitor-follow-up-summary"),
    ).toHaveTextContent('Bell count stays at 4 after "Mark all read"');
    expect(
      within(card).getByTestId("task-monitor-follow-up-why"),
    ).toHaveTextContent("The count comes from the existing inbox query.");
    expect(
      within(card).getByTestId("task-monitor-follow-up-settled-by"),
    ).toHaveTextContent("Refresh unread counts when items are marked read.");
    expect(
      within(card).getByTestId("task-monitor-follow-up-source"),
    ).toHaveTextContent("Add a notifications bell");
    expect(
      within(card).getByTestId("task-monitor-follow-up-evidence"),
    ).toHaveTextContent("Reproduced in the session");
    expect(
      within(card).getByTestId("task-monitor-follow-up-evidence-link"),
    ).toHaveAttribute(
      "href",
      `/projects/${PROJECT_ID}/resolve-message/88888888-8888-4888-8888-888888888888`,
    );

    // The monitor records a check it could not run, and the server reports it.
    stored = {
      definition: definitionWith([
        followUp("problem-1"),
        followUp("check-1", {
          kind: TaskMonitorFollowUpKind.CheckToRun,
          summary: "Couldn't send a test digest email",
        }),
      ]),
      revision: stored.revision + 1,
    };
    await act(async () => {
      await readEverythingAgain(queryClient);
    });

    await waitFor(() =>
      expect(
        within(cardFor(pane, "check-1")).getByTestId(
          "task-monitor-follow-up-kind",
        ),
      ).toHaveTextContent("Check to run"),
    );
  });

  it("marks a follow-up Done without losing one the monitor records at the same moment", async () => {
    const before = definitionWith([followUp("problem-1")]);
    stored.definition = before;
    renderMonitor();
    const user = userEvent.setup();
    const pane = await showFollowUps(user);

    // The monitor saves a new follow-up after the pane read the record.
    concurrentWrites.push(() => {
      stored = {
        definition: {
          ...stored.definition,
          followUps: [
            ...(stored.definition.followUps ?? []),
            followUp("check-1", { kind: TaskMonitorFollowUpKind.CheckToRun }),
          ],
        },
        revision: stored.revision + 1,
      };
    });

    await user.click(
      within(cardFor(pane, "problem-1")).getByTestId(
        "task-monitor-follow-up-actions",
      ),
    );
    await user.click(await screen.findByTestId("task-monitor-follow-up-done"));

    await waitFor(() =>
      expect(cardFor(pane, "problem-1")).toHaveAttribute("data-state", "DONE"),
    );

    // The first save was refused as out of date and reapplied to a fresh read.
    expect(saves).toHaveLength(2);
    expect(saves[0].expectedContentRevision).toBe("rev-1");
    expect(saves[1].expectedContentRevision).toBe("rev-2");

    const [resolved, recorded] = stored.definition.followUps ?? [];
    expect(resolved).toEqual({
      ...followUp("problem-1"),
      state: TaskMonitorFollowUpState.Done,
      resolvedAt: expect.any(String),
      resolvedBy: USER_ID,
    });
    expect(recorded).toEqual(
      followUp("check-1", { kind: TaskMonitorFollowUpKind.CheckToRun }),
    );
    // Nothing but the follow-up changed: no task progress, cursor or plan.
    expect({ ...stored.definition, followUps: undefined }).toEqual({
      ...before,
      followUps: undefined,
    });
    expect(
      within(cardFor(pane, "problem-1")).queryByTestId(
        "task-monitor-follow-up-actions",
      ),
    ).not.toBeInTheDocument();
  });

  it("keeps a dismissed follow-up dismissed when the monitor is opened again", async () => {
    stored.definition = definitionWith([
      followUp("problem-1", {
        proposalId: "99999999-9999-4999-8999-999999999999",
      }),
    ]);
    const first = renderMonitor();
    const user = userEvent.setup();
    const pane = await showFollowUps(user);

    expect(
      within(cardFor(pane, "problem-1")).getByTestId(
        "task-monitor-follow-up-proposed",
      ),
    ).toBeInTheDocument();
    await user.click(
      within(cardFor(pane, "problem-1")).getByTestId(
        "task-monitor-follow-up-actions",
      ),
    );
    await user.click(
      await screen.findByTestId("task-monitor-follow-up-dismiss"),
    );
    await waitFor(() => expect(saves).toHaveLength(1));

    // A dismissed follow-up no longer waits on the proposal.
    expect(stored.definition.followUps?.[0]).toEqual({
      ...followUp("problem-1"),
      state: TaskMonitorFollowUpState.Dismissed,
      resolvedAt: expect.any(String),
      resolvedBy: USER_ID,
    });

    // Reopen from the server's copy.
    first.unmount();
    renderMonitor();
    const reopened = await showFollowUps(user);
    expect(cardFor(reopened, "problem-1")).toHaveAttribute(
      "data-state",
      "DISMISSED",
    );
    expect(
      within(cardFor(reopened, "problem-1")).getByTestId(
        "task-monitor-follow-up-state",
      ),
    ).toHaveTextContent("Dismissed");
  });
});
