import type { AgenticSession } from '../../session/types';
import { SessionRole } from '@hey-hey/contracts/agent-bridge';
import type { LocalCodeReviewPromptPayload } from '../../shared/agent-bridge-contract/index';
import { ReportAudience, ReportType } from '../../shared/api/index';
import type {
  LocalWorktreeStateByService,
  ResolvedServiceBinding,
} from '../../shared/agent-bridge-contract/contract';
import type {
  OnSubagentCompleteContext,
  PromptTypeHandlerContext,
  RecentUserReply,
  UserLaunchablePromptTypeHandler,
} from '../prompt-type-handler';
import { HINT_REVIEW_MCP_TOOLS } from '../mcp-server-config';
import { buildReviewPrompt } from '../prompts/review';
import { buildStartingMessage as buildStartingMessageForPromptType } from '../prompts/starting-message';
import {
  READ_REQUIREMENT_TESTS_TOOL_NAME,
  readRequirementTestsTool,
} from '../requirement-tests/coding-session-tools';
import { CREATE_REPORT_TOOL_NAME } from '../submission-tools/create-report-tool';
import { RAISE_UNCERTAINTY_TOOL_NAME } from '../submission-tools/raise-uncertainty-tool';
import {
  ReviewIntegrationContextResolver,
  type ReviewIntegrationContext,
} from './review-integration-context';
import {
  ReviewFulfilledRequirementsResolver,
  type ReviewFulfilledRequirements,
} from './review-fulfilled-requirements';
import {
  resolveReviewDesignCandidates,
  type ReviewDesignCandidates,
} from './review-design-candidates';
import {
  ReviewRequirementTestsResolver,
  type ReviewRequirementTests,
} from './review-requirement-tests';
import { ReviewPlacementResolver, type ReviewPlacement } from './review-placement';
import { ReviewReportMissingError } from './review-report-missing-error';

type EnrichedCodeReviewPromptPayload = LocalCodeReviewPromptPayload & {
  _recentUserReplies?: ReadonlyArray<RecentUserReply>;
  _services?: ResolvedServiceBinding[];
  _launchServiceId?: string;
  _worktreeState?: LocalWorktreeStateByService;
  _mainFolderBranches?: AgenticSession['mainFolderBranches'];
  _touchedFiles?: readonly string[];
  _integrationContext?: ReviewIntegrationContext;
  _designCandidates?: ReviewDesignCandidates;
  _fulfilledRequirements?: ReviewFulfilledRequirements;
  _requirementTests?: ReviewRequirementTests;
  _placement?: ReviewPlacement;
  _sessionId?: string;
};

/**
 * Restricted MCP tool allowlist for the review subagent. The subagent may
 * ground its findings in project state (search + context tools) but must
 * never mutate project data — no create/edit/proposal tools are included.
 * Filesystem + shell access is handled separately via the built-in tools
 * allowlist below.
 */
export const REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS: readonly string[] = [
  // Context / read
  'get_context',
  'get_edges',
  'get_full_entity',
  // Tests still awaiting approval exist only as proposals.
  'get_proposal',
  // Diagram Elements for the walkthrough's steps; both are reads.
  'get_diagram',
  'find_diagram_elements',
  'list_linked_work_items',
  'get_agent_sessions',
  'get_report_body',
  'get_report_schema',
  'list_services',
  // Search
  'unified_search',
  'get_entity_identities',
  'get_hints_for_items',
  'get_hints_by_session',
  // Hints are the one thing Review may change: it corrects or deletes the target session's hints.
  ...HINT_REVIEW_MCP_TOOLS,
];

/** Inspection and checks run inside the provider's read-only filesystem boundary. */
const REVIEW_SUBAGENT_BUILTIN_ALLOWED_TOOLS: readonly string[] = [
  'Read',
  'Bash',
  'Glob',
  'Grep',
  'ToolSearch',
];

/**
 * Review subagent's user-message block has its own heading ("## User Focus")
 * baked into the system prompt's body via `buildReviewPrompt`, so the
 * handler's `addUserMessage` always returns null — there is no separate
 * append step.
 */
const reviewAddUserMessage = (): string | null => null;

/** A caller that does not say, including automated Review, gets the walkthrough. */
const includesWalkthrough = (payload: LocalCodeReviewPromptPayload): boolean =>
  payload.includeWalkthrough ?? true;

