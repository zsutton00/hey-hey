import type {
  MonitorNodeResultReportPayload,
  TestReportPayload,
} from '@hey-hey/contracts/api/models';
import type { FinishedTestRun, TestRunBlocker } from './test-run-progress';

function checkScriptProvenance(run: FinishedTestRun): string | null {
  const { freshness, regenerate } = run.test;
  if (!freshness) {
    return null;
  }
  const { script } = run.conclusion;
  if (!script) {
    return 'No committed script was recorded for this run.';
  }
  if (regenerate || freshness.scriptState === 'NONE') {
    return script.wordingFingerprint === freshness.wordingFingerprint &&
      script.testVersion === run.test.testVersion
      ? null
      : 'The generated script provenance does not match the captured Test wording and version.';
  }
  if (
    !freshness.scriptCommit ||
    script.commit !== freshness.scriptCommit ||
    script.path !== freshness.scriptPath ||
    script.testVersion !== freshness.scriptVersion
  ) {
    return 'The script executed does not match the provenance checked before launch.';
  }
  return null;
}

/**
 * What a Test monitor records for a run something other than setup blocked. There is no Test report,
 * so the Test keeps its previous result.
 */
export const buildNotRunResult = (testId: string, { reason, step }: TestRunBlocker) =>
  ({
    reportType: 'MONITOR_NODE_RESULT',
    summary: `Not run: ${reason}`,
    nodeId: testId,
    outcome: 'NOT_RUN',
    reason,
    step,
  }) satisfies MonitorNodeResultReportPayload;

/**
 * A run whose Service has no working test setup never executed, so both its Test result and its
 * node result are Setup needed, never a pass or a failure.
 */
function buildSetupNeededReports(run: FinishedTestRun, reason: string) {
  const { testId, testVersion, requirements, guidance } = run.test;
  const summary = `Setup needed: ${reason}`;
  const report = {
    testId,
    testVersion,
    requirements,
    guidance,
    target: null,
    evidence: [],
    steps: [],
    reportType: 'TEST_REPORT',
    summary,
    outcome: 'SETUP_NEEDED',
    failureReason: reason,
  } satisfies TestReportPayload;

  const verdict = {
    reportType: 'MONITOR_NODE_RESULT',
    summary,
    nodeId: testId,
    outcome: 'SETUP_NEEDED',
    reason,
  } satisfies MonitorNodeResultReportPayload;

  return { report, verdict };
}

export function buildTestRunReports(run: FinishedTestRun) {
  const { setupNeeded } = run.conclusion;
  if (setupNeeded) {
    return buildSetupNeededReports(run, setupNeeded);
  }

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
  const { script } = run.conclusion;
  const { freshness, regenerate } = run.test;
  const generating = regenerate || freshness?.scriptState === 'NONE';
  const provenanceError = checkScriptProvenance(run);
  const failureReason = failed
    ? `${failed.name}: ${failed.detail}`
    : (run.conclusion.failureReason ??
      provenanceError ??
      (incomplete ? `${incomplete.name}: ${incomplete.detail}` : null) ??
      (!run.checklist.length ? 'No Test checklist was registered.' : null) ??
      (target === null ? 'No execution target was observed.' : null));

  const summary = failureReason ?? 'All Test steps and the expected outcome passed.';
  const scriptReference = script
    ? `Script: ${script.path} at ${script.commit} (Test version ${script.testVersion}).`
    : null;
  const { ranAnyway } = run.test;
  const warning =
    freshness && (ranAnyway || (regenerate && freshness.changedItems.length))
      ? [
          ranAnyway
            ? 'Ran anyway after the pre-run check.'
            : 'Regenerated the script and ran while the Test needed review.',
          ...freshness.changedItems.map(({ label }) => `Changed: ${label}.`),
          ...(!run.test.regenerate && freshness.scriptState === 'OLDER'
            ? [`Script came from older Test version ${freshness.scriptVersion}.`]
            : []),
          ...(!run.test.regenerate && freshness.scriptState === 'UNKNOWN'
            ? ['Script source wording was unverified.']
            : []),
        ].join(' ')
      : null;
  const annotatedSummary = [warning, summary, scriptReference].filter(Boolean).join('\n');
  const report = {
    testId,
    testVersion,
    requirements,
    guidance,
    target,
    evidence,
    ...(run.conclusion.keptMedia ? { media: run.conclusion.keptMedia } : {}),
    steps,
    reportType: 'TEST_REPORT',
    ...(freshness ? { freshness, ranAnyway: ranAnyway ?? false } : {}),
    ...(generating && !provenanceError && script?.wordingFingerprint
      ? { script: { ...script, wordingFingerprint: script.wordingFingerprint } }
      : {}),
    summary: annotatedSummary,
    outcome: failureReason === null ? 'PASSED' : 'FAILED',
    failureReason,
  } satisfies TestReportPayload;

  const verdict = {
    reportType: 'MONITOR_NODE_RESULT',
    summary: warning ? `${warning}\n${summary}` : summary,
    nodeId: testId,
    outcome: failureReason === null ? 'ACCEPTED' : 'FAILED',
    reason: summary,
  } satisfies MonitorNodeResultReportPayload;

  return { report, verdict };
}
