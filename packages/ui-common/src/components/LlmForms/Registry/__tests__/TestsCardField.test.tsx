import { ThemeProvider } from "@mui/material/styles";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initializeBrowserApiRuntime } from "../../../../clients/client";
import { createHeyTheme } from "../../../../contexts/ThemeContext";
import type {
  QuestionAnswerRequestDto,
  TestsCardPayload,
} from "../../../../api";
import type { ControllerAuthorizedActionVariables } from "../../../../data/hooks/useControllerAuthorizedAction";
import { WebPathService } from "../../../../services/webPathService";
import {
  installAgentStartPlatform,
  readyMachine,
} from "../../../../test/agentStartPlatform";
import { TEST_CAPABILITY_CATALOG } from "../../../../test/capabilityCatalogFixture";
import { setCapabilityCatalogForTests } from "../../../AgentSession/capabilityCatalog";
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
let platform: ReturnType<typeof installAgentStartPlatform>;
const requests = {
  approvals: [] as string[],
  rejections: [] as string[],
  answers: [] as Omit<QuestionAnswerRequestDto, "authorization">[],
  requirementUpdates: [] as unknown[],
};
const failingApprovals = new Set<string>();
/** Latest result per Test, newest first; a Test not named here has none. */
let latestResults: Map<string, object>;
const failingReports = new Set<string>();

function Location() {
  const navigate = useNavigate();
  return (
    <div>
      <div data-testid="location">{useLocation().pathname}</div>
      <div data-testid="location-search">{useLocation().search}</div>
      <button data-testid="go-back" onClick={() => void navigate(-1)}>
        Back
      </button>
    </div>
  );
}

function renderCard(cardPayload: TestsCardPayload = payload) {
  const Field = FIELD_REGISTRY[getRegistryType("tests_card")].Component;
  render(
    <ThemeProvider theme={createHeyTheme("light")}>
      <MemoryRouter initialEntries={["/conversation"]}>
        <Routes>
          <Route
            path="/conversation"
            element={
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
            }
          />
          <Route path="*" element={<Location />} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
  return userEvent.setup();
}

const testNamed = async (name: string) =>
  (await screen.findAllByText(new RegExp(`\\|${name}\\]`)))
    .map((link) => link.closest("[data-testid='tests-card-test']"))
    .find((row) => row !== null) as HTMLElement;

beforeEach(() => {
  hooks.notWanted.clear();
  hooks.newerCopy = false;
  failingApprovals.clear();
  failingReports.clear();
  latestResults = new Map([
    [
      ids.approvedTest,
      {
        id: "report-1",
        createdAt: "2026-12-20T12:00:00.000Z",
        payload: { reportType: "TEST_REPORT", outcome: "PASSED" },
      },
    ],
  ]);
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
      "*/organizations/org/projects/project/proposals/:proposalId",
      ({ params }) => {
        const id = String(params.proposalId);
        if (failingApprovals.has(id)) {
          return HttpResponse.json({ message: "Out of date" }, { status: 409 });
        }
        requests.approvals.push(id);
        const pending = proposals.get(id)!;
        // Approving a new Test creates it; the proposal then targets it.
        const testId =
          pending.action === "CREATE"
            ? `${id.slice(0, -2)}99`
            : pending.targetEntityId;
        if (pending.action === "CREATE") {
          hooks.liveTests.set(testId, {
            id: testId,
            name: pending.title,
            sections: pending.updates.sections.map(({ key, content }) => ({
              key,
              materializedMarkdown: content,
            })),
          });
        }
        const approved = {
          ...pending,
          status: "APPROVED",
          targetEntityId: testId,
        };
        proposals.set(id, approved);
        return HttpResponse.json({ data: approved });
      },
    ),
    http.post(
      "*/organizations/org/projects/project/proposals/:proposalId/reject",
      ({ params }) => {
        const id = String(params.proposalId);
        requests.rejections.push(id);
        const rejected = { ...proposals.get(id)!, status: "REJECTED" };
        proposals.set(id, rejected);
        return HttpResponse.json({ data: { proposal: rejected } });
      },
    ),
    http.get("*/organizations/org/reports", ({ request }) => {
      const entityId = new URL(request.url).searchParams.get("entityId");
      if (entityId && failingReports.has(entityId)) {
        return HttpResponse.json(
          { message: "Reports are down" },
          { status: 503 },
        );
      }
      const latest = entityId ? latestResults.get(entityId) : undefined;
      return HttpResponse.json({ data: latest ? [latest] : [] });
    }),
    http.patch(
      "*/organizations/org/projects/project/work-items/:taskId",
      async ({ request }) => {
        requests.requirementUpdates.push(await request.json());
        return HttpResponse.json({
          data: { status: "APPLIED", task: { id: ids.feature } },
        });
      },
    ),
    http.post(
      "*/organizations/org/projects/project/agent-sessions/session/question-answer",
      async ({ request }) => {
        const { authorization: _grant, ...answer } =
          (await request.json()) as QuestionAnswerRequestDto;
        requests.answers.push(answer);
        return new HttpResponse(null, { status: 204 });
      },
    ),
  );
  platform = installAgentStartPlatform();
  platform.machines = [readyMachine("machine-1")];
  setCapabilityCatalogForTests(TEST_CAPABILITY_CATALOG);
});

