import { RequirementTestSetupChoice } from '@hey-hey/contracts/api/models';
import type {
  FinishedTestRun,
  TestRunBlocker,
  TestRunProgress,
} from '../test-runner/test-run-progress';
import { buildNotRunResult, buildTestRunReports } from '../test-runner/test-runner-result';
import { TestRunMedia } from '../test-runner/test-run-media';
import { readTestRun } from '../test-runner/test-runner.handler';
import {
  hasExecuted,
  resultStateOf,
  testRunConclusion,
  testRunProgress,
} from '../test-runner/test-run-progress';
import type { Turn } from '../../turn/turn';
import { ReportUsageSnapshotter } from '../../provider-usage/report-usage-snapshotter';
import {
  parseChangeWalkthroughPayload,
  verifyChangeWalkthrough,
  withHostOwnedWalkthroughFields,
} from '../review-subagent/change-walkthrough-sources';
/**
 * Universal `create_report` pass-through submission tool.
 *
 * Registered on every Run at creation time (not per-handler) so every agent,
 * regardless of its handler, routes its report through `createReportProxy`.
 * This closes the gap where the platform `mcp__heyhey-platform__create_report`
 * tool was directly reachable, bypassing the report-emission lifecycle channel
 * and leaving the monitor pipeline blind to those reports. The proxy persists
 * via the platform REST report endpoint, then returns MCP content for the local
 * submission-tool transport.
 *
 * The proxy already publishes the lifecycle event after persisting the report.
 * This wrapper does not publish it again — it only appends the chain entry and
 * forwards the platform's response content to the agent.
 */

import { z } from 'zod';
import { NOOP_LOGGER, type ServerLogger } from '../../server/logger';

import { ReportAudience, ReportRelatedEntityType, ReportType } from '../../shared/api/index';
import { LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import {
  isCreateReportPersistedFailure,
  type CreateReportProxy,
  type CreateReportProxyResult,
} from './create-report-proxy';
import {
  projectReportEvidenceLedgers,
  type ProjectReportEvidenceLedgers,
} from '../project-report/project-report-evidence-store';
import {
  assertProjectReportEvidenceRead,
  parseProjectReportPreparedEvidence,
  stampProjectReportCoverage,
} from '../project-report/project-report-submission';
import {
  SubmissionToolCorrectableError,
  type PassThroughSubmissionToolDeclaration,
  type SubmissionToolExecuteContext,
} from './types';
import type { Run } from '../../run/run';
import type { ReportChainEntry } from '../../run/types';
import { isReviewFollowUpReportType } from '../prompts/report-chain';
import { parseFeatureSyncDecisionReport } from './feature-sync-decision/schemas';
import type { ImplementReportDecision } from '../../turn/turn-change-record';

export const CREATE_REPORT_TOOL_NAME = 'create_report';

export const CREATE_REPORT_INPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ragEnabled: {
      type: 'boolean',
      description:
        'Whether this report may be reused as project knowledge. The execution may force exclusion.',
    },
    schemaVersion: {
      type: 'integer',
      minimum: 1,
      description:
        'Report envelope schema version. Omitted means legacy version 1; grouped Feature Sync decisions require 2.',
    },
    reportType: {
      type: 'string',
      description: 'Discriminator selecting which report payload variant to persist.',
    },
    audience: {
      type: 'string',
      enum: ['WORKFLOW_ONLY', 'PROJECT_VISIBLE', 'ORGANIZATION_VISIBLE'],
      description: 'Who the report is intended for.',
    },
    payload: {
      type: 'object',
      additionalProperties: true,
      description:
        'The full report payload. Must satisfy the JSON Schema returned by get_report_schema for this reportType.',
    },
    entities: {
      type: 'array',
      description: 'Entities this report references.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          entityType: { type: 'string', enum: Object.values(ReportRelatedEntityType) },
          entityId: { type: 'string', format: 'uuid' },
          relation: { type: 'string', enum: ['PRIMARY', 'CONTEXT'] },
        },
        required: ['entityType', 'entityId'],
      },
    },
    linkedEntities: {
      type: 'array',
      description: 'Optional list of entities mentioned inline in the report body.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          entityType: { type: 'string', enum: Object.values(ReportRelatedEntityType) },
          entityId: { type: 'string', format: 'uuid' },
        },
        required: ['entityType', 'entityId'],
      },
    },
    parentReportId: {
      type: 'string',
      format: 'uuid',
      description: 'Optional parent report ID for hierarchical grouping.',
    },
    agent: {
      type: 'string',
      description:
        'Optional report-level agent identity. The run-aware CLI wrapper stamps this from the active run/session when available.',
    },
  },
  required: ['reportType', 'audience', 'payload'],
};

const readPayload = (args: Record<string, unknown>): Record<string, unknown> | null => {
  const payload = args['payload'];
  return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : null;
};

