import { agentSessionKeys } from "../../../data/collections/agentSessions";
import { usePaginatedAgentSessions } from "../../../data/hooks/usePaginatedAgentSessions";
import { useLatestMessage } from "../../../data/hooks/useLatestMessage";
import {
  conversationFixture,
  fixtureMessages,
  flattenFixtureMessages,
} from "../../../test/conversationFixtures";
import { http, HttpResponse } from "msw";
import { initializeBrowserApiRuntime } from "../../../clients/client";
import { conversationThreadHandlers } from "../../../test/conversationGraphQLHandlers";
import {
  createTestGraphQLClient,
  TestGraphQLProvider,
} from "../../../test/TestGraphQLProvider";
import { projectCapabilitiesForRole } from "../../../hooks/auth/useProjectCapabilities";
import { ProjectAccessContext } from "../../ProjectAccess/ProjectAccessContext";
import {
  buildReviewReport,
  pagingReviewPayload,
} from "../../Reports/viewer/reviewReport.fixtures";
import {
  makeScrollable,
  stubIntersections,
  stubStackedLayout,
} from "../hooks/__tests__/stackedLayout";
import type { FakeMessage } from "../../../test/conversationGraphQLAnswers";
import { resetConversationMessageHistoryStateForTests } from "../../../data/collections/conversationMessageHistoryState";
const queuedInputsRead = vi.hoisted(() =>
  vi.fn(
    async (): Promise<{
      data: { data: import("../../../api").MessageRecordDto[] };
    }> => ({ data: { data: [] } }),
  ),
);
const approveProposal = vi.hoisted(() => vi.fn());
/** Proposal records the proposal endpoint serves, by ID. */
const servedProposals = vi.hoisted(
  () => new Map<string, import("../../../api").ProposalResponseDto>(),
);
const readProposal = vi.hoisted(() =>
  vi.fn(async ({ proposalId }: { proposalId: string }) => {
    const proposal = servedProposals.get(proposalId);
    if (!proposal) {
      throw Object.assign(new Error(`Proposal ${proposalId} not served`), {
        status: 404,
      });
    }
    return { data: { data: proposal } };
  }),
);
const liveToolCalls = vi.hoisted(() => ({
  current: {
    status: "idle",
  } as import("../../AgentSession/runtime/hooks/useLatestTurnToolCalls").LatestTurnToolCallsState,
}));
vi.mock("../../AgentSession/runtime/hooks/useLatestTurnToolCalls", () => ({
  useLatestTurnToolCalls: () => liveToolCalls.current,
}));
const readReports = vi.hoisted(() => vi.fn());
const readDesignDoc = vi.hoisted(() => vi.fn());
const routedCreation = {
  config: {
    type: "ENTITY_CONVERSATION" as const,
    version: "v1" as const,
    model: "model-1",
  },
  provider: "claude" as const,
  machineId: "machine-1",
};
vi.mock("../../LlmForms/Registry/GoalPmNewConversationAction", () => ({
  GoalPmNewConversationAction: ({
    disabled,
    label,
    optionId,
    onStart,
  }: {
    disabled: boolean;
    label: string;
    optionId: string;
    onStart: (creation: unknown) => void;
  }) => (
    <button
      data-testid="goal-pm-record-choice"
      data-option-id={optionId}
      disabled={disabled}
      onClick={() => onStart(routedCreation)}
    >
      {label}
    </button>
  ),
}));
vi.mock("../../../clients/serviceClients", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../../clients/serviceClients")>();
  return {
    ...original,
    proposalsClient: {
      ...original.proposalsClient,
      updateProposal: approveProposal,
      getProposal: readProposal,
      getProposalReconciliation: vi.fn(async () => ({
        data: {
          data: {
            status: "CURRENT",
            currentBases: [],
            revisions: [],
            conflictingPaths: [],
            interveningProposals: [],
            overlaps: [],
          },
        },
      })),
    },
    unifiedApiClient: {
      ...original.unifiedApiClient,
      getDesignDoc: readDesignDoc,
      listReports: readReports,
    },
    projectsClient: {
      ...original.projectsClient,
      getQueuedConversationInputs: queuedInputsRead,
    },
  };
});
import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  onTestFinished,
} from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import { I18nextProvider } from "react-i18next";
import i18n from "../../../i18n";
import { ConversationViewer } from "../ConversationViewer";
import {
  TriageApplicationCoordinator,
  type TriageApplicationPorts,
} from "../../../data/triage/application";
import { AgentSessionListItem } from "../../AgentSessions/AgentSessionListItem";
import {
  AgentSessionCurrentState,
  AgentSessionStatus,
  AgentSessionType,
  type PaginatedAgentSessionItemDto,
  EntityType,
} from "../../../api";
import type {
  ConversationResponseDto,
  ProjectResponseDto,
  MessageResponseDto,
  CreateUserMessage,
  ReportDto,
  ProposalResponseDto,
} from "../../../api";
import type {
  VersionedConversationResponseDto,
  VersionConflictError,
} from "../../../types/conversation";
import {
  ProjectRole,
  AgentSessionCurrentState,
  ExtendedUIFieldType,
  MessageType,
  MessageStatus,
  ReportAudience,
  ReportType,
} from "../../../api";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  type LexicalEditor,
} from "lexical";
import { __resetForTests as resetProposalCache } from "../../ProposalDispatchers/proposalSelectedStateCache";
import { proposalKeys } from "../../../data/collections/proposals";
import type { ProposalApprovalExplanation } from "../../../api";
// Mock the API client
const mockPostMessage = vi.hoisted(() => vi.fn());
vi.mock("../../../clients", () => ({
  apiClient: {
    postMessage: mockPostMessage,
  },
}));
// Mock hooks
vi.mock("../../../hooks/useUserIdentity", () => ({
  useUserIdentity: () => ({ userId: "user-123" }),
}));
vi.mock("../../../contexts/AuthContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../contexts/AuthContext")>()),
  useAuth: () => ({ user: { id: "user-123" } }),
}));
vi.mock("../../../hooks/useWorkflowStatus", () => ({
  useWorkflowStatus: () => ({ status: "open", canSubmit: true }),
}));
// Mock WebSocket hook
vi.mock("../useConversationWebSocket", () => ({
  useConversationWebSocket: vi.fn(() => ({
    isConnected: true,
    isAuthenticated: true,
    connectionError: null,
    disconnect: vi.fn(),
    resetVersionTracking: vi.fn(),
    getCurrentVersion: vi.fn(),
    setCurrentVersion: vi.fn(),
  })),
}));
// Mock retry hook
const mockRetryWithBackoff = vi.hoisted(() => vi.fn());
vi.mock("../../../hooks/useRetryWithBackoff", () => ({
  useRetryWithBackoff: vi.fn(() => ({
    retryWithBackoff: mockRetryWithBackoff,
  })),
}));
const mockTrackUI = vi.hoisted(() => vi.fn());
vi.mock("../../../contexts/TrackingContext", () => ({
  useFormTracking: () => ({
    trackFormStart: vi.fn(),
    trackSubmitSuccess: vi.fn(),
  }),
  useUserAction: () => ({
    trackUI: mockTrackUI,
  }),
}));
/**
 * One QueryClient per test, shared by every wrapper the test creates, so
 * messages seeded by `withCanonicalMessages` are what the viewer reads.
 */
