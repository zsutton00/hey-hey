import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProposalAction,
  ProposalGroupMemberExecutionState,
  ProposalStatus,
  ProposalType,
  TargetEntityType,
  type ProposalGroupMemberSnapshot,
  type ProposalResponseDto,
} from "../../../api";
import { legacyStatuses } from "../../../test/fixtures/workItemStatuses";
import type { CreateTaskProposalUpdates } from "../types";

const TEST_ID = "3f0f5a0e-9a0a-4a4e-8f0e-0d9f5f3f1a01";
const PROPOSAL_ID = "7c1f5a0e-9a0a-4a4e-8f0e-0d9f5f3f1a02";
const SESSION_ID = "9d2f5a0e-9a0a-4a4e-8f0e-0d9f5f3f1a03";

const platform = vi.hoisted(() => ({
  /** The run the server has recorded on the proposal. */
  recordedRun: null as string | null,
  isTestSuite: false,
  typeSource: "CANONICAL",
  startAgentSessions: true,
  launch: vi.fn(),
}));

vi.mock("../../../clients/serviceClients", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../clients/serviceClients")>()),
  suggestionsClient: {
    getSuggestionDecision: async () => ({
      data: {
        data: platform.recordedRun
          ? {
              accepted: true,
              metadata: {
                kind: "TEST_PROPOSAL_RUN",
                agentSessionId: platform.recordedRun,
              },
            }
          : { accepted: null, metadata: null },
      },
    }),
  },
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
  useProposalWorkItemTargets: () => ({
    [TEST_ID]: {
      state: "ready",
      item: {
        id: TEST_ID,
        name: "Lock an account",
        type: "TEST",
        isTestSuite: platform.isTestSuite,
        serviceRelations: [{ serviceId: "service-1" }],
      },
    },
  }),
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
vi.mock("../../../data/hooks/useTestRunServiceNeeds", () => ({
  useTestRunServiceNeedsReader: () => async () => null,
}));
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
import { TaskCreateRenderer } from "../TaskCreateRenderer";

const approvedProposal = (
  type = "TEST",
): ProposalResponseDto & { updates: CreateTaskProposalUpdates } => ({
  id: PROPOSAL_ID,
  organizationId: "org-1",
  projectId: "project-1",
  type: ProposalType.Single,
  action: ProposalAction.Create,
  status: ProposalStatus.Approved,
  targetEntityId: TEST_ID,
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
});

const renderCard = (proposal = approvedProposal()) =>
  render(
    <MemoryRouter>
      <TaskCreateRenderer
        proposal={proposal}
        status={{ state: "applied" }}
        onApply={vi.fn()}
      />
    </MemoryRouter>,
  );

const startRun = async () => {
  const user = userEvent.setup();
  await user.click(await screen.findByTestId("test-proposal-run"));
  await user.click(await screen.findByTestId("test-run-start"));
};

beforeEach(() => {
  vi.clearAllMocks();
  platform.recordedRun = null;
  platform.isTestSuite = false;
  platform.typeSource = "CANONICAL";
  platform.startAgentSessions = true;
});

describe("running a Test from its approved proposal", () => {
  it("replaces Run with a link to the started session and keeps the content open", async () => {
    platform.launch.mockImplementation(async () => {
      platform.recordedRun = SESSION_ID;
      return { ok: true, session: { id: SESSION_ID } };
    });
    renderCard();
    await screen.findByTestId("test-proposal-run");
    expect(screen.queryByText("Created")).not.toBeInTheDocument();

    await startRun();

    const link = await screen.findByTestId("test-proposal-run-started-link");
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
      screen.queryByTestId("test-proposal-run-started-link"),
    ).not.toBeInTheDocument();
  });

  it("links to a run recorded earlier, even for someone who cannot start sessions", async () => {
    platform.recordedRun = SESSION_ID;
    platform.startAgentSessions = false;
    renderCard();

    expect(
      await screen.findByTestId("test-proposal-run-started-link"),
    ).toBeInTheDocument();
  });

  it.each([
    ["another type", () => renderCard(approvedProposal("STANDARD"))],
    [
      "a suite",
      () => {
        platform.isTestSuite = true;
        renderCard();
      },
    ],
    [
      "a project's own type that reuses the key",
      () => {
        platform.typeSource = "PROJECT_CUSTOM";
        renderCard();
      },
    ],
  ])("still shows Created for %s", async (_name, show) => {
    show();

    expect(await screen.findByText("Created")).toBeInTheDocument();
    expect(screen.queryByTestId("test-proposal-run")).not.toBeInTheDocument();
  });

  it("offers Run on an applied Test inside a proposal group", async () => {
    const member: ProposalGroupMemberSnapshot = {
      memberId: "member-1",
      memberOrder: 0,
      proposal: approvedProposal(),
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
    render(
      <MemoryRouter>
        <ProposalGroupMemberReview
          member={member}
          members={[member]}
          organizationId="org-1"
          projectId="project-1"
          onApprove={vi.fn()}
          onReject={vi.fn()}
          isDeciding={false}
          journeyFlow={false}
        />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(screen.getAllByTestId("test-proposal-run")).toHaveLength(1),
    );
  });
});
