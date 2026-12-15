import { createHash } from 'node:crypto';
import { z } from 'zod/v4';
import { AgentEdgesApi, TasksApi } from '@hey-hey/contracts/api';
import { Configuration } from '@hey-hey/contracts/api/configuration';
import {
  LocalPromptType,
  SessionRole,
  type RunCreatePayloadTestRunner,
} from '@hey-hey/contracts/agent-bridge';
import {
  ReportAudience,
  ReportType,
  type RequirementTestSetupService,
} from '@hey-hey/contracts/api/models';
import type { ServerLogger } from '../../server/logger';
import type { PromptTypeHandler } from '../prompt-type-handler';
import { codingWorktreeAttachGuidance } from '../prompts/common';
import { requestAgentSessionServiceScopeTool } from '../service-scope-request/service-scope-tool';
import { requestAgentSessionWorktreeAttachTool } from '../worktree-attach-request/worktree-attach-tool';
import { offerTestSetupTool } from '../test-setup/test-setup';
import type { Run } from '../../run/run';
import { askTestRunnerQuestionTool } from './ask-test-runner-question-tool';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';
import {
  TestRunProgressStore,
  testChecklistInput,
  testCheckResult,
  type TestRunProgress,
} from './test-run-progress';
import {
  TestRunServiceReader,
  readCitedRequirements,
  type TestRunServiceNeeds,
} from './test-run-services';

export const testRunProgress = new TestRunProgressStore();
const preparedTests = new WeakMap<
  object,
  {
    runId: string;
    progress: TestRunProgress;
    repositories: { serviceId: string; path: string }[];
    /** Services the Test likely checks and what tests them; null when they could not be read. */
    needs: TestRunServiceNeeds | null;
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

const describeNeeds = (needs: TestRunServiceNeeds | null): string => {
  if (needs === null) {
    return 'Hey Hey could not read which Services this Test checks. Work them out with `get_context` on the items it cites and the tasks that fulfil them, then read what tests them with `get_edges`.';
  }
  if (needs.underTest.length === 0) {
    return 'Neither the Test nor the tasks that fulfil the requirements it cites name a Service. Work out what the Test checks with `get_context` on the items it cites, then read what tests them with `get_edges`.';
  }

  const relationships = needs.testedBy.map(
    ({ serviceId, testerId, testerName, description }) =>
      `- \`${serviceId}\` is tested by ${testerName ?? 'Service'} (\`${testerId}\`): ${description}`,
  );
  return `Services linked to this Test or to the tasks that fulfil the requirements it cites: ${needs.underTest
    .map((serviceId) => `\`${serviceId}\``)
    .join(', ')}.

