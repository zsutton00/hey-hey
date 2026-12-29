import { ThemeProvider } from "@mui/material/styles";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import type { DiscussOpeningRequest } from "../../../contexts/types/persistentModalRequest";
import { HostedDiscussOwner } from "../../InteractionComponent/HostedDiscussOwner";
import { ConversationUncertainty } from "../ConversationUncertainty";

const mocks = vi.hoisted(() => ({
  getDecision: vi.fn(),
  launch: vi.fn(),
  openModal: vi.fn(),
}));

vi.mock("../../Conversation/Components/ConversationContext", () => ({
  useOptionalConversationContext: () => ({
    agentSessionId: "session-1",
    project: { id: "project-1", organizationId: "org-1" },
    activeConversation: { id: "conversation-1" },
    suggestionDecisions: { getDecision: mocks.getDecision },
  }),
}));
vi.mock("../../../contexts/ModalContext", () => ({
  useModal: () => ({ openModal: mocks.openModal }),
}));
vi.mock("../../../contexts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePathService: () => ({
    agentSession: ({ agentSessionId }: { agentSessionId: string }) =>
      `/sessions/${agentSessionId}`,
  }),
}));
vi.mock("../../../data/hooks/useWorkItem", () => ({
  useWorkItem: () => ({ workItem: null, isFetching: false, refetch: vi.fn() }),
}));
vi.mock("../../../data/hooks/useFetchGoalTrackedEntities", () => ({
  useFetchGoalTrackedEntities: () => vi.fn(),
}));
vi.mock("../../../data/hooks/useAgentSession", () => ({
  useAgentSession: () => ({ agentSession: null }),
}));
vi.mock("../../InteractionComponent/useEntityConversationLauncher", () => ({
  useEntityConversationLauncher: () => ({
    launch: mocks.launch,
    isLoading: false,
    error: null,
    clearError: vi.fn(),
  }),
}));
// The window's own form is covered by its tests; this only submits it.
vi.mock("../../InteractionComponent/DiscussModal", () => ({
  DiscussModal: ({ onSubmit }: { onSubmit: (input: object) => void }) => (
    <button onClick={() => onSubmit({})}>Start</button>
  ),
}));

const Harness = () => {
  const [request, setRequest] = useState<DiscussOpeningRequest | null>(null);
  mocks.openModal.mockImplementation(setRequest);

  return (
    <ThemeProvider theme={createHeyTheme("light")}>
      <MemoryRouter>
        <ConversationUncertainty
          uncertainty={{
            severity: "low",
            category: "ambiguity",
            statement: "The heading is unclear.",
          }}
          cardId="message-1"
          sourceMessageId="message-1"
          testId="card"
        />
        {request ? (
          <HostedDiscussOwner
            request={request}
            onClose={() => setRequest(null)}
          />
        ) : null}
      </MemoryRouter>
    </ThemeProvider>
  );
};

const discuss = async () => {
  const user = userEvent.setup();
  await user.click(screen.getByTestId("uncertainty-discuss-control"));
  await user.click(screen.getByRole("button", { name: "Start" }));
};

describe("Discussing an uncertainty", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("names its card in the start, so the platform can record it", async () => {
    mocks.launch.mockResolvedValue(true);
    render(<Harness />);
    await discuss();

    expect(mocks.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceCard: {
          kind: "UNCERTAINTY_SESSION",
          conversationId: "conversation-1",
          suggestionId: "uncertainty:message-1",
          sourceMessageId: "message-1",
        },
      }),
    );
  });

  it("shows Open session in place of Discuss once a start is recorded", () => {
    mocks.getDecision.mockReturnValue({
      accepted: true,
      metadata: {
        kind: "UNCERTAINTY_SESSION",
        agentSessionId: "session-new",
      },
    });
    render(<Harness />);

    expect(screen.getByTestId("uncertainty-open-session")).toHaveAttribute(
      "href",
      "/sessions/session-new",
    );
    expect(screen.queryByTestId("uncertainty-discuss-control")).toBeNull();
  });
});
