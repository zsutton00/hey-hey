import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@hey-hey/ui-common/i18n";
import type {
  AgentSessionDto,
  MessageResponseDto,
  ProjectChangeCommitPlace,
  ProjectChangeCommitRequest,
} from "@hey-hey/contracts/api";
import { ThemeProvider } from "@mui/material";
import {
  createHeyTheme,
  ModalProvider,
  useModal,
  type CommitOpeningRequest,
  type ModalContextValue,
} from "@hey-hey/ui-common/context";
import {
  HostedModalBoundary,
  ModalRestoreControls,
} from "@hey-hey/ui-common/components/Modals";
import type {
  AgentSessionLaunchBinding,
  AgentSessionLaunchRequest,
  BoundStartSessionInput,
} from "@hey-hey/ui-common/components";
import {
  isControllerActionInputs,
  startControllerInputs as apiStartControllerInputs,
} from "../../../../api/src/generated/controller-action-contract";
import { startControllerInputs as uiStartControllerInputs } from "../../../../../packages/ui-common/src/generated/controller-action-inputs";
import {
  launchAgentSession,
  newAgentSessionLaunchAttempt,
} from "../../../../../packages/ui-common/src/components/AgentSession/operations/launchAgentSession";
import { fetchRuntimeModelCatalog } from "../../../../../packages/ui-common/src/data/collections/runtimeModelCatalog";
import { renderWithQueryClient } from "../../test/renderWithQueryClient";
import {
  serveTriageMachines,
  triageCatalog,
  triageMachine,
} from "../../test/openItemsTriageStart";
import { CommitChangesModal } from "./CommitChangesModal";

/** Opens Commit changes through the shared host, as the Changes page does. */
let host: ModalContextValue | null = null;
function CommitHost() {
  host = useModal();
  return (
    <>
      {host?.modalInstances.map((instance) =>
        instance.config.type === "commit" ? (
          <HostedModalBoundary key={instance.id} instanceId={instance.id}>
            <CommitChangesModal
              opening={instance.config as CommitOpeningRequest}
              ownerKey={instance.id}
              onClose={() => host?.closeModal(instance.id)}
            />
          </HostedModalBoundary>
        ) : null,
      )}
    </>
  );
}

// The commit session and its conversation are read through the data layer.
const session = vi.hoisted(() => ({
  messages: [] as unknown[],
  conversationId: "conversation-1" as string | null,
}));
vi.mock("@hey-hey/ui-common/data", async (original) => ({
  ...(await original<typeof import("@hey-hey/ui-common/data")>()),
  // Spreading the original module resolves this hook circularly as undefined.
  useUserPairedMachines: (
    await import("../../../../../packages/ui-common/src/data/hooks/useUserPairedMachines")
  ).useUserPairedMachines,
  useAgentSession: () => ({
    agentSession: {
      id: "55555555-5555-4555-8555-555555555555",
      conversationId: session.conversationId,
      currentState: "THINKING",
    },
    error: null,
  }),
  useAgentSessionCurrentState: () => ({
    currentState: "THINKING",
    isFetching: false,
  }),
  useConversation: () => ({}),
  useConversationMessages: () => ({
    orderedData: session.messages,
    isLoading: false,
    error: null,
  }),
}));

// The CLI catalog read and the session launch transport are the boundaries.
// The launch runs the real start-request builder with fake platform calls, so
// the start it would send is checked against the API's own validator.
vi.mock(
  "../../../../../packages/ui-common/src/data/collections/runtimeModelCatalog",
  () => ({ fetchRuntimeModelCatalog: vi.fn() }),
);

