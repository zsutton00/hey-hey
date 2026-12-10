import { createHash } from 'node:crypto';
import { z } from 'zod/v4';
import { TasksApi } from '@hey-hey/contracts/api';
import { Configuration } from '@hey-hey/contracts/api/configuration';
import {
  LocalPromptType,
  SessionRole,
  type RunCreatePayloadTestRunner,
} from '@hey-hey/contracts/agent-bridge';
import {
  ReportAudience,
  ReportType,
  type TestRequirementCitations,
} from '@hey-hey/contracts/api/models';
import type { PromptTypeHandler } from '../prompt-type-handler';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';
import {
  TestRunProgressStore,
  testChecklistInput,
  testCheckResult,
  type TestRunProgress,
} from './test-run-progress';

const snapshot = z.strictObject({
  fingerprint: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  takenAt: z.iso.datetime({ offset: true }),
});
const citations = z
  .strictObject({
    citations: z.array(
      z.union([
        z.strictObject({
          featureId: z.uuid(),
          requirementId: z.uuid(),
          snapshot: snapshot.optional(),
        }),
        z.strictObject({
          itemId: z.uuid(),
          part: z.enum(['CONTENT', 'DESCRIPTION']),
          snapshot: snapshot.optional(),
        }),
      ]),
    ),
  })
  .transform(
    ({ citations: items }) =>
      ({
        citations: items.map(({ snapshot: storedSnapshot, ...item }) => ({
          ...item,
          ...(storedSnapshot ? { snapshot: storedSnapshot } : {}),
        })),
      }) satisfies TestRequirementCitations,
  );

export const testRunProgress = new TestRunProgressStore();
const preparedTests = new WeakMap<
  object,
  {
    runId: string;
    progress: TestRunProgress;
    repositories: string[];
  }
>();

export function readPreparedTest(payload: unknown) {
  const prepared =
    typeof payload === 'object' && payload !== null ? preparedTests.get(payload) : undefined;
  if (!prepared) {
    throw new Error('Test result submission requires a prepared Test run.');
  }
  return prepared;
}

const testRunnerTools: PassThroughSubmissionToolDeclaration[] = [
  {
    kind: 'pass_through',
    name: 'register_test_checklist',
    description:
      'Before running the Test, copy its full written steps in order into separate checklist entries. Returns the fixed check IDs, including the expected outcome.',
    inputSchema: z.toJSONSchema(testChecklistInput),
    async execute(ctx) {
      const { runId } = readPreparedTest(ctx.run?.activeTurn?.payload);
      const { steps } = testChecklistInput.parse(ctx.args);
      const { checklist } = await testRunProgress.register(runId, steps);
      return { content: [{ type: 'text', text: JSON.stringify(checklist) }] };
    },
  },
  {
    kind: 'pass_through',
    name: 'record_test_check',
    description:
      'Save the observed outcome for one registered check, including the final assertion. Use the exact check ID returned by register_test_checklist.',
    inputSchema: z.toJSONSchema(testCheckResult),
    async execute(ctx) {
      const { runId } = readPreparedTest(ctx.run?.activeTurn?.payload);
      const result = testCheckResult.parse(ctx.args);
      await testRunProgress.record(runId, result);
      return { content: [{ type: 'text', text: `Recorded ${result.checkId}.` }] };
    },
  },
];

