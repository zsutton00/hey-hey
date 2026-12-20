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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentSessionType,
  AuthorizationProtocolVersion,
  CurrentControllerMachineEligibilityState,
  EntityType,
  MachineExecutionReadinessState,
  type AgentSessionDto,
  type ConversationStartRunRequestDto,
  type MachineDto,
  type ReportDto,
} from "../../../api";
import { ModalProvider, useModal } from "../../../contexts/ModalContext";
import { copyPersistentModalRequest } from "../../../contexts/types/persistentModalRequest";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import { startControllerInputs } from "../../../generated/controller-action-inputs";
import "../../../i18n";
import { TEST_CAPABILITY_CATALOG } from "../../../test/capabilityCatalogFixture";
import { FakeWorkItemServer } from "../../../test/workItemGraphQL";
import { setMachineCapabilityCatalogState } from "../../AgentSession/capabilityCatalog";
import { ReportViewer } from "../../Reports/ReportViewer";
import {
  buildReviewReport,
  pagingReviewPayload,
  reachabilityReviewPayload,
} from "../../Reports/viewer/reviewReport.fixtures";
import { log } from "../../../utils/logger";
import { ReviewFindingSessionDialog } from "../ReviewFindingSessionDialog";
import {
  reviewFindingSessionOutbox,
  reviewFindingSessionStorageKey,
} from "../reviewFindingSessions";

const ORGANIZATION_ID = "org-1";
const PROJECT_ID = "project-1";
const MACHINE_ID = "machine-review";
const TASK_ID = "task-reviewed";
const REVIEWED_ID = "session-reviewed";
const REVIEWED_CONVERSATION_ID = "conversation-reviewed";
const API_SERVICE = "service-api";
const WEB_SERVICE = "service-web";

/**
 * An in-memory platform holding the reviewed session. Controller authorization
 * resolves only for an existing session bound to the selected machine, and a
 * start is accepted only with the inputs that were authorized.
 */