let testQueryClient: QueryClient;
/** The thread the GraphQL endpoint serves; tests change it between reads. */
let servedThread: FakeMessage[];
/** Message operations the endpoint has answered, with their variables. */
let messageReads: Array<{
  operationName: string;
  variables: Record<string, unknown>;
}>;
const serveThread = (messages: MessageResponseDto[]) => {
  servedThread = flattenFixtureMessages(messages);
};
/** What the viewer does when the tab becomes visible again. */
const refreshThread = () =>
  act(async () => {
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  });
beforeEach(() => {
  servedThread = [];
  servedProposals.clear();
  messageReads = [];
  globalThis.mswServer.use(
    http.post("*/graphql", async ({ request }) => {
      const { operationName, variables = {} } = (await request
        .clone()
        .json()) as {
        operationName: string;
        variables?: Record<string, unknown>;
      };
      if (operationName.startsWith("GetConversationMessage")) {
        messageReads.push({ operationName, variables });
      }
    }),
    ...conversationThreadHandlers(() => servedThread),
  );
  // Transient-failure retries still run (the Data Layer policy owns them),
  // without real backoff delays.
  testQueryClient = new QueryClient({
    defaultOptions: { queries: { retryDelay: 0 } },
  });
});
afterEach(() => {
  testQueryClient.clear();
});
// Test wrapper component
const createTestWrapper = () => {
  const queryClient = testQueryClient;
  const theme = createHeyTheme("light");
  (theme.palette as Record<string, unknown>).attention = {
    main: "#1976d2",
    light: "#63a4ff",
    dark: "#004ba0",
    contrastText: "#ffffff",
  };
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={theme}>
        <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
};
describe("ConversationViewer width containment", () => {
  it("passes triage ownership through the production conversation/form/registry path without submitting a form answer", async () => {
    const project = {
      id: "triage-project",
      organizationId: "triage-org",
      name: "Triage",
    } as ProjectResponseDto;
    const item = {
      entityType: EntityType.Task,
      entityId: "task",
      title: "Delivered work",
    };
    const payload = {
      summary: "Clean up delivered work.",
      suggestions: [
        {
          suggestionId: "remove",
          kind: "removeOpenItems" as const,
          items: [item],
          rationale: "Already delivered",
          evidence: [
            { kind: "attention" as const, summary: "Not viewed this week" },
          ],
        },
      ],
    };
    const source: MessageResponseDto = {
      id: "triage-reply",
      projectId: project.id,
      conversationId: "triage-conversation",
      type: MessageType.System,
      status: MessageStatus.Open,
      createdAt: "2026-10-13T00:00:00Z",
      awaitingResponse: false,
      responses: [],
      data: {
        type: "QUESTIONS",
        response: "Suggestions",
        uiElements: [{ id: "triage", type: "open_items_triage", payload }],
      },
    };
    const metadata = {
      id: source.conversationId,
      organizationId: project.organizationId,
      projectId: project.id,
      createdAt: source.createdAt,
      updatedAt: source.createdAt,
    } as ConversationResponseDto;
    const remove = vi.fn().mockResolvedValue(undefined);
    const ports: TriageApplicationPorts = {
      refresh: vi.fn().mockResolvedValue(undefined),
      target: () => ({ open: true, groupId: null, pinned: false }),
      groupExists: () => false,
      remove,
      reopen: vi.fn(),
      createGroup: vi.fn(),
      group: vi.fn(),
      createGoal: vi.fn(),
      track: vi.fn(),
      promote: vi.fn(),
      revalidateGoals: vi.fn().mockResolvedValue(undefined),
    };
    const application = new TriageApplicationCoordinator(ports);
    render(
      <ConversationViewer
        conversation={withCanonicalMessages(
          conversationFixture(metadata, [source]),
        )}
        project={project}
        triageApplication={application}
        triageItemHref={() => "/tasks/task"}
        timelineAnimationMode="none"
      />,
      { wrapper: createTestWrapper() },
    );
    expect(
      await screen.findByTestId("open-items-triage-field"),
    ).toHaveTextContent(payload.summary);
    expect(remove).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("triage-apply"));
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith(item, expect.any(String)),
    );
    await waitFor(() =>
      expect(screen.getByTestId("triage-outcome")).toHaveTextContent("Applied"),
    );
    expect(mockPostMessage).not.toHaveBeenCalled();
  });
  it("passes a live Goal PM choice through the real viewer and restores its immutable linked answer", async () => {
    const project = {
      id: "routing-project",
      name: "Routing",
      organizationId: "routing-org",
      createdAt: "2026-09-27T00:00:00Z",
      updatedAt: "2026-09-27T00:00:00Z",
    } as ProjectResponseDto;
    const option = {
      kind: "startNewConversation" as const,
      optionId: "new",
      title: "Launch",
      rationale: "A new topic",
      requiresConfirmation: true as const,
    };
    const answer = {
      type: "GOAL_PM_ROUTING" as const,
      state: "COMPLETED" as const,
      selectedOption: option,
      operationId: "routing-operation",
      requestedAt: "2026-09-27T00:00:00Z",
      pendingRequest: "Discuss launch",
      outcome: {
        entityType: "CONVERSATION" as const,
        entityId: "actual-destination",
        agentSessionId: "actual-session",
        title: "Launch",
      },
    };
    const source: MessageResponseDto = {
      id: "routing-system",
      projectId: project.id,
      conversationId: "routing-conversation",
      type: MessageType.System,
      status: MessageStatus.Open,
      createdAt: "2026-09-27T00:00:00Z",
      awaitingResponse: true,
      responses: [],
      data: {
        type: "QUESTIONS",
        response: "Choose a destination",
        uiElements: [
          {
            id: "route",
            type: "goal_pm_action",
            payload: { goalId: "goal", options: [option] },
          },
        ],
      },
    };
    const metadata = {
      id: source.conversationId,
      organizationId: project.organizationId,
      projectId: project.id,
      createdAt: source.createdAt,
      updatedAt: source.createdAt,
    } as ConversationResponseDto;
    const result = {
      sourceConversationId: metadata.id,
      sourceMessageId: source.id,
      uiElementId: "route",
      answerMessageId: "routing-answer",
      answer,
    };
    const onGoalPmAction = vi.fn().mockResolvedValue(result);
    const first = render(
      <ConversationViewer
        conversation={withCanonicalMessages(
          conversationFixture(metadata, [source]),
        )}
        project={project}
        onGoalPmAction={onGoalPmAction}
        timelineAnimationMode="none"
      />,
      { wrapper: createTestWrapper() },
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Start Conversation" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start Conversation" }));
    await waitFor(() =>
      expect(onGoalPmAction).toHaveBeenCalledWith(
        {
          sourceMessageId: source.id,
          uiElementId: "route",
          selectedOptionId: "new",
        },
        metadata.id,
        routedCreation,
      ),
    );
    first.unmount();
    const reply: MessageResponseDto = {
      id: "routing-answer",
      projectId: project.id,
      conversationId: metadata.id,
      parentMessageId: source.id,
      type: MessageType.User,
      createdAt: "2026-09-27T00:00:01Z",
      data: { route: answer },
    };
    render(
      <ConversationViewer
        conversation={withCanonicalMessages(
          conversationFixture(metadata, [{ ...source, responses: [reply] }]),
        )}
        project={project}
        onGoalPmAction={onGoalPmAction}
        timelineAnimationMode="none"
      />,
      { wrapper: createTestWrapper() },
    );
    expect(
      await screen.findByTestId("goal-pm-record-choice"),
    ).toHaveTextContent("Created");
    expect(screen.getByRole("button", { name: "Created" })).toBeDisabled();
    expect(screen.queryByText("Discuss launch")).not.toBeInTheDocument();
    expect(
      document.querySelector('[data-message-id="routing-answer"]'),
    ).toBeNull();
    expect(onGoalPmAction).toHaveBeenCalledTimes(1);
    expect(mockPostMessage).not.toHaveBeenCalled();
  });
  it("renders no row or content for a response-bearing hidden SYSTEM message", async () => {
    const project = {
      id: "proj-hidden",
      name: "Test Project",
      organizationId: "org-123",
      createdAt: "2023-01-01T00:00:00Z",
      updatedAt: "2023-01-01T00:00:00Z",
    } as ProjectResponseDto;
    const hidden: MessageResponseDto = {
      id: "hidden-system",
      projectId: project.id,
      type: MessageType.System,
      status: MessageStatus.Open,
      conversationId: "conv-hidden",
      responses: [],
      createdAt: "2023-01-01T00:00:00Z",
      awaitingResponse: true,
      data: {
        type: "QUESTIONS",
        response: "Starting...",
        uiElements: [
          {
            id: "marker",
            type: "agent_hidden",
            label: "Hidden",
            influences: [],
          },
        ],
      },
    };
    const conversation = conversationFixture(
      {
        id: "conv-hidden",
        projectId: project.id,
        createdAt: "2023-01-01T00:00:00Z",
        updatedAt: "2023-01-01T00:00:00Z",
      } as ConversationResponseDto,
      [hidden],
    );
    render(
      <ConversationViewer
        conversation={withCanonicalMessages(conversation)}
        project={project}
        showNavigation
        timelineAnimationMode="none"
      />,
      { wrapper: createTestWrapper() },
    );
    await screen.findByTestId("conversation-timeline");
    await waitFor(() => expect(messageReads.length).toBeGreaterThan(0));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByText("Starting...")).not.toBeInTheDocument();
    expect(screen.queryByTestId("hidden-system")).not.toBeInTheDocument();
    expect(
      screen
        .getByTestId("conversation-timeline")
        .querySelectorAll("[data-message-id]"),
    ).toHaveLength(0);
  });
  it("keeps wide inline content inside the viewer content region", () => {
    const project = {
      id: "proj-456",
      name: "Test Project",
      organizationId: "org-123",
      createdAt: "2023-01-01T00:00:00Z",
      updatedAt: "2023-01-01T00:00:00Z",
    } as ProjectResponseDto;
    const conversation = conversationFixture(
      {
        id: "conv-wide",
        projectId: project.id,
        createdAt: "2023-01-01T00:00:00Z",
        updatedAt: "2023-01-01T00:00:00Z",
      },
      [],
    ) as ConversationResponseDto;
    render(
      <ConversationViewer
        conversation={withCanonicalMessages(conversation)}
        project={project}
        showNavigation={false}
        slotProps={{
          paper: {
            "data-testid": "wide-conversation-content",
          },
        }}
      />,
      { wrapper: createTestWrapper() },
    );
    expect(screen.getByTestId("conversation-viewer-cont")).toHaveStyle({
      minWidth: "0",
      width: "100%",
      maxWidth: "100%",
      // Clips wide content without becoming a scroll container, which would
      // stop the progress sidebar from staying in view.
      overflowX: "clip",
    });
    expect(screen.getByTestId("wide-conversation-content")).toHaveStyle({
      minWidth: "0",
      maxWidth: "100%",
    });
  });
});
describe("ConversationViewer explicit message associations", () => {
  const project = {
    id: "proj-explicit-associations",
    name: "Explicit Associations Project",
    organizationId: "org-explicit-associations",
    createdAt: "2026-08-31T00:00:00.000Z",
    updatedAt: "2026-08-31T00:00:00.000Z",
  } as ProjectResponseDto;
  const snapshotReport: ReportDto = {
    id: "inline-report",
    organizationId: project.organizationId,
    projectId: project.id,
    reportType: ReportType.Snapshot,
    audience: ReportAudience.ProjectVisible,
    title: "Inline snapshot",
    payload: {
      reportType: "SNAPSHOT",
      summary: "The final response is fully assembled.",
    },
    version: 1,
    schemaVersion: 1,
    createdAt: "2026-08-31T00:00:01.000Z",
    expiresAt: "2026-09-01T00:00:01.000Z",
    entities: [],
  };
  const planReport: ReportDto = {
    id: "interactive-report",
    organizationId: project.organizationId,
    projectId: project.id,
    reportType: ReportType.Plan,
    audience: ReportAudience.ProjectVisible,
    title: "Interactive plan",
    payload: {
      reportType: "PLAN",
      summary: "The plan is ready for review.",
      sessionTitle: "Explicit association review",
      requiredServiceIds: new Set<string>(),
      primaryImplementations: [],
      executionPlan: [],
      discrepancies: [],
      clarificationQuestions: [],
    },
    version: 1,
    schemaVersion: 1,
    createdAt: "2026-08-31T00:00:02.000Z",
    expiresAt: "2026-09-01T00:00:02.000Z",
    entities: [],
  };
  const finalMessage: Extract<
    MessageResponseDto,
    {
      type: "SYSTEM";
    }
  > = {
    id: "final-message",
    projectId: project.id,
    type: "SYSTEM",
    status: MessageStatus.Completed,
    data: {
      type: "AGENT",
      response: "Completed response.",
      actionHint: "task_complete",
      uiElements: [
        {
          id: "startup-plan-field",
          type: ExtendedUIFieldType.CodingPromptStartupPlan,
          label: "Startup plan",
        },
      ],
    },
    conversationId: "conv-explicit-associations",
    responses: [],
    createdAt: "2026-08-31T00:00:03.000Z",
    awaitingResponse: false,
    reports: [snapshotReport, planReport],
  };
  const conversation = conversationFixture(
    {
      id: finalMessage.conversationId,
      projectId: project.id,
      organizationId: project.organizationId,
      createdAt: "2026-08-31T00:00:00.000Z",
      updatedAt: "2026-08-31T00:00:03.000Z",
    },
    [finalMessage],
  ) as ConversationResponseDto;
  const expectRenderedAttachments = () => {
    expect(screen.getAllByTestId("final-message")).toHaveLength(1);
    expect(screen.getAllByTestId("report-viewer-inline-report")).toHaveLength(
      1,
    );
    expect(
      screen.getAllByTestId("report-viewer-interactive-report"),
    ).toHaveLength(1);
    expect(
      screen.getByTestId("report-viewer-interactive-report-plan-interactive"),
    ).toBeInTheDocument();
  };
  it("renders each report from the completed message once after a payload reload", async () => {
    const first = render(
      <ConversationViewer
        conversation={withCanonicalMessages(conversation)}
        project={project}
        showNavigation={false}
        timelineAnimationMode="none"
      />,
      { wrapper: createTestWrapper() },
    );
    await screen.findByTestId("final-message");
    expectRenderedAttachments();
    const reloadedConversation: ConversationResponseDto = conversationFixture(
      {
        ...conversation,
      },
      [
        {
          ...finalMessage,
          data: {
            ...finalMessage.data,
            response: "Completed response after reload.",
          },
          reports: finalMessage.reports?.map((report) => ({ ...report })),
        },
      ],
    );
    first.unmount();
    render(
      <ConversationViewer
        conversation={withCanonicalMessages(reloadedConversation)}
        project={project}
        showNavigation={false}
        timelineAnimationMode="none"
      />,
      { wrapper: createTestWrapper() },
    );
    await screen.findByText("Completed response after reload.");
    expectRenderedAttachments();
    expect(screen.getByTestId("final-message")).toHaveTextContent(
      "Completed response after reload.",
    );
  });
});
describe("ConversationViewer agent session current state", () => {
  const project = {
    id: "proj-agent-session-state",
    name: "Agent Session State Project",
    organizationId: "org-agent-session-state",
    createdAt: "2023-01-01T00:00:00Z",
    updatedAt: "2023-01-01T00:00:00Z",
  } as ProjectResponseDto;
  const conversation = {
    id: "conv-agent-session-state",
    projectId: project.id,
    messages: [],
    createdAt: "2023-01-01T00:00:00Z",
    updatedAt: "2023-01-01T00:00:00Z",
  } as ConversationResponseDto;

  it.each([
    AgentSessionCurrentState.Starting,
    AgentSessionCurrentState.AwaitingApproval,
  ])("renders the shared indicator for $currentState", (currentState) => {
    render(
      <ConversationViewer
        conversation={conversation}
        project={project}
        showNavigation={false}
        agentSessionId="agent-session-state"
        agentSessionCurrentState={currentState}
        showAgentSessionCurrentStateIndicator
      />,
      { wrapper: createTestWrapper() },
    );

    expect(
      screen.getByTestId("agent-session-current-state-indicator"),
    ).toHaveAttribute("data-current-state", currentState);
  });

  it("does not render the indicator for an idle session", () => {
    render(
      <ConversationViewer
        conversation={conversation}
        project={project}
        showNavigation={false}
        agentSessionId="agent-session-state"
        agentSessionCurrentState={AgentSessionCurrentState.Idle}
        showAgentSessionCurrentStateIndicator
      />,
      { wrapper: createTestWrapper() },
    );

    expect(
      screen.queryByTestId("agent-session-current-state-indicator"),
    ).not.toBeInTheDocument();
  });

  describe("live tool calls before narration exists", () => {
    const availableCalls = {
      status: "available" as const,
      result: {
        state: "available" as const,
        runId: "agent-session-state",
        turnId: "turn-1",
        omittedEarlierCount: 0,
        evictedCount: 0,
        toolCalls: [
          {
            entryId: "entry-1",
            toolUseId: "use-1",
            toolName: "Read",
            summary: "src/early.ts",
            status: "running" as const,
            exitCode: null,
            lane: {
              subagentTurnId: null,
              providerThreadId: null,
              parentToolUseId: null,
            },
            createdAt: "2026-10-20T00:00:00.000Z",
            updatedAt: "2026-10-20T00:00:00.000Z",
            detail: { input: null, output: null, result: null },
          },
        ],
      },
    };
    const renderState = (currentState: AgentSessionCurrentState) =>
      render(
        <ConversationViewer
          conversation={conversation}
          project={project}
          showNavigation={false}
          agentSessionId="agent-session-state"
          agentSessionCurrentState={currentState}
          showAgentSessionCurrentStateIndicator
        />,
        { wrapper: createTestWrapper() },
      );
    afterEach(() => {
      liveToolCalls.current = { status: "idle" };
    });

    it("shows the polled tool calls under the timeline while the Turn is active", () => {
      liveToolCalls.current = availableCalls;
      renderState(AgentSessionCurrentState.Writing);

      expect(screen.getByTestId("latest-turn-tool-calls")).toHaveTextContent(
        "src/early.ts",
      );
    });

    it("keeps queued messages below the agent's activity", async () => {
      liveToolCalls.current = availableCalls;
      queuedInputsRead.mockResolvedValueOnce({
        data: {
          data: [
            {
              id: "queued-follow-up",
              type: "USER",
              conversationId: conversation.id,
              projectId: project.id,
              createdAt: null,
              status: MessageStatus.Open,
              executionStatus: "queued",
              executionOperationId: "queued-follow-up-operation",
              executionQueueConfirmed: true,
              data: { comment: "Queued follow-up" },
            },
          ],
        },
      });
      renderState(AgentSessionCurrentState.Writing);

      const queued = await screen.findByTestId("queued-previews");
      for (const testId of [
        "latest-turn-tool-calls",
        "agent-session-current-state-indicator",
      ]) {
        expect(screen.getByTestId(testId).compareDocumentPosition(queued)).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
      }
    });

    it("shows nothing once the Turn is no longer active", () => {
      liveToolCalls.current = availableCalls;
      renderState(AgentSessionCurrentState.Idle);

      expect(
        screen.queryByTestId("latest-turn-tool-calls"),
      ).not.toBeInTheDocument();
    });

    it.each([
      { status: "idle" } as const,
      { status: "disabled" } as const,
      { status: "unavailable", error: "boom" } as const,
    ])("shows nothing for the $status outcome", (state) => {
      liveToolCalls.current = state;
      renderState(AgentSessionCurrentState.Writing);

      expect(
        screen.queryByTestId("latest-turn-tool-calls"),
      ).not.toBeInTheDocument();
      expect(screen.queryByText("boom")).not.toBeInTheDocument();
    });
  });
});

