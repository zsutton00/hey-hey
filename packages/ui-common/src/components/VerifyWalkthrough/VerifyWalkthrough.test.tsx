import { ThemeProvider } from "@mui/material/styles";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, expect, it, vi } from "vitest";
import { initializeBrowserApiRuntime } from "../../clients/client";
import { createHeyTheme } from "../../contexts/ThemeContext";
import { VerifyWalkthrough } from "./VerifyWalkthrough";

const ids = {
  session: "7c0f0c55-1111-4111-8111-000000000001",
  walkthrough: "7c0f0c55-1111-4111-8111-000000000002",
  progress: "7c0f0c55-1111-4111-8111-000000000003",
  testA: "7c0f0c55-1111-4111-8111-000000000010",
  testB: "7c0f0c55-1111-4111-8111-000000000011",
  testC: "7c0f0c55-1111-4111-8111-000000000012",
  feature: "7c0f0c55-1111-4111-8111-000000000020",
  reload: "7c0f0c55-1111-4111-8111-000000000021",
  rename: "7c0f0c55-1111-4111-8111-000000000022",
  user: "7c0f0c55-1111-4111-8111-000000000030",
};

const state = vi.hoisted(() => ({
  tests: new Map<string, Record<string, unknown>>(),
  open: vi.fn(),
}));

vi.mock("../../data/hooks/useWorkItem", () => ({
  useWorkItem: (_org: string, _type: string, id: string) => ({
    workItem: state.tests.get(id) ?? null,
    isLoading: false,
    error: null,
  }),
}));
vi.mock("../../contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: ids.user, email: "ana@example.com" } }),
}));
vi.mock("../AgentSession/runtime/hooks/useRunBrowserOpener", () => ({
  useRunBrowserOpener: () => ({
    localCli: { status: "local", machineId: "machine-1" },
    opening: false,
    failure: null,
    blockedReason: null,
    open: state.open,
  }),
}));
vi.mock("../../data/hooks/useFeatureDocumentContent", () => ({
  useFeatureDocumentContent: () => ({
    entries: new Map([
      [
        ids.feature,
        {
          status: "ready",
          data: {
            id: ids.feature,
            name: "Saved filters",
            sections: [
              {
                key: "requirements",
                materializedMarkdown: JSON.stringify({
                  records: [
                    [ids.reload, "Saved filters stay applied after a reload"],
                    [ids.rename, "A saved filter can be renamed"],
                  ].map(([id, statement]) => ({
                    id,
                    statement,
                    designedBy: [],
                    fulfilledBy: [],
                    contracts: [],
                  })),
                }),
              },
            ],
          },
        },
      ],
    ]),
    retry: vi.fn(),
  }),
}));
vi.mock("../shared/TestRequirementCitationsSection", () => ({
  TestRequirementCitationsSection: () => <div data-testid="proves" />,
}));
vi.mock("../shared/MarkdownRenderer", () => ({
  MarkdownRenderer: ({ children }: { children: string }) => (
    <span>{children}</span>
  ),
}));

const citations = JSON.stringify({
  citations: [
    { featureId: ids.feature, requirementId: ids.reload },
    { featureId: ids.feature, requirementId: ids.rename },
  ],
});

const leafTest = (id: string, name: string, updatedAt: string) => ({
  id,
  name,
  status: "READY",
  updatedAt,
  sections: [
    { key: "goal", materializedMarkdown: "Show a filter survives a reload." },
    { key: "assumptions", materializedMarkdown: "You're signed in." },
    {
      key: "steps",
      materializedMarkdown:
        "1. Save the filter as Urgent.\n2. Rename it to This week.\n3. Reload the page.",
    },
    {
      key: "expectedOutcome",
      materializedMarkdown: 'The filter is still called "This week".',
    },
    { key: "requirements", materializedMarkdown: citations },
  ],
});

let progress: Record<string, unknown> | null;
let created: Array<Record<string, unknown>>;
/** Progress writes the server rejects before accepting the next one. */
let progressFailures: number;
let updates: Array<Record<string, unknown>>;
/** The walkthrough the server returns; a test may swap in a variant. */
let servedWalkthrough: Record<string, unknown>;

