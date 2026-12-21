import type { ReportDto, TestReportPayload } from "../api";

/** How many past runs a Test's history reads at a time. */
export const TEST_HISTORY_PAGE_SIZE = 200;

/** One past run of a Test, read from the Test report it recorded. */
export interface TestHistoryEntry {
  reportId: string;
  ranAt: string;
  /** What the run observed it ran against; null when it reached no target. */
  target: string | null;
  testVersion: string;
  outcome: TestReportPayload["outcome"];
  /** The run used a version of the Test older than the current one. */
  isOlderVersion: boolean;
  /** The person who gave this verdict, or null when an agent ran the Test. */
  checkedByUserId: string | null;
}

export const readTestReport = (report: ReportDto): TestReportPayload | null =>
  report.payload.reportType === "TEST_REPORT" ? report.payload : null;

const millis = (value: string | Date): number => new Date(value).getTime();

/**
 * A Test's past results, newest first, from every Test report recorded for it,
 * whether a person gave the verdict or an agent ran it alone or in a Test
 * monitor. `currentVersion` is the
 * Test's last-updated time, the same value a run records as its Test version.
 */
export const buildTestHistory = (
  reports: readonly ReportDto[],
  currentVersion: string | Date | undefined,
): TestHistoryEntry[] => {
  const current =
    currentVersion === undefined ? undefined : millis(currentVersion);

  const entries = reports.flatMap((report): TestHistoryEntry[] => {
    const payload = readTestReport(report);
    if (!payload) {
      return [];
    }

    return [
      {
        reportId: report.id,
        ranAt: report.createdAt,
        target: payload.target,
        testVersion: payload.testVersion,
        outcome: payload.outcome,
        isOlderVersion:
          current !== undefined && millis(payload.testVersion) < current,
        checkedByUserId: payload.checkedBy?.userId ?? null,
      },
    ];
  });

  return entries.sort((a, b) => millis(b.ranAt) - millis(a.ranAt));
};

export type SuiteTestOutcome =
  "PASSED" | "FAILED" | "SETUP_NEEDED" | "INCOMPLETE" | "EMPTY";

/** A suite's result, derived from the latest result of each of its leaves. */
export interface SuiteTestResult {
  outcome: SuiteTestOutcome;
  total: number;
  passed: number;
  failed: number;
  /** Leaves whose latest result is Setup needed. */
  setupNeeded: number;
  /** Leaves with no recorded result. */
  notRun: number;
}

/**
 * A suite fails when any leaf's latest result failed and passes only when every
 * leaf's latest result passed. Otherwise it needs setup when any leaf needs
 * setup, or is incomplete, counting the leaves that have no result. A suite
 * with no leaves has no result to show.
 */
export const deriveSuiteTestResult = (
  leafIds: readonly string[],
  latestOutcomeByLeaf: ReadonlyMap<string, TestReportPayload["outcome"]>,
): SuiteTestResult => {
  const outcomes = leafIds.map((id) => latestOutcomeByLeaf.get(id));
  const count = (outcome: TestReportPayload["outcome"]) =>
    outcomes.filter((leaf) => leaf === outcome).length;
  const passed = count("PASSED");
  const failed = count("FAILED");
  const setupNeeded = count("SETUP_NEEDED");
  const total = leafIds.length;
  const notRun = total - passed - failed - setupNeeded;
  const counts = { total, passed, failed, setupNeeded, notRun };

  if (total === 0) {
    return { outcome: "EMPTY", ...counts };
  }

  if (failed > 0) {
    return { outcome: "FAILED", ...counts };
  }

  if (passed === total) {
    return { outcome: "PASSED", ...counts };
  }

  if (setupNeeded > 0) {
    return { outcome: "SETUP_NEEDED", ...counts };
  }

  return { outcome: "INCOMPLETE", ...counts };
};

/** Translation key for a Test's latest result chip, given its outcome. */
export const latestTestOutcomeLabel = {
  PASSED: "testPage.latestPassed",
  FAILED: "testPage.latestFailed",
  SETUP_NEEDED: "testPage.latestSetupNeeded",
} as const satisfies Record<TestReportPayload["outcome"], string>;

/** Chip colour for a Test result. Setup needed is never shown as a pass or a failure. */
export const testOutcomeColor = {
  PASSED: "success",
  FAILED: "error",
  SETUP_NEEDED: "warning",
} as const satisfies Record<TestReportPayload["outcome"], string>;