describe("ConversationViewer new conversation confirmation", () => {
  const project = {
    id: "proj-confirmation",
    name: "Confirmation Project",
    organizationId: "org-confirmation",
    createdAt: "2023-01-01T00:00:00Z",
    updatedAt: "2023-01-01T00:00:00Z",
  } as ProjectResponseDto;
  const conversation = conversationFixture(
    {
      id: "conv-confirmation",
      projectId: project.id,
      createdAt: "2023-01-01T00:00:00Z",
      updatedAt: "2023-01-01T00:00:00Z",
    },
    [],
  ) as ConversationResponseDto;
  it("opens, cancels, and confirms without deleting the current thread", async () => {
    const user = userEvent.setup();
    const onCreateNewConversation = vi.fn(async (_draftText: string) => {});
    render(
      <ConversationViewer
        conversation={withCanonicalMessages(conversation)}
        project={project}
        showNavigation={false}
        onCreateNewConversation={onCreateNewConversation}
        confirmBeforeNewConversation
      />,
      { wrapper: createTestWrapper() },
    );
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    expect(
      screen.getByRole("heading", { name: "Are your sure?" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog").textContent).toContain(
      "remains available in the Conversations tab",
    );
    expect(onCreateNewConversation).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: "Are your sure?" }),
      ).not.toBeInTheDocument();
    });
    expect(onCreateNewConversation).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await user.click(
      screen.getByRole("button", { name: "Start new conversation" }),
    );
    await waitFor(() => {
      expect(onCreateNewConversation).toHaveBeenCalledWith("");
    });
  });
  it("can start a new conversation without confirmation", async () => {
    const user = userEvent.setup();
    const onCreateNewConversation = vi.fn(async (_draftText: string) => {});
    render(
      <ConversationViewer
        conversation={withCanonicalMessages(conversation)}
        project={project}
        showNavigation={false}
        onCreateNewConversation={onCreateNewConversation}
        confirmBeforeNewConversation={false}
      />,
      { wrapper: createTestWrapper() },
    );
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await waitFor(() => {
      expect(onCreateNewConversation).toHaveBeenCalledWith("");
    });
    expect(
      screen.queryByRole("heading", { name: "Are your sure?" }),
    ).not.toBeInTheDocument();
  });
});
describe.skip("ConversationViewer Integration Tests - Version Conflicts", () => {
  const mockProject: ProjectResponseDto = {
    id: "proj-456",
    name: "Test Project",
    organizationId: "org-123",
    createdAt: "2023-01-01T00:00:00Z",
    updatedAt: "2023-01-01T00:00:00Z",
  } as ProjectResponseDto;
  const createMockMessage = (
    id: string,
    content: string,
    type: MessageType = MessageType.System,
    status: MessageStatus = MessageStatus.Open,
    awaitingResponse = true,
  ): MessageResponseDto =>
    ({
      id,
      content,
      type,
      status,
      awaitingResponse,
      createdAt: "2023-01-01T00:00:00Z",
      updatedAt: "2023-01-01T00:00:00Z",
      responses: [],
      data: {
        response: content,
        type: type,
        fields: [
          {
            id: "message",
            type: "textarea",
            label: "Your response",
            required: true,
          },
        ],
      },
    }) as MessageResponseDto;
  const createVersionedConversation = (
    version: number,
    messages: MessageResponseDto[] = [],
  ): VersionedConversationResponseDto =>
    conversationFixture(
      {
        id: "conv-123",
        version,
        projectId: "proj-456",
        createdAt: "2023-01-01T00:00:00Z",
        updatedAt: "2023-01-01T00:00:00Z",
      },
      messages.length > 0
        ? messages
        : [createMockMessage("msg-1", "Test question")],
    ) as VersionedConversationResponseDto;
  beforeEach(() => {
    vi.clearAllMocks();
    mockRetryWithBackoff.mockImplementation(async (operation) => {
      return await operation();
    });
  });
  afterEach(() => {
    vi.clearAllMocks();
  });
  describe("Version conflict handling during message submission", () => {
    it("should handle version conflict and show resolution dialog", async () => {
      const user = userEvent.setup();
      const originalConversation = createVersionedConversation(5);
      const versionConflictError: VersionConflictError = {
        error: "VERSION_CONFLICT",
        currentVersion: 8,
        expectedVersion: 5,
        latestConversation: createVersionedConversation(8, [
          createMockMessage("msg-1", "Test question"),
          createMockMessage("msg-2", "New message from another user"),
        ]),
      };
      // Mock API to throw version conflict on first try, succeed on retry
      let callCount = 0;
      mockPostMessage.mockImplementation(() => {
        if (callCount === 0) {
          callCount++;
          return Promise.reject(versionConflictError);
        }
        return Promise.resolve();
      });
      // Mock retry hook to immediately throw the error (no retries for UI testing)
      mockRetryWithBackoff.mockImplementation(async (operation) => {
        try {
          return await operation();
        } catch (error) {
          throw error; // Let the error bubble up to trigger dialog
        }
      });
      render(
        <ConversationViewer
          conversation={withCanonicalMessages(originalConversation)}
          project={mockProject}
          showNavigation={true}
        />,
        { wrapper: createTestWrapper() },
      );
      // Find the form textarea and submit button
      const textarea = screen.getByRole("textbox");
      expect(textarea).toBeInTheDocument();
      // Fill in the form
      await user.type(textarea, "My response");
      // Submit the form
      const submitButton = screen.getByRole("button", { name: /submit/i });
      await user.click(submitButton);
      // Should show version conflict dialog
      await waitFor(() => {
        expect(screen.getByText(/version conflict/i)).toBeInTheDocument();
      });
      // Check that dialog shows conflict information
      expect(screen.getByText(/another user has updated/i)).toBeInTheDocument();
      expect(screen.getByText(/review the changes/i)).toBeInTheDocument();
      // Should show retry and cancel options
      expect(
        screen.getByRole("button", { name: /retry/i }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /cancel/i }),
      ).toBeInTheDocument();
    });
    it("should retry submission with updated version after conflict resolution", async () => {
      const user = userEvent.setup();
      const originalConversation = createVersionedConversation(3);
      const versionConflictError: VersionConflictError = {
        error: "VERSION_CONFLICT",
        currentVersion: 6,
        expectedVersion: 3,
        latestConversation: createVersionedConversation(6),
      };
      // Mock the retry hook to handle the conflict properly
      let isRetrying = false;
      mockRetryWithBackoff.mockImplementation(async (operation, options) => {
        try {
          return await operation();
        } catch (error) {
          if (!isRetrying && options?.onRetry) {
            isRetrying = true;
            options.onRetry(1, error);
            // Simulate successful retry
            return Promise.resolve();
          }
          throw error;
        }
      });
      mockPostMessage
        .mockRejectedValueOnce(versionConflictError)
        .mockResolvedValueOnce(undefined);
      render(
        <ConversationViewer
          conversation={withCanonicalMessages(originalConversation)}
          project={mockProject}
          showNavigation={true}
        />,
        { wrapper: createTestWrapper() },
      );
      const textarea = screen.getByRole("textbox");
      await user.type(textarea, "Test message");
      const submitButton = screen.getByRole("button", { name: /submit/i });
      await user.click(submitButton);
      // Should eventually succeed after retry
      await waitFor(() => {
        expect(mockPostMessage).toHaveBeenCalledTimes(2);
      });
      // Check that the second call used the updated version
      const secondCall = mockPostMessage.mock.calls[1]?.[0]
        ?.createMessageDto as CreateUserMessage;
      expect(secondCall.expectedConversationVersion).toBe(6);
    });
    it("should cancel version conflict and reset form state", async () => {
      const user = userEvent.setup();
      const originalConversation = createVersionedConversation(2);
      const versionConflictError: VersionConflictError = {
        error: "VERSION_CONFLICT",
        currentVersion: 4,
        expectedVersion: 2,
        latestConversation: createVersionedConversation(4),
      };
      mockRetryWithBackoff.mockRejectedValue(versionConflictError);
      render(
        <ConversationViewer
          conversation={withCanonicalMessages(originalConversation)}
          project={mockProject}
          showNavigation={true}
        />,
        { wrapper: createTestWrapper() },
      );
      const textarea = screen.getByRole("textbox");
      await user.type(textarea, "Test message");
      const submitButton = screen.getByRole("button", { name: /submit/i });
      await user.click(submitButton);
      // Wait for version conflict dialog
      await waitFor(() => {
        expect(screen.getByText(/version conflict/i)).toBeInTheDocument();
      });
      // Click cancel
      const cancelButton = screen.getByRole("button", { name: /cancel/i });
      await user.click(cancelButton);
      // Dialog should close
      await waitFor(() => {
        expect(screen.queryByText(/version conflict/i)).not.toBeInTheDocument();
      });
      // Form should be in normal state (not submitting)
      expect(textarea).not.toBeDisabled();
    });
  });
  describe("Integration with smart polling and WebSocket", () => {
    it("should trigger aggressive polling after successful message submission", async () => {
      const user = userEvent.setup();
      const conversation = createVersionedConversation(1);
      mockPostMessage.mockResolvedValue(undefined);
      render(
        <ConversationViewer
          conversation={withCanonicalMessages(conversation)}
          project={mockProject}
          showNavigation={true}
        />,
        { wrapper: createTestWrapper() },
      );
      const textarea = screen.getByRole("textbox");
      await user.type(textarea, "Test message");
      const submitButton = screen.getByRole("button", { name: /submit/i });
      await user.click(submitButton);
      await waitFor(() => {
        expect(mockTriggerAggressivePolling).toHaveBeenCalled();
      });
    });
    it("should handle version conflicts from WebSocket updates during form submission", async () => {
      const user = userEvent.setup();
      const conversation = createVersionedConversation(5);
      // Simulate a slow API call that gets a version conflict
      const versionConflictError: VersionConflictError = {
        error: "VERSION_CONFLICT",
        currentVersion: 7,
        expectedVersion: 5,
        latestConversation: createVersionedConversation(7),
      };
      mockPostMessage.mockImplementation(() => {
        // Simulate delay, then throw conflict
        return new Promise((_, reject) => {
          setTimeout(() => reject(versionConflictError), 100);
        });
      });
      mockRetryWithBackoff.mockImplementation(async (operation) => {
        return await operation();
      });
      render(
        <ConversationViewer
          conversation={withCanonicalMessages(conversation)}
          project={mockProject}
          showNavigation={true}
        />,
        { wrapper: createTestWrapper() },
      );
      const textarea = screen.getByRole("textbox");
      await user.type(textarea, "Message that will conflict");
      const submitButton = screen.getByRole("button", { name: /submit/i });
      await user.click(submitButton);
      // Should eventually show version conflict dialog
      await waitFor(
        () => {
          expect(screen.getByText(/version conflict/i)).toBeInTheDocument();
        },
        { timeout: 3000 },
      );
    });
  });
  describe("Complex version conflict scenarios", () => {
    it("should handle multiple rapid submissions with version conflicts", async () => {
      const user = userEvent.setup();
      const conversation = createVersionedConversation(1);
      const conflicts = [
        {
          error: "VERSION_CONFLICT" as const,
          currentVersion: 2,
          expectedVersion: 1,
          latestConversation: createVersionedConversation(2),
        },
        {
          error: "VERSION_CONFLICT" as const,
          currentVersion: 3,
          expectedVersion: 2,
          latestConversation: createVersionedConversation(3),
        },
      ];
      let conflictIndex = 0;
      mockPostMessage.mockImplementation(() => {
        if (conflictIndex < conflicts.length) {
          return Promise.reject(conflicts[conflictIndex++]);
        }
        return Promise.resolve();
      });
      // Mock retry to eventually succeed
      mockRetryWithBackoff.mockImplementation(async (operation, options) => {
        let attempts = 0;
        const maxAttempts = 3;
        while (attempts < maxAttempts) {
          try {
            return await operation();
          } catch (error) {
            attempts++;
            if (attempts < maxAttempts && options?.onRetry) {
              options.onRetry(attempts, error);
              // Update the expected version for retry
              if (
                error &&
                typeof error === "object" &&
                "latestConversation" in error
              ) {
                // Simulate version update logic
                continue;
              }
            }
            if (attempts >= maxAttempts) {
              throw error;
            }
          }
        }
      });
      render(
        <ConversationViewer
          conversation={withCanonicalMessages(conversation)}
          project={mockProject}
          showNavigation={true}
        />,
        { wrapper: createTestWrapper() },
      );
      const textarea = screen.getByRole("textbox");
      await user.type(textarea, "Rapid submission test");
      const submitButton = screen.getByRole("button", { name: /submit/i });
      await user.click(submitButton);
      // Should eventually succeed after multiple retries
      await waitFor(
        () => {
          expect(mockPostMessage).toHaveBeenCalledTimes(3); // 2 conflicts + 1 success
        },
        { timeout: 5000 },
      );
    });
    it("should handle version conflicts with non-versioned fallback", async () => {
      const user = userEvent.setup();
      // Start with non-versioned conversation
      const legacyConversation: ConversationResponseDto = conversationFixture(
        {
          id: "conv-legacy",
          projectId: "proj-456",
          createdAt: "2023-01-01T00:00:00Z",
          updatedAt: "2023-01-01T00:00:00Z",
        },
        [createMockMessage("msg-1", "Legacy question")],
      ) as ConversationResponseDto;
      mockPostMessage.mockResolvedValue(undefined);
      render(
        <ConversationViewer
          conversation={withCanonicalMessages(legacyConversation)}
          project={mockProject}
          showNavigation={true}
        />,
        { wrapper: createTestWrapper() },
      );
      const textarea = screen.getByRole("textbox");
      await user.type(textarea, "Response to legacy conversation");
      const submitButton = screen.getByRole("button", { name: /submit/i });
      await user.click(submitButton);
      await waitFor(() => {
        expect(mockPostMessage).toHaveBeenCalled();
      });
      // Check that message was created without version
      const submittedMessage = mockPostMessage.mock.calls[0]?.[0]
        ?.createMessageDto as CreateUserMessage;
      expect(submittedMessage.expectedConversationVersion).toBeUndefined();
    });
    it("should handle mixed versioned and non-versioned message flows", async () => {
      const user = userEvent.setup();
      const isVersioned = false;
      // Start with non-versioned, then switch to versioned
      const { rerender } = render(
        <ConversationViewer
          conversation={withCanonicalMessages(
            conversationFixture(
              {
                id: "conv-mixed",
                projectId: "proj-456",
              },
              [createMockMessage("msg-1", "Question 1")],
            ) as ConversationResponseDto,
          )}
          project={mockProject}
          showNavigation={true}
        />,
        { wrapper: createTestWrapper() },
      );
      // First submission (non-versioned)
      let textarea = screen.getByRole("textbox");
      await user.type(textarea, "First response");
      let submitButton = screen.getByRole("button", { name: /submit/i });
      await user.click(submitButton);
      await waitFor(() => {
        expect(mockPostMessage).toHaveBeenCalledTimes(1);
      });
      // Switch to versioned conversation
      rerender(
        <ConversationViewer
          conversation={withCanonicalMessages(
            createVersionedConversation(5, [
              createMockMessage("msg-1", "Question 1"),
              createMockMessage("msg-2", "Question 2"),
            ]),
          )}
          project={mockProject}
          showNavigation={true}
        />,
      );
      // Second submission (versioned)
      textarea = screen.getByRole("textbox");
      await user.clear(textarea);
      await user.type(textarea, "Second response");
      submitButton = screen.getByRole("button", { name: /submit/i });
      await user.click(submitButton);
      await waitFor(() => {
        expect(mockPostMessage).toHaveBeenCalledTimes(2);
      });
      // Check version awareness in submissions
      const firstSubmission = mockPostMessage.mock.calls[0]?.[0]
        ?.createMessageDto as CreateUserMessage;
      const secondSubmission = mockPostMessage.mock.calls[1]?.[0]
        ?.createMessageDto as CreateUserMessage;
      expect(firstSubmission.expectedConversationVersion).toBeUndefined();
      expect(secondSubmission.expectedConversationVersion).toBe(5);
    });
  });
  describe("Error recovery and resilience", () => {
    it("should recover gracefully from malformed version conflict errors", async () => {
      const user = userEvent.setup();
      const conversation = createVersionedConversation(1);
      // Malformed version conflict error
      const malformedError = {
        error: "VERSION_CONFLICT",
        // Missing required fields
        currentVersion: "not-a-number",
      };
      mockRetryWithBackoff.mockRejectedValue(malformedError);
      render(
        <ConversationViewer
          conversation={withCanonicalMessages(conversation)}
          project={mockProject}
          showNavigation={true}
        />,
        { wrapper: createTestWrapper() },
      );
      const textarea = screen.getByRole("textbox");
      await user.type(textarea, "Test message");
      const submitButton = screen.getByRole("button", { name: /submit/i });
      await user.click(submitButton);
      // Should handle error gracefully (not show version conflict dialog)
      await waitFor(() => {
        // The form should be back to normal state since the error isn't a proper version conflict
        expect(textarea).not.toBeDisabled();
      });
      // Should not show version conflict dialog for malformed errors
      expect(screen.queryByText(/version conflict/i)).not.toBeInTheDocument();
    });
    it("should handle network errors during version conflict resolution", async () => {
      const user = userEvent.setup();
      const conversation = createVersionedConversation(3);
      const networkError = new Error("Network request failed");
      mockRetryWithBackoff.mockRejectedValue(networkError);
      render(
        <ConversationViewer
          conversation={withCanonicalMessages(conversation)}
          project={mockProject}
          showNavigation={true}
        />,
        { wrapper: createTestWrapper() },
      );
      const textarea = screen.getByRole("textbox");
      await user.type(textarea, "Test message");
      const submitButton = screen.getByRole("button", { name: /submit/i });
      await user.click(submitButton);
      // Should handle network error without version conflict dialog
      await waitFor(() => {
        expect(textarea).not.toBeDisabled();
      });
      expect(screen.queryByText(/version conflict/i)).not.toBeInTheDocument();
    });
    it("should maintain form state during version conflict resolution", async () => {
      const user = userEvent.setup();
      const conversation = createVersionedConversation(1);
      const versionConflictError: VersionConflictError = {
        error: "VERSION_CONFLICT",
        currentVersion: 3,
        expectedVersion: 1,
        latestConversation: createVersionedConversation(3),
      };
      mockRetryWithBackoff.mockRejectedValue(versionConflictError);
      render(
        <ConversationViewer
          conversation={withCanonicalMessages(conversation)}
          project={mockProject}
          showNavigation={true}
        />,
        { wrapper: createTestWrapper() },
      );
      const testMessage = "Important message that should be preserved";
      const textarea = screen.getByRole("textbox");
      await user.type(textarea, testMessage);
      const submitButton = screen.getByRole("button", { name: /submit/i });
      await user.click(submitButton);
      // Wait for version conflict dialog
      await waitFor(() => {
        expect(screen.getByText(/version conflict/i)).toBeInTheDocument();
      });
      // The form data should be preserved and available for retry
      // This is implementation-specific and depends on how the dialog shows the form data
      expect(screen.getByText(testMessage)).toBeInTheDocument();
    });
  });
});