const walkthroughReport = {
  id: ids.walkthrough,
  organizationId: "org",
  projectId: "project",
  reportType: "VALIDATION_WALKTHROUGH",
  createdAt: "2026-12-20T10:00:00.000Z",
  version: 1,
  payload: {
    reportType: "VALIDATION_WALKTHROUGH",
    summary: "Check saved filters.",
    appBaseUrl: "http://localhost:5173/",
    tests: [
      { testId: ids.testA, appUrl: "http://localhost:5173/tasks" },
      { testId: ids.testB, hasInterface: true },
      {
        testId: ids.testC,
        hasInterface: false,
        actions: [
          {
            type: "command_line",
            command: "curl -s localhost:3000/api/v1/filters",
          },
        ],
      },
    ],
    validationSteps: [
      {
        title: "Old filters were carried over",
        description: "Open a project that had filters before the change.",
        actions: [],
      },
    ],
  },
};

beforeEach(() => {
  state.open.mockReset();
  state.tests = new Map([
    [
      ids.testA,
      leafTest(
        ids.testA,
        "Save, rename and reload",
        "2026-12-20T09:00:00.000Z",
      ),
    ],
    [
      ids.testB,
      leafTest(
        ids.testB,
        "Filter bar on a small screen",
        "2026-12-20T09:00:00.000Z",
      ),
    ],
    [
      ids.testC,
      leafTest(
        ids.testC,
        "Filters API lists saved filters",
        "2026-12-20T09:00:00.000Z",
      ),
    ],
  ]);
  progress = null;
  progressFailures = 0;
  created = [];
  updates = [];
  servedWalkthrough = walkthroughReport;

  initializeBrowserApiRuntime({ baseUrl: "http://localhost:3000/api/v1" });
  globalThis.mswServer.use(
    http.get("*/organizations/org/reports", ({ request }) => {
      const reportType = new URL(request.url).searchParams.get("reportType");
      if (reportType === "VALIDATION_WALKTHROUGH") {
        return HttpResponse.json({ data: [servedWalkthrough] });
      }
      return HttpResponse.json({ data: progress ? [progress] : [] });
    }),
    http.post("*/organizations/org/reports", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.reportType === "VALIDATION_PROGRESS" && progressFailures > 0) {
        progressFailures -= 1;
        return HttpResponse.json(
          { message: "The server is busy." },
          { status: 503 },
        );
      }
      created.push(body);
      const id =
        body.reportType === "TEST_REPORT"
          ? `7c0f0c55-1111-4111-8111-0000000001${String(created.length).padStart(2, "0")}`
          : ids.progress;
      if (body.reportType === "VALIDATION_PROGRESS") {
        progress = {
          id,
          organizationId: "org",
          projectId: "project",
          reportType: "VALIDATION_PROGRESS",
          createdAt: "2026-12-20T11:00:00.000Z",
          version: 1,
          payload: body.payload,
        };
      }
      return HttpResponse.json({ data: { id } }, { status: 201 });
    }),
    http.patch("*/organizations/org/reports/:reportId", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      updates.push(body);
      progress = {
        ...progress!,
        version: Number(progress!.version) + 1,
        payload: body.payload,
      };
      return HttpResponse.json({ data: progress });
    }),
  );
});

function renderWalkthrough(focusTestId: string | null = null) {
  const onSendMessage = vi.fn(async () => undefined);
  const onFinish = vi.fn();
  const element = () => (
    <ThemeProvider theme={createHeyTheme("light")}>
      <VerifyWalkthrough
        organizationId="org"
        projectId="project"
        agentSessionId={ids.session}
        title="Saved filters"
        runId={ids.session}
        sessionMachineId="machine-1"
        onSendMessage={onSendMessage}
        onFinish={onFinish}
        focusTestId={focusTestId}
      />
    </ThemeProvider>
  );
  const { rerender } = render(element());
  return {
    user: userEvent.setup(),
    onSendMessage,
    rerender: () => rerender(element()),
  };
}

