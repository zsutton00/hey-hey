import { z } from 'zod/v4';
import { AgentEdgesApi, ServicesApi, TasksApi } from '@hey-hey/contracts/api';
import {
  LocalPromptType,
  SessionRole,
  type RunCreatePayloadTestRunner,
} from '@hey-hey/contracts/agent-bridge';
import {
  ReportAudience,
  ReportType,
  AgentSessionServicePlaceKind,
  type RequirementTestSetupService,
} from '@hey-hey/contracts/api/models';
import type { ServerLogger } from '../../server/logger';
import type { LocalCodingFreeformPromptPayload } from '../../shared/agent-bridge-contract/runtime-types';
import { turnUserMessageBlock, type PromptTypeHandler } from '../prompt-type-handler';
import { codingWorktreeAttachGuidance } from '../prompts/common';
import { requestAgentSessionServiceScopeTool } from '../service-scope-request/service-scope-tool';
import { requestAgentSessionWorktreeAttachTool } from '../worktree-attach-request/worktree-attach-tool';
import {
  offerTestSetupTool,
  recordTestSetupTool,
  stoppedSetupInstruction,
} from '../test-setup/test-setup';
import { pendingQuestions } from '../../run/pending-question-store';
import type { Run } from '../../run/run';
import { activeServicePlace } from '../../run/service-active-place';
import type { AgenticSession } from '../../session/types';
import { askTestRunnerQuestionTool } from './ask-test-runner-question-tool';
import { runTestScriptTool } from './run-test-script-tool';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';
import {
  assertCanStartAgain,
  canStillStart,
  resultStateOf,
  testChecklistInput,
  testCheckResult,
  testRunProgress,
  type TestRunProgress,
} from './test-run-progress';
import { isBehind, readCurrentTest, testRunnerApiConfiguration } from './test-run-snapshot';
import { TestRunServiceReader, type TestRunServiceNeeds } from './test-run-services';
import type { StartedTestRun } from './test-runs';

/** One admitted Service and the checkout this run works in for it. */
interface TestRunRepository {
  serviceId: string;
  path: string;
  kind: AgentSessionServicePlaceKind;
  /** Null when no branch is checked out, undefined when it could not be read. */
  branch: string | null | undefined;
}

const preparedTests = new WeakMap<
  object,
  {
    runId: string;
    progress: TestRunProgress;
    repositories: TestRunRepository[];
    /** Services the Test likely checks and what tests them; null when they could not be read. */
    needs: TestRunServiceNeeds | null;
    /** The person's message, or what the setup card asks of this turn. */
    reply: string | null;
    /** Nobody may be there to answer while a Test monitor runs the Test. */
    monitored: boolean;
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
    return "Hey Hey could not read which Services this Test checks. Work out what the Test checks from its steps, the items it cites (`get_context`) and the project's Services (`list_services`), then read what tests them with `get_edges`.";
  }
  if (needs.underTest.length === 0) {
    return "Neither the Test nor the tasks that fulfil the requirements it cites name a Service. Work out what the Test checks from its steps, the items it cites (`get_context`) and the project's Services (`list_services`), then read what tests them with `get_edges`.";
  }

  const relationships = needs.testedBy.map(
    ({ serviceId, testerId, testerName, description }) =>
      `- \`${serviceId}\` is tested by ${testerName ?? 'Service'} (\`${testerId}\`): ${description}`,
  );
  const testing = needs.testing.map((record) => {
    if (record.unreadable) {
      return `- \`${record.serviceId}\`: the recorded testing choice could not be read, so it is unknown.`;
    }
    const covers = record.scope ? `, covering: ${record.scope}` : ', covering the whole Service';
    return `- \`${record.serviceId}\`: ${record.choice} (${record.reason}${covers}), recorded ${record.recordedAt} by ${record.recordedBy}`;
  });
  const testingSection =
    testing.length > 0 ? `\n\nRecorded testing choices for them:\n\n${testing.join('\n')}` : '';
  return `Services linked to this Test or to the tasks that fulfil the requirements it cites: ${needs.underTest
    .map((serviceId) => `\`${serviceId}\``)
    .join(', ')}.

