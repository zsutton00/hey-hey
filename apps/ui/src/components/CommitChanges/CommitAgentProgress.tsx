import { AgentThinkingConversation } from "@hey-hey/ui-common/components";
import {
  useAgentSession,
  useAgentSessionCurrentState,
} from "@hey-hey/ui-common/data";
import { CommitAgentNarration } from "./CommitAgentNarration";

export interface CommitAgentProgressProps {
  organizationId: string;
  projectId: string;
  agentSessionId: string;
  /** When the request started; earlier narration is not shown. */
  startedAt: string;
}

/**
 * The thinking animation and the commit agent's narration since the request
 * started, the same indicator a running triage review shows.
 */
export function CommitAgentProgress({
  organizationId,
  projectId,
  agentSessionId,
  startedAt,
}: CommitAgentProgressProps) {
  const { agentSession } = useAgentSession(
    organizationId,
    projectId,
    agentSessionId,
  );
  const { currentState } = useAgentSessionCurrentState(
    organizationId,
    projectId,
    agentSessionId,
    { canonicalCurrentState: agentSession?.currentState },
  );

  if (!agentSession?.conversationId) {
    return (
      <AgentThinkingConversation
        messages={[]}
        startedAt={null}
        currentState={currentState}
      />
    );
  }

  return (
    <CommitAgentNarration
      organizationId={organizationId}
      projectId={projectId}
      conversationId={agentSession.conversationId}
      startedAt={startedAt}
      currentState={currentState}
    />
  );
}