it("shows each Test with what it proves, its decision and its latest result", async () => {
  renderCard();

  const waiting = await testNamed("Lockout after five failures");
  expect(within(waiting).getByText("New")).toBeInTheDocument();
  expect(
    within(waiting).getByText("Show that repeated failures lock the account."),
  ).toBeInTheDocument();
  expect(
    within(waiting).getByText("An account with a known password exists."),
  ).toBeInTheDocument();
  expect(within(waiting).getByTestId("proves")).toHaveTextContent(ids.locks);
  expect(within(waiting).queryByTestId("tests-card-result")).toBeNull();

  const approved = await testNamed("Unlock after the wait");
  expect(within(approved).getByTestId("tests-card-decision")).toHaveTextContent(
    "Approved",
  );
  await waitFor(() =>
    expect(within(approved).getByTestId("tests-card-result")).toHaveTextContent(
      "Passed",
    ),
  );

  // An update shows what it proposes over the live Test it changes.
  const updated = await testNamed("Locked message");
  expect(within(updated).getByText("Updated")).toBeInTheDocument();
  expect(
    within(updated).getByText("The locked page explains the wait."),
  ).toBeInTheDocument();
  expect(within(updated).getByText("A locked account.")).toBeInTheDocument();

  // A decision made elsewhere shows here, and one unreadable Test hides nothing else.
  expect(
    within(await testNamed("Too narrow")).getByTestId("tests-card-decision"),
  ).toHaveTextContent("Rejected");
  expect(
    await screen.findByTestId("tests-card-test-unavailable"),
  ).toBeInTheDocument();

  const gaps = screen.getAllByTestId("tests-card-gap");
  expect(gaps.map((gap) => gap.textContent)).toEqual([
    expect.stringContaining("A locked account unlocks after 15 minutes."),
    expect.stringContaining("Every lockout is written to the audit log."),
  ]);
  // The approved Test covers the first gap's requirement; the waiting one covers another.
  expect(screen.getByTestId("tests-card-coverage")).toHaveTextContent(
    "2 of 4 requirements covered",
  );
});

it("shows an approved Test that has never run as Not run", async () => {
  const neverRun = "0b6f0c55-1111-4111-8111-000000000022";
  proposals.set(ids.approvedNew, {
    ...proposals.get(ids.approvedNew)!,
    targetEntityId: neverRun,
  });
  hooks.liveTests.set(neverRun, {
    id: neverRun,
    name: "Never run",
    sections: [],
  });
  renderCard();

  const approved = await testNamed("Never run");
  await waitFor(() =>
    expect(within(approved).getByTestId("tests-card-result")).toHaveTextContent(
      "Not run",
    ),
  );
});

