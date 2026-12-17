import { ThemeProvider } from "@mui/material/styles";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  RequirementTestSetupChoice,
  type RequirementTestSetupPayload,
} from "../../../api";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import { RequirementTestSetupField } from "./RequirementTestSetupField";

vi.mock(
  "../../../data/hooks/useSubmitControllerAuthorizedQuestionAnswer",
  () => ({
    useSubmitControllerAuthorizedQuestionAnswer: () => ({ submit: vi.fn() }),
  }),
);

const conversation = vi.hoisted(() => ({ messages: [] as unknown[] }));
vi.mock("../../../data/hooks/useConversationMessages", () => ({
  useConversationMessages: () => ({ orderedData: conversation.messages }),
}));

// Captured from a completed card the CLI posts after a needs-setup answer.
const setupGuide = {
  heading: "Setting up tests",
  intro:
    "Tests are plain-language checks that run with your project's own test runner. Hey Hey needs to know which Service holds those tests.",
  steps: [
    "Pick the Service where tests will live. It can be an existing Service or a new one.",
    "Set up a test runner there that can open the app and sign in.",
    "Record that this Service tests Billing API.",
    "Run the Test again.",
  ],
  note: "Nothing has been recorded yet.",
};

const basePayload: RequirementTestSetupPayload = {
  requestId: "requirement-test-setup:7f0c8d2e-3a51-4c8b-9e7a-1d2b3c4d5e6f",
  sessionId: "provider-session",
  agentType: "codex",
  idempotencyToken: "a5d1c2b3-0e9f-4a8b-8c7d-6e5f4a3b2c1d",
  testedService: {
    id: "8d4b5c6a-1e2f-4a3b-9c8d-7e6f5a4b3c2d",
    name: "Billing API",
  },
  services: [
    { id: "8d4b5c6a-1e2f-4a3b-9c8d-7e6f5a4b3c2d", name: "Billing API" },
    { id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", name: "Browser tests" },
  ],
};

const renderCard = (payload: RequirementTestSetupPayload, messageId?: string) =>
  render(
    <ThemeProvider theme={createHeyTheme("light")}>
      <RequirementTestSetupField
        config={{
          field: payload.requestId,
          description: "Test setup",
          type: "requirement_test_setup",
          payload,
        }}
        context={{
          conversationId: "conversation-1",
          organizationId: "org-1",
          projectId: "project-1",
          agentSessionId: "session-1",
          messageId,
        }}
        isSubmitted={false}
      />
    </ThemeProvider>,
  );

describe("RequirementTestSetupField", () => {
  it("lets only the newest copy of a card be answered", () => {
    const copy = (id: string) => ({
      id,
      data: {
        uiElements: [{ type: "requirement_test_setup", payload: basePayload }],
      },
    });
    conversation.messages = [copy("first"), copy("second")];

    const { unmount } = renderCard(basePayload, "first");
    expect(
      screen.getByTestId("requirement-test-setup-superseded"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("requirement-test-setup-continue"),
    ).not.toBeInTheDocument();
    unmount();

    renderCard(basePayload, "second");
    expect(
      screen.queryByTestId("requirement-test-setup-superseded"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("requirement-test-setup-continue"),
    ).toBeInTheDocument();
    conversation.messages = [];
  });

  it("explains the setup steps after a needs-setup answer", () => {
    renderCard({
      ...basePayload,
      answer: { choice: RequirementTestSetupChoice.NeedsSetup },
      setupGuide,
    });

    const guide = screen.getByTestId("requirement-test-setup-guide");
    expect(within(guide).getByText(setupGuide.heading)).toBeInTheDocument();
    expect(within(guide).getByText(setupGuide.intro)).toBeInTheDocument();
    expect(
      within(guide)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(setupGuide.steps);
    expect(within(guide).getByText(setupGuide.note)).toBeInTheDocument();
  });

  it("shows no guide after a skip", () => {
    renderCard({
      ...basePayload,
      answer: { choice: RequirementTestSetupChoice.Skipped },
    });

    expect(screen.getByText("Skipped for now.")).toBeInTheDocument();
    expect(
      screen.queryByTestId("requirement-test-setup-guide"),
    ).not.toBeInTheDocument();
  });

  it("keeps the one-line state for a needs-setup card stored without a guide", () => {
    renderCard({
      ...basePayload,
      answer: { choice: RequirementTestSetupChoice.NeedsSetup },
    });

    expect(
      screen.getByText("Tests still need setting up."),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("requirement-test-setup-guide"),
    ).not.toBeInTheDocument();
  });
});
