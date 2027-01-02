import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod/v4';
import { TestReportMediaType, type TestReportMedia } from '@hey-hey/contracts/api/models';
import { writeJsonFileAtomic } from '../../agent-runtime/credentials/storage/fileUtils';
import { resolveBaseDir } from '../../session/paths';

const text = z.string().trim().min(1);

const testSnapshot = z.strictObject({
  testId: z.uuid(),
  testVersion: z.iso.datetime({ offset: true }),
  name: z.string(),
  steps: z.string(),
  expectedOutcome: z.string(),
  /** What the Test sets out to show and what must be true first. Absent when the Test has none. */
  goal: z.string().optional(),
  assumptions: z.string().optional(),
  guidance: z.string().nullable(),
  freshness: z
    .strictObject({
      revision: text,
      wordingFingerprint: text,
      changedItems: z.array(
        z.object({
          label: text,
          item: z.union([
            z.object({ featureId: z.uuid(), requirementId: z.uuid() }),
            z.object({ itemId: z.uuid(), part: z.enum(['CONTENT', 'DESCRIPTION']) }),
          ]),
        }),
      ),
      scriptState: z.enum(['NONE', 'CURRENT', 'OLDER', 'UNKNOWN']),
      scriptVersion: z.string().optional(),
      scriptPath: z.string().optional(),
      scriptCommit: z.string().optional(),
    })
    .transform(({ scriptVersion, scriptPath, scriptCommit, ...comparison }) => ({
      ...comparison,
      ...(scriptVersion === undefined ? {} : { scriptVersion }),
      ...(scriptPath === undefined ? {} : { scriptPath }),
      ...(scriptCommit === undefined ? {} : { scriptCommit }),
    }))
    .optional(),
  ranAnyway: z.boolean().optional(),
  regenerate: z.boolean().optional(),
  requirements: z.array(z.strictObject({ featureId: z.uuid(), requirementId: z.uuid() })),
  /** Services the Test links to directly. Absent on runs saved before it was recorded. */
  linkedServiceIds: z.array(text).optional(),
});

export type TestSnapshot = z.infer<typeof testSnapshot>;

export const testChecklistInput = z.strictObject({ steps: z.array(text).min(1) });
export const testCheckResult = z.strictObject({
  checkId: text,
  outcome: z.enum(['PASSED', 'FAILED', 'NOT_RUN']),
  detail: text,
  workaround: text
    .optional()
    .describe(
      'Only for a check that passed because the script works around an error in the application: the error, and what the script does to get past it.',
    ),
});
const executedScript = z.strictObject({
  path: text,
  /** Absent when what ran was not saved to a branch. */
  commit: z
    .string()
    .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
    .optional(),
  testVersion: z.iso.datetime({ offset: true }),
  /** Absent when the wording the script came from could not be established. */
  wordingFingerprint: z
    .string()
    .regex(/^sha256:[0-9a-f]{64}$/)
    .optional(),
  origin: z.enum(
    ['FOUND', 'BROUGHT_OVER', 'WRITTEN'],
    'Say where the script came from: FOUND where the run works, BROUGHT_OVER from its recorded commit, or WRITTEN by this run.',
  ),
});

export const testRunConclusion = z.object({
  script: executedScript.optional(),
  target: text.nullable(),
  failureReason: text.nullable(),
  evidence: z.array(z.strictObject({ label: text, url: z.url({ protocol: /^https?$/ }) })),
  /** Absolute paths of the images and videos the test runner saved. They never leave this computer. */
  media: z
    .array(text.refine(isAbsolute, 'Give each media file as an absolute path on this computer.'))
    .optional(),
  /**
   * The Service with no working test setup, and whether its testing Service or its test runner is
   * missing. Accepted only while no check has run; once anything ran, the result is a real pass or
   * fail.
   */
  setupNeeded: text.nullable().optional(),
  /** Anything else that stopped the run before a check ran. Saves no result for the Test. */
  blocked: z
    .strictObject({
      reason: text,
      /** The exact step or command the person can take. */
      step: text,
    })
    .nullable()
    .optional(),
  /** How the setup chosen on a setup card ran. Required while such a card is being proven. */
  setup: z
    .strictObject({
      command: text,
      testingServiceId: z.uuid().optional(),
      description: text.optional(),
    })
    .optional(),
});

