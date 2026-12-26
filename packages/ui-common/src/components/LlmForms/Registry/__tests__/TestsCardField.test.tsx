import { ThemeProvider } from "@mui/material/styles";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initializeBrowserApiRuntime } from "../../../../clients/client";
import { createHeyTheme } from "../../../../contexts/ThemeContext";
import type {
  QuestionAnswerRequestDto,
  TestsCardPayload,
} from "../../../../api";
import type { ControllerAuthorizedActionVariables } from "../../../../data/hooks/useControllerAuthorizedAction";
import {
  installAgentStartPlatform,
  readyMachine,
} from "../../../../test/agentStartPlatform";
import { FIELD_REGISTRY } from "../Registry";
import { getRegistryType } from "../fieldResponseMetadata";

const ids = {
  task: "0b6f0c55-1111-4111-8111-000000000001",
  feature: "0b6f0c55-1111-4111-8111-000000000002",
  locks: "0b6f0c55-1111-4111-8111-000000000003",
  unlocks: "0b6f0c55-1111-4111-8111-000000000004",
  audit: "0b6f0c55-1111-4111-8111-000000000005",
  waitingNew: "0b6f0c55-1111-4111-8111-000000000010",
  approvedNew: "0b6f0c55-1111-4111-8111-000000000011",
  rejectedNew: "0b6f0c55-1111-4111-8111-000000000012",
  missing: "0b6f0c55-1111-4111-8111-000000000013",
  updatedProposal: "0b6f0c55-1111-4111-8111-000000000014",
  approvedTest: "0b6f0c55-1111-4111-8111-000000000020",
  updatedTest: "0b6f0c55-1111-4111-8111-000000000021",
  report: "0b6f0c55-1111-4111-8111-000000000030",
  manager: "0b6f0c55-1111-4111-8111-000000000050",
  banner: "0b6f0c55-1111-4111-8111-000000000051",
};

const citing = (...requirementIds: string[]) =>
  JSON.stringify({
    citations: requirementIds.map((requirementId) => ({
      featureId: ids.feature,
      requirementId,
    })),
  });

const hooks = vi.hoisted(() => ({
  notWanted: new Set<string>(),
  liveTests: new Map<string, unknown>(),
  newerCopy: false,
}));

