import type { SuggestionDecisionState } from "../Conversation/hooks/useSuggestionDecisions";

/**
 * The session started from a conversation card (a proposed update or an
 * uncertainty). The platform records it when it accepts the start.
 */
export const startedCardSessionId = (
  decisions: SuggestionDecisionState | undefined,
  suggestionId: string | undefined,
): string | undefined => {
  const decision = decisions?.getDecision(suggestionId);
  const metadata = decision?.accepted ? decision.metadata : undefined;

  return metadata?.kind === "PROJECT_ASSISTANT_UPDATE" ||
    metadata?.kind === "UNCERTAINTY_SESSION"
    ? metadata.agentSessionId
    : undefined;
};
