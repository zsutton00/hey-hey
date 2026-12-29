import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProposalAction,
  ProposalGroupMemberExecutionState,
  ProposalStatus,
  ProposalType,
  RelationshipValue,
  TargetEntityType,
  WorkItemChangeSetMaterializationState,
  type ProposalGroupMemberSnapshot,
  type ProposalResponseDto,
} from "../../../api";
import { legacyStatuses } from "../../../test/fixtures/workItemStatuses";
import { ModalProvider, useModal } from "../../../contexts/ModalContext";
import type { CreateTaskProposalUpdates } from "../types";

const ITEM_ID = "3f0f5a0e-9a0a-4a4e-8f0e-0d9f5f3f1a01";
const PROPOSAL_ID = "7c1f5a0e-9a0a-4a4e-8f0e-0d9f5f3f1a02";
const SESSION_ID = "9d2f5a0e-9a0a-4a4e-8f0e-0d9f5f3f1a03";

const platform = vi.hoisted(() => ({
  /** The start the server has recorded on the proposal, by decision type. */
  recorded: {} as Record<string, string>,
  recordFails: false,
  itemType: "TEST",
  isTestSuite: false,
  /** Whether the item was removed since the proposal was approved. */
  itemRemoved: false,
  typeSource: "CANONICAL",
  startAgentSessions: true,
  launch: vi.fn(),
  readItem: vi.fn(),
  createAgentSession: vi.fn(),
  updateTask: vi.fn(),
}));

vi.mock("../../../clients/serviceClients", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../clients/serviceClients")>()),
  suggestionsClient: {
    getSuggestionDecision: async ({ type }: { type: string }) => {
      if (platform.recordFails) {
        throw new Error("Record unavailable");
      }
      const agentSessionId = platform.recorded[type];
      return {
        data: {
          data: agentSessionId
            ? {
                accepted: true,
                metadata: { kind: type.toUpperCase(), agentSessionId },
              }
            : { accepted: null, metadata: null },
        },
      };
    },
  },
}));
vi.mock("../../../data/hooks/useReadItemForSessionStart", () => ({
  useReadItemForSessionStart: () => platform.readItem,
}));
vi.mock("../../../data/hooks/useCreateAgentSession", () => ({
  useCreateAgentSession: () => ({ mutate: platform.createAgentSession }),
}));
vi.mock("../../../data/hooks/useWorkItems", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../data/hooks/useWorkItems")
  >()),
  useWorkItems: () => ({ updateTask: platform.updateTask }),
}));
vi.mock("../../../contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-1" } }),
}));
vi.mock("../../ProjectAccess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../ProjectAccess")>()),
  useProjectAccess: () => ({
    isReadOnly: false,
    changeContent: true,
    takePartInApproval: true,
    startAgentSessions: platform.startAgentSessions,
  }),
}));
vi.mock("../../Selectors/TaskTreePicker", () => ({
  TaskTreePicker: () => null,
}));
vi.mock("../../TestRun/TestRunRuntimeChoice", () => ({
  TestRunRuntimeChoice: () => null,
}));
vi.mock("../../../data/hooks/useWorkItemTypes", async (importOriginal) => {
  const { withTypeReadMocks } = await import("../../../test/typeReadMocks");
  const actual =
    await importOriginal<
      typeof import("../../../data/hooks/useWorkItemTypes")
    >();
  return withTypeReadMocks(
    {
      ...actual,
      useWorkItemTypeByKey: (_org: string, _project: string, key: string) => ({
        workItemTypeDefinition: {
          key,
          name: key,
          sections: [{ key: "goal", label: "Goal" }],
          statuses: legacyStatuses([]),
        },
        workItemTypeSummary: { effectiveSource: platform.typeSource },
        isLoading: false,
        isFetched: true,
        isReady: true,
        error: null,
        refetch: vi.fn(),
      }),
    },
    actual,
  );
});
vi.mock("../../../data/hooks/useProposalWorkItemTargets", () => ({
  useProposalWorkItemTargets: (_scope: unknown, ids: string[]) =>
    Object.fromEntries(
      ids.map((id) => [
        id,
        platform.itemRemoved
          ? {
              state: "unavailable",
              failure: { notFound: true, message: "Gone", retry: vi.fn() },
            }
          : {
              state: "ready",
              item: {
                id,
                name: "Lock an account",
                type: platform.itemType,
                isTestSuite: platform.isTestSuite,
                serviceRelations: [{ serviceId: "service-1" }],
              },
            },
      ]),
    ),
}));
vi.mock("../../../data/hooks/useProposalDesignDocTargets", () => ({
  useProposalDesignDocTargets: (_org: string, ids: string[]) =>
    Object.fromEntries(
      ids.map((id) => [
        id,
        { state: "ready", item: { id, name: "Account lockout" } },
      ]),
    ),
}));
vi.mock("../../../data/hooks/useServices", () => ({
  useServices: () => ({
    services: [{ id: "service-1", name: "API" }],
    isLoading: false,
    error: null,
  }),
}));
vi.mock("../../AgentSession/runtime/coding/useMachineResolution", () => {
  const machine = {
    machineId: "machine-1",
    name: "Laptop",
    bindings: [{ serviceId: "service-1" }],
  };
  return {
    useMachineResolution: () => ({
      machines: [machine],
      executionReadyMachines: [machine],
      isReady: true,
      mode: "one",
      selectedMachine: machine,
      setSelectedMachineId: vi.fn(),
    }),
  };
});
vi.mock(
  "../../AgentSession/useRuntimeModelCatalog",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../AgentSession/useRuntimeModelCatalog")
    >()),
    useRuntimeModelCatalog: () => ({ status: "ready" }),
  }),
);
vi.mock(
  "../../AgentSession/surfaceSelectionMemory",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../AgentSession/surfaceSelectionMemory")
    >()),
    buildDefaultSurfaceSelection: () => ({
      provider: "claude_code",
      model: "model-1",
      reasoningEffort: null,
    }),
  }),
);
vi.mock("../../AgentSession/operations/useLaunchAgentSession", () => ({
  useLaunchAgentSession: () => ({
    launch: platform.launch,
    resetLaunch: vi.fn(),
  }),
}));
vi.mock("../../../data/hooks/useTestRunFreshness", () => {
  const comparison = {
    changedItems: [],
    scriptState: "CURRENT",
    revision: "1",
  };
  return {
    useTestRunFreshness: () => async () => comparison,
    useLeafTestFreshness: () => ({
      data: comparison,
      error: null,
      refetch: vi.fn(),
    }),
    useConfirmTestFreshness: () => vi.fn(),
  };
});
vi.mock("../../../data/hooks/useTestRunServiceNeeds", () => {
  const readNothing = async () => null;
  return { useTestRunServiceNeedsReader: () => readNothing };
});
vi.mock("../../../data/hooks/useReportHistory", () => ({
  useReportHistory: () => ({ reports: [], markStale: vi.fn() }),
}));
vi.mock("../../../data/hooks/useReports", () => ({
  useReports: () => ({ reports: [], isFetched: false }),
}));
vi.mock("../../../data/hooks/useAgentSessionCurrentState", () => ({
  useAgentSessionCurrentState: () => ({}),
}));

