/**
 * A question asked by a Hey Hey tool rather than by the provider, so it works on
 * every provider. It posts the same question card and keeps the tool call
 * waiting until the person answers or the Turn ends.
 */

import { randomUUID } from 'node:crypto';
import {
  AgentQuestionPayloadResponseTypeEnum,
  type AgentQuestion,
} from '@hey-hey/contracts/api/models';
import { handleAgentQuestion } from './handlers/agent-question';
import { handleQuestionAnswered } from './handlers/question-answered';
import type { Run } from './run';
import type { HandlerDeps } from './types';

export const TOOL_QUESTION_PREFIX = 'tool-question:';

interface PendingQuestion {
  requestId: string;
  idempotencyToken: string;
  resolve: (answers: Record<string, string> | undefined) => void;
}

export class ToolQuestion {
  private pending: PendingQuestion | undefined;
  private readonly answeredTokens = new Set<string>();

  public constructor(private readonly deps: Pick<HandlerDeps, 'poster' | 'logger'>) {}

  public accept(input: {
    requestId: string;
    idempotencyToken: string;
    answers: Record<string, string>;
  }) {
    if (this.answeredTokens.has(input.idempotencyToken)) {
      return { outcome: 'duplicate' } as const;
    }

    const pending = this.pending;
    if (
      pending?.requestId !== input.requestId ||
      pending.idempotencyToken !== input.idempotencyToken
    ) {
      return { outcome: 'stale', reason: 'tool_question_not_pending' } as const;
    }

    this.answeredTokens.add(input.idempotencyToken);
    this.pending = undefined;
    pending.resolve(input.answers);
    return { outcome: 'delivered' } as const;
  }

  public async ask(run: Run, question: AgentQuestion): Promise<string> {
    const signal = run.activeTurn?.abortSignal;
    const sessionId = run.providerSessionId;
    if (!signal || !sessionId) {
      throw new Error('Asking a question requires an active provider session.');
    }
    signal.throwIfAborted();
    if (this.pending) {
      throw new Error('This conversation already has a question awaiting an answer.');
    }

    const requestId = TOOL_QUESTION_PREFIX + randomUUID();
    const idempotencyToken = randomUUID();
    const answered = new Promise<Record<string, string> | undefined>((resolve) => {
      this.pending = { requestId, idempotencyToken, resolve };
    });
    const abort = () => this.pending?.resolve(undefined);
    signal.addEventListener('abort', abort, { once: true });

    try {
      await handleAgentQuestion(
        {
          requestId,
          question: {
            responseType: AgentQuestionPayloadResponseTypeEnum.AgentQuestionV1,
            requestId,
            sessionId,
            agentType: run.provider,
            idempotencyToken,
            questions: [question],
            answers: null,
          },
        },
        run,
        this.deps,
      );
      if (!run.getQuestionMessage(requestId)) {
        throw new Error('The question could not be shown to the person.');
      }

      const answers = await answered;
      signal.throwIfAborted();
      const answer = answers?.[question.question];
      if (!answers || !answer) {
        throw new Error('The question was not answered.');
      }

      await handleQuestionAnswered(
        { requestId, answers, answeredAt: new Date().toISOString() },
        run,
        this.deps,
      );
      return answer;
    } finally {
      signal.removeEventListener('abort', abort);
      this.pending = undefined;
    }
  }
}
