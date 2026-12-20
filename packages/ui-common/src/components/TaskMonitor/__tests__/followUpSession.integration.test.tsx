import { ApolloProvider } from "@apollo/client/react";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentSessionType,
  AuthorizationProtocolVersion,
  CurrentControllerMachineEligibilityState,
  EntityType,
  MachineExecutionReadinessState,
  TaskMonitorFollowUpKind,
  TaskMonitorFollowUpState,
  type ConversationStartRunRequestDto,
  type MachineDto,
  type TaskMonitorFollowUp,
} from "../../../api";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import { startControllerInputs } from "../../../generated/controller-action-inputs";
import "../../../i18n";
import { TEST_CAPABILITY_CATALOG } from "../../../test/capabilityCatalogFixture";
import { FakeWorkItemServer } from "../../../test/workItemGraphQL";
import { setMachineCapabilityCatalogState } from "../../AgentSession/capabilityCatalog";
import { FollowUpSessionDialog } from "../FollowUpSessionDialog";

const ORGANIZATION_ID = "org-1";
const PROJECT_ID = "project-1";
const MONITOR_ID = "monitor-1";
const TASK_MACHINE = "machine-task";
const MONITOR_MACHINE = "machine-monitor";
const BELL_TASK = "task-bell";
const INBOX_TASK = "task-inbox";
const BELL_SESSION = "session-bell";
const INBOX_SESSION = "session-inbox";
const API_SERVICE = "service-api";
const WEB_SERVICE = "service-web";

/**
 * An in-memory platform. Controller authorization resolves only for an existing
 * session bound to the selected machine, and a start is accepted only with the
 * inputs that were authorized.
 */
const platform = vi.hoisted(() => {
  const state = {
    sessions: new Map<string, Record<string, any>>(),
    events: [] as string[],
    starts: [] as Array<Record<string, any>>,
    operations: new Map<string, Record<string, unknown>>(),
    authorizedInputs: new Map<string, unknown>(),
    pingAcknowledged: true,
    startState: "SUCCEEDED",
    machines: [] as unknown[],
  };
  const httpError = (status: number, message: string) =>
    Object.assign(new Error(message), {
      response: { status, data: { message } },
    });

  return { state, httpError };
});

vi.mock("../../../clients/dataClient", () => ({
  dataClient: {
    request: vi.fn(async ({ url }: { url: string }) => {
      const session = /agent-sessions\/([^/]+)$/.exec(url)?.[1];

      if (session) {
        const found = platform.state.sessions.get(session);
        if (!found) {
          throw platform.httpError(404, "Agent session not found");
        }
        return { data: { data: { ...found } } };
      }
      if (url.endsWith("/services")) {
        return {
          data: {
            data: [
              { id: "service-api", name: "Platform API" },
              { id: "service-web", name: "Web App" },
            ],
          },
        };
      }
      throw new Error(`Unexpected read ${url}`);
    }),
  },
}));