${
  relationships.length > 0
    ? `Recorded tested-by relationships for them:\n\n${relationships.join('\n')}`
    : 'None of them has a recorded tested-by relationship.'
}${testingSection}`;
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

/** Where the run works for each admitted Service, as the Run holds it. */
const readRepositories = (run: AgenticSession): TestRunRepository[] =>
  run.services.map(({ id, path }) => {
    const place = activeServicePlace(run, id);
    return {
      serviceId: id,
      path: place.kind === AgentSessionServicePlaceKind.Worktree ? place.worktreePath : path,
      kind: place.kind,
      branch: place.branch,
    };
  });

const describeBranch = (branch: TestRunRepository['branch']): string => {
  if (branch === undefined) {
    return 'its branch could not be read';
  }
  return branch === null ? 'no branch checked out' : `on branch \`${branch}\``;
};

const describeRepositories = (repositories: readonly TestRunRepository[]): string =>
  repositories.length === 0
    ? 'No repository is admitted yet.'
    : repositories
        .map(({ serviceId, path, kind, branch }) => {
          const folder =
            kind === AgentSessionServicePlaceKind.Worktree ? 'worktree' : 'main folder';
          return `- \`${serviceId}\`: ${folder} \`${path}\`, ${describeBranch(branch)}`;
        })
        .join('\n');

/** What to do about the script: where to look for it, and what to write or bring over. */
const describeScriptSteps = ({ test }: TestRunProgress): string => {
  const { freshness, regenerate, testId } = test;
  const { scriptPath, scriptCommit, scriptVersion, scriptState } = freshness ?? {};
  const writing =
    "Write a permanent test script in the testing Service's normal test location, following the runner's conventions and the existing tests there, from the captured assumptions, steps and expected outcome. When no existing spec or helper performs a step the way the Test words it, implement that step in the new script.";
  const findByTrailer = `\`git log -F --grep="Hey-Hey-Test: ${testId}"\` finds the commits that saved it, and their \`Hey-Hey-Script\` trailer names its path`;

  if (regenerate) {
    return `The person chose to regenerate this Test's script. ${writing} ${
      scriptPath
        ? `Write it at its existing path, \`${scriptPath}\`.`
        : `If a script for this Test already exists there, write it at that path: ${findByTrailer}.`
    } If that file already has uncommitted changes, or is not tracked by git, change nothing: the run is blocked, and the person's step is to commit or discard that file, which you name. Its origin is \`WRITTEN\`.`;
  }

  const recordedPath = scriptPath ? `at its recorded path, \`${scriptPath}\`, or ` : '';
  const bringOver =
    scriptPath && scriptCommit
      ? `If it is not there, but \`git cat-file -e "${scriptCommit}:${scriptPath}"\` shows its recorded commit is on this machine, bring that file over unchanged with \`git restore --source=${scriptCommit} --worktree -- "${scriptPath}"\`. Bring over any helper or fixture it needs that is also missing there the same way, and never replace one that exists. Do not fetch from a remote. Its origin is \`BROUGHT_OVER\`.`
      : 'No earlier commit of it is recorded, so there is nothing to bring over.';
  const recordedVersion = scriptVersion
    ? ` For an untracked script at the recorded path, use Test version ${scriptVersion}, ${
        scriptState === 'CURRENT'
          ? `with wording fingerprint ${freshness?.wordingFingerprint}, because the check before this run found it current`
          : 'and leave its wording fingerprint out'
      }.`
    : '';

  return `Use the first of these that applies:

1. Look for this Test's script where you work, ${recordedPath}through git: ${findByTrailer}. If the file is there, run it as it is, including fixes made since it was written. Don't rewrite it or commit it, unless the person asks you to fix it. Its origin is \`FOUND\`.
2. ${bringOver}
3. If neither exists, write one. ${writing} Its origin is \`WRITTEN\`.

A script you found or brought over keeps the Test version and wording it came from. Read both from the \`Hey-Hey-Test-Version\` and \`Hey-Hey-Test-Wording\` trailers of the newest commit of that file that has them; a later fix may have none.${recordedVersion} Never guess the wording fingerprint: leave it out when you can't establish it. An older script still runs, and Hey Hey notes that in the Test report.`;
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

/** What the runner is told when the person chose Stop for now on a blocked setup run. */
const readStoppedSetup = async (setupRequestId: string): Promise<string | null> => {
  const saved = await pendingQuestions.read(setupRequestId);
  return saved?.question.kind === 'test_setup' && saved.answer?.answers['choice'] === 'skipped'
    ? `\n\n${stoppedSetupInstruction(saved.question.testedService.name)}`
    : null;
};

