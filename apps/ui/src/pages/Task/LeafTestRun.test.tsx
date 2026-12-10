import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AgentSessionCurrentState } from "@hey-hey/ui-common/api";
import type { AgentSessionLaunchBinding } from "@hey-hey/ui-common/components";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LeafTestRun } from "./LeafTestRun";

const mocks = vi.hoisted(() => ({
  freshness: vi.fn(),
  refreshComparison: vi.fn(),
  launch: vi.fn(),
  resetLaunch: vi.fn(),
  launcher: vi.fn(),
  reports: vi.fn(),
  refetch: vi.fn(),
  markStale: vi.fn(),
  currentState: vi.fn(),
  catalog: vi.fn(),
  sessionReports: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@hey-hey/ui-common/components", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hey-hey/ui-common/components")>()),
  useLaunchAgentSession: mocks.launcher,
  useMachineResolution: () => ({
    selectedMachine: {
      machineId: "local-cli",
      bindings: [{ serviceId: "web" }],
    },
    executionReadyMachines: [{ machineId: "local-cli" }],
    isReady: true,
  }),
  useRuntimeModelCatalog: mocks.catalog,
  buildDefaultSurfaceSelection: () => ({
    provider: "codex",
    model: "model",
    reasoningEffort: null,
  }),
}));

vi.mock("@hey-hey/ui-common/data", () => ({
  useReportHistory: mocks.reports,
  useReports: mocks.sessionReports,
  useAgentSessionCurrentState: mocks.currentState,
  useConfirmTestFreshness: () => vi.fn(),
  useLeafTestFreshness: () => ({
    data: { changedItems: [], scriptState: "OLDER", scriptVersion: "v1" },
    refetch: mocks.refreshComparison,
  }),
  useTestRunFreshness: () => mocks.freshness,
  useServices: () => ({ services: [{ id: "web" }], isLoading: false }),
}));

function view() {
  return (
    <MemoryRouter>
      <LeafTestRun
        organizationId="organization"
        projectId="project"
        taskId="checkout"
        taskName="Checkout"
        preferredServiceIds={[]}
        currentVersion="2026-11-28T10:00:00.000Z"
      />
    </MemoryRouter>
  );
}

