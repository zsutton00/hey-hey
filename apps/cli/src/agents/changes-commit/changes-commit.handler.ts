import {
  AgentSessionConfigChangesCommitV1TypeEnum,
  LocalPromptType,
  SessionRole,
  type AgentSessionConfigChangesCommitV1,
  type RunCreatePayloadChangesCommit,
} from '@hey-hey/contracts/agent-bridge';
import {
  CommitOutcomeMarkerStatusEnum,
  MessageStatus,
  MessageType,
  SystemMessageDataNoticeSeverityEnum,
  SystemMessageDataPresentationEnum,
  SystemMessageDataTypeEnum,
} from '@hey-hey/contracts/api/models';

import { ReportAudience, ReportType } from '../../shared/api/index';
import { toOpenApiProjectId } from '../../shared/api/identifierAdapters';
import {
  canonicalWorktreePath,
  readCheckedOutPlace,
  type CheckedOutPlace,
} from '../../git/worktree';
import type { AgenticSession } from '../../session/types';
import { SessionPreparationError } from '../../run/preparation-failure';
import { CommitValidationError } from '../commit/commit-git-error';
import { ChangesCommitUnfinishedError } from './changes-commit-unfinished-error';
import { SHARED_READ_MCP_TOOLS } from '../mcp-server-config';
import type {
  OnCompleteContext,
  OnCompleteDeps,
  OnSubagentCompleteContext,
  SubagentPermissionContext,
  PrepareResult,
  PromptTypeHandler,
  PromptTypeHandlerDeps,
  SubagentConfig,
} from '../prompt-type-handler';
import { CommitReportTool } from '../submission-tools/create-commit-report-tool';
import type { CreateReportProxy } from '../submission-tools/create-report-proxy';
import type { SubmissionToolDeclaration } from '../submission-tools/types';
import type { AssistantCompleteEvent } from '../../run/types';
import { readHead } from './changes-commit-git';
import { decideChangesCommitPermission } from './changes-commit-permission';
import { buildChangesCommitPrompt, type ChangesCommitPromptInput } from './changes-commit-prompt';
import { ChangeRecordScopeReader } from './changes-commit-records';
import { ChangesCommitStateStore } from './changes-commit-state';
import { createFinishCommitRequestTool, createRecordCommitTool } from './changes-commit-tools';