function withCanonicalMessages(conversation: ConversationResponseDto) {
  serveThread(fixtureMessages(conversation));
  return conversation;
}

describe("current response target publication", () => {
  it("publishes semantic replacement, completion, and empty-conversation changes from canonical Messages", async () => {
    const project = {
      id: "target-project",
      organizationId: "target-organization",
      name: "Project",
      createdAt: "2026-09-28T00:00:00Z",
      updatedAt: "2026-09-28T00:00:00Z",
    } as ProjectResponseDto;
    const metadata = {
      id: "target-conversation",
      projectId: project.id,
      organizationId: project.organizationId,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    } as ConversationResponseDto;
    const first: MessageResponseDto = {
      id: "target-first",
      projectId: project.id,
      conversationId: metadata.id,
      type: MessageType.System,
      status: MessageStatus.Open,
      awaitingResponse: true,
      createdAt: project.createdAt,
      responses: [],
      data: {
        type: "QUESTIONS",
        uiElements: [{ id: "reply", type: "textarea" }],
      },
    };
    const onResponseTargetChange = vi.fn();
    const renderViewer = (
      messages: MessageResponseDto[],
      conversation = metadata,
    ) => (
      <ConversationViewer
        conversation={withCanonicalMessages(
          conversationFixture(conversation, messages),
        )}
        project={project}
        readOnly
        timelineAnimationMode="none"
        onResponseTargetChange={onResponseTargetChange}
      />
    );
    const BaseWrapper = createTestWrapper();
    const view = render(renderViewer([first]), {
      wrapper: ({ children }) => (
        <MemoryRouter>
          <BaseWrapper>{children}</BaseWrapper>
        </MemoryRouter>
      ),
    });
    await waitFor(() =>
      expect(onResponseTargetChange).toHaveBeenLastCalledWith(
        {
          ownership: "exclusive",
          messageId: first.id,
          currentFieldId: "reply",
          submissionKind: "field",
          usable: false,
        },
        metadata.id,
        true,
      ),
    );
    const count = onResponseTargetChange.mock.calls.length;
    view.rerender(renderViewer([first]));
    expect(onResponseTargetChange).toHaveBeenCalledTimes(count);
    const second = {
      ...first,
      id: "target-second",
      createdAt: "2026-09-28T00:01:00Z",
    };
    view.rerender(renderViewer([first, second]));
    await refreshThread();
    await waitFor(() =>
      expect(onResponseTargetChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ messageId: second.id }),
        metadata.id,
        true,
      ),
    );
    const answer: MessageResponseDto = {
      id: "target-answer",
      projectId: project.id,
      conversationId: metadata.id,
      parentMessageId: second.id,
      type: MessageType.User,
      createdAt: "2026-09-28T00:02:00Z",
      data: { reply: "Answered" },
    };
    view.rerender(renderViewer([first, { ...second, responses: [answer] }]));
    await refreshThread();
    await waitFor(() =>
      expect(onResponseTargetChange).toHaveBeenLastCalledWith(
        { ownership: "none" },
        metadata.id,
        true,
      ),
    );
    view.rerender(
      renderViewer([], { ...metadata, id: "target-empty-conversation" }),
    );
    await waitFor(() =>
      expect(onResponseTargetChange).toHaveBeenLastCalledWith(
        { ownership: "none" },
        "target-empty-conversation",
        true,
      ),
    );
  });
});
afterEach(() => {
  resetConversationMessageHistoryStateForTests();
});