/** The Test a setup card is about. A card starts the next run, so an unsaved result goes first. */
const targetOfSetupCard = async (run: Run): Promise<string> => {
  const { progress } = await readTestRun(run);
  assertCanStartAgain(progress);
  return progress.test.testId;
};

const startTestRunInput = z.strictObject({
  choice: z
    .enum(['RUN_ANYWAY', 'REGENERATE'])
    .optional()
    .describe('What the person chose for a Test that is behind, or that they want regenerated.'),
  revision: z
    .string()
    .min(1)
    .optional()
    .describe('The revision this tool returned when it said the Test is behind.'),
});

const describeStart = (result: StartedTestRun, monitored: boolean): object => {
  if (!result.started) {
    const { revision, changedItems, scriptState } = result.behind;
    return {
      started: false,
      revision,
      changed: changedItems.map(({ label }) => label),
      script: {
        NONE: 'none yet',
        CURRENT: 'matches the Test',
        OLDER: 'written from older Test wording',
        UNKNOWN: 'written from wording that could not be established',
      }[scriptState],
      next: monitored
        ? "Nothing was started: the Test is behind. Nobody may be there to answer, so don't ask. Submit `blocked` saying what is behind, with choosing Run anyway or Regenerate script for this Test as the person's step. The result already saved stays."
        : 'Nothing was started: the Test is behind. Tell the person what is behind and ask with ask_test_runner_question whether to run it anyway or regenerate its script, then finish your turn. When they answer, call start_test_run with their choice and this revision.',
    };
  }

  const { test } = result.progress;
  return {
    started: true,
    test: {
      name: test.name,
      ...(test.goal ? { goal: test.goal } : {}),
      ...(test.assumptions ? { assumptions: test.assumptions } : {}),
      steps: test.steps,
      expectedOutcome: test.expectedOutcome,
    },
    testVersion: test.testVersion,
    wordingFingerprint: test.freshness?.wordingFingerprint,
    script: describeScriptSteps(result.progress),
    next: 'This replaces the captured Test, its version and wording, and the script instructions you had. Use them for the assumptions, the commit trailers and the report. Call register_test_checklist with these steps, run the whole Test and record every check from this run: nothing carries over.',
  };
};

const testRunnerTools: PassThroughSubmissionToolDeclaration[] = [
  offerTestSetupTool(targetOfSetupCard, {
    lead: (serviceName) =>
      `I couldn't run this Test: nothing is recorded as testing ${serviceName} yet.`,
    async onOffered(run, testedService, requestId) {
      const runId = testRunIdOf(run);
      await testRunProgress.linkSetup(runId, requestId);
      // A Test monitor carries on unattended, so it cannot wait for the answer.
      if (run.taskMonitorId) {
        await testRunProgress.markSetupNeeded(runId, describeMissingTester(testedService));
        return 'This Test monitor run is recorded as Setup needed. Call create_report now with failureReason null and an empty evidence array, then finish without writing anything.';
      }
      return 'The card is your whole reply. Record nothing, call no report tool and write nothing: end your turn now. Their answer arrives as your next message.';
    },
  }),
  recordTestSetupTool,
  requestAgentSessionServiceScopeTool,
  requestAgentSessionWorktreeAttachTool,
  askTestRunnerQuestionTool,
  runTestScriptTool(
    (run, serviceId) =>
      readRepositories(run.session).find((repository) => repository.serviceId === serviceId)?.path,
  ),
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
      'Save the observed outcome for one registered check, including the final assertion. Use the exact check ID returned by register_test_checklist. If you recorded a check wrongly, record it again to correct it, until you submit the result. A check that changed because you ran the Test again belongs to a new run: call start_test_run first.',
    inputSchema: z.toJSONSchema(testCheckResult),
    async execute(ctx) {
      if (!ctx.run) {
        throw new Error('Test results require an active Run.');
      }
      const result = testCheckResult.parse(ctx.args);
      const { corrected } = await ctx.run.testRuns.record(result);
      const text = `${corrected ? 'Corrected' : 'Recorded'} ${result.checkId}.`;
      return { content: [{ type: 'text', text }] };
    },
  },
  {
    kind: 'pass_through',
    name: 'start_test_run',
    description:
      'Run this Test again in the same session. Submit the finished run first, including a failure: its result stays in the history. Starts a new run with no checks and returns the Test as it is now, which may have been edited. Any checks you have not submitted are dropped. Do not use it to retry a report that failed to save: call create_report again for that. If the Test is behind, it starts nothing and says what to do.',
    inputSchema: z.toJSONSchema(startTestRunInput),
    async execute({ run, args }) {
      if (!run) {
        throw new Error('Running a Test again requires an active Run.');
      }
      const { choice, revision } = startTestRunInput.parse(args);
      const result = await run.testRuns.startAgain(choice && { choice, revision });
      const described = describeStart(result, Boolean(run.taskMonitorId));
      return { content: [{ type: 'text', text: JSON.stringify(described) }] };
    },
  },
];