it("names a result that could not be loaded on its own row, without calling it Not run", async () => {
  const neverRun = "0b6f0c55-1111-4111-8111-000000000022";
  proposals.set(ids.waitingNew, {
    ...proposals.get(ids.waitingNew)!,
    title: "Never run",
    status: "APPROVED",
    targetEntityId: neverRun,
  });
  hooks.liveTests.set(neverRun, {
    id: neverRun,
    name: "Never run",
    sections: [],
  });
  proposals.set(ids.updatedProposal, {
    ...proposals.get(ids.updatedProposal)!,
    status: "APPROVED",
  });
  failingReports.add(ids.updatedTest);
  renderCard();

  const unreadable = await testNamed("Locked message");
  await waitFor(() =>
    expect(
      within(unreadable).getByTestId("tests-card-result-unavailable"),
    ).toBeInTheDocument(),
  );
  expect(within(unreadable).queryByTestId("tests-card-result")).toBeNull();

  // The other rows keep their own results: one passed, one that has never run.
  const passed = await testNamed("Unlock after the wait");
  await waitFor(() =>
    expect(within(passed).getByTestId("tests-card-result")).toHaveTextContent(
      "Passed",
    ),
  );
  const neverRunRow = await testNamed("Never run");
  await waitFor(() =>
    expect(
      within(neverRunRow).getByTestId("tests-card-result"),
    ).toHaveTextContent("Not run"),
  );
});

it("approves or rejects one Test through the proposal", async () => {
  const user = renderCard();

  const waiting = await testNamed("Lockout after five failures");
  await user.click(within(waiting).getByTestId("tests-card-approve"));

  await waitFor(() =>
    expect(
      within(waiting).getByTestId("tests-card-decision"),
    ).toHaveTextContent("Approved"),
  );
  expect(requests.approvals).toEqual([ids.waitingNew]);

  const updated = await testNamed("Locked message");
  await user.click(within(updated).getByTestId("tests-card-reject"));
  await waitFor(() =>
    expect(requests.rejections).toEqual([ids.updatedProposal]),
  );
});

it("approves every waiting Test, names one that fails, and opens the walkthrough", async () => {
  failingApprovals.add(ids.updatedProposal);
  const user = renderCard();
  await testNamed("Lockout after five failures");

  await user.click(screen.getByTestId("tests-card-approve-and-run-all"));

  expect(await screen.findByTestId("location")).toHaveTextContent(
    WebPathService.agentSession({
      projectId: "project",
      agentSessionId: "started-session-1",
    }),
  );
  expect(requests.approvals).toEqual([ids.waitingNew]);
  expect(platform.starts).toEqual([
    expect.objectContaining({
      agentSessionId: "started-session-1",
      machineId: "machine-1",
      handlerPromptType: "validation_walkthrough",
      payload: expect.objectContaining({ scope: "task", entityId: ids.task }),
    }),
  ]);
});

it("runs one approved Test by opening the walkthrough at that Test", async () => {
  const user = renderCard();
  const approved = await testNamed("Unlock after the wait");

  await user.click(within(approved).getByTestId("tests-card-run-test"));

  expect(await screen.findByTestId("location")).toHaveTextContent(
    WebPathService.agentSession({
      projectId: "project",
      agentSessionId: "started-session-1",
    }),
  );
  expect(screen.getByTestId("location-search")).toHaveTextContent(
    `?check=${ids.approvedTest}`,
  );
  expect(platform.starts).toEqual([
    expect.objectContaining({
      agentSessionId: "started-session-1",
      machineId: "machine-1",
      handlerPromptType: "validation_walkthrough",
      payload: expect.objectContaining({ scope: "task", entityId: ids.task }),
    }),
  ]);
});