vi.mock(
  "../../../../data/hooks/useControllerAuthorizedAction",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../data/hooks/useControllerAuthorizedAction")
    >()),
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
  }),
);
vi.mock("../../../../data/hooks/useAgentSession", () => ({
  useAgentSession: () => ({ agentSession: { machineId: "machine-1" } }),
}));
// GraphQL-backed reads: the live Tests, the Feature's requirements and the thread.
vi.mock("../../../../data/hooks/useProposalWorkItemTargets", () => ({
  useProposalWorkItemTargets: (_scope: unknown, testIds: string[]) =>
    Object.fromEntries(
      testIds.map((id) => {
        const item = hooks.liveTests.get(id);
        return [
          id,
          item
            ? { state: "ready", item }
            : {
                state: "unavailable",
                failure: {
                  notFound: true,
                  message: "Not found",
                  retry: vi.fn(),
                },
              },
        ];
      }),
    ),
}));
vi.mock("../../../../data/hooks/useFeatureDocumentContent", () => ({
  useFeatureDocumentContent: () => ({
    entries: new Map([
      [
        ids.feature,
        {
          status: "ready",
          data: {
            id: ids.feature,
            name: "Account Lockout",
            sections: [
              {
                key: "requirements",
                materializedMarkdown: JSON.stringify({
                  records: [
                    [ids.locks, "Five failed sign-ins lock the account."],
                    [ids.unlocks, "A locked account unlocks after 15 minutes."],
                    [ids.audit, "Every lockout is written to the audit log."],
                  ].map(([id, statement]) => ({
                    id,
                    statement,
                    designedBy: [],
                    fulfilledBy: [],
                    contracts: [],
                    ...(hooks.notWanted.has(id!)
                      ? { testsNotWanted: { recordedBy: "Ana" } }
                      : {}),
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
vi.mock("../../../../data/hooks/useConversationMessages", () => ({
  useConversationMessages: () => ({
    orderedData: hooks.newerCopy
      ? [
          {
            id: "newer-message",
            data: {
              uiElements: [
                {
                  type: "tests_card",
                  payload: { requestId: "tests-card:run" },
                },
              ],
            },
          },
        ]
      : [],
  }),
}));
vi.mock("../../../shared/VisualArtifactCard", () => ({
  MockupInlinePreview: ({ mockupId }: { mockupId: string }) => (
    <div data-testid="mockup-inline-preview" data-mockup={mockupId} />
  ),
}));
// The run itself is covered where the Test page runs it.
vi.mock("../../../TestRun/useLeafTestRun", () => ({
  useLeafTestRun: (options: {
    taskId: string;
    preferredServiceIds: readonly string[];
  }) => ({ ...options, openDialog: vi.fn(), closeDialog: vi.fn() }),
}));
vi.mock("../../../TestRun/TestRunDialog", () => ({
  TestRunDialog: ({
    taskName,
    run,
  }: {
    taskName: string;
    run: { taskId: string; preferredServiceIds: readonly string[] };
  }) => (
    <div
      data-testid="test-run-dialog"
      data-test={run.taskId}
      data-services={run.preferredServiceIds.join(",")}
    >
      {taskName}
    </div>
  ),
}));
vi.mock("../../../shared/TestRequirementCitationsSection", () => ({
  TestRequirementCitationsSection: ({ content }: { content: unknown }) => (
    <div data-testid="proves">{String(content)}</div>
  ),
}));
vi.mock("../../../shared/MarkdownRenderer", () => ({
  MarkdownRenderer: ({ children }: { children: string }) => (
    <span>{children}</span>
  ),
}));

const proposal = (
  id: string,
  overrides: Record<string, unknown>,
  sections: { key: string; content: string }[] = [],
) => ({
  id,
  organizationId: "org",
  projectId: "project",
  type: "SINGLE",
  action: "CREATE",
  status: "DRAFT",
  targetEntityId: "00000000-0000-0000-0000-000000000000",
  targetEntityType: "TASK",
  title: `Proposal ${id.slice(-2)}`,
  updates: { type: "TEST", sections },
  approvals: [],
  requestorId: "agent",
  requiredApprovals: 1,
  reviewedFuture: null,
  outOfDateStatus: "CURRENT",
  createdAt: "2026-12-20T10:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
  ...overrides,
});

const payload: TestsCardPayload = {
  requestId: "tests-card:run",
  sessionId: "provider-session",
  agentType: "claude",
  taskId: ids.task,
  reportId: ids.report,
  outcome: "DRAFTED",
  testsAdded: [
    { proposalId: ids.waitingNew },
    { proposalId: ids.approvedNew },
    { proposalId: ids.rejectedNew },
    { proposalId: ids.missing },
  ],
  testsUpdated: [{ testId: ids.updatedTest, proposalId: ids.updatedProposal }],
  requirementsWithoutTests: [
    { featureId: ids.feature, requirementId: ids.unlocks },
    { featureId: ids.feature, requirementId: ids.audit },
  ],
  unreadableFeatureIds: [],
};

let proposals: Map<string, ReturnType<typeof proposal>>;
const requests = {
  answers: [] as Omit<QuestionAnswerRequestDto, "authorization">[],
  updates: [] as { taskId: string; body: unknown }[],
};
const failingUpdates = new Set<string>();
let answersFail = false;

function cardElement(cardPayload: TestsCardPayload) {
  const Field = FIELD_REGISTRY[getRegistryType("tests_card")].Component;
  return (
    <ThemeProvider theme={createHeyTheme("light")}>
      <MemoryRouter>
        <Field
          config={{
            field: "tests",
            type: "tests_card",
            description: "Tests",
            payload: cardPayload,
          }}
          context={{
            organizationId: "org",
            projectId: "project",
            conversationId: "conversation",
            agentSessionId: "session",
            messageId: "card-message",
            interaction: {} as never,
          }}
          isSubmitted={false}
        />
      </MemoryRouter>
    </ThemeProvider>
  );
}

function renderCard(cardPayload: TestsCardPayload = payload) {
  render(cardElement(cardPayload));
  return userEvent.setup();
}

const testNamed = async (name: string) =>
  (await screen.findAllByText(new RegExp(`\\|${name}\\]`)))
    .map((link) => link.closest("[data-testid='tests-card-test']"))
    .find((row) => row !== null) as HTMLElement;

beforeEach(() => {
  hooks.notWanted.clear();
  hooks.newerCopy = false;
  failingUpdates.clear();
  answersFail = false;
  Object.values(requests).forEach((list) => list.splice(0));
  proposals = new Map([
    [
      ids.waitingNew,
      proposal(ids.waitingNew, { title: "Lockout after five failures" }, [
        {
          key: "goal",
          content: "Show that repeated failures lock the account.",
        },
        {
          key: "assumptions",
          content: "An account with a known password exists.",
        },
        { key: "requirements", content: citing(ids.locks) },
      ]),
    ],
    [
      ids.approvedNew,
      proposal(ids.approvedNew, {
        title: "Unlock after the wait",
        status: "APPROVED",
        targetEntityId: ids.approvedTest,
      }),
    ],
    [
      ids.rejectedNew,
      proposal(ids.rejectedNew, { title: "Too narrow", status: "REJECTED" }),
    ],
    [
      ids.updatedProposal,
      proposal(
        ids.updatedProposal,
        {
          title: "Locked message",
          action: "UPDATE",
          targetEntityId: ids.updatedTest,
        },
        [{ key: "goal", content: "The locked page explains the wait." }],
      ),
    ],
  ]);
  hooks.liveTests = new Map<string, unknown>([
    [
      ids.approvedTest,
      {
        id: ids.approvedTest,
        name: "Unlock after the wait",
        serviceRelations: [{ serviceId: "web" }],
        sections: [
          { key: "goal", materializedMarkdown: "Show the account unlocks." },
          { key: "requirements", materializedMarkdown: citing(ids.unlocks) },
        ],
      },
    ],
    [
      ids.updatedTest,
      {
        id: ids.updatedTest,
        name: "Locked message",
        sections: [
          { key: "goal", materializedMarkdown: "Old goal." },
          { key: "assumptions", materializedMarkdown: "A locked account." },
        ],
      },
    ],
    [ids.manager, { id: ids.manager, name: "Lockout manager", type: "mockup" }],
    [
      ids.banner,
      {
        id: ids.banner,
        name: "Lockout banner",
        type: "mockup",
        testsNotWanted: { recordedBy: "Ana" },
      },
    ],
  ]);

  initializeBrowserApiRuntime({ baseUrl: "http://localhost:3000/api/v1" });
  globalThis.mswServer.use(
    http.get(
      "*/organizations/org/projects/project/proposals/:proposalId",
      ({ params }) => {
        const found = proposals.get(String(params.proposalId));
        return found
          ? HttpResponse.json({ data: found })
          : HttpResponse.json({ message: "Not found" }, { status: 404 });
      },
    ),
    http.patch(
      "*/organizations/org/projects/project/work-items/:taskId",
      async ({ request, params }) => {
        const taskId = String(params.taskId);
        if (failingUpdates.has(taskId)) {
          return HttpResponse.json({ message: "Locked" }, { status: 503 });
        }
        requests.updates.push({ taskId, body: await request.json() });
        return HttpResponse.json({
          data: { status: "APPLIED", task: { id: taskId } },
        });
      },
    ),
    http.post(
      "*/organizations/org/projects/project/agent-sessions/session/question-answer",
      async ({ request }) => {
        if (answersFail) {
          return HttpResponse.json({ message: "Offline" }, { status: 503 });
        }
        const { authorization: _grant, ...answer } =
          (await request.json()) as QuestionAnswerRequestDto;
        requests.answers.push(answer);
        return new HttpResponse(null, { status: 204 });
      },
    ),
  );
  // Answers are sent through the computer the session runs on.
  installAgentStartPlatform().machines = [readyMachine("machine-1")];
});

/** What the card shows when work finishes: two existing Tests and three gaps. */
const listedPayload: TestsCardPayload = {
  ...payload,
  outcome: "LISTED",
  testsAdded: [],
  testsUpdated: [],
  requirementsWithTests: [
    {
      featureId: ids.feature,
      requirementId: ids.locks,
      tests: [{ testId: ids.approvedTest }, { proposalId: ids.waitingNew }],
    },
  ],
  requirementsWithoutTests: [
    {
      featureId: ids.feature,
      requirementId: ids.unlocks,
      plan: "wait 15 minutes and sign in again.",
    },
    { featureId: ids.feature, requirementId: ids.audit },
  ],
  mockupsWithoutTests: [
    {
      featureId: ids.feature,
      mockupId: ids.manager,
      plan: "open the manager and check each locked account is listed.",
    },
    { featureId: ids.feature, mockupId: ids.banner },
  ],
};

const radio = (row: HTMLElement, name: string | RegExp) =>
  within(row).getByRole("radio", { name });
const add = /^Add a Test/;
const answersSent = () => requests.answers.map(({ answers }) => answers);
const ref = (id: string) => `${ids.feature}:${id}`;

it("shows each Test with what it proves and whether it is approved, with no approval or result", async () => {
  renderCard();

  const waiting = await testNamed("Lockout after five failures");
  expect(within(waiting).getByText("New")).toBeInTheDocument();
  expect(
    within(waiting).getByText("Show that repeated failures lock the account."),
  ).toBeInTheDocument();
  expect(within(waiting).getByTestId("proves")).toHaveTextContent(ids.locks);
  expect(within(waiting).getByTestId("tests-card-decision")).toHaveTextContent(
    "Waiting for approval",
  );
  expect(within(waiting).queryByTestId("tests-card-run-test")).toBeNull();

  // An update shows what it proposes over the live Test it changes.
  const updated = await testNamed("Locked message");
  expect(
    within(updated).getByText("The locked page explains the wait."),
  ).toBeInTheDocument();
  expect(within(updated).getByText("A locked account.")).toBeInTheDocument();

  // One unreadable Test hides nothing else.
  expect(
    await screen.findByTestId("tests-card-test-unavailable"),
  ).toBeInTheDocument();
  for (const removed of [
    "tests-card-approve",
    "tests-card-reject",
    "tests-card-approve-and-run-all",
    "tests-card-result",
  ]) {
    expect(screen.queryByTestId(removed)).toBeNull();
  }
});

it("asks about each untested item in order: its Feature, what it is, then the plan", async () => {
  renderCard(listedPayload);

  await testNamed("Lockout after five failures");
  // The banner Mockup a person chose not to test is not asked about.
  const gaps = screen.getAllByTestId("tests-card-gap");
  expect(gaps.map((gap) => gap.dataset["requirement"])).toEqual(
    [ids.unlocks, ids.audit, ids.manager].map(ref),
  );
  const [unlocks, audit, manager] = gaps;
  expect(unlocks).toHaveTextContent(
    /Account Lockout.*Requirement.*unlocks after 15 minutes.*Choose one.*Add a Test: wait 15 minutes and sign in again\..*Not now.*Don't offer again/,
  );
  expect(radio(audit!, "Add a Test")).toBeEnabled();
  expect(manager).toHaveTextContent(/Mockup.*Lockout manager/);
  expect(within(manager!).getByTestId("mockup-inline-preview")).toHaveAttribute(
    "data-mockup",
    ids.manager,
  );
  for (const option of screen.getAllByRole("radio")) {
    expect(option).not.toBeChecked();
  }
  expect(screen.getByTestId("tests-card-coverage")).toHaveTextContent(
    "1 of 4 items covered",
  );
  expect(screen.getByTestId("tests-card-submit")).toBeDisabled();
});

it("sends any mix of choices in one answer, and saves only Don't offer again", async () => {
  const user = renderCard(listedPayload);
  const [unlocks, audit, manager] =
    await screen.findAllByTestId("tests-card-gap");

  await user.click(radio(unlocks!, add));
  await user.click(radio(audit!, "Don't offer again"));
  await user.click(radio(manager!, "Not now"));
  await user.type(
    screen.getByTestId("tests-card-guidance"),
    "One simple Test.",
  );
  expect(screen.getByTestId("tests-card-choice-summary")).toHaveTextContent(
    "1 to test, 1 not now, 1 won't be offered again",
  );
  await user.click(screen.getByTestId("tests-card-submit"));

  await waitFor(() =>
    expect(answersSent()).toEqual([
      {
        action: "add_tests",
        requirements: ref(ids.unlocks),
        notNowMockups: ref(ids.manager),
        guidance: "One simple Test.",
      },
    ]),
  );
  expect(requests.updates).toEqual([
    {
      taskId: ids.feature,
      body: {
        requirementOps: [
          { op: "update", targetId: ids.audit, testsNotWanted: {} },
        ],
      },
    },
  ]);
  await waitFor(() =>
    expect(
      screen
        .getAllByTestId("tests-card-gap-submitted")
        .map(({ dataset }) => dataset["submitted"]),
    ).toEqual(["asked", "not-wanted", "not-now"]),
  );
  // Nothing is left to choose, so the card stops asking.
  expect(screen.queryByText(/Choose the ones you want tested/)).toBeNull();
  expect(screen.queryByTestId("tests-card-submit")).toBeNull();
});

it("keeps a choice that failed to save, names the error, and still sends the others", async () => {
  failingUpdates.add(ids.feature);
  const user = renderCard(listedPayload);
  const [unlocks, audit, manager] =
    await screen.findAllByTestId("tests-card-gap");

  await user.click(radio(unlocks!, "Don't offer again"));
  await user.click(radio(audit!, "Not now"));
  await user.click(radio(manager!, "Don't offer again"));
  await user.click(screen.getByTestId("tests-card-submit"));

  expect(
    await within(unlocks!).findByTestId("tests-card-gap-error"),
  ).toBeInTheDocument();
  expect(radio(unlocks!, "Don't offer again")).toBeChecked();
  await waitFor(() =>
    expect(answersSent()).toEqual([
      {
        action: "not_wanted",
        mockups: ref(ids.manager),
        notNowRequirements: ref(ids.audit),
      },
    ]),
  );
  expect(requests.updates).toEqual([
    { taskId: ids.manager, body: { testsNotWanted: {} } },
  ]);
});

it("puts items off without changing them, even when every choice is Not now", async () => {
  const user = renderCard(listedPayload);
  const gaps = await screen.findAllByTestId("tests-card-gap");

  for (const gap of gaps) {
    await user.click(radio(gap, "Not now"));
  }
  await user.click(screen.getByTestId("tests-card-submit"));

  await waitFor(() =>
    expect(answersSent()).toEqual([
      {
        action: "not_now",
        notNowRequirements: [ids.unlocks, ids.audit].map(ref).join(","),
        notNowMockups: ref(ids.manager),
      },
    ]),
  );
  expect(requests.updates).toEqual([]);
  expect(
    await screen.findAllByText(/offered again when later work/),
  ).toHaveLength(3);
  // They are still untested.
  expect(screen.getByTestId("tests-card-coverage")).toHaveTextContent(
    "1 of 4 items covered",
  );
});

it("keeps the choices and guidance when the answer cannot be sent, so it can be sent again", async () => {
  answersFail = true;
  const user = renderCard(listedPayload);
  const [unlocks, audit] = await screen.findAllByTestId("tests-card-gap");

  await user.click(radio(unlocks!, add));
  await user.click(radio(audit!, "Not now"));
  await user.type(screen.getByTestId("tests-card-guidance"), "Keep it short.");
  await user.click(screen.getByTestId("tests-card-submit"));

  expect(await screen.findAllByTestId("tests-card-gap-error")).toHaveLength(2);
  expect(radio(unlocks!, add)).toBeChecked();
  expect(radio(audit!, "Not now")).toBeChecked();
  expect(screen.getByTestId("tests-card-guidance")).toHaveValue(
    "Keep it short.",
  );

  answersFail = false;
  await user.click(screen.getByTestId("tests-card-submit"));
  await waitFor(() =>
    expect(answersSent()).toEqual([
      {
        action: "add_tests",
        requirements: ref(ids.unlocks),
        notNowRequirements: ref(ids.audit),
        guidance: "Keep it short.",
      },
    ]),
  );
});

it("still shows Not now after a reload, and a card for later work offers the item again", async () => {
  const { unmount } = render(
    cardElement({
      ...listedPayload,
      notNowRequirements: [
        { featureId: ids.feature, requirementId: ids.audit },
      ],
      notNowMockups: [{ featureId: ids.feature, mockupId: ids.manager }],
    }),
  );
  const [unlocks, audit, manager] =
    await screen.findAllByTestId("tests-card-gap");
  expect(radio(unlocks!, "Not now")).not.toBeChecked();
  for (const putOff of [audit!, manager!]) {
    expect(
      within(putOff).getByTestId("tests-card-gap-submitted"),
    ).toHaveAttribute("data-submitted", "not-now");
    expect(within(putOff).queryByRole("radio")).toBeNull();
  }
  unmount();

  renderCard({
    ...listedPayload,
    reportId: "0b6f0c55-1111-4111-8111-000000000032",
  });
  for (const gap of await screen.findAllByTestId("tests-card-gap")) {
    expect(radio(gap, "Not now")).toBeEnabled();
  }
});

it("opens the Run dialog of an approved Test, preferring its own Services", async () => {
  const user = renderCard(listedPayload);
  await testNamed("Lockout after five failures");
  expect(screen.queryByTestId("test-run-dialog")).toBeNull();

  const existing = screen
    .getAllByTestId("tests-card-test")
    .find((row) => row.textContent?.includes("Show the account unlocks."));
  await user.click(within(existing!).getByTestId("tests-card-run-test"));

  const dialog = screen.getByTestId("test-run-dialog");
  expect(dialog).toHaveAttribute("data-test", ids.approvedTest);
  expect(dialog).toHaveAttribute("data-services", "web");
  expect(dialog).toHaveTextContent("Unlock after the wait");
});

it("offers an item again, with its plan, when its only Test was rejected", async () => {
  const tests = [{ proposalId: ids.rejectedNew }];
  renderCard({
    ...listedPayload,
    requirementsWithTests: [
      {
        featureId: ids.feature,
        requirementId: ids.locks,
        tests,
        plan: "fail to sign in five times.",
      },
      // A card posted before covered items kept their plan.
      { featureId: ids.feature, requirementId: ids.unlocks, tests },
    ],
    requirementsWithoutTests: [],
    mockupsWithTests: [
      {
        featureId: ids.feature,
        mockupId: ids.manager,
        tests,
        plan: "open the manager.",
      },
    ],
    mockupsWithoutTests: [],
  });

  await waitFor(() =>
    expect(screen.getAllByTestId("tests-card-gap")).toHaveLength(3),
  );
  const [locks, unlocks, manager] = screen.getAllByTestId("tests-card-gap");
  expect(locks).toHaveTextContent("Add a Test: fail to sign in five times.");
  expect(radio(unlocks!, "Add a Test")).toBeInTheDocument();
  expect(manager).toHaveTextContent("Add a Test: open the manager.");
});

it("reads a card posted before plans and Mockups, including failures it sent back", async () => {
  renderCard({
    ...payload,
    requirementsWithoutTests: [
      {
        featureId: ids.feature,
        requirementId: ids.audit,
        reason: "check_test_drafts was refused.",
      },
    ],
    failuresSentBack: [
      {
        testId: ids.approvedTest,
        testReportId: ids.report,
        state: "BEING_FIXED",
      },
    ],
  });

  const gap = await screen.findByTestId("tests-card-gap");
  expect(within(gap).getByTestId("tests-card-gap-reason")).toHaveTextContent(
    "check_test_drafts was refused.",
  );
  for (const choice of ["Add a Test", "Not now", "Don't offer again"]) {
    expect(radio(gap, choice)).toBeEnabled();
  }
  await testNamed("Unlock after the wait");
});

describe("after the chosen Tests are drafted", () => {
  const reason = "The manager has no way to list locked accounts yet.";
  /** The same card, updated in place: one Test proposed, one item missed. */
  const draftedPayload: TestsCardPayload = {
    ...listedPayload,
    outcome: "DRAFTED",
    reportId: "0b6f0c55-1111-4111-8111-000000000031",
    testsAdded: [{ proposalId: ids.waitingNew }],
    requirementsWithTests: [
      {
        featureId: ids.feature,
        requirementId: ids.locks,
        tests: [{ testId: ids.approvedTest }],
      },
      {
        featureId: ids.feature,
        requirementId: ids.unlocks,
        tests: [{ proposalId: ids.waitingNew }],
        plan: "wait 15 minutes and sign in again.",
      },
    ],
    requirementsWithoutTests: [],
    mockupsWithoutTests: [
      { featureId: ids.feature, mockupId: ids.manager, reason },
    ],
  };
  const proposedItem = async (id: string) =>
    waitFor(() => {
      const row = screen
        .getAllByTestId("tests-card-proposed-item")
        .find(({ dataset }) => dataset["requirement"] === ref(id));
      expect(row).toBeDefined();
      return row!;
    });

  it("replaces the promise of a Test with its proposal, or with why there is none", async () => {
    const user = userEvent.setup();
    const { rerender } = render(cardElement(listedPayload));
    const [unlocks, audit, manager] =
      await screen.findAllByTestId("tests-card-gap");
    await user.click(radio(unlocks!, add));
    await user.click(radio(audit!, "Not now"));
    await user.click(radio(manager!, add));
    await user.click(screen.getByTestId("tests-card-submit"));
    expect(
      await screen.findAllByTestId("tests-card-gap-submitted"),
    ).toHaveLength(3);

    const auditRef = { featureId: ids.feature, requirementId: ids.audit };
    rerender(
      cardElement({
        ...draftedPayload,
        requirementsWithoutTests: [auditRef],
        notNowRequirements: [auditRef],
      }),
    );

    const proposed = within(await proposedItem(ids.unlocks));
    expect(
      await proposed.findByTestId("tests-card-proposed-test"),
    ).toHaveTextContent(
      `@[proposal:${ids.waitingNew}|Lockout after five failures]Waiting for approval`,
    );
    const [putOff, missed] = screen.getAllByTestId("tests-card-gap") as [
      HTMLElement,
      HTMLElement,
    ];
    // The item that was put off still says so; the request for the other is answered.
    expect(screen.getByTestId("tests-card-gap-submitted")).toBe(
      within(putOff).getByTestId("tests-card-gap-submitted"),
    );
    expect(putOff).toHaveAttribute("data-requirement", ref(ids.audit));

    expect(missed).toHaveAttribute("data-requirement", ref(ids.manager));
    expect(missed).toHaveTextContent(reason);
    expect(radio(missed, add)).not.toBeChecked();

    // It can be asked for again.
    await user.click(radio(missed, add));
    await user.click(screen.getByTestId("tests-card-submit"));
    await waitFor(() =>
      expect(answersSent().at(-1)).toEqual({
        action: "add_tests",
        mockups: ref(ids.manager),
      }),
    );
  });

  it("follows each proposal's decision after a reload, without standing in for the proposal", async () => {
    renderCard({
      ...draftedPayload,
      testsAdded: [
        { proposalId: ids.waitingNew },
        { proposalId: ids.rejectedNew },
      ],
      testsUpdated: [
        { testId: ids.updatedTest, proposalId: ids.updatedProposal },
      ],
      requirementsWithTests: [
        {
          featureId: ids.feature,
          requirementId: ids.locks,
          tests: [
            { testId: ids.updatedTest },
            { proposalId: ids.updatedProposal },
          ],
        },
        {
          featureId: ids.feature,
          requirementId: ids.unlocks,
          tests: [{ proposalId: ids.waitingNew }],
        },
        {
          featureId: ids.feature,
          requirementId: ids.audit,
          tests: [{ proposalId: ids.rejectedNew }],
        },
      ],
      mockupsWithoutTests: [],
    });

    const waiting = within(await proposedItem(ids.unlocks));
    expect(
      await waiting.findByTestId("tests-card-proposed-test"),
    ).toHaveAttribute("data-decision", "waiting");

    const rejected = await screen.findByTestId("tests-card-gap");
    expect(rejected).toHaveAttribute("data-requirement", ref(ids.audit));
    expect(
      within(rejected).getByTestId("tests-card-proposed-test"),
    ).toHaveAttribute("data-decision", "rejected");
    expect(radio(rejected, add)).toBeEnabled();

    // Only the existing Test is shown in full, as it is now, and it can still be run.
    const inFull = await screen.findByTestId("tests-card-test");
    expect(inFull).toHaveTextContent("Old goal.");
    expect(within(inFull).getByTestId("tests-card-run-test")).toBeEnabled();
  });
});

it("shows an older copy as a pointer to the newest card", () => {
  hooks.newerCopy = true;
  renderCard();

  expect(screen.getByTestId("tests-card-superseded")).toBeInTheDocument();
  expect(screen.queryByTestId("tests-card")).toBeNull();
});
