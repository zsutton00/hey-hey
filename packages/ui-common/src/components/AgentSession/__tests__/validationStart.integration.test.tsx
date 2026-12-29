import { ThemeProvider } from "@mui/material/styles";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentSessionStatus,
  AgentSessionType,
  EntityType,
  MachineExecutionReadinessState,
  ValidationLaunchContextScopeEnum,
  type AgentSessionDto,
} from "../../../api";
import { initializeBrowserApiRuntime } from "../../../clients/client";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import { useAgentSession } from "../../../data/hooks/useAgentSession";
import {
  installAgentStartPlatform,
  readyMachine,
} from "../../../test/agentStartPlatform";
import { TEST_CAPABILITY_CATALOG } from "../../../test/capabilityCatalogFixture";
import {
  resetCapabilityCatalogForTests,
  setCapabilityCatalogForTests,
} from "../capabilityCatalog";
import { StartValidationDialog } from "../StartValidationDialog";
import {
  VALIDATION_SURFACE_ID,
  writeSurfaceSelection,
} from "../surfaceSelectionMemory";
import type { ValidationTarget } from "../useValidationLauncher";
import { ValidationSession } from "../ValidationSession";

// Both read reports and messages this suite has none of; each has its own suite.
vi.mock("../../VerifyWalkthrough", () => ({
  VERIFY_CHECK_PARAM: "check",
  VerifyWalkthrough: ({
    onSendMessage,
  }: {
    onSendMessage: (text: string) => Promise<void>;
  }) => {
    const [failure, setFailure] = useState<string>();
    return (
      <>
        <button
          data-testid="ask-for-help"
          onClick={() =>
            void onSendMessage("How do I start it?").catch((error: Error) =>
              setFailure(error.message),
            )
          }
        >
          Ask
        </button>
        <span data-testid="ask-failure">{failure}</span>
      </>
    );
  },
}));
vi.mock("../AgentConversationView", () => ({
  AgentConversationView: () => <div data-testid="conversation" />,
}));

const taskId = "0b6f0c55-1111-4111-8111-000000000001";
const task: ValidationTarget = {
  scope: ValidationLaunchContextScopeEnum.Task,
  entityId: taskId,
  taskId,
};

let platform: ReturnType<typeof installAgentStartPlatform>;

beforeEach(() => {
  localStorage.clear();
  initializeBrowserApiRuntime({ baseUrl: "http://localhost:3000/api/v1" });
  setCapabilityCatalogForTests(TEST_CAPABILITY_CATALOG);
  platform = installAgentStartPlatform();
});
afterEach(() => resetCapabilityCatalogForTests());

const renderDialog = (
  props: Partial<Parameters<typeof StartValidationDialog>[0]> = {},
) => {
  const onStarted = vi.fn();
  render(
    <ThemeProvider theme={createHeyTheme("light")}>
      <StartValidationDialog
        organizationId="org"
        projectId="project"
        target={task}
        preferredMachineId={null}
        session={null}
        onStarted={onStarted}
        onClose={vi.fn()}
        {...props}
      />
    </ThemeProvider>,
  );
  return { user: userEvent.setup(), onStarted };
};

const submit = () => screen.getByTestId("start-validation-submit");

