import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ApolloClient } from "@apollo/client";
import { useApolloClient } from "@apollo/client/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axios from "axios";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthorizationProtocolVersion,
  CurrentControllerMachineEligibilityState,
  MachineExecutionReadinessState,
  TaskMonitorFollowUpKind,
  ProposalAction,
  ProposalType,
  TargetEntityType,
  type CreateProposalRequestDto,
  type ProposalResponseDto,
  ProposalGroupLifecycle,
  ProposalStatus,
  TaskMonitorFollowUpState,
  WorkItemSectionRevisionConflictCode,
  WorkStatus,
  type MachineDto,
  type SuggestionDecisionRequestDto,
  type SuggestionDecisionResponseDto,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorFollowUp,
  type WorkItemTypeMonitorKind,
} from "../../../api";
import { createApiRuntime, registerApiRuntime } from "../../../clients";
import { createStore } from "jotai";
import { WebSocketHandler } from "../../../data/websockets/handler";
import { ProjectContext } from "../../../contexts";
import { workItemHandlers } from "../../../test/workItemGraphQLHandlers";
import type { FakeWorkItem } from "../../../test/workItemGraphQLAnswers";
import { ActionsCapsuleProvider } from "../../ActionsCapsule/ActionsCapsuleProvider";
import { TEST_CAPABILITY_CATALOG } from "../../../test/capabilityCatalogFixture";
import { setMachineCapabilityCatalogState } from "../../AgentSession/capabilityCatalog";
import {
  FollowUpDiscussionOutbox,
  followUpDiscussionOutbox,
  followUpDiscussionStorageKey,
} from "../followUpDiscussionOutbox";
import { log } from "../../../utils/logger";
import { TaskMonitor } from "../TaskMonitor";
import { createSession } from "./taskMonitorTestFixtures";

const USER_ID = "77777777-7777-4777-8777-777777777777";

/**
 * The monitor's coordinating conversation. With `real`, the pane resolves it
 * through the platform like the app does.
 */
const coordinator = vi.hoisted(() => ({
  conversationId: "coordinator-conversation" as string | null,
  real: false,
}));
/** The monitor kinds the TASK_MONITOR type declares; empty while unknown. */
const declared = vi.hoisted(() => ({ monitorKinds: [] as unknown[] }));
/**
 * When set, Discuss reports this session as started. The real window's launch
 * and its success-only report are covered in followUpSession.integration.test.
 */
const discussStart = vi.hoisted(() => ({ sessionId: null as string | null }));

vi.mock("../../../contexts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../contexts")>()),
  useAuth: () => ({ user: { id: USER_ID } }),
  TrackingProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../contexts/AuthContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../contexts/AuthContext")>()),
  useAuth: () => ({ user: { id: USER_ID } }),
}));
vi.mock("../../../data/hooks/useWorkItemTypes", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../data/hooks/useWorkItemTypes")
    >();
  return {
    ...actual,
    useWorkItemTypeByKey: (
      ...args: Parameters<typeof actual.useWorkItemTypeByKey>
    ) =>
      declared.monitorKinds.length > 0
        ? {
            workItemTypeDefinition: {
              capabilities: { monitorKinds: declared.monitorKinds },
            },
          }
        : actual.useWorkItemTypeByKey(...args),
  };
});
vi.mock("../useTaskMonitorSessionReports", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../useTaskMonitorSessionReports")>();
  return {
    useTaskMonitorCoordinatorConversation: (
      options: Parameters<
        typeof actual.useTaskMonitorCoordinatorConversation
      >[0],
    ) =>
      coordinator.real
        ? actual.useTaskMonitorCoordinatorConversation(options)
        : {
            session: {
              ...createSession(),
              conversationId: coordinator.conversationId,
            },
            conversation: null,
            project: null,
            loading: false,
            fetched: true,
            failed: false,
            retry: () => undefined,
            errorMessage: null,
          },
    useTaskMonitorConversation: () => ({
      conversation: null,
      project: null,
      loading: false,
      fetched: true,
      errorMessage: null,
    }),
  };
});
vi.mock("../FollowUpSessionDialog", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../FollowUpSessionDialog")>();
  return {
    FollowUpSessionDialog: (
      props: Parameters<typeof actual.FollowUpSessionDialog>[0],
    ) => {
      const sessionId = discussStart.sessionId;
      if (!sessionId) {
        return <actual.FollowUpSessionDialog {...props} />;
      }
      return (
        <button
          data-testid="started-session"
          onClick={() => {
            props.onStarted(sessionId);
            props.onClose();
          }}
        >
          Session started
        </button>
      );
    },
  };
});
vi.mock("../../AgentSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../AgentSession")>()),
  AgentConversationView: () => null,
}));

/** A monitor kind exactly as a migration publishes it. */
const publishedKind = (migration: string): WorkItemTypeMonitorKind => {
  const sql = readFileSync(
    resolve(__dirname, "../../../../../../apps/api/db/flyway", migration),
    "utf8",
  );
  const literal = /\$kind\$([\s\S]*?)\$kind\$/.exec(sql)?.[1];
  if (!literal) {
    throw new Error(`${migration} publishes no monitor kind.`);
  }
  return JSON.parse(literal) as WorkItemTypeMonitorKind;
};
/** Reviewed by its coordinator, so it has a coordinating conversation. */
const taskKind = publishedKind(
  "V2026.11.13.064226__publish_task_monitor_task_kind.sql",
);
/** Accepted directly, so it has no coordinating conversation. */
const testKind = publishedKind(
  "V2026.11.29.204257__publish_test_monitor_kind.sql",
);

const ORGANIZATION_ID = "org-1";
const PROJECT_ID = "project-1";
const MONITOR_ID = "66666666-6666-4666-8666-666666666666";
const TASK_ID = "11111111-1111-4111-8111-111111111111";
const PROPOSAL_ID = "99999999-9999-4999-8999-999999999999";
const SESSION_ID = "44444444-4444-4444-8444-444444444444";
const FEATURE_ID = "55555555-5555-4555-8555-555555555555";
const INBOX_TASK_ID = "33333333-3333-4333-8333-333333333333";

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

/** Decisions stored on the coordinating conversation. */
let decisions: SuggestionDecisionResponseDto[] = [];
let conversationReads: string[] = [];

/** Serves the coordinating conversation with its stored decisions. */
const coordinatorConversationHandler = () =>
  http.post("*/graphql", async ({ request }) => {
    const { operationName, variables } = (await request.clone().json()) as {
      operationName: string;
      variables: { id: string };
    };
    if (operationName !== "GetConversationWithDecisions") {
      return;
    }
    conversationReads.push(variables.id);
    return HttpResponse.json({
      data: {
        conversation: {
          __typename: "Conversation",
          id: variables.id,
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          title: "Release monitor",
          status: "STARTED",
          workflowName: "agent-session",
          workflowId: null,
          workflowAboutType: null,
          workflowAboutId: null,
          initiatedBy: "USER",
          triggerEvent: null,
          createdBy: USER_ID,
          lastModifiedBy: null,
          restricted: false,
          version: 1,
          createdAt: "2026-12-07T00:00:00.000Z",
          updatedAt: "2026-12-07T00:00:00.000Z",
          suggestionDecisions: decisions,
          goalPmRoutingDecisions: [],
        },
      },
    });
  });

const discussion = (
  agentSessionId: string,
  followUpIds: string[],
  createdAt: string,
): SuggestionDecisionResponseDto => ({
  id: `follow-up-discussion:${agentSessionId}`,
  type: "follow_up_discussion",
  accepted: true,
  decidedBy: USER_ID,
  createdAt,
  sourceConversationId: "coordinator-conversation",
  metadata: {
    kind: "FOLLOW_UP_DISCUSSION",
    agentSessionId,
    subjects: followUpIds.map((id) => ({
      kind: "task_monitor_follow_up",
      id,
    })),
  },
});