${
  relationships.length > 0
    ? `Recorded tested-by relationships for them:\n\n${relationships.join('\n')}`
    : 'None of them has a recorded tested-by relationship.'
}`;
};

/**
 * Reads the Services a Test links to directly, for a run saved before they were recorded.
 * The run continues without them when the read fails.
 */
const readLinkedServiceIds = async (
  api: TasksApi,
  scope: { organizationId: string; projectId: string; taskId: string },
  logger: ServerLogger,
): Promise<string[]> => {
  try {
    const response = await api.organizationsOrganizationIdProjectsProjectIdTasksTaskIdGet({
      ...scope,
      includeServiceRelations: true,
    });
    return (response.data.data?.serviceRelations ?? []).map(({ serviceId }) => serviceId);
  } catch (error) {
    logger.warn('test_runner.linked_services.unreadable', {
      taskId: scope.taskId,
      reason: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
};

const describeMissingTester = (testedService: RequirementTestSetupService): string =>
  `No Service is recorded as testing ${testedService.name}.`;

/**
 * The Test run a tool call belongs to. Found from the Run rather than the turn, because a later
 * turn, such as the one a setup answer starts, carries the person's reply instead of the Test.
 */
const testRunIdOf = (run: Pick<Run, 'session'> | null | undefined): string => {
  if (!run) {
    throw new Error('Test results require an active Run.');
  }
  return run.session.agentic_session_id;
};

/** This run's saved Test progress. */
export async function readTestRun(run: Pick<Run, 'session'> | null | undefined) {
  const runId = testRunIdOf(run);
  const progress = await testRunProgress.read(runId);
  if (!progress) {
    throw new Error('Test result submission requires a prepared Test run.');
  }
  return { runId, progress };
}

const testRunnerTools: PassThroughSubmissionToolDeclaration[] = [
  // Nothing tests the Service once the card is shown, so the result is Setup needed whether or
  // not the person ever answers.
  offerTestSetupTool(
    async (run) => (await readTestRun(run)).progress.test.testId,
    async (run, testedService) => {
      await testRunProgress.markSetupNeeded(testRunIdOf(run), describeMissingTester(testedService));
    },
  ),
  requestAgentSessionServiceScopeTool,
  requestAgentSessionWorktreeAttachTool,
  askTestRunnerQuestionTool,
  {
    kind: 'pass_through',
    name: 'register_test_checklist',
    description:
      'Before running the Test, copy its full written steps in order into separate checklist entries. Returns the fixed check IDs, including the expected outcome.',
    inputSchema: z.toJSONSchema(testChecklistInput),
    async execute(ctx) {
      const runId = testRunIdOf(ctx.run);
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
      const runId = testRunIdOf(ctx.run);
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
    systemInstructions:
      'Execute the supplied Test with the test runner the project already uses and record the observed results.',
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
      const repositories = run.services.map(({ id, path }) => ({ serviceId: id, path }));
      const preparedPayload = { ...payload };
      const configuration = new Configuration({
        accessToken: () => deps.auth.getAccessToken(),
        basePath: deps.apiBaseUrl,
        baseOptions: { adapter: 'fetch', env: { fetch: deps.fetchImpl } },
      });
      const api = new TasksApi(configuration);
      const services = new TestRunServiceReader(
        { tasks: api, agentEdges: new AgentEdgesApi(configuration) },
        deps.logger,
      );
      const testScope = { organizationId, projectId, taskId };
      const prepare = async (progress: TestRunProgress, linkedServiceIds: string[]) => {
        const needs = await services.read(
          { organizationId, projectId, testId: taskId },
          { serviceIds: linkedServiceIds, requirements: progress.test.requirements },
        );
        preparedTests.set(preparedPayload, { runId, progress, repositories, needs });
        deps.logger.debug('test_runner.prepared', {
          runId,
          taskId,
          repositoryCount: repositories.length,
          servicesUnderTest: needs?.underTest ?? null,
        });
        return { payload: preparedPayload };
      };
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
        const linkedServiceIds =
          stored.test.linkedServiceIds ?? (await readLinkedServiceIds(api, testScope, deps.logger));
        return await prepare(stored, linkedServiceIds);
      }
      const response = await api.organizationsOrganizationIdProjectsProjectIdTasksTaskIdGet({
        ...testScope,
        includeServiceRelations: true,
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
      const requirements = readCitedRequirements(task);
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
        linkedServiceIds: (task.serviceRelations ?? []).map(({ serviceId }) => serviceId),
        guidance: payload.testRun.guidance ?? null,
      });
      return await prepare(progress, progress.test.linkedServiceIds ?? []);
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
    const { progress, repositories, needs } = readPreparedTest(payload);
    const newScript =
      (progress.test.regenerate ?? false) || progress.test.freshness?.scriptState === 'NONE';
    return `# Test runner

Run this one Test and verify its written expected outcome with the test runner the project already uses for what the Test checks. Hey Hey records where tests live as tested-by relationships between Services; use them instead of searching repositories for a test setup.

## Where the Test runs

