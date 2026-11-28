import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@hey-hey/ui-common/i18n";
import {
  AgentOperationProvider,
  type AgentOperationDependencies,
} from "@hey-hey/ui-common/components";
import {
  AuthorizationProtocolVersion,
  CurrentControllerMachineEligibilityState,
  MachineExecutionReadinessState,
  type MachineDto,
  type ProjectChangeCommitTarget,
} from "@hey-hey/contracts/api";
import { fetchRuntimeModelCatalog } from "../../../../../packages/ui-common/src/data/collections/runtimeModelCatalog";
import { renderWithQueryClient } from "../../test/renderWithQueryClient";
import {
  serveTriageMachines,
  triageCatalog,
} from "../../test/openItemsTriageStart";
import { CommitChangesModal } from "./CommitChangesModal";

// The CLI catalog read and the operation transport are the boundaries; the
// machine list, outcome reads, pickers and partition logic are real.
vi.mock(
  "../../../../../packages/ui-common/src/data/collections/runtimeModelCatalog",
  () => ({ fetchRuntimeModelCatalog: vi.fn() }),
);

const machine = (
  machineId: string,
  name: string,
  pairedAt: string,
  executionReadiness: MachineExecutionReadinessState = MachineExecutionReadinessState.Ready,
): MachineDto => ({
  machineId,
  name,
  pairedAt,
  active: true,
  authorizationProtocolVersion: AuthorizationProtocolVersion.NUMBER_2,
  executionReadiness,
  currentControllerCredentialId: null,
  currentControllerEligibility:
    CurrentControllerMachineEligibilityState.Eligible,
});

const studio = machine("machine-studio", "Studio Mac", "2026-11-20T00:00:00Z");
const macbook = machine(
  "machine-macbook",
  "MacBook Pro",
  "2026-01-01T00:00:00Z",
);
const offline = machine(
  "machine-offline",
  "Old Mac",
  "2026-02-01T00:00:00Z",
  MachineExecutionReadinessState.Disconnected,
);

const dev = { kind: "MAIN_FOLDER", branch: "dev" } as const;
const myBranch = { kind: "MAIN_FOLDER", branch: "my-branch" } as const;

const target = (
  id: string,
  overrides: Partial<ProjectChangeCommitTarget>,
): ProjectChangeCommitTarget => ({
  agentSessionId: `session-${id}`,
  serviceId: "service-hey-hey",
  serviceName: "hey-hey",
  subject: "TASK",
  title: `Task ${id}`,
  machineId: macbook.machineId,
  provider: "claude",
  providerRunId: `provider-${id}`,
  conversationId: `conversation-${id}`,
  fileCount: 2,
  implementReportIds: [`report-${id}`],
  pendingPlace: { status: "recorded", place: dev },
  activePlace: dev,
  ...overrides,
});

const targets: ProjectChangeCommitTarget[] = [
  target("task", { title: "Show agent changes as one list" }),
  target("named", {
    subject: "CONVERSATION",
    title: "Tidy CLI help",
    fileCount: 3,
  }),
  target("unnamed", { subject: "CONVERSATION", title: null, fileCount: 1 }),
  target("branch", {
    title: "Rework the header",
    pendingPlace: { status: "recorded", place: myBranch },
    activePlace: myBranch,
  }),
  target("studio", { title: "Studio work", machineId: studio.machineId }),
  target("offline", { title: "Offline work", machineId: offline.machineId }),
  target("no-machine", { title: "Unknown machine work", machineId: null }),
  target("mixed", { title: "Mixed work", pendingPlace: { status: "mixed" } }),
  target("unknown", {
    title: "Legacy work",
    pendingPlace: { status: "unknown" },
  }),
  target("moved", { title: "Moved work", activePlace: myBranch }),
];

const accepted = (messageId: string) =>
  ({
    state: "accepted",
    messageId,
    triggerMessageId: `trigger-${messageId}`,
  }) as const;

const renderModal = (
  submitMessage: AgentOperationDependencies["submitMessage"],
) => {
  const dependencies: AgentOperationDependencies = {
    startSession: vi.fn(),
    submitMessage,
    reconcile: vi.fn(),
    requestSubagent: vi.fn(),
    fingerprintStart: vi.fn(),
    fingerprintMessage: async () => "fingerprint",
  };
  const onCommitted = vi.fn();
  const onClose = vi.fn();
  renderWithQueryClient(
    <I18nextProvider i18n={i18n}>
      <AgentOperationProvider dependencies={dependencies}>
        <CommitChangesModal
          organizationId="org"
          projectId="project"
          onClose={onClose}
          targets={targets}
          hasMore={false}
          loadFailed={false}
          readFreshTargets={async () => targets}
          onCommitted={onCommitted}
        />
      </AgentOperationProvider>
    </I18nextProvider>,
  );
  return { onCommitted, onClose };
};