vi.mock(
  "../../../../../packages/ui-common/src/components/AgentSession/runtime/hooks/readServicePlaces",
  () => ({
    readServicePlaces: async ({
      machine,
      serviceIds,
    }: {
      machine: { machineId: string };
      serviceIds: string[];
    }) =>
      machine.machineId === triageMachine.machineId &&
      serviceIds.includes(serviceId)
        ? new Map([
            ...catalog.otherServices.map(
              ({ id }) =>
                [
                  id,
                  {
                    serviceId: id,
                    status: "ok",
                    mainFolder: { path: "/repos/web", branch: "dev" },
                    worktrees: [],
                  },
                ] as const,
            ),
            [
              serviceId,
              {
                serviceId,
                status: "ok",
                mainFolder: { path: "/repos/api", branch: "dev" },
                worktrees: [
                  worktree,
                  { branch: null, worktreePath: "/repos/detached" },
                ],
              },
            ],
          ])
        : new Map(),
  }),
);
vi.mock("../../../../../packages/ui-common/src/data/hooks/useServices", () => ({
  useServices: () => ({
    services: [...catalog.otherServices, { id: serviceId, name: "api" }],
    isLoading: false,
    error: null,
  }),
}));

const catalog = vi.hoisted(() => ({
  otherServices: [] as { id: string; name: string }[],
}));

const launched = vi.hoisted(() => ({
  starts: [] as BoundStartSessionInput[],
}));

vi.mock("@hey-hey/ui-common/components", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/components")>()),
  useLaunchAgentSession: () => ({
    launch: (
      request: AgentSessionLaunchRequest,
      binding: AgentSessionLaunchBinding,
    ) =>
      launchAgentSession(
        {
          getAccess: () => ({
            isDeviceEnabled: true,
            unavailable: null,
            interactions: {
              startSession: async (input) => {
                launched.starts.push(input);
                return {
                  state: "accepted",
                  messageId: "message-1",
                  triggerMessageId: "trigger-1",
                } as const;
              },
              submitMessage: vi.fn(),
              requestSubagent: vi.fn(),
            },
          }),
          pingMachine: async () => ({ ok: true, acknowledged: true }),
          createSession: async () =>
            ({ id: "11111111-1111-4111-8111-111111111111" }) as AgentSessionDto,
          bindMachine: async () => ({
            ok: true,
            session: {
              id: "11111111-1111-4111-8111-111111111111",
            } as AgentSessionDto,
          }),
          readSession: vi.fn(),
          reconcileStart: vi.fn(),
          createConversation: async () => ({
            conversation: { id: "22222222-2222-4222-8222-222222222222" },
            agentSession: {
              id: "11111111-1111-4111-8111-111111111111",
            } as AgentSessionDto,
          }),
        } as unknown as Parameters<typeof launchAgentSession>[0],
        binding,
        request,
        newAgentSessionLaunchAttempt(),
      ),
    prepareRetry: vi.fn(),
    retryAfterTerminalOutcome: vi.fn(),
    resetLaunch: vi.fn(),
  }),
}));

const serviceId = "33333333-3333-4333-8333-333333333333";
const worktree = {
  kind: "WORKTREE",
  branch: "feature/billing",
  worktreePath: "/repos/api/billing",
} as const;
const places: ProjectChangeCommitPlace[] = [
  {
    serviceId,
    serviceName: "api",
    place: { kind: "MAIN_FOLDER", branch: "dev" },
    uncommittedRecordCount: 6,
    sessionCount: 4,
  },
  {
    serviceId,
    serviceName: "api",
    place: { kind: "MAIN_FOLDER", branch: "stale" },
    uncommittedRecordCount: 2,
    sessionCount: 1,
  },
];

const commitRequest = (
  overrides: Partial<ProjectChangeCommitRequest>,
): ProjectChangeCommitRequest => ({
  requestId: "44444444-4444-4444-8444-444444444444",
  agentSessionId: "55555555-5555-4555-8555-555555555555",
  machineId: triageMachine.machineId,
  serviceId,
  serviceName: "api",
  place: { kind: "MAIN_FOLDER", branch: "dev" },
  provider: "claude",
  model: "claude-opus-4-7",
  createdAt: "2026-12-15T10:00:00.000Z",
  status: "done",
  commits: [],
  unlinkedRecords: [],
  leftUncommitted: [],
  ...overrides,
});