export type TestRunBlocker = NonNullable<z.infer<typeof testRunConclusion>['blocked']>;

const keptMedia = z.strictObject({
  runId: z.uuid(),
  machineId: text,
  files: z
    .array(
      z.strictObject({
        mediaId: z.uuid().nullable(),
        fileName: text,
        mediaType: z.enum(TestReportMediaType),
      }),
    )
    .min(1),
}) satisfies z.ZodType<TestReportMedia>;

/**
 * How far saving a pass or a fail got, so submitting it again finishes that result. SENT means the
 * Test report was sent but Hey Hey never heard whether it was saved.
 */
const resultSaving = z.enum(['NOT_SENT', 'SENT', 'REPORT_SAVED', 'SAVED']);

/**
 * The saved conclusion. `setupNeeded` is set by the host in a Test monitor when nothing tests the
 * Service, or from the agent's submission. A blocked run has no conclusion, so it is never saved.
 */
const savedConclusion = testRunConclusion.omit({ blocked: true }).extend({
  /** Runs saved before the origin was recorded have none. */
  script: executedScript.partial({ origin: true }).optional(),
  setupNeeded: text.optional(),
  /** The Run's own copies of `media`. Absent until they are made, null when there are none. */
  keptMedia: keptMedia.nullable().optional(),
  /** Absent for Setup needed, and on a pass or a fail from before saving was tracked. */
  saving: resultSaving.optional(),
});

const savedTestReport = z.strictObject({
  id: text,
  outcome: z.enum(['PASSED', 'FAILED', 'SETUP_NEEDED']),
});

const checklistEntry = z.strictObject({ id: text, text });
const progressSchema = z.strictObject({
  version: z.literal(1),
  test: testSnapshot,
  checklist: z.array(checklistEntry),
  results: z.array(testCheckResult),
  conclusion: savedConclusion.nullable(),
  /** The test setup card this run is proving. */
  setupRequestId: text.optional(),
  /**
   * The newest Test report this session saved, null when it has saved none. Absent when unknown: the
   * file is from before it was recorded.
   */
  lastTestReport: savedTestReport.nullable().optional(),
  /** Set once the session started its Test again, so its launch no longer describes this run. */
  startedAgain: z.literal(true).optional(),
});
export type TestRunProgress = z.infer<typeof progressSchema>;
export type SavedTestReport = z.infer<typeof savedTestReport>;
export type FinishedTestRun = TestRunProgress & { conclusion: z.infer<typeof savedConclusion> };

/**
 * Where the current run's pass or fail stands. OPEN: it has none yet, or only Setup needed. UNSAVED:
 * submitted, but not fully saved. UNTRACKED: from before saving was tracked, so either is possible.
 */
export const resultStateOf = ({
  conclusion,
}: TestRunProgress): 'OPEN' | 'UNSAVED' | 'SAVED' | 'UNTRACKED' => {
  if (!conclusion || conclusion.setupNeeded) {
    return 'OPEN';
  }
  if (!conclusion.saving) {
    return 'UNTRACKED';
  }
  return conclusion.saving === 'SAVED' ? 'SAVED' : 'UNSAVED';
};

const SUBMIT_AGAIN =
  "This run's result was submitted but isn't fully saved. Call create_report again to finish saving that same result first.";
const START_AGAIN =
  "This run's result is already saved and never changes. Call start_test_run to run the Test again.";
const SUBMIT_OR_START =
  "This run already has a result. If it isn't saved, call create_report again; otherwise call start_test_run to run the Test again.";

/** Refuses to change a run that already has a pass or a fail, and says what to do instead. */
function assertOpen(run: TestRunProgress): void {
  switch (resultStateOf(run)) {
    case 'OPEN':
      return;
    case 'UNSAVED':
      throw new Error(SUBMIT_AGAIN);
    case 'SAVED':
      throw new Error(START_AGAIN);
    case 'UNTRACKED':
      throw new Error(SUBMIT_OR_START);
  }
}