vi.mock("../../../clients/serviceClients", () => ({
  projectsClient: { cancelAgentOperationInput: vi.fn() },
  machinesClient: {
    listMachines: vi.fn(async () => ({
      data: { data: { machines: platform.state.machines } },
    })),
    pingMachine: vi.fn(async () => {
      platform.state.events.push("ping");
      return {
        data: { data: { acknowledged: platform.state.pingAcknowledged } },
      };
    }),
  },
  agentSessionsClient: {
    updateAgentSession: vi.fn(async (request: any) => {
      platform.state.events.push("bind");
      const session = platform.state.sessions.get(request.agentSessionId)!;
      Object.assign(session, request.updateAgentSessionDto);
      return { data: { data: { ...session } } };
    }),
    createAgentSessionConversation: vi.fn(async (request: any) => {
      platform.state.events.push("conversation");
      const session = platform.state.sessions.get(request.agentSessionId)!;
      session.conversationId = "conversation-new";
      return {
        data: {
          data: {
            agentSession: { ...session },
            conversation: { id: "conversation-new" },
          },
        },
      };
    }),
  },
  unifiedApiClient: {
    createAgentSession: vi.fn(async (request: any) => {
      platform.state.events.push("create");
      const session = {
        ...request.createAgentSessionDto,
        id: "session-new",
        status: "NOT_STARTED",
      };
      platform.state.sessions.set(session.id, session);
      return { data: { data: { ...session } } };
    }),
    startConversationRun: vi.fn(async (request: any) => {
      platform.state.events.push("start");
      const dto = request.conversationStartRunRequestDto;
      const authorized = platform.state.authorizedInputs.get(
        dto.agentSessionId,
      );
      const {
        authorization: _authorization,
        operationId: _operationId,
        operationFingerprint: _fingerprint,
        machineId: _machineId,
        ...intent
      } = dto;
      const { startControllerInputs: submitted } =
        await import("../../../generated/controller-action-inputs");
      if (JSON.stringify(submitted(intent)) !== JSON.stringify(authorized)) {
        throw platform.httpError(403, "Inputs differ from those authorized");
      }
      platform.state.starts.push(dto);
      platform.state.operations.set(dto.operationId, {
        operationId: dto.operationId,
        fingerprint: dto.operationFingerprint,
        kind: "START_RUN",
        state: platform.state.startState,
        messageId: "message-1",
        triggerMessageId: "trigger-1",
        message: "The CLI refused to start the run.",
      });
      return {
        data: {
          data: {
            operationId: dto.operationId,
            operationFingerprint: dto.operationFingerprint,
            operationState: platform.state.startState,
            dispatched: true,
            triggerMessageId: "trigger-1",
          },
        },
      };
    }),
    getAgentOperation: vi.fn(async ({ operationId }: any) => {
      const operation = platform.state.operations.get(operationId);
      if (!operation) {
        throw platform.httpError(404, "Agent operation not found");
      }
      return { data: { data: operation } };
    }),
  },
  controllerAuthorizationClient: {
    resolveControllerAuthorization: vi.fn(async (request: any) => {
      platform.state.events.push("authorize");
      const { machineId, action } =
        request.resolveControllerAuthorizationRequestDto;
      const session = platform.state.sessions.get(action.targetId);
      if (!session || session.machineId !== machineId) {
        throw platform.httpError(403, "TARGET_MISMATCH");
      }
      platform.state.authorizedInputs.set(action.targetId, action.inputs);
      return {
        data: {
          data: {
            outcome: "ACTIVE_GRANT",
            authorization: { kind: "bounded_grant", grantId: "grant-1" },
          },
        },
      };
    }),
  },
}));

vi.mock("../../../data/hooks/useUserPairedMachines", () => ({
  useUserPairedMachines: () => ({
    machines: platform.state.machines,
    isFetched: true,
    isLoading: false,
    error: null,
  }),
}));

vi.mock("../../AgentSession/useModelSelectionFavorites", () => ({
  useModelSelectionFavorites: () => ({
    favorites: [],
    isLoading: false,
    isFetched: true,
    error: null,
    addFavorite: vi.fn(),
    removeFavorite: vi.fn(),
  }),
}));

const machine = (machineId: string): MachineDto => ({
  machineId,
  name: machineId,
  pairedAt: "2026-09-01T00:00:00Z",
  active: true,
  authorizationProtocolVersion: AuthorizationProtocolVersion.NUMBER_2,
  executionReadiness: MachineExecutionReadinessState.Ready,
  currentControllerCredentialId: null,
  currentControllerEligibility:
    CurrentControllerMachineEligibilityState.Eligible,
});

/** A Task's coding session as the monitor started it. */
const taskSession = (
  id: string,
  taskId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id,
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
  type: AgentSessionType.Coding,
  entityType: EntityType.Task,
  entityId: taskId,
  machineId: TASK_MACHINE,
  status: "COMPLETED",
  serviceIds: [API_SERVICE],
  launchServiceId: API_SERVICE,
  servicePlaces: [],
  config: {
    type: "CODING_SESSION",
    version: "v2",
    model: "claude-opus-5-5",
    servicePlaceChoices: [{ serviceId: API_SERVICE, kind: "MAIN_FOLDER" }],
  },
  ...overrides,
});