export const CHANGES_COMMIT_MCP_ALLOWED_TOOLS: readonly string[] = [
  ...SHARED_READ_MCP_TOOLS,
  'get_changes',
  'get_report_body',
  'list_reports_by_entity',
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const PLATFORM_TOOLS: ReadonlySet<string> = new Set(CHANGES_COMMIT_MCP_ALLOWED_TOOLS);

type ChangesCommitPayload = RunCreatePayloadChangesCommit & {
  _changesCommit?: ChangesCommitPromptInput;
};

const readConfig = (session: AgenticSession): AgentSessionConfigChangesCommitV1 => {
  const config = session.config;
  if (config?.type !== AgentSessionConfigChangesCommitV1TypeEnum.ChangesCommit) {
    throw new SessionPreparationError(
      'This commit request has no CHANGES_COMMIT v1 configuration.',
      'Start the commit again from the Changes page.',
    );
  }
  return config;
};

const describeCheckout = (
  place: Pick<CheckedOutPlace, 'kind' | 'branch'> & { worktreePath?: string | undefined },
) => {
  const branch = place.branch ?? 'a detached HEAD';
  return place.kind === 'WORKTREE'
    ? `the worktree ${place.worktreePath ?? ''} on ${branch}`.replace('  ', ' ')
    : `the main folder on ${branch}`;
};

/** Whether git's reading of the checkout is the place the user chose. */
const isRequestedPlace = async (
  requested: RunCreatePayloadChangesCommit['request']['place'],
  checkout: CheckedOutPlace,
): Promise<boolean> => {
  if (requested.kind !== checkout.kind || checkout.branch === null) {
    return false;
  }
  if (requested.branch !== null && requested.branch !== checkout.branch) {
    return false;
  }
  if (checkout.kind === 'MAIN_FOLDER' || !requested.worktreePath) {
    return true;
  }
  const [expected, actual] = await Promise.all([
    canonicalWorktreePath(requested.worktreePath),
    canonicalWorktreePath(checkout.worktreePath ?? ''),
  ]);
  return expected === actual;
};

const summarizeResult = (commitCount: number, clearedCount: number, leftCount: number): string => {
  const commits =
    commitCount === 0 ? 'No commits were recorded' : `${String(commitCount)} commit(s) recorded`;
  const left =
    leftCount === 0
      ? 'nothing was left uncommitted'
      : `${String(leftCount)} item(s) left uncommitted`;
  const cleared =
    clearedCount === 0
      ? ''
      : `; ${String(clearedCount)} record(s) marked committed without a commit link`;
  return `Commit request finished: ${commits}${cleared}; ${left}.`;
};

/**
 * Commit changes from the Changes page: one isolated commit agent per request
 * reads every changed, staged and untracked file in one checkout, groups the
 * work into commits with honest attribution, links the change records each
 * commit includes (and records already in history), and never pushes. The
 * machine checks every git command and every reported commit.
 */
export class ChangesCommitHandler implements PromptTypeHandler<ChangesCommitPayload> {
  public readonly id = 'changes_commit';
  public readonly sessionRole = SessionRole.Implementation;
  public readonly promptType = LocalPromptType.ChangesCommit;
  public readonly service = 'required';
  public readonly launchEntity = 'none';
  public readonly implementationReadiness = 'none';
  public readonly runnerKind = 'subagent' as const;
  public readonly providerSessionCountsForContext = false;
  public readonly reports = [
    { reportType: ReportType.Commit, audience: ReportAudience.ProjectVisible, required: false },
  ];
  public readonly submissionTools: SubmissionToolDeclaration[];
  public readonly subagentConfig: SubagentConfig;

  private readonly store = new ChangesCommitStateStore();

  public constructor(createReportProxy: CreateReportProxy) {
    const commitReportTool = new CommitReportTool(createReportProxy);
    this.submissionTools = [
      createRecordCommitTool(this.store, commitReportTool),
      createFinishCommitRequestTool(this.store, commitReportTool),
    ];
    this.subagentConfig = {
      includePriorReports: false,
      mcpAllowedTools: CHANGES_COMMIT_MCP_ALLOWED_TOOLS,
      builtinAllowedTools: ['Read', 'Bash', 'ToolSearch'],
      adapterId: 'changes-commit-subagent',
      decidePermission: async (ctx) => {
        const decision = await decideChangesCommitPermission(ctx, PLATFORM_TOOLS);
        if (decision.behavior === 'deny') {
          this.recordRefusal(ctx, decision.message);
        }
        return decision;
      },
    };
  }

  public async prepare(
    run: AgenticSession,
    payload: ChangesCommitPayload,
    deps: PromptTypeHandlerDeps,
  ): Promise<PrepareResult<ChangesCommitPayload>> {
    const runId = run.agentic_session_id;
    const config = readConfig(run);
    const request = payload.request;
    const service = run.services.find(({ id }) => id === request.serviceId);
    if (
      config.request.requestId !== request.requestId ||
      !service ||
      run.launchServiceId !== service.id
    ) {
      deps.logger.error('local.changes_commit.prepare.identity_mismatch', {
        runId,
        requestId: request.requestId,
        configRequestId: config.request.requestId,
        serviceInSession: service !== undefined,
        launchServiceMatches: run.launchServiceId === request.serviceId,
      });
      throw new SessionPreparationError(
        'The commit request does not match the session it was started in.',
        'Start the commit again from the Changes page.',
      );
    }

    const repoRoot = run.worktreeState?.[service.id]?.worktreePath ?? service.path;
    let checkout: CheckedOutPlace;
    try {
      checkout = await readCheckedOutPlace(repoRoot);
    } catch (error) {
      deps.logger.error('local.changes_commit.prepare.checkout_unreadable', {
        runId,
        requestId: request.requestId,
        repositoryRoot: repoRoot,
        error: error instanceof Error ? error.message : String(error),
      });
      throw new SessionPreparationError(
        `Git could not read the checkout at ${repoRoot}. Nothing was changed.`,
        'Check the folder on this machine, then start the commit again.',
      );
    }
    if (!(await isRequestedPlace(request.place, checkout))) {
      deps.logger.warn('local.changes_commit.prepare.place_mismatch', {
        runId,
        requestId: request.requestId,
        requestedPlace: request.place,
        checkedOutPlace: checkout,
      });
      throw new SessionPreparationError(
        `The checkout is now ${describeCheckout(checkout)}, not ${describeCheckout(request.place)}. Nothing was changed.`,
        'Pick the branch or worktree again on the Changes page and start a new commit.',
      );
    }

    const reader = new ChangeRecordScopeReader(deps.logger);
    const readRecords = async (filter?: { uncommittedOnly: boolean }) =>
      reader.read(
        {
          apiBaseUrl: deps.apiBaseUrl,
          fetchImpl: deps.fetchImpl,
          token: await deps.auth.getAccessToken(),
          organizationId: run.contextMetadata.organizationId,
          projectId: run.contextMetadata.projectId,
          agentSessionId: runId,
          serviceId: service.id,
          checkout,
        },
        filter,
      );
    const allowedRecordIds = new Set((await readRecords()).map((record) => record.id));

    this.store.set(runId, {
      requestId: request.requestId,
      serviceId: service.id,
      repoRoot,
      checkout,
      baselineHead: await readHead(repoRoot),
      allowedRecordIds,
      readUncommittedRecords: () => readRecords({ uncommittedOnly: true }),
      clearedRecordIds: new Set(),
      recordedCommits: new Map(),
      leftUncommitted: null,
      refusedCommands: [],
      logger: deps.logger,
      completedNoticePosted: false,
    });
    deps.logger.info('local.changes_commit.prepare.completed', {
      runId,
      requestId: request.requestId,
      serviceId: service.id,
      checkout,
      recordCount: allowedRecordIds.size,
    });

    return {
      payload: {
        ...payload,
        _changesCommit: {
          requestId: request.requestId,
          serviceId: service.id,
          repoRoot,
          checkout,
          instructions: request.instructions,
        },
      },
    };
  }

  public buildPrompt(payload: ChangesCommitPayload): string {
    if (!payload._changesCommit) {
      throw new Error('changes_commit prompt was built before its checkout was read');
    }
    return buildChangesCommitPrompt(payload._changesCommit);
  }

  public buildStartingMessage(): string {
    return 'I’m reading everything that changed in this checkout to group it into commits.';
  }

  /** Posts the request's completed notice once the agent has finished it. */
  public async onComplete(
    _event: AssistantCompleteEvent,
    ctx: OnCompleteContext,
    deps: OnCompleteDeps,
  ): Promise<void> {
    const state = this.store.get(ctx.runId);
    if (state?.leftUncommitted == null || state.completedNoticePosted) {
      return;
    }
    await deps.poster.createOutOfBand({
      organizationId: ctx.organizationId,
      projectId: ctx.projectId,
      conversationId: ctx.conversationId,
      stamp: null,
      dto: {
        type: MessageType.System,
        status: MessageStatus.Completed,
        projectId: toOpenApiProjectId(ctx.projectId),
        createdAt: new Date().toISOString(),
        data: {
          type: SystemMessageDataTypeEnum.Agent,
          response: summarizeResult(
            state.recordedCommits.size,
            state.clearedRecordIds.size,
            state.leftUncommitted.length,
          ),
          detectedIntent: 'agent_response',
          intentConfidence: 1,
          presentation: SystemMessageDataPresentationEnum.Notice,
          noticeSeverity: SystemMessageDataNoticeSeverityEnum.Info,
          commitOutcome: {
            status: CommitOutcomeMarkerStatusEnum.Completed,
            requestId: state.requestId,
            serviceId: state.serviceId,
            leftUncommitted: state.leftUncommitted,
            ...(state.refusedCommands.length > 0 ? { refusedCommands: state.refusedCommands } : {}),
          },
        },
      },
    });
    state.completedNoticePosted = true;
    deps.logger.info('local.changes_commit.completed_notice_posted', {
      runId: ctx.runId,
      requestId: state.requestId,
    });
  }

  /** Keeps what the machine refused so the result can show it, even when the request still finishes. */
  private recordRefusal(ctx: SubagentPermissionContext, reason: string): void {
    const state = this.store.get(ctx.runId);
    if (!state) {
      return;
    }
    const command =
      ctx.toolName === 'Bash' && isRecord(ctx.input) && typeof ctx.input['command'] === 'string'
        ? ctx.input['command']
        : ctx.toolName;
    state.refusedCommands.push({
      command,
      reason,
    });
  }

  /** A request that ended without finishing fails visibly; commits already reported stay. */
  public onSubagentComplete(ctx: OnSubagentCompleteContext): Promise<void> {
    try {
      this.finishRequest(ctx);
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private finishRequest(ctx: OnSubagentCompleteContext): void {
    const state = this.store.get(ctx.run.runId);
    if (!state) {
      throw new CommitValidationError('The commit request lost its state on this machine.');
    }
    if (state.leftUncommitted === null) {
      this.store.delete(ctx.run.runId);
      ctx.logger.warn('local.changes_commit.unfinished', {
        runId: ctx.run.runId,
        requestId: state.requestId,
        recordedCommitCount: state.recordedCommits.size,
      });
      throw new ChangesCommitUnfinishedError(
        'The commit agent stopped without finishing the request. Commits it already reported are kept.',
        state.refusedCommands,
      );
    }
    // The completed notice is posted from onComplete, which may still be in flight; keep the
    // state until then and drop it once posted.
    if (state.completedNoticePosted) {
      this.store.delete(ctx.run.runId);
    }
  }
}
