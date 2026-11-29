import {
  SessionRole,
  LocalPromptType,
  type PlanShapingVisualPreviewPromptPayload,
} from '@hey-hey/contracts/agent-bridge';
import {
  turnUserMessageBlock,
  type PromptTypeHandlerDeps,
  type PrepareResult,
  type UserLaunchablePromptTypeHandler,
} from '../prompt-type-handler';
import { visualPreviewSubmissionTools } from './visual-preview.submission-tools';
import { buildVisualPreviewPrompt } from './visual-preview.prompt';
import { VISUAL_DRAFTING_ALLOWED_TOOLS } from '../design-artifacts/prompts';

export const VISUAL_PREVIEW_ALLOWED_TOOLS: readonly string[] = VISUAL_DRAFTING_ALLOWED_TOOLS;

export const planShapingVisualPreviewHandler: UserLaunchablePromptTypeHandler<PlanShapingVisualPreviewPromptPayload> =
  {
    id: 'plan_shaping_visual_preview',
    sessionRole: SessionRole.Planning,
    promptType: LocalPromptType.PlanShapingVisualPreview,
    service: 'optional',
    launchEntity: 'none',
    implementationReadiness: 'none',
    runnerKind: 'provider_session',
    providerSessionCountsForContext: true,
    providerSessionStart: 'fresh',
    reports: [],
    submissionTools: [...visualPreviewSubmissionTools],
    addUserMessage: (payload) => turnUserMessageBlock(payload.userMessage ?? payload.feedback),
    mcpToolUseCase: 'plan_shaping',
    additionalAllowedTools: VISUAL_PREVIEW_ALLOWED_TOOLS,
    prepare: async (
      run,
      payload,
      deps: PromptTypeHandlerDeps,
    ): Promise<PrepareResult<PlanShapingVisualPreviewPromptPayload>> => {
      deps.logger.info('plan_shaping_visual_preview.prepare.turn_starting', {
        runId: run.agentic_session_id,
        agenticSessionId: run.agentic_session_id,
        conversationId: run.conversationId,
        refinementRound: payload.refinementRound,
        entryCount: payload.entries.length,
        feedbackLength: payload.feedback?.length ?? 0,
      });
      return { payload };
    },
    buildPrompt(payload, ctx): string {
      return buildVisualPreviewPrompt(payload, ctx?.provider);
    },
    buildStartingMessage(): string | null {
      return 'Preparing the visual plan preview…';
    },
  };
