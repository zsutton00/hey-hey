import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod/v4';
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
});
export const testRunConclusion = z.object({
  script: z
    .strictObject({
      path: text,
      commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
      testVersion: z.iso.datetime({ offset: true }),
      wordingFingerprint: z
        .string()
        .regex(/^sha256:[0-9a-f]{64}$/)
        .optional(),
    })
    .optional(),
  target: text.nullable(),
  failureReason: text.nullable(),
  evidence: z.array(z.strictObject({ label: text, url: z.url({ protocol: /^https?$/ }) })),
  /**
   * Why the recorded test setup cannot be used, for example its runner is not installed. Accepted
   * only while no check has run; once anything ran, the result is a real pass or fail.
   */
  setupNeeded: text.nullable().optional(),
  /** How the setup chosen on a setup card ran. Required while such a card is being proven. */
  setup: z
    .strictObject({
      command: text,
      testingServiceId: z.uuid().optional(),
      description: text.optional(),
    })
    .optional(),
});

/**
 * The saved conclusion. `setupNeeded` is set by the host from the setup card answer, or from the
 * agent's submission when the recorded setup cannot be used and nothing has run.
 */
const savedConclusion = testRunConclusion.extend({ setupNeeded: text.optional() });

const checklistEntry = z.strictObject({ id: text, text });
const progressSchema = z.strictObject({
  version: z.literal(1),
  test: testSnapshot,
  checklist: z.array(checklistEntry),
  results: z.array(testCheckResult),
  conclusion: savedConclusion.nullable(),
  /** The test setup card this run is proving. */
  setupRequestId: text.optional(),
});
export type TestRunProgress = z.infer<typeof progressSchema>;
export type FinishedTestRun = TestRunProgress & { conclusion: z.infer<typeof savedConclusion> };

export const hasExecuted = ({ outcome }: z.infer<typeof testCheckResult>) => outcome !== 'NOT_RUN';

/** Setup needed means nothing ran: a run with an executed check is a real pass or fail. */
function assertSetupNeededAllowed(run: TestRunProgress, failureReason: string | null): void {
  if (failureReason !== null) {
    throw new Error(
      'Submit either setupNeeded or failureReason, not both: setupNeeded when the recorded test setup cannot be used and nothing ran, failureReason when the run itself failed.',
    );
  }
  const executed = run.results.find(hasExecuted);
  if (executed) {
    throw new Error(
      `setupNeeded is only for a run where nothing ran, but ${executed.checkId} was recorded as ${executed.outcome}. Submit failureReason instead.`,
    );
  }
}

/** A run that never started can still run once its setup is fixed. */
const reopenBlocked = (run: TestRunProgress): TestRunProgress =>
  run.conclusion?.setupNeeded
    ? {
        ...run,
        results: run.results.filter(({ outcome }) => outcome !== 'NOT_RUN'),
        conclusion: null,
      }
    : run;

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
      return existing ?? { version: 1, test, checklist: [], results: [], conclusion: null };
    });
  }

  async register(runId: string, steps: string[]): Promise<TestRunProgress> {
    return this.update(runId, (current) => {
      const run = reopenBlocked(this.requireCaptured(current));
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
      if (!run.checklist.length && !run.conclusion) {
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
      throw new Error('This run already has a fixed checklist or a final result.');
    });
  }

  async record(runId: string, result: z.infer<typeof testCheckResult>): Promise<TestRunProgress> {
    return this.update(runId, (current) => {
      const run = reopenBlocked(this.requireCaptured(current));
      if (!run.checklist.some(({ id }) => id === result.checkId)) {
        throw new Error(
          `Unknown Test check ${result.checkId}. Use the IDs from the registered checklist.`,
        );
      }
      const previous = run.results.find(({ checkId }) => checkId === result.checkId);
      if (previous?.outcome === result.outcome && previous.detail === result.detail) {
        return run;
      }
      if (previous || run.conclusion) {
        throw new Error(`The result for ${result.checkId} is already fixed for this run.`);
      }
      return { ...run, results: [...run.results, result] };
    });
  }

  async finish(
    runId: string,
    conclusion: z.infer<typeof testRunConclusion>,
  ): Promise<FinishedTestRun> {
    const { setupNeeded, ...rest } = conclusion;
    let saved = setupNeeded ? { ...rest, setupNeeded } : rest;
    const run = await this.update(runId, (current) => {
      const captured = this.requireCaptured(current);
      if (captured.conclusion && !(setupNeeded && captured.conclusion.setupNeeded)) {
        return captured;
      }
      if (setupNeeded) {
        assertSetupNeededAllowed(captured, rest.failureReason);
      } else if (!captured.results.some(hasExecuted)) {
        // Nothing ran, so this is a blocked start, however it was submitted: never a pass or a fail.
        if (!rest.failureReason) {
          throw new Error(
            'No check ran, so there is no pass or fail. Submit setupNeeded with the specific safe cause that stopped the run.',
          );
        }
        saved = { ...rest, failureReason: null, setupNeeded: rest.failureReason };
      }
      return { ...captured, conclusion: saved };
    });
    return { ...run, conclusion: run.conclusion ?? saved };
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

  async linkSetup(runId: string, setupRequestId: string): Promise<TestRunProgress> {
    return this.update(runId, (current) => {
      const captured = this.requireCaptured(current);
      return captured.setupRequestId === setupRequestId
        ? captured
        : { ...captured, setupRequestId };
    });
  }

  /** Readies a blocked run to run again with the person's corrected setup. */
  async retryBlocked(runId: string, guidance: string | null): Promise<TestRunProgress> {
    return this.update(runId, (current) => {
      const run = reopenBlocked(this.requireCaptured(current));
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
