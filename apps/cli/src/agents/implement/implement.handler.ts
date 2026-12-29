import { requirementTestTools } from '../requirement-tests/coding-session-tools';
import { CodingPlanVersionSchema } from '../../generated/coding-plan.schemas';
import { reportChangedFilesTool } from '../submission-tools/report-changed-files-tool';
import { SECTION_ASSET_TOOL } from '../platform-mcp-proxy/section-asset-store';
import {
  completionResponseHooks,
  changedFileReportingDuty,
} from '../completion-reconciliation/message-mapper';
/**
 * `implement` prompt-type handler.
 *
 * Coding Plan approval starts it, handing over the approved version. The turn runs
 * on the Run-lifetime provider session: the first turn mints it carrying the plan
 * and ids, and user replies resume it. A turn ends with a normal task-complete
 * assistant message; the next user reply resumes.
 */

import { SessionRole, LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import type { LocalImplementPromptPayload } from '../../shared/agent-bridge-contract/runtime-types';
import { ReportAudience, ReportType } from '@hey-hey/contracts/api/models';
import {
  defaultAddUserMessage,
  type PrepareResult,
  type PromptTypeHandlerDeps,
  type UserLaunchablePromptTypeHandler,
} from '../prompt-type-handler';
import type { AgenticSession } from '../../session/types';
import { buildImplementPrompt, type EnrichedImplementPromptPayload } from './prompts';
import { taskIdFromHandlerContext, taskIdFromSession } from '../run-entity';
import { requestAgentSessionServiceScopeTool } from '../service-scope-request/service-scope-tool';
import { requestAgentSessionWorktreeAttachTool } from '../worktree-attach-request/worktree-attach-tool';

export const implementHandler: UserLaunchablePromptTypeHandler<LocalImplementPromptPayload> = {
  ...completionResponseHooks,
  ...changedFileReportingDuty,
  id: 'implement',
  sessionRole: SessionRole.Implementation,
  promptType: LocalPromptType.Implement,
  service: 'required',
  launchEntity: 'none',
  implementationReadiness: 'gated',
  runnerKind: 'provider_session',
  providerSessionCountsForContext: true,
  reports: [
    { reportType: ReportType.Implement, audience: ReportAudience.ProjectVisible, required: true },
  ],
  mcpToolUseCase: 'coding',
  // Only coding sessions can open a local image file, so only they get saved images.
  additionalAllowedTools: [SECTION_ASSET_TOOL],
  submissionTools: [
    reportChangedFilesTool,
    requestAgentSessionServiceScopeTool,
    requestAgentSessionWorktreeAttachTool,
    ...requirementTestTools,
  ],

  resolveRuntime(payload) {
    return payload.runtime;
  },

  // Approval has already set up the Run's Services and runtime, and a reply resumes a
  // session that holds the plan, so a turn never looks the plan up or requires one.
  async prepare(
    run: AgenticSession,
    payload: LocalImplementPromptPayload,
    deps: PromptTypeHandlerDeps,
  ): Promise<PrepareResult<LocalImplementPromptPayload>> {
    const approvedVersion = payload.approvedVersion
      ? CodingPlanVersionSchema.parse(payload.approvedVersion)
      : null;
    const services = run.services ?? [];
    const launchServiceId = run.launchServiceId ?? undefined;
    const codingSessionId = run.contextMetadata?.agentSessionId ?? undefined;
    const agenticSessionId = run.agentic_session_id;
    const taskId = taskIdFromSession(run);

    deps.logger.info('implement.prepare.resolved', {
      runId: run.agentic_session_id,
      hasApprovedPlan: Boolean(approvedVersion),
      versionMessageId: payload.versionMessageId,
      requiredServiceCount: approvedVersion?.requiredServiceIds.length ?? 0,
      serviceCount: services.length,
      hasLaunchServiceId: Boolean(launchServiceId),
      hasCodingSessionId: Boolean(codingSessionId),
      hasTaskId: Boolean(taskId),
    });

    const enriched: EnrichedImplementPromptPayload = {
      ...payload,
      ...(approvedVersion
        ? {
            _approvedPlanMarkdown: approvedVersion.markdown,
            _approvedPlan: [
              approvedVersion.markdown,
              payload.planningDiscussion
                ? `## Supporting planning discussion\n${payload.planningDiscussion}`
                : '',
              payload.approvalFeedback ? `Approval feedback: ${payload.approvalFeedback}` : '',
            ]
              .filter(Boolean)
              .join('\n\n'),
          }
        : {}),
      ...(services.length > 0 ? { _services: services } : {}),
      ...(launchServiceId ? { _launchServiceId: launchServiceId } : {}),
      ...(run.worktreeState ? { _worktreeState: run.worktreeState } : {}),
      ...(run.mainFolderBranches ? { _mainFolderBranches: run.mainFolderBranches } : {}),
      ...(codingSessionId ? { _codingSessionId: codingSessionId } : {}),
      _agenticSessionId: agenticSessionId,
    };

    return { payload: enriched };
  },

  buildPrompt(payload: LocalImplementPromptPayload, context): string {
    const enriched = payload as EnrichedImplementPromptPayload;
    return buildImplementPrompt({
      approvedPlan: enriched._approvedPlan ?? null,
      services: enriched._services ?? null,
      launchServiceId: enriched._launchServiceId ?? null,
      worktreeState: enriched._worktreeState ?? null,
      mainFolderBranches: enriched._mainFolderBranches ?? null,
      codingSessionId: enriched._codingSessionId ?? null,
      agenticSessionId: enriched._agenticSessionId ?? null,
      taskId: taskIdFromHandlerContext(context),
      ...(context?.startedPromptTypes ? { startedPromptTypes: context.startedPromptTypes } : {}),
    });
  },

  addUserMessage: defaultAddUserMessage,

  buildStartingMessage(): string | null {
    return 'Starting on the plan...';
  },
};