it("still names the Tests that failed to approve after the walkthrough opens and the person returns", async () => {
  failingApprovals.add(ids.updatedProposal);
  const user = renderCard();
  await testNamed("Lockout after five failures");

  await user.click(screen.getByTestId("tests-card-approve-and-run-all"));
  await screen.findByTestId("location");
  expect(screen.queryByTestId("tests-card-approve-and-run-all")).toBeNull();

  await user.click(screen.getByTestId("go-back"));

  expect(
    await screen.findByTestId("tests-card-run-all-failures"),
  ).toHaveTextContent("Locked message");
});

it("keeps the card when the walkthrough is not opened, naming the Test that failed to approve", async () => {
  failingApprovals.add(ids.updatedProposal);
  platform.reachable = false;
  const user = renderCard();
  await testNamed("Lockout after five failures");

  await user.click(screen.getByTestId("tests-card-approve-and-run-all"));

  expect(await screen.findByTestId("start-validation-error")).toHaveTextContent(
    "not reachable",
  );
  await user.click(screen.getByTestId("start-validation-cancel"));
  expect(
    await screen.findByTestId("tests-card-run-all-failures"),
  ).toHaveTextContent("Locked message");
  expect(platform.starts).toEqual([]);
  expect(requests.approvals).toEqual([ids.waitingNew]);
});

/** What the card shows when work finishes: one existing Test, one waiting elsewhere, two gaps. */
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
};

const radio = (row: HTMLElement, name: string) =>
  within(row).getByRole("radio", { name });

const answersSent = () => requests.answers.map(({ answers }) => answers);

it("lists each delivered requirement as tested, with its Tests, or untested with nothing picked", async () => {
  renderCard(listedPayload);

  await testNamed("Lockout after five failures");
  const covered = screen.getByTestId("tests-card-covered");
  expect(covered).toHaveTextContent("Five failed sign-ins lock the account.");
  expect(covered).toHaveTextContent(`@[task:${ids.approvedTest}|`);
  expect(covered).toHaveTextContent(`@[proposal:${ids.waitingNew}|`);
  expect(covered).toHaveTextContent("Waiting for approval");
  expect(screen.getByTestId("tests-card-coverage")).toHaveTextContent(
    "1 of 3 requirements covered",
  );

  // A Test that was there before can be run from here too.
  const existing = screen
    .getAllByTestId("tests-card-test")
    .find((row) => row.textContent?.includes("Show the account unlocks."));
  expect(
    within(existing!).getByTestId("tests-card-run-test"),
  ).toBeInTheDocument();

  expect(screen.getAllByTestId("tests-card-gap")).toHaveLength(2);
  for (const option of screen.getAllByRole("radio")) {
    expect(option).not.toBeChecked();
  }
  expect(screen.getByTestId("tests-card-submit")).toBeDisabled();
});

it("sends every Add a Test with the guidance in one answer, and leaves the rest to choose later", async () => {
  const user = renderCard({
    ...listedPayload,
    requirementsWithTests: [],
    requirementsWithoutTests: [ids.locks, ids.unlocks, ids.audit].map(
      (requirementId) => ({ featureId: ids.feature, requirementId }),
    ),
  });
  const [locks, unlocks, audit] =
    await screen.findAllByTestId("tests-card-gap");

  await user.click(radio(locks!, "Add a Test"));
  await user.click(radio(unlocks!, "Add a Test"));
  expect(screen.getByTestId("tests-card-choice-summary")).toHaveTextContent(
    "2 to test",
  );
  await user.type(
    screen.getByTestId("tests-card-guidance"),
    "One simple Test for both.",
  );
  await user.click(screen.getByTestId("tests-card-submit"));

  for (const row of [locks!, unlocks!]) {
    expect(
      await within(row).findByTestId("tests-card-gap-submitted"),
    ).toHaveAttribute("data-submitted", "asked");
  }
  expect(answersSent()).toEqual([
    {
      action: "add_tests",
      requirements: `${ids.feature}:${ids.locks},${ids.feature}:${ids.unlocks}`,
      guidance: "One simple Test for both.",
    },
  ]);
  expect(requests.requirementUpdates).toEqual([]);

  expect(radio(audit!, "Add a Test")).toBeEnabled();
  expect(screen.getByTestId("tests-card-submit")).toBeDisabled();
});