1. Work out which Services the Test checks. Start from the Services below and match them to the Test's steps, expected outcome and cited items. Not every Service listed is necessarily checked, and the Test may check one that is not listed.
2. The tested-by relationships recorded for the listed Services are below. Each names a Service that holds tests for another, possibly the same Service, and its description says what those tests are and how they run, including the runner (Playwright, Cypress, Vitest or any other). For a Service the Test checks that is not listed, read what tests it with one \`get_edges\` call: \`edgeType: "TESTED_BY"\` and the Services as seeds (\`entityType: "SERVICE"\`, up to 10 per call).
3. Pick the relationship that fits this Test, for example end-to-end tests for steps a person takes in the product. Run guidance that names a runner or Service takes precedence. When more than one fits and you cannot tell which to use, ask with \`ask_test_runner_question\`, one option per candidate naming its testing Service and runner. Asking shows the question and ends your turn: finish your turn without recording a result. The person's answer arrives as your next message; continue the run from there with the setup they chose.
4. Use the runner the chosen relationship describes, in the testing Service's repository: the admitted repository with that Service ID. Use its installed runner, configuration, authentication and fixtures. Do not search or use other repositories. The run is given only the Services it is expected to need; when the testing Service, or a Service the run guidance names, is not admitted, call \`request_agent_session_service_scope\` with its ID once and wait for the decision. If it is still not admitted, record a failure naming it.

When nothing tests a Service the Test checks, call \`offer_requirement_test_setup\` with its Service ID once so the person can record what tests it. From the moment the question is shown, Hey Hey fixes this run's result as Setup needed with a reason naming the Service. Then call \`create_report\` straight away, with failureReason null and an empty evidence array, to save it, and finish your turn: the person may answer much later. Never record a pass for this Test in this run.

Their answer arrives as your next message. If they chose an existing Service, mention the proposal it created so they can approve it and run the Test again. When they answer that tests still need setting up, the answer includes the setup steps they can see and a \`nextStep\`; follow it, and keep helping in later messages if they accept. Help setting up a runner happens only in the repository of the Service they choose to hold the tests. If that Service is not admitted, call \`request_agent_session_service_scope\` with its ID and wait for the decision before touching it. Change files there only when the person asks you to. Once a runner exists, offer to record that this Service tests the one being checked by calling \`offer_requirement_test_setup\` again, so they can choose it and review the proposal.

When the chosen relationship cannot be used before any check runs, for example its runner is not installed, the application is not reachable or sign-in fails, the result is Setup needed, not a failure. Do not record any check. Call \`create_report\` with failureReason null, an empty evidence array and \`setupNeeded\` naming the testing Service, the relationship's description and exactly what is missing, so the person can fix the setup or correct the relationship. Once any check has run, the result is a pass or a failure: use failureReason instead.

${describeNeeds(needs)}

${codingWorktreeAttachGuidance}

## Script

${
  newScript
    ? `Write a permanent test script in the testing Service's normal test location, following the runner's conventions and the existing tests there, from the captured steps and expected outcome. Execute it once and inspect the output. Commit only the script on the run branch, including when its assertion fails. Include these Git trailers:
Hey-Hey-Test: ${progress.test.testId}
Hey-Hey-Test-Version: ${progress.test.testVersion}
Hey-Hey-Script: <repository-relative path>
Hey-Hey-Test-Wording: ${progress.test.freshness?.wordingFingerprint}
Verify that the committed tree contains the script at that path. Include the path, full commit hash, Test version and wording fingerprint in the script field of the report submission.`
    : `Run the previously committed script from the repository at the exact revision recorded in the pre-run check: ${progress.test.freshness?.scriptPath ?? 'see earlier Test report'} at ${progress.test.freshness?.scriptCommit ?? 'see earlier Test report'}. Verify its source Test version and wording fingerprint from the commit. Include its original path, commit, Test version and fingerprint (when recorded) in the report, including when it is out of date. If the script is unavailable, record the failure and stop.`
}

Use the runner only to execute the selected script. If committing or verifying fails, record the cause in failureReason. Preserve the Test and application code.

Apply the run guidance when supplied. With no guidance, use the testing Service's existing setup as it is. Keep credentials and sensitive URL parameters out of reports and evidence links.

## Recording results

Before executing the script, call register_test_checklist. Split the written steps into individual actions and copy the text verbatim into the array, without dropping Markdown markers or any written text. The host checks that the entries join back to the full steps, assigns IDs and appends the complete expected outcome as a separate assertion. If a checklist is already registered, reuse its IDs and continue from the recorded results.

Only run from the admitted repositories listed below. If the list is empty, report that no project repository is available on this machine. If the Test has no written steps or expected outcome, report a failure naming the missing input. If execution fails, identify the step and the cause. Call record_test_check as each check finishes. Use PASSED only for executed checks observed to pass, including the separate expected-outcome check after verifying the entire written outcome. Never record a pass for a check you could not execute. Record the actual target you observed. Use a null target if none was reached. Include accessible links to available screenshots, traces or other evidence.

Finish with create_report using reportType TEST_REPORT and audience PROJECT_VISIBLE. Supply payload fields target, failureReason and evidence, and setupNeeded only for a setup that cannot be used as described above. Set failureReason to null unless execution failed outside a check, and use an empty evidence array if no links are available. The runtime uses the saved checklist and outcomes to build both records. If a final result was already captured, resubmit it to finish report persistence.

Captured Test, run guidance and admitted repositories:
${JSON.stringify({ ...progress, repositories }, null, 2)}`;
  },

  buildStartingMessage: () => 'Running Test…',
} satisfies PromptTypeHandler<RunCreatePayloadTestRunner>;