describe("starting a validation", () => {
  it.each([
    [task, { entityType: "TASK", entityId: taskId }],
    [
      {
        scope: ValidationLaunchContextScopeEnum.ParentTask,
        entityId: taskId,
        taskId,
      },
      { entityType: "TASK", entityId: taskId },
    ],
    [
      {
        scope: ValidationLaunchContextScopeEnum.PlanStage,
        entityId: taskId,
        planId: "0b6f0c55-1111-4111-8111-000000000002",
      },
      {
        entityType: "TASK",
        entityId: "0b6f0c55-1111-4111-8111-000000000002",
      },
    ],
  ])(
    "starts by itself on the only ready computer and saves what it validates (%o)",
    async (target, about) => {
      writeSurfaceSelection(VALIDATION_SURFACE_ID, {
        provider: "codex",
        model: "gpt-6-astra",
        reasoningEffort: "high",
      });
      const { onStarted } = renderDialog({ target });

      await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));

      const scope = { scope: target.scope, entityId: target.entityId };
      const config = {
        type: "VALIDATION",
        version: "v1",
        model: "gpt-6-astra",
        effort: "high",
        target: scope,
      };
      expect(platform.created).toEqual([
        expect.objectContaining({
          type: "VALIDATION",
          provider: "codex",
          config: expect.objectContaining(config),
          ...about,
        }),
      ]);
      expect(platform.created[0]).not.toHaveProperty("serviceIds");
      expect(platform.starts).toEqual([
        expect.objectContaining({
          machineId: "laptop",
          handlerPromptType: "validation_walkthrough",
          payload: {
            promptType: "validation_walkthrough",
            entity: { entityType: "TASK", entityId: target.entityId },
            ...scope,
          },
          config: expect.objectContaining(config),
        }),
      ]);
    },
  );

  it("waits for a choice when several computers are ready, offering the preferred one", async () => {
    platform.machines = [readyMachine("laptop"), readyMachine("desktop")];
    const { user, onStarted } = renderDialog({ preferredMachineId: "desktop" });

    await waitFor(() => expect(submit()).toBeEnabled());
    expect(screen.getByTestId("machine-picker")).toHaveTextContent(
      "Computer desktop",
    );
    expect(platform.created).toEqual([]);

    await user.click(submit());

    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
    expect(platform.starts).toEqual([
      expect.objectContaining({ machineId: "desktop" }),
    ]);
  });

  it("shows how to connect a computer when none is ready", async () => {
    platform.machines = [
      readyMachine("laptop", {
        executionReadiness: MachineExecutionReadinessState.Disconnected,
      }),
    ];
    renderDialog();

    expect(
      await screen.findByTestId("start-validation-connect"),
    ).toHaveTextContent("Computer laptop");
    expect(submit()).toBeDisabled();
    expect(platform.created).toEqual([]);
  });

  it("stays open with the reason when the computer does not answer, then starts once on retry", async () => {
    platform.reachable = false;
    const { user, onStarted } = renderDialog({
      sourceProposalId: "proposal-1",
    });

    expect(
      await screen.findByTestId("start-validation-error"),
    ).toHaveTextContent("not reachable");
    expect(onStarted).not.toHaveBeenCalled();

    platform.reachable = true;
    await user.click(submit());

    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
    expect(platform.created).toHaveLength(1);
    expect(platform.starts).toHaveLength(1);
    expect(platform.starts[0]!.sourceCard).toEqual({
      kind: "PROPOSAL_SESSION",
      proposalId: "proposal-1",
    });
  });
});

describe("the validation page", () => {
  const session = (overrides: Partial<AgentSessionDto>): AgentSessionDto => ({
    id: "stuck-session",
    organizationId: "org",
    projectId: "project",
    userId: "user",
    type: AgentSessionType.Validation,
    status: AgentSessionStatus.NotStarted,
    sessionDate: "2026-12-01T00:00:00Z",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    entityType: EntityType.Task,
    entityId: taskId,
    conversationId: null,
    config: null,
    ...overrides,
  });

  const Page = ({ id }: { id: string }) => {
    const { agentSession } = useAgentSession("org", "project", id);
    return agentSession ? (
      <ValidationSession
        organizationId="org"
        projectId="project"
        agentSession={agentSession}
        taskData={null}
        onFinish={vi.fn()}
      />
    ) : null;
  };
  const renderPage = (agentSession: AgentSessionDto) => {
    platform.sessions.set(agentSession.id, agentSession);
    render(
      <ThemeProvider theme={createHeyTheme("light")}>
        <MemoryRouter>
          <Page id={agentSession.id} />
        </MemoryRouter>
      </ThemeProvider>,
    );
    return userEvent.setup();
  };
  const started = session({
    id: "running-session",
    status: AgentSessionStatus.InProgress,
    conversationId: "conversation-1",
    machineId: "laptop",
    provider: "claude",
    config: {
      type: "VALIDATION",
      version: "v1",
      model: "claude-opus-5-5",
      effort: "high",
      target: { scope: "task", entityId: taskId },
    },
  });

  it("starts a session that never started, keeping the same session", async () => {
    const user = renderPage(session({}));

    expect(
      await screen.findByTestId("validation-session-not-started"),
    ).toBeInTheDocument();
    expect(platform.starts).toEqual([]);

    await user.click(screen.getByTestId("validation-session-start"));

    expect(await screen.findByTestId("conversation")).toBeInTheDocument();
    expect(platform.created).toEqual([]);
    expect(platform.updates).toEqual([
      expect.objectContaining({
        machineId: "laptop",
        provider: "claude",
        config: expect.objectContaining({
          target: { scope: "task", entityId: taskId },
        }),
      }),
    ]);
    expect(platform.starts).toEqual([
      expect.objectContaining({ agentSessionId: "stuck-session" }),
    ]);
  });

  it("opens a started session without starting it again and sends help requests to its agent", async () => {
    const user = renderPage(started);

    await user.click(await screen.findByTestId("ask-for-help"));

    await waitFor(() => expect(platform.messages).toHaveLength(1));
    expect(screen.getByTestId("ask-failure")).toBeEmptyDOMElement();
    expect(platform.messages[0]).toMatchObject({
      agentSessionId: "running-session",
      data: {
        agentInput: {
          promptType: "validation_walkthrough",
          userMessage: "How do I start it?",
        },
      },
    });
    expect(platform.starts).toEqual([]);
  });

  it("says so when a started session has no readable target", async () => {
    renderPage({ ...started, config: null });

    expect(
      await screen.findByTestId("validation-session-target-missing"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("conversation")).toBeNull();
  });
});