describe("canonical Message lifecycle", () => {
  const metadata: ConversationResponseDto = {
    restricted: true,
    id: "canonical-lifecycle",
    organizationId: "org-lifecycle",
    projectId: "project-lifecycle",
    initiatedBy: "USER",
    status: "IN_PROGRESS",
    workflowName: "onboarding",
    version: 1,
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
  };
  const project = {
    id: metadata.projectId,
    organizationId: metadata.organizationId,
    name: "Lifecycle",
  } as ProjectResponseDto;
  const agentMessage = (
    id: string,
    conversationId: string,
    createdAt: string,
    data: Record<string, unknown>,
  ): FakeMessage => ({
    id,
    projectId: project.id,
    conversationId,
    type: "SYSTEM",
    status: "completed",
    createdAt,
    awaitingResponse: false,
    data: { type: "AGENT", ...data },
  });
  /** A thread of nine messages: the newest page of eight leaves `older` behind. */
  const pagedThread = (
    conversationId: string,
    older: string,
    recent: string,
  ): FakeMessage[] => [
    agentMessage(older, conversationId, "2026-09-01T00:00:00Z", {
      response: "Older response",
    }),
    ...Array.from({ length: 7 }, (_, index) =>
      agentMessage(
        `${recent}-filler-${index}`,
        conversationId,
        `2026-09-01T00:0${index + 1}:00Z`,
        { response: `Filler ${index}` },
      ),
    ),
    agentMessage(recent, conversationId, "2026-09-02T00:00:00Z", {
      response: "Recent response",
    }),
  ];
  const timelineIds = () =>
    Array.from(
      screen
        .getByTestId("conversation-timeline")
        .querySelectorAll("[data-message-id]"),
    ).map((element) => element.getAttribute("data-message-id"));

  it.each([
    [ProjectRole.Viewer, false],
    [ProjectRole.Member, true],
  ])(
    "lets a %s read the thread; can take part: %s",
    async (role, takesPart) => {
      servedThread = [
        {
          ...agentMessage("role-question", metadata.id, metadata.createdAt, {
            response: "Which plan should we build first?",
            type: "QUESTIONS",
            uiElements: [{ id: "reply", type: "textarea", label: "Reply" }],
          }),
          status: MessageStatus.Open,
          awaitingResponse: true,
        },
      ];
      render(
        <MemoryRouter>
          <ProjectAccessContext.Provider
            value={projectCapabilitiesForRole(role)}
          >
            <ConversationViewer
              conversation={metadata}
              project={project}
              showNavigation={false}
              onCreateNewConversation={vi.fn(async () => {})}
              timelineAnimationMode="none"
              animationType="minimal"
              scrollPolicy={{ mode: "disabled" }}
            />
          </ProjectAccessContext.Provider>
        </MemoryRouter>,
        { wrapper: createTestWrapper() },
      );

      await screen.findByText("Which plan should we build first?");
      await waitFor(() =>
        expect(screen.getByRole("textbox")).toHaveAttribute(
          "contenteditable",
          String(takesPart),
        ),
      );
      for (const name of ["Send", "New conversation"]) {
        expect(screen.queryAllByRole("button", { name })).toHaveLength(
          takesPart ? 1 : 0,
        );
      }
    },
  );

  it("renders read-only content from the Message endpoint with no embedded field", async () => {
    servedThread = [
      agentMessage("canonical-read-only", metadata.id, metadata.createdAt, {
        response: "Canonical read-only response",
        title: "Canonical step",
      }),
    ];
    render(
      <ConversationViewer
        conversation={metadata}
        project={project}
        readOnly
        showNavigation
        timelineAnimationMode="none"
        animationType="minimal"
        scrollPolicy={{ mode: "disabled" }}
      />,
      { wrapper: createTestWrapper() },
    );
    await waitFor(() =>
      expect(
        screen.getByText("Canonical read-only response"),
      ).toBeInTheDocument(),
    );
    expect(screen.getByText("Canonical step")).toBeInTheDocument();
    expect(
      messageReads.some(({ variables }) => variables.id === metadata.id),
    ).toBe(true);
    expect(
      screen.queryByLabelText("Retry last message"),
    ).not.toBeInTheDocument();
  });
  it.each([
    "Service Example isn't bound to a folder on this machine. Bind a folder, then send your message again.",
    "The session could not start because its preparation failed. Please try again.",
    "The session failed while working on your message. Please try again.",
    "A response was generated but could not be published. Please try again.",
  ])(
    "renders one persistent terminal explanation after reload: %s",
    async (response) => {
      const conversation = { ...metadata, id: "terminal-failure-read" };
      servedThread = [
        agentMessage(
          "terminal-explanation",
          conversation.id,
          metadata.createdAt,
          {
            response,
            detectedIntent: "agent_response",
            intentConfidence: 1,
          },
        ),
      ];
      const viewer = () =>
        render(
          <ConversationViewer
            conversation={conversation}
            project={project}
            readOnly
            timelineAnimationMode="none"
            animationType="minimal"
            scrollPolicy={{ mode: "disabled" }}
          />,
          { wrapper: createTestWrapper() },
        );
      const first = viewer();
      await screen.findByText(response);
      expect(screen.getAllByText(response)).toHaveLength(1);
      const readsBeforeReload = messageReads.length;
      first.unmount();
      testQueryClient.clear();
      viewer();
      await screen.findByText(response);
      expect(screen.getAllByText(response)).toHaveLength(1);
      expect(messageReads.length).toBeGreaterThan(readsBeforeReload);
    },
  );

  it("keeps a preview outside persisted reads", async () => {
    render(
      <ConversationViewer
        preview={{
          kind: "preview",
          text: "Starting a new session",
          isThinking: false,
        }}
      />,
      { wrapper: createTestWrapper() },
    );
    expect(screen.getByText("Starting a new session")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(messageReads).toEqual([]);
  });
  it.each(["graphql", "queue"])(
    "preserves a populated session page and reports after %s denies transcript access",
    async (source) => {
      servedThread = [
        agentMessage(
          "before-denial",
          "private-message-read",
          metadata.createdAt,
          { response: "Previously readable transcript" },
        ),
      ];
      queuedInputsRead.mockResolvedValueOnce({
        data: {
          data: [
            {
              id: "queued-private",
              type: "USER",
              conversationId: "private-message-read",
              projectId: metadata.projectId,
              createdAt: null,
              status: MessageStatus.Open,
              executionStatus: "queued",
              executionOperationId: "queued-operation",
              executionQueueConfirmed: true,
              data: { comment: "Previously queued input" },
            },
          ],
        },
      });
      readReports.mockResolvedValue({
        data: {
          data: [
            {
              id: "private-output",
              organizationId: metadata.organizationId,
              projectId: metadata.projectId,
              reportType: "SESSION_SUMMARY",
              schemaVersion: 1,
              title: "Session outcome",
              createdAt: metadata.createdAt,
              payload: {
                reportType: "SESSION_SUMMARY",
                summary:
                  "The session produced a reviewed implementation approach.",
                text: "Reviewable session output",
              },
            },
          ],
        },
      });
      const items = ["private", "other"].map(
        (name) =>
          ({
            agentSession: {
              id: name + "-session",
              organizationId: metadata.organizationId,
              projectId: metadata.projectId,
              userId: "creator",
              conversationId: name + "-message-read",
              status: AgentSessionStatus.Completed,
              currentState: AgentSessionCurrentState.Thinking,
              type: AgentSessionType.Coding,
              title: name + " row",
              serviceIds: [],
              sessionDate: metadata.createdAt,
              hasUnsyncedChanges: false,
              monitoringEnabled: false,
              autoDecide: false,
            },
            lastMessage: {
              id: name + "-latest",
              conversationId: name + "-message-read",
              type: MessageType.User,
              status: MessageStatus.Completed,
              createdAt: metadata.createdAt,
              data: { agentInput: { userMessage: name + " embedded preview" } },
            },
            parentEntity: null,
            reports: [],
            services: [],
          }) satisfies PaginatedAgentSessionItemDto,
      );
      const page = { items, nextCursor: "following-page" };
      testQueryClient.setQueryData(
        agentSessionKeys.paginated(metadata.organizationId, metadata.projectId),
        { pages: [page], pageParams: [null] },
      );
      function LoadedPage() {
        const feed = usePaginatedAgentSessions(
          metadata.organizationId,
          metadata.projectId,
          { staleTimeMs: Infinity },
        );
        return (
          <MemoryRouter>
            <section
              data-testid="loaded-rows"
              data-next-cursor={feed.nextCursor}
            >
              {feed.items.map((item) => (
                <AgentSessionListItem
                  key={item.agentSession.id}
                  item={item}
                  projectId={metadata.projectId}
                  variant="coding"
                />
              ))}
            </section>
          </MemoryRouter>
        );
      }
      function Preview() {
        const latest = useLatestMessage(
          metadata.organizationId,
          metadata.projectId,
          "private-message-read",
          { refetchOnWindowFocus: false },
        );
        return <output data-testid="latest-preview">{latest.data?.id}</output>;
      }
      render(
        <>
          <LoadedPage />
          <Preview />
          <ConversationViewer
            conversation={{
              ...metadata,
              id: "private-message-read",
              title: "A private session",
            }}
            agentSessionId="private-session"
            project={project}
            readOnly
            animationType="minimal"
            scrollPolicy={{ mode: "disabled" }}
          />
        </>,
        { wrapper: createTestWrapper() },
      );
      expect(
        await screen.findByText("Previously readable transcript"),
      ).toBeVisible();
      await waitFor(() =>
        expect(screen.getByTestId("latest-preview")).toHaveTextContent(
          "before-denial",
        ),
      );
      expect(await screen.findByText("Previously queued input")).toBeVisible();
      expect(screen.getByText("private embedded preview")).toBeVisible();
      const rows = () => Array.from(screen.getByTestId("loaded-rows").children);
      const originalRows = rows();
      let release = () => {};
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      if (source === "queue") {
        queuedInputsRead.mockRejectedValueOnce({ status: 403 });
      }
      globalThis.mswServer.use(
        http.post("*/graphql", async () => {
          if (source === "queue") {
            await pending;
          }
          return HttpResponse.json({
            errors: [{ message: "Denied", extensions: { code: "FORBIDDEN" } }],
          });
        }),
      );
      await refreshThread();
      expect(
        await screen.findByTestId("private-conversation"),
      ).toHaveTextContent("A private session");
      expect(
        screen.queryByText("Previously queued input"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("latest-preview")).toBeEmptyDOMElement();
      expect(screen.queryByText("private embedded preview")).toBeNull();
      expect(screen.getByText("other embedded preview")).toBeVisible();
      expect(rows()).toEqual(originalRows);
      expect(screen.getByTestId("loaded-rows")).toHaveAttribute(
        "data-next-cursor",
        "following-page",
      );
      release();
      expect(
        await screen.findByText("Reviewable session output"),
      ).toBeVisible();
      expect(readReports).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: "AGENT_SESSION",
          entityId: "private-session",
        }),
        expect.anything(),
      );
      expect(
        screen.queryByTestId("conversation-messages-error"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("conversation-timeline"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText("Previously readable transcript"),
      ).not.toBeInTheDocument();
    },
  );
  it("presents failed Message reads explicitly", async () => {
    globalThis.mswServer.use(
      http.post("*/graphql", () =>
        HttpResponse.json(
          { errors: [{ message: "Messages unavailable" }] },
          { status: 200 },
        ),
      ),
    );
    render(
      <ConversationViewer
        conversation={{ ...metadata, id: "failed-message-read" }}
        project={project}
        readOnly
        animationType="minimal"
        scrollPolicy={{ mode: "disabled" }}
      />,
      { wrapper: createTestWrapper() },
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("conversation-messages-error"),
      ).toHaveTextContent("Messages unavailable"),
    );
  });
  it("renders an empty timeline without a placeholder for empty Message reads", async () => {
    servedThread = [];
    render(
      <ConversationViewer
        conversation={{ ...metadata, id: "empty-message-read" }}
        project={project}
        readOnly
        animationType="minimal"
        scrollPolicy={{ mode: "disabled" }}
      />,
      { wrapper: createTestWrapper() },
    );
    await waitFor(() =>
      expect(screen.getByTestId("conversation-timeline")).toBeInTheDocument(),
    );
    expect(screen.queryByText(/No messages yet/)).not.toBeInTheDocument();
  });

  it("prepends older history into the same rendered timeline", async () => {
    const conversation = { ...metadata, id: "paged-message-read" };
    servedThread = pagedThread(conversation.id, "older", "recent");
    const user = userEvent.setup();

    render(
      <ConversationViewer
        conversation={conversation}
        project={project}
        readOnly
        animationType="minimal"
        timelineAnimationMode="none"
        scrollPolicy={{ mode: "disabled" }}
      />,
      { wrapper: createTestWrapper() },
    );
    await screen.findByTestId("recent");
    expect(timelineIds()).not.toContain("older");
    await user.click(screen.getByTestId("show-older-messages-button"));

    await screen.findByTestId("older");
    const ids = timelineIds();
    expect(ids[0]).toBe("older");
    expect(ids.at(-1)).toBe("recent");
    expect(ids).toHaveLength(9);
  });

  it("opens on the newest messages without moving, then reveals loaded and older ones", async () => {
    const conversation = { ...metadata, id: "limited-message-read" };
    servedThread = pagedThread(conversation.id, "limit-older", "limit-recent");
    const ownerRef: { current: HTMLElement | null } = { current: null };
    const ownerScrollTo = vi.fn();
    const user = userEvent.setup();

    render(
      <div
        ref={(owner) => {
          ownerRef.current = owner;
          if (owner) {
            Object.defineProperty(owner, "scrollTo", {
              configurable: true,
              value: ownerScrollTo,
            });
          }
        }}
      >
        <ConversationViewer
          conversation={conversation}
          project={project}
          readOnly
          animationType="minimal"
          timelineAnimationMode="none"
          maxVisibleMessages={2}
          scrollPolicy={{
            mode: "owned",
            ownerRef,
            revealLatestOnOpen: false,
          }}
        />
      </div>,
      { wrapper: createTestWrapper() },
    );

    await screen.findByTestId("limit-recent");
    expect(timelineIds()).toEqual(["limit-recent-filler-6", "limit-recent"]);

    // A later message is added below; nothing on screen is pushed out.
    servedThread = [
      ...servedThread,
      agentMessage("limit-newest", conversation.id, "2026-09-03T00:00:00Z", {
        response: "Newest response",
      }),
    ];
    await refreshThread();
    await screen.findByTestId("limit-newest");
    expect(timelineIds()).toEqual([
      "limit-recent-filler-6",
      "limit-recent",
      "limit-newest",
    ]);

    // Messages already loaded come back before an older page is read.
    await user.click(screen.getByTestId("show-older-messages-button"));
    expect(timelineIds()).not.toContain("limit-older");
    expect(timelineIds()).toContain("limit-recent-filler-0");

    await user.click(screen.getByTestId("show-older-messages-button"));
    await screen.findByTestId("limit-older");
    expect(timelineIds()).toHaveLength(10);
    expect(ownerScrollTo).not.toHaveBeenCalled();
  });

  it("prepends history without repeating reveal or overriding native anchoring", async () => {
    const conversation = { ...metadata, id: "anchored-paged-message-read" };
    servedThread = pagedThread(
      conversation.id,
      "anchor-older",
      "anchor-recent",
    );
    const ownerRef: { current: HTMLElement | null } = { current: null };
    const ownerScrollTo = vi.fn(({ top }: ScrollToOptions) => {
      if (ownerRef.current && typeof top === "number") {
        ownerRef.current.scrollTop = top;
      }
    });
    const user = userEvent.setup();

    render(
      <div
        ref={(owner) => {
          ownerRef.current = owner;
          if (owner) {
            Object.defineProperties(owner, {
              scrollHeight: { configurable: true, value: 2000 },
              clientHeight: { configurable: true, value: 500 },
              scrollTo: { configurable: true, value: ownerScrollTo },
            });
          }
        }}
      >
        <ConversationViewer
          conversation={conversation}
          project={project}
          readOnly
          animationType="minimal"
          timelineAnimationMode="none"
          scrollPolicy={{ mode: "owned", ownerRef }}
        />
      </div>,
      { wrapper: createTestWrapper() },
    );

    const boundaryMessage = await screen.findByTestId("anchor-recent");
    await waitFor(() => expect(ownerScrollTo).toHaveBeenCalled());
    // Let initial positioning finish before the reader chooses their position.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    ownerScrollTo.mockClear();
    if (!ownerRef.current) throw new Error("Owned scrollport did not mount");
    ownerRef.current.scrollTop = 40;
    await user.click(screen.getByTestId("show-older-messages-button"));
    await screen.findByTestId("anchor-older");

    expect(ownerScrollTo).not.toHaveBeenCalled();
    expect(screen.getByTestId("anchor-recent")).toBe(boundaryMessage);
    expect(ownerRef.current.style.overflowAnchor).toBe("");
    // Browser coverage owns the viewport-offset assertion; jsdom has no native anchoring.
  });

  it("returns a reader to the finding they left and offers what is new", async () => {
    const layout = stubStackedLayout();
    const reportInView = stubIntersections();
    onTestFinished(() => {
      layout.mockRestore();
      vi.unstubAllGlobals();
    });
    const conversation = { ...metadata, id: "review-return" };
    servedThread = [
      agentMessage("review-request", conversation.id, "2026-09-01T00:00:00Z", {
        response: "Reviewing the paging change",
      }),
      {
        ...agentMessage(
          "review-reply",
          conversation.id,
          "2026-09-01T00:01:00Z",
          {
            response: "The review is ready",
          },
        ),
        reports: [
          { ...buildReviewReport(pagingReviewPayload), projectId: project.id },
        ],
      },
      agentMessage("review-note", conversation.id, "2026-09-01T00:02:00Z", {
        response: "Read the findings in order",
      }),
    ];
    const ownerRef: { current: HTMLElement | null } = { current: null };
    const open = () =>
      render(
        <MemoryRouter>
          <main
            ref={(owner) => {
              ownerRef.current = owner;
              if (owner) {
                makeScrollable(owner, 200);
              }
            }}
          >
            <ConversationViewer
              conversation={conversation}
              project={project}
              readOnly
              animationType="minimal"
              timelineAnimationMode="none"
              scrollPolicy={{ mode: "owned", ownerRef }}
            />
            <div data-height="1000" />
          </main>
        </MemoryRouter>,
        { wrapper: createTestWrapper() },
      );
    const laterFinding = async () =>
      (await screen.findAllByTestId("review-finding"))[1];
    const topOf = (element: HTMLElement) => element.getBoundingClientRect().top;

    const firstVisit = open();
    await laterFinding();
    await waitFor(() =>
      expect(topOf(screen.getByTestId("review-note"))).toBe(0),
    );
    const finding = await laterFinding();
    ownerRef.current!.scrollTop += topOf(finding) + 50;
    expect(topOf(finding)).toBe(-50);
    firstVisit.unmount();

    // The assessment above the findings comes back taller than it was.
    const { assessment } = pagingReviewPayload;
    const taller = {
      ...pagingReviewPayload,
      assessment: {
        ...assessment,
        acceptanceCriteria: [
          ...assessment.acceptanceCriteria,
          ...assessment.acceptanceCriteria,
        ],
      },
    };
    servedThread = [
      ...servedThread.map((served) =>
        served.id === "review-reply"
          ? {
              ...served,
              reports: [
                { ...buildReviewReport(taller), projectId: project.id },
              ],
            }
          : served,
      ),
      agentMessage("review-update", conversation.id, "2026-09-01T00:03:00Z", {
        response: "Something new",
      }),
    ];
    open();
    await screen.findByTestId("review-update");
    const returned = await laterFinding();
    await waitFor(() => expect(topOf(returned)).toBe(-50));

    act(() => reportInView(false));
    await userEvent
      .setup()
      .click(await screen.findByTestId("new-messages-button"));
    expect(topOf(screen.getByTestId("review-update"))).toBe(0);
    expect(screen.queryByTestId("new-messages-button")).toBeNull();
  });

  it("shows loaded messages at once while the server is slow to answer", async () => {
    const conversation = { ...metadata, id: "slow-return" };
    servedThread = [
      agentMessage(
        "slow-return-reply",
        conversation.id,
        "2026-09-01T00:00:00Z",
        {
          response: "Already loaded",
        },
      ),
    ];
    const ownerRef: { current: HTMLElement | null } = { current: null };
    // The app keeps one client, so loaded messages outlive a visit.
    const client = createTestGraphQLClient();
    const open = () =>
      render(
        <TestGraphQLProvider client={client}>
          <main
            ref={(owner) => {
              ownerRef.current = owner;
              if (owner) {
                makeScrollable(owner);
              }
            }}
          >
            <ConversationViewer
              conversation={conversation}
              project={project}
              readOnly
              animationType="minimal"
              timelineAnimationMode="none"
              scrollPolicy={{ mode: "owned", ownerRef }}
            />
          </main>
        </TestGraphQLProvider>,
        { wrapper: createTestWrapper() },
      );
    const firstVisit = open();
    await waitFor(() =>
      expect(screen.getByTestId("slow-return-reply")).toBeVisible(),
    );
    firstVisit.unmount();

    // Neither the thread nor the queue answers, and the queue is not cached.
    testQueryClient.clear();
    let answer = () => {};
    const stalled = new Promise<void>((resolve) => {
      answer = resolve;
    });
    onTestFinished(() => answer());
    queuedInputsRead.mockImplementationOnce(async () => {
      await stalled;
      return { data: { data: [] } };
    });
    globalThis.mswServer.use(http.post("*/graphql", () => stalled));
    open();
    await waitFor(() =>
      expect(screen.getByTestId("slow-return-reply")).toBeVisible(),
    );
  });

  it("keeps recent history visible when loading an older page fails", async () => {
    const conversation = { ...metadata, id: "failed-older-page" };
    servedThread = pagedThread(
      conversation.id,
      "older-after-failure",
      "recent-after-failure",
    );
    globalThis.mswServer.use(
      http.post("*/graphql", async ({ request }) => {
        const { operationName, variables } = (await request.clone().json()) as {
          operationName: string;
          variables?: { before?: string };
        };
        if (
          operationName === "GetConversationMessageHistory" &&
          variables?.before
        ) {
          return HttpResponse.json(
            { errors: [{ message: "older history unavailable" }] },
            { status: 500 },
          );
        }
      }),
    );
    const user = userEvent.setup();

    render(
      <ConversationViewer
        conversation={conversation}
        project={project}
        readOnly
        animationType="minimal"
        timelineAnimationMode="none"
        scrollPolicy={{ mode: "disabled" }}
      />,
      { wrapper: createTestWrapper() },
    );
    await screen.findByTestId("recent-after-failure");
    await user.click(screen.getByTestId("show-older-messages-button"));

    expect(await screen.findByTestId("older-messages-error")).toBeVisible();
    expect(screen.getByTestId("recent-after-failure")).toBeVisible();
    expect(screen.getByTestId("show-older-messages-button")).toBeEnabled();
  });
});