const readObject = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * The part of an IMPLEMENT payload the agent authors. File fields the agent
 * may still send (`filesChanged`, `edits`) are dropped: the CLI records them.
 */
const agentImplementReportSchema = z.object({
  summary: z.string().min(1),
  decisions: z
    .array(
      z.object({
        topic: z.string().min(1),
        choice: z.string().min(1),
        reasoning: z.string().optional(),
        location: z
          .object({
            file: z.string().min(1),
            startLine: z.number().int().optional(),
            endLine: z.number().int().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

type AgentImplementDecision = NonNullable<
  z.infer<typeof agentImplementReportSchema>['decisions']
>[number];

type BuiltTestReport = ReturnType<typeof buildTestRunReports>['report'];
type TestRecordPayload =
  | ReturnType<typeof buildTestRunReports>['report' | 'verdict']
  | ReturnType<typeof buildNotRunResult>;

/** Drops absent optional fields so the decision matches the generated payload type. */
const toReportDecision = ({
  reasoning,
  location,
  ...decision
}: AgentImplementDecision): ImplementReportDecision => ({
  ...decision,
  ...(reasoning !== undefined ? { reasoning } : {}),
  ...(location !== undefined
    ? {
        location: {
          file: location.file,
          ...(location.startLine !== undefined ? { startLine: location.startLine } : {}),
          ...(location.endLine !== undefined ? { endLine: location.endLine } : {}),
        },
      }
    : {}),
});

const IMPLEMENT_HELD_CONTENT = [
  {
    type: 'text',
    text: JSON.stringify({
      status: 'held',
      message:
        "Your summary and decisions will be attached to each changed Service's IMPLEMENT report when this turn ends. Hey Hey records the changed files and line edits itself. If nothing changed, no report is written.",
    }),
  },
];

const readRunAgent = (run: Run): string | null => {
  const session = run.session as { provider_session_id?: unknown };
  if (typeof session.provider_session_id !== 'string') return null;
  const agent = session.provider_session_id.trim();
  if (agent.length === 0 || agent.startsWith('pending_')) return null;
  return agent;
};

const withRunAgent = (args: Record<string, unknown>, run: Run): Record<string, unknown> => {
  const agent = readRunAgent(run);
  const rest = { ...args };
  delete rest['agent'];
  if (agent === null) return rest;
  return {
    ...rest,
    agent,
  };
};

interface PersistOptions {
  isProjectReportRun: boolean;
  usageExecutionId?: string | undefined;
  serviceId?: string;
}

type TestSubmissionResult = Pick<CreateReportProxyResult, 'content'>;

const textResult = (text: string): Pick<CreateReportProxyResult, 'content'> => ({
  content: [{ type: 'text', text }],
});

const testReportMention = (reportId: string | undefined): string =>
  reportId ? `@[report:${reportId}|Test report]` : 'its Test report';

const describeAlreadySaved = ({ lastTestReport }: TestRunProgress): string =>
  `This run's result is already saved in ${testReportMention(lastTestReport?.id)} and never changes, so nothing new was saved. To run the Test again, call start_test_run, run the whole Test, record every check from that run, then submit it.`;

export class CreateReportTool implements PassThroughSubmissionToolDeclaration {
  public readonly kind = 'pass_through' as const;
  public readonly name = CREATE_REPORT_TOOL_NAME;
  public readonly description =
    'Persist a report to the platform and register it in the run report chain. ' +
    'Accepts the same arguments as the platform create_report tool. Follow the generated payload ' +
    'contract in the active prompt; call get_report_schema first when that reportType is available there.';
  public readonly inputSchema = CREATE_REPORT_INPUT_SCHEMA as unknown as Record<string, unknown>;
  private readonly now: () => string;
  /** Test results being saved, by session, so simultaneous submissions share one save. */
  private readonly testSaves = new Map<string, Promise<TestSubmissionResult>>();
  /** Setup needed is saved once per Turn; a later Turn may report it again. */
  private readonly setupNeededSubmissions = new WeakMap<
    Turn,
    { testReport?: CreateReportProxyResult; done?: true }
  >();
  private readonly projectReportSubmissionRuns = new WeakSet<Run>();

  public constructor(
    private readonly proxy: CreateReportProxy,
    now: () => string = () => new Date().toISOString(),
    private readonly logger: ServerLogger = NOOP_LOGGER,
    private readonly evidenceLedgers: ProjectReportEvidenceLedgers = projectReportEvidenceLedgers,
    private readonly usageSnapshotter = new ReportUsageSnapshotter(undefined, undefined, logger),
    private readonly testRunMedia = new TestRunMedia(
      { loadCurrentMachineId: async () => null },
      logger,
    ),
  ) {
    this.now = now;
  }

  public readonly execute = async (ctx: SubmissionToolExecuteContext) => {
    const run = ctx.run;
    if (!run) {
      throw new Error('create_report wrapper: ctx.run is required for pass-through tools');
    }

    const phase = run.session.promptType as LocalPromptType | undefined;
    if (!phase) {
      throw new Error(
        'create_report wrapper: run.session.promptType is required to derive chain entry phase',
      );
    }

    const turn = run.activeTurn;
    if (turn?.handler?.promptType === LocalPromptType.TestRunner) {
      const result = await this.persistTestRun(run, turn, ctx.args);
      return { content: result.content };
    }

    // release_notes submits the same PROJECT_REPORT payload under the same
    // request-bound, host-coverage rules as project_report.
    const isProjectReportRun =
      phase === LocalPromptType.ProjectReport || phase === LocalPromptType.ReleaseNotes;
    let args = ctx.args;
    if (isProjectReportRun) {
      const payload = readPayload(ctx.args);
      const scope = readObject(payload?.['scope']);
      const provenance = readObject(payload?.['provenance']);
      const config = run.session.config?.type === 'PROJECT_REPORT' ? run.session.config : null;
      const reportTypeMatches = ctx.args['reportType'] === ReportType.ProjectReport;
      const audienceMatches = ctx.args['audience'] === ReportAudience.ProjectVisible;
      const payloadTypeMatches = payload?.['reportType'] === ReportType.ProjectReport;
      const requestIdMatches = config !== null && provenance?.['requestId'] === config.requestId;
      const attemptIdMatches = config !== null && provenance?.['attemptId'] === config.attemptId;
      const projectIdMatches =
        scope?.['projectId'] === run.projectId &&
        scope['projectId'] === run.session.contextMetadata?.projectId;
      if (
        payload === null ||
        provenance === null ||
        config === null ||
        !reportTypeMatches ||
        !audienceMatches ||
        !payloadTypeMatches ||
        !requestIdMatches ||
        !attemptIdMatches ||
        !projectIdMatches
      ) {
        this.logger.error('local.run.create_report.project_report.invalid_submission', {
          runId: ctx.runId,
          agentSessionId: run.session.agentic_session_id,
          reportTypeMatches,
          audienceMatches,
          payloadTypeMatches,
          requestIdMatches,
          attemptIdMatches,
          projectIdMatches,
        });
        throw new Error(
          'project_report create_report requires a PROJECT_REPORT payload bound to this request, attempt, and project',
        );
      }

      // Before any write is claimed: an unread shard is a refusal the agent can fix and retry.
      assertProjectReportEvidenceRead(this.evidenceLedgers.get(run.session.agentic_session_id));

      const prepared = parseProjectReportPreparedEvidence(run.session.sessionContext);
      if (prepared.requestId !== config.requestId || prepared.attemptId !== config.attemptId) {
        throw new Error(
          'project_report prepared evidence does not belong to this AgentSession request attempt',
        );
      }
      const stamped = stampProjectReportCoverage(payload, provenance, prepared);
      if (!stamped.ok) {
        this.logger.warn('local.run.create_report.project_report.coverage_rejected', {
          runId: ctx.runId,
          agentSessionId: run.session.agentic_session_id,
        });
        throw new Error(stamped.error);
      }
      args = { ...ctx.args, payload: stamped.payload };
    }

    if (args['reportType'] === ReportType.ChangeWalkthrough) {
      if (run.activeTurn?.handler.promptType !== 'code_review') {
        throw new Error('CHANGE_WALKTHROUGH requires an active Review');
      }
      if (args['schemaVersion'] !== undefined && args['schemaVersion'] !== 2) {
        throw new SubmissionToolCorrectableError({
          reason: 'Review saves CHANGE_WALKTHROUGH with schemaVersion 2',
          findings: [
            {
              field: 'schemaVersion',
              code: 'schemaVersion',
              reason: `schemaVersion ${String(args['schemaVersion'])} is not the walkthrough version Review writes`,
              correction: 'Set schemaVersion to 2 with the V2 flow payload, then submit again.',
            },
          ],
        });
      }
      const payload = parseChangeWalkthroughPayload(
        withHostOwnedWalkthroughFields(args['payload']),
      );
      args = {
        ...args,
        schemaVersion: 2,
        payload: await verifyChangeWalkthrough(payload, run.session, this.now()),
      };
      this.logger.debug('local.review.walkthrough.sources_checked', { runId: run.runId });
    }

    // Other Turns may still save historical REVIEW shapes; an active Review writes V4 only.
    if (
      args['reportType'] === ReportType.Review &&
      run.activeTurn?.handler.promptType === 'code_review'
    ) {
      if (args['schemaVersion'] !== undefined && args['schemaVersion'] !== 4) {
        throw new SubmissionToolCorrectableError({
          reason: 'Review saves REVIEW with schemaVersion 4',
          findings: [
            {
              field: 'schemaVersion',
              code: 'schemaVersion',
              reason: `schemaVersion ${String(args['schemaVersion'])} is not the version Review writes`,
              correction:
                'Set schemaVersion to 4 with the assessment, findings and questions payload, including assessment.featureRequirements (empty when the work delivers no requirement) and rating each finding by behaviorMismatch, frequency and productImpact, then submit again.',
            },
          ],
        });
      }
      args = { ...args, schemaVersion: 4 };
    }

    const decision = parseFeatureSyncDecisionReport(args);
    if (!decision.ok) {
      throw new Error(`Invalid FEATURE_SYNC_DECISION report: ${decision.error}`);
    }

    if (args['reportType'] === ReportType.Implement) {
      this.holdAgentImplementReport(run, args);
      return { content: IMPLEMENT_HELD_CONTENT };
    }

    if (isProjectReportRun) {
      if (this.projectReportSubmissionRuns.has(run)) {
        this.logger.error('local.run.create_report.project_report.duplicate_submission', {
          runId: ctx.runId,
          agentSessionId: run.session.agentic_session_id,
        });
        throw new Error(
          'project_report permits one create_report submission per AgentSession attempt',
        );
      }
      // One AgentSession is one durable request attempt. Claim the write before
      // crossing the platform boundary so concurrent tool calls cannot persist
      // more than one report for the same attempt. The claim is released when
      // the platform did not confirm persistence; see `create` below.
      this.projectReportSubmissionRuns.add(run);
      this.logger.debug('local.run.create_report.project_report.submission_claimed', {
        runId: ctx.runId,
        agentSessionId: run.session.agentic_session_id,
      });
    }

    // Diagnose declaration drift without logging plan prose or tool payloads.
    const rawRequiredIds = readPayload(args)?.['requiredServiceIds'];
    const requiredServiceIds = Array.isArray(rawRequiredIds)
      ? rawRequiredIds.filter((value): value is string => typeof value === 'string')
      : null;
    const planScope = {
      runId: ctx.runId,
      turnId: run.activeTurn?.turnId ?? null,
      conversationId: run.conversationId,
      projectId: run.projectId,
      phase,
      launchServiceId: run.session.launchServiceId ?? null,
      selectedServiceIds: (run.session.services ?? []).map((service) => service.id),
      requiredServiceIds,
      requiredServiceIdsIsArray: Array.isArray(rawRequiredIds),
      requiredServiceIdsEntryCount: Array.isArray(rawRequiredIds) ? rawRequiredIds.length : null,
      outsideRunServiceIds:
        requiredServiceIds?.filter(
          (id) => !run.session.services?.some((service) => service.id === id),
        ) ?? [],
    };
    if (args['reportType'] === ReportType.Plan) {
      this.logger.debug('coding_plan.report.scope_submitted', planScope);
    }
    const result = await this.persist(ctx.runId, run, phase, args, {
      isProjectReportRun,
      usageExecutionId: ctx.usageExecutionId,
    });
    if (args['reportType'] === ReportType.Plan) {
      this.logger.debug('coding_plan.report.scope_persisted', {
        ...planScope,
        reportId: result.reportId,
      });
    }

    return { content: result.content };
  };

  /**
   * The end-of-turn emitter's path for one Service's IMPLEMENT report. It is
   * the only way an IMPLEMENT report is persisted; the chain entry carries the
   * Service so a repeated turn completion does not emit it twice.
   */
  public async persistImplementReport(input: {
    run: Run;
    serviceId: string;
    args: Record<string, unknown>;
  }): Promise<CreateReportProxyResult> {
    const phase = input.run.session.promptType as LocalPromptType | undefined;
    if (!phase) {
      throw new Error(
        'create_report wrapper: run.session.promptType is required to derive chain entry phase',
      );
    }
    return await this.persist(input.run.runId, input.run, phase, input.args, {
      isProjectReportRun: false,
      serviceId: input.serviceId,
    });
  }

  private async persistTestRun(
    run: Run,
    turn: Turn,
    args: Record<string, unknown>,
  ): Promise<TestSubmissionResult> {
    const runId = run.session.agentic_session_id;
    try {
      if (args['reportType'] !== ReportType.TestReport) {
        throw new Error(
          'A Test runner submits TEST_REPORT. The runtime derives MONITOR_NODE_RESULT.',
        );
      }
      const inFlight = this.testSaves.get(runId);
      if (inFlight) {
        return await inFlight;
      }

      const save = this.submitTestRun(run, turn, args).finally(() => this.testSaves.delete(runId));
      this.testSaves.set(runId, save);
      return await save;
    } catch (error) {
      this.logger.warn('test_runner.report.submission_failed', {
        runId: run.runId,
        turnId: turn.turnId,
        reason: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  private async submitTestRun(
    run: Run,
    turn: Turn,
    args: Record<string, unknown>,
  ): Promise<TestSubmissionResult> {
    const { runId, progress } = await readTestRun(run);
    const conclusion = testRunConclusion.parse(args['payload']);
    if (conclusion.blocked) {
      await this.checkTestSetup(run, runId, progress, conclusion);
      return await this.submitBlockedRun(run, runId, conclusion, conclusion.blocked);
    }

    const state = resultStateOf(progress);
    if (state === 'SAVED') {
      return await this.returnSavedResult(run, progress);
    }
    // A result that is only being saved again was checked when it was first submitted.
    if (state !== 'UNSAVED') {
      await this.checkTestSetup(run, runId, progress, conclusion);
    }

    const finished = await testRunProgress.finish(runId, conclusion);
    return finished.conclusion.setupNeeded
      ? await this.saveSetupNeeded(run, turn, runId, finished)
      : await this.saveTestResult(run, runId, finished);
  }

  private async submitBlockedRun(
    run: Run,
    runId: string,
    conclusion: ReturnType<typeof testRunConclusion.parse>,
    blocked: TestRunBlocker,
  ): Promise<TestSubmissionResult> {
    // Never fixed as the run's result, so a real one can still follow.
    const stopped = await testRunProgress.block(runId, conclusion);
    const { lastTestReport, test } = stopped;
    // A blocked rerun is no result, so a monitor keeps the pass or fail this session already saved.
    const hasSavedResult = lastTestReport != null && lastTestReport.outcome !== 'SETUP_NEEDED';
    this.logger.warn('test_runner.report.blocked', {
      runId: run.runId,
      testId: test.testId,
      taskMonitorId: run.taskMonitorId,
      keepsSavedResult: hasSavedResult,
      reason: blocked.reason,
    });
    if (!run.taskMonitorId) {
      return textResult(await this.describeBlockedRun(run, stopped, blocked, conclusion.setup));
    }
    if (hasSavedResult) {
      return textResult(
        `Nothing new was saved. The Test and the Test monitor keep the result in ${testReportMention(lastTestReport.id)}. Say what blocks running it again and the person's step, then finish.`,
      );
    }

    await this.persistTestRecord(run, buildNotRunResult(test.testId, blocked));
    return textResult(
      "The Test monitor lists this Test as not run, with the reason and the person's step. The Test keeps its previous result. Finish now, unless the person is already working on this with you: then give them the step and continue from what they report.",
    );
  }

  /** Saves one of a run's two records, linked to its Test and this session. */
  private persistTestRecord(
    run: Run,
    payload: TestRecordPayload,
  ): Promise<CreateReportProxyResult> {
    const { args, options } = this.testRecordRequest(run, payload);
    return this.persist(run.runId, run, LocalPromptType.TestRunner, args, options);
  }

  private testRecordRequest(run: Run, payload: TestRecordPayload) {
    const isTestReport = payload.reportType === ReportType.TestReport;
    return {
      args: {
        reportType: payload.reportType,
        audience: isTestReport ? ReportAudience.ProjectVisible : ReportAudience.WorkflowOnly,
        payload,
        entities: [
          {
            entityType: ReportRelatedEntityType.Task,
            entityId: isTestReport ? payload.testId : payload.nodeId,
            relation: 'PRIMARY',
          },
          {
            entityType: ReportRelatedEntityType.AgentSession,
            entityId: run.session.agentic_session_id,
            relation: 'CONTEXT',
          },
        ],
        ragEnabled: false,
        ...(isTestReport ? { neverExpires: true } : {}),
      },
      options: { isProjectReportRun: false },
    };
  }

  private async saveSetupNeeded(
    run: Run,
    turn: Turn,
    runId: string,
    result: FinishedTestRun,
  ): Promise<TestSubmissionResult> {
    const saved = this.setupNeededSubmissions.get(turn) ?? {};
    this.setupNeededSubmissions.set(turn, saved);
    if (saved.done && saved.testReport) {
      return saved.testReport;
    }

    const { report, verdict } = buildTestRunReports(result);
    if (!saved.testReport) {
      saved.testReport = await this.persistTestRecord(run, report);
      await testRunProgress.saveTestReport(runId, {
        id: saved.testReport.reportId,
        outcome: report.outcome,
      });
    }
    await this.persistTestRecord(run, verdict);
    saved.done = true;
    await this.concludeTestSetup(run, result, report);
    return saved.testReport;
  }

  /** Saves a pass or a fail once, continuing from wherever an earlier attempt stopped. */
  private async saveTestResult(
    run: Run,
    runId: string,
    finished: FinishedTestRun,
  ): Promise<TestSubmissionResult> {
    const { saving } = finished.conclusion;
    if (saving === 'SENT' || saving === 'REPORT_SAVED') {
      this.logger.info('test_runner.report.save_resumed', {
        runId,
        testId: finished.test.testId,
        saving,
      });
    }

    const { result, problems } = await this.keepTestMedia(runId, finished);
    const { report, verdict } = buildTestRunReports(result);
    const saved =
      saving === 'REPORT_SAVED'
        ? textResult(`The result is saved in ${testReportMention(result.lastTestReport?.id)}.`)
        : await this.saveTestReport(run, runId, result, report);
    await this.persistTestRecord(run, verdict);
    await testRunProgress.markSaved(runId);
    await this.concludeTestSetup(run, result, report);

    const notes = problems.length > 0 ? textResult(problems.join('\n')).content : [];
    return { content: [...saved.content, ...notes] };
  }

  private async saveTestReport(
    run: Run,
    runId: string,
    result: FinishedTestRun,
    report: BuiltTestReport,
  ): Promise<TestSubmissionResult> {
    const { outcome } = report;
    const sent =
      result.conclusion.saving === 'SENT'
        ? await this.findSentReport(run, runId, result, report)
        : null;
    if (sent) {
      await testRunProgress.saveTestReport(runId, { id: sent.reportId, outcome });
      const { args, options } = this.testRecordRequest(run, report);
      await this.registerReport(run, LocalPromptType.TestRunner, args, options, sent);
      return textResult(`The result is saved in ${testReportMention(sent.reportId)}.`);
    }

    await testRunProgress.markSent(runId);
    try {
      const persisted = await this.persistTestRecord(run, report);
      await testRunProgress.saveTestReport(runId, { id: persisted.reportId, outcome });
      return persisted;
    } catch (error) {
      // Hey Hey rejected the report, so nothing was saved and a corrected one may replace it.
      if (error instanceof SubmissionToolCorrectableError) {
        await testRunProgress.withdrawResult(runId);
        this.logger.warn('test_runner.report.rejected', {
          runId,
          testId: result.test.testId,
          reason: error.reason,
          fields: error.findings.map(({ field }) => field),
        });
      }
      throw error;
    }
  }

  /**
   * The Test report an earlier attempt sent without hearing back, when it was saved after all. A
   * session that doesn't know its last report can't tell an older one apart, so it sends again.
   */
  private async findSentReport(
    run: Run,
    runId: string,
    { lastTestReport, test }: FinishedTestRun,
    report: BuiltTestReport,
  ) {
    if (lastTestReport === undefined) {
      this.logger.warn('test_runner.report.earlier_attempt_unknown', {
        runId,
        testId: test.testId,
      });
      return null;
    }

    const newest = await this.proxy.findNewestTestReport({
      agentSessionId: runId,
      projectId: run.projectId,
    });
    const isThisResult =
      newest !== null &&
      newest.reportId !== lastTestReport?.id &&
      newest.payload.testId === report.testId &&
      newest.payload.outcome === report.outcome;
    this.logger.info('test_runner.report.earlier_attempt_checked', {
      runId,
      testId: test.testId,
      reportId: newest?.reportId ?? null,
      saved: isThisResult,
    });
    return isThisResult ? newest : null;
  }

  private async returnSavedResult(
    run: Run,
    progress: TestRunProgress,
  ): Promise<TestSubmissionResult> {
    this.logger.info('test_runner.report.already_saved', {
      runId: run.runId,
      testId: progress.test.testId,
      reportId: progress.lastTestReport?.id,
    });
    const { setupRequestId, conclusion } = progress;
    // The setup card may have missed the result, and recording the setup needs it there.
    if (setupRequestId && conclusion) {
      const selection = await run.requirementTestSetup?.selection(setupRequestId);
      if (selection && !selection.proven) {
        const result = { ...progress, conclusion };
        await this.concludeTestSetup(run, result, buildTestRunReports(result).report);
      }
    }
    return textResult(describeAlreadySaved(progress));
  }

  /** Copies the run's video and screenshots into its Run once, before its report references them. */
  private async keepTestMedia(
    runId: string,
    result: FinishedTestRun,
  ): Promise<{ result: FinishedTestRun; problems: string[] }> {
    const { media: paths, keptMedia, setupNeeded } = result.conclusion;
    if (!paths || setupNeeded || keptMedia !== undefined) {
      return { result, problems: [] };
    }

    const { media, problems } = await this.testRunMedia.keep(runId, paths);
    await testRunProgress.saveKeptMedia(runId, media);
    return {
      result: { ...result, conclusion: { ...result.conclusion, keptMedia: media } },
      problems,
    };
  }

  /** Shows a blocked setup run on its card, and says what the agent does next. */
  private async describeBlockedRun(
    run: Run,
    { setupRequestId, test }: TestRunProgress,
    blocked: TestRunBlocker,
    setup: ReturnType<typeof testRunConclusion.parse>['setup'],
  ): Promise<string> {
    // Once a run has proven the setup, the card no longer waits on a run that is blocked.
    const provenSetup =
      setupRequestId !== undefined &&
      (await run.requirementTestSetup?.selection(setupRequestId))?.proven;
    const shown =
      setupRequestId !== undefined &&
      !provenSetup &&
      (await run
        .showBlockedTestSetup(setupRequestId, {
          outcome: 'NOT_RUN',
          testName: test.name,
          testId: test.testId,
          ...(test.guidance ? { guidance: test.guidance } : {}),
          detail: blocked.reason,
          step: blocked.step,
          ...(setup ? { command: setup.command } : {}),
          ...(setup?.testingServiceId ? { testingServiceId: setup.testingServiceId } : {}),
          ...(setup?.description ? { description: setup.description } : {}),
        })
        .catch((error: unknown) => {
          this.logger.error('test_runner.setup_card.blocked_run_failed', {
            runId: run.runId,
            requestId: setupRequestId,
            reason: error instanceof Error ? error.message : String(error),
          });
          return false;
        }));
    return shown
      ? "The card shows what blocks the run and the person's step. It is your whole reply: end your turn now and write nothing. Continue with the same testing Service when they answer or report back."
      : 'No result was saved, so the Test keeps its previous one. In your reply, tell the person what blocks the run, what you already did and the exact step or command. Then end your turn and continue from what they report.';
  }

  /** Refuses a result while the setup card still waits, or one that cannot prove the setup. */
  private async checkTestSetup(
    run: Run,
    runId: string,
    { setupRequestId, conclusion: fixed }: TestRunProgress,
    conclusion: ReturnType<typeof testRunConclusion.parse>,
  ): Promise<void> {
    const setup = run.requirementTestSetup;
    if (conclusion.blocked && fixed?.setupNeeded && run.taskMonitorId) {
      throw new Error(
        "This run is recorded as Setup needed. If that result isn't saved yet, submit it with failureReason null, an empty evidence array and no blocked. If it is saved, tell the person their step in your reply instead.",
      );
    }
    if (!setupRequestId || !setup || (fixed?.setupNeeded && !conclusion.blocked)) {
      return;
    }
    const state = await setup.state(setupRequestId);
    if (state === 'unanswered') {
      const shownAgain = await run.showRequirementTestSetupAgain(setupRequestId).then(
        () => true,
        (error: unknown) => {
          this.logger.error('test_runner.report.setup_card_reshow_failed', {
            runId,
            requestId: setupRequestId,
            error,
          });
          return false;
        },
      );
      throw new Error(
        `The setup card is still waiting for the person${shownAgain ? ', so it was posted again at the bottom of the conversation' : ''}. End your turn without recording a result.`,
      );
    }
    if (conclusion.setupNeeded) {
      return;
    }
    if (state === 'skipped') {
      throw new Error(
        'Setup was skipped, so nothing can run. Submit setupNeeded naming the Service nothing tests.',
      );
    }
    if (conclusion.blocked) {
      return;
    }
    const selection = await setup.selection(setupRequestId);
    if (selection?.recorded) {
      return;
    }
    const proof = conclusion.setup;
    const needsTester = selection?.answer.choice === RequirementTestSetupChoice.NeedsSetup;
    const testerKnown = selection?.services.some(({ id }) => id === proof?.testingServiceId);
    if (!proof || (needsTester && (!testerKnown || !proof.description))) {
      this.logger.warn('test_runner.report.setup_missing', { runId, requestId: setupRequestId });
      throw new Error(
        needsTester
          ? 'Add setup with command, the testingServiceId of a project Service and a description.'
          : 'Add setup with the command that ran the Test.',
      );
    }
  }

  /**
   * Saves how the setup run ended on its card. The saved Test result stands even when this fails.
   * Recording the setup is the agent's own next step, never a reaction to the saved report.
   */
  private async concludeTestSetup(
    run: Run,
    result: FinishedTestRun,
    report: BuiltTestReport,
  ): Promise<void> {
    const { setupRequestId, conclusion } = result;
    if (!setupRequestId || !run.requirementTestSetup) {
      return;
    }
    // Only executed checks prove a setup; a run that never started does not.
    const ran = !conclusion.setupNeeded && result.results.some(hasExecuted);
    const detail = report.failureReason;
    try {
      await run.requirementTestSetup.conclude(run, setupRequestId, {
        testName: result.test.name,
        outcome: ran ? (report.outcome === 'PASSED' ? 'PASSED' : 'FAILED') : 'SETUP_NEEDED',
        ...(detail ? { detail } : {}),
        ...(conclusion.setup ? { command: conclusion.setup.command } : {}),
        ...(conclusion.setup?.testingServiceId
          ? { testingServiceId: conclusion.setup.testingServiceId }
          : {}),
        ...(conclusion.setup?.description ? { description: conclusion.setup.description } : {}),
      });
    } catch (error) {
      this.logger.error('test_runner.setup_card.conclude_failed', {
        runId: run.runId,
        requestId: setupRequestId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Agents supply only a summary and decisions; the CLI owns the file record. */
  private holdAgentImplementReport(run: Run, args: Record<string, unknown>): void {
    const turn = run.activeTurn;
    if (!turn) {
      throw new Error('create_report IMPLEMENT requires an active turn');
    }
    const parsed = agentImplementReportSchema.safeParse(args['payload']);
    if (!parsed.success) {
      throw new Error(`Invalid IMPLEMENT report: ${parsed.error.message}`);
    }
    turn.changeRecord.hold({
      summary: parsed.data.summary,
      decisions: (parsed.data.decisions ?? []).map(toReportDecision),
    });
    this.logger.info('local.run.create_report.implement.held', {
      runId: run.runId,
      turnId: turn.turnId,
      decisionCount: parsed.data.decisions?.length ?? 0,
    });
  }

  private async persist(
    runId: string,
    run: Run,
    phase: LocalPromptType,
    args: Record<string, unknown>,
    options: PersistOptions,
  ): Promise<CreateReportProxyResult> {
    const result = await this.create(
      runId,
      run,
      args,
      options.isProjectReportRun,
      options.usageExecutionId,
    );
    await this.registerReport(run, phase, args, options, result);
    return result;
  }

  /** Adds a saved report to the Run's chain, which its Turn and any monitor read. */
  private async registerReport(
    run: Run,
    phase: LocalPromptType,
    args: Record<string, unknown>,
    options: PersistOptions,
    result: Pick<CreateReportProxyResult, 'reportId' | 'createdAt'>,
  ): Promise<void> {
    const reportType = args['reportType'];
    const payload = readPayload(args);
    const audience: 'EXTERNAL' | 'INTERNAL' =
      args['audience'] === 'WORKFLOW_ONLY' ? 'INTERNAL' : 'EXTERNAL';

    const retainedForFollowUps = isReviewFollowUpReportType(reportType);
    const chainEntry = {
      createdAt: result.createdAt ?? this.now(),
      phase,
      reportId: result.reportId,
      ...(reportType === ReportType.Implement || retainedForFollowUps
        ? { sourceRunId: run.runId }
        : {}),
      reportType: reportType as ReportType,
      summary: String(payload?.['summary'] ?? ''),
      audience,
      ...(options.serviceId !== undefined ? { serviceId: options.serviceId } : {}),
    };
    if (reportType === ReportType.Implement) {
      await run.reportProvenance.recordEntry(chainEntry);
    }
    if (retainedForFollowUps) {
      await this.retainReviewReference(run, chainEntry);
    }
    run.appendReportChainEntry(chainEntry);
    if (reportType === ReportType.Plan) run.observePersistedPlanReady(result.reportId);
  }

  /**
   * Later coding replies list Review's reports after a restart from this
   * journal. The report is already saved, so a local write failure must not
   * turn Review's save into an error; the platform history still has it.
   */
  private async retainReviewReference(run: Run, entry: ReportChainEntry): Promise<void> {
    try {
      await run.reportProvenance.recordEntry(entry);
    } catch (error) {
      this.logger.warn('local.run.create_report.review_reference_not_retained', {
        runId: run.runId,
        reportId: entry.reportId,
        reportType: entry.reportType,
        createdAt: entry.createdAt,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async create(
    runId: string,
    run: Run,
    args: Record<string, unknown>,
    isProjectReportRun: boolean,
    usageExecutionId?: string,
  ): Promise<CreateReportProxyResult> {
    const reportArgs = withRunAgent(args, run);
    delete reportArgs['usage'];
    if (
      [
        'CODING_RESEARCH',
        'IMPLEMENT',
        'REVIEW',
        'CHANGE_WALKTHROUGH',
        'FEATURE_SYNC',
        'FEATURE_SYNC_HANDOFF',
        'FEATURE_SYNC_DECISION',
      ].includes(String(args['reportType']))
    ) {
      try {
        reportArgs['usage'] = await this.usageSnapshotter.capture(
          run,
          this.now(),
          usageExecutionId,
        );
      } catch {
        run.logReportUsageUnavailable(args['reportType']);
      }
    }
    try {
      return await this.proxy.create({
        runId,
        args: reportArgs,
        conversationId: run.conversationId,
        projectId: run.projectId,
      });
    } catch (error) {
      // Completed-attempt conflicts return the existing report as success.
      // Release the claim unless the platform confirmed persistence.
      // A retry after an ambiguous failure (5xx, dropped connection) cannot
      // persist a second report: the platform locks the request row and only
      // accepts a report for a RUNNING attempt with no report id.
      if (isProjectReportRun && !isCreateReportPersistedFailure(error)) {
        this.projectReportSubmissionRuns.delete(run);
        this.logger.warn('local.run.create_report.project_report.submission_released', {
          runId,
          agentSessionId: run.session.agentic_session_id,
          error: error instanceof Error ? error.message : 'Unknown create_report failure',
        });
      }
      throw error;
    }
  }
}
