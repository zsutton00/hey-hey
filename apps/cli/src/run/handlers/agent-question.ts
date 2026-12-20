/**
 * Handler: agent_question
 *
 * Posts an `AskUserQuestion` call as a SYSTEM message carrying the interactive
 * question field, then opens the Awaiting Approval pause. The pause opens only
 * after the message is posted so the person is never shown a wait with nothing
 * to answer.
 */

import { ExtendedUIFieldType, type AgentQuestionPayload } from '@hey-hey/contracts/api/models';
import { toOpenApiProjectId } from '../../shared/api/identifierAdapters';
import { MessageType, MessageStatus, SystemMessageDataTypeEnum } from '../../shared/api/index';
import type { SystemMessageData } from '../../shared/api/index';
import type { AgentQuestionEvent, HandlerDeps } from '../types';
import type { Run } from '../run';

export const AGENT_QUESTION_UI_ELEMENT_PREFIX = 'agent-question:';

/** The question card's message data, shared by provider and Hey Hey tool questions. */
export const buildAgentQuestionData = (
  requestId: string,
  question: AgentQuestionPayload,
): SystemMessageData => ({
  type: SystemMessageDataTypeEnum.Questions,
  title: 'Question',
  response: question.questions.map((entry) => entry.question).join('\n\n'),
  detectedIntent: 'agent_question',
  intentConfidence: 1,
  ragEnabled: false,
  uiElements: [
    {
      id: `${AGENT_QUESTION_UI_ELEMENT_PREFIX}${requestId}`,
      type: ExtendedUIFieldType.AgentQuestion,
      label: 'Question',
      payload: question,
    },
  ],
  triggerNotification: true,
});

export const handleAgentQuestion = async (
  event: Pick<AgentQuestionEvent, 'requestId' | 'question'>,
  ctx: Run,
  deps: Pick<HandlerDeps, 'poster' | 'logger'>,
): Promise<void> => {
  const data = buildAgentQuestionData(event.requestId, event.question);

  try {
    const messageId = await deps.poster.createOutOfBand({
      organizationId: ctx.organizationId,
      projectId: ctx.projectId,
      conversationId: ctx.conversationId,
      dto: {
        type: MessageType.System,
        status: MessageStatus.Open,
        projectId: toOpenApiProjectId(ctx.projectId),
        data,
      },
      stamp: null,
    });
    ctx.recordQuestionMessage(event.requestId, messageId, data);
    ctx.observeProviderPhase('awaiting_approval');
  } catch (error) {
    deps.logger.error('local.handler.agent_question.post_failed', {
      runId: ctx.runId,
      requestId: event.requestId,
      error,
    });
  }
};
