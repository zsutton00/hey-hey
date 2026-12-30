import { ThemeProvider } from "@mui/material/styles";
import React from "react";
import { render as baseRender, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentQuestionPayload } from "../../../../api";
import { createHeyTheme } from "../../../../contexts/ThemeContext";
import { AgentQuestionField } from "../AgentQuestionField";

const submitAnswerMock = vi.hoisted(() => vi.fn());
vi.mock(
  "../../../../data/hooks/useSubmitControllerAuthorizedQuestionAnswer",
  () => ({
    useSubmitControllerAuthorizedQuestionAnswer: () => ({
      submit: submitAnswerMock,
      isPending: false,
    }),
  }),
);

const basePayload: AgentQuestionPayload = {
  responseType: "agent_question_v1",
  requestId: "question-1",
  sessionId: "provider-session-1",
  agentType: "claude",
  idempotencyToken: "idem-q1",
  questions: [
    {
      question: "Which database?",
      header: "Database",
      multiSelect: false,
      options: [
        { label: "Postgres", description: "Relational store" },
        { label: "SQLite", description: "Embedded file" },
      ],
    },
    {
      question: "Which caches?",
      header: "Caching",
      multiSelect: true,
      options: [
        { label: "Redis", description: "In-memory" },
        { label: "CDN", description: "Edge" },
      ],
    },
  ],
};

const themeWrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider theme={createHeyTheme("light")}>{children}</ThemeProvider>
);

const render = (ui: React.ReactElement) =>
  baseRender(ui, { wrapper: themeWrapper });

const renderField = (payload: AgentQuestionPayload = basePayload) =>
  render(
    <AgentQuestionField
      config={{
        field: "question-field",
        description: "Agent question",
        type: "agent_question",
        payload,
      }}
      context={{
        conversationId: "conversation-1",
        organizationId: "org-1",
        projectId: "project-1",
        agentSessionId: "session-1",
      }}
      isSubmitted={false}
    />,
  );

describe("AgentQuestionField", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("renders every question with its header, options and descriptions", () => {
    renderField();

    expect(screen.getByText("Database")).toBeInTheDocument();
    expect(screen.getByText("Which caches?")).toBeInTheDocument();
    expect(screen.getByText("Relational store")).toBeInTheDocument();
    expect(screen.getByText("Edge")).toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
  });

  it("submits one answer per question, joining multi-select labels", async () => {
    submitAnswerMock.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderField();

    const submit = screen.getByTestId("agent-question-submit-question-1");
    expect(submit).toBeDisabled();

    await user.click(screen.getByLabelText(/Postgres/));
    await user.click(screen.getByLabelText(/Redis/));
    await user.click(screen.getByLabelText(/CDN/));
    await user.click(submit);

    await waitFor(() => {
      expect(submitAnswerMock).toHaveBeenCalledTimes(1);
    });
    expect(submitAnswerMock).toHaveBeenCalledWith({
      requestId: "question-1",
      sessionId: "provider-session-1",
      agentType: "claude",
      answers: {
        "Which database?": "Postgres",
        "Which caches?": "Redis, CDN",
      },
      idempotencyToken: "idem-q1",
    });
    expect(
      await screen.findByTestId("agent-question-answered-question-1"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("agent-question-submit-question-1"),
    ).not.toBeInTheDocument();
  });

  it("accepts a free-text Other answer in place of the options", async () => {
    submitAnswerMock.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderField({ ...basePayload, questions: [basePayload.questions[0]!] });

    await user.click(screen.getByLabelText("Other"));
    await user.type(screen.getByTestId("agent-question-other-0"), "MySQL");
    await user.click(screen.getByTestId("agent-question-submit-question-1"));

    await waitFor(() => {
      expect(submitAnswerMock).toHaveBeenCalledWith(
        expect.objectContaining({ answers: { "Which database?": "MySQL" } }),
      );
    });
  });

  it("shows persisted answers read-only without a submit control", () => {
    renderField({
      ...basePayload,
      answers: { "Which database?": "SQLite", "Which caches?": "CDN" },
    });

    expect(screen.getByTestId("agent-question-answer-0")).toHaveTextContent(
      "SQLite",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("surfaces delivery errors and keeps the form submittable", async () => {
    submitAnswerMock.mockRejectedValue(
      new Error("Controller authorization denied: nope"),
    );
    const user = userEvent.setup();
    renderField({ ...basePayload, questions: [basePayload.questions[0]!] });

    await user.click(screen.getByLabelText(/SQLite/));
    await user.click(screen.getByTestId("agent-question-submit-question-1"));

    expect(
      await screen.findByTestId("agent-question-error-question-1"),
    ).toHaveTextContent("nope");
    expect(
      screen.getByTestId("agent-question-submit-question-1"),
    ).toBeEnabled();
  });

  describe("asking to run a command", () => {
    const question = "Run this Test's script outside the sandbox?";
    const approveLabel = "Run it outside the sandbox";
    const declineLabel = "Don't run it";
    const approvalPayload: AgentQuestionPayload = {
      ...basePayload,
      questions: [
        {
          question,
          header: "Sandbox",
          multiSelect: false,
          options: [
            { label: approveLabel, description: "Runs it once." },
            { label: declineLabel, description: "Nothing runs." },
          ],
        },
      ],
      commandApproval: {
        reason: "It starts another sandbox.",
        command: "pnpm test:e2e --spec login",
        folder: "/work/e2e",
        approveLabel,
        declineLabel,
      },
    };

    it("offers only the two choices beside the exact command", () => {
      renderField(approvalPayload);

      expect(screen.getByText("pnpm test:e2e --spec login")).toBeVisible();
      expect(screen.getByText("It starts another sandbox.")).toBeVisible();
      expect(
        screen.getAllByRole("button").map((button) => button.textContent),
      ).toEqual([approveLabel, declineLabel]);
      expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    });

    it.each([approveLabel, declineLabel])(
      "sends %s in one click and keeps showing it",
      async (label) => {
        submitAnswerMock.mockResolvedValue(undefined);
        renderField(approvalPayload);

        await userEvent.click(screen.getByRole("button", { name: label }));

        expect(submitAnswerMock).toHaveBeenCalledWith(
          expect.objectContaining({ answers: { [question]: label } }),
        );
        expect(await screen.findByText("You chose")).toBeVisible();
        expect(screen.getByText(label)).toBeVisible();
        expect(screen.queryByRole("button")).not.toBeInTheDocument();
      },
    );

    it("lets the person try again when sending fails", async () => {
      submitAnswerMock.mockRejectedValue(new Error("Machine unavailable"));
      renderField(approvalPayload);

      const approve = screen.getByRole("button", { name: approveLabel });
      await userEvent.click(approve);

      expect(await screen.findByText("Machine unavailable")).toBeVisible();
      expect(approve).toBeEnabled();
    });
  });
});