export const testRunnerHandler = {
  id: 'test_runner',
  promptType: LocalPromptType.TestRunner,
  sessionRole: SessionRole.Implementation,
  runnerKind: 'provider_session',
  launchEntity: 'none',
  service: 'optional',
  implementationReadiness: 'none',
  providerSessionCountsForContext: true,
  leanRuntimeProfile: {
    systemInstructions: 'Execute the supplied Playwright Test and record the observed results.',
    baseSubmissionTools: ['create_report'],
  },
  builtinTools: ['Read', 'Glob', 'Grep', 'Bash', 'Write', 'Edit'],
  mcpToolUseCase: 'test_runner',
  submissionTools: testRunnerTools,
  reports: [
    { reportType: ReportType.TestReport, audience: ReportAudience.ProjectVisible, required: true },
    {
      reportType: ReportType.MonitorNodeResult,
      audience: ReportAudience.WorkflowOnly,
      required: true,
    },
  ],

  async prepare(run, payload, deps) {
    const { organizationId, projectId } = run.contextMetadata;
    const taskId = payload.testRun?.targetItemId;
    try {
      if (!taskId) {
        throw new Error('The Test ID is required.');
      }
      if (run.entity && (run.entity.entityType !== 'TASK' || run.entity.entityId !== taskId)) {
        throw new Error('The Test ID does not match the session’s work item.');
      }
      const runId = run.agentic_session_id;
      const repositories = run.services.map((service) => service.path);
      const preparedPayload = { ...payload };
      const stored = await testRunProgress.read(runId);
      if (stored) {
        if (
          stored.test.testId !== taskId ||
          stored.test.guidance !== (payload.testRun.guidance ?? null) ||
          Boolean(stored.test.regenerate) !== (payload.testRun.scriptAction === 'REGENERATE') ||
          (stored.test.ranAnyway &&
            stored.test.freshness?.revision !== payload.testRun.acceptedFreshnessRevision)
        ) {
          throw new Error('A Test run must keep its original Test and guidance.');
        }
        if (!stored.test.freshness && !stored.conclusion) {
          throw new Error(
            'This unfinished run predates the freshness check. Start the Test again.',
          );
        }
        preparedTests.set(preparedPayload, { runId, progress: stored, repositories });
        return { payload: preparedPayload };
      }
      const api = new TasksApi(
        new Configuration({
          accessToken: () => deps.auth.getAccessToken(),
          basePath: deps.apiBaseUrl,
          baseOptions: { adapter: 'fetch', env: { fetch: deps.fetchImpl } },
        }),
      );
      const response = await api.organizationsOrganizationIdProjectsProjectIdTasksTaskIdGet({
        organizationId,
        projectId,
        taskId,
      });
      const task = response.data.data;
      if (!task || task.projectId !== projectId || task.isTestSuite !== false || task.archivedAt) {
        throw new Error('Only a leaf Test in this project can run.');
      }

      if (!task.updatedAt) {
        throw new Error('The Test has no recorded version.');
      }

      const getSection = (key: string) =>
        task.sections?.find((section) => section.key === key)?.materializedMarkdown ?? '';
      const requirementSection = getSection('requirements');
      const checkedItems = requirementSection.trim()
        ? citations.parse(JSON.parse(requirementSection)).citations
        : [];
      const requirements = checkedItems.flatMap((entry) =>
        'requirementId' in entry
          ? [{ featureId: entry.featureId, requirementId: entry.requirementId }]
          : [],
      );
      const comparison = await api.getTestRunFreshness({
        organizationId,
        projectId,
        workItemId: taskId,
      });
      const freshness = comparison.data.data;
      const steps = getSection('steps');
      const expectedOutcome = getSection('expectedOutcome');
      const wording = [steps, expectedOutcome];
      const digest = 'sha256:' + createHash('sha256').update(JSON.stringify(wording)).digest('hex');
      if (!freshness || digest !== freshness.wordingFingerprint) {
        throw new Error(
          'Test wording changed during the pre-run check. Check again before running.',
        );
      }
      const regenerate = payload.testRun.scriptAction === 'REGENERATE';
      const behind =
        freshness.changedItems.length > 0 || ['OLDER', 'UNKNOWN'].includes(freshness.scriptState);
      const ranAnyway = behind && !regenerate;
      if (
        (behind || regenerate) &&
        payload.testRun.acceptedFreshnessRevision !== freshness.revision
      ) {
        throw new Error(
          'This Test is behind. Review the current changes and choose Run anyway before starting.',
        );
      }
      const progress = await testRunProgress.capture(runId, {
        testId: task.id,
        testVersion: task.updatedAt,
        freshness,
        ranAnyway,
        regenerate,
        name: task.name,
        steps,
        expectedOutcome,
        requirements,
        guidance: payload.testRun.guidance ?? null,
      });
      preparedTests.set(preparedPayload, { runId, progress, repositories });
      return { payload: preparedPayload };
    } catch (error) {
      deps.logger.error('test_runner.prepare.failed', {
        runId: run.agentic_session_id,
        taskId,
        reason: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  },

  buildPrompt(payload) {
    const { progress, repositories } = readPreparedTest(payload);
    return `# Playwright test runner

Run this one Test and verify its written expected outcome. Find the Test Service among the admitted repositories by inspecting their package scripts, Playwright config, existing tests and setup fixtures. Use the project's installed Playwright runner, configuration, authentication and fixtures.

${
  progress.test.regenerate || progress.test.freshness?.scriptState === 'NONE'
    ? `Write a permanent spec under the project's normal test directory from the captured steps and expected outcome. Execute it once and inspect the output. Commit only the script on the run branch, including when its assertion fails. Include these Git trailers:
Hey-Hey-Test: ${progress.test.testId}
Hey-Hey-Test-Version: ${progress.test.testVersion}
Hey-Hey-Script: <repository-relative path>
Hey-Hey-Test-Wording: ${progress.test.freshness?.wordingFingerprint}
Verify that the committed tree contains the script at that path. Include the path, full commit hash, Test version and wording fingerprint in the script field of the report submission.`
    : `Run the previously committed script from the repository at the exact revision recorded in the pre-run check: ${progress.test.freshness?.scriptPath ?? 'see earlier Test report'} at ${progress.test.freshness?.scriptCommit ?? 'see earlier Test report'}. Verify its source Test version and wording fingerprint from the commit. Include its original path, commit, Test version and fingerprint (when recorded) in the report, including when it is out of date. If the script is unavailable, record the failure and stop.`
}

Use Playwright only to execute the selected spec. If committing or verifying fails, record the cause in failureReason. Preserve the Test and application code.

Apply the run guidance when supplied. With no guidance, use the project's existing setup as it is. Keep credentials and sensitive URL parameters out of reports and evidence links.

Before executing Playwright, call register_test_checklist. Split the written steps into individual actions and copy the text verbatim into the array, without dropping Markdown markers or any written text. The host checks that the entries join back to the full steps, assigns IDs and appends the complete expected outcome as a separate assertion. If a checklist is already registered, reuse its IDs and continue from the recorded results.

Only run from the admitted repositories listed below. If the list is empty, report that no project repository is available on this machine. If the Test has no written steps or expected outcome, or the project has no usable Playwright setup, report a failure naming the missing input, repository, configuration, dependency or browser. If execution fails, identify the step and the cause. Call record_test_check as each check finishes. Use PASSED only for executed checks observed to pass, including the separate expected-outcome check after verifying the entire written outcome. Record the actual target you observed. Use a null target if none was reached. Include accessible links to available screenshots, traces or other evidence.

Finish with create_report using reportType TEST_REPORT and audience PROJECT_VISIBLE. Supply payload fields target, failureReason and evidence. Set failureReason to null unless setup or execution failed outside a check, and use an empty evidence array if no links are available. The runtime uses the saved checklist and outcomes to build both records. If a final result was already captured, resubmit it to finish report persistence.

Captured Test and run guidance:
${JSON.stringify({ ...progress, repositories }, null, 2)}`;
  },

  buildStartingMessage: () => 'Running Test with Playwright…',
} satisfies PromptTypeHandler<RunCreatePayloadTestRunner>;