export const reviewHandler: UserLaunchablePromptTypeHandler<LocalCodeReviewPromptPayload> = {
  id: 'code_review',
  sessionRole: SessionRole.Review,
  promptType: 'code_review',
  service: 'required',
  launchEntity: 'none',
  implementationReadiness: 'gated',
  allowsEmptyUserMessage: true,
  runnerKind: 'subagent',
  readOnlyFilesystem: true,
  providerSessionCountsForContext: false,
  reports: [
    {
      reportType: ReportType.ChangeWalkthrough,
      audience: ReportAudience.ProjectVisible,
      required: true,
    },
    { reportType: ReportType.Review, audience: ReportAudience.ProjectVisible, required: true },
  ],
  submissionTools: [readRequirementTestsTool],
  subagentConfig: {
    submissionTools: 'run-registered',
    submissionToolNames: [
      CREATE_REPORT_TOOL_NAME,
      RAISE_UNCERTAINTY_TOOL_NAME,
      READ_REQUIREMENT_TESTS_TOOL_NAME,
    ],
    mcpAllowedTools: REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS,
    builtinAllowedTools: REVIEW_SUBAGENT_BUILTIN_ALLOWED_TOOLS,
    adapterId: 'review-subagent',
  },

  reportsForTurn(payload: LocalCodeReviewPromptPayload) {
    if (includesWalkthrough(payload)) {
      return this.reports;
    }

    return this.reports.filter((report) => report.reportType !== ReportType.ChangeWalkthrough);
  },

  async prepare(run, payload, deps, ctx?: PromptTypeHandlerContext) {
    const services = run.services ?? [];
    const recentUserReplies = ctx?.recentUserReplies ?? [];
    const integrationContext = await new ReviewIntegrationContextResolver({
      auth: deps.auth,
      apiBaseUrl: deps.apiBaseUrl,
      logger: deps.logger,
    }).resolve(run);
    const fulfilledRequirements = await new ReviewFulfilledRequirementsResolver({
      auth: deps.auth,
      apiBaseUrl: deps.apiBaseUrl,
      logger: deps.logger,
      readRestriction: deps.readRestriction,
    }).resolve(run);
    const requirementTests = await new ReviewRequirementTestsResolver(deps).resolve(
      run,
      fulfilledRequirements,
    );
    const placement = await new ReviewPlacementResolver({
      auth: deps.auth,
      apiBaseUrl: deps.apiBaseUrl,
      logger: deps.logger,
      readRestriction: deps.readRestriction,
    }).resolve(run);
    const designCandidates = includesWalkthrough(payload)
      ? await resolveReviewDesignCandidates(run, deps)
      : undefined;
    const enriched: EnrichedCodeReviewPromptPayload = {
      ...payload,
      _recentUserReplies: recentUserReplies,
      _sessionId: run.agentic_session_id,
      ...(designCandidates ? { _designCandidates: designCandidates } : {}),
      ...(services.length > 0 ? { _services: services } : {}),
      ...(run.launchServiceId ? { _launchServiceId: run.launchServiceId } : {}),
      ...(run.worktreeState ? { _worktreeState: run.worktreeState } : {}),
      ...(run.mainFolderBranches ? { _mainFolderBranches: run.mainFolderBranches } : {}),
      ...(integrationContext ? { _integrationContext: integrationContext } : {}),
      ...(fulfilledRequirements ? { _fulfilledRequirements: fulfilledRequirements } : {}),
      ...(requirementTests ? { _requirementTests: requirementTests } : {}),
      ...(placement ? { _placement: placement } : {}),
    };
    deps.logger.debug('local.review.prepare.session_scoped', {
      runId: run.agentic_session_id,
      hasFocusMessage: payload.userMessage !== undefined,
      includeWalkthrough: includesWalkthrough(payload),
      recentUserReplyCount: recentUserReplies.length,
      serviceCount: services.length,
      hasLaunchServiceId: Boolean(run.launchServiceId),
      worktreeServiceCount: Object.keys(run.worktreeState ?? {}).length,
      integrationTrigger: integrationContext?.trigger ?? null,
    });
    return { payload: enriched };
  },

  buildPrompt(payload: LocalCodeReviewPromptPayload): string {
    const enriched = payload as EnrichedCodeReviewPromptPayload;
    return buildReviewPrompt({
      touchedFiles: enriched._touchedFiles ?? [],
      ...(enriched._sessionId ? { sessionId: enriched._sessionId } : {}),
      services: enriched._services,
      launchServiceId: enriched._launchServiceId,
      worktreeState: enriched._worktreeState,
      mainFolderBranches: enriched._mainFolderBranches,
      recentUserReplies: enriched._recentUserReplies ?? [],
      ...(enriched._integrationContext ? { integrationContext: enriched._integrationContext } : {}),
      ...(enriched._fulfilledRequirements
        ? { fulfilledRequirements: enriched._fulfilledRequirements }
        : {}),
      ...(enriched._requirementTests ? { requirementTests: enriched._requirementTests } : {}),
      ...(enriched._placement ? { placement: enriched._placement } : {}),
      ...(payload.userMessage !== undefined ? { userMessage: payload.userMessage } : {}),
      includeWalkthrough: includesWalkthrough(payload),
      ...(enriched._designCandidates ? { designCandidates: enriched._designCandidates } : {}),
    });
  },

  /**
   * A Review succeeds only once this Turn saved its REVIEW report. The report
   * chain gains an entry only after the platform persists a report, so a rejected
   * submission, the reply alone or an earlier Review's report do not count.
   */
  async onSubagentComplete(ctx: OnSubagentCompleteContext): Promise<void> {
    const turnReports = ctx.run.readReportChain().slice(ctx.reportChainLengthBefore);
    if (turnReports.some((report) => report.reportType === ReportType.Review)) {
      return;
    }

    const error = new ReviewReportMissingError();
    ctx.logger.error('local.review.report.missing', {
      runId: ctx.run.runId,
      turnId: ctx.run.activeTurn?.turnId ?? null,
      code: error.code,
      assistantCompleted: ctx.result.assistantCompleted,
      turnReportTypes: turnReports.map((report) => report.reportType),
    });
    throw error;
  },

  addUserMessage: reviewAddUserMessage,

  buildStartingMessage(payload: LocalCodeReviewPromptPayload): string | null {
    return buildStartingMessageForPromptType('code_review', payload);
  },
};
