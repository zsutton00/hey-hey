import type { DurableRunEvent } from '../../../run-store/durable-events';

/**
 * The tools the user has answered Always Approve or Whitelist to in this Agent
 * Session. A decision names only its request, so the tool comes from the request.
 */
export const alwaysApprovedClaudeTools = (events: readonly DurableRunEvent[]): string[] => {
  const requestedTools = new Map<string, string>();
  const approvedTools = new Set<string>();

  for (const { payload } of events) {
    if (payload.kind === 'permission_requested' && payload.provider === 'claude') {
      requestedTools.set(payload.request.requestId, payload.request.exactAction.action);
    } else if (
      payload.kind === 'permission_decision_recorded' &&
      payload.decision === 'allow_always'
    ) {
      const toolName = requestedTools.get(payload.requestId);
      if (toolName) {
        approvedTools.add(toolName);
      }
    }
  }

  return [...approvedTools];
};
