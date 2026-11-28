import {
  SessionRole,
  LocalPromptType,
  type LocalRunEvalPromptPayload,
} from '@hey-hey/contracts/agent-bridge';
import { LocalReasoningEffort } from '../../shared/agent-bridge-contract/contract';
import type { EvalModelSetting } from '@hey-hey/contracts/api/models';
import type { RegisteredChildLaunchRequest } from '../../run/child-agent-launcher';
import {
  defaultAddUserMessage,
  type ProceduralRunContext,
  type UserLaunchablePromptTypeHandler,
} from '../prompt-type-handler';
import { EVAL_JUDGE_HANDLER_ID, EvalAssessmentSubmission } from './eval-judge.handler';
import { EvalCaseSearchScope } from './eval-case-search-scope';
import { EvalReportRecorder } from './eval-report-recorder';
import { runEvalAttempts, type EvalRunnerPorts, type EvalRunTally } from './eval-runner';
const EVAL_WORK_ITEM_TYPE_KEY = 'EVAL' as const;

const REASONING_EFFORTS: ReadonlySet<string> = new Set(Object.values(LocalReasoningEffort));

/** The child launch settings a recorded model setting selects. */
const toLaunchSettings = (
  setting: EvalModelSetting,
): Pick<RegisteredChildLaunchRequest, 'provider' | 'model' | 'reasoningEffort'> => {
  const { reasoningEffort } = setting;
  if (reasoningEffort !== undefined && !REASONING_EFFORTS.has(reasoningEffort)) {
    throw new Error(`Recorded reasoning effort "${reasoningEffort}" is not supported.`);
  }
  return {
    provider: setting.provider,
    model: setting.model,
    ...(reasoningEffort !== undefined
      ? { reasoningEffort: reasoningEffort as LocalReasoningEffort }
      : {}),
  };
};

const describeFailure = (error: unknown): string =>
  error instanceof Error ? (error.stack ?? error.message) : String(error);

const describeTally = (tally: EvalRunTally, stopped: boolean): string => {
  const parts = [
    `${tally.completed} completed`,
    `${tally.errored} with errors`,
    `${tally.stopped} stopped`,
  ];
  return `${stopped ? 'Eval run stopped' : 'Eval run finished'}: ${parts.join(', ')}.`;
};

