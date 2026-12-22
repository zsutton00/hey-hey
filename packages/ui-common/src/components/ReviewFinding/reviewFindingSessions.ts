import { useEffect, useMemo } from "react";
import { DecisionSubjectKind, type DecisionSubject } from "../../api";
import { useAgentSession } from "../../data/hooks/useAgentSession";
import { useConversation } from "../../data/hooks/useConversation";
import { log } from "../../utils/logger";
import { selectSubjectDecisions } from "../Conversation/hooks/useSuggestionDecisions";
import type { StartedSession } from "../FollowOnSession/StartedSessions";

/**
 * Sessions started from Review findings, kept as decisions on the reviewed
 * session's conversation. A saved REVIEW report is never rewritten, so the
 * report id and the finding's 1-based position name one finding.
 */

export const reviewFindingSubject = (
  reportId: string,
  position: number,
): DecisionSubject => ({
  kind: DecisionSubjectKind.ReviewFinding,
  id: `${reportId}:${position}`,
});

export interface ReviewFindingSessions {
  /** Sessions started from the finding at this position, newest first. */
  sessionsFor: (position: number) => StartedSession[];
}

/**
 * The sessions started from one report's findings, read from the reviewed
 * session's conversation. A finding with none, or a conversation that cannot
 * be read, has none.
 */
export function useReviewFindingSessions({
  organizationId,
  projectId,
  agentSessionId,
  reportId,
}: {
  organizationId: string;
  projectId: string;
  agentSessionId: string;
  reportId: string;
}): ReviewFindingSessions {
  const { agentSession } = useAgentSession(
    organizationId,
    projectId,
    agentSessionId,
  );
  const conversationId = agentSession?.conversationId ?? null;
  const conversation = useConversation(
    organizationId,
    projectId,
    { conversationId: conversationId ?? "" },
    {
      enabled: Boolean(conversationId),
      enablePolling: false,
      includeSuggestionDecisions: true,
      refetchOnMount: true,
    },
  );
  const errorMessage = conversation.error?.message ?? null;
  const decisions = conversation.data?.suggestionDecisions;

  useEffect(() => {
    if (errorMessage) {
      log.warn("conversation_viewer", "review_finding.sessions_unreadable", {
        code: "REVIEW_FINDING_SESSIONS_UNREADABLE",
        reportId,
        agentSessionId,
        conversationId,
        error: errorMessage,
      });
    }
  }, [agentSessionId, conversationId, errorMessage, reportId]);

  return useMemo(
    () => ({
      sessionsFor: (position: number) =>
        selectSubjectDecisions(
          decisions ?? [],
          reviewFindingSubject(reportId, position),
        ).flatMap(({ metadata, createdAt }) =>
          metadata?.kind === "REVIEW_FINDING_SESSION"
            ? [
                {
                  agentSessionId: metadata.agentSessionId,
                  startedAt: createdAt,
                },
              ]
            : [],
        ),
    }),
    [decisions, reportId],
  );
}
