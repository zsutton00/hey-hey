import { ThemeProvider } from "@mui/material/styles";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, expect, it, vi } from "vitest";
import { initializeBrowserApiRuntime } from "../../../../clients/client";
import { createHeyTheme } from "../../../../contexts/ThemeContext";
import type {
  QuestionAnswerRequestDto,
  RequirementTestSetupPayload,
} from "../../../../api";
import type { ControllerAuthorizedActionVariables } from "../../../../data/hooks/useControllerAuthorizedAction";
import { FIELD_REGISTRY } from "../Registry";
import { getRegistryType } from "../fieldResponseMetadata";

const submit = vi.fn();
vi.mock("../../../../data/hooks/useControllerAuthorizedAction", () => ({
  useControllerAuthorizedAction: () => ({
    mutate: async ({
      submit,
    }: ControllerAuthorizedActionVariables<unknown>) => ({
      outcome: "ADMITTED",
      data: await submit({
        authorization: { kind: "bounded_grant", grantId: "grant-1" },
      }),
    }),
  }),
}));
vi.mock("../../../../data/hooks/useAgentSession", () => ({
  useAgentSession: () => ({ agentSession: { machineId: "machine-1" } }),
}));
vi.mock("../../../../data/hooks/useUserPairedMachines", () => ({
  useUserPairedMachines: () => ({ machines: [{ machineId: "machine-1" }] }),
}));

const billing = {
  id: "32a9849a-9cfd-4a91-a0e4-9dfb6910dea1",
  name: "Billing API",
};
const payload: RequirementTestSetupPayload = {
  testedService: billing,
  setupGuide: {
    heading: "What setting up involves",
    intro: "Intro.",
    steps: ["Run a Test there."],
    note: "Note.",
  },
  services: [
    billing,
    { id: "7c1cbbf6-7234-4573-a0af-544ba14b403a", name: "Browser tests" },
  ],
  agentType: "codex",
  sessionId: "provider-session",
  requestId: "setup-request",
  idempotencyToken: "setup-token",
};

function renderCard() {
  const Field =
    FIELD_REGISTRY[getRegistryType("requirement_test_setup")].Component;
  const card = (
    answer?: RequirementTestSetupPayload["answer"],
    disconnected = false,
  ) => (
    <ThemeProvider theme={createHeyTheme("light")}>
      <div style={{ width: 320 }}>
        <Field
          config={{
            field: "setup",
            type: "requirement_test_setup",
            description: "Test setup",
            payload: { ...payload, answer },
          }}
          context={{
            organizationId: "org",
            projectId: "project",
            conversationId: "conversation",
            agentSessionId: "session",
          }}
          disabled={disconnected}
          isSubmitted={disconnected}
        />
      </div>
    </ThemeProvider>
  );
  const { rerender } = render(card());
  return {
    user: userEvent.setup(),
    setDisconnected: (disconnected: boolean) =>
      rerender(card(undefined, disconnected)),
    confirm: (answer: NonNullable<RequirementTestSetupPayload["answer"]>) =>
      rerender(card(answer)),
  };
}

beforeEach(() => {
  submit
    .mockReset()
    .mockImplementation(() => new HttpResponse(null, { status: 204 }));
  initializeBrowserApiRuntime({ baseUrl: "http://localhost:3000/api/v1" });
  globalThis.mswServer.use(
    http.post(
      "*/organizations/org/projects/project/agent-sessions/session/question-answer",
      async ({ request }) => {
        const { authorization, ...answer } =
          (await request.json()) as QuestionAnswerRequestDto;
        expect(authorization).toMatchObject({ kind: "bounded_grant" });
        return submit(answer);
      },
    ),
  );
});