function buildApprovalConversation(outcome: string) {
  const proposal = (id: string): ProposalResponseDto => ({
    id,
    organizationId: "resize-org",
    projectId: "resize-project",
    type: "SINGLE",
    action: "UPDATE",
    status: "PENDING",
    targetEntityId: "resize-doc",
    targetEntityType: "DESIGN_DOC",
    title: "Update review document",
    updates: { content: "Applied content" },
    requestorId: "reader",
    requiredApprovals: 1,
    approvals: [],
    influences: [],
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
  });
  const proposals = [proposal("resize-first"), proposal("resize-second")];
  const project = {
    id: "resize-project",
    organizationId: "resize-org",
    name: "Resize project",
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
  } as ProjectResponseDto;
  const conversation = conversationFixture(
    {
      id: "resize-conversation-" + outcome,
      organizationId: project.organizationId,
      projectId: project.id,
      initiatedBy: "USER",
      status: "IN_PROGRESS",
      workflowName: "review",
      version: 1,
      createdAt: "2026-09-01T00:00:00Z",
      updatedAt: "2026-09-01T00:00:00Z",
    },
    [
      {
        id: "resize-message",
        conversationId: "resize-conversation-" + outcome,
        projectId: project.id,
        type: "SYSTEM",
        status: "COMPLETED",
        data: { type: "AGENT", response: "Review both proposals" },
        proposals,
        createdAt: "2026-09-01T00:00:00Z",
        awaitingResponse: false,
      },
    ],
  );
  return { project, conversation, proposals };
}