/** Refuses to drop a result that is still being saved. */
export function assertCanStartAgain(run: TestRunProgress): void {
  if (resultStateOf(run) === 'UNSAVED') {
    throw new Error(SUBMIT_AGAIN);
  }
}

/** The next run of the same session: no checks, conclusion or media carry over. */
const nextRun = (run: TestRunProgress, test: TestSnapshot): TestRunProgress => ({
  ...run,
  test,
  checklist: [],
  results: [],
  conclusion: null,
  startedAgain: true,
});

export const hasExecuted = ({ outcome }: z.infer<typeof testCheckResult>) => outcome !== 'NOT_RUN';

/** Setup needed and blocked mean nothing ran: an executed check makes a real pass or fail. */
function assertNothingRan(
  run: TestRunProgress,
  field: 'setupNeeded' | 'blocked',
  failureReason: string | null,
): void {
  if (failureReason !== null) {
    throw new Error(
      `Submit either ${field} or failureReason, not both: ${field} when nothing ran, failureReason when the run itself failed.`,
    );
  }
  const executed = run.results.find(hasExecuted);
  if (executed) {
    throw new Error(
      `${field} is only for a run where nothing ran, but ${executed.checkId} was recorded as ${executed.outcome}. Submit failureReason instead.`,
    );
  }
}

const NOTHING_RAN =
  'No check ran, so there is no pass or fail. When no Service tests the one this Test checks, or the testing Service has no test runner set up, submit setupNeeded naming the Service and which of the two is missing. When anything else stopped the run, submit blocked with the reason and the exact step the person can take.';

/** Clears what a run that never started recorded, so it can still run. */
const withoutUnexecuted = (run: TestRunProgress): TestRunProgress => ({
  ...run,
  results: run.results.filter(hasExecuted),
  conclusion: null,
});

/** A run recorded as Setup needed can still run once its setup is fixed. */
const reopenSetupNeeded = (run: TestRunProgress): TestRunProgress =>
  run.conclusion?.setupNeeded ? withoutUnexecuted(run) : run;

/** Whether the run has neither executed a check nor reached a pass or a fail. */
export const canStillStart = ({ results, conclusion }: TestRunProgress): boolean =>
  !results.some(hasExecuted) && (conclusion === null || conclusion.setupNeeded !== undefined);

const normalizeWhitespace = (value: string) => value.trim().replace(/\s+/gu, ' ');

/** Owns the run's captured Test and observations between agent tool calls and across CLI restarts. */
export class TestRunProgressStore {
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(private readonly dataDirectory: () => string = resolveBaseDir) {}

  private pathFor(runId: string): string {
    const key = createHash('sha256').update(runId).digest('hex');
    return join(this.dataDirectory(), 'test-run-progress', `${key}.json`);
  }