describe("Run a leaf Test", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.freshness.mockResolvedValue({
      revision: "v1",
      changedItems: [],
      scriptState: "NONE",
    });
    mocks.reports.mockReturnValue({
      reports: [],
      refetch: mocks.refetch,
      markStale: mocks.markStale,
    });
    mocks.sessionReports.mockReturnValue({
      reports: [],
      isFetched: false,
      isFetching: false,
    });
    mocks.currentState.mockReturnValue({
      currentState: AgentSessionCurrentState.Idle,
      revision: 0,
    });
    mocks.catalog.mockReturnValue({ status: "ready" });
    mocks.launcher.mockReturnValue({
      launch: mocks.launch,
      resetLaunch: mocks.resetLaunch,
    });
  });

  it("shows an older script before a run is requested", () => {
    render(view());
    expect(screen.getByTestId("test-freshness-status")).toHaveTextContent(
      "testRun.scriptOlder",
    );
    expect(mocks.launch).not.toHaveBeenCalled();
  });

  it("requires a new decision when the comparison changes during confirmation", async () => {
    const behind = {
      revision: "v1",
      changedItems: [
        {
          label: "Checkout mockup",
          item: { itemId: "mockup", part: "CONTENT" },
        },
      ],
      scriptState: "OLDER",
      scriptVersion: "old",
    };
    mocks.freshness
      .mockResolvedValueOnce(behind)
      .mockResolvedValue({ ...behind, revision: "v2" });
    mocks.launch.mockResolvedValue({ ok: true, session: { id: "session" } });
    render(view());
    fireEvent.click(screen.getByTestId("test-run-start"));
    fireEvent.click(await screen.findByTestId("test-run-anyway"));
    await waitFor(() => expect(mocks.freshness).toHaveBeenCalledTimes(2));
    expect(mocks.launch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("test-run-anyway"));
    await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
    const binding = mocks.launcher.mock.calls.at(
      -1,
    )![0] as AgentSessionLaunchBinding;
    expect(binding.start.payload("", "conversation")).toMatchObject({
      testRun: { acceptedFreshnessRevision: "v2" },
    });
  });

  it.each(["", "Use the staging app and seeded account."])(
    "launches the Test through the shared agent operation with guidance %j",
    async (guidance) => {
      mocks.launch.mockResolvedValue({
        ok: true,
        session: { id: "run-session" },
      });
      render(view());
      const input = screen
        .getByTestId("test-run-guidance")
        .querySelector("textarea");
      expect(input).not.toBeNull();
      if (input) {
        fireEvent.change(input, { target: { value: guidance } });
      }
      fireEvent.click(screen.getByTestId("test-run-start"));

      await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
      const [request] = mocks.launch.mock.calls[0];
      expect(request.machineId).toBe("local-cli");
      const [binding]: [AgentSessionLaunchBinding] =
        mocks.launcher.mock.calls.at(-1) as [AgentSessionLaunchBinding];
      expect(binding.session).toMatchObject({
        entityId: "checkout",
        launchServiceId: "web",
      });
      expect(binding.start.payload(request.prompt, "conversation")).toEqual({
        promptType: "test_runner",
        testRun: {
          targetItemId: "checkout",
          ...(guidance ? { guidance } : {}),
        },
      });
      await waitFor(() => expect(mocks.resetLaunch).toHaveBeenCalledTimes(1));
    },
  );

  it("links the newest Test report and exposes its failure reason", () => {
    mocks.reports.mockReturnValue({
      refetch: mocks.refetch,
      reports: [
        {
          id: "latest",
          payload: {
            reportType: "TEST_REPORT",
            outcome: "FAILED",
            failureReason: "Place order: confirmation did not appear.",
          },
        },
      ],
    });
    render(view());

    expect(mocks.reports).toHaveBeenCalledWith(
      "organization",
      expect.objectContaining({
        entityType: "TASK",
        entityId: "checkout",
        reportType: "TEST_REPORT",
        limit: 200,
      }),
    );
    const result = screen.getByTestId("test-latest-result");
    expect(result.querySelector("a")).toHaveAttribute(
      "href",
      "/projects/project/reports/latest",
    );
    expect(result).toHaveTextContent(
      "Place order: confirmation did not appear.",
    );
  });
  it("lists past runs from the same reports, marking runs of an older Test version", () => {
    const report = (
      id: string,
      createdAt: string,
      testVersion: string,
      outcome: "PASSED" | "FAILED",
    ) => ({
      id,
      createdAt,
      payload: {
        reportType: "TEST_REPORT",
        testId: "checkout",
        testVersion,
        target: "https://staging.example.com",
        outcome,
        failureReason:
          outcome === "FAILED"
            ? "Place order: confirmation did not appear."
            : null,
      },
    });
    const loadOlder = vi.fn();
    mocks.reports.mockReturnValue({
      isFetched: true,
      markStale: mocks.markStale,
      hasOlder: true,
      loadOlder,
      reports: [
        report(
          "monitor-run",
          "2026-11-30T08:00:00.000Z",
          "2026-11-28T10:00:00.000Z",
          "FAILED",
        ),
        report(
          "single-run",
          "2026-11-21T12:00:00.000Z",
          "2026-11-20T09:00:00.000Z",
          "PASSED",
        ),
      ],
    });
    render(view());

    const entries = screen.getAllByTestId("test-result-history-entry");
    expect(entries.map((entry) => entry.dataset.reportId)).toEqual([
      "monitor-run",
      "single-run",
    ]);
    expect(
      entries[1]!.querySelector(
        '[data-testid="test-result-history-report-link"]',
      ),
    ).toHaveAttribute("href", "/projects/project/reports/single-run");
    expect(
      entries.map(
        (entry) =>
          !!entry.querySelector(
            '[data-testid="test-result-history-older-version"]',
          ),
      ),
    ).toEqual([false, true]);

    fireEvent.click(screen.getByTestId("test-result-history-load-older"));
    expect(loadOlder).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "refreshes the latest result once at settlement when the run has a report: %s",
    async (hasReport) => {
      mocks.launch.mockResolvedValue({
        ok: true,
        session: { id: "run-session" },
      });
      const { rerender } = render(view());
      fireEvent.click(screen.getByTestId("test-run-start"));
      await screen.findByTestId("test-run-session-link");

      expect(mocks.currentState).toHaveBeenLastCalledWith(
        "organization",
        "project",
        "run-session",
      );
      expect(mocks.markStale).not.toHaveBeenCalled();

      // The first observation can arrive after a short run already ended.
      mocks.currentState.mockReturnValue({
        currentState: AgentSessionCurrentState.Idle,
        revision: 2,
      });
      mocks.reports.mockReturnValue({
        reports: [
          {
            id: "newer-result",
            sourceExecutionId: "other-session",
            payload: { reportType: "TEST_REPORT", outcome: "PASSED" },
          },
        ],
        refetch: mocks.refetch,
        markStale: mocks.markStale,
      });
      rerender(view());
      await waitFor(() => expect(mocks.markStale).toHaveBeenCalledTimes(1));
      expect(mocks.sessionReports).toHaveBeenLastCalledWith(
        "organization",
        expect.objectContaining({
          entityType: "AGENT_SESSION",
          entityId: "run-session",
          reportType: "TEST_REPORT",
          enabled: true,
        }),
      );
      expect(
        screen.queryByTestId("test-run-ended-without-report"),
      ).not.toBeInTheDocument();

      mocks.sessionReports.mockReturnValue({
        reports: hasReport ? [{ id: "run-result" }] : [],
        isFetched: true,
        isFetching: false,
      });
      rerender(view());
      expect(
        screen.getByTestId("test-latest-result").querySelector("a"),
      ).toHaveAttribute("href", "/projects/project/reports/newer-result");
      if (hasReport) {
        expect(
          screen.queryByTestId("test-run-ended-without-report"),
        ).not.toBeInTheDocument();
      } else {
        expect(
          screen.getByTestId("test-run-ended-without-report"),
        ).toBeVisible();
      }
      expect(mocks.markStale).toHaveBeenCalledTimes(1);
      expect(mocks.refetch).not.toHaveBeenCalled();
    },
  );

  it("shows the CLI's catalog error when Run is unavailable", () => {
    mocks.catalog.mockReturnValue({
      status: "error",
      error: "The CLI could not read its model catalog.",
    });
    render(view());
    expect(screen.getByTestId("test-run-start")).toBeDisabled();
    expect(screen.getByTestId("test-run-catalog-error")).toHaveTextContent(
      "The CLI could not read its model catalog.",
    );
  });
});