const sessionTitles: Record<string, string> = {
  "session-earlier": "Inbox badge",
  "session-latest": "Same root cause, fix it in the shared store",
  "session-new": "Bell and badge together",
};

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
    parentTaskId: FEATURE_ID,
    status: WorkStatus.Active,
    serviceRelations: [],
  },
  {
    id: INBOX_TASK_ID,
    name: "Add an Inbox tab",
    type: "STANDARD",
    parentTaskId: FEATURE_ID,
    status: WorkStatus.Active,
    serviceRelations: [],
  },
  {
    id: FEATURE_ID,
    name: "Notifications",
    type: "FEATURE",
    status: WorkStatus.Active,
  },
];

let graphql: ApolloClient | null = null;
const CaptureGraphQLClient = () => {
  graphql = useApolloClient();
  return null;
};

/** Deliver the same task-update event the browser receives when a monitor saves. */
const deliverMonitorUpdate = (queryClient: QueryClient) => {
  if (!graphql) {
    throw new Error("The GraphQL client was not captured.");
  }
  const handler = new WebSocketHandler(
    createStore(),
    undefined,
    queryClient,
    graphql,
  );
  handler.handleEvent({
    type: "task.updated",
    taskId: MONITOR_ID,
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    timestamp: "2026-12-07T00:00:00.000Z",
  });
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

const MONITOR_PATH = `/projects/${PROJECT_ID}/monitors/${MONITOR_ID}`;

/** Moves the app to another page, as a link or the browser would. */
let navigateTo: (path: string) => void = () => undefined;
const Navigator = () => {
  navigateTo = useNavigate();
  return null;
};

/** Whatever page the app opened instead of the monitor. */
const OtherPage = () => (
  <output data-testid="other-page">{useLocation().pathname}</output>
);

const renderMonitor = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <CaptureGraphQLClient />
      <MemoryRouter initialEntries={[MONITOR_PATH]}>
        <Navigator />
        <ProjectContext.Provider
          value={{
            organizationId: ORGANIZATION_ID,
            projectId: PROJECT_ID,
            navigate: vi.fn(),
          }}
        >
          <ActionsCapsuleProvider>
            <Routes>
              <Route
                path={MONITOR_PATH}
                element={
                  <TaskMonitor
                    organizationId={ORGANIZATION_ID}
                    projectId={PROJECT_ID}
                    monitorId={MONITOR_ID}
                  />
                }
              />
              <Route path="*" element={<OtherPage />} />
            </Routes>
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
  // Later suites expect the stand-in coordinator and no pending saves.
  afterEach(() => {
    cleanup();
    coordinator.real = false;
    declared.monitorKinds = [];
    localStorage.clear();
    followUpDiscussionOutbox.reload();
  });

  let saves: SaveRequest[];
  /** Saves the server refuses because another writer saved first. */
  let concurrentWrites: (() => void)[];
  let saveFailure: number | undefined;
  let recordRequests: { url: string; body: SuggestionDecisionRequestDto }[];
  /** Status the decision write answers with; recorded normally when unset. */
  let recordFailure: number | undefined;
  /** Coordinator lookups still to refuse before they succeed. */
  let lookupFailures: number;
  /** While set, every coordinator lookup waits for it. */
  let lookupGate: Promise<void> | null;
  let lookupRequests: number;
  /** Sessions the launch created or bound, by id. */
  let launched: Map<string, Record<string, unknown>>;
  let launchOperations: Map<string, Record<string, unknown>>;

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
    coordinator.conversationId = "coordinator-conversation";
    coordinator.real = false;
    declared.monitorKinds = [];
    recordFailure = undefined;
    lookupFailures = 0;
    lookupGate = null;
    lookupRequests = 0;
    launched = new Map();
    launchOperations = new Map();
    localStorage.clear();
    followUpDiscussionOutbox.reload();
    setMachineCapabilityCatalogState(machine.machineId, {
      status: "ready",
      catalog: TEST_CAPABILITY_CATALOG,
    });
    discussStart.sessionId = null;
    decisions = [];
    conversationReads = [];
    recordRequests = [];
    saves = [];
    concurrentWrites = [];
    saveFailure = undefined;
    globalThis.mswServer.use(
      ...workItemHandlers(items),
      coordinatorConversationHandler(),
      http.post(
        "*/organizations/:organizationId/suggestions/:type/:suggestionId",
        async ({ request, params }) => {
          const body = (await request.json()) as SuggestionDecisionRequestDto;
          recordRequests.push({
            url: decodeURIComponent(new URL(request.url).pathname),
            body,
          });
          if (recordFailure) {
            return HttpResponse.json(
              {
                success: false,
                message: "Unavailable",
                statusCode: recordFailure,
              },
              { status: recordFailure },
            );
          }
          // The store keeps one record per key.
          const existing = decisions.find(
            ({ id }) => id === params.suggestionId,
          );
          if (existing) {
            return ok(existing);
          }
          const recorded: SuggestionDecisionResponseDto = {
            id: String(params.suggestionId),
            type: "follow_up_discussion",
            accepted: body.accepted,
            decidedBy: USER_ID,
            createdAt: new Date().toISOString(),
            sourceConversationId: body.sourceConversationId,
            metadata: body.metadata,
          };
          decisions = [recorded, ...decisions];
          return ok(recorded);
        },
      ),
      http.get(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions/:agentSessionId",
        ({ params }) =>
          ok(
            launched.get(String(params.agentSessionId)) ?? {
              ...createSession(),
              id: params.agentSessionId,
              entityType: "TASK",
              entityId: TASK_ID,
              machineId: machine.machineId,
              title: sessionTitles[String(params.agentSessionId)] ?? null,
            },
          ),
      ),
      http.post(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions/work-item-coordinator",
        async () => {
          lookupRequests += 1;
          if (lookupFailures > 0) {
            lookupFailures -= 1;
            return HttpResponse.json(
              { success: false, message: "Unavailable", statusCode: 503 },
              { status: 503 },
            );
          }
          await lookupGate;
          return ok({
            created: false,
            agentSession: {
              ...createSession(),
              id: "coordinator-session",
              type: "TASK_MONITOR",
              machineId: machine.machineId,
              conversationId: "coordinator-conversation",
            },
          });
        },
      ),
      // The Quick session launch, as the platform accepts it.
      http.post(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions",
        async ({ request }) => {
          const session = {
            ...((await request.json()) as Record<string, unknown>),
            id: "session-new",
            organizationId: ORGANIZATION_ID,
            projectId: PROJECT_ID,
            status: "NOT_STARTED",
            title: sessionTitles["session-new"],
          };
          launched.set("session-new", session);
          return ok(session);
        },
      ),
      http.patch(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions/:agentSessionId",
        async ({ request, params }) => {
          const id = String(params.agentSessionId);
          const session = {
            ...launched.get(id),
            ...((await request.json()) as Record<string, unknown>),
          };
          launched.set(id, session);
          return ok(session);
        },
      ),
      http.post(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions/:agentSessionId/conversation",
        ({ params }) => {
          const id = String(params.agentSessionId);
          const session = {
            ...launched.get(id),
            conversationId: "session-new-conversation",
          };
          launched.set(id, session);
          return ok({
            agentSession: session,
            conversation: { id: "session-new-conversation" },
          });
        },
      ),
      http.post(
        "*/organizations/:organizationId/projects/:projectId/controller-authorizations/resolve",
        () =>
          ok({
            outcome: "ACTIVE_GRANT",
            authorization: { kind: "bounded_grant", grantId: "grant-1" },
          }),
      ),
      http.post(
        "*/organizations/:organizationId/projects/:projectId/conversations/:conversationId/start-run",
        async ({ request }) => {
          const dto = (await request.json()) as {
            operationId: string;
            operationFingerprint: string;
          };
          const operation = {
            operationId: dto.operationId,
            fingerprint: dto.operationFingerprint,
            kind: "START_RUN",
            state: "SUCCEEDED",
            messageId: "message-1",
            triggerMessageId: "trigger-1",
          };
          launchOperations.set(dto.operationId, operation);
          return ok({
            operationId: dto.operationId,
            operationFingerprint: dto.operationFingerprint,
            operationState: "SUCCEEDED",
            dispatched: true,
            triggerMessageId: "trigger-1",
          });
        },
      ),
      http.get(
        "*/organizations/:organizationId/projects/:projectId/agent-operations/:operationId",
        ({ params }) => ok(launchOperations.get(String(params.operationId))),
      ),
      http.post("*/machines/:machineId/ping", () => ok({ acknowledged: true })),
      http.get("*/organizations/:organizationId/projects/:projectId", () =>
        ok({
          id: PROJECT_ID,
          organizationId: ORGANIZATION_ID,
          name: "Notifications",
        }),
      ),
      http.get("*/organizations/:organizationId/members", () =>
        ok([{ userId: USER_ID, user: { name: "Morgan" } }]),
      ),
      http.get(
        "*/organizations/:organizationId/projects/:projectId/proposals/:proposalId",
        () =>
          ok({
            id: PROPOSAL_ID,
            action: ProposalAction.Create,
            type: ProposalType.TaskCreate,
            targetEntityType: TargetEntityType.Task,
            updates: { type: "BUG" },
          }),
      ),
      http.get("*/api/v1/machines", () => ok({ machines: [machine] })),
      http.get(
        "*/organizations/:organizationId/projects/:projectId/proposals",
        () => ok({ data: [], total: 0, limit: 100, offset: 0 }),
      ),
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
          if (saveFailure) {
            return HttpResponse.json(
              {
                success: false,
                message: "Follow-up save failed.",
                statusCode: saveFailure,
              },
              { status: saveFailure },
            );
          }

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

    expect(
      screen.getByRole("button", { name: "Follow-ups (1)" }),
    ).toBeInTheDocument();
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
    act(() => deliverMonitorUpdate(queryClient));

    expect(
      await screen.findByRole("button", { name: "Follow-ups (2)" }),
    ).toBeInTheDocument();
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
        "task-monitor-follow-up-done",
      ),
    );

    await user.click(
      await within(pane).findByRole("button", { name: "Resolved (1)" }),
    );
    expect(cardFor(pane, "problem-1")).toHaveAttribute("data-state", "DONE");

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

  it("dismisses selected follow-ups across sources in one save and shows the result on reopen", async () => {
    const pending = followUp("pending", { proposalId: PROPOSAL_ID });
    stored.definition = definitionWith([
      followUp("problem-1"),
      pending,
      followUp("check-2", {
        sourceTaskId: "22222222-2222-4222-8222-222222222222",
      }),
    ]);
    const first = renderMonitor();
    const user = userEvent.setup();
    const pane = await showFollowUps(user);
    expect(
      await within(cardFor(pane, "pending")).findByRole("link", {
        name: "Bug proposed",
      }),
    ).toHaveAttribute(
      "href",
      `/projects/${PROJECT_ID}/proposals/${PROPOSAL_ID}`,
    );
    expect(
      within(cardFor(pane, "pending")).getByRole("checkbox"),
    ).toBeDisabled();
    const select = (id: string) =>
      user.click(within(cardFor(pane, id)).getByRole("checkbox"));
    await select("problem-1");
    await select("check-2");
    const bar = within(pane).getByTestId("selection-bar");
    // M counts only selectable follow-ups: the pending-proposal one is out.
    expect(bar).toHaveTextContent("2 of 2 selected");
    for (const name of ["Discuss", "Create Bug", "Create Task", "Dismiss"]) {
      expect(within(bar).getByRole("button", { name })).toBeEnabled();
    }
    expect(
      within(bar).queryByRole("button", { name: "Clear" }),
    ).not.toBeInTheDocument();
    expect(saves).toHaveLength(0);
    await user.click(
      within(within(pane).getByTestId("selection-bar")).getByRole("button", {
        name: "Dismiss",
      }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "Reason (optional)" }),
      "Covered by the release checks",
    );
    await user.click(screen.getByTestId("task-monitor-dismiss-confirm"));

    expect(
      await screen.findByRole("button", { name: "Follow-ups (1)" }),
    ).toBeInTheDocument();
    expect(within(pane).getByTestId("selection-count")).toHaveTextContent(
      "Select all",
    );
    expect(saves).toHaveLength(1);
    expect(saves[0].expectedContentRevision).toBe("rev-1");
    expect(stored.definition.followUps).toEqual([
      expect.objectContaining({
        id: "problem-1",
        state: "DISMISSED",
        resolutionNote: "Covered by the release checks",
        resolvedBy: USER_ID,
      }),
      pending,
      expect.objectContaining({
        id: "check-2",
        state: "DISMISSED",
        resolutionNote: "Covered by the release checks",
        resolvedBy: USER_ID,
      }),
    ]);

    first.unmount();
    renderMonitor();
    const reopened = await showFollowUps(user);
    const disclosure = within(reopened).getByRole("button", {
      name: "Resolved (2)",
    });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await user.click(disclosure);
    const resolved = within(cardFor(reopened, "problem-1"));
    expect(resolved.getByRole("checkbox")).toBeDisabled();
    expect(resolved.getByText("Dismissed")).toBeVisible();
    expect(resolved.getByText("Covered by the release checks")).toBeVisible();
    expect(await resolved.findByText("Resolved by Morgan")).toBeVisible();
  });

  it("keeps a conversion that lands during dismissal and retries for the other selected item", async () => {
    const convertedItemId = "33333333-3333-4333-8333-333333333333";
    const converted = followUp("problem-1", {
      state: TaskMonitorFollowUpState.Converted,
      proposalId: PROPOSAL_ID,
      convertedItemId,
      resolvedAt: "2026-12-07T00:00:00.000Z",
      resolvedBy: USER_ID,
    });
    stored.definition = definitionWith([
      followUp("problem-1"),
      followUp("problem-2"),
    ]);
    concurrentWrites.push(() => {
      stored.definition = definitionWith([converted, followUp("problem-2")]);
      stored.revision += 1;
    });
    renderMonitor();
    const user = userEvent.setup();
    const pane = await showFollowUps(user);
    await user.click(within(cardFor(pane, "problem-1")).getByRole("checkbox"));
    await user.click(within(cardFor(pane, "problem-2")).getByRole("checkbox"));
    await user.click(
      within(within(pane).getByTestId("selection-bar")).getByRole("button", {
        name: "Dismiss",
      }),
    );
    await user.click(screen.getByTestId("task-monitor-dismiss-confirm"));

    await user.click(
      await within(pane).findByRole("button", { name: "Resolved (2)" }),
    );
    const segment = await screen.findByRole("button", {
      name: "Follow-ups (0)",
    });
    expect(within(segment).getByText("0")).toBeVisible();
    expect(saves.map((save) => save.expectedContentRevision)).toEqual([
      "rev-1",
      "rev-2",
    ]);
    expect(stored.definition.followUps).toEqual([
      converted,
      expect.objectContaining({ id: "problem-2", state: "DISMISSED" }),
    ]);
    expect(
      within(cardFor(pane, "problem-1")).getByRole("link", {
        name: "Open created item",
      }),
    ).toHaveAttribute(
      "href",
      `/projects/${PROJECT_ID}/tasks/${convertedItemId}`,
    );
  });

  it.each([409, 500])(
    "keeps selection and the dismissal draft when saving fails with %s",
    async (status) => {
      stored.definition = definitionWith([followUp("problem-1")]);
      renderMonitor();
      const user = userEvent.setup();
      const pane = await showFollowUps(user);
      const checkbox = within(cardFor(pane, "problem-1")).getByRole("checkbox");
      await user.click(checkbox);
      await user.click(
        within(within(pane).getByTestId("selection-bar")).getByRole("button", {
          name: "Dismiss",
        }),
      );
      const reason = screen.getByRole("textbox", { name: "Reason (optional)" });
      await user.type(reason, "Still selected");
      if (status === 409) {
        const advanceRevision = () => {
          stored.revision += 1;
        };
        concurrentWrites.push(advanceRevision, advanceRevision);
      } else {
        saveFailure = status;
      }
      await user.click(screen.getByTestId("task-monitor-dismiss-confirm"));
      expect(
        await screen.findByTestId("task-monitor-follow-up-error"),
      ).toBeVisible();
      expect(reason).toHaveValue("Still selected");
      expect(saves).toHaveLength(status === 409 ? 2 : 1);
      await user.click(screen.getByTestId("task-monitor-dismiss-cancel"));
      expect(checkbox).toBeChecked();
      expect(stored.definition.followUps?.[0].state).toBe(
        TaskMonitorFollowUpState.Open,
      );
    },
  );

  const openCreateForm = async (
    user: ReturnType<typeof userEvent.setup>,
    label: "Create Bug" | "Create Task",
  ) => {
    stored.definition = definitionWith([followUp("one"), followUp("two")]);
    renderMonitor();
    const pane = await showFollowUps(user);
    for (const checkbox of within(pane).getAllByRole("checkbox", {
      name: /^Select (?!all$)/,
    })) {
      await user.click(checkbox);
    }
    await user.click(
      within(within(pane).getByTestId("selection-bar")).getByRole("button", {
        name: label,
      }),
    );
    // The source Task's Feature is read before proposing is possible.
    await waitFor(() =>
      expect(screen.getByTestId("follow-up-work-item-propose")).toBeEnabled(),
    );
    return pane;
  };

  const handleProposals = (respond: () => Response) => {
    const requests: CreateProposalRequestDto[] = [];
    globalThis.mswServer.use(
      http.post(
        "*/organizations/:organizationId/projects/:projectId/proposals",
        async ({ request }) => {
          requests.push((await request.json()) as CreateProposalRequestDto);
          return respond();
        },
      ),
    );
    return requests;
  };

  it("proposes one Bug pre-filled from the selection and links every follow-up", async () => {
    const user = userEvent.setup();
    const requests = handleProposals(() => ok({ id: PROPOSAL_ID }));
    const pane = await openCreateForm(user, "Create Bug");

    const name = screen.getByTestId("follow-up-work-item-name");
    expect(name).toHaveValue(followUp("one").summary);
    const description = screen.getByTestId<HTMLTextAreaElement>(
      "follow-up-work-item-description",
    ).value;
    for (const expected of [
      "Found by Task Monitor",
      followUp("two").summary,
      followUp("one").whyNotBlocking,
      followUp("one").settledBy,
      `@[task:${TASK_ID}|Add a notifications bell]`,
      `@[message:${followUp("one").evidence.messageId ?? ""}|`,
    ]) {
      expect(description).toContain(expected);
    }
    await user.clear(name);
    await user.type(name, "Unread counts don't refresh");
    // Another writer saves between the read and the link.
    concurrentWrites.push(() => {
      stored.revision += 1;
    });
    await user.click(screen.getByTestId("follow-up-work-item-propose"));

    await waitFor(() =>
      expect(
        screen.queryByTestId("follow-up-work-item-dialog"),
      ).not.toBeInTheDocument(),
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      action: ProposalAction.Create,
      targetEntityType: TargetEntityType.Task,
      updates: {
        type: "BUG",
        name: "Unread counts don't refresh",
        parentTaskId: FEATURE_ID,
      },
      influences: [{ entityId: MONITOR_ID, entityType: "TASK" }],
    });
    expect(saves).toHaveLength(2);
    expect(stored.definition.followUps).toEqual([
      { ...followUp("one"), proposalId: PROPOSAL_ID },
      { ...followUp("two"), proposalId: PROPOSAL_ID },
    ]);
    expect(stored.definition.cursor).toBe(0);
    expect(await within(pane).findAllByText("Bug proposed")).toHaveLength(2);
  });

  it("keeps the form on failure and never proposes twice", async () => {
    const user = userEvent.setup();
    let refuse = true;
    const requests = handleProposals(() =>
      refuse
        ? HttpResponse.json(
            { success: false, message: "Parent not allowed.", statusCode: 400 },
            { status: 400 },
          )
        : ok({ id: PROPOSAL_ID }),
    );
    await openCreateForm(user, "Create Task");
    const propose = screen.getByTestId("follow-up-work-item-propose");

    await user.click(propose);
    expect(
      await screen.findByTestId("follow-up-work-item-error"),
    ).toBeVisible();
    expect(screen.getByTestId("follow-up-work-item-name")).toHaveValue(
      followUp("one").summary,
    );
    expect(saves).toHaveLength(0);

    // The proposal succeeds but linking fails, then the link is retried.
    refuse = false;
    saveFailure = 500;
    await user.click(propose);
    await waitFor(() => expect(saves).toHaveLength(1));
    await waitFor(() => expect(propose).toBeEnabled());
    saveFailure = undefined;
    await user.click(propose);

    await waitFor(() =>
      expect(stored.definition.followUps?.[1].proposalId).toBe(PROPOSAL_ID),
    );
    expect(requests).toHaveLength(2);
    expect(requests[1].updates).toMatchObject({ type: "STANDARD" });
  });

  it("opens one session window for the selection and changes nothing on cancel", async () => {
    const user = userEvent.setup();
    globalThis.mswServer.use(
      http.get(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions/:agentSessionId",
        () => ok({ ...createSession(), id: SESSION_ID }),
      ),
    );
    stored.definition = definitionWith([followUp("one"), followUp("two")]);
    renderMonitor();
    const pane = await showFollowUps(user);
    for (const checkbox of within(pane).getAllByRole("checkbox", {
      name: /^Select (?!all$)/,
    })) {
      await user.click(checkbox);
    }
    await user.click(
      within(within(pane).getByTestId("selection-bar")).getByRole("button", {
        name: "Discuss",
      }),
    );

    const dialog = await screen.findByTestId("follow-up-session-dialog");
    expect(
      within(dialog)
        .getAllByTestId("follow-up-session-follow-up")
        .map((item) => item.dataset.followUpId),
    ).toEqual(["one", "two"]);
    // Both come from one Task, so it is already chosen.
    expect(screen.getByTestId("follow-up-session-work-on")).toHaveValue(
      TASK_ID,
    );
    await user.click(screen.getByTestId("follow-up-session-cancel"));

    await waitFor(() =>
      expect(
        screen.queryByTestId("follow-up-session-dialog"),
      ).not.toBeInTheDocument(),
    );
    expect(saves).toHaveLength(0);
    expect(within(pane).getByTestId("selection-bar")).toHaveTextContent(
      "2 of 2 selected",
    );
  });

  it("shows a follow-up from several Tasks under each Task, in its own group first, and offers each to work on", async () => {
    const user = userEvent.setup();
    const base = definitionWith([
      followUp("bell-only"),
      followUp("shared", {
        addedEvidence: [
          { sourceTaskId: INBOX_TASK_ID, summary: "Seen again in the inbox" },
        ],
        updatedAt: "2026-12-07T01:00:00.000Z",
      }),
    ]);
    stored.definition = {
      ...base,
      executionPlan: [
        ...base.executionPlan,
        {
          ...base.executionPlan[0]!,
          taskId: INBOX_TASK_ID,
          agentSessionId: undefined,
        },
      ],
    };
    renderMonitor();
    const pane = await showFollowUps(user);

    const groups = await within(pane).findAllByTestId(
      "task-monitor-follow-up-group",
    );
    expect(groups.map((group) => group.dataset.group)).toEqual([
      "several-tasks",
      TASK_ID,
    ]);
    expect(groups[0]).toHaveTextContent("Several Tasks · 1 open");
    const shared = cardFor(pane, "shared");
    expect(
      await within(
        within(shared).getByTestId("task-monitor-follow-up-source"),
      ).findAllByRole("link"),
    ).toHaveLength(2);
    expect(
      within(shared).getByTestId("task-monitor-follow-up-source"),
    ).toHaveTextContent("Add a notifications bell, Add an Inbox tab");
    expect(
      within(shared).getAllByTestId("task-monitor-follow-up-evidence-entry"),
    ).toHaveLength(2);

    await user.click(within(shared).getByRole("button", { name: "Discuss" }));
    const dialog = await screen.findByTestId("follow-up-session-dialog");
    fireEvent.mouseDown(await within(dialog).findByRole("combobox"));
    expect(
      (await screen.findAllByTestId("follow-up-session-work-on-option")).map(
        (option) => option.dataset.taskId,
      ),
    ).toEqual([TASK_ID, INBOX_TASK_ID]);
  });

  it("keeps the bar visible with Select all, and Discuss on a card leaves the selection alone", async () => {
    const user = userEvent.setup();
    globalThis.mswServer.use(
      http.get(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions/:agentSessionId",
        () => ok({ ...createSession(), id: SESSION_ID }),
      ),
    );
    stored.definition = definitionWith([
      followUp("one"),
      followUp("two"),
      followUp("pending", { proposalId: PROPOSAL_ID }),
      { ...followUp("done"), state: TaskMonitorFollowUpState.Done },
    ]);
    renderMonitor();
    const pane = await showFollowUps(user);
    const bar = within(pane).getByTestId("selection-bar");
    const selectAll = within(bar).getByRole("checkbox", { name: "Select all" });
    expect(selectAll).not.toBeChecked();
    for (const name of ["Discuss", "Create Bug", "Create Task", "Dismiss"]) {
      expect(within(bar).getByRole("button", { name })).toBeDisabled();
    }

    await user.click(selectAll);
    expect(bar).toHaveTextContent("2 of 2 selected");
    expect(selectAll).toBeChecked();
    await user.click(selectAll);
    expect(bar).toHaveTextContent("Select all");

    await user.click(within(cardFor(pane, "one")).getByRole("checkbox"));
    expect(bar).toHaveTextContent("1 of 2 selected");
    expect(selectAll).toBePartiallyChecked();

    expect(
      within(cardFor(pane, "pending")).queryByTestId(
        "task-monitor-follow-up-discuss",
      ),
    ).not.toBeInTheDocument();
    await user.click(
      within(cardFor(pane, "two")).getByTestId(
        "task-monitor-follow-up-discuss",
      ),
    );
    const dialog = await screen.findByTestId("follow-up-session-dialog");
    expect(
      within(dialog)
        .getAllByTestId("follow-up-session-follow-up")
        .map((item) => item.dataset.followUpId),
    ).toEqual(["two"]);
    await user.click(screen.getByTestId("follow-up-session-cancel"));
    expect(bar).toHaveTextContent("1 of 2 selected");
  });

  it("shows a disabled bar when no follow-up can be selected", async () => {
    const user = userEvent.setup();
    stored.definition = definitionWith([
      followUp("pending", { proposalId: PROPOSAL_ID }),
    ]);
    renderMonitor();
    const pane = await showFollowUps(user);
    const bar = within(pane).getByTestId("selection-bar");
    expect(within(bar).getByRole("checkbox")).toBeDisabled();
    for (const button of within(bar).getAllByRole("button")) {
      expect(button).toBeDisabled();
    }
  });

  describe("returning to a discussion", () => {
    const cardActions = (card: HTMLElement) =>
      within(within(card).getByTestId("task-monitor-follow-up-actions"))
        .getAllByRole("button")
        .map((button) => button.textContent);
    const sessionHref = (agentSessionId: string) =>
      `/projects/${PROJECT_ID}/resolve-agent-session-by-id/${agentSessionId}`;

    it("shows every stored discussion on each follow-up it covers and opens the chosen one", async () => {
      const user = userEvent.setup();
      stored.definition = definitionWith([
        followUp("bell"),
        followUp("badge"),
        followUp("quiet"),
      ]);
      decisions = [
        discussion(
          "session-latest",
          ["badge", "bell"],
          "2026-12-07T10:00:00.000Z",
        ),
        // A message decision on the same conversation is not a discussion.
        {
          id: "message-1:verify",
          type: "verify_feature",
          accepted: true,
          decidedBy: USER_ID,
          createdAt: "2026-12-07T11:00:00.000Z",
          sourceConversationId: "coordinator-conversation",
          sourceMessageId: "message-1",
          metadata: { kind: "VERIFY_FEATURE", agentSessionId: "session-x" },
        },
        discussion("session-earlier", ["badge"], "2026-12-05T10:00:00.000Z"),
      ];
      renderMonitor();
      const pane = await showFollowUps(user);

      // Discussed once: the session opens directly.
      const bell = cardFor(pane, "bell");
      const once = await within(bell).findByTestId(
        "task-monitor-follow-up-open-discussion",
      );
      expect(once).toHaveTextContent("Open discussion");
      expect(once).toHaveAttribute("href", sessionHref("session-latest"));

      // Discussed twice: the person chooses, newest first.
      const badge = cardFor(pane, "badge");
      await user.click(
        within(badge).getByRole("button", { name: "Open discussion" }),
      );
      const menu = await screen.findByRole("menu", {
        name: "Discussions about this follow-up",
      });
      await waitFor(() =>
        expect(
          within(menu)
            .getAllByTestId("task-monitor-follow-up-discussion")
            .map((item) => item.textContent),
        ).toEqual([
          expect.stringMatching(
            /^Same root cause, fix it in the shared store · .+ ago$/,
          ),
          expect.stringMatching(/^Inbox badge · .+ ago$/),
        ]),
      );
      expect(
        within(menu)
          .getAllByTestId("task-monitor-follow-up-discussion")
          .map((item) => item.getAttribute("href")),
      ).toEqual([
        sessionHref("session-latest"),
        sessionHref("session-earlier"),
      ]);
      await user.keyboard("{Escape}");

      // Never discussed: the card is as it was, and discussing removes no action.
      const quiet = cardFor(pane, "quiet");
      expect(
        within(quiet).queryByTestId("task-monitor-follow-up-open-discussion"),
      ).not.toBeInTheDocument();
      // A discussed card's Discuss button became Open discussion.
      expect(cardActions(quiet)).toEqual([
        "Discuss",
        "Create Bug",
        "Create Task",
        "Dismiss",
        "Mark done",
      ]);
      for (const card of [bell, badge]) {
        expect(
          within(card).queryByTestId("task-monitor-follow-up-discuss"),
        ).not.toBeInTheDocument();
        expect(cardActions(card)).toEqual(
          expect.arrayContaining(["Create Bug", "Create Task", "Dismiss"]),
        );
      }
    });

    it("records a started discussion for every selected follow-up without changing them, and keeps earlier ones", async () => {
      const user = userEvent.setup();
      stored.definition = definitionWith([followUp("bell"), followUp("badge")]);
      decisions = [
        discussion("session-earlier", ["badge"], "2026-12-05T10:00:00.000Z"),
      ];
      discussStart.sessionId = "session-new";
      const { unmount } = renderMonitor();
      let pane = await showFollowUps(user);
      await within(cardFor(pane, "badge")).findByTestId(
        "task-monitor-follow-up-open-discussion",
      );
      for (const checkbox of within(pane).getAllByRole("checkbox", {
        name: /^Select (?!all$)/,
      })) {
        await user.click(checkbox);
      }
      await user.click(
        within(within(pane).getByTestId("selection-bar")).getByRole("button", {
          name: "Discuss",
        }),
      );
      // Nothing is recorded until the session has started.
      const startButton = await screen.findByTestId("started-session");
      expect(recordRequests).toEqual([]);
      await user.click(startButton);

      await waitFor(() => expect(recordRequests).toHaveLength(1));
      expect(recordRequests[0].url).toMatch(
        /\/suggestions\/follow_up_discussion\/follow-up-discussion:session-new$/,
      );
      expect(recordRequests[0].body).toEqual({
        accepted: true,
        sourceConversationId: "coordinator-conversation",
        metadata: {
          kind: "FOLLOW_UP_DISCUSSION",
          agentSessionId: "session-new",
          subjects: [
            { kind: "task_monitor_follow_up", id: "bell" },
            { kind: "task_monitor_follow_up", id: "badge" },
          ],
        },
      });
      // The pane shows it without a reload.
      await waitFor(() =>
        expect(
          within(cardFor(pane, "bell")).getByTestId(
            "task-monitor-follow-up-open-discussion",
          ),
        ).toHaveAttribute("href", sessionHref("session-new")),
      );
      // No follow-up was saved: content and state are unchanged.
      expect(saves).toEqual([]);

      // After a reload, both follow-ups show it and the earlier one remains.
      unmount();
      renderMonitor();
      pane = await showFollowUps(user);
      await waitFor(() =>
        expect(
          within(cardFor(pane, "badge")).getByTestId(
            "task-monitor-follow-up-open-discussion",
          ),
        ).toHaveAttribute("data-count", "2"),
      );
      expect(
        within(cardFor(pane, "bell")).getByRole("link", {
          name: "Open discussion",
        }),
      ).toHaveAttribute("href", sessionHref("session-new"));

      // Mark done works as before and the discussion stays reachable.
      await user.click(
        within(cardFor(pane, "bell")).getByTestId(
          "task-monitor-follow-up-done",
        ),
      );
      await user.click(
        await within(pane).findByRole("button", { name: "Resolved (1)" }),
      );
      const done = cardFor(pane, "bell");
      expect(done).toHaveAttribute("data-state", "DONE");
      expect(
        within(done).getByRole("link", { name: "Open discussion" }),
      ).toBeInTheDocument();
      expect(stored.definition.followUps?.[0]).toEqual({
        ...followUp("bell"),
        state: TaskMonitorFollowUpState.Done,
        resolvedAt: expect.any(String),
        resolvedBy: USER_ID,
      });
    });

    it("shows and records nothing for a directly accepted monitor, which has no coordinating conversation", async () => {
      const user = userEvent.setup();
      coordinator.real = true;
      declared.monitorKinds = [testKind];
      discussStart.sessionId = "session-new";
      stored.definition = {
        ...definitionWith([followUp("bell")]),
        kind: testKind.key,
      };
      renderMonitor();
      const pane = await showFollowUps(user);
      const card = cardFor(pane, "bell");

      await user.click(
        within(card).getByTestId("task-monitor-follow-up-discuss"),
      );
      await user.click(await screen.findByTestId("started-session"));

      expect(
        within(card).queryByTestId("task-monitor-follow-up-open-discussion"),
      ).not.toBeInTheDocument();
      expect(cardActions(card)).toEqual([
        "Discuss",
        "Create Bug",
        "Create Task",
        "Dismiss",
        "Mark done",
      ]);
      expect(
        screen.queryByTestId("follow-up-discussion-record-error"),
      ).not.toBeInTheDocument();
      expect(lookupRequests).toBe(0);
      expect(conversationReads).toEqual([]);
      expect(recordRequests).toEqual([]);
    });

    /**
     * Discusses both follow-ups through the real window and launch. The app
     * then opens the new session, which closes the monitor.
     */
    const discussBothAndOpenSession = async (
      user: ReturnType<typeof userEvent.setup>,
    ) => {
      const pane = await showFollowUps(user);
      for (const checkbox of within(pane).getAllByRole("checkbox", {
        name: /^Select (?!all$)/,
      })) {
        await user.click(checkbox);
      }
      await user.click(
        within(within(pane).getByTestId("selection-bar")).getByRole("button", {
          name: "Discuss",
        }),
      );
      const submit = await screen.findByTestId("follow-up-session-submit");
      await waitFor(() => expect(submit).toBeEnabled(), { timeout: 5000 });
      await user.click(submit);

      expect(
        await screen.findByTestId("other-page", {}, { timeout: 5000 }),
      ).toHaveTextContent("session-new");
      expect(
        screen.queryByTestId("task-monitor-follow-ups-pane"),
      ).not.toBeInTheDocument();
    };

    /** Both follow-ups show the one discussion. */
    const expectBothShowOneDiscussion = async (
      user: ReturnType<typeof userEvent.setup>,
    ) => {
      const pane = await showFollowUps(user);
      for (const id of ["bell", "badge"]) {
        const discussed = await within(cardFor(pane, id)).findByTestId(
          "task-monitor-follow-up-open-discussion",
          {},
          { timeout: 3000 },
        );
        expect(discussed).toHaveTextContent("Open discussion");
        expect(discussed).toHaveAttribute("href", sessionHref("session-new"));
      }
    };

    /** A reload: nothing in memory survives, only what the browser stored. */
    const reload = (unmount: () => void) => {
      unmount();
      followUpDiscussionOutbox.reload();
      return renderMonitor();
    };

    const expectExactlyOneRecord = () => {
      expect(decisions.map(({ id }) => id)).toEqual([
        "follow-up-discussion:session-new",
      ]);
      expect(launched.size).toBe(1);
    };

    it("records a discussion whose coordinator lookup finishes after the session opened", async () => {
      const user = userEvent.setup();
      coordinator.real = true;
      declared.monitorKinds = [taskKind];
      stored.definition = definitionWith([followUp("bell"), followUp("badge")]);
      let releaseLookups: () => void = () => undefined;
      lookupGate = new Promise((release) => {
        releaseLookups = release;
      });
      const first = renderMonitor();

      await discussBothAndOpenSession(user);
      // The conversation is not known yet, so nothing is written.
      expect(recordRequests).toEqual([]);

      releaseLookups();
      await waitFor(() => expect(recordRequests).toHaveLength(1));
      expect(recordRequests[0].body.metadata).toEqual({
        kind: "FOLLOW_UP_DISCUSSION",
        agentSessionId: "session-new",
        subjects: [
          { kind: "task_monitor_follow_up", id: "bell" },
          { kind: "task_monitor_follow_up", id: "badge" },
        ],
      });

      // Back on the monitor, then after a reload.
      act(() => navigateTo(MONITOR_PATH));
      await expectBothShowOneDiscussion(user);
      const { unmount } = reload(first.unmount);
      await expectBothShowOneDiscussion(user);
      unmount();

      expectExactlyOneRecord();
      expect(recordRequests).toHaveLength(1);
      expect(localStorage.length).toBe(0);
      expect(saves).toEqual([]);
    }, 20000);

    it("keeps a discussion it could not link, shows it on the monitor after returning, and links it on Try again", async () => {
      const user = userEvent.setup();
      coordinator.real = true;
      declared.monitorKinds = [taskKind];
      stored.definition = definitionWith([followUp("bell"), followUp("badge")]);
      // The monitor's own lookup and the first lookup for the save fail.
      lookupFailures = 2;
      recordFailure = 503;
      const first = renderMonitor();

      await discussBothAndOpenSession(user);
      await waitFor(() => expect(recordRequests.length).toBe(4), {
        timeout: 10000,
      });
      // Every attempt wrote the same record.
      expect(new Set(recordRequests.map(({ url }) => url))).toEqual(
        new Set([
          "/api/v1/organizations/org-1/suggestions/follow_up_discussion/follow-up-discussion:session-new",
        ]),
      );

      // Shown on the monitor on return, and still there after a reload.
      act(() => navigateTo(MONITOR_PATH));
      expect(
        await screen.findByTestId("follow-up-discussion-record-error"),
      ).toHaveAttribute("data-agent-session-id", "session-new");
      const { unmount } = reload(first.unmount);
      const error = await screen.findByTestId(
        "follow-up-discussion-record-error",
      );
      expect(decisions).toEqual([]);

      recordFailure = undefined;
      await user.click(
        within(error).getByTestId("follow-up-discussion-record-retry"),
      );
      await waitFor(() =>
        expect(
          screen.queryByTestId("follow-up-discussion-record-error"),
        ).not.toBeInTheDocument(),
      );
      await expectBothShowOneDiscussion(user);

      reload(unmount);
      await expectBothShowOneDiscussion(user);
      expectExactlyOneRecord();
      expect(localStorage.length).toBe(0);
    }, 30000);

    describe("when the browser's storage misbehaves", () => {
      const PREFIX = followUpDiscussionStorageKey("");
      const originalSetItem = Storage.prototype.setItem;
      const originalGetItem = Storage.prototype.getItem;

      /** Spies on the browser's storage, undone after each test. */
      let storageSpies: { mockRestore: () => void }[] = [];
      afterEach(() => {
        for (const spy of storageSpies) {
          spy.mockRestore();
        }
        storageSpies = [];
      });

      it("still records the discussion when storage is full, and the session opens as usual", async () => {
        const user = userEvent.setup();
        coordinator.real = true;
        declared.monitorKinds = [taskKind];
        stored.definition = definitionWith([
          followUp("bell"),
          followUp("badge"),
        ]);
        const setItem = vi.spyOn(Storage.prototype, "setItem");
        storageSpies.push(setItem);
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
        storageSpies.push(errors);
        renderMonitor();

        // The window closes and the session opens.
        await discussBothAndOpenSession(user);
        expect(
          screen.queryByTestId("follow-up-session-dialog"),
        ).not.toBeInTheDocument();

        await waitFor(() => expect(recordRequests).toHaveLength(1));
        expect(errors).toHaveBeenCalledWith(
          "ui",
          "follow_up_discussion.storage_failed",
          expect.objectContaining({
            operation: "write",
            storageKey: PREFIX + "follow-up-discussion:session-new",
            cause: expect.stringContaining("QuotaExceededError"),
          }),
        );

        act(() => navigateTo(MONITOR_PATH));
        await expectBothShowOneDiscussion(user);
        expectExactlyOneRecord();
      }, 20000);

      it("keeps the monitor working when storage cannot be read", async () => {
        const user = userEvent.setup();
        coordinator.real = true;
        declared.monitorKinds = [taskKind];
        stored.definition = definitionWith([
          followUp("bell"),
          followUp("badge"),
        ]);
        const blocked = () => {
          throw new DOMException("Storage is blocked.", "SecurityError");
        };
        const key = vi.spyOn(Storage.prototype, "key");
        const getItem = vi.spyOn(Storage.prototype, "getItem");
        storageSpies.push(key, getItem);
        key.mockImplementation(blocked);
        getItem.mockImplementation(function (this: Storage, key: string) {
          return key.startsWith(PREFIX)
            ? blocked()
            : originalGetItem.call(this, key);
        });
        renderMonitor();

        await discussBothAndOpenSession(user);
        await waitFor(() => expect(recordRequests).toHaveLength(1));

        act(() => navigateTo(MONITOR_PATH));
        await expectBothShowOneDiscussion(user);
        expectExactlyOneRecord();
      }, 20000);
    });

    it("keeps a pending discussion while another tab saves and dismisses its own, and recovers it after a reload", async () => {
      const user = userEvent.setup();
      coordinator.real = true;
      declared.monitorKinds = [taskKind];
      stored.definition = definitionWith([followUp("bell"), followUp("badge")]);
      let releaseLookups: () => void = () => undefined;
      lookupGate = new Promise((release) => {
        releaseLookups = release;
      });
      // Another tab, opened earlier, has not seen this tab's save.
      const otherTab = new FollowUpDiscussionOutbox();
      expect(otherTab.getSnapshot()).toEqual([]);
      const first = renderMonitor();

      // This tab: the save waits for the delayed lookup.
      await discussBothAndOpenSession(user);
      const pendingKey = followUpDiscussionStorageKey(
        "follow-up-discussion:session-new",
      );
      expect(localStorage.getItem(pendingKey)).not.toBeNull();

      // The other tab saves one discussion and dismisses another.
      const base = {
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        monitorId: MONITOR_ID,
        awaitingKind: false,
      };
      otherTab.add({
        ...base,
        sessionDate: "2026-12-07T00:00:00.000Z",
        conversationId: "coordinator-conversation",
        agentSessionId: "session-other",
        followUpIds: ["bell"],
      });
      // No session date: its lookup cannot run, so it fails at once.
      otherTab.add({
        ...base,
        sessionDate: null,
        agentSessionId: "session-third",
        followUpIds: ["badge"],
      });
      await waitFor(() => {
        expect(decisions.map(({ id }) => id)).toEqual([
          "follow-up-discussion:session-other",
        ]);
        expect(
          otherTab
            .getSnapshot()
            .find(({ key }) => key === "follow-up-discussion:session-third")
            ?.failed,
        ).toBe(true);
      });
      otherTab.dismiss("follow-up-discussion:session-third");

      expect(
        Object.keys(localStorage).filter((key) =>
          key.startsWith(followUpDiscussionStorageKey("")),
        ),
      ).toEqual([pendingKey]);

      // Reload before the delayed lookup finishes, then let it finish.
      first.unmount();
      followUpDiscussionOutbox.reload();
      const { unmount } = renderMonitor();
      await waitFor(() =>
        expect(followUpDiscussionOutbox.getSnapshot()).toHaveLength(1),
      );
      releaseLookups();

      await waitFor(() => expect(localStorage.getItem(pendingKey)).toBeNull());
      const writesFor = (agentSessionId: string) =>
        recordRequests.filter(({ url }) =>
          url.endsWith(`follow-up-discussion:${agentSessionId}`),
        );
      // Let the request the reload abandoned finish, too.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(writesFor("session-new")).toHaveLength(1);
      expect(writesFor("session-other")).toHaveLength(1);
      expect(writesFor("session-third")).toHaveLength(0);

      unmount();
      followUpDiscussionOutbox.reload();
      renderMonitor();
      const pane = await showFollowUps(user);
      const badge = await within(cardFor(pane, "badge")).findByTestId(
        "task-monitor-follow-up-open-discussion",
      );
      expect(badge).toHaveAttribute("href", sessionHref("session-new"));
      expect(
        within(cardFor(pane, "bell")).getByTestId(
          "task-monitor-follow-up-open-discussion",
        ),
      ).toHaveAttribute("data-count", "2");
    }, 20000);

    it("recovers a valid stored discussion next to unreadable ones", async () => {
      const user = userEvent.setup();
      stored.definition = definitionWith([followUp("bell")]);
      const entry = {
        key: "follow-up-discussion:session-new",
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        monitorId: MONITOR_ID,
        sessionDate: "2026-12-07T00:00:00.000Z",
        agentSessionId: "session-new",
        followUpIds: ["bell"],
        conversationId: "coordinator-conversation",
        awaitingKind: false,
        failed: false,
      };
      const noFollowUps = followUpDiscussionStorageKey(
        "follow-up-discussion:session-empty",
      );
      const notJson = followUpDiscussionStorageKey(
        "follow-up-discussion:session-junk",
      );
      localStorage.setItem(
        noFollowUps,
        JSON.stringify({
          ...entry,
          key: "follow-up-discussion:session-empty",
          agentSessionId: "session-empty",
          followUpIds: [],
        }),
      );
      localStorage.setItem(notJson, "{not json");
      localStorage.setItem(
        followUpDiscussionStorageKey(entry.key),
        JSON.stringify(entry),
      );
      const errors = vi.spyOn(log, "error");
      followUpDiscussionOutbox.reload();

      renderMonitor();
      const pane = await showFollowUps(user);

      await waitFor(() => expect(recordRequests).toHaveLength(1));
      expect(recordRequests[0].url).toMatch(
        /follow-up-discussion:session-new$/,
      );
      expect(
        await within(cardFor(pane, "bell")).findByTestId(
          "task-monitor-follow-up-open-discussion",
        ),
      ).toHaveAttribute("href", sessionHref("session-new"));
      for (const storageKey of [noFollowUps, notJson]) {
        expect(errors).toHaveBeenCalledWith(
          "ui",
          "follow_up_discussion.stored_entry_skipped",
          expect.objectContaining({ storageKey }),
        );
      }
      errors.mockRestore();
    });
  });
});