/** Which run the checklist and results in the prompt belong to, and what can happen next. */
const describeCurrentRun = (progress: TestRunProgress): string => {
  const { lastTestReport, results } = progress;
  const lastReport = lastTestReport
    ? `@[report:${lastTestReport.id}|Test report]`
    : 'a Test report';
  switch (resultStateOf(progress)) {
    case 'SAVED':
      return `The last run is finished and its result is saved in ${lastReport}. The checklist, results and conclusion below belong to that run. To run the Test again, call \`start_test_run\` first.`;
    case 'UNSAVED':
      return "The last run's result was submitted but isn't fully saved. Call `create_report` again before anything else, to finish saving that same result. The checklist and results below belong to that run.";
    case 'UNTRACKED':
      return "The checklist, results and conclusion below belong to a finished run. If its result isn't saved, call `create_report` again. To run the Test again, call `start_test_run` first.";
    case 'OPEN':
      return results.length > 0
        ? 'A run is in progress. The checklist and results below belong to it: continue from them.'
        : 'This run has recorded no checks yet.';
  }
};

// After idle eviction a reply carries only the new message.
function restoreTestLaunch(stored: TestRunProgress | null): RunCreatePayloadTestRunner {
  if (!stored) {
    throw new Error('The Test ID is required.');
  }

  const { test } = stored;
  return {
    promptType: LocalPromptType.TestRunner,
    testRun: {
      targetItemId: test.testId,
      ...(test.guidance != null && { guidance: test.guidance }),
      ...(stored.setupRequestId && { setupRequestId: stored.setupRequestId }),
      ...(test.regenerate && { scriptAction: 'REGENERATE' }),
      ...(test.ranAnyway &&
        test.freshness && { acceptedFreshnessRevision: test.freshness.revision }),
    },
  };
}