const platform = vi.hoisted(() => {
  const state = {
    sessions: new Map<string, Record<string, any>>(),
    events: [] as string[],
    starts: [] as Array<Record<string, any>>,
    operations: new Map<string, Record<string, unknown>>(),
    /** Decisions stored on conversations, one per type and suggestion id. */
    decisions: [] as Array<Record<string, any>>,
    decisionWrites: 0,
    /** How many decision writes fail before one is answered. */
    decisionFailures: 0,
    authorizedInputs: new Map<string, unknown>(),
    pingAcknowledged: true,
    refuseAuthorization: false,
    startState: "SUCCEEDED",
    loseStartResponse: false,
    loseConversationResponse: false,
    operationReadFails: false,
    machine: undefined as unknown,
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
  suggestionsClient: {
    recordSuggestionDecision: vi.fn(async (request: any) => {
      platform.state.decisionWrites += 1;
      if (platform.state.decisionFailures > 0) {
        platform.state.decisionFailures -= 1;
        throw platform.httpError(503, "Service unavailable");
      }
      const {
        type,
        suggestionId,
        suggestionDecisionRequestDto: body,
      } = request;
      const existing = platform.state.decisions.find(
        (decision) => decision.type === type && decision.id === suggestionId,
      );
      if (existing) {
        return { data: { data: existing } };
      }
      const recorded = {
        id: suggestionId,
        type,
        accepted: body.accepted,
        decidedBy: "user-1",
        createdAt: new Date().toISOString(),
        sourceConversationId: body.sourceConversationId,
        metadata: body.metadata,
      };
      platform.state.decisions.push(recorded);
      return { data: { data: recorded } };
    }),
  },
  machinesClient: {
    listMachines: vi.fn(async () => ({
      data: { data: { machines: [platform.state.machine] } },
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
      if (session.conversationId) {
        throw platform.httpError(409, "Session already has a conversation");
      }
      session.conversationId = "conversation-new";
      if (platform.state.loseConversationResponse) {
        throw new Error("Network Error");
      }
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
      const operation = {
        operationId: dto.operationId,
        fingerprint: dto.operationFingerprint,
        kind: "START_RUN",
        state: platform.state.startState,
        messageId: "message-1",
        triggerMessageId: "trigger-1",
        message: "The CLI refused to start the run.",
      };
      platform.state.operations.set(dto.operationId, operation);
      if (platform.state.loseStartResponse) {
        throw new Error("Network Error");
      }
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
      if (platform.state.operationReadFails) {
        throw new Error("Network Error");
      }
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
      if (
        platform.state.refuseAuthorization ||
        !session ||
        session.machineId !== machineId
      ) {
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
    machines: [platform.state.machine],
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

const machine: MachineDto = {
  machineId: MACHINE_ID,
  name: "Review machine",
  pairedAt: "2026-09-01T00:00:00Z",
  active: true,
  authorizationProtocolVersion: AuthorizationProtocolVersion.NUMBER_2,
  executionReadiness: MachineExecutionReadinessState.Ready,
  currentControllerCredentialId: null,
  currentControllerEligibility:
    CurrentControllerMachineEligibilityState.Eligible,
};

const reviewedSession = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id: REVIEWED_ID,
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
  type: AgentSessionType.Coding,
  entityType: EntityType.Task,
  entityId: TASK_ID,
  machineId: MACHINE_ID,
  conversationId: REVIEWED_CONVERSATION_ID,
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

const report = (overrides: Partial<ReportDto> = {}): ReportDto =>
  ({
    ...buildReviewReport(pagingReviewPayload),
    projectId: PROJECT_ID,
    sourceExecutionId: REVIEWED_ID,
    ...overrides,
  }) as ReportDto;

function ModalHost() {
  const modal = useModal()!;

  return (
    <>
      {modal.modalInstances.map((instance) => {
        const request = copyPersistentModalRequest(instance.config);
        return request?.type === "reviewFinding" ? (
          <ReviewFindingSessionDialog
            key={instance.id}
            request={request}
            onClose={() => modal.closeModal(instance.id)}
          />
        ) : null;
      })}
    </>
  );
}

function CurrentPath() {
  return <output data-testid="path">{useLocation().pathname}</output>;
}

const open = (
  shown: ReportDto = report(),
  {
    mode = "light",
    taskType = "STANDARD",
    evaluationOutput = false,
  }: {
    mode?: "light" | "dark";
    taskType?: string;
    evaluationOutput?: boolean;
  } = {},
) => {
  const server = new FakeWorkItemServer([
    { id: TASK_ID, name: "Page records", type: taskType, status: "ACTIVE" },
  ]);
  // The reviewed session's conversation, with the decisions stored on it.
  server.answers.set("GetConversationWithDecisions", ({ id }) => ({
    conversation: {
      __typename: "Conversation",
      id,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      title: "Page records",
      status: "STARTED",
      workflowName: "agent-session",
      workflowId: null,
      workflowAboutType: null,
      workflowAboutId: null,
      initiatedBy: "USER",
      triggerEvent: null,
      createdBy: "user-1",
      lastModifiedBy: null,
      restricted: false,
      version: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      suggestionDecisions: platform.state.decisions.filter(
        (decision) => decision.sourceConversationId === id,
      ),
      goalPmRoutingDecisions: [],
    },
  }));
  const view = render(
    <QueryClientProvider client={server.queryClient}>
      <ApolloProvider client={server.graphql.apollo}>
        <MemoryRouter>
          <ThemeProvider theme={createHeyTheme(mode)}>
            <ModalProvider>
              <ReportViewer
                report={shown}
                evaluationOutput={evaluationOutput}
              />
              <ModalHost />
              <CurrentPath />
            </ModalProvider>
          </ThemeProvider>
        </MemoryRouter>
      </ApolloProvider>
    </QueryClientProvider>,
  );

  return { ...view, server };
};

const startControls = () =>
  screen.findAllByRole("button", {
    name: "Start a Quick session from this finding",
  });

const openWindow = async (finding = 0) => {
  fireEvent.click((await startControls())[finding]);
  return screen.findByTestId("review-finding-session-dialog");
};

const submitButton = () => screen.getByTestId("review-finding-session-submit");

const submit = async () => {
  await waitFor(() => expect(submitButton()).toBeEnabled());
  fireEvent.click(submitButton());
};

const typeNotes = (text: string) =>
  fireEvent.change(screen.getByTestId("review-finding-session-notes"), {
    target: { value: text },
  });

const finished = () =>
  waitFor(() =>
    expect(
      screen.queryByTestId("review-finding-session-dialog"),
    ).not.toBeInTheDocument(),
  );

const failure = () => screen.findByTestId("review-finding-session-error");

const created = () =>
  platform.state.events.filter((event) => event === "create").length;

const sentStart = (index = 0) =>
  platform.state.starts[index] as unknown as ConversationStartRunRequestDto;

/** Waits until every session record asked for has been answered and shown. */
const settled = async (server: FakeWorkItemServer) => {
  await waitFor(
    () =>
      expect(
        server.queryClient
          .getQueryCache()
          .findAll()
          .filter(({ queryKey }) => queryKey.at(-1) === "detail")
          .filter(({ state }) => state.status === "pending"),
      ).toEqual([]),
    { timeout: 10_000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
};

describe("Starting a Quick session from a Review finding", () => {
  beforeEach(() => {
    localStorage.clear();
    Object.assign(platform.state, {
      machine,
      pingAcknowledged: true,
      refuseAuthorization: false,
      startState: "SUCCEEDED",
      loseStartResponse: false,
      loseConversationResponse: false,
      operationReadFails: false,
    });
    platform.state.sessions.clear();
    platform.state.sessions.set(REVIEWED_ID, reviewedSession());
    platform.state.operations.clear();
    platform.state.authorizedInputs.clear();
    platform.state.events.length = 0;
    platform.state.starts.length = 0;
    platform.state.decisions.length = 0;
    platform.state.decisionWrites = 0;
    platform.state.decisionFailures = 0;
    reviewFindingSessionOutbox.reload();
    setMachineCapabilityCatalogState(MACHINE_ID, {
      status: "ready",
      catalog: TEST_CAPABILITY_CATALOG,
    });
  });

  it("shows the finding and creates nothing on opening or cancelling", async () => {
    open();
    expect(await startControls()).toHaveLength(
      pagingReviewPayload.findings.length,
    );
    const [first] = pagingReviewPayload.findings;

    const dialog = await openWindow();
    const preview = within(dialog).getByTestId(
      "review-finding-session-finding",
    );
    for (const part of [
      first.title,
      "Behavior Mismatch",
      first.behaviorMismatch.reason,
      "Frequency",
      first.frequency.reason,
      "Product Impact",
      first.productImpact.reason,
      first.evidence,
      first.recommendation,
    ]) {
      expect(preview).toHaveTextContent(part, { normalizeWhitespace: true });
    }
    await waitFor(() => expect(submitButton()).toBeEnabled());
    fireEvent.click(screen.getByTestId("review-finding-session-cancel"));

    await finished();
    expect(platform.state.events).toEqual([]);
    expect(platform.state.sessions.size).toBe(1);
    expect(platform.state.decisionWrites).toBe(0);
  });

  it("starts in a worktree attached after the reviewed session launched", async () => {
    platform.state.sessions.set(
      REVIEWED_ID,
      reviewedSession({
        servicePlaces: [
          {
            serviceId: API_SERVICE,
            kind: "WORKTREE",
            branch: "feature/paging",
            worktreePath: "/repo/.worktrees/feature-paging",
            recordedAt: "2026-05-15T00:00:00.000Z",
            changedDuringSession: true,
          },
        ],
      }),
    );
    open();
    await openWindow();
    typeNotes("Keep the cursor stable.");
    await submit();
    fireEvent.click(submitButton());
    await finished();

    expect(platform.state.events).toEqual([
      "ping",
      "create",
      "bind",
      "conversation",
      "authorize",
      "start",
    ]);
    const choices = [
      {
        serviceId: API_SERVICE,
        kind: "WORKTREE",
        branch: "feature/paging",
        newBranch: false,
      },
    ];
    expect(sentStart()).toMatchObject({
      machineId: MACHINE_ID,
      serviceIds: [API_SERVICE],
      launchServiceId: API_SERVICE,
      worktree: { enabled: true, branch: "feature/paging" },
      servicePlaceChoices: choices,
      handlerPromptType: "quick",
      initialMessage: { role: "USER" },
      payload: {
        promptType: "quick",
        entity: { entityType: "TASK", entityId: TASK_ID },
      },
    });
    expect(platform.state.sessions.get("session-new")).toMatchObject({
      entityType: "TASK",
      entityId: TASK_ID,
      machineId: MACHINE_ID,
      config: {
        type: "CODING_SESSION",
        version: "v2",
        method: "quick",
        worktree: "feature/paging",
        servicePlaceChoices: choices,
      },
    });
    const message = (sentStart().payload as { userMessage: string })
      .userMessage;
    // Only the chosen finding is sent, never the rest of the report.
    expect(message).not.toContain("@[report:");
    expect(message).not.toContain(pagingReviewPayload.findings[1].title);
    expect(message).toContain(pagingReviewPayload.findings[0].evidence);
    expect(message).toContain(pagingReviewPayload.findings[0].recommendation);
    expect(message).toContain("**Behavior Mismatch**");
    expect(message).toContain("Keep the cursor stable.");
    expect(screen.getByTestId("path")).toHaveTextContent(
      `/projects/${PROJECT_ID}/resolve-agent-session-by-id/session-new`,
    );
    // The browser authorized exactly what it submitted.
    expect(platform.state.authorizedInputs.get("session-new")).toEqual(
      startControllerInputs(sentStart()),
    );
  });

  it("names Services that fall back to their main folder and keeps historical rating names", async () => {
    platform.state.sessions.set(
      REVIEWED_ID,
      reviewedSession({
        serviceIds: [API_SERVICE, WEB_SERVICE],
        servicePlaces: [
          {
            serviceId: API_SERVICE,
            kind: "MAIN_FOLDER",
            branch: "dev",
            recordedAt: "2026-05-15T00:00:00.000Z",
            changedDuringSession: false,
          },
        ],
        config: { type: "CODING_SESSION", version: "v2", model: "m" },
      }),
    );
    open(
      report({
        ...buildReviewReport(reachabilityReviewPayload, 2),
        projectId: PROJECT_ID,
        sourceExecutionId: REVIEWED_ID,
      } as Partial<ReportDto>),
    );
    await openWindow();

    const disclosure = await screen.findByTestId(
      "review-finding-session-main-folder",
    );
    expect(disclosure).toHaveTextContent("Web App");
    expect(disclosure).toHaveAttribute("data-service-id", WEB_SERVICE);
    await submit();
    await finished();

    expect(sentStart().servicePlaceChoices).toEqual([
      { serviceId: API_SERVICE, kind: "MAIN_FOLDER" },
      { serviceId: WEB_SERVICE, kind: "MAIN_FOLDER" },
    ]);
    expect(sentStart()).not.toHaveProperty("worktree");
    const message = (sentStart().payload as { userMessage: string })
      .userMessage;
    for (const name of ["Correctness", "Reachability", "Impact"]) {
      expect(message).toContain(`**${name}**`);
    }
    expect(message).not.toContain("Behavior Mismatch");
    expect(message).not.toContain("My notes");
  });

  it("falls back to the saved launch worktree without creating a branch", async () => {
    platform.state.sessions.set(
      REVIEWED_ID,
      reviewedSession({
        config: {
          type: "CODING_SESSION",
          version: "v2",
          model: "m",
          worktree: "plan/branch",
        },
      }),
    );
    open();
    await openWindow();
    await submit();
    await finished();

    expect(sentStart()).toMatchObject({
      worktree: { enabled: true, branch: "plan/branch" },
      servicePlaceChoices: [
        {
          serviceId: API_SERVICE,
          kind: "WORKTREE",
          branch: "plan/branch",
          newBranch: false,
        },
      ],
    });
  });

  it("asks again before starting when a new main-folder default appears", async () => {
    open();
    await openWindow();
    await waitFor(() => expect(submitButton()).toBeEnabled());
    platform.state.sessions.set(
      REVIEWED_ID,
      reviewedSession({ serviceIds: [API_SERVICE, WEB_SERVICE] }),
    );

    fireEvent.click(submitButton());

    await failure();
    expect(
      await screen.findByTestId("review-finding-session-main-folder"),
    ).toHaveTextContent("Web App");
    expect(platform.state.events).toEqual([]);
    await submit();
    await finished();
    expect(platform.state.starts).toHaveLength(1);
  });

  it("keeps the notes through an unreachable machine and a rejected start, then retries on one session", async () => {
    open();
    await openWindow();
    typeNotes("Only touch paging.");

    platform.state.pingAcknowledged = false;
    await submit();
    expect(await failure()).toHaveTextContent("not reachable");
    expect(created()).toBe(0);

    platform.state.pingAcknowledged = true;
    platform.state.startState = "FAILED";
    await submit();
    await waitFor(async () =>
      expect(await failure()).toHaveTextContent("failed this operation"),
    );
    expect(screen.getByTestId("review-finding-session-notes")).toHaveValue(
      "Only touch paging.",
    );
    expect(platform.state.decisionWrites).toBe(0);

    platform.state.startState = "SUCCEEDED";
    await submit();
    await finished();

    expect(created()).toBe(1);
    expect(platform.state.starts).toHaveLength(2);
    expect(sentStart(1).agentSessionId).toBe("session-new");
    expect(sentStart(1).operationId).not.toBe(sentStart(0).operationId);
  });

  it("retries a refused authorization on the prepared session", async () => {
    open();
    await openWindow();
    platform.state.refuseAuthorization = true;
    await submit();
    await failure();
    expect(platform.state.starts).toEqual([]);

    platform.state.refuseAuthorization = false;
    await submit();
    await finished();

    expect(created()).toBe(1);
    expect(platform.state.starts).toHaveLength(1);
  });

  it("confirms a start whose response was lost instead of starting again", async () => {
    open();
    await openWindow();
    platform.state.loseStartResponse = true;
    platform.state.operationReadFails = true;
    await submit();
    await failure();

    // Still unconfirmable: nothing new starts.
    await submit();
    await waitFor(async () =>
      expect(await failure()).toHaveTextContent("Could not confirm"),
    );

    platform.state.operationReadFails = false;
    await submit();
    await finished();

    expect(created()).toBe(1);
    expect(platform.state.starts).toHaveLength(1);
  });

  it("adopts the conversation the platform saved when its response was lost", async () => {
    open();
    await openWindow();
    platform.state.loseConversationResponse = true;
    await submit();
    await finished();

    expect(created()).toBe(1);
    expect(platform.state.starts).toHaveLength(1);
  });

  it.each(["light", "dark"] as const)(
    "offers the named control on every finding in the %s theme",
    async (mode) => {
      open(report(), { mode });

      const controls = await startControls();

      expect(controls).toHaveLength(pagingReviewPayload.findings.length);
      expect(controls[0]).toHaveAttribute(
        "title",
        "Start a Quick session from this finding",
      );
      for (const question of screen.getAllByTestId("review-question")) {
        expect(within(question).queryByRole("button")).not.toBeInTheDocument();
      }
    },
  );

  it.each<[string, Partial<ReportDto>, Record<string, unknown>]>([
    ["no recorded source session", { sourceExecutionId: null }, {}],
    [
      "a linked session that disagrees with the source",
      {
        entities: [{ entityType: "AGENT_SESSION", entityId: "another" }],
      } as Partial<ReportDto>,
      {},
    ],
    [
      "a source that is not a session",
      { sourceExecutionId: "not-a-session" },
      {},
    ],
    ["a session with no task", {}, { entityType: undefined }],
    ["a session in another project", {}, { projectId: "project-2" }],
    [
      "a session that is not a coding session",
      {},
      { type: AgentSessionType.EntityConversation },
    ],
  ])("offers nothing for %s", async (_name, overrides, session) => {
    platform.state.sessions.set(REVIEWED_ID, reviewedSession(session));
    const { server } = open(
      report({
        // A linked task never stands in for the session.
        entities: [{ entityType: "TASK", entityId: TASK_ID }],
        ...overrides,
      } as Partial<ReportDto>),
    );

    await settled(server);
    expect(
      screen.queryByTestId("review-finding-start-session"),
    ).not.toBeInTheDocument();
  });

  it("offers nothing for a work item type without Quick sessions", async () => {
    const { server } = open(report(), { taskType: "FEATURE" });

    await waitFor(() => expect(server.requests.length).toBeGreaterThan(0));
    await settled(server);
    expect(
      screen.queryByTestId("review-finding-start-session"),
    ).not.toBeInTheDocument();
  });

  it("offers nothing on saved evaluation output", async () => {
    const { server } = open(report(), { evaluationOutput: true });

    await settled(server);
    expect(
      screen.queryByTestId("review-finding-start-session"),
    ).not.toBeInTheDocument();
    expect(server.requests).toEqual([]);
  });
});

/** A session already started from a finding, as another member left it. */
const storeStart = (
  agentSessionId: string,
  position: number,
  createdAt: string,
  reportId = "review-report",
) => {
  platform.state.decisions.push({
    id: `review-finding-session:${agentSessionId}`,
    type: "review_finding_session",
    accepted: true,
    decidedBy: "user-2",
    createdAt,
    sourceConversationId: REVIEWED_CONVERSATION_ID,
    metadata: {
      kind: "REVIEW_FINDING_SESSION",
      agentSessionId,
      subjects: [{ kind: "review_finding", id: `${reportId}:${position}` }],
    },
  });
  platform.state.sessions.set(agentSessionId, {
    id: agentSessionId,
    projectId: PROJECT_ID,
    title: `Fix finding ${position} (${agentSessionId})`,
  });
};

const findingCard = async (position: number) =>
  (await screen.findAllByTestId("review-finding"))[position - 1];

describe("Returning to a session started from a Review finding", () => {
  beforeEach(() => {
    localStorage.clear();
    Object.assign(platform.state, {
      machine,
      pingAcknowledged: true,
      refuseAuthorization: false,
      startState: "SUCCEEDED",
      loseStartResponse: false,
      loseConversationResponse: false,
      operationReadFails: false,
      decisionWrites: 0,
      decisionFailures: 0,
    });
    reviewFindingSessionOutbox.reload();
    platform.state.sessions.clear();
    platform.state.sessions.set(REVIEWED_ID, reviewedSession());
    platform.state.operations.clear();
    platform.state.authorizedInputs.clear();
    platform.state.events.length = 0;
    platform.state.starts.length = 0;
    platform.state.decisions.length = 0;
    setMachineCapabilityCatalogState(MACHINE_ID, {
      status: "ready",
      catalog: TEST_CAPABILITY_CATALOG,
    });
  });

  it("shows the started session on that finding only, and again after a reload", async () => {
    const first = open();
    await openWindow(1);
    await submit();
    await finished();

    const second = await findingCard(2);
    const link = await within(second).findByTestId(
      "review-finding-open-session",
    );
    expect(link).toHaveAttribute(
      "href",
      expect.stringContaining("session-new"),
    );
    expect(platform.state.decisions).toEqual([
      expect.objectContaining({
        type: "review_finding_session",
        sourceConversationId: REVIEWED_CONVERSATION_ID,
        metadata: {
          kind: "REVIEW_FINDING_SESSION",
          agentSessionId: "session-new",
          subjects: [{ kind: "review_finding", id: "review-report:2" }],
        },
      }),
    ]);
    expect(
      within(await findingCard(1)).queryByTestId("review-finding-started"),
    ).not.toBeInTheDocument();
    first.unmount();

    // A fresh page, as any member of the organization would load it.
    open();
    const reloaded = await findingCard(2);
    expect(
      await within(reloaded).findByTestId("review-finding-open-session"),
    ).toHaveAttribute("href", expect.stringContaining("session-new"));
    expect(
      within(reloaded).getByRole("button", {
        name: "Start a Quick session from this finding",
      }),
    ).toBeInTheDocument();
  });

  it("lets the person choose among several sessions started from one finding", async () => {
    storeStart("session-earlier", 1, "2026-12-10T00:00:00.000Z");
    storeStart("session-later", 1, "2026-12-12T00:00:00.000Z");
    // The same position in another report is a different finding.
    storeStart("session-other-report", 2, "2026-12-11T00:00:00.000Z", "other");
    open();

    const card = await findingCard(1);
    const started = await within(card).findByTestId("review-finding-started");
    expect(started).toHaveAttribute("data-count", "2");
    expect(
      await within(card).findByRole("button", {
        name: "Start a Quick session from this finding",
      }),
    ).toBeInTheDocument();
    fireEvent.click(started);

    const choices = await screen.findAllByTestId(
      "review-finding-started-session",
    );
    expect(
      choices.map((choice) => choice.getAttribute("data-agent-session-id")),
    ).toEqual(["session-later", "session-earlier"]);
    await waitFor(() =>
      expect(choices[0]).toHaveTextContent("Fix finding 1 (session-later)"),
    );

    expect(
      within(await findingCard(2)).queryByTestId("review-finding-started"),
    ).not.toBeInTheDocument();
  });

  describe("when the link cannot be saved at once", () => {
    const PREFIX = reviewFindingSessionStorageKey("");
    const pendingKey = reviewFindingSessionStorageKey(
      "review-finding-session:session-new",
    );
    let spies: { mockRestore: () => void }[] = [];
    afterEach(() => {
      for (const spy of spies) {
        spy.mockRestore();
      }
      spies = [];
    });

    const expectOneLinkOnSecondFinding = async () => {
      const card = await findingCard(2);
      expect(
        await within(card).findByTestId("review-finding-open-session"),
      ).toHaveAttribute("href", expect.stringContaining("session-new"));
      expect(
        within(card).queryByTestId("review-finding-session-record-error"),
      ).not.toBeInTheDocument();
    };

    it("links the session after a reload that interrupts the retry, with one record and no second launch", async () => {
      platform.state.decisionFailures = 1;
      const first = open();
      await openWindow(1);
      await submit();
      await finished();
      // The session opened even though the link is not saved yet.
      expect(screen.getByTestId("path")).toHaveTextContent(
        "resolve-agent-session-by-id/session-new",
      );
      await waitFor(() => expect(platform.state.decisionWrites).toBe(1));
      expect(platform.state.decisions).toEqual([]);
      expect(localStorage.getItem(pendingKey)).not.toBeNull();

      // Reload while the retry is still waiting.
      first.unmount();
      reviewFindingSessionOutbox.reload();
      open();

      await expectOneLinkOnSecondFinding();
      // Let the retry the reload abandoned come due, too.
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(platform.state.decisionWrites).toBe(2);
      expect(platform.state.decisions).toEqual([
        expect.objectContaining({
          id: "review-finding-session:session-new",
          sourceConversationId: REVIEWED_CONVERSATION_ID,
          metadata: {
            kind: "REVIEW_FINDING_SESSION",
            agentSessionId: "session-new",
            subjects: [{ kind: "review_finding", id: "review-report:2" }],
          },
        }),
      ]);
      expect(created()).toBe(1);
      expect(platform.state.starts).toHaveLength(1);
      expect(localStorage.getItem(pendingKey)).toBeNull();
    }, 20000);

    it("shows an error on the finding after every attempt fails, keeps it across a reload, and links on Try again", async () => {
      platform.state.decisionFailures = 4;
      const first = open();
      await openWindow(1);
      await submit();
      await finished();

      const error = await within(await findingCard(2)).findByTestId(
        "review-finding-session-record-error",
        {},
        { timeout: 10000 },
      );
      expect(error).toHaveAttribute("data-agent-session-id", "session-new");
      expect(platform.state.decisionWrites).toBe(4);
      expect(
        within(await findingCard(1)).queryByTestId(
          "review-finding-session-record-error",
        ),
      ).not.toBeInTheDocument();
      // The start button stays available next to the error.
      expect(
        within(await findingCard(2)).getByRole("button", {
          name: "Start a Quick session from this finding",
        }),
      ).toBeInTheDocument();

      first.unmount();
      reviewFindingSessionOutbox.reload();
      open();
      const kept = await within(await findingCard(2)).findByTestId(
        "review-finding-session-record-error",
      );
      // A failed entry waits for the person; reopening does not retry it.
      expect(platform.state.decisionWrites).toBe(4);

      fireEvent.click(
        within(kept).getByTestId("review-finding-session-record-retry"),
      );
      await expectOneLinkOnSecondFinding();
      expect(platform.state.decisions).toHaveLength(1);
      expect(created()).toBe(1);
      expect(localStorage.getItem(pendingKey)).toBeNull();
    }, 30000);

    it("drops a link on Dismiss without recording it", async () => {
      platform.state.decisionFailures = 4;
      open();
      await openWindow(1);
      await submit();
      await finished();
      const error = await within(await findingCard(2)).findByTestId(
        "review-finding-session-record-error",
        {},
        { timeout: 10000 },
      );

      fireEvent.click(
        within(error).getByTestId("review-finding-session-record-dismiss"),
      );
      await waitFor(() =>
        expect(
          screen.queryByTestId("review-finding-session-record-error"),
        ).not.toBeInTheDocument(),
      );
      expect(localStorage.getItem(pendingKey)).toBeNull();
      expect(platform.state.decisions).toEqual([]);
      expect(
        within(await findingCard(2)).queryByTestId("review-finding-started"),
      ).not.toBeInTheDocument();
    }, 30000);

    it("still opens the session and links it when storage is full", async () => {
      const originalSetItem = Storage.prototype.setItem;
      const setItem = vi.spyOn(Storage.prototype, "setItem");
      setItem.mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key.startsWith(PREFIX)) {
          throw new DOMException(
            "The quota has been exceeded.",
            "QuotaExceededError",
          );
        }
        originalSetItem.call(this, key, value);
      });
      const errors = vi.spyOn(log, "error");
      spies.push(setItem, errors);
      open();
      await openWindow(1);
      await submit();
      await finished();

      expect(screen.getByTestId("path")).toHaveTextContent(
        "resolve-agent-session-by-id/session-new",
      );
      await expectOneLinkOnSecondFinding();
      expect(errors).toHaveBeenCalledWith(
        "ui",
        "review_finding_session.storage_failed",
        expect.objectContaining({
          operation: "write",
          storageKey: pendingKey,
          cause: expect.stringContaining("QuotaExceededError"),
        }),
      );
    });

    it("links a valid stored session next to a malformed one, and leaves the malformed one alone", async () => {
      const valid = {
        key: "review-finding-session:session-stored",
        organizationId: ORGANIZATION_ID,
        conversationId: REVIEWED_CONVERSATION_ID,
        reportId: "review-report",
        position: 1,
        agentSessionId: "session-stored",
        failed: false,
      };
      const malformedKey = reviewFindingSessionStorageKey(
        "review-finding-session:session-broken",
      );
      const malformed = JSON.stringify({
        ...valid,
        key: "review-finding-session:session-broken",
        agentSessionId: "session-broken",
        position: "first",
      });
      localStorage.setItem(malformedKey, malformed);
      localStorage.setItem(
        reviewFindingSessionStorageKey(valid.key),
        JSON.stringify(valid),
      );
      platform.state.sessions.set("session-stored", {
        id: "session-stored",
        projectId: PROJECT_ID,
        title: "Stored session",
      });
      const errors = vi.spyOn(log, "error");
      spies.push(errors);
      reviewFindingSessionOutbox.reload();

      open();
      const card = await findingCard(1);
      expect(
        await within(card).findByTestId("review-finding-open-session"),
      ).toHaveAttribute("href", expect.stringContaining("session-stored"));
      expect(platform.state.decisions.map(({ id }) => id)).toEqual([
        "review-finding-session:session-stored",
      ]);
      expect(errors).toHaveBeenCalledWith(
        "ui",
        "review_finding_session.stored_entry_skipped",
        expect.objectContaining({
          storageKey: malformedKey,
          code: "REVIEW_FINDING_SESSION_STORED_ENTRY_INVALID",
        }),
      );
      expect(localStorage.getItem(malformedKey)).toBe(malformed);
      expect(created()).toBe(0);
    });
  });
});