import { ProposalGroupMemberReview } from "../../ProposalGroupReview/ProposalGroupMemberReview";
import { DesignDocCreateRenderer } from "../DesignDocCreateRenderer";
import { TaskCreateRenderer } from "../TaskCreateRenderer";

type TaskProposal = ProposalResponseDto & {
  updates: CreateTaskProposalUpdates;
};

const approvedProposal = (
  type = "TEST",
  overrides: Partial<TaskProposal> = {},
): TaskProposal => ({
  id: PROPOSAL_ID,
  organizationId: "org-1",
  projectId: "project-1",
  type: ProposalType.Single,
  action: ProposalAction.Create,
  status: ProposalStatus.Approved,
  targetEntityId: ITEM_ID,
  targetEntityType: TargetEntityType.Task,
  updates: {
    type,
    name: "Lock an account",
    sections: [
      { key: "goal", content: "Five failed sign-ins lock the account." },
    ],
  },
  requestorId: "user-1",
  requiredApprovals: 1,
  approvals: [],
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  ...overrides,
});

const Location = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{pathname + search}</output>;
};
/** The window a card asked for, as the app's modal host would receive it. */
const OpenedModal = () => (
  <output data-testid="opened-modal">
    {JSON.stringify(useModal()?.currentModal ?? null)}
  </output>
);

const renderInApp = (content: React.ReactElement) =>
  render(
    <MemoryRouter>
      <ModalProvider>
        {content}
        <OpenedModal />
      </ModalProvider>
      <Location />
    </MemoryRouter>,
  );

/** An approved proposal whose item has the proposed type. */
const renderCard = (type = "TEST", overrides: Partial<TaskProposal> = {}) => {
  platform.itemType = type;
  return renderInApp(
    <TaskCreateRenderer
      proposal={approvedProposal(type, overrides)}
      status={{ state: "applied" }}
      onApply={vi.fn()}
    />,
  );
};

const startRun = async () => {
  const user = userEvent.setup();
  await user.click(await screen.findByTestId("test-proposal-run"));
  await user.click(await screen.findByTestId("test-run-start"));
};