it("records every Not wanted as the person's own change to the Feature, then tells the session once", async () => {
  const user = renderCard(listedPayload);
  const gaps = await screen.findAllByTestId("tests-card-gap");

  for (const gap of gaps) {
    await user.click(radio(gap, "Not wanted"));
  }
  await user.click(screen.getByTestId("tests-card-submit"));

  await waitFor(() =>
    expect(answersSent()).toEqual([
      {
        action: "not_wanted",
        requirements: `${ids.feature}:${ids.unlocks},${ids.feature}:${ids.audit}`,
      },
    ]),
  );
  expect(requests.requirementUpdates).toEqual([
    {
      requirementOps: [ids.unlocks, ids.audit].map((targetId) => ({
        op: "update",
        targetId,
        testsNotWanted: {},
      })),
    },
  ]);
});

it("starts only the drafting turn when choices are mixed", async () => {
  const user = renderCard(listedPayload);
  const [unlocks, audit] = await screen.findAllByTestId("tests-card-gap");

  await user.click(radio(unlocks!, "Not wanted"));
  await user.click(radio(audit!, "Add a Test"));
  await user.click(screen.getByTestId("tests-card-submit"));

  await waitFor(() =>
    expect(answersSent()).toEqual([
      { action: "add_tests", requirements: `${ids.feature}:${ids.audit}` },
    ]),
  );
  expect(requests.requirementUpdates).toHaveLength(1);
});

it("keeps a choice that failed to save, names the error, and still sends the others", async () => {
  globalThis.mswServer.use(
    http.patch("*/organizations/org/projects/project/work-items/:taskId", () =>
      HttpResponse.json({ message: "Feature is locked" }, { status: 503 }),
    ),
  );
  const user = renderCard(listedPayload);
  const [unlocks, audit] = await screen.findAllByTestId("tests-card-gap");

  await user.click(radio(unlocks!, "Not wanted"));
  await user.click(radio(audit!, "Add a Test"));
  await user.click(screen.getByTestId("tests-card-submit"));

  expect(
    await within(unlocks!).findByTestId("tests-card-gap-error"),
  ).toBeInTheDocument();
  expect(radio(unlocks!, "Not wanted")).toBeChecked();
  expect(
    await within(audit!).findByTestId("tests-card-gap-submitted"),
  ).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByTestId("tests-card-submit")).toBeEnabled(),
  );
});

it("offers a requirement again when the person rejects its only Test", async () => {
  const user = renderCard({
    ...listedPayload,
    testsAdded: [{ proposalId: ids.waitingNew }],
    requirementsWithTests: [
      {
        featureId: ids.feature,
        requirementId: ids.locks,
        tests: [{ proposalId: ids.waitingNew }],
      },
    ],
    requirementsWithoutTests: [],
  });
  const waiting = await testNamed("Lockout after five failures");
  expect(screen.queryByTestId("tests-card-gap")).toBeNull();

  await user.click(within(waiting).getByTestId("tests-card-reject"));

  expect(await screen.findByTestId("tests-card-gap")).toHaveTextContent(
    "Five failed sign-ins lock the account.",
  );
});