let requests: ProjectChangeCommitRequest[] = [];

const scope = {
  organizationId: "66666666-6666-4666-8666-666666666666",
  projectId: "77777777-7777-4777-8777-777777777777",
};

const renderHost = () =>
  renderWithQueryClient(
    <ThemeProvider theme={createHeyTheme("light")}>
      <I18nextProvider i18n={i18n}>
        <ModalProvider>
          <CommitHost />
          <ModalRestoreControls />
        </ModalProvider>
      </I18nextProvider>
    </ThemeProvider>,
  );

const openCommit = (
  opening: Partial<Omit<CommitOpeningRequest, "type">> = {},
) =>
  act(() => {
    host?.openModal({ type: "commit", ...scope, ...opening });
  });

const narration = (id: string, createdAt: string, text: string) =>
  ({
    id,
    type: "SYSTEM",
    status: "COMPLETED",
    conversationId: "conversation-1",
    createdAt,
    awaitingResponse: false,
    data: {
      type: "AGENT",
      response: text,
      uiElements: [{ id: `${id}-ui`, type: "interstitial" }],
    },
  }) as unknown as MessageResponseDto;

const retryOf = (request: ProjectChangeCommitRequest) => ({
  requestId: request.requestId,
  machineId: request.machineId,
  serviceId: request.serviceId,
  serviceName: request.serviceName,
  place: request.place,
  ...(request.instructions ? { instructions: request.instructions } : {}),
});

beforeEach(() => {
  localStorage.clear();
  session.messages = [];
  session.conversationId = "conversation-1";
  launched.starts = [];
  requests = [];
  catalog.otherServices = [];
  serveTriageMachines([triageMachine]);
  globalThis.mswServer.use(
    http.get("*/reports/changes/commit-places", ({ request }) =>
      HttpResponse.json({
        data: {
          places:
            new URL(request.url).searchParams.get("machineId") ===
            triageMachine.machineId
              ? places
              : [],
        },
      }),
    ),
    http.get("*/reports/changes/commit-requests", ({ request }) => {
      const requestId = new URL(request.url).searchParams.get("requestId");
      return HttpResponse.json({
        data: {
          requests: requestId
            ? requests.filter((row) => row.requestId === requestId)
            : requests.slice(0, 10),
        },
      });
    }),
  );
  vi.mocked(fetchRuntimeModelCatalog).mockResolvedValue({
    id: "catalog",
    response: {
      requestId: "catalog",
      operation: "runtime.model_catalog.get",
      status: "success",
      result: {
        providers: triageCatalog.map((row) => ({
          ...row,
          models: row.models.map((model) => ({
            ...model,
            efforts: [...model.efforts],
          })),
        })),
      },
    },
  });
});