const currentCheck = () =>
  screen
    .getAllByTestId("verify-check-item")
    .find((item) => item.dataset.current === "true");

it("lists the Tests first, then the one-off checks, and opens the app at the Test's page", async () => {
  const { user } = renderWalkthrough();

  await screen.findByTestId("verify-test");
  const items = screen.getAllByTestId("verify-check-item");
  expect(items.map((item) => item.dataset.checkKey)).toEqual([
    `test:${ids.testA}`,
    `test:${ids.testB}`,
    `test:${ids.testC}`,
    "one-off:0",
  ]);
  expect(screen.getByTestId("verify-test-assumptions")).toHaveTextContent(
    "You're signed in.",
  );

  await user.click(screen.getByTestId("verify-open-app"));
  expect(state.open).toHaveBeenCalledWith("http://localhost:5173/tasks");
});

it("saves a failure as the Test's result, credited to the person, with the step, note and requirements in doubt", async () => {
  const { user } = renderWalkthrough();

  await user.click(await screen.findByTestId("verify-mark-failed"));
  const form = await screen.findByTestId("verify-failure-form");
  await user.click(within(form).getByLabelText(/2\. Rename it/));
  await user.type(
    within(form).getByTestId("verify-failure-note"),
    "It went back to its old name.",
  );
  // The step suggests the rename requirement; the person adds the reload one too.
  const options = within(form).getAllByTestId("verify-in-doubt-option");
  const reload = options.find((option) =>
    option.dataset.requirementKey?.endsWith(ids.reload),
  )!;
  expect(within(reload).getByRole("checkbox")).not.toBeChecked();
  await user.click(within(reload).getByRole("checkbox"));
  await user.click(within(form).getByTestId("verify-save-failure"));

  await waitFor(() => expect(created).toHaveLength(2));
  const [testReport, progressReport] = created;
  expect(testReport).toMatchObject({
    reportType: "TEST_REPORT",
    entities: expect.arrayContaining([
      { entityType: "TASK", entityId: ids.testA, relation: "PRIMARY" },
    ]),
    payload: {
      testId: ids.testA,
      testVersion: "2026-12-20T09:00:00.000Z",
      outcome: "FAILED",
      checkedBy: { kind: "PERSON", userId: ids.user },
      failedStep: { index: 1, note: "It went back to its old name." },
    },
  });
  expect(
    (testReport!.payload as { steps: Array<{ outcome: string }> }).steps.map(
      ({ outcome }) => outcome,
    ),
  ).toEqual(["PASSED", "FAILED", "NOT_RUN"]);
  expect(
    (testReport!.payload as { requirementsInDoubt: unknown[] })
      .requirementsInDoubt,
  ).toHaveLength(2);
  expect(progressReport).toMatchObject({
    reportType: "VALIDATION_PROGRESS",
    parentReportId: ids.walkthrough,
    payload: {
      walkthroughReportId: ids.walkthrough,
      verdicts: [
        {
          check: { kind: "TEST", testId: ids.testA },
          verdict: "FAILED",
          testReportId: expect.any(String),
        },
      ],
    },
  });
  await waitFor(() =>
    expect(currentCheck()?.dataset.checkKey).toBe(`test:${ids.testB}`),
  );
});

