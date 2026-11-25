import type {
  MonitorNodeResultReportPayload,
  TestReportPayload,
} from '@hey-hey/contracts/api/models';
import type { FinishedTestRun } from './test-run-progress';

export function buildTestRunReports(run: FinishedTestRun) {
  const { testId, testVersion, requirements, guidance } = run.test;
  const { target, evidence } = run.conclusion;
  const outcomes = new Map(run.results.map((result) => [result.checkId, result]));
  const steps = run.checklist.map((check) => {
    const result = outcomes.get(check.id);
    return {
      name: check.text,
      outcome: result?.outcome ?? ('NOT_RUN' as const),
      detail: result?.detail ?? 'No outcome was recorded.',
    };
  });
  const failed = steps.find((step) => step.outcome === 'FAILED');
  const incomplete = steps.find((step) => step.outcome === 'NOT_RUN');
  const failureReason = failed
    ? `${failed.name}: ${failed.detail}`
    : (run.conclusion.failureReason ??
      (incomplete ? `${incomplete.name}: ${incomplete.detail}` : null) ??
      (!run.checklist.length ? 'No Test checklist was registered.' : null) ??
      (target === null ? 'No execution target was observed.' : null));

  const summary = failureReason ?? 'All Test steps and the expected outcome passed.';
  const report = {
    testId,
    testVersion,
    requirements,
    guidance,
    target,
    evidence,
    steps,
    reportType: 'TEST_REPORT',
    summary,
    outcome: failureReason === null ? 'PASSED' : 'FAILED',
    failureReason,
  } satisfies TestReportPayload;

  const verdict = {
    reportType: 'MONITOR_NODE_RESULT',
    summary,
    nodeId: testId,
    outcome: failureReason === null ? 'ACCEPTED' : 'FAILED',
    reason: summary,
  } satisfies MonitorNodeResultReportPayload;

  return { report, verdict };
}