describe("Commit changes modal", () => {
  it("starts a commit for a worktree with only manual changes and shows it working", async () => {
    const user = userEvent.setup();
    renderHost();
    await openCommit();

    await waitFor(() =>
      expect(screen.getByTestId("changes-commit-hint")).toHaveTextContent(
        "6 uncommitted change records from 4 sessions are on Branch: dev.",
      ),
    );
    expect(
      screen.queryByTestId("changes-commit-recent"),
    ).not.toBeInTheDocument();
    await user.click(
      within(screen.getByTestId("changes-commit-place")).getByRole("combobox"),
    );
    expect(screen.getAllByTestId("changes-commit-place-option")).toHaveLength(
      2,
    );
    await user.click(screen.getAllByTestId("changes-commit-place-option")[1]!);
    expect(screen.getByTestId("changes-commit-hint")).toHaveTextContent(
      "0 uncommitted change records from 0 sessions are on Worktree: feature/billing.",
    );
    await user.type(
      screen.getByTestId("changes-commit-instructions"),
      "Keep the generated client in its own commit.",
    );

    await waitFor(() =>
      expect(screen.getByTestId("changes-commit-start")).toBeEnabled(),
    );
    await user.click(screen.getByTestId("changes-commit-start"));

    await waitFor(() => expect(launched.starts).toHaveLength(1));
    const [start] = launched.starts;
    const request = {
      requestId: expect.any(String),
      serviceId,
      place: worktree,
      instructions: "Keep the generated client in its own commit.",
    };
    expect(start!.intent).toMatchObject({
      handlerPromptType: "changes_commit",
      payload: { promptType: "changes_commit", request },
      config: { type: "CHANGES_COMMIT", version: "v1", request },
      serviceIds: [serviceId],
      launchServiceId: serviceId,
      servicePlaceChoices: [
        {
          serviceId,
          kind: "WORKTREE",
          branch: "feature/billing",
          newBranch: false,
        },
      ],
    });

    // The platform accepts this start, and the browser signs the same action.
    const signed = { ...start!.intent, agentSessionId: start!.agentSessionId };
    const apiInputs = apiStartControllerInputs(signed);
    expect(isControllerActionInputs(apiInputs)).toBe(true);
    expect(uiStartControllerInputs(signed)).toEqual(apiInputs);

    // Before the new request is listed, the dialog already shows the agent working.
    expect(await screen.findByTestId("commit-results")).toBeInTheDocument();
    expect(screen.getByTestId("agent-thinking")).toBeInTheDocument();
    expect(screen.getByTestId("commit-results")).toHaveTextContent(
      "Results stay available under Commit requests on the Changes page.",
    );
  });

  it("recovers a new request's result after its first status read fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderHost();
    await openCommit();
    await waitFor(() =>
      expect(screen.getByTestId("changes-commit-start")).toBeEnabled(),
    );
    let failing = true;
    globalThis.mswServer.use(
      http.get("*/reports/changes/commit-requests", () => {
        if (failing) {
          return HttpResponse.error();
        }
        const [start] = launched.starts;
        const { requestId } = start!.intent.payload!.request as {
          requestId: string;
        };
        return HttpResponse.json({
          data: {
            requests: [
              commitRequest({
                requestId,
                status: "failed",
                reason: "Merge conflict.",
              }),
            ],
          },
        });
      }),
    );

    await user.click(screen.getByTestId("changes-commit-start"));
    // Long enough for the read's own retries to be used up.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(screen.getByTestId("commit-status-error")).toBeInTheDocument();
    expect(screen.getByTestId("commit-status-retry")).toBeEnabled();

    failing = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(screen.getByTestId("commit-request-failed")).toHaveTextContent(
      "Merge conflict.",
    );
    expect(screen.queryByTestId("commit-status-error")).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it("opens on the running commit with the thinking cat and only this request's narration", async () => {
    requests = [
      commitRequest({
        requestId: "r-running",
        status: "running",
        createdAt: "2026-12-15T10:00:00.000Z",
      }),
    ];
    session.messages = [
      narration("before", "2026-12-15T09:59:00.000Z", "An earlier thought"),
      narration("during", "2026-12-15T10:00:05.000Z", "Grouping the client"),
    ];
    renderHost();
    await openCommit();

    expect(await screen.findByTestId("agent-thinking")).toBeInTheDocument();
    expect(screen.getByTestId("thinking-indicator-gif")).toBeInTheDocument();
    expect(screen.getByText("Grouping the client")).toBeInTheDocument();
    expect(screen.queryByText("An earlier thought")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("changes-commit-modal"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("commit-recent-requests"),
    ).not.toBeInTheDocument();
  });

  it("waits for the opening refresh before choosing the view when the cached list is empty", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(
      [
        "reports",
        scope.organizationId,
        "commit-requests",
        scope.projectId,
        null,
      ],
      { requests: [] },
    );
    requests = [
      commitRequest({
        requestId: "r-running",
        status: "running",
        createdAt: "2026-12-15T10:00:00.000Z",
      }),
    ];
    globalThis.mswServer.use(
      http.get("*/reports/changes/commit-requests", async () => {
        await delay(150);
        return HttpResponse.json({ data: { requests } });
      }),
    );
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider theme={createHeyTheme("light")}>
          <I18nextProvider i18n={i18n}>
            <ModalProvider>
              <CommitHost />
            </ModalProvider>
          </I18nextProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    );
    await openCommit();

    expect(await screen.findByTestId("agent-thinking")).toBeInTheDocument();
    expect(
      screen.queryByTestId("changes-commit-modal"),
    ).not.toBeInTheDocument();
  });

  it("lists commits in a bounded table that leaves the uncommitted list and actions outside it", async () => {
    requests = [
      commitRequest({
        commits: [
          {
            reportId: "report-1",
            hash: "3ab81c9e12345678",
            branch: "dev",
            origin: "created",
            subject: "Show agent changes as one list",
            implementReportIds: ["record-1", "record-2"],
            tasks: [{ id: "task-1", title: "Show agent changes" }],
            agentSessions: [],
          },
          {
            reportId: "report-2",
            hash: "91e0b2aa12345678",
            branch: "dev",
            origin: "created",
            subject: "Regenerate OpenAPI client",
            implementReportIds: [],
            tasks: [],
            agentSessions: [],
          },
          {
            reportId: "report-3",
            hash: "5d1c77e012345678",
            branch: "dev",
            origin: "existing",
            subject: "Add Changes page filters",
            implementReportIds: ["record-3"],
            tasks: [],
            agentSessions: [{ id: "session-1", title: "Filters" }],
          },
        ],
        leftUncommitted: [
          { kind: "file", path: "apps/cli/.env.local", reason: "Credentials." },
          {
            kind: "record",
            implementReportId: "11111111-1111-4111-8111-111111111111",
            title: "Record session places at launch",
            reason: "The hook rejected it.",
          },
          {
            kind: "record",
            implementReportId: "22222222-2222-4222-8222-222222222222",
            reason: "No commit contains its edits.",
          },
        ],
        refusedCommands: [
          {
            command: 'git commit --no-verify -m "x"',
            reason: "git commit --no-verify is not allowed.",
          },
        ],
      }),
    ];
    renderHost();
    await openCommit({ requestId: requests[0]!.requestId });

    const rows = await screen.findAllByTestId("commit-result-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("3ab81c9e");
    expect(rows[0]).toHaveTextContent("2 cleared");
    expect(rows[1]).toHaveTextContent("No likely match");
    expect(
      within(rows[2]!).getByTestId("commit-result-existing"),
    ).toBeInTheDocument();

    const scroller = screen.getByTestId("commit-result-table-scroll");
    expect(getComputedStyle(scroller).overflowY).toBe("auto");
    expect(getComputedStyle(scroller).maxHeight).toBe("280px");
    const left = screen.getByTestId("commit-left-uncommitted");
    expect(within(left).getByText("apps/cli/.env.local")).toBeInTheDocument();
    expect(
      within(left).getByText("Record session places at launch"),
    ).toBeInTheDocument();
    // A record whose title is unreadable is still listed, and told apart by its id.
    expect(within(left).getByText(/22222222/u)).toBeInTheDocument();
    const refused = screen.getByTestId("commit-refused-commands");
    expect(refused).toHaveTextContent("--no-verify");
    expect(refused).toHaveTextContent("is not allowed");
    expect(scroller).not.toContainElement(left);
    expect(scroller).not.toContainElement(
      screen.getByTestId("commit-results-close"),
    );
    // A finished request shows its result, not the working indicator.
    expect(screen.queryByTestId("agent-thinking")).not.toBeInTheDocument();
  });

  it("lists records committed without a commit link, even when no commit was made", async () => {
    requests = [
      commitRequest({
        status: "done",
        unlinkedRecords: [
          {
            implementReportId: "11111111-1111-4111-8111-111111111111",
            title: "Tidy up session list empty state",
          },
          { implementReportId: "22222222-2222-4222-8222-222222222222" },
        ],
      }),
    ];
    renderHost();
    await openCommit({ requestId: requests[0]!.requestId });

    const rows = await screen.findAllByTestId("commit-unlinked-record");
    expect(rows[0]).toHaveTextContent("Tidy up session list empty state");
    expect(rows[1]).toHaveTextContent("22222222");
    const list = screen.getByTestId("commit-unlinked");
    expect(getComputedStyle(list).overflowY).toBe("auto");
    expect(screen.queryByTestId("commit-result-table")).not.toBeInTheDocument();
    expect(screen.getByTestId("commit-request-results")).not.toHaveTextContent(
      "No commits yet",
    );
  });

  it("keeps typed instructions through minimize and restore without starting a commit", async () => {
    const user = userEvent.setup();
    renderHost();
    await openCommit();
    await user.type(
      await screen.findByTestId("changes-commit-instructions"),
      "Split the tests out.",
    );

    await user.click(screen.getByTestId("modal-minimize"));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    // Opening Commit changes again restores the same dialog, not a new one.
    await openCommit();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(host?.modalInstances).toHaveLength(1);
    expect(screen.getByTestId("changes-commit-instructions")).toHaveValue(
      "Split the tests out.",
    );

    await user.click(screen.getByTestId("modal-minimize"));
    await user.click(await screen.findByTestId("modal-restore"));
    expect(screen.getByTestId("changes-commit-instructions")).toHaveValue(
      "Split the tests out.",
    );
    expect(launched.starts).toHaveLength(0);
  });

  it("retries a failed request in the same place with the same instructions", async () => {
    const failed = commitRequest({
      requestId: "r-failed",
      status: "failed",
      place: worktree,
      instructions: "Split the tests out.",
      reason: "The working tree has a merge conflict.",
    });
    requests = [failed];
    renderHost();
    await openCommit({ retry: retryOf(failed) });

    await waitFor(() =>
      expect(screen.getByTestId("changes-commit-hint")).toHaveTextContent(
        "Worktree: feature/billing",
      ),
    );
    expect(screen.getByTestId("changes-commit-instructions")).toHaveValue(
      "Split the tests out.",
    );
  });

  it("keeps a selected failure visible behind ten newer requests", async () => {
    const failed = commitRequest({
      requestId: "r-failed",
      status: "failed",
      reason: "Merge conflict.",
    });
    requests = [
      ...Array.from({ length: 10 }, (_, index) =>
        commitRequest({ requestId: `r-newer-${index}` }),
      ),
      failed,
    ];
    renderHost();
    await openCommit({ requestId: failed.requestId });

    expect(
      await screen.findByTestId("commit-request-failed"),
    ).toHaveTextContent("Merge conflict.");
  });

  it("does not replace a retried checkout that was removed", async () => {
    const user = userEvent.setup();
    catalog.otherServices = [
      { id: "88888888-8888-4888-8888-888888888888", name: "web" },
    ];
    const removed = commitRequest({
      status: "failed",
      place: {
        kind: "WORKTREE",
        branch: "feature/removed",
        worktreePath: "/repos/api/removed",
      },
    });
    requests = [removed];
    renderHost();
    await openCommit({ retry: retryOf(removed) });

    expect(
      await screen.findByTestId("commit-place-unavailable"),
    ).toHaveTextContent("api · Worktree: feature/removed");
    const picker = within(
      await screen.findByTestId("changes-commit-place"),
    ).getByRole("combobox");
    expect(screen.getByTestId("changes-commit-start")).toBeDisabled();

    await user.click(picker);
    await user.click(screen.getAllByTestId("changes-commit-place-option")[0]!);
    expect(
      screen.queryByTestId("commit-place-unavailable"),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("changes-commit-start")).toBeEnabled(),
    );
  });
});
