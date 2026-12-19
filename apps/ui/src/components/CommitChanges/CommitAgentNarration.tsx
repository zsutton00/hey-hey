import { AgentThinkingConversation } from "@hey-hey/ui-common/components";
import type { AgentSessionCurrentState } from "@hey-hey/ui-common/api";
import {
  useConversation,
  useConversationMessages,
} from "@hey-hey/ui-common/data";

export interface CommitAgentNarrationProps {
  organizationId: string;
  projectId: string;
  conversationId: string;
  startedAt: string;
  currentState: AgentSessionCurrentState | undefined;
}

/** Reads the commit session's conversation so narration arrives live. */
export function CommitAgentNarration({
  organizationId,
  projectId,
  conversationId,
  startedAt,
  currentState,
}: CommitAgentNarrationProps) {
  useConversation(organizationId, projectId, { conversationId });
  const messages = useConversationMessages(
    organizationId,
    projectId,
    conversationId,
  );

  return (
    <AgentThinkingConversation
      messages={messages.orderedData}
      startedAt={startedAt}
      currentState={currentState}
    />
  );
}
