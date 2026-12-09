import type { ApolloClient } from "@apollo/client";
import { useApolloClient } from "@apollo/client/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axios from "axios";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthorizationProtocolVersion,
  CurrentControllerMachineEligibilityState,
  MachineExecutionReadinessState,
  TaskMonitorFollowUpKind,
  ProposalAction,
  ProposalType,
  TargetEntityType,
  type CreateProposalRequestDto,
  TaskMonitorFollowUpState,
  WorkItemSectionRevisionConflictCode,
  WorkStatus,
  type MachineDto,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorFollowUp,
} from "../../../api";
import { createApiRuntime, registerApiRuntime } from "../../../clients";
import { createStore } from "jotai";
import { WebSocketHandler } from "../../../data/websockets/handler";
import { ProjectContext } from "../../../contexts";
import { workItemHandlers } from "../../../test/workItemGraphQLHandlers";
import type { FakeWorkItem } from "../../../test/workItemGraphQLAnswers";
import { ActionsCapsuleProvider } from "../../ActionsCapsule/ActionsCapsuleProvider";
import { TaskMonitor } from "../TaskMonitor";
import { createSession } from "./taskMonitorTestFixtures";

const USER_ID = "77777777-7777-4777-8777-777777777777";

vi.mock("../../../contexts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../contexts")>()),
  useAuth: () => ({ user: { id: USER_ID } }),
  TrackingProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../useTaskMonitorSessionReports", () => ({
  useTaskMonitorCoordinatorConversation: () => ({
    session: { ...createSession(), conversationId: "coordinator-conversation" },
    conversation: null,
    project: null,
    loading: false,
    fetched: true,
    errorMessage: null,
  }),
  useTaskMonitorConversation: () => ({
    conversation: null,
    project: null,
    loading: false,
    fetched: true,
    errorMessage: null,
  }),
}));
vi.mock("../../AgentSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../AgentSession")>()),
  AgentConversationView: () => null,
}));

const ORGANIZATION_ID = "org-1";
const PROJECT_ID = "project-1";
const MONITOR_ID = "66666666-6666-4666-8666-666666666666";
const TASK_ID = "11111111-1111-4111-8111-111111111111";
const PROPOSAL_ID = "99999999-9999-4999-8999-999999999999";
const SESSION_ID = "44444444-4444-4444-8444-444444444444";
const FEATURE_ID = "55555555-5555-4555-8555-555555555555";

const machine: MachineDto = {
  machineId: "machine-1",
  name: "Ready machine",
  pairedAt: "2026-08-13T00:00:00.000Z",
  active: true,
  authorizationProtocolVersion: AuthorizationProtocolVersion.NUMBER_2,
  executionReadiness: MachineExecutionReadinessState.Ready,
  currentControllerEligibility:
    CurrentControllerMachineEligibilityState.Eligible,
  bindings: [],
};

const followUp = (
  id: string,
  overrides: Partial<TaskMonitorFollowUp> = {},
): TaskMonitorFollowUp => ({
  id,
  kind: TaskMonitorFollowUpKind.ProblemFound,
  summary: `Bell count stays at 4 after "Mark all read" (${id})`,
  whyNotBlocking: "The count comes from the existing inbox query.",
  settledBy: "Refresh unread counts when items are marked read.",
  sourceTaskId: TASK_ID,
  evidence: {
    summary: "Reproduced in the session",
    agentSessionId: SESSION_ID,
    messageId: "88888888-8888-4888-8888-888888888888",
  },
  state: TaskMonitorFollowUpState.Open,
  recordedAt: "2026-12-07T00:00:00.000Z",
  ...overrides,
});

const definitionWith = (
  followUps: TaskMonitorFollowUp[] | undefined,
): TaskMonitorExecutionDefinition => ({
  kind: "task",
  executionPlan: [
    {
      taskId: TASK_ID,
      dependsOnTaskIds: [],
      launchConfiguration: {
        method: "quick",
        provider: "claude",
        model: "claude-sonnet-5-5",
        reasoningEffort: "medium",
      },
      agentSessionId: SESSION_ID,
    },
  ],
  launchPolicy: { terminalSupervision: { mode: "AGENT_DECIDES" } },
  cursor: 0,
  ...(followUps ? { followUps } : {}),
});

/** The server's copy of the monitor: its definition and section revision. */
let stored: { definition: TaskMonitorExecutionDefinition; revision: number };