beforeEach(() => {
  localStorage.clear();
  serveTriageMachines([studio, macbook, offline]);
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

const rowTitles = (rows: HTMLElement[]) =>
  rows.map((row) => within(row).getAllByText(/./)[0]!.textContent);

describe("Commit changes modal", () => {
  it("previews one machine and one place, with everything else as External work", async () => {
    const user = userEvent.setup();
    renderModal(vi.fn());

    // The machine that ran the most listed sessions is chosen, not the newest one.
    await waitFor(() =>
      expect(screen.getAllByTestId("commit-target-row")).toHaveLength(3),
    );
    expect(screen.getByTestId("bulk-commit-place")).toHaveTextContent("dev");
    expect(rowTitles(screen.getAllByTestId("commit-target-row"))).toEqual([
      "Show agent changes as one list",
      "Tidy CLI help",
      "Entity Conversation",
    ]);
    expect(
      screen
        .getAllByTestId("commit-target-detail")
        .map((node) => node.textContent),
    ).toEqual(["2 files", "Entity Conversation · 3 files", "1 files"]);

    // External work is collapsed until opened.
    expect(
      screen.queryByTestId("commit-external-list"),
    ).not.toBeInTheDocument();
    await user.click(screen.getByTestId("commit-external-toggle"));
    const external = within(screen.getByTestId("commit-external-list"));
    const reasonFor = (title: string) =>
      external.getByText(title).closest("[data-testid='commit-external-row']")!
        .textContent;
    expect(reasonFor("Rework the header")).toContain("Made in ⎇ my-branch");
    expect(reasonFor("Studio work")).toContain("Another machine: Studio Mac");
    expect(reasonFor("Offline work")).toContain(
      "Its machine is not ready: Old Mac",
    );
    expect(reasonFor("Unknown machine work")).toContain("was not recorded");
    expect(reasonFor("Mixed work")).toContain(
      "span more than one branch or worktree",
    );
    expect(reasonFor("Legacy work")).toContain(
      "have no recorded branch or worktree",
    );
    expect(reasonFor("Moved work")).toContain("now works in ⎇ my-branch");

    // Choosing the other branch commits only its work.
    await user.click(
      within(screen.getByTestId("bulk-commit-place")).getByRole("combobox"),
    );
    const options = screen.getAllByTestId("bulk-commit-place-option");
    expect(options.map((option) => option.textContent)).toEqual([
      "⎇ dev",
      "⎇ my-branch",
    ]);
    await user.click(options[1]!);
    expect(rowTitles(screen.getAllByTestId("commit-target-row"))).toEqual([
      "Rework the header",
    ]);
  });

  it("commits one target at a time on the chosen machine and reports each outcome", async () => {
    const user = userEvent.setup();
    let failedOnce = false;
    globalThis.mswServer.use(
      http.get("*/reports/changes/commit-outcome", ({ request }) => {
        const sessionId = new URL(request.url).searchParams.get(
          "agentSessionId",
        );
        if (sessionId === "session-task") {
          return HttpResponse.json({
            data: { status: "committed", hash: "3ab81c9e1234", branch: "dev" },
          });
        }
        if (sessionId === "session-named") {
          return HttpResponse.json({
            data: {
              status: "skipped",
              reason: "Nothing is left to commit for this Service.",
            },
          });
        }
        if (!failedOnce) {
          failedOnce = true;
          return HttpResponse.json({
            data: {
              status: "failed",
              reason: "The working tree has a merge conflict.",
            },
          });
        }
        return HttpResponse.json({
          data: { status: "committed", hash: "7c2f40d1aaaa", branch: "dev" },
        });
      }),
    );
    const sent: string[] = [];
    const submitMessage = vi.fn<AgentOperationDependencies["submitMessage"]>(
      async (operation) => {
        sent.push(operation.input.agentSessionId);
        return {
          operationId: operation.operationId,
          kind: "submit_message",
          fingerprint: operation.fingerprint,
          ...accepted(
            `request-${operation.input.agentSessionId}-${sent.length}`,
          ),
        };
      },
    );
    const { onCommitted } = renderModal(submitMessage);

    await waitFor(() =>
      expect(screen.getByTestId("bulk-commit-confirm")).toBeEnabled(),
    );
    await user.type(
      screen.getByTestId("bulk-commit-instructions"),
      "Mention the task",
    );
    await user.click(screen.getByTestId("bulk-commit-confirm"));

    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("commit-result-status")
          .map((node) => node.dataset.status),
      ).toEqual(["committed", "skipped", "failed"]),
    );
    expect(screen.getByTestId("commit-result-hash")).toHaveTextContent(
      "3ab81c9e",
    );
    expect(sent).toEqual(["session-task", "session-named", "session-unnamed"]);
    for (const [operation] of submitMessage.mock.calls) {
      expect(operation.input.machineId).toBe(macbook.machineId);
      expect(operation.input.intent.data.agentInput).toMatchObject({
        promptType: "commit",
        userMessage: "Mention the task",
        scope: { serviceId: "service-hey-hey", place: dev },
      });
    }
    // Each send carries the records the user confirmed and its own request id.
    const scopes = submitMessage.mock.calls.map(
      ([operation]) => operation.input.intent.data.agentInput?.scope,
    );
    expect(scopes.map((scope) => scope?.implementReportIds)).toEqual([
      ["report-task"],
      ["report-named"],
      ["report-unnamed"],
    ]);
    expect(new Set(scopes.map((scope) => scope?.requestId)).size).toBe(3);
    expect(onCommitted).toHaveBeenCalledTimes(1);

    // Retry applies only to the failed row.
    expect(screen.getAllByTestId("commit-result-retry")).toHaveLength(1);
    await user.click(screen.getByTestId("commit-result-retry"));
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("commit-result-status")
          .map((node) => node.dataset.status),
      ).toEqual(["committed", "skipped", "committed"]),
    );
    expect(sent).toEqual([
      "session-task",
      "session-named",
      "session-unnamed",
      "session-unnamed",
    ]);
    // A retry is a new request, so it can never read the failed attempt's result.
    const [, , failedAttempt, retried] = submitMessage.mock.calls.map(
      ([operation]) => operation.input.intent.data.agentInput?.scope?.requestId,
    );
    expect(retried).not.toBe(failedAttempt);
  });

  it("cannot be closed while confirmed commits are still on their way", async () => {
    const user = userEvent.setup();
    let firstDone = false;
    globalThis.mswServer.use(
      http.get("*/reports/changes/commit-outcome", ({ request }) => {
        const sessionId = new URL(request.url).searchParams.get(
          "agentSessionId",
        );
        return HttpResponse.json({
          data:
            sessionId !== "session-task" || firstDone
              ? { status: "committed", hash: "3ab81c9e1234", branch: "dev" }
              : { status: "pending" },
        });
      }),
    );
    const submitMessage = vi.fn<AgentOperationDependencies["submitMessage"]>(
      async (operation) => ({
        operationId: operation.operationId,
        kind: "submit_message",
        fingerprint: operation.fingerprint,
        ...accepted(`request-${operation.input.agentSessionId}`),
      }),
    );
    const { onClose } = renderModal(submitMessage);

    await waitFor(() =>
      expect(screen.getByTestId("bulk-commit-confirm")).toBeEnabled(),
    );
    await user.click(screen.getByTestId("bulk-commit-confirm"));
    await waitFor(() => expect(submitMessage).toHaveBeenCalledTimes(1));

    // The first commit is waiting and the others are not yet sent: no way out.
    expect(screen.getByTestId("commit-results-close")).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("commit-results")).toBeInTheDocument();

    firstDone = true;
    await waitFor(
      () =>
        expect(
          screen
            .getAllByTestId("commit-result-status")
            .map((node) => node.dataset.status),
        ).toEqual(["committed", "committed", "committed"]),
      { timeout: 10_000 },
    );
    // Every confirmed target was sent before the dialog could close.
    expect(submitMessage).toHaveBeenCalledTimes(3);

    await user.click(screen.getByTestId("commit-results-close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  }, 20_000);

  it("says when a result cannot be read and checks again without sending the commit again", async () => {
    const user = userEvent.setup();
    let readable = false;
    const readRequestIds: string[] = [];
    globalThis.mswServer.use(
      http.get("*/reports/changes/commit-outcome", ({ request }) => {
        readRequestIds.push(
          new URL(request.url).searchParams.get("requestId") ?? "",
        );
        return readable
          ? HttpResponse.json({
              data: {
                status: "committed",
                hash: "3ab81c9e1234",
                branch: "dev",
              },
            })
          : HttpResponse.json({ message: "unavailable" }, { status: 500 });
      }),
    );
    const submitMessage = vi.fn<AgentOperationDependencies["submitMessage"]>(
      async (operation) => ({
        operationId: operation.operationId,
        kind: "submit_message",
        fingerprint: operation.fingerprint,
        ...accepted(`request-${operation.input.agentSessionId}`),
      }),
    );
    renderModal(submitMessage);

    await waitFor(() =>
      expect(screen.getByTestId("bulk-commit-confirm")).toBeEnabled(),
    );
    await user.click(screen.getByTestId("bulk-commit-confirm"));

    await waitFor(
      () =>
        expect(screen.getByTestId("commit-result-unreadable")).toBeVisible(),
      { timeout: 10_000 },
    );
    const sentScope =
      submitMessage.mock.calls[0]![0].input.intent.data.agentInput?.scope;
    expect(readRequestIds.every((id) => id === sentScope?.requestId)).toBe(
      true,
    );
    // The queue does not move on while the first result is unknown, and since
    // it is stopped the dialog can be closed rather than trap the user.
    expect(submitMessage).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("commit-results-close")).toBeEnabled();

    readable = true;
    await user.click(screen.getByTestId("commit-result-check-again"));

    await waitFor(() =>
      expect(screen.getByTestId("commit-result-hash")).toHaveTextContent(
        "3ab81c9e",
      ),
    );
    expect(submitMessage.mock.calls[0]![0].input.agentSessionId).toBe(
      "session-task",
    );
    expect(
      submitMessage.mock.calls.filter(
        ([operation]) => operation.input.agentSessionId === "session-task",
      ),
    ).toHaveLength(1);
  }, 20_000);
});