it("keeps a self-testing answer available through a lost delivery until the Run confirms a retry", async () => {
  const { user, setDisconnected, confirm } = renderCard();
  const next = screen.getByRole("button", { name: "Continue" });
  expect(screen.getByRole("radiogroup")).toHaveAccessibleName(
    "Where do tests for Billing API live?",
  );
  expect(next).toBeDisabled();
  expect(screen.queryByRole("combobox")).toBeNull();

  await user.click(screen.getByRole("radio", { name: /Tests already exist/ }));
  await user.click(
    screen.getByRole("combobox", { name: "Service that owns the tests" }),
  );
  await user.click(
    screen.getByRole("option", { name: "Billing API (same Service)" }),
  );
  expect(next).toBeDisabled();
  await user.type(
    screen.getByRole("textbox", { name: "How do the tests run?" }),
    "Run pnpm test.",
  );
  expect(next).toHaveTextContent("Run it there");
  await user.click(next);

  expect(await screen.findByRole("status")).toHaveTextContent(
    "Waiting for the session",
  );
  const answers = {
    choice: "existing",
    testingServiceId: billing.id,
    description: "Run pnpm test.",
  } as const;
  expect(submit).toHaveBeenCalledWith({
    agentType: "codex",
    sessionId: "provider-session",
    requestId: "setup-request",
    idempotencyToken: "setup-token",
    answers,
  });

  // The HTTP request completed, but nothing reached the Run before the socket left.
  setDisconnected(true);
  expect(screen.getByRole("button", { name: "Retry answer" })).toBeDisabled();
  expect(
    screen.getByRole("textbox", { name: "How do the tests run?" }),
  ).toHaveValue(answers.description);
  setDisconnected(false);
  await user.click(screen.getByRole("button", { name: "Retry answer" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Retry answer" })).toBeEnabled(),
  );
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit).toHaveBeenNthCalledWith(2, submit.mock.calls[0]?.[0]);
  confirm(answers);
  expect(screen.queryByRole("button", { name: "Retry answer" })).toBeNull();
  expect(screen.getByText(answers.description)).toBeInTheDocument();
});

it.each(["needs_setup", "skipped"] as const)(
  "sends %s without setup details",
  async (choice) => {
    const { user, confirm } = renderCard();
    if (choice === "needs_setup") {
      await user.click(
        screen.getByRole("radio", { name: /Tests still need setting up/ }),
      );
      expect(screen.getByRole("listitem")).toHaveTextContent("Run a Test");
      await user.click(
        screen.getByRole("button", { name: "Help me set it up" }),
      );
    } else {
      await user.click(screen.getByRole("button", { name: "Skip for now" }));
    }
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Waiting for the session",
    );
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ answers: { choice } }),
    );
    if (choice === "skipped") {
      await user.click(screen.getByRole("button", { name: "Retry skip" }));
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Retry skip" }),
        ).toBeEnabled(),
      );
      expect(submit).toHaveBeenCalledTimes(2);
      expect(submit).toHaveBeenNthCalledWith(2, submit.mock.calls[0]?.[0]);
    }
    confirm({ choice });
    expect(screen.queryByRole("status")).toBeNull();
  },
);

it.each([
  {
    status: 403,
    code: "AUTHORIZATION_REQUIRED",
    message: "Authorize the answer again and retry.",
  },
  {
    status: 503,
    code: "NO_RECIPIENT",
    message: "The session’s machine is unavailable. Reconnect and try again.",
  },
])(
  "keeps the Service choice and lets the person retry after $code",
  async ({ status, code, message }) => {
    let finishRequest!: (response: HttpResponse) => void;
    submit.mockImplementationOnce(
      () =>
        new Promise<HttpResponse>((resolve) => {
          finishRequest = resolve;
        }),
    );
    const { user } = renderCard();
    const existing = screen.getByRole("radio", { name: /Tests already exist/ });
    await user.click(existing);
    const service = screen.getByRole("combobox", {
      name: "Service that owns the tests",
    });
    await user.click(service);
    await user.click(
      screen.getByRole("option", { name: "Billing API (same Service)" }),
    );
    const description = screen.getByRole("textbox", {
      name: "How do the tests run?",
    });
    await user.type(description, "Run pnpm test.");
    const next = screen.getByRole("button", { name: "Run it there" });
    const skip = screen.getByRole("button", { name: "Skip for now" });
    await user.click(next);
    expect(skip).toBeDisabled();

    finishRequest(HttpResponse.json({ code, message }, { status }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText("Answer sent.")).toBeNull();
    expect(skip).toBeEnabled();
    expect(next).toBeEnabled();
    expect(existing).toBeChecked();
    expect(service).toHaveTextContent("Billing API");
    expect(description).toHaveValue("Run pnpm test.");
    await user.click(next);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Waiting for the session",
    );
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenNthCalledWith(2, submit.mock.calls[0]?.[0]);
  },
);