const followUp = (
  id: string,
  sourceTaskId: string,
  overrides: Partial<TaskMonitorFollowUp> = {},
): TaskMonitorFollowUp => ({
  id,
  kind: TaskMonitorFollowUpKind.ProblemFound,
  summary: `Problem ${id}`,
  whyNotBlocking: `Why ${id} did not block`,
  settledBy: `What settles ${id}`,
  sourceTaskId,
  evidence: { summary: `Evidence for ${id}` },
  state: TaskMonitorFollowUpState.Open,
  recordedAt: "2026-12-07T00:00:00.000Z",
  ...overrides,
});

const bellProblem = followUp("bell", BELL_TASK);
const inboxCheck = followUp("inbox", INBOX_TASK, {
  kind: TaskMonitorFollowUpKind.CheckToRun,
  evidence: {
    summary: "Seen in the session",
    agentSessionId: INBOX_SESSION,
    messageId: "message-inbox",
  },
});

function CurrentPath() {
  return <output data-testid="path">{useLocation().pathname}</output>;
}

const open = ({
  followUps,
  linked = new Map([
    [BELL_TASK, BELL_SESSION],
    [INBOX_TASK, INBOX_SESSION],
  ]),
}: {
  followUps: readonly TaskMonitorFollowUp[];
  linked?: ReadonlyMap<string, string>;
}) => {
  const server = new FakeWorkItemServer([
    {
      id: BELL_TASK,
      name: "Add a notifications bell",
      type: "STANDARD",
      status: "ACTIVE",
      serviceRelations: [
        { serviceId: API_SERVICE },
        { serviceId: WEB_SERVICE },
      ],
    },
    {
      id: INBOX_TASK,
      name: "Mark inbox items read",
      type: "STANDARD",
      status: "ACTIVE",
    },
  ]);
  const onClose = vi.fn();
  const onStarted = vi.fn();
  render(
    <QueryClientProvider client={server.queryClient}>
      <ApolloProvider client={server.graphql.apollo}>
        <MemoryRouter>
          <ThemeProvider theme={createHeyTheme("light")}>
            <FollowUpSessionDialog
              organizationId={ORGANIZATION_ID}
              projectId={PROJECT_ID}
              monitorId={MONITOR_ID}
              followUps={followUps}
              linkedSessionIds={linked}
              monitorMachineId={MONITOR_MACHINE}
              onStarted={onStarted}
              onClose={onClose}
            />
            <CurrentPath />
          </ThemeProvider>
        </MemoryRouter>
      </ApolloProvider>
    </QueryClientProvider>,
  );

  return { server, onClose, onStarted };
};

const submitButton = () => screen.getByTestId("follow-up-session-submit");

const submit = async () => {
  await waitFor(() => expect(submitButton()).toBeEnabled(), {
    timeout: 5_000,
  });
  fireEvent.click(submitButton());
};

const chooseTask = async (name: string) => {
  fireEvent.mouseDown(await screen.findByRole("combobox", { name: "Work on" }));
  const option = await screen.findByRole("option", { name });
  fireEvent.click(option);
};

const sentStart = (index = 0) =>
  platform.state.starts[index] as unknown as ConversationStartRunRequestDto;

const openingMessage = () =>
  (sentStart().payload as { userMessage: string }).userMessage;

/**
 * Nothing the window does may write to a work item, follow-ups included: every
 * GraphQL operation it sends is a read, and the REST mocks offer no writes.
 */
const workItemWrites = (server: FakeWorkItemServer) =>
  server.requests
    .map(({ operationName }) => operationName)
    .filter((name) => !String(name).startsWith("Get"));

