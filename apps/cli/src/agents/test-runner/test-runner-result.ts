import type {
  MonitorNodeResultReportPayload,
  TestReportPayload,
} from '@hey-hey/contracts/api/models';
import type { FinishedTestRun, TestRunBlocker } from './test-run-progress';

type ExecutedScript = NonNullable<FinishedTestRun['conclusion']['script']>;

const originNotes = {
  FOUND: 'Used the script already where the run worked.',
  BROUGHT_OVER: 'Brought the script over from its recorded commit.',
  WRITTEN: 'Wrote the script during this run.',
} as const satisfies Record<NonNullable<ExecutedScript['origin']>, string>;

/** Where the script came from. A run saved before that was recorded could only reuse or write one. */
const originOf = (run: FinishedTestRun, script: ExecutedScript) => {
  const wrote = run.test.regenerate || run.test.freshness?.scriptState === 'NONE';
  return script.origin ?? (wrote ? 'WRITTEN' : 'FOUND');
};

function checkScriptProvenance(run: FinishedTestRun): string | null {
  const { freshness, regenerate, testVersion } = run.test;
  if (!freshness) {
    return null;
  }

  const { script } = run.conclusion;
  if (!script) {
    return 'No script was recorded for this run.';
  }

  const origin = originOf(run, script);
  if (regenerate && origin !== 'WRITTEN') {
    return 'The run was asked to regenerate the script but did not write one.';
  }
  if (origin === 'BROUGHT_OVER' && !freshness.scriptCommit) {
    return 'The script was reported as brought over, but the check before the run had no recorded commit.';
  }
  if (
    origin === 'WRITTEN' &&
    (script.wordingFingerprint !== freshness.wordingFingerprint ||
      script.testVersion !== testVersion)
  ) {
    return 'The generated script provenance does not match the captured Test wording and version.';
  }
  return null;
}

/**
 * Says when a script the run did not write came from other Test wording than the one that ran. Read
 * from the script itself: the check before the run cannot see the branch the run works on.
 */
function describeScriptWording(run: FinishedTestRun): string | null {
  const { freshness } = run.test;
  const { script } = run.conclusion;
  if (!freshness || !script || originOf(run, script) === 'WRITTEN') {
    return null;
  }

  if (script.wordingFingerprint) {
    return script.wordingFingerprint === freshness.wordingFingerprint
      ? null
      : `Script came from older Test version ${script.testVersion}.`;
  }

  // Scripts from before wording was recorded are matched by version in the check before the run.
  const checkedAsCurrent =
    freshness.scriptState === 'CURRENT' && freshness.scriptVersion === script.testVersion;
  return checkedAsCurrent ? null : 'Script source wording was unverified.';
}

const toReportedScript = ({
  path,
  commit,
  testVersion,
  wordingFingerprint,
  origin,
}: ExecutedScript): NonNullable<TestReportPayload['script']> => ({
  path,
  testVersion,
  ...(commit ? { commit } : {}),
  ...(wordingFingerprint ? { wordingFingerprint } : {}),
  ...(origin ? { origin } : {}),
});

const describeScript = ({ path, commit, testVersion, origin }: ExecutedScript): string => {
  const place = commit ? `at ${commit}` : 'not saved to a branch';
  const reference = `Script: ${path} ${place} (Test version ${testVersion}).`;
  return origin ? `${originNotes[origin]}\n${reference}` : reference;
};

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

/** A pass that needed a workaround says so wherever the result is read. */
const describeCheck = ({ outcome, detail, workaround }: FinishedTestRun['results'][number]) =>
  outcome === 'PASSED' && workaround
    ? `Passed only with a workaround. The application still needs fixing: ${workaround}\n${detail}`
    : detail;

const describeWorkarounds = ({ results }: FinishedTestRun): string | null => {
  const workarounds = results.flatMap(({ outcome, workaround }) =>
    outcome === 'PASSED' && workaround ? [workaround] : [],
  );
  return workarounds.length > 0
    ? `This run used a workaround. The application still needs fixing: ${[...new Set(workarounds)].join(' ')}`
    : null;
};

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
      detail: result ? describeCheck(result) : 'No outcome was recorded.',
    };
  });
  const failed = steps.find((step) => step.outcome === 'FAILED');
  const incomplete = steps.find((step) => step.outcome === 'NOT_RUN');
  const { script } = run.conclusion;
  const { freshness, regenerate } = run.test;
  const provenanceError = checkScriptProvenance(run);
  const failureReason = failed
    ? `${failed.name}: ${failed.detail}`
    : (run.conclusion.failureReason ??
      provenanceError ??
      (incomplete ? `${incomplete.name}: ${incomplete.detail}` : null) ??
      (!run.checklist.length ? 'No Test checklist was registered.' : null) ??
      (target === null ? 'No execution target was observed.' : null));

  const summary = failureReason ?? 'All Test steps and the expected outcome passed.';
  const { ranAnyway } = run.test;
  const review =
    freshness && (ranAnyway || (regenerate && freshness.changedItems.length))
      ? [
          ranAnyway
            ? 'Ran anyway after the pre-run check.'
            : 'Regenerated the script and ran while the Test needed review.',
          ...freshness.changedItems.map(({ label }) => `Changed: ${label}.`),
        ].join(' ')
      : null;
  const warning = [describeWorkarounds(run), review, describeScriptWording(run)]
    .filter(Boolean)
    .join(' ');
  const annotatedSummary = [warning, summary, script ? describeScript(script) : null]
    .filter(Boolean)
    .join('\n');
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
    ...(freshness && script && !provenanceError ? { script: toReportedScript(script) } : {}),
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