it("keeps a requirement tested when the person rejects a change to its existing Test", async () => {
  const user = renderCard({
    ...payload,
    testsAdded: [],
    requirementsWithTests: [
      {
        featureId: ids.feature,
        requirementId: ids.locks,
        tests: [{ testId: ids.updatedTest }],
      },
    ],
    requirementsWithoutTests: [],
  });
  const updated = await testNamed("Locked message");

  await user.click(within(updated).getByTestId("tests-card-reject"));
  await waitFor(() =>
    expect(
      within(updated).getByTestId("tests-card-decision"),
    ).toHaveTextContent("Rejected"),
  );

  expect(screen.getByTestId("tests-card-covered")).toHaveTextContent(
    `@[task:${ids.updatedTest}|`,
  );
  expect(screen.queryByTestId("tests-card-gap")).toBeNull();
});

it("says why a requirement the person chose still has no Test", async () => {
  const refusal = "check_test_drafts was refused: not active for this turn.";
  renderCard({
    ...payload,
    requirementsWithoutTests: [
      { featureId: ids.feature, requirementId: ids.unlocks, reason: refusal },
    ],
  });

  const gap = await screen.findByTestId("tests-card-gap");
  expect(within(gap).getByTestId("tests-card-gap-reason")).toHaveTextContent(
    refusal,
  );
});

it("shows an older copy as a pointer to the newest card", () => {
  hooks.newerCopy = true;
  renderCard();

  expect(screen.getByTestId("tests-card-superseded")).toBeInTheDocument();
  expect(screen.queryByTestId("tests-card-approve-and-run-all")).toBeNull();
});