export const testRunnerHandler = {
  id: 'test_runner',
  promptType: LocalPromptType.TestRunner,
  sessionRole: SessionRole.Implementation,
  runnerKind: 'provider_session',
  launchEntity: 'none',
  service: 'optional',
  additionalAllowedTools: ['list_services'],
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

  async prepare(run, input: RunCreatePayloadTestRunner | LocalCodingFreeformPromptPayload, deps) {
    const { organizationId, projectId } = run.contextMetadata;
    const runId = run.agentic_session_id;
    let taskId: string | undefined;
    try {
      let stored = await testRunProgress.read(runId);
      let payload = 'testRun' in input ? input : restoreTestLaunch(stored);
      taskId = payload.testRun?.targetItemId;
      if ('userMessage' in input) {
        deps.logger.debug('test_runner.follow_up.restored', { runId, taskId });
      }
      if (!taskId) {
        throw new Error('The Test ID is required.');
      }
      // Test authoring hands a chosen setup to the runner within its own session on the Feature.
      if (
        !payload.testRun?.setupRequestId &&
        run.entity &&
        (run.entity.entityType !== 'TASK' || run.entity.entityId !== taskId)
      ) {
        throw new Error('The Test ID does not match the session’s work item.');
      }
      const repositories = readRepositories(run);
      const preparedPayload = { ...payload };
      const configuration = testRunnerApiConfiguration(deps);
      const api = new TasksApi(configuration);
      const services = new TestRunServiceReader(
        {
          tasks: api,
          agentEdges: new AgentEdgesApi(configuration),
          services: new ServicesApi(configuration),
        },
        deps.logger,
      );
      const testScope = { organizationId, projectId, taskId };
      // A setup run launched again from its card carries the current setup; a reply does not.
      if (
        'testRun' in input &&
        stored &&
        canStillStart(stored) &&
        stored.test.testId === taskId &&
        stored.setupRequestId &&
        stored.setupRequestId === payload.testRun.setupRequestId
      ) {
        stored = await testRunProgress.retryBlocked(runId, payload.testRun.guidance || null);
        payload = restoreTestLaunch(stored);
        deps.logger.debug('test_runner.setup_run.reopened', { runId, taskId });
      }
      const prepare = async (saved: TestRunProgress, linkedServiceIds: string[]) => {
        const setupRequestId = payload.testRun.setupRequestId;
        const progress = setupRequestId
          ? await testRunProgress.linkSetup(runId, setupRequestId)
          : saved;
        const needs = await services.read(
          { organizationId, projectId, testId: progress.test.testId },
          { serviceIds: linkedServiceIds, requirements: progress.test.requirements },
        );
        const reply =
          'userMessage' in input
            ? turnUserMessageBlock(input.userMessage)
            : setupRequestId
              ? await readStoppedSetup(setupRequestId)
              : null;
        const monitored = Boolean(run.contextMetadata.taskMonitorId);
        preparedTests.set(preparedPayload, {
          runId,
          progress,
          repositories,
          needs,
          reply,
          monitored,
        });
        deps.logger.debug('test_runner.prepared', {
          runId,
          taskId,
          repositories: repositories.map(({ serviceId, kind, branch }) => ({
            serviceId,
            kind,
            branch: branch === undefined ? 'unreadable' : branch,
          })),
          servicesUnderTest: needs?.underTest ?? null,
          monitored,
        });
        return { payload: preparedPayload };
      };
      if (stored) {
        // A run started again has its own choices about a Test that is behind, not the launch's.
        const choicesDiffer =
          !stored.startedAgain &&
          (Boolean(stored.test.regenerate) !== (payload.testRun.scriptAction === 'REGENERATE') ||
            (stored.test.ranAnyway &&
              stored.test.freshness?.revision !== payload.testRun.acceptedFreshnessRevision));
        if (
          stored.test.testId !== taskId ||
          stored.test.guidance !== (payload.testRun.guidance ?? null) ||
          choicesDiffer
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
      const current = await readCurrentTest(api, testScope);
      const regenerate = payload.testRun.scriptAction === 'REGENERATE';
      const behind = isBehind(current.freshness);
      if (
        (behind || regenerate) &&
        payload.testRun.acceptedFreshnessRevision !== current.freshness.revision
      ) {
        throw new Error(
          'This Test is behind. Review the current changes and choose Run anyway before starting.',
        );
      }
      const progress = await testRunProgress.capture(runId, {
        ...current,
        ranAnyway: behind && !regenerate,
        regenerate,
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
    const { progress, repositories, needs, reply, monitored } = readPreparedTest(payload);
    return `# Test runner

Run this one Test and verify its written expected outcome with the test runner the project already uses for what the Test checks. Hey Hey records where tests live as tested-by relationships between Services; use them instead of searching repositories for a test setup.

## Where the Test runs

1. Work out which Services the Test checks. Start from the Services below and match them to the Test's steps, expected outcome and cited items. Not every Service listed is necessarily checked, and the Test may check one that is not listed; \`list_services\` names the project's Services. When you cannot tell which Service it checks, ${
      monitored
        ? "don't ask: submit \`blocked\` (see below), with the question and the candidate Services as the person's \`step\`."
        : 'ask with \`ask_test_runner_question\`, one option per candidate Service, then finish your turn without recording a result.'
    }
2. The tested-by relationships recorded for the listed Services are below. Each names a Service that holds tests for another, possibly the same Service, and its description says what those tests are and how they run, including the runner (Playwright, Cypress, Vitest or any other). For a Service the Test checks that is not listed, read what tests it with one \`get_edges\` call: \`edgeType: "TESTED_BY"\` and the Services as seeds (\`entityType: "SERVICE"\`, up to 10 per call).
3. Pick the relationship that fits this Test, for example end-to-end tests for steps a person takes in the product. Run guidance that names a runner or Service takes precedence. When more than one fits and you cannot tell which to use, ${
      monitored
        ? "don't ask: submit \`blocked\` (see below), with the question and each candidate's testing Service and runner as the person's \`step\`."
        : "ask with \`ask_test_runner_question\`, one option per candidate naming its testing Service and runner. Finish your turn without recording a result; the question appears after your reply. The person's answer arrives as your next message; continue the run from there with the setup they chose."
    }
4. Use the runner the chosen relationship describes, in the testing Service's repository: the admitted repository with that Service ID. Use its installed runner, configuration and authentication, and build on its existing fixtures and helpers. Do not search other repositories for a test setup, and do not run or write in them. The run is given only the Services it is expected to need, which may be none; when the testing Service, or a Service the run guidance names, is not admitted, call \`request_agent_session_service_scope\` with its ID once and wait for the decision. Reading the code under test needs no access, so do not request it for that. If the testing Service is still not admitted and no check has run, the run is blocked (see below).

The listed Services' recorded testing choices are below; for a Service that is not listed, the same \`get_edges\` read returns \`testingByService\`: a Service's recorded testing choice, in the person's words, with the date and who recorded it (\`not_wanted\`, wholly or for the parts its scope names; or \`not_yet\`; \`unreadable\` means unknown). A choice only stops setup offers the person did not ask for. This Test was run on purpose, so a recorded choice does not change what you do when nothing tests a Service the Test checks: show the setup card as below, and say in the card's context that the person recorded "not yet" or "not wanted" and when, so they can answer quickly. Use the wording and date with judgement; it is not a rule.

When nothing tests a Service the Test checks, call \`offer_requirement_test_setup\` with its Service ID once, before writing anything to the person and before recording any check. The card is your whole reply: end your turn without recording a result, unless the tool tells you this is a Test monitor run. The person may answer much later.

Their answer arrives as your next message and nothing has been recorded yet. Choosing to set tests up is the person's approval: you record the setup yourself once this Test has run with it and reached a pass or a fail (a fail still proves it), and nothing needs approving afterwards. Never tell the person to run the Test again.
- They chose existing tests: run this Test now in the chosen Service, using their description as the command to follow.
- They asked for help: help in the Service that will hold the tests, asking with them if it is not yet clear which. If it is not admitted, call \`request_agent_session_service_scope\` with its ID and wait. Run the Test and fix what stops it. Edit files only when the person asks you to. End with a run, not with instructions.
- They skipped or declined: record Setup needed, because no Service is recorded as testing the one this Test checks.

After a run of a setup chosen on the card, add \`setup\` to the TEST_REPORT payload: \`command\` is the command that ran the Test. When the card did not name the testing Service (they asked for help), also supply \`testingServiceId\` and \`description\`, a reusable plain-language account of what the tests are, the runner, where they target by default and how to point them elsewhere, and a run command to run from the root of the testing Service's own checkout, with no absolute paths, usernames or other details of this machine. Once that TEST_REPORT is saved with a pass or a fail, recording the setup is your job: call \`record_test_setup\` with the card's requestId (\`setupRequestId\` below) after it. It names the run that proved the setup and shows the result on the card, so do not describe the card. If it reports a failure, tell the person in one sentence why it failed. The card offers Try again, which records without running the Test again, so never ask them to run the Test again. Do not record after a Setup needed result. Once the setup is recorded, later runs in this session need neither \`setup\` nor \`record_test_setup\`.

### Setup needed

Setup needed describes a Service, never this Test or this session. It means one of two things: no Service is recorded as testing the one this Test checks, or the testing Service has no test runner set up. Nothing else is Setup needed. You judge which applies. When one does and the person is not setting it up with you, call \`create_report\` with failureReason null, an empty evidence array and \`setupNeeded\` naming the Service and whether its testing Service or its test runner is missing.

### When the sandbox stops the script

Your commands run in a sandbox that writes only to the run's folders and cannot start another sandbox inside it. A Test can need more, for example when it starts an agent or writes to the home folder. Run the script in the sandbox first, unless it says it must run from a normal terminal. When the sandbox stops it, call \`run_test_script\` with the command and the reason: Hey Hey asks the person whether to run it outside the sandbox. Their answer arrives as your next message. When they approve, call the tool again with the approval ID it gave you, and Hey Hey runs that exact command once in the testing Service's folder. When they decline, submit \`blocked\` (see below) saying so. Never hand the person a command because of the sandbox.

Ask only for this Test's script. Finish and commit the script before you ask, and don't change it afterwards: the person approved it as it was. Give the whole command, with any settings the script's own instructions ask for, such as which build of the app to test; work out their values from this machine. While the script runs, call the tool again to wait and run nothing else, because other commands can disturb what the Test observes. Then record the checks from its output as usual.

### When something else blocks the run

Everything else that stops the run before a check has run is a blocker, not Setup needed and not a failure: an app that isn't running, sign-in that fails, refused access, an assumption that can't be met, missing written steps or expected outcome, or a script that couldn't be committed.

1. Do everything you can first. Install packages that aren't installed yet with the project's own install command. Write any missing script, helper or fixture, and commit them as described under Script, even when you can't run the script here. Work through what you can another way.
2. When only the person can do what is left, call \`create_report\` with target null, failureReason null, an empty evidence array and \`blocked\`: \`reason\` is what stops the run, in plain words, and \`step\` is the exact step or command for the person, including where to run it. Record no pass or fail for a check you didn't run. The Test gets no new result and keeps its previous one.
3. ${
      monitored
        ? "This is a Test monitor run, so nobody may be there to answer. Don't ask questions: where you would ask, such as which of two setups to use, make the question the person's \`step\` and submit \`blocked\`. Then finish; the monitor shows your reason and step and carries on. If the person writes to you in this session, continue with them from what they report."
        : 'Follow what the tool returns: it says whether a card shows the step or your reply does. Then end your turn. When the person reports back, continue this run from there. Output they give you from running the script is something you can record checks from.'
    }

Sign-in belongs to the project's own setup. Never ask the person for credentials. Once any check has run, the result is a pass or a failure: use failureReason instead.

${describeNeeds(needs)}

${codingWorktreeAttachGuidance}

## Where you work

This run works in these folders, which the person chose or approved:

${describeRepositories(repositories)}

For a Service approved later, work in the editing folder its approval message names. Find, write, run and commit the script only in the testing Service's folder; read the others. Never create or switch a branch or worktree, and never work in another checkout of the same repository. A script that is missing here is no reason to ask to move.

## Script

${describeScriptSteps(progress)}

### Committing it

Execute the script once and inspect the output. Commit a script you wrote or brought over, including when its assertion fails:

1. Read the branch checked out now, with \`git symbolic-ref --short -q HEAD\` in that folder. Commit on that branch, whatever its name.
2. Commit only the files this run wrote or brought over: the script, and any helper or fixture it created or brought over for it. Name each path: \`git add -- <paths>\`, then \`git commit --only -- <paths>\`. Everything else in the folder, staged or not, belongs to the person: don't commit, stage, unstage, stash or change it.
3. Include these Git trailers:
Hey-Hey-Test: ${progress.test.testId}
Hey-Hey-Test-Version: ${progress.test.testVersion}
Hey-Hey-Script: <repository-relative path>
Hey-Hey-Test-Wording: ${progress.test.freshness?.wordingFingerprint}
For a script you brought over, use its original version and wording in the trailers instead, and leave the wording out when it is unknown.
4. Verify that the committed tree contains the script at that path.

When no branch is checked out, a commit would belong to no branch and be lost. Run the Test anyway, make no commit, leave the files where you wrote them and record the result. That is neither a blocker nor a failure.

In the report's \`script\` field, give \`path\`, \`origin\`, \`testVersion\`, \`wordingFingerprint\` when known, and \`commit\`: the full hash of the newest commit of that file on the branch, holding exactly what you ran. Leave \`commit\` out when what you ran is not committed, so the Test report says it was not saved to a branch.

Use the runner only to execute the selected script. If committing or verifying fails after a check ran, record the cause in failureReason; before that, the run is blocked. Preserve the Test and application code.

Apply the run guidance when supplied. With no guidance, take the environment, sign-in and way of running from the testing Service's existing setup as it is. Keep credentials and sensitive URL parameters out of reports and evidence links.

## Assumptions

When the Test captured below has \`assumptions\`, make sure each one is true before the first step, using the project's own setup and fixtures. A new script does whatever work that takes. They are not steps: never add them to the checklist. When you can't make one true and no check has run, the run is blocked, naming that assumption.

## Recording results

Before executing the script, call register_test_checklist. Split the written steps into individual actions and copy the text verbatim into the array, without dropping Markdown markers or any written text. The host checks that the entries join back to the full steps, assigns IDs and appends the complete expected outcome as a separate assertion. If this run already has a checklist, reuse its IDs and continue from its recorded results.

${describeCurrentRun(progress)}

Only run from admitted repositories: those listed below and any approved later. Write nothing until you have one. If execution fails, identify the step and the cause. Call record_test_check as each check finishes. Use PASSED only for executed checks observed to pass, including the separate expected-outcome check after verifying the entire written outcome. Never record a pass for a check you could not execute. If you recorded a check wrongly, record it again before you submit. Record the actual target you observed. Use a null target if none was reached. Include links to evidence that is already on the web, such as a build log or a trace, in \`evidence\`.

Add the video and screenshots the runner saved to \`media\`, as an array of absolute file paths, whether the run passed or failed. Find them in the runner's output, which usually prints where it saved them, or in its configured output folders, and take only the files this run made. When the person ran the command and pasted its output, take the paths from what they pasted and resolve relative ones against the folder they ran it in. Images (PNG, JPEG, WebP, GIF) and videos (MP4, WebM) can be shown. Hey Hey keeps its own copy with this run on this computer and nothing is uploaded, so submit the files where they are: don't copy, convert or upload them, and never write a local path in \`evidence\`, a check's detail or \`failureReason\`. Leave \`media\` out when the runner saved none; don't change the project's runner configuration to record some.

Submit the result with create_report using reportType TEST_REPORT and audience PROJECT_VISIBLE. That is your last action, with two exceptions described in this prompt: \`record_test_setup\` after a pass or a fail of a setup chosen on the card, and then the question about an application error. Supply payload fields target, failureReason, evidence and script, media when the runner saved any, setupNeeded or blocked only as described above, and setup only as described above. Set failureReason to null unless execution failed outside a check, and use an empty evidence array if no links are available. The runtime uses the saved checklist and outcomes to build both records. If saving fails, call create_report again: it finishes that same result, even in a later turn. Resubmit only for that.

### Running the Test again

You can run this Test as many times as needed in this session, and each completed run saves its own result. The Test shows the newest one, and earlier ones stay in its history. No single result is final, so never tell the person that a later pass or failure can't be saved.

1. Submit each completed run with create_report, including a failure, before you run again.
2. Call \`start_test_run\`. It returns the Test as it is now, which replaces the captured Test below. If the Test is behind, it starts nothing and says what to do.
3. Run the whole Test, not only the part that failed, and record every check from that run. Then submit it.

When the person asks you to fix this Test's script, change it, commit it as described under Script with the version and wording trailers the script already had, and then run again. Never weaken the script to get a pass: it must still perform every written step and check the whole expected outcome. If the application is what fails, follow the next section.

### When the application is what fails

An error in the application is something that gets in a person's way too, such as a toolbar covering the button a step presses. A mistake in the script is not one. Leave the application's code alone, and add no workaround to the script before the person chooses one, even when the way past the error is obvious.

1. Record the check as failed and submit the failed result with create_report.
2. Tell the person what is wrong in the application, what someone using it would experience, and that the application should be fixed.
3. Ask with \`ask_test_runner_question\`, then finish your turn. Offer these two options in this order:
   - File a Bug (recommended): the application gets fixed, and the Test stays failed until it is.
   - Work around it in the script: say exactly what the script would do. Make it extremely clear that this is only a workaround: the Test can pass, but the application stays broken for the people using it, and the script may no longer catch this error.${
     monitored
       ? '\n\n   This is a Test monitor run. Ask here too: the failed result is already saved, so the monitor carries on, and the question waits in this session for whenever the person answers.'
       : ''
   }

Their answer arrives as your next message.

- **Bug:** use \`unified_search\` to check that no open Bug already covers it; if one does, point the person to it. Otherwise read \`get_tool_guidance\` for \`create_work_item\` with work item type \`BUG\`, and \`get_context\` on the Feature that owns the broken behavior, which becomes the Bug's parent. Then propose the Bug with \`create_work_item\`: what happens, what should happen, how to reproduce it, and the failed run's Test report as evidence, mentioned as \`@[report:<id>|Test report]\`. Leave the script as it is. Tell the person the Bug is ready for them to review.
- **Workaround:** change only this Test's script. Get past the error the way a person using the application could, and keep every written step and the whole expected outcome. Mark the place with a comment that starts \`Hey-Hey-Workaround:\` and names the application error, so it can be removed once that is fixed. Commit it as described under Script, call \`start_test_run\` and run the whole Test. If everything passes, the result is a pass. In your reply, say that it passed with a workaround and that the application still needs fixing.

Whenever a check passes through a workaround, give \`workaround\` with it in \`record_test_check\`, so the Test report says so. This includes a script you found with a \`Hey-Hey-Workaround:\` comment: the person already chose that one, so don't ask about it again.

Captured Test, run guidance and admitted repositories:
${JSON.stringify({ ...progress, repositories }, null, 2)}${reply ?? ''}`;
  },

  buildStartingMessage: () => 'Running Test…',
} satisfies PromptTypeHandler<RunCreatePayloadTestRunner>;