it("shows a proven run with its command and outcome, and offers to keep fixing a blocked one", async () => {
  const Field =
    FIELD_REGISTRY[getRegistryType("requirement_test_setup")].Component;
  const card = (changes: Partial<RequirementTestSetupPayload>) => (
    <ThemeProvider theme={createHeyTheme("light")}>
      <Field
        config={{
          field: "setup",
          type: "requirement_test_setup",
          description: "Test setup",
          payload: { ...payload, lead: "Nothing is recorded.", ...changes },
        }}
        context={{
          organizationId: "org",
          projectId: "project",
          conversationId: "conversation",
          agentSessionId: "session",
        }}
        isSubmitted={false}
      />
    </ThemeProvider>
  );
  const user = userEvent.setup();
  const run = { testName: "Invoices", testingServiceId: billing.id };
  const { rerender } = render(
    card({
      idempotencyToken: "asked-again",
      run: {
        ...run,
        outcome: "SETUP_NEEDED",
        detail: "Automatic sign-in failed.",
      },
    }),
  );
  expect(screen.getByText("Automatic sign-in failed.")).toBeInTheDocument();
  await user.click(
    screen.getByRole("button", { name: "Keep fixing it with me" }),
  );
  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyToken: "asked-again",
        answers: { choice: "needs_setup" },
      }),
    ),
  );

  // Something other than setup blocks the run: the card gives the person's step.
  rerender(
    card({
      idempotencyToken: "asked-for-a-step",
      run: {
        ...run,
        outcome: "NOT_RUN",
        detail: "The tests can't sign in.",
        step: "Run pnpm auth:refresh, then tell me what it says.",
      },
    }),
  );
  expect(screen.getByText("The tests can't sign in.")).toBeInTheDocument();
  expect(
    screen.getByText("Run pnpm auth:refresh, then tell me what it says."),
  ).toBeInTheDocument();
  expect(screen.queryByText(/Setup needed/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Stop for now" }));
  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyToken: "asked-for-a-step",
        answers: { choice: "skipped" },
      }),
    ),
  );
  rerender(
    card({
      answer: { choice: "skipped" },
      run: { ...run, outcome: "NOT_RUN" },
    }),
  );
  expect(screen.getByText(/^Stopped for now/)).toBeInTheDocument();

  rerender(
    card({
      answer: { choice: "needs_setup" },
      run: { ...run, outcome: "FAILED", command: "pnpm cy:run" },
      proposalId: "8d9cd25f-b667-4ca9-996d-83b611133822",
    }),
  );
  expect(screen.getByText("pnpm cy:run")).toBeInTheDocument();
  expect(screen.getByText("failed")).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
});

it("retries a setup that couldn't be recorded without running the Test again, then shows it recorded", async () => {
  const Field =
    FIELD_REGISTRY[getRegistryType("requirement_test_setup")].Component;
  const browserTests = payload.services[1]!;
  const proven = {
    lead: "Nothing is recorded.",
    answer: { choice: "needs_setup" as const },
    run: {
      testName: "Invoices",
      outcome: "FAILED" as const,
      testingServiceId: browserTests.id,
      command: "pnpm cy:run",
    },
  };
  const card = (changes: Partial<RequirementTestSetupPayload>) => (
    <ThemeProvider theme={createHeyTheme("light")}>
      <div style={{ width: 320 }}>
        <Field
          config={{
            field: "setup",
            type: "requirement_test_setup",
            description: "Test setup",
            payload: { ...payload, ...proven, ...changes },
          }}
          context={{
            organizationId: "org",
            projectId: "project",
            conversationId: "conversation",
            agentSessionId: "session",
          }}
          isSubmitted={false}
        />
      </div>
    </ThemeProvider>
  );
  const user = userEvent.setup();
  const { rerender } = render(
    card({
      idempotencyToken: "record-failed",
      recording: {
        state: "FAILED",
        code: "PLATFORM_UNAVAILABLE",
        detail: "the platform was unavailable",
      },
    }),
  );

  expect(
    screen.getByText(
      "Hey Hey didn’t save it: the platform was unavailable (PLATFORM_UNAVAILABLE)",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByTestId("requirement-test-setup-stop-record"),
  ).toBeEnabled();
  await user.click(screen.getByTestId("requirement-test-setup-retry-record"));

  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyToken: "record-failed",
        answers: { action: "retry_record" },
      }),
    ),
  );
  expect(
    await screen.findByTestId("requirement-test-setup-recording-pending"),
  ).toBeInTheDocument();

  rerender(card({ recording: { state: "RECORDED" } }));
  expect(
    screen.getByText(
      `Recorded: ${browserTests.name} tests ${billing.name}. Later Tests for ${billing.name} run there.`,
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
});