describe("Starting one session about selected follow-ups", () => {
  beforeEach(() => {
    localStorage.clear();
    Object.assign(platform.state, {
      pingAcknowledged: true,
      startState: "SUCCEEDED",
      machines: [machine(TASK_MACHINE), machine(MONITOR_MACHINE)],
    });
    platform.state.sessions.clear();
    platform.state.sessions.set(
      BELL_SESSION,
      taskSession(BELL_SESSION, BELL_TASK),
    );
    platform.state.sessions.set(
      INBOX_SESSION,
      taskSession(INBOX_SESSION, INBOX_TASK, {
        servicePlaces: [
          {
            serviceId: API_SERVICE,
            kind: "WORKTREE",
            branch: "feature/inbox",
            worktreePath: "/repo/.worktrees/feature-inbox",
            recordedAt: "2026-12-06T00:00:00.000Z",
            changedDuringSession: true,
          },
        ],
      }),
    );
    platform.state.operations.clear();
    platform.state.authorizedInputs.clear();
    platform.state.events.length = 0;
    platform.state.starts.length = 0;
    for (const machineId of [TASK_MACHINE, MONITOR_MACHINE]) {
      setMachineCapabilityCatalogState(machineId, {
        status: "ready",
        catalog: TEST_CAPABILITY_CATALOG,
      });
    }
  });

  it("shows every selected follow-up read-only, asks for the Task, and creates nothing on cancel", async () => {
    const { server, onClose, onStarted } = open({
      followUps: [bellProblem, inboxCheck],
    });

    const dialog = await screen.findByTestId("follow-up-session-dialog");
    expect(dialog).toHaveTextContent("Discuss 2 follow-ups");
    const shown = within(dialog).getAllByTestId("follow-up-session-follow-up");
    expect(shown.map((item) => item.dataset.followUpId)).toEqual([
      "bell",
      "inbox",
    ]);
    for (const part of [
      "Problem found",
      "Problem bell",
      "Why bell did not block",
      "What settles bell",
      "Evidence for bell",
    ]) {
      expect(shown[0]).toHaveTextContent(part);
    }
    expect(shown[1]).toHaveTextContent("Check to run");
    expect(
      await within(shown[1]).findByRole("link", {
        name: "Mark inbox items read",
      }),
    ).toBeInTheDocument();
    expect(
      within(shown[1]).getByRole("link", { name: "session message" }),
    ).toBeInTheDocument();

    // Different source Tasks: nothing is chosen for the person.
    expect(screen.getByTestId("follow-up-session-work-on")).toHaveValue("");
    expect(dialog).toHaveTextContent("Choose the one the session works on.");
    expect(submitButton()).toBeDisabled();

    fireEvent.click(screen.getByTestId("follow-up-session-cancel"));
    expect(onClose).toHaveBeenCalled();
    expect(onStarted).not.toHaveBeenCalled();
    expect(platform.state.events).toEqual([]);
    expect(platform.state.sessions.size).toBe(2);
    expect(workItemWrites(server)).toEqual([]);
  });

  it("starts one Quick session on the chosen Task where its session worked, holding every follow-up and the notes", async () => {
    const { server, onClose, onStarted } = open({
      followUps: [bellProblem, inboxCheck],
    });

    await chooseTask("Mark inbox items read");
    fireEvent.change(screen.getByTestId("follow-up-session-notes"), {
      target: { value: "Start with the inbox." },
    });
    await submit();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // The started session is handed back once, so the caller can record it.
    expect(onStarted).toHaveBeenCalledExactlyOnceWith("session-new");

    expect(platform.state.events).toEqual([
      "ping",
      "create",
      "bind",
      "conversation",
      "authorize",
      "start",
    ]);
    expect(platform.state.starts).toHaveLength(1);
    const choices = [
      {
        serviceId: API_SERVICE,
        kind: "WORKTREE",
        branch: "feature/inbox",
        newBranch: false,
      },
    ];
    expect(sentStart()).toMatchObject({
      machineId: TASK_MACHINE,
      serviceIds: [API_SERVICE],
      launchServiceId: API_SERVICE,
      servicePlaceChoices: choices,
      handlerPromptType: "quick",
      payload: {
        promptType: "quick",
        entity: { entityType: "TASK", entityId: INBOX_TASK },
      },
    });
    expect(platform.state.sessions.get("session-new")).toMatchObject({
      entityType: "TASK",
      entityId: INBOX_TASK,
      machineId: TASK_MACHINE,
      config: { method: "quick", servicePlaceChoices: choices },
    });
    expect(platform.state.authorizedInputs.get("session-new")).toEqual(
      startControllerInputs(sentStart()),
    );

    const message = openingMessage();
    expect(message).toContain("the Task Monitor recorded the follow-ups below");
    expect(message).toContain("only these");
    for (const id of ["bell", "inbox"]) {
      expect(message).toContain(`Problem ${id}`);
      expect(message).toContain(`Why ${id} did not block`);
      expect(message).toContain(`What settles ${id}`);
    }
    expect(message).toContain(`@[task:${BELL_TASK}|Add a notifications bell]`);
    expect(message).toContain("@[message:message-inbox|session message]");
    expect(message).toContain("Start with the inbox.");

    await waitFor(() =>
      expect(screen.getByTestId("path")).toHaveTextContent(
        `/projects/${PROJECT_ID}/resolve-agent-session-by-id/session-new`,
      ),
    );
    expect(workItemWrites(server)).toEqual([]);
  });

  it("defaults to the shared Task and follows the session its evidence names", async () => {
    const onBell = followUp("bell-2", BELL_TASK, {
      evidence: { summary: "Seen", agentSessionId: BELL_SESSION },
    });
    open({ followUps: [bellProblem, onBell], linked: new Map() });

    await waitFor(() =>
      expect(screen.getByTestId("follow-up-session-work-on")).toHaveValue(
        BELL_TASK,
      ),
    );
    await submit();
    await waitFor(() => expect(platform.state.starts).toHaveLength(1));

    expect(sentStart()).toMatchObject({
      machineId: TASK_MACHINE,
      serviceIds: [API_SERVICE],
      servicePlaceChoices: [{ serviceId: API_SERVICE, kind: "MAIN_FOLDER" }],
      payload: { entity: { entityType: "TASK", entityId: BELL_TASK } },
    });
  });

  it("says before starting that every Service uses its main folder when no session is known", async () => {
    open({ followUps: [bellProblem], linked: new Map() });

    const notices = await screen.findAllByTestId(
      "follow-up-session-main-folder",
    );
    expect(notices.map((notice) => notice.textContent)).toEqual([
      expect.stringContaining("Platform API"),
      expect.stringContaining("Web App"),
    ]);
    expect(platform.state.events).toEqual([]);

    await submit();
    await waitFor(() => expect(platform.state.starts).toHaveLength(1));
    expect(sentStart()).toMatchObject({
      machineId: MONITOR_MACHINE,
      serviceIds: [API_SERVICE, WEB_SERVICE],
      servicePlaceChoices: [
        { serviceId: API_SERVICE, kind: "MAIN_FOLDER" },
        { serviceId: WEB_SERVICE, kind: "MAIN_FOLDER" },
      ],
      payload: { entity: { entityType: "TASK", entityId: BELL_TASK } },
    });
  });

  it("keeps the window and notes through a failed start, then retries on the same session", async () => {
    const { onClose, onStarted } = open({ followUps: [bellProblem] });
    fireEvent.change(screen.getByTestId("follow-up-session-notes"), {
      target: { value: "Only the bell." },
    });

    platform.state.startState = "FAILED";
    await submit();
    await waitFor(async () =>
      expect(
        await screen.findByTestId("follow-up-session-error"),
      ).toHaveTextContent("failed this operation"),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(onStarted).not.toHaveBeenCalled();
    expect(screen.getByTestId("follow-up-session-notes")).toHaveValue(
      "Only the bell.",
    );

    platform.state.startState = "SUCCEEDED";
    await submit();
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    expect(
      platform.state.events.filter((event) => event === "create"),
    ).toHaveLength(1);
    expect(platform.state.starts).toHaveLength(2);
    expect(sentStart(1).agentSessionId).toBe("session-new");
    expect(onStarted).toHaveBeenCalledExactlyOnceWith("session-new");
  });
});
