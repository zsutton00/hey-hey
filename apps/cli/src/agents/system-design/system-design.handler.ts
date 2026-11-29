/**
 * `system_design` prompt-type handler: the Design mode's one agent.
 *
 * A Design session is one continuous conversation with this handler. Its
 * first reply researches the focal task, bug or Feature and recommends; later
 * replies draft the Diagram and Mockup proposals the user agreed to. Every
 * reply in the session stays with this handler because it owns the Run's
 * provider session (`resolveOwnerFollowup`), so the agent remembers what the
 * user declined without any state passed between Turns.
 */

import {
  SessionRole,
  LocalPromptType,
  type LocalSystemDesignPromptPayload,
} from '@hey-hey/contracts/agent-bridge';
import type { AgenticSession } from '../../session/types';
import { VISUAL_DRAFTING_ALLOWED_TOOLS } from '../design-artifacts/prompts';
import {
  turnUserMessageBlock,
  type PrepareResult,
  type PromptTypeHandlerContext,
  type PromptTypeHandlerDeps,
  type UserLaunchablePromptTypeHandler,
} from '../prompt-type-handler';
import { buildSystemDesignPrompt } from './prompt';

/** Work-item types a Design session can start from. */
export const SYSTEM_DESIGN_WORK_ITEM_TYPE_KEYS = ['STANDARD', 'BUG', 'FEATURE'] as const;

export const SYSTEM_DESIGN_ALLOWED_TOOLS: readonly string[] = [
  ...VISUAL_DRAFTING_ALLOWED_TOOLS,
  'get_feature_sync_context',
  'get_agent_session',
];

/** The payload enriched by `prepare` with Run facts the prompt needs. */
interface EnrichedSystemDesignPromptPayload extends LocalSystemDesignPromptPayload {
  _openingTurn?: boolean;
  _hasResearch?: boolean;
  _agentSessionId?: string;
}

export const systemDesignHandler: UserLaunchablePromptTypeHandler<LocalSystemDesignPromptPayload> =
  {
    id: 'system_design',
    sessionRole: SessionRole.Planning,
    promptType: LocalPromptType.SystemDesign,
    service: 'optional',
    launchEntity: 'required',
    eligibleWorkItemTypeKeys: SYSTEM_DESIGN_WORK_ITEM_TYPE_KEYS,
    implementationReadiness: 'none',
    graphResearchGuidance: true,
    runnerKind: 'provider_session',
    providerSessionCountsForContext: true,
    readOnlyFilesystem: true,
    reports: [],
    submissionTools: [],
    mcpToolUseCase: 'plan_shaping',
    additionalAllowedTools: SYSTEM_DESIGN_ALLOWED_TOOLS,

    addUserMessage: (payload) => turnUserMessageBlock(payload.userMessage),

    async prepare(
      run: AgenticSession,
      payload: LocalSystemDesignPromptPayload,
      deps: PromptTypeHandlerDeps,
      ctx?: PromptTypeHandlerContext,
    ): Promise<PrepareResult<LocalSystemDesignPromptPayload>> {
      // A provider session re-minted mid-conversation rebuilds the prompt; the
      // agent must then continue drafting rather than open with research again.
      const openingTurn = !(ctx?.startedPromptTypes?.has(LocalPromptType.SystemDesign) ?? false);
      // The standalone mode runs no Project Assistant first; a later mode that
      // runs one ahead of this agent leaves its memo on the Run.
      const hasResearch = (run.memos ?? []).some(
        (memo) => memo.source === LocalPromptType.ProjectAssistant,
      );
      deps.logger.info('system_design.prepare.turn_starting', {
        runId: run.agentic_session_id,
        entity: run.entity,
        openingTurn,
        hasResearch,
        userMessageLength: payload.userMessage?.length ?? 0,
      });
      const enriched: EnrichedSystemDesignPromptPayload = {
        ...payload,
        _openingTurn: openingTurn,
        _hasResearch: hasResearch,
        _agentSessionId: run.agentic_session_id,
      };
      return { payload: enriched };
    },

    buildPrompt(payload: LocalSystemDesignPromptPayload): string {
      const enriched = payload as EnrichedSystemDesignPromptPayload;
      return buildSystemDesignPrompt({
        openingTurn: enriched._openingTurn ?? true,
        hasResearch: enriched._hasResearch ?? false,
        agentSessionId: enriched._agentSessionId ?? '',
      });
    },

    buildStartingMessage(payload): string | null {
      return (payload as EnrichedSystemDesignPromptPayload)._openingTurn === false
        ? 'Picking the design back up...'
        : "Looking at this item's Diagrams and Mockups...";
    },
  };