it("records a skip and a one-off verdict only with the walkthrough, never as a Test result", async () => {
  const { user } = renderWalkthrough(ids.testB);

  await user.click(await screen.findByTestId("verify-skip"));
  // The next check after the skipped Test is the command-only Test.
  await waitFor(() =>
    expect(currentCheck()?.dataset.checkKey).toBe(`test:${ids.testC}`),
  );
  await user.click(
    screen
      .getAllByTestId("verify-check-item")
      .find((item) => item.dataset.checkKey === "one-off:0")!,
  );
  await user.click(await screen.findByTestId("verify-mark-passed"));

  await waitFor(() => expect(updates).toHaveLength(1));
  expect(created.map(({ reportType }) => reportType)).toEqual([
    "VALIDATION_PROGRESS",
  ]);
  // Progress takes its walkthrough's retention; it never asks for its own.
  expect(created[0]).not.toHaveProperty("neverExpires");
  expect(created[0]).not.toHaveProperty("expiresAt");
  expect(updates[0]).toMatchObject({
    expectedVersion: 1,
    payload: {
      verdicts: [
        { check: { kind: "TEST", testId: ids.testB }, verdict: "SKIPPED" },
        { check: { kind: "ONE_OFF", stepIndex: 0 }, verdict: "PASSED" },
      ],
    },
  });
  const skipped = screen
    .getAllByTestId("verify-check-item")
    .find((item) => item.dataset.checkKey === `test:${ids.testB}`)!;
  expect(skipped).toHaveTextContent("Not run");
});

it("resumes at the next unchecked item with the verdicts given so far", async () => {
  progress = {
    id: ids.progress,
    organizationId: "org",
    projectId: "project",
    reportType: "VALIDATION_PROGRESS",
    createdAt: "2026-12-20T11:00:00.000Z",
    version: 3,
    payload: {
      reportType: "VALIDATION_PROGRESS",
      summary: "Verdicts given in the validation walkthrough.",
      walkthroughReportId: ids.walkthrough,
      verdicts: [
        {
          check: { kind: "TEST", testId: ids.testA },
          verdict: "PASSED",
          decidedAt: "2026-12-20T11:00:00.000Z",
        },
      ],
    },
  };
  renderWalkthrough();

  await waitFor(() =>
    expect(currentCheck()?.dataset.checkKey).toBe(`test:${ids.testB}`),
  );
  const passed = screen
    .getAllByTestId("verify-check-item")
    .find((item) => item.dataset.checkKey === `test:${ids.testA}`)!;
  expect(passed.dataset.verdict).toBe("PASSED");
});

it("opens a Run test link at its Test, and once that Test has a verdict reopening the link resumes at the next unchecked item", async () => {
  const first = renderWalkthrough(ids.testB);
  await waitFor(() =>
    expect(currentCheck()?.dataset.checkKey).toBe(`test:${ids.testB}`),
  );
  await first.user.click(await screen.findByTestId("verify-mark-passed"));
  await waitFor(() => expect(progress).not.toBeNull());
  cleanup();

  // The person reloads the same link.
  renderWalkthrough(ids.testB);

  await waitFor(() =>
    expect(currentCheck()?.dataset.checkKey).toBe(`test:${ids.testA}`),
  );
});

it("tells the person when the Test changed while open, before they give a verdict", async () => {
  const { user, rerender } = renderWalkthrough();
  await screen.findByTestId("verify-test");
  expect(screen.getByTestId("verify-mark-passed")).toBeEnabled();

  // The live Test is updated while the person has it open.
  state.tests.set(
    ids.testA,
    leafTest(ids.testA, "Save, rename and reload", "2026-12-20T12:00:00.000Z"),
  );
  rerender();

  expect(await screen.findByTestId("verify-test-changed")).toBeInTheDocument();
  expect(screen.getByTestId("verify-mark-passed")).toBeDisabled();

  await user.click(screen.getByTestId("verify-test-changed-ack"));
  expect(screen.getByTestId("verify-mark-passed")).toBeEnabled();
});

it("asks the agent for help without giving a verdict", async () => {
  const { user, onSendMessage } = renderWalkthrough();

  await user.click(await screen.findByTestId("verify-ask-help"));
  await user.type(
    screen.getByTestId("verify-help-question"),
    "Where is the filter bar?",
  );
  await user.click(screen.getByTestId("verify-help-send"));

  await waitFor(() =>
    expect(onSendMessage).toHaveBeenCalledWith(
      expect.stringContaining("Where is the filter bar?"),
    ),
  );
  expect(created).toEqual([]);
});