const items = (): FakeWorkItem[] => [
  {
    id: MONITOR_ID,
    name: "Release monitor",
    type: "TASK_MONITOR",
    status: WorkStatus.Active,
    sections: [
      {
        id: "section-1",
        key: "executionDefinition",
        order: 0,
        materializedMarkdown: JSON.stringify(stored.definition),
        contentRevision: `rev-${String(stored.revision)}`,
      },
    ],
  },
  {
    id: TASK_ID,
    name: "Add a notifications bell",
    type: "STANDARD",
    parentTaskId: FEATURE_ID,
    status: WorkStatus.Active,
    serviceRelations: [],
  },
  {
    id: FEATURE_ID,
    name: "Notifications",
    type: "FEATURE",
    status: WorkStatus.Active,
  },
];

let graphql: ApolloClient | null = null;
const CaptureGraphQLClient = () => {
  graphql = useApolloClient();
  return null;
};

/** Deliver the same task-update event the browser receives when a monitor saves. */
const deliverMonitorUpdate = (queryClient: QueryClient) => {
  if (!graphql) {
    throw new Error("The GraphQL client was not captured.");
  }
  const handler = new WebSocketHandler(
    createStore(),
    undefined,
    queryClient,
    graphql,
  );
  handler.handleEvent({
    type: "task.updated",
    taskId: MONITOR_ID,
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    timestamp: "2026-12-07T00:00:00.000Z",
  });
};

const ok = (data: unknown) =>
  HttpResponse.json({
    success: true,
    message: "ok",
    data,
    timestamp: "2026-12-07T00:00:00.000Z",
    statusCode: 200,
  });

interface SaveRequest {
  content: TaskMonitorExecutionDefinition;
  expectedContentRevision?: string;
}

const renderMonitor = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <CaptureGraphQLClient />
      <MemoryRouter>
        <ProjectContext.Provider
          value={{
            organizationId: ORGANIZATION_ID,
            projectId: PROJECT_ID,
            navigate: vi.fn(),
          }}
        >
          <ActionsCapsuleProvider>
            <TaskMonitor
              organizationId={ORGANIZATION_ID}
              projectId={PROJECT_ID}
              monitorId={MONITOR_ID}
            />
          </ActionsCapsuleProvider>
        </ProjectContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { queryClient, unmount };
};

const showFollowUps = async (user: ReturnType<typeof userEvent.setup>) => {
  const segment = (await screen.findAllByTestId("pane-toggle-segment")).find(
    (candidate) => candidate.dataset.value === "followUps",
  );
  if (!segment) {
    throw new Error("The Follow-ups pane button is missing.");
  }
  await user.click(segment);
  await waitFor(() =>
    expect(screen.getByTestId("task-monitor-follow-ups-pane")).toHaveAttribute(
      "data-open",
      "true",
    ),
  );
  return screen.getByTestId("task-monitor-follow-ups-pane");
};

const cardFor = (pane: HTMLElement, id: string): HTMLElement => {
  const card = within(pane)
    .getAllByTestId("task-monitor-follow-up")
    .find((candidate) => candidate.dataset.followUpId === id);
  if (!card) {
    throw new Error(`Follow-up ${id} is not shown.`);
  }
  return card;
};