const runRecordedAttempts = async (
  payload: LocalRunEvalPromptPayload,
  { session, deps }: ProceduralRunContext,
  signal: AbortSignal,
): Promise<string> => {
  const recorder = EvalReportRecorder.create({
    accessToken: await deps.auth.getAccessToken(),
    apiBaseUrl: deps.apiBaseUrl,
    organizationId: session.contextMetadata.organizationId,
    evalRunId: payload.evalRunId,
  });
  const caseSearchScope = new EvalCaseSearchScope(
    {
      organizationId: session.contextMetadata.organizationId,
      projectId: session.contextMetadata.projectId,
    },
    { accessToken: await deps.auth.getAccessToken(), apiBaseUrl: deps.apiBaseUrl },
  );
  const launcher = deps.childAgentLauncher;
  const ports: EvalRunnerPorts = {
    recorder,
    logger: deps.logger,
    now: () => new Date(),
    async launchTarget(attempt, options) {
      if (!deps.evalAttemptExecution) {
        throw new Error('Eval attempt execution is unavailable.');
      }
      const searchScope = await caseSearchScope.read(attempt.caseInput.evalCaseId);

      return deps.evalAttemptExecution.execute(session, attempt, {
        ...options,
        searchScope,
        onProviderSessionIds: (ids) =>
          recorder.updateAttempt(attempt.attemptId, { attemptProviderSessionIds: ids }),
        onTurnsRecorded: (turns) => recorder.updateAttempt(attempt.attemptId, { turns }),
        onWorkspaceSettled: (settled) => recorder.updateAttempt(attempt.attemptId, settled),
      });
    },
    async judge(attempt, output, judgeSignal) {
      let judgeSessionId: string | undefined;
      const submission = new EvalAssessmentSubmission(attempt.caseInput);
      const result = await launcher
        .launchRegistered(EVAL_JUDGE_HANDLER_ID, {
          parentSession: session,
          childSubmissionTool: submission,
          onProviderSessionId: async (id) => {
            if (!id.startsWith('pending_')) {
              await recorder.updateAttempt(attempt.attemptId, { judgeProviderSessionId: id });
            }
          },
          onExecutionCreated: async (child) => {
            judgeSessionId = child.agentic_session_id;
            await recorder.updateAttempt(attempt.attemptId, { judgeSessionId });
          },
          payload: { caseInput: attempt.caseInput, ...output },
          signal: judgeSignal,
          ...toLaunchSettings(payload.judgeSetup),
        })
        .catch((error: unknown) => {
          deps.logger.error('run_eval.attempt.judge_failed', {
            runId: session.agentic_session_id,
            caseInputId: attempt.caseInput.id,
            attemptId: attempt.attemptId,
            repeat: attempt.repeat ?? null,
            error: describeFailure(error),
          });
          throw error;
        });
      if (!result.assistantCompleted || !submission.assessment) {
        throw new Error('The judge ended without an assessment.');
      }
      return {
        assessment: {
          ...submission.assessment,
          ...(judgeSessionId ? { judgeSessionId } : {}),
        },
      };
    },
  };
  await deps.evalAttemptExecution?.sweepWorkspaces();
  deps.logger.info('run_eval.started', {
    runId: session.agentic_session_id,
    evalRunId: payload.evalRunId,
    attemptCount: payload.attempts.length,
    maxConcurrentAttempts: payload.settings.maxConcurrentAttempts,
    attemptTimeLimitSeconds: payload.settings.attemptTimeLimitSeconds ?? null,
    attemptTokenLimit: payload.settings.attemptTokenLimit ?? null,
    repeatsPerAttempt: payload.settings.repeatsPerAttempt ?? null,
  });
  const tally = await runEvalAttempts(
    {
      attempts: payload.attempts,
      settings: payload.settings,
      signal,
    },
    ports,
  );
  deps.logger.info('run_eval.ended', {
    runId: session.agentic_session_id,
    evalRunId: payload.evalRunId,
    runStopped: signal.aborted,
    ...tally,
  });
  return describeTally(tally, signal.aborted);
};

/**
 * Runs a launched eval as a fixed procedure: every recorded attempt as a fresh
 * ordinary inert Run of its real target handler, then a separate judge. No coordinating
 * agent exists; only the targets and the judge are agents.
 */
export const runEvalHandler: UserLaunchablePromptTypeHandler<LocalRunEvalPromptPayload> = {
  id: 'run_eval',
  sessionRole: SessionRole.Review,
  promptType: LocalPromptType.RunEval,
  service: 'optional',
  launchEntity: 'required',
  implementationReadiness: 'none',
  eligibleWorkItemTypeKeys: [EVAL_WORK_ITEM_TYPE_KEY],
  runnerKind: 'procedural',
  providerSessionCountsForContext: false,
  reports: [],

  runProcedure: runRecordedAttempts,

  async onStartupFailure(payload, { session, deps }, message) {
    const recorder = EvalReportRecorder.create({
      accessToken: await deps.auth.getAccessToken(),
      apiBaseUrl: deps.apiBaseUrl,
      organizationId: session.contextMetadata.organizationId,
      evalRunId: payload.evalRunId,
    });
    const results = await Promise.allSettled(
      payload.attempts.map((attempt) =>
        recorder.updateAttempt(attempt.attemptId, {
          status: 'ERROR',
          completedAt: new Date().toISOString(),
          error: { code: 'EVAL_STARTUP_FAILED', message },
        }),
      ),
    );
    const failed = results.find((result) => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
    await recorder.setRunStatus('FINISHED');
    deps.logger.error('run_eval.startup_failed', {
      evalRunId: payload.evalRunId,
      attemptCount: payload.attempts.length,
      message,
    });
  },

  // The procedure owns the Turn; no provider reads a prompt.
  buildPrompt(): string {
    return '';
  },

  addUserMessage: defaultAddUserMessage,

  buildStartingMessage(): string | null {
    return 'Starting Eval...';
  },
};
