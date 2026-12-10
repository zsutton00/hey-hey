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
}

export const readTestReport = (report: ReportDto): TestReportPayload | null =>
  report.payload.reportType === "TEST_REPORT" ? report.payload : null;

const millis = (value: string | Date): number => new Date(value).getTime();

/**
 * A Test's past runs, newest first, from every Test report recorded for it,
 * whether by a single-Test run or a Test monitor. `currentVersion` is the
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
      },
    ];
  });

  return entries.sort((a, b) => millis(b.ranAt) - millis(a.ranAt));
};

export type SuiteTestOutcome = "PASSED" | "FAILED" | "INCOMPLETE" | "EMPTY";

/** A suite's result, derived from the latest result of each of its leaves. */
export interface SuiteTestResult {
  outcome: SuiteTestOutcome;
  total: number;
  passed: number;
  failed: number;
  /** Leaves with no recorded result. */
  notRun: number;
}

/**
 * A suite fails when any leaf's latest result failed and passes only when every
 * leaf's latest result passed. Otherwise it is incomplete, counting the leaves
 * that have no result. A suite with no leaves has no result to show.
 */
export const deriveSuiteTestResult = (
  leafIds: readonly string[],
  latestOutcomeByLeaf: ReadonlyMap<string, TestReportPayload["outcome"]>,
): SuiteTestResult => {
  const outcomes = leafIds.map((id) => latestOutcomeByLeaf.get(id));
  const passed = outcomes.filter((outcome) => outcome === "PASSED").length;
  const failed = outcomes.filter((outcome) => outcome === "FAILED").length;
  const total = leafIds.length;
  const notRun = total - passed - failed;
  const counts = { total, passed, failed, notRun };

  if (total === 0) {
    return { outcome: "EMPTY", ...counts };
  }

  if (failed > 0) {
    return { outcome: "FAILED", ...counts };
  }

  if (passed === total) {
    return { outcome: "PASSED", ...counts };
  }

  return { outcome: "INCOMPLETE", ...counts };
};