describe("Task Monitor session proposals", () => {
  const TASK_CONVERSATION = "task-conversation";

  let pending: ProposalResponseDto[];
  let readConversations: string[][];
  let saves: number;

  const pendingProposal = (
    id: string,
    name: string,
    conversationId: string,
    overrides: Partial<ProposalResponseDto> = {},
  ): ProposalResponseDto => ({
    id,
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    conversationId,
    type: ProposalType.Single,
    action: ProposalAction.Create,
    status: ProposalStatus.Draft,
    targetEntityId: `target-${id}`,
    targetEntityType: TargetEntityType.DesignDoc,
    title: name,
    updates: { title: name, sections: [] },
    requestorId: USER_ID,
    requiredApprovals: 1,
    approvals: [],
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    ...overrides,
  });

  const decide = (id: string, status: ProposalStatus) => {
    pending = pending.map((proposal) =>
      proposal.id === id ? { ...proposal, status } : proposal,
    );
    return ok(pending.find((proposal) => proposal.id === id));
  };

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
    pending = [];
    readConversations = [];
    saves = 0;
    const project = "*/organizations/:organizationId/projects/:projectId";
    decisions = [];
    globalThis.mswServer.use(
      ...workItemHandlers(items),
      coordinatorConversationHandler(),
      http.get("*/organizations/:organizationId/members", () => ok([])),
      http.get("*/api/v1/machines", () => ok({ machines: [machine] })),
      http.post(`${project}/work-items/execution-state\\:batch`, () =>
        ok({ items: [{ workItemId: MONITOR_ID, result: "MISSING" }] }),
      ),
      http.get(`${project}/work-item-types`, () => ok([])),
      http.get(`${project}/work-item-types/:typeKey`, () =>
        HttpResponse.json({ message: "Not found" }, { status: 404 }),
      ),
      http.get("*/organizations/:organizationId/services", () => ok([])),
      http.post(`${project}/agent-sessions/current-state\\:batch`, () =>
        ok({ items: [] }),
      ),
      http.get(`${project}/agent-sessions`, () =>
        ok([
          {
            ...createSession(),
            id: SESSION_ID,
            conversationId: TASK_CONVERSATION,
          },
        ]),
      ),
      http.patch(`${project}/work-items/:taskId`, () => {
        saves += 1;
        return ok({});
      }),
      // Answers every pending proposal, as an API that ignores the filter would.
      http.get(`${project}/proposals`, ({ request }) => {
        readConversations.push(
          new URL(request.url).searchParams.getAll("conversationIds"),
        );
        const data = pending.filter(
          (proposal) => proposal.status === ProposalStatus.Draft,
        );
        return ok({ data, total: data.length, limit: 100, offset: 0 });
      }),
      http.get(`${project}/proposals/:proposalId`, ({ params }) =>
        ok(pending.find((proposal) => proposal.id === params.proposalId)),
      ),
      http.patch(`${project}/proposals/:proposalId`, ({ params }) =>
        decide(String(params.proposalId), ProposalStatus.Approved),
      ),
      http.post(`${project}/proposals/:proposalId/reject`, ({ params }) =>
        decide(String(params.proposalId), ProposalStatus.Rejected),
      ),
    );
  });

  const proposalCards = (pane: HTMLElement) =>
    within(pane).queryAllByTestId("task-monitor-proposal");

  const review = async (
    user: ReturnType<typeof userEvent.setup>,
    pane: HTMLElement,
    id: string,
  ) => {
    const card = proposalCards(pane).find(
      (candidate) => candidate.dataset.proposalId === id,
    );
    if (!card) {
      throw new Error(`Proposal ${id} is not shown.`);
    }
    await user.click(within(card).getByTestId("task-monitor-proposal-review"));
    return screen.findByTestId("task-monitor-proposal-dialog");
  };

  const closeReview = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(
      within(screen.getByTestId("task-monitor-proposal-dialog")).getByRole(
        "button",
        { name: /^close/i },
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByTestId("task-monitor-proposal-dialog"),
      ).not.toBeInTheDocument(),
    );
  };

  it("lists only the task sessions' proposals and drops each one once decided", async () => {
    const user = userEvent.setup();
    pending = [
      pendingProposal(
        "approve-me",
        "Share the unread store",
        TASK_CONVERSATION,
      ),
      pendingProposal("reject-me", "Rename the inbox", TASK_CONVERSATION),
      pendingProposal("elsewhere", "Tidy the settings", TASK_CONVERSATION),
      pendingProposal("coordinator", "Not a task", "coordinator-conversation"),
      pendingProposal("outside", "Another run", "outside-conversation"),
    ];
    const { queryClient } = renderMonitor();
    const pane = await showFollowUps(user);

    await waitFor(() => expect(proposalCards(pane)).toHaveLength(3));
    expect(
      screen.getByRole("button", { name: "Follow-ups (3)" }),
    ).toBeInTheDocument();
    expect(readConversations.at(-1)).toEqual([TASK_CONVERSATION]);
    expect(proposalCards(pane)[0]).toHaveTextContent(
      "Add a notifications bell",
    );

    let dialog = await review(user, pane, "approve-me");
    await user.click(await within(dialog).findByTestId("proposal-approve"));
    await waitFor(() => expect(proposalCards(pane)).toHaveLength(2));
    // The review stays open to show the result.
    expect(
      screen.getByTestId("task-monitor-proposal-dialog"),
    ).toBeInTheDocument();
    await closeReview(user);

    dialog = await review(user, pane, "reject-me");
    await user.click(
      await within(dialog).findByRole("button", { name: "Reject" }),
    );
    await user.click(await screen.findByTestId("proposal-reject-submit"));
    await waitFor(() => expect(proposalCards(pane)).toHaveLength(1));
    await closeReview(user);

    // Decided somewhere else, then read again.
    decide("elsewhere", ProposalStatus.Rejected);
    await act(() => queryClient.refetchQueries({ queryKey: ["proposals"] }));
    await waitFor(() => expect(proposalCards(pane)).toHaveLength(0));
    expect(
      screen.getByRole("button", { name: "Follow-ups (0)" }),
    ).toBeInTheDocument();
    expect(saves).toBe(0);
  });

  it("opens the whole group for a grouped proposal", async () => {
    const user = userEvent.setup();
    const readGroups: string[] = [];
    pending = [
      pendingProposal("grouped", "Split the inbox", TASK_CONVERSATION, {
        groupMembership: {
          groupId: "group-1",
          memberId: "member-1",
          memberOrder: 0,
          revision: 1,
          lifecycle: ProposalGroupLifecycle.Reviewable,
        },
      }),
    ];
    globalThis.mswServer.use(
      http.get(
        "*/organizations/:organizationId/projects/:projectId/proposal-groups/:groupId",
        ({ params }) => {
          readGroups.push(String(params.groupId));
          return HttpResponse.json({ message: "Not found" }, { status: 404 });
        },
      ),
    );
    renderMonitor();
    const pane = await showFollowUps(user);
    await waitFor(() => expect(proposalCards(pane)).toHaveLength(1));

    await review(user, pane, "grouped");

    await waitFor(() => expect(readGroups).toContain("group-1"));
  });

  it("opens the pane on a finished run that only has proposals", async () => {
    pending = [
      pendingProposal("left", "Share the unread store", TASK_CONVERSATION),
    ];
    globalThis.mswServer.use(
      http.post(
        "*/organizations/:organizationId/projects/:projectId/work-items/execution-state\\:batch",
        () =>
          ok({
            items: [
              {
                workItemId: MONITOR_ID,
                result: "RETAINED",
                executionState: {
                  workItemId: MONITOR_ID,
                  revision: 1,
                  ownerMachineId: machine.machineId,
                  acceptedAt: "2026-12-07T00:00:00.000Z",
                  freshness: {
                    status: "CURRENT",
                    changedAt: "2026-12-07T00:00:00.000Z",
                  },
                  state: {
                    type: "TASK_MONITOR",
                    projection: {
                      execution: {
                        lifecycle: "COMPLETED",
                        control: "RUNNING",
                        intervention: "CLEAR",
                      },
                      availableActions: [],
                      outstandingPermissions: [],
                      activeTaskId: null,
                    },
                  },
                },
              },
            ],
          }),
      ),
    );
    renderMonitor();

    await waitFor(() =>
      expect(
        screen.getByTestId("task-monitor-follow-ups-pane"),
      ).toHaveAttribute("data-open", "true"),
    );
  });
});