describe("a Test that failed when a person checked it", () => {
  const failedReport = (id: string, note: string) => ({
    id,
    createdAt: "2026-12-20T13:00:00.000Z",
    payload: {
      reportType: "TEST_REPORT",
      outcome: "FAILED",
      testId: ids.approvedTest,
      steps: [
        { name: "Wait 15 minutes.", outcome: "PASSED", detail: "Waited." },
        { name: "Sign in again.", outcome: "FAILED", detail: note },
      ],
      checkedBy: { kind: "PERSON", userId: "user-1" },
      failedStep: { index: 1, note },
      requirementsInDoubt: [
        { featureId: ids.feature, requirementId: ids.unlocks },
      ],
    },
  });
  const unlockFailure = failedReport(
    "0b6f0c55-1111-4111-8111-000000000040",
    "Still locked after the wait.",
  );
  const messageFailure = {
    ...failedReport(
      "0b6f0c55-1111-4111-8111-000000000041",
      "No message shown.",
    ),
  };

  beforeEach(() => {
    latestResults.set(ids.approvedTest, unlockFailure);
  });

  it("shows the step that went wrong, the note and the requirements in doubt, and sends it back", async () => {
    const user = renderCard();
    const failed = await testNamed("Unlock after the wait");

    expect(
      await within(failed).findByTestId("tests-card-failed-step"),
    ).toHaveTextContent("Went wrong at step 2: Sign in again.");
    expect(
      within(failed).getByTestId("tests-card-failure-note"),
    ).toHaveTextContent("Still locked after the wait.");
    expect(within(failed).getByTestId("tests-card-in-doubt")).toHaveTextContent(
      "A locked account unlocks after 15 minutes.",
    );
    expect(within(failed).getByTestId("tests-card-result")).toHaveTextContent(
      "Failed",
    );

    await user.click(within(failed).getByTestId("tests-card-send-back"));

    expect(
      await within(failed).findByTestId("tests-card-being-fixed"),
    ).toBeInTheDocument();
    expect(requests.answers).toEqual([
      expect.objectContaining({
        requestId: "tests-card:run",
        answers: { action: "send_back", testReportIds: unlockFailure.id },
      }),
    ]);
    expect(within(failed).queryByTestId("tests-card-send-back")).toBeNull();
  });

  it("sends several failures back in one go", async () => {
    proposals.set(ids.updatedProposal, {
      ...proposals.get(ids.updatedProposal)!,
      status: "APPROVED",
    });
    latestResults.set(ids.updatedTest, {
      ...messageFailure,
      payload: { ...messageFailure.payload, testId: ids.updatedTest },
    });
    const user = renderCard();

    await user.click(await screen.findByTestId("tests-card-send-all-back"));

    await waitFor(() =>
      expect(requests.answers).toEqual([
        expect.objectContaining({
          answers: {
            action: "send_back",
            testReportIds: `${unlockFailure.id},${messageFailure.id}`,
          },
        }),
      ]),
    );
    expect(await screen.findAllByTestId("tests-card-being-fixed")).toHaveLength(
      2,
    );
  });

  it("proposes a bug naming the Test, the step, the note and the requirements in doubt", async () => {
    const created: unknown[] = [];
    globalThis.mswServer.use(
      http.post(
        "*/organizations/org/projects/project/proposals",
        async ({ request }) => {
          created.push(await request.json());
          return HttpResponse.json({ data: { id: "bug-proposal" } });
        },
      ),
    );
    const user = renderCard();
    const failed = await testNamed("Unlock after the wait");

    await user.click(await within(failed).findByTestId("tests-card-log-bug"));
    await user.click(await screen.findByTestId("tests-card-bug-propose"));

    expect(
      await screen.findByTestId("tests-card-bug-proposed"),
    ).toBeInTheDocument();
    expect(created).toEqual([
      expect.objectContaining({
        action: "CREATE",
        updates: expect.objectContaining({
          type: "BUG",
          parentTaskId: ids.feature,
          sections: [
            {
              key: "description",
              content: expect.stringMatching(
                new RegExp(
                  [
                    `@\\[task:${ids.approvedTest}\\|Unlock after the wait\\]`,
                    "step 2: Sign in again\\.",
                    "Still locked after the wait\\.",
                    "A locked account unlocks after 15 minutes\\.",
                  ].join("[\\s\\S]*"),
                ),
              ),
            },
          ],
        }),
        edges: [
          expect.objectContaining({
            targetEntityId: ids.approvedTest,
            edgeType: "RELATED_TO",
          }),
        ],
      }),
    ]);
  });

  it("offers to check it again once the fix is ready, still showing Failed", async () => {
    const user = renderCard({
      ...payload,
      failuresSentBack: [
        {
          testId: ids.approvedTest,
          testReportId: unlockFailure.id,
          state: "READY_TO_CHECK_AGAIN",
        },
      ],
    });
    const failed = await testNamed("Unlock after the wait");

    expect(
      await within(failed).findByTestId("tests-card-ready-to-check"),
    ).toBeInTheDocument();
    expect(within(failed).getByTestId("tests-card-result")).toHaveTextContent(
      "Failed",
    );
    const checkAgain = within(failed).getByTestId("tests-card-run-test");
    expect(checkAgain).toHaveTextContent("Check again");

    await user.click(checkAgain);

    expect(await screen.findByTestId("location-search")).toHaveTextContent(
      `?check=${ids.approvedTest}`,
    );
  });

  it("drops the ready prompt once a newer check is the latest result", async () => {
    latestResults.set(ids.approvedTest, {
      id: "report-2",
      createdAt: "2026-12-20T14:00:00.000Z",
      payload: { reportType: "TEST_REPORT", outcome: "PASSED" },
    });
    renderCard({
      ...payload,
      failuresSentBack: [
        {
          testId: ids.approvedTest,
          testReportId: unlockFailure.id,
          state: "READY_TO_CHECK_AGAIN",
        },
      ],
    });
    const passed = await testNamed("Unlock after the wait");

    expect(
      await within(passed).findByTestId("tests-card-result"),
    ).toHaveTextContent("Passed");
    expect(
      within(passed).queryByTestId("tests-card-ready-to-check"),
    ).toBeNull();
    expect(within(passed).queryByTestId("tests-card-failure")).toBeNull();
  });
});