beforeEach(() => {
  vi.clearAllMocks();
  platform.recorded = {};
  platform.recordFails = false;
  platform.isTestSuite = false;
  platform.itemRemoved = false;
  platform.typeSource = "CANONICAL";
  platform.startAgentSessions = true;
  platform.readItem.mockResolvedValue({
    type: "STANDARD",
    status: "ACTIVE",
    relatedEntities: [],
  });
  platform.createAgentSession.mockResolvedValue({ id: SESSION_ID });
  platform.updateTask.mockResolvedValue({});
});

describe("running a Test from its approved proposal", () => {
  it("replaces Run with a link to the started session and keeps the content open", async () => {
    platform.launch.mockImplementation(async () => {
      platform.recorded.test_proposal_run = SESSION_ID;
      return { ok: true, session: { id: SESSION_ID } };
    });
    renderCard();
    await screen.findByTestId("test-proposal-run");
    expect(screen.queryByText("Created")).not.toBeInTheDocument();

    await startRun();

    const link = await screen.findByTestId("proposal-started-link");
    expect(link.getAttribute("href")).toContain(SESSION_ID);
    expect(screen.queryByTestId("test-proposal-run")).not.toBeInTheDocument();
    expect(screen.getByTestId("task-proposal-section")).toBeInTheDocument();
    expect(platform.launch).toHaveBeenCalledWith(
      expect.objectContaining({ machineId: "machine-1" }),
      expect.objectContaining({
        sourceCard: { kind: "TEST_PROPOSAL_RUN", proposalId: PROPOSAL_ID },
        session: expect.objectContaining({ serviceIds: ["service-1"] }),
      }),
    );
  });

  it("keeps Run and says why when the run does not launch", async () => {
    platform.launch.mockResolvedValue({
      ok: false,
      stage: "start",
      error: "The machine refused the run.",
    });
    renderCard();

    await startRun();

    expect(
      await screen.findByText("The machine refused the run."),
    ).toBeInTheDocument();
    expect(screen.getByTestId("test-proposal-run")).toBeInTheDocument();
    expect(
      screen.queryByTestId("proposal-started-link"),
    ).not.toBeInTheDocument();
  });
});