it("keeps a Test result that saved when recording it failed, and retries without saving it twice", async () => {
  progressFailures = 1;
  const { user } = renderWalkthrough();

  await user.click(await screen.findByTestId("verify-mark-passed"));

  const partly = await screen.findByTestId("verify-partly-saved");
  expect(partly).toHaveTextContent("saved to the Test's history");
  const testResults = () =>
    created.filter(({ reportType }) => reportType === "TEST_REPORT");
  expect(testResults()).toHaveLength(1);
  expect(progress).toBeNull();

  // Giving the same verdict again reuses the saved result.
  progressFailures = 1;
  await user.click(screen.getByTestId("verify-mark-passed"));
  await screen.findByText(/The server is busy|503/);
  expect(testResults()).toHaveLength(1);

  await user.click(screen.getByTestId("verify-retry-progress"));

  await waitFor(() =>
    expect(screen.queryByTestId("verify-partly-saved")).not.toBeInTheDocument(),
  );
  expect(testResults()).toHaveLength(1);
  const recorded = (
    progress!.payload as { verdicts: Array<Record<string, unknown>> }
  ).verdicts;
  expect(recorded).toEqual([
    expect.objectContaining({
      check: { kind: "TEST", testId: ids.testA },
      verdict: "PASSED",
      testReportId: "7c0f0c55-1111-4111-8111-000000000101",
    }),
  ]);
  await waitFor(() =>
    expect(currentCheck()?.dataset.checkKey).toBe(`test:${ids.testB}`),
  );
});

it("still retries a saved result after the person saved another Test in between", async () => {
  progressFailures = 1;
  const { user } = renderWalkthrough();
  const testResults = () =>
    created.filter(({ reportType }) => reportType === "TEST_REPORT");
  const openCheck = async (testId: string) => {
    const item = screen
      .getAllByTestId("verify-check-item")
      .find((el) => el.dataset.checkKey === `test:${testId}`)!;
    await user.click(item);
  };

  await user.click(await screen.findByTestId("verify-mark-passed"));
  await screen.findByTestId("verify-partly-saved");
  expect(testResults()).toHaveLength(1);

  await openCheck(ids.testB);
  await user.click(await screen.findByTestId("verify-mark-passed"));
  await waitFor(() => expect(testResults()).toHaveLength(2));

  await openCheck(ids.testA);
  await user.click(await screen.findByTestId("verify-retry-progress"));

  await waitFor(() =>
    expect(screen.queryByTestId("verify-partly-saved")).not.toBeInTheDocument(),
  );
  expect(testResults()).toHaveLength(2);
  const recorded = (
    progress!.payload as { verdicts: Array<Record<string, unknown>> }
  ).verdicts;
  expect(recorded.map(({ check }) => check)).toEqual(
    expect.arrayContaining([
      { kind: "TEST", testId: ids.testA },
      { kind: "TEST", testId: ids.testB },
    ]),
  );
});

it("opens the running app's base address when the Test has an interface but no known page", async () => {
  const { user } = renderWalkthrough(ids.testB);

  const open = await screen.findByTestId("verify-open-app");
  expect(open).toHaveTextContent("Open app");
  await user.click(open);
  expect(state.open).toHaveBeenCalledWith("http://localhost:5173/");
  expect(screen.queryByTestId("verify-no-interface")).not.toBeInTheDocument();
});

it("does not offer a blank tab when neither the page nor the app's address is known", async () => {
  const { appBaseUrl: _unknown, ...payload } = walkthroughReport.payload;
  servedWalkthrough = { ...walkthroughReport, payload };
  renderWalkthrough(ids.testB);

  expect(
    await screen.findByTestId("verify-app-address-unknown"),
  ).toBeInTheDocument();
  expect(screen.queryByTestId("verify-open-app")).not.toBeInTheDocument();
});

it("shows the command to run for a Test with no interface, instead of opening the app", async () => {
  renderWalkthrough(ids.testC);

  const noInterface = await screen.findByTestId("verify-no-interface");
  expect(within(noInterface).getByTestId("verify-command")).toHaveTextContent(
    "curl -s localhost:3000/api/v1/filters",
  );
  expect(screen.queryByTestId("verify-open-app")).not.toBeInTheDocument();
});
