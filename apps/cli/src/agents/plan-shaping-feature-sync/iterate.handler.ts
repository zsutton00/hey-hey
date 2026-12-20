import { FUTURE_REVISION_MCP_TOOLS } from '../mcp-server-config';
// Every iterate trigger carries the outstanding flagged items (with stable ids,
// in display order) and the user's per-item choices; the prompt renders them so
// a reply like "6" resolves without relying on provider session history.
// Exposes `submit_revised` as the sole legal turn-completion path; resolution
// is not claimable here, the user's review gate decides what advances.

import { SessionRole, LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import type { LocalPlanShapingFeatureSyncIteratePromptPayload } from '../../shared/agent-bridge-contract/runtime-types';
import { turnUserMessageBlock, type UserLaunchablePromptTypeHandler } from '../prompt-type-handler';
import { buildPlanShapingIteratePrompt } from './prompts';
import { submitPlanShapingRevisedTool } from '../feature-sync/submission-tools';

export const planShapingFeatureSyncIterateHandler: UserLaunchablePromptTypeHandler<LocalPlanShapingFeatureSyncIteratePromptPayload> =
  {
    id: 'plan_shaping_feature_sync_iterate',
    sessionRole: SessionRole.Planning,
    promptType: LocalPromptType.PlanShapingFeatureSyncIterate,
    service: 'optional',
    launchEntity: 'required',
    implementationReadiness: 'none',
    runnerKind: 'provider_session',
    providerSessionCountsForContext: true,
    reports: [],
    additionalAllowedTools: ['get_proposal', ...FUTURE_REVISION_MCP_TOOLS],

    submissionTools: [submitPlanShapingRevisedTool],

    addUserMessage: (payload) => turnUserMessageBlock(payload.userMessage),

    buildPrompt(payload, ctx): string {
      return buildPlanShapingIteratePrompt({
        provider: ctx?.provider,
        planId: payload.planId,
        designDocId: payload.designDocId,
        discrepancies: payload.discrepancies,
        decisions: payload.decisions,
        reportSelections: payload.reportSelections,
      });
    },

    buildStartingMessage(): string | null {
      return 'Working through your updates...';
    },
  };