describe("Task Monitor Follow-ups pane", () => {
  let saves: SaveRequest[];
  /** Saves the server refuses because another writer saved first. */
  let concurrentWrites: (() => void)[];
  let saveFailure: number | undefined;

  beforeEach(() => {
    const network = axios.create({ baseURL: "http://localhost:3000/api/v1" });
    registerApiRuntime(
      createApiRuntime({
        baseUrl: "http://localhost:3000/api/v1",
        transport: {
          axios: network,
          request: (config) => network.request(config),
          setAuthToken: vi.fn(),
        },
      }),
    );
    stored = { definition: definitionWith(undefined), revision: 1 };
    saves = [];
    concurrentWrites = [];
    saveFailure = undefined;
    globalThis.mswServer.use(
      ...workItemHandlers(items),
      http.get("*/organizations/:organizationId/members", () =>
        ok([{ userId: USER_ID, user: { name: "Morgan" } }]),
      ),
      http.get(
        "*/organizations/:organizationId/projects/:projectId/proposals/:proposalId",
        () =>
          ok({
            id: PROPOSAL_ID,
            action: ProposalAction.Create,
            type: ProposalType.TaskCreate,
            targetEntityType: TargetEntityType.Task,
            updates: { type: "BUG" },
          }),
      ),
      http.get("*/api/v1/machines", () => ok({ machines: [machine] })),
      http.post(
        "*/organizations/:organizationId/projects/:projectId/work-items/execution-state\\:batch",
        () => ok({ items: [{ workItemId: MONITOR_ID, result: "MISSING" }] }),
      ),
      http.get(
        "*/organizations/:organizationId/projects/:projectId/work-item-types/:typeKey",
        () => HttpResponse.json({ message: "Not found" }, { status: 404 }),
      ),
      http.get("*/organizations/:organizationId/services", () => ok([])),
      http.post(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions/current-state\\:batch",
        () => ok({ items: [] }),
      ),
      http.get(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions",
        () => ok([{ ...createSession(), id: SESSION_ID }]),
      ),
      http.patch(
        "*/organizations/:organizationId/projects/:projectId/work-items/:taskId",
        async ({ request }) => {
          const body = (await request.json()) as { sections: SaveRequest[] };
          const save = body.sections[0];
          saves.push(save);
          if (saveFailure) {
            return HttpResponse.json(
              {
                success: false,
                message: "Follow-up save failed.",
                statusCode: saveFailure,
              },
              { status: saveFailure },
            );
          }

          const concurrent = concurrentWrites.shift();
          if (concurrent) {
            concurrent();
          }
          if (
            save.expectedContentRevision !== `rev-${String(stored.revision)}`
          ) {
            return HttpResponse.json(
              {
                success: false,
                code: WorkItemSectionRevisionConflictCode.WorkItemSectionRevisionConflict,
                message: "The section changed since it was read.",
                statusCode: 409,
              },
              { status: 409 },
            );
          }
          stored = {
            definition: save.content,
            revision: stored.revision + 1,
          };
          return ok({});
        },
      ),
    );
  });

  it("shows an empty state for a monitor that has never recorded a follow-up", async () => {
    renderMonitor();
    const pane = await showFollowUps(userEvent.setup());

    expect(
      within(pane).getByTestId("task-monitor-follow-ups-empty"),
    ).toBeInTheDocument();
    expect(within(pane).queryAllByTestId("task-monitor-follow-up")).toEqual([]);
  });

  it("shows each recorded field, and a follow-up recorded during the run appears", async () => {
    stored.definition = definitionWith([followUp("problem-1")]);
    const { queryClient } = renderMonitor();
    const pane = await showFollowUps(userEvent.setup());

    expect(
      screen.getByRole("button", { name: "Follow-ups (1)" }),
    ).toBeInTheDocument();
    const card = cardFor(pane, "problem-1");
    expect(
      within(card).getByTestId("task-monitor-follow-up-kind"),
    ).toHaveTextContent("Problem found");
    expect(
      within(card).getByTestId("task-monitor-follow-up-summary"),
    ).toHaveTextContent('Bell count stays at 4 after "Mark all read"');
    expect(
      within(card).getByTestId("task-monitor-follow-up-why"),
    ).toHaveTextContent("The count comes from the existing inbox query.");
    expect(
      within(card).getByTestId("task-monitor-follow-up-settled-by"),
    ).toHaveTextContent("Refresh unread counts when items are marked read.");
    expect(
      within(card).getByTestId("task-monitor-follow-up-source"),
    ).toHaveTextContent("Add a notifications bell");
    expect(
      within(card).getByTestId("task-monitor-follow-up-evidence"),
    ).toHaveTextContent("Reproduced in the session");
    expect(
      within(card).getByTestId("task-monitor-follow-up-evidence-link"),
    ).toHaveAttribute(
      "href",
      `/projects/${PROJECT_ID}/resolve-message/88888888-8888-4888-8888-888888888888`,
    );

    // The monitor records a check it could not run, and the server reports it.
    stored = {
      definition: definitionWith([
        followUp("problem-1"),
        followUp("check-1", {
          kind: TaskMonitorFollowUpKind.CheckToRun,
          summary: "Couldn't send a test digest email",
        }),
      ]),
      revision: stored.revision + 1,
    };
    act(() => deliverMonitorUpdate(queryClient));

    expect(
      await screen.findByRole("button", { name: "Follow-ups (2)" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(cardFor(pane, "check-1")).getByTestId(
          "task-monitor-follow-up-kind",
        ),
      ).toHaveTextContent("Check to run"),
    );
  });

  it("marks a follow-up Done without losing one the monitor records at the same moment", async () => {
    const before = definitionWith([followUp("problem-1")]);
    stored.definition = before;
    renderMonitor();
    const user = userEvent.setup();
    const pane = await showFollowUps(user);

    // The monitor saves a new follow-up after the pane read the record.
    concurrentWrites.push(() => {
      stored = {
        definition: {
          ...stored.definition,
          followUps: [
            ...(stored.definition.followUps ?? []),
            followUp("check-1", { kind: TaskMonitorFollowUpKind.CheckToRun }),
          ],
        },
        revision: stored.revision + 1,
      };
    });

    await user.click(
      within(cardFor(pane, "problem-1")).getByTestId(
        "task-monitor-follow-up-actions",
      ),
    );
    await user.click(await screen.findByTestId("task-monitor-follow-up-done"));

    await user.click(
      await within(pane).findByRole("button", { name: "Resolved (1)" }),
    );
    expect(cardFor(pane, "problem-1")).toHaveAttribute("data-state", "DONE");

    // The first save was refused as out of date and reapplied to a fresh read.
    expect(saves).toHaveLength(2);
    expect(saves[0].expectedContentRevision).toBe("rev-1");
    expect(saves[1].expectedContentRevision).toBe("rev-2");

    const [resolved, recorded] = stored.definition.followUps ?? [];
    expect(resolved).toEqual({
      ...followUp("problem-1"),
      state: TaskMonitorFollowUpState.Done,
      resolvedAt: expect.any(String),
      resolvedBy: USER_ID,
    });
    expect(recorded).toEqual(
      followUp("check-1", { kind: TaskMonitorFollowUpKind.CheckToRun }),
    );
    // Nothing but the follow-up changed: no task progress, cursor or plan.
    expect({ ...stored.definition, followUps: undefined }).toEqual({
      ...before,
      followUps: undefined,
    });
    expect(
      within(cardFor(pane, "problem-1")).queryByTestId(
        "task-monitor-follow-up-actions",
      ),
    ).not.toBeInTheDocument();
  });

  it("dismisses selected follow-ups across sources in one save and shows the result on reopen", async () => {
    const pending = followUp("pending", { proposalId: PROPOSAL_ID });
    stored.definition = definitionWith([
      followUp("problem-1"),
      pending,
      followUp("check-2", {
        sourceTaskId: "22222222-2222-4222-8222-222222222222",
      }),
    ]);
    const first = renderMonitor();
    const user = userEvent.setup();
    const pane = await showFollowUps(user);
    expect(
      await within(cardFor(pane, "pending")).findByRole("link", {
        name: "Bug proposed",
      }),
    ).toHaveAttribute(
      "href",
      `/projects/${PROJECT_ID}/proposals/${PROPOSAL_ID}`,
    );
    expect(
      within(cardFor(pane, "pending")).getByRole("checkbox"),
    ).toBeDisabled();
    const select = (id: string) =>
      user.click(within(cardFor(pane, id)).getByRole("checkbox"));
    await select("problem-1");
    await select("check-2");
    const bar = within(pane).getByTestId("selection-bar");
    // M counts only selectable follow-ups: the pending-proposal one is out.
    expect(bar).toHaveTextContent("2 of 2 selected");
    for (const name of ["Discuss", "Create Bug", "Create Task", "Dismiss"]) {
      expect(within(bar).getByRole("button", { name })).toBeEnabled();
    }
    expect(
      within(bar).queryByRole("button", { name: "Clear" }),
    ).not.toBeInTheDocument();
    expect(saves).toHaveLength(0);
    await user.click(
      within(within(pane).getByTestId("selection-bar")).getByRole("button", {
        name: "Dismiss",
      }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "Reason (optional)" }),
      "Covered by the release checks",
    );
    await user.click(screen.getByTestId("task-monitor-dismiss-confirm"));

    expect(
      await screen.findByRole("button", { name: "Follow-ups (1)" }),
    ).toBeInTheDocument();
    expect(within(pane).getByTestId("selection-count")).toHaveTextContent(
      "Select all",
    );
    expect(saves).toHaveLength(1);
    expect(saves[0].expectedContentRevision).toBe("rev-1");
    expect(stored.definition.followUps).toEqual([
      expect.objectContaining({
        id: "problem-1",
        state: "DISMISSED",
        resolutionNote: "Covered by the release checks",
        resolvedBy: USER_ID,
      }),
      pending,
      expect.objectContaining({
        id: "check-2",
        state: "DISMISSED",
        resolutionNote: "Covered by the release checks",
        resolvedBy: USER_ID,
      }),
    ]);

    first.unmount();
    renderMonitor();
    const reopened = await showFollowUps(user);
    const disclosure = within(reopened).getByRole("button", {
      name: "Resolved (2)",
    });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await user.click(disclosure);
    const resolved = within(cardFor(reopened, "problem-1"));
    expect(resolved.getByRole("checkbox")).toBeDisabled();
    expect(resolved.getByText("Dismissed")).toBeVisible();
    expect(resolved.getByText("Covered by the release checks")).toBeVisible();
    expect(await resolved.findByText("Resolved by Morgan")).toBeVisible();
  });

  it("keeps a conversion that lands during dismissal and retries for the other selected item", async () => {
    const convertedItemId = "33333333-3333-4333-8333-333333333333";
    const converted = followUp("problem-1", {
      state: TaskMonitorFollowUpState.Converted,
      proposalId: PROPOSAL_ID,
      convertedItemId,
      resolvedAt: "2026-12-07T00:00:00.000Z",
      resolvedBy: USER_ID,
    });
    stored.definition = definitionWith([
      followUp("problem-1"),
      followUp("problem-2"),
    ]);
    concurrentWrites.push(() => {
      stored.definition = definitionWith([converted, followUp("problem-2")]);
      stored.revision += 1;
    });
    renderMonitor();
    const user = userEvent.setup();
    const pane = await showFollowUps(user);
    await user.click(within(cardFor(pane, "problem-1")).getByRole("checkbox"));
    await user.click(within(cardFor(pane, "problem-2")).getByRole("checkbox"));
    await user.click(
      within(within(pane).getByTestId("selection-bar")).getByRole("button", {
        name: "Dismiss",
      }),
    );
    await user.click(screen.getByTestId("task-monitor-dismiss-confirm"));

    await user.click(
      await within(pane).findByRole("button", { name: "Resolved (2)" }),
    );
    const segment = await screen.findByRole("button", {
      name: "Follow-ups (0)",
    });
    expect(within(segment).getByText("0")).toBeVisible();
    expect(saves.map((save) => save.expectedContentRevision)).toEqual([
      "rev-1",
      "rev-2",
    ]);
    expect(stored.definition.followUps).toEqual([
      converted,
      expect.objectContaining({ id: "problem-2", state: "DISMISSED" }),
    ]);
    expect(
      within(cardFor(pane, "problem-1")).getByRole("link", {
        name: "Open created item",
      }),
    ).toHaveAttribute(
      "href",
      `/projects/${PROJECT_ID}/tasks/${convertedItemId}`,
    );
  });

  it.each([409, 500])(
    "keeps selection and the dismissal draft when saving fails with %s",
    async (status) => {
      stored.definition = definitionWith([followUp("problem-1")]);
      renderMonitor();
      const user = userEvent.setup();
      const pane = await showFollowUps(user);
      const checkbox = within(cardFor(pane, "problem-1")).getByRole("checkbox");
      await user.click(checkbox);
      await user.click(
        within(within(pane).getByTestId("selection-bar")).getByRole("button", {
          name: "Dismiss",
        }),
      );
      const reason = screen.getByRole("textbox", { name: "Reason (optional)" });
      await user.type(reason, "Still selected");
      if (status === 409) {
        const advanceRevision = () => {
          stored.revision += 1;
        };
        concurrentWrites.push(advanceRevision, advanceRevision);
      } else {
        saveFailure = status;
      }
      await user.click(screen.getByTestId("task-monitor-dismiss-confirm"));
      expect(
        await screen.findByTestId("task-monitor-follow-up-error"),
      ).toBeVisible();
      expect(reason).toHaveValue("Still selected");
      expect(saves).toHaveLength(status === 409 ? 2 : 1);
      await user.click(screen.getByTestId("task-monitor-dismiss-cancel"));
      expect(checkbox).toBeChecked();
      expect(stored.definition.followUps?.[0].state).toBe(
        TaskMonitorFollowUpState.Open,
      );
    },
  );

  const openCreateForm = async (
    user: ReturnType<typeof userEvent.setup>,
    label: "Create Bug" | "Create Task",
  ) => {
    stored.definition = definitionWith([followUp("one"), followUp("two")]);
    renderMonitor();
    const pane = await showFollowUps(user);
    for (const checkbox of within(pane).getAllByRole("checkbox", {
      name: /^Select (?!all$)/,
    })) {
      await user.click(checkbox);
    }
    await user.click(
      within(within(pane).getByTestId("selection-bar")).getByRole("button", {
        name: label,
      }),
    );
    // The source Task's Feature is read before proposing is possible.
    await waitFor(() =>
      expect(screen.getByTestId("follow-up-work-item-propose")).toBeEnabled(),
    );
    return pane;
  };

  const handleProposals = (respond: () => Response) => {
    const requests: CreateProposalRequestDto[] = [];
    globalThis.mswServer.use(
      http.post(
        "*/organizations/:organizationId/projects/:projectId/proposals",
        async ({ request }) => {
          requests.push((await request.json()) as CreateProposalRequestDto);
          return respond();
        },
      ),
    );
    return requests;
  };

  it("proposes one Bug pre-filled from the selection and links every follow-up", async () => {
    const user = userEvent.setup();
    const requests = handleProposals(() => ok({ id: PROPOSAL_ID }));
    const pane = await openCreateForm(user, "Create Bug");

    const name = screen.getByTestId("follow-up-work-item-name");
    expect(name).toHaveValue(followUp("one").summary);
    const description = screen.getByTestId<HTMLTextAreaElement>(
      "follow-up-work-item-description",
    ).value;
    for (const expected of [
      "Found by Task Monitor",
      followUp("two").summary,
      followUp("one").whyNotBlocking,
      followUp("one").settledBy,
      `@[task:${TASK_ID}|Add a notifications bell]`,
      `@[message:${followUp("one").evidence.messageId ?? ""}|`,
    ]) {
      expect(description).toContain(expected);
    }
    await user.clear(name);
    await user.type(name, "Unread counts don't refresh");
    // Another writer saves between the read and the link.
    concurrentWrites.push(() => {
      stored.revision += 1;
    });
    await user.click(screen.getByTestId("follow-up-work-item-propose"));

    await waitFor(() =>
      expect(
        screen.queryByTestId("follow-up-work-item-dialog"),
      ).not.toBeInTheDocument(),
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      action: ProposalAction.Create,
      targetEntityType: TargetEntityType.Task,
      updates: {
        type: "BUG",
        name: "Unread counts don't refresh",
        parentTaskId: FEATURE_ID,
      },
      influences: [{ entityId: MONITOR_ID, entityType: "TASK" }],
    });
    expect(saves).toHaveLength(2);
    expect(stored.definition.followUps).toEqual([
      { ...followUp("one"), proposalId: PROPOSAL_ID },
      { ...followUp("two"), proposalId: PROPOSAL_ID },
    ]);
    expect(stored.definition.cursor).toBe(0);
    expect(await within(pane).findAllByText("Bug proposed")).toHaveLength(2);
  });

  it("keeps the form on failure and never proposes twice", async () => {
    const user = userEvent.setup();
    let refuse = true;
    const requests = handleProposals(() =>
      refuse
        ? HttpResponse.json(
            { success: false, message: "Parent not allowed.", statusCode: 400 },
            { status: 400 },
          )
        : ok({ id: PROPOSAL_ID }),
    );
    await openCreateForm(user, "Create Task");
    const propose = screen.getByTestId("follow-up-work-item-propose");

    await user.click(propose);
    expect(
      await screen.findByTestId("follow-up-work-item-error"),
    ).toBeVisible();
    expect(screen.getByTestId("follow-up-work-item-name")).toHaveValue(
      followUp("one").summary,
    );
    expect(saves).toHaveLength(0);

    // The proposal succeeds but linking fails, then the link is retried.
    refuse = false;
    saveFailure = 500;
    await user.click(propose);
    await waitFor(() => expect(saves).toHaveLength(1));
    await waitFor(() => expect(propose).toBeEnabled());
    saveFailure = undefined;
    await user.click(propose);

    await waitFor(() =>
      expect(stored.definition.followUps?.[1].proposalId).toBe(PROPOSAL_ID),
    );
    expect(requests).toHaveLength(2);
    expect(requests[1].updates).toMatchObject({ type: "STANDARD" });
  });

  it("opens one session window for the selection and changes nothing on cancel", async () => {
    const user = userEvent.setup();
    globalThis.mswServer.use(
      http.get(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions/:agentSessionId",
        () => ok({ ...createSession(), id: SESSION_ID }),
      ),
    );
    stored.definition = definitionWith([followUp("one"), followUp("two")]);
    renderMonitor();
    const pane = await showFollowUps(user);
    for (const checkbox of within(pane).getAllByRole("checkbox", {
      name: /^Select (?!all$)/,
    })) {
      await user.click(checkbox);
    }
    await user.click(
      within(within(pane).getByTestId("selection-bar")).getByRole("button", {
        name: "Discuss",
      }),
    );

    const dialog = await screen.findByTestId("follow-up-session-dialog");
    expect(
      within(dialog)
        .getAllByTestId("follow-up-session-follow-up")
        .map((item) => item.dataset.followUpId),
    ).toEqual(["one", "two"]);
    // Both come from one Task, so it is already chosen.
    expect(screen.getByTestId("follow-up-session-work-on")).toHaveValue(
      TASK_ID,
    );
    await user.click(screen.getByTestId("follow-up-session-cancel"));

    await waitFor(() =>
      expect(
        screen.queryByTestId("follow-up-session-dialog"),
      ).not.toBeInTheDocument(),
    );
    expect(saves).toHaveLength(0);
    expect(within(pane).getByTestId("selection-bar")).toHaveTextContent(
      "2 of 2 selected",
    );
  });

  it("keeps the bar visible with Select all, and Discuss on a card leaves the selection alone", async () => {
    const user = userEvent.setup();
    globalThis.mswServer.use(
      http.get(
        "*/organizations/:organizationId/projects/:projectId/agent-sessions/:agentSessionId",
        () => ok({ ...createSession(), id: SESSION_ID }),
      ),
    );
    stored.definition = definitionWith([
      followUp("one"),
      followUp("two"),
      followUp("pending", { proposalId: PROPOSAL_ID }),
      { ...followUp("done"), state: TaskMonitorFollowUpState.Done },
    ]);
    renderMonitor();
    const pane = await showFollowUps(user);
    const bar = within(pane).getByTestId("selection-bar");
    const selectAll = within(bar).getByRole("checkbox", { name: "Select all" });
    expect(selectAll).not.toBeChecked();
    for (const name of ["Discuss", "Create Bug", "Create Task", "Dismiss"]) {
      expect(within(bar).getByRole("button", { name })).toBeDisabled();
    }

    await user.click(selectAll);
    expect(bar).toHaveTextContent("2 of 2 selected");
    expect(selectAll).toBeChecked();
    await user.click(selectAll);
    expect(bar).toHaveTextContent("Select all");

    await user.click(within(cardFor(pane, "one")).getByRole("checkbox"));
    expect(bar).toHaveTextContent("1 of 2 selected");
    expect(selectAll).toBePartiallyChecked();

    expect(
      within(cardFor(pane, "pending")).queryByTestId(
        "task-monitor-follow-up-discuss",
      ),
    ).not.toBeInTheDocument();
    await user.click(
      within(cardFor(pane, "two")).getByTestId(
        "task-monitor-follow-up-discuss",
      ),
    );
    const dialog = await screen.findByTestId("follow-up-session-dialog");
    expect(
      within(dialog)
        .getAllByTestId("follow-up-session-follow-up")
        .map((item) => item.dataset.followUpId),
    ).toEqual(["two"]);
    await user.click(screen.getByTestId("follow-up-session-cancel"));
    expect(bar).toHaveTextContent("1 of 2 selected");
  });

  it("shows a disabled bar when no follow-up can be selected", async () => {
    const user = userEvent.setup();
    stored.definition = definitionWith([
      followUp("pending", { proposalId: PROPOSAL_ID }),
    ]);
    renderMonitor();
    const pane = await showFollowUps(user);
    const bar = within(pane).getByTestId("selection-bar");
    expect(within(bar).getByRole("checkbox")).toBeDisabled();
    for (const button of within(bar).getAllByRole("button")) {
      expect(button).toBeDisabled();
    }
  });
});