function renderApprovalViewer(
  seededConversation: ConversationResponseDto,
  project: ProjectResponseDto,
  ownerRef: { current: HTMLDivElement | null },
  accepted: () => void,
  disabled: boolean,
) {
  return render(
    <MemoryRouter>
      <div
        ref={(owner) => {
          ownerRef.current = owner;
          if (owner)
            Object.defineProperties(owner, {
              scrollHeight: { configurable: true, value: 2400 },
              clientHeight: { configurable: true, value: 500 },
              scrollTo: {
                configurable: true,
                value: ({ top }: ScrollToOptions) => {
                  owner.scrollTop = top ?? 0;
                },
              },
            });
        }}
      >
        <ConversationViewer
          conversation={seededConversation}
          project={project}
          scrollPolicy={
            disabled ? { mode: "disabled" } : { mode: "owned", ownerRef }
          }
          timelineAnimationMode="none"
          animationType="minimal"
          onProposalsAccepted={accepted}
        />
      </div>
    </MemoryRouter>,
    { wrapper: createTestWrapper() },
  );
}

describe("inline approval through production viewer wiring", () => {
  it.each(["success", "failure", "cancel", "disabled"] as const)(
    "leaves anchoring to the browser through %s approval",
    async (outcome) => {
      resetProposalCache();
      const { project, conversation, proposals } =
        buildApprovalConversation(outcome);
      let finish: () => void = () => {
        throw new Error("Approval has not started");
      };
      approveProposal.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = () =>
              outcome === "failure"
                ? reject(new Error("Approval unavailable"))
                : resolve({
                    data: {
                      data: { ...proposals[1], status: "APPROVED" },
                    },
                  });
          }),
      );
      readDesignDoc.mockResolvedValue({
        data: {
          data: {
            id: "resize-doc",
            name: "Review document",
            content: "Original long content",
            projectId: "resize-project",
            organizationId: "resize-org",
          },
        },
      });
      const ownerRef: { current: HTMLDivElement | null } = { current: null };
      const accepted = vi.fn();
      const seededConversation = withCanonicalMessages(conversation);
      const { unmount } = renderApprovalViewer(
        seededConversation,
        project,
        ownerRef,
        accepted,
        outcome === "disabled",
      );
      const buttons = await screen.findAllByTestId("proposal-approve");
      await waitFor(() =>
        expect(screen.getAllByTestId("proposal-action-anchor")).toHaveLength(2),
      );
      const owner = ownerRef.current!;
      // Let initial positioning finish before the reader chooses their position.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      owner.scrollTop = 800;
      const anchor = screen.getAllByTestId("proposal-action-anchor")[1];
      fireEvent.click(buttons[1]);
      expect(approveProposal).toHaveBeenLastCalledWith(
        expect.objectContaining({
          proposalId: "resize-second",
          updateProposalDto: { status: "APPROVED" },
        }),
      );
      expect(screen.getByRole("progressbar")).toBeInTheDocument();
      expect(screen.getAllByTestId("proposal-action-anchor")[1]).toBe(anchor);
      if (outcome === "cancel") fireEvent.wheel(owner);
      await act(async () => finish());
      if (outcome === "failure") {
        expect(await screen.findByText("Approval unavailable")).toBeVisible();
      } else {
        expect(await screen.findByText("Updated")).toBeVisible();
      }
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 650));
      });
      expect(owner.scrollTop).toBe(800);
      expect(owner.style.overflowAnchor).toBe("");
      expect(accepted).not.toHaveBeenCalled(); // The other proposal is still pending.
      expect(screen.getAllByTestId("proposal-action-anchor")[1]).toBe(anchor);
      unmount();
    },
  );
});

describe("Repository Import enrichment reply through production viewer wiring", () => {
  const project = {
    id: "enrichment-project",
    organizationId: "enrichment-organization",
    name: "Project",
    createdAt: "2026-10-30T00:00:00Z",
    updatedAt: "2026-10-30T00:00:00Z",
  } as ProjectResponseDto;
  const metadata = {
    restricted: true,
    id: "enrichment-conversation",
    projectId: project.id,
    organizationId: project.organizationId,
    workflowId: "import-workflow",
    workflowName: "repository-import",
    createdAt: project.createdAt,
    updatedAt: project.createdAt,
  } as ConversationResponseDto;
  const question: MessageResponseDto = {
    id: "enrichment-question",
    projectId: project.id,
    conversationId: metadata.id,
    type: MessageType.System,
    status: MessageStatus.Open,
    createdAt: "2026-10-30T00:00:00Z",
    awaitingResponse: true,
    responses: [],
    data: {
      type: "QUESTIONS",
      response: "1. What does Billing do?",
      uiElements: [
        {
          id: "reply",
          type: ExtendedUIFieldType.RepositoryFeatureEnrichmentReply,
          label: "Your answer",
          required: true,
          submitText: "Send",
        },
      ],
    },
  };
  const savedReply: MessageResponseDto = {
    id: "enrichment-reply",
    projectId: project.id,
    conversationId: metadata.id,
    parentMessageId: question.id,
    type: MessageType.User,
    createdAt: "2026-10-30T00:00:01Z",
    data: { reply: "It charges customers monthly." },
  };

  beforeEach(() => {
    // jsdom has no selection geometry, which the Lexical editor reads.
    Object.defineProperty(Node.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(),
    });
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(),
    });
  });

  const renderViewer = (
    owners: {
      onDirectTrigger: (message: CreateUserMessage) => Promise<void>;
      onSubmitRepositoryImportReply: () => Promise<void>;
    },
    messages: MessageResponseDto[] = [question],
  ) => {
    const view = (nextMessages: MessageResponseDto[]) => (
      <ConversationViewer
        conversation={withCanonicalMessages(
          conversationFixture(metadata, nextMessages),
        )}
        project={project}
        timelineAnimationMode="none"
        {...owners}
      />
    );
    const Providers = createTestWrapper();
    const rendered = render(view(messages), {
      wrapper: ({ children }) => (
        <Providers>
          <MemoryRouter>{children}</MemoryRouter>
        </Providers>
      ),
    });
    return {
      showMessages: (nextMessages: MessageResponseDto[]) =>
        rendered.rerender(view(nextMessages)),
    };
  };

  const replyEditor = () =>
    within(
      screen.getByTestId("repository-feature-enrichment-reply-reply"),
    ).getByRole("textbox");

  const typeAnswer = async () => {
    const input = await screen.findByTestId("smarter-textarea-input");
    await waitFor(() =>
      expect(input).toHaveAttribute("contenteditable", "true"),
    );
    // jsdom gives Lexical no caret, so typing is a no-op; write the text into
    // the mounted editor the way the editor itself would.
    const { __lexicalEditor: editor } = input as HTMLElement & {
      __lexicalEditor: LexicalEditor;
    };
    act(() => {
      editor.update(() => {
        const paragraph = $createParagraphNode();
        paragraph.append($createTextNode("It charges customers monthly."));
        $getRoot().clear().append(paragraph);
      });
    });
    await waitFor(() =>
      expect(input).toHaveTextContent("It charges customers monthly."),
    );
    return input;
  };

  it("sends the answer as an ordinary message with a non-empty userMessage, stays locked until the reply is saved, then shows it read-only", async () => {
    const sent: CreateUserMessage[] = [];
    const onDirectTrigger = vi.fn(async (message: CreateUserMessage) => {
      sent.push(message);
    });
    const onSubmitRepositoryImportReply = vi.fn().mockResolvedValue(undefined);
    const { showMessages } = renderViewer({
      onDirectTrigger,
      onSubmitRepositoryImportReply,
    });

    const input = await typeAnswer();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(onDirectTrigger).toHaveBeenCalledTimes(1));
    expect(onSubmitRepositoryImportReply).not.toHaveBeenCalled();
    expect(sent[0]).toMatchObject({
      parentMessageId: question.id,
      conversationId: metadata.id,
      data: {
        agentInput: { userMessage: "It charges customers monthly." },
      },
    });

    // Delivery succeeded, but the saved reply has not arrived yet.
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(input).toHaveAttribute("contenteditable", "false");

    showMessages([{ ...question, responses: [savedReply] }]);

    await waitFor(() =>
      expect(replyEditor()).toHaveTextContent("It charges customers monthly."),
    );
    expect(replyEditor()).toHaveAttribute("contenteditable", "false");
  });

  it("unlocks immediately when the answer is rejected", async () => {
    const onDirectTrigger = vi.fn().mockRejectedValue(new Error("rejected"));
    renderViewer({
      onDirectTrigger,
      onSubmitRepositoryImportReply: vi.fn(),
    });

    const input = await typeAnswer();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(onDirectTrigger).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(input).toHaveAttribute("contenteditable", "true"),
    );
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });

  it("unlocks immediately on a version conflict", async () => {
    const conflict: VersionConflictError = {
      error: "VERSION_CONFLICT",
      currentVersion: 2,
      expectedVersion: 1,
      latestConversation: conversationFixture(metadata, [
        question,
      ]) as VersionedConversationResponseDto,
    };
    const onDirectTrigger = vi.fn().mockRejectedValue(conflict);
    renderViewer({
      onDirectTrigger,
      onSubmitRepositoryImportReply: vi.fn(),
    });

    const input = await typeAnswer();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(onDirectTrigger).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(input).toHaveAttribute("contenteditable", "true"),
    );
  });
});

