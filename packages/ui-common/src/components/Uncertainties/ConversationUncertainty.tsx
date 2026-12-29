import React from "react";
import { EntityType } from "../../api";
import { usePathService } from "../../contexts";
import { useModal } from "../../contexts/ModalContext";
import { useOptionalConversationContext } from "../Conversation/Components/ConversationContext";
import { startedCardSessionId } from "../FollowOnSession/cardSessions";
import {
  buildUncertaintyDiscussContext,
  type UncertaintyDiscussSubject,
} from "./uncertaintyDiscussContext";
import { UncertaintyItem } from "./UncertaintyItem";
import { useProjectAccess } from "../ProjectAccess";

export interface ConversationUncertaintyProps {
  uncertainty: UncertaintyDiscussSubject;
  /**
   * Names this card for good: a message, or a place in a saved report. A card
   * without one can be discussed but remembers nothing.
   */
  cardId?: string;
  sourceMessageId?: string;
  testId: string;
  showAnswerBand?: boolean;
  children?: React.ReactNode;
}

/**
 * An uncertainty card that can be discussed where a session's conversation
 * shows it, and that remembers the session once one has started.
 */
export const ConversationUncertainty: React.FC<
  ConversationUncertaintyProps
> = ({
  uncertainty,
  cardId,
  sourceMessageId,
  testId,
  showAnswerBand,
  children,
}) => {
  const { startAgentSessions } = useProjectAccess();
  const modal = useModal();
  const paths = usePathService();
  const conversation = useOptionalConversationContext();
  const card =
    conversation && cardId
      ? {
          conversationId: conversation.activeConversation.id,
          suggestionId: `uncertainty:${cardId}`,
          sourceMessageId,
        }
      : null;
  const startedSessionId = startedCardSessionId(
    conversation?.suggestionDecisions,
    card?.suggestionId,
  );
  const agentSessionId = conversation?.agentSessionId;

  const onDiscuss =
    startAgentSessions && conversation && agentSessionId && modal
      ? () =>
          modal.openModal({
            type: "discuss",
            organizationId: conversation.project.organizationId,
            projectId: conversation.project.id,
            entityId: agentSessionId,
            entityType: EntityType.AgentSession,
            contextPreview: buildUncertaintyDiscussContext(uncertainty),
            ...(card ? { uncertaintyCard: card } : {}),
          })
      : undefined;

  return (
    <UncertaintyItem
      category={uncertainty.category}
      severity={uncertainty.severity}
      statement={uncertainty.statement}
      testId={testId}
      showAnswerBand={showAnswerBand}
      onDiscuss={onDiscuss}
      openSessionPath={
        conversation && startedSessionId
          ? paths.agentSession({
              projectId: conversation.project.id,
              agentSessionId: startedSessionId,
            })
          : undefined
      }
    >
      {children}
    </UncertaintyItem>
  );
};
