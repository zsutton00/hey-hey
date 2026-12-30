import { TasksApi } from '@hey-hey/contracts/api';
import type { z } from 'zod/v4';
import type { Run } from '../../run/run';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import {
  assertCanStartAgain,
  hasExecuted,
  testRunProgress,
  type testCheckResult,
  type TestRunProgress,
} from './test-run-progress';
import {
  alreadyAccepted,
  isBehind,
  readCurrentTest,
  testRunnerApiConfiguration,
  type CurrentTest,
} from './test-run-snapshot';

/** What the person chose for a Test that is behind, and the comparison they were shown. */
export interface BehindChoice {
  choice: 'RUN_ANYWAY' | 'REGENERATE';
  revision?: string | undefined;
}

export type StartedTestRun =
  | { started: true; progress: TestRunProgress }
  | { started: false; behind: CurrentTest['freshness'] };

/** The runs of one session's Test: each is one attempt that saves its own result. */
export class TestRuns {
  constructor(
    private readonly run: Run,
    private readonly deps: PromptTypeHandlerDeps,
  ) {}

  /**
   * Starts the next run with the Test as it is now and no checks. Starts nothing when the Test is
   * behind in a way the person has not accepted yet.
   */
  async startAgain(chosen?: BehindChoice): Promise<StartedTestRun> {
    return this.logRefusal('start', async (runId) => {
      const saved = await testRunProgress.read(runId);
      if (!saved) {
        throw new Error('This session has no Test to run.');
      }
      assertCanStartAgain(saved);
      const { organizationId, projectId } = this.run;
      const { test } = saved;
      const current = await readCurrentTest(new TasksApi(testRunnerApiConfiguration(this.deps)), {
        organizationId,
        projectId,
        taskId: test.testId,
      });

      const { freshness } = current;
      const behind = isBehind(freshness);
      const choice =
        !behind || chosen?.revision === freshness.revision ? chosen?.choice : undefined;
      if (behind && !choice && !alreadyAccepted(test, freshness)) {
        this.deps.logger.info('test_runner.run.start_needs_choice', {
          runId,
          testId: test.testId,
          revision: freshness.revision,
          changedItems: freshness.changedItems.length,
          scriptState: freshness.scriptState,
        });
        return { started: false, behind: freshness };
      }

      const regenerate = choice === 'REGENERATE';
      const progress = await testRunProgress.startAgain(runId, {
        ...current,
        ranAnyway: behind && !regenerate,
        regenerate,
        guidance: test.guidance,
      });
      this.deps.logger.info('test_runner.run.started_again', {
        runId,
        testId: test.testId,
        previousVersion: test.testVersion,
        testVersion: current.testVersion,
        droppedChecks: saved.conclusion ? 0 : saved.results.length,
        ranAnyway: progress.test.ranAnyway,
        regenerate,
      });
      return { started: true, progress };
    });
  }

  /** Saves one check, or corrects it while the result has not been submitted. */
  async record(result: z.infer<typeof testCheckResult>): Promise<{ corrected: boolean }> {
    return this.logRefusal('record', async (runId) => {
      const { progress, previous } = await testRunProgress.record(runId, result);

      const corrected =
        previous !== undefined && hasExecuted(previous) && previous.outcome !== result.outcome;
      if (corrected) {
        this.deps.logger.info('test_runner.check.corrected', {
          runId,
          testId: progress.test.testId,
          checkId: result.checkId,
          from: previous.outcome,
          to: result.outcome,
        });
      }
      return { corrected };
    });
  }

  private async logRefusal<T>(
    action: 'start' | 'record',
    work: (runId: string) => Promise<T>,
  ): Promise<T> {
    const runId = this.run.session.agentic_session_id;
    try {
      return await work(runId);
    } catch (error) {
      const progress = await testRunProgress.read(runId).catch(() => null);
      this.deps.logger.warn('test_runner.run.refused', {
        action,
        runId,
        testId: progress?.test.testId,
        reason: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
}
