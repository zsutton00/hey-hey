import { requirementTestTools } from '../requirement-tests/coding-session-tools';
import type { AgenticSession } from '../../session/types';
import type { LocalDebugPromptPayload } from '../../shared/agent-bridge-contract/index';
import type {
  LocalWorktreeStateByService,
  ResolvedServiceBinding,
} from '../../shared/agent-bridge-contract/contract';
import { SessionRole, LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import {
  defaultAddUserMessage,
  type PrepareResult,
  type PromptTypeHandlerContext,
  type PromptTypeHandlerDeps,
  type UserLaunchablePromptTypeHandler,
} from '../prompt-type-handler';
import { buildDebugPrompt } from '../prompts/debug';
import { requestAgentSessionServiceScopeTool } from '../service-scope-request/service-scope-tool';
import { requestAgentSessionWorktreeAttachTool } from '../worktree-attach-request/worktree-attach-tool';
import { buildStartingMessage as buildStartingMessageForPromptType } from '../prompts/starting-message';

type EnrichedDebugPromptPayload = LocalDebugPromptPayload & {
  _services?: ResolvedServiceBinding[];
  _launchServiceId?: string;
  _worktreeState?: LocalWorktreeStateByService;
  _mainFolderBranches?: AgenticSession['mainFolderBranches'];
};

export const debugHandler: UserLaunchablePromptTypeHandler<LocalDebugPromptPayload> = {
  id: 'debug',
  sessionRole: SessionRole.Research,
  promptType: LocalPromptType.Debug,
  service: 'required',
  launchEntity: 'required',
  implementationReadiness: 'gated_and_clarifiable',
  graphResearchGuidance: true,
  inlineVisualGuidance: true,
  epistemicCalibration: true,
  runnerKind: 'provider_session',
  providerSessionCountsForContext: true,
  reports: [],
  submissionTools: [
    requestAgentSessionServiceScopeTool,
    requestAgentSessionWorktreeAttachTool,
    ...requirementTestTools,
  ],

  async prepare(
    run: AgenticSession,
    payload: LocalDebugPromptPayload,
    _deps: PromptTypeHandlerDeps,
  ): Promise<PrepareResult<LocalDebugPromptPayload>> {
    const enriched: EnrichedDebugPromptPayload = {
      ...payload,
      ...(run.services && run.services.length > 0 ? { _services: run.services } : {}),
      ...(run.launchServiceId ? { _launchServiceId: run.launchServiceId } : {}),
      ...(run.worktreeState ? { _worktreeState: run.worktreeState } : {}),
      ...(run.mainFolderBranches ? { _mainFolderBranches: run.mainFolderBranches } : {}),
    };
    return { payload: enriched };
  },

  buildPrompt(payload: LocalDebugPromptPayload, ctx?: PromptTypeHandlerContext): string {
    const enriched = payload as EnrichedDebugPromptPayload;
    return buildDebugPrompt(payload, {
      services: enriched._services,
      launchServiceId: enriched._launchServiceId,
      worktreeState: enriched._worktreeState,
      mainFolderBranches: enriched._mainFolderBranches,
      focalEntityId: ctx?.entity?.entityId,
    });
  },

  addUserMessage: defaultAddUserMessage,

  buildStartingMessage(
    payload: LocalDebugPromptPayload,
    ctx?: PromptTypeHandlerContext,
  ): string | null {
    if (payload.userMessage) {
      return `"${payload.userMessage}"\n\nI'll get started...`;
    }
    return buildStartingMessageForPromptType('free_form', payload, ctx);
  },
};