describe("proposal cards on cached older messages", () => {
  const project = {
    id: "live-project",
    organizationId: "live-org",
    name: "Live proposals",
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
  } as ProjectResponseDto;
  const metadata = (id: string): ConversationResponseDto => ({
    id,
    organizationId: project.organizationId,
    projectId: project.id,
    initiatedBy: "USER",
    status: "IN_PROGRESS",
    workflowName: "review",
    version: 1,
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
  });
  const liveExplanation = (
    requiredApprovals: number,
  ): ProposalApprovalExplanation => ({
    evidence: "LIVE",
    source: "PROJECT",
    conditions: { author: "AGENT", action: "UPDATE", change: "CONTENT_CHANGE" },
    requirement: { category: "PROJECT_REQUIRED", requiredApprovals },
    changedFields: ["content"],
    changedFieldClassification: {
      statusOnlyChange: false,
      contentChange: true,
      featureContentChange: false,
    },
    creditedProposerApprovals: 0,
    viewerEligibility: { eligibleToApprove: true },
  });
  const pendingProposal = (id: string): ProposalResponseDto => ({
    id,
    organizationId: project.organizationId,
    projectId: project.id,
    type: "SINGLE",
    action: "UPDATE",
    status: "DRAFT",
    targetEntityId: "live-doc",
    targetEntityType: "DESIGN_DOC",
    title: "Update review document",
    updates: { content: "Applied content" },
    requestorId: "agent",
    requiredApprovals: 1,
    approvalExplanation: liveExplanation(1),
    approvals: [],
    influences: [],
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
  });
  const agentMessage = (
    conversationId: string,
    id: string,
    createdAt: string,
    proposals: ProposalResponseDto[] = [],
  ): FakeMessage => ({
    id,
    conversationId,
    projectId: project.id,
    type: "SYSTEM",
    status: "completed",
    createdAt,
    awaitingResponse: false,
    data: { type: "AGENT", response: `Response ${id}` },
    proposals,
  });
  const approvalDetails = (messageId: string) =>
    within(screen.getByTestId(messageId)).getAllByTestId(
      "proposal-approval-details",
    )[0];
  /** What a rule save, a proposal.approved event or reconnect does to proposals. */
  const refreshProjectProposals = () =>
    act(async () => {
      await testQueryClient.invalidateQueries({
        queryKey: proposalKeys.project(project.organizationId, project.id),
      });
    });

  beforeEach(() => {
    readDesignDoc.mockResolvedValue({
      data: {
        data: {
          id: "live-doc",
          name: "Review document",
          content: "Original content",
          projectId: project.id,
          organizationId: project.organizationId,
        },
      },
    });
  });

  const renderViewer = (conversationId: string, accepted = vi.fn()) =>
    render(
      <MemoryRouter>
        <ConversationViewer
          conversation={metadata(conversationId)}
          project={project}
          timelineAnimationMode="none"
          animationType="minimal"
          scrollPolicy={{ mode: "disabled" }}
          onProposalsAccepted={accepted}
        />
      </MemoryRouter>,
      { wrapper: createTestWrapper() },
    );

  it("answers a request for Tests with each proposed Test to approve or reject, and nothing standing in for them", async () => {
    const conversationId = "drafted-tests-conversation";
    const testType = {
      projectId: project.id,
      status: "ACTIVE",
      definition: {
        key: "TEST",
        name: "Test",
        role: "work-item",
        sections: [{ key: "goal", title: "Goal", format: "MARKDOWN" }],
        statuses: [],
      },
    };
    initializeBrowserApiRuntime({ baseUrl: "http://localhost:3000/api/v1" });
    globalThis.mswServer.use(
      http.get("*/projects/:projectId/work-item-types", () =>
        HttpResponse.json({ data: [testType] }),
      ),
      http.get("*/projects/:projectId/work-item-type-summaries", () =>
        HttpResponse.json({ data: [testType] }),
      ),
      http.get("*/projects/:projectId/work-item-types/:key", () =>
        HttpResponse.json({ data: testType }),
      ),
    );
    const proposedTests = ["lockout-test", "unlock-test"].map(
      (id): ProposalResponseDto => ({
        ...pendingProposal(id),
        action: "CREATE",
        targetEntityType: EntityType.Task,
        targetEntityId: "00000000-0000-0000-0000-000000000000",
        title: `Proposed ${id}`,
        updates: {
          type: "TEST",
          name: `Proposed ${id}`,
          sections: [{ key: "goal", content: "Show the account locks." }],
        },
      }),
    );
    proposedTests.forEach((proposal) =>
      servedProposals.set(proposal.id, proposal),
    );
    const record: ReportDto = {
      id: "drafting-record",
      organizationId: project.organizationId,
      projectId: project.id,
      reportType: ReportType.RequirementTests,
      audience: ReportAudience.ProjectVisible,
      title: "Drafting record",
      payload: {
        reportType: "REQUIREMENT_TESTS",
        summary: "Two Tests were drafted.",
        outcome: "DRAFTED",
        testsAdded: proposedTests.map(({ id }) => ({ proposalId: id })),
        testsUpdated: [],
        requirementsWithoutTests: [],
        unreadableFeatureIds: [],
      },
      version: 1,
      schemaVersion: 1,
      createdAt: "2026-09-01T00:00:00Z",
      expiresAt: "2026-10-01T00:00:00Z",
      entities: [],
    };
    const snapshot: ReportDto = {
      ...record,
      id: "other-report",
      reportType: ReportType.Snapshot,
      title: "Other report",
      payload: {
        reportType: "SNAPSHOT",
        summary: "Another report still shows.",
      },
    };
    servedThread = [
      {
        ...agentMessage(
          conversationId,
          "drafted-reply",
          "2026-09-01T00:00:00Z",
          proposedTests,
        ),
        reports: [record, snapshot],
      },
    ];
    renderViewer(conversationId);

    const reply = within(await screen.findByTestId("drafted-reply"));
    await waitFor(() =>
      expect(reply.getAllByTestId("proposal-approve")).toHaveLength(2),
    );
    expect(reply.getAllByRole("button", { name: /reject/i })).toHaveLength(2);
    expect(
      await reply.findByText("Another report still shows."),
    ).toBeInTheDocument();
    expect(reply.queryByTestId("report-viewer-drafting-record")).toBeNull();
    expect(screen.queryByTestId("tests-card")).toBeNull();
  });

  it("shows a rule change and another viewer's approval on a message the delta read skips", async () => {
    const conversationId = "live-older-conversation";
    const proposal = pendingProposal("live-older-proposal");
    servedProposals.set(proposal.id, proposal);
    servedThread = [
      agentMessage(conversationId, "live-older", "2026-09-01T00:00:00Z", [
        proposal,
      ]),
      agentMessage(conversationId, "live-recent", "2026-09-01T00:01:00Z"),
    ];
    const accepted = vi.fn();
    renderViewer(conversationId, accepted);
    await screen.findByTestId("live-older");
    await waitFor(() =>
      expect(approvalDetails("live-older")).toHaveTextContent(
        "0 of 1 user approvals",
      ),
    );

    // A newer message arrives; the incremental read fetches only after the cursor.
    servedThread = [
      ...servedThread,
      agentMessage(conversationId, "live-newer", "2026-09-01T00:02:00Z"),
    ];
    await refreshThread();
    await screen.findByTestId("live-newer");
    expect(messageReads.at(-1)?.variables.after).toBe("live-recent");

    // The project's approval rules change; the API now requires two approvals.
    servedProposals.set(proposal.id, {
      ...proposal,
      requiredApprovals: 2,
      approvalExplanation: liveExplanation(2),
      updatedAt: "2026-09-01T00:03:00Z",
    });
    await refreshProjectProposals();
    await waitFor(() =>
      expect(approvalDetails("live-older")).toHaveTextContent(
        "0 of 2 user approvals",
      ),
    );

    // Another viewer approves it.
    servedProposals.set(proposal.id, {
      ...proposal,
      status: "APPROVED",
      approvals: [
        {
          userId: "other-user",
          type: "APPROVAL",
          reason: null,
          createdAt: "2026-09-01T00:04:00Z",
        },
      ],
      updatedAt: "2026-09-01T00:04:00Z",
    });
    await refreshProjectProposals();
    expect(
      await within(screen.getByTestId("live-older")).findByText("Updated"),
    ).toBeVisible();
    // A decision made elsewhere counts, but only a decision in this tab posts.
    expect(accepted).not.toHaveBeenCalled();
  });

  it("re-reads a just-read proposal when the tab returns or reconnects", async () => {
    const conversationId = "live-return-conversation";
    const first = pendingProposal("live-return-rejected");
    const second = pendingProposal("live-reconnect-rejected");
    servedProposals.set(first.id, first);
    servedProposals.set(second.id, second);
    servedThread = [
      agentMessage(conversationId, "returned", "2026-09-01T00:00:00Z", [first]),
      agentMessage(conversationId, "reconnected", "2026-09-01T00:01:00Z", [
        second,
      ]),
    ];
    renderViewer(conversationId);
    await screen.findByTestId("reconnected");
    await waitFor(() => {
      expect(approvalDetails("returned")).toHaveTextContent(
        "0 of 1 user approvals",
      );
      expect(approvalDetails("reconnected")).toHaveTextContent(
        "0 of 1 user approvals",
      );
    });

    // Another reviewer rejects, which pushes no event to this tab.
    const reject = (proposal: ProposalResponseDto) =>
      servedProposals.set(proposal.id, {
        ...proposal,
        status: "REJECTED",
        updatedAt: "2026-09-01T00:02:00Z",
      });
    reject(first);
    await refreshThread();
    expect(
      await within(screen.getByTestId("returned")).findByText("Rejected"),
    ).toBeVisible();

    reject(second);
    try {
      act(() => {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      });
      expect(
        await within(screen.getByTestId("reconnected")).findByText("Rejected"),
      ).toBeVisible();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("shows an agent's update on both messages that show the proposal", async () => {
    const conversationId = "live-reshown-conversation";
    const original = pendingProposal("live-reshown-proposal");
    servedProposals.set(original.id, original);
    servedThread = [
      agentMessage(conversationId, "reshown-original", "2026-09-01T00:00:00Z", [
        original,
      ]),
      agentMessage(conversationId, "reshown-reply", "2026-09-01T00:01:00Z"),
    ];
    renderViewer(conversationId);
    await screen.findByTestId("reshown-original");
    await waitFor(() =>
      expect(approvalDetails("reshown-original")).toHaveTextContent(
        "0 of 1 user approvals",
      ),
    );

    const updated = {
      ...original,
      requiredApprovals: 2,
      approvalExplanation: liveExplanation(2),
      updatedAt: "2026-09-01T00:02:00Z",
    };
    servedProposals.set(updated.id, updated);
    servedThread = [
      ...servedThread,
      agentMessage(conversationId, "reshown-final", "2026-09-01T00:02:00Z", [
        updated,
      ]),
    ];
    await refreshThread();
    await screen.findByTestId("reshown-final");

    await waitFor(() => {
      expect(approvalDetails("reshown-final")).toHaveTextContent(
        "0 of 2 user approvals",
      );
      expect(approvalDetails("reshown-original")).toHaveTextContent(
        "0 of 2 user approvals",
      );
    });
  });

  it.each(["before", "after"] as const)(
    "posts only when this viewer's vote completes the approvals, voting %s the other reviewer",
    async (order) => {
      resetProposalCache();
      const conversationId = `live-vote-${order}-conversation`;
      const proposal: ProposalResponseDto = {
        ...pendingProposal(`live-vote-${order}`),
        requiredApprovals: 2,
        approvalExplanation: liveExplanation(2),
      };
      const vote = (userId: string) => ({
        userId,
        type: "APPROVAL" as const,
        reason: null,
        createdAt: "2026-09-01T00:01:00Z",
      });
      const serve = (
        status: ProposalResponseDto["status"],
        userIds: string[],
        updatedAt: string,
      ) => {
        const served = {
          ...proposal,
          status,
          approvals: userIds.map(vote),
          updatedAt,
        };
        servedProposals.set(proposal.id, served);
        return served;
      };
      servedProposals.set(proposal.id, proposal);
      servedThread = [
        agentMessage(conversationId, "voted", "2026-09-01T00:00:00Z", [
          proposal,
        ]),
      ];
      if (order === "after") {
        serve("DRAFT", ["other-user"], "2026-09-01T00:01:00Z");
      }
      approveProposal.mockImplementationOnce(async () => ({
        data: {
          data:
            order === "before"
              ? serve("DRAFT", ["this-user"], "2026-09-01T00:02:00Z")
              : serve(
                  "APPROVED",
                  ["other-user", "this-user"],
                  "2026-09-01T00:02:00Z",
                ),
        },
      }));
      const accepted = vi.fn();
      renderViewer(conversationId, accepted);
      await screen.findByTestId("voted");
      await waitFor(() =>
        expect(approvalDetails("voted")).toHaveTextContent(
          `${order === "before" ? 0 : 1} of 2 user approvals`,
        ),
      );

      fireEvent.click(await screen.findByTestId("proposal-approve"));

      if (order === "before") {
        await waitFor(() =>
          expect(approvalDetails("voted")).toHaveTextContent(
            "1 of 2 user approvals",
          ),
        );
        expect(screen.getByTestId("proposal-approve")).toBeInTheDocument();
        expect(accepted).not.toHaveBeenCalled();
        serve("APPROVED", ["this-user", "other-user"], "2026-09-01T00:03:00Z");
        await refreshProjectProposals();
      }

      expect(
        await within(screen.getByTestId("voted")).findByText("Updated"),
      ).toBeVisible();
      expect(accepted).toHaveBeenCalledTimes(order === "before" ? 0 : 1);
    },
  );
});