  async read(runId: string): Promise<TestRunProgress | null> {
    try {
      return progressSchema.parse(JSON.parse(await readFile(this.pathFor(runId), 'utf8')));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  async capture(runId: string, test: TestSnapshot): Promise<TestRunProgress> {
    return this.update(runId, (existing) => {
      if (
        existing &&
        (existing.test.testId !== test.testId || existing.test.guidance !== test.guidance)
      ) {
        throw new Error('A Test run must keep its original Test and guidance.');
      }
      return (
        existing ?? {
          version: 1,
          test,
          checklist: [],
          results: [],
          conclusion: null,
          lastTestReport: null,
        }
      );
    });
  }

  /** Starts the session's next run with the Test as it is now, dropping any unsubmitted checks. */
  async startAgain(runId: string, test: TestSnapshot): Promise<TestRunProgress> {
    return this.update(runId, (current) => {
      const run = this.requireCaptured(current);
      assertCanStartAgain(run);
      if (run.test.testId !== test.testId) {
        throw new Error('A session runs only its own Test.');
      }
      return nextRun(run, test);
    });
  }

  async register(runId: string, steps: string[]): Promise<TestRunProgress> {
    return this.update(runId, (current) => {
      const run = reopenSetupNeeded(this.requireCaptured(current));
      assertOpen(run);
      if (!run.test.steps.trim() || !run.test.expectedOutcome.trim()) {
        throw new Error('The Test must have written steps and an expected outcome.');
      }
      if (normalizeWhitespace(steps.join(' ')) !== normalizeWhitespace(run.test.steps)) {
        throw new Error(
          'Copy the complete written steps into the checklist entries in their original order.',
        );
      }
      const checklist = [
        ...steps.map((step, index) => ({ id: `step-${index + 1}`, text: step })),
        { id: 'expected-outcome', text: run.test.expectedOutcome.trim() },
      ];
      if (!run.checklist.length) {
        return { ...run, checklist };
      }
      if (
        run.checklist.length === checklist.length &&
        run.checklist.every(
          (check, index) =>
            normalizeWhitespace(check.text) === normalizeWhitespace(checklist[index]?.text ?? ''),
        )
      ) {
        return run;
      }
      throw new Error('This run already has a fixed checklist. Reuse its check IDs.');
    });
  }

  /**
   * Saves one check's outcome. Recording it again corrects it until the result is submitted;
   * `previous` is the outcome it had.
   */
  async record(
    runId: string,
    result: z.infer<typeof testCheckResult>,
  ): Promise<{ progress: TestRunProgress; previous?: z.infer<typeof testCheckResult> }> {
    let previous: z.infer<typeof testCheckResult> | undefined;
    const progress = await this.update(runId, (current) => {
      const run = reopenSetupNeeded(this.requireCaptured(current));
      assertOpen(run);
      if (!run.checklist.some(({ id }) => id === result.checkId)) {
        throw new Error(
          `Unknown Test check ${result.checkId}. Use the IDs from the registered checklist.`,
        );
      }
      previous = run.results.find(({ checkId }) => checkId === result.checkId);
      if (
        previous?.outcome === result.outcome &&
        previous.detail === result.detail &&
        previous.workaround === result.workaround
      ) {
        return run;
      }
      const others = run.results.filter(({ checkId }) => checkId !== result.checkId);
      return { ...run, results: [...others, result] };
    });
    return { progress, ...(previous ? { previous } : {}) };
  }

  /** Fixes the run's result. A pass or a fail that is already fixed stays as it was submitted. */
  async finish(
    runId: string,
    conclusion: z.infer<typeof testRunConclusion>,
  ): Promise<FinishedTestRun> {
    const { setupNeeded, blocked: _blocked, ...rest } = conclusion;
    const saved = setupNeeded ? { ...rest, setupNeeded } : { ...rest, saving: 'NOT_SENT' as const };
    const run = await this.update(runId, (current) => {
      const captured = this.requireCaptured(current);
      if (captured.conclusion && !(setupNeeded && captured.conclusion.setupNeeded)) {
        return captured;
      }
      if (setupNeeded) {
        assertNothingRan(captured, 'setupNeeded', rest.failureReason);
      } else if (!captured.results.some(hasExecuted)) {
        throw new Error(NOTHING_RAN);
      }
      return { ...captured, conclusion: saved };
    });
    return { ...run, conclusion: run.conclusion ?? saved };
  }

  /** Saves the Run's copies of the media beside its result, so a resubmission reuses them. */
  async saveKeptMedia(runId: string, media: TestReportMedia | null): Promise<void> {
    await this.update(runId, (current) => {
      const captured = this.requireCaptured(current);
      if (!captured.conclusion) {
        throw new Error('Test media can only be kept once the run has a result.');
      }
      return { ...captured, conclusion: { ...captured.conclusion, keptMedia: media } };
    });
  }

  /** Records that the result's Test report is about to be sent. */
  async markSent(runId: string): Promise<void> {
    await this.markSaving(runId, 'SENT');
  }

  /** Records that the result and the monitor's verdict are both saved, which ends the run. */
  async markSaved(runId: string): Promise<void> {
    await this.markSaving(runId, 'SAVED');
  }

  /** Remembers the session's newest Test report, and that the current pass or fail is in it. */
  async saveTestReport(runId: string, report: SavedTestReport): Promise<void> {
    await this.update(runId, (current) => {
      const run = { ...this.requireCaptured(current), lastTestReport: report };
      return report.outcome === 'SETUP_NEEDED' || !run.conclusion
        ? run
        : { ...run, conclusion: { ...run.conclusion, saving: 'REPORT_SAVED' } };
    });
  }

  /** Takes back a result Hey Hey rejected, keeping its checks, so a corrected one can be submitted. */
  async withdrawResult(runId: string): Promise<void> {
    await this.update(runId, (current) => ({
      ...this.requireCaptured(current),
      conclusion: null,
    }));
  }

  private async markSaving(runId: string, saving: z.infer<typeof resultSaving>): Promise<void> {
    await this.update(runId, (current) => {
      const run = this.requireCaptured(current);
      if (!run.conclusion) {
        throw new Error('This run has no result to save.');
      }
      return { ...run, conclusion: { ...run.conclusion, saving } };
    });
  }

  /**
   * Checks that a run may be reported as blocked and leaves it without a conclusion, so a real
   * result can follow once the person has taken their step. A saved pass or fail is left as it is:
   * what is blocked is running the Test again.
   */
  async block(
    runId: string,
    { failureReason, setupNeeded }: z.infer<typeof testRunConclusion>,
  ): Promise<TestRunProgress> {
    return this.update(runId, (current) => {
      const captured = this.requireCaptured(current);
      if (setupNeeded) {
        throw new Error(
          'Submit either blocked or setupNeeded, not both: setupNeeded only when the testing Service or its test runner is missing.',
        );
      }
      assertCanStartAgain(captured);
      if (resultStateOf(captured) !== 'OPEN') {
        return captured;
      }
      assertNothingRan(captured, 'blocked', failureReason);
      return reopenSetupNeeded(captured);
    });
  }

  /**
   * Fixes the run's result as Setup needed with the reason, unless a result is already fixed. The
   * agent's later report submission then persists this result.
   */
  async markSetupNeeded(runId: string, reason: string): Promise<TestRunProgress> {
    return this.update(runId, (current) => {
      const captured = this.requireCaptured(current);
      if (captured.conclusion) {
        return captured;
      }
      return {
        ...captured,
        conclusion: { target: null, failureReason: null, evidence: [], setupNeeded: reason },
      };
    });
  }

  /**
   * Links the setup card this run is proving. A card shown after a saved result belongs to the next
   * run, so the saved result is not submitted for it.
   */
  async linkSetup(runId: string, setupRequestId: string): Promise<TestRunProgress> {
    return this.update(runId, (current) => {
      const captured = this.requireCaptured(current);
      if (captured.setupRequestId === setupRequestId) {
        return captured;
      }
      const hasSavedResult = ['SAVED', 'UNTRACKED'].includes(resultStateOf(captured));
      const run = hasSavedResult ? nextRun(captured, captured.test) : captured;
      return { ...run, setupRequestId };
    });
  }

  /** Readies a run that never started to run again with the person's current setup. */
  async retryBlocked(runId: string, guidance: string | null): Promise<TestRunProgress> {
    return this.update(runId, (current) => {
      const run = withoutUnexecuted(this.requireCaptured(current));
      return { ...run, test: { ...run.test, guidance } };
    });
  }

  private requireCaptured(current: TestRunProgress | null): TestRunProgress {
    if (!current) {
      throw new Error('This execution has no captured Test.');
    }
    return current;
  }

  private async update(
    runId: string,
    apply: (current: TestRunProgress | null) => TestRunProgress,
  ): Promise<TestRunProgress> {
    const path = this.pathFor(runId);
    const previous = this.pending.get(path);
    const write = (async () => {
      // A failed operation must not prevent a subsequent valid submission.
      await previous?.catch(() => undefined);
      const current = await this.read(runId);
      const next = apply(current);
      if (next !== current) {
        await writeJsonFileAtomic(path, next);
      }
      return next;
    })();
    this.pending.set(path, write);
    try {
      return await write;
    } finally {
      if (this.pending.get(path) === write) {
        this.pending.delete(path);
      }
    }
  }
}

export const testRunProgress = new TestRunProgressStore();