describe("the next step on an approved proposal", () => {
  it.each([
    ["a Task", "STANDARD", "CANONICAL", "proposal-start-session"],
    ["a Bug", "BUG", "CANONICAL_OVERRIDE", "proposal-start-session"],
    [
      "a built-in Feature",
      "FEATURE",
      "CANONICAL",
      "proposal-start-conversation",
    ],
    ["a project type", "risk", "PROJECT_CUSTOM", "proposal-start-conversation"],
    [
      "a project type that reuses the Test key",
      "TEST",
      "PROJECT_CUSTOM",
      "proposal-start-conversation",
    ],
    [
      "a project type that reuses the Task key",
      "STANDARD",
      "PROJECT_CUSTOM",
      "proposal-start-conversation",
    ],
  ])("offers one start for %s", async (_name, type, source, testId) => {
    platform.typeSource = source;
    renderCard(type);

    expect(await screen.findByTestId(testId)).toBeInTheDocument();
    expect(screen.queryByText("Created")).not.toBeInTheDocument();
    expect(screen.queryByTestId("test-proposal-run")).not.toBeInTheDocument();
  });

  it.each([
    [
      "a Test suite",
      "TEST",
      () => {
        platform.isTestSuite = true;
      },
    ],
    [
      "a removed item",
      "STANDARD",
      () => {
        platform.itemRemoved = true;
      },
    ],
    [
      "someone who can't start sessions",
      "risk",
      () => {
        platform.startAgentSessions = false;
      },
    ],
  ])("still shows Created for %s", async (_name, type, arrange) => {
    arrange();
    renderCard(type);

    expect(await screen.findByText("Created")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^(Start|Run)/ }),
    ).not.toBeInTheDocument();
  });

  it.each([
    WorkItemChangeSetMaterializationState.Applying,
    WorkItemChangeSetMaterializationState.RecoverableFailure,
  ])("offers nothing while creation is %s", async (state) => {
    renderCard("STANDARD", {
      materialization: { state, attemptCount: 1, operations: [] },
    });

    expect(await screen.findByText("Created")).toBeInTheDocument();
    expect(
      screen.queryByTestId("proposal-start-session"),
    ).not.toBeInTheDocument();
  });

  it.each(["STANDARD", "risk"])(
    "links everyone to what was started from a %s, even without permission to start",
    async (type) => {
      platform.typeSource = type === "risk" ? "PROJECT_CUSTOM" : "CANONICAL";
      platform.recorded.proposal_session = SESSION_ID;
      platform.startAgentSessions = false;
      renderCard(type);

      const link = await screen.findByTestId("proposal-started-link");
      expect(link.getAttribute("href")).toContain(SESSION_ID);
    },
  );

  it("offers a retry, not a start, while the record can't be read", async () => {
    platform.recordFails = true;
    renderCard("STANDARD");

    const problem = await screen.findByTestId("proposal-next-step-unavailable");
    expect(
      screen.queryByTestId("proposal-start-session"),
    ).not.toBeInTheDocument();

    platform.recordFails = false;
    platform.recorded.proposal_session = SESSION_ID;
    await userEvent.setup().click(within(problem).getByRole("button"));

    expect(
      await screen.findByTestId("proposal-started-link"),
    ).toBeInTheDocument();
  });

  it("opens the coding-session setup with the proposal it came from", async () => {
    renderCard("STANDARD");

    await userEvent
      .setup()
      .click(await screen.findByTestId("proposal-start-session"));

    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent(
        `/projects/project-1/tasks/${ITEM_ID}/agent-sessions/${SESSION_ID}?sourceProposalId=${PROPOSAL_ID}`,
      ),
    );
    // Opening the setup starts nothing, so the card still offers the start.
    expect(screen.getByTestId("proposal-start-session")).toBeInTheDocument();
  });

  it("asks about unfinished dependencies and the backlog as they are when pressed", async () => {
    platform.readItem.mockResolvedValue({
      type: "STANDARD",
      status: "BACKLOG",
      relatedEntities: [
        {
          entityId: "dependency-1",
          entityType: "TASK",
          displayName: "Count failed sign-ins",
          relationship: RelationshipValue.DependsOn,
          status: "ACTIVE",
          taskType: "STANDARD",
        },
      ],
    });
    renderCard("STANDARD");
    const user = userEvent.setup();

    await user.click(await screen.findByTestId("proposal-start-session"));
    expect(
      await screen.findByText("Count failed sign-ins"),
    ).toBeInTheDocument();
    await user.click(
      screen.getByTestId("task-session-dependency-warning-continue-button"),
    );
    await user.click(
      await screen.findByTestId("task-session-backlog-activate-button"),
    );

    await waitFor(() =>
      expect(platform.createAgentSession).toHaveBeenCalledTimes(1),
    );
    expect(platform.updateTask).toHaveBeenCalledWith(ITEM_ID, {
      status: "ACTIVE",
    });
  });

  it("keeps the start and says why when the item can't be checked", async () => {
    platform.readItem.mockRejectedValue(new Error("Relationships timed out"));
    renderCard("STANDARD");

    await userEvent
      .setup()
      .click(await screen.findByTestId("proposal-start-session"));

    expect(
      await screen.findByTestId("proposal-start-session-error"),
    ).toHaveTextContent("Relationships timed out");
    expect(screen.getByTestId("proposal-start-session")).toBeEnabled();
    expect(platform.createAgentSession).not.toHaveBeenCalled();
  });

  it("opens Discuss about a new design doc with the proposal it came from", async () => {
    renderInApp(
      <DesignDocCreateRenderer
        proposal={{
          ...approvedProposal(),
          targetEntityType: TargetEntityType.DesignDoc,
          updates: { name: "Account lockout", sections: [] },
        }}
        status={{ state: "applied" }}
        onApply={vi.fn()}
      />,
    );

    await userEvent
      .setup()
      .click(await screen.findByTestId("proposal-start-conversation"));

    expect(
      JSON.parse(screen.getByTestId("opened-modal").textContent ?? ""),
    ).toMatchObject({
      type: "discuss",
      entityType: "DESIGN_DOC",
      entityId: ITEM_ID,
      sourceProposalId: PROPOSAL_ID,
    });
  });

  it.each([
    ["TEST", "test-proposal-run"],
    ["STANDARD", "proposal-start-session"],
  ])(
    "offers one start on an applied %s inside a proposal group",
    async (type, testId) => {
      platform.itemType = type;
      const member: ProposalGroupMemberSnapshot = {
        memberId: "member-1",
        memberOrder: 0,
        proposal: approvedProposal(type),
        approvalProgress: {
          receivedApprovals: 1,
          requiredApprovals: 1,
          approvalSatisfied: true,
        },
        executionState: ProposalGroupMemberExecutionState.Applied,
        dependencies: [],
        terminalTimestamps: {
          appliedAt: "2026-01-01T00:00:00Z",
          rejectedAt: null,
          invalidatedAt: null,
          failedAt: null,
        },
      };
      renderInApp(
        <ProposalGroupMemberReview
          member={member}
          members={[member]}
          organizationId="org-1"
          projectId="project-1"
          onApprove={vi.fn()}
          onReject={vi.fn()}
          isDeciding={false}
          journeyFlow={false}
        />,
      );

      await waitFor(() =>
        expect(screen.getAllByTestId(testId)).toHaveLength(1),
      );
    },
  );
});
