/**
 * A question asked by a Hey Hey tool rather than by the provider, so it works on every provider.
 * It posts the same question card and returns at once: asking ends the agent's turn, and the
 * person's answer, whenever it comes, starts the next one.
 */

import { randomUUID } from 'node:crypto';
import {
  AgentQuestionPayloadResponseTypeEnum,
  type AgentQuestion,
  type AgentQuestionPayload,
} from '@hey-hey/contracts/api/models';
import { toOpenApiProjectId } from '../shared/api/identifierAdapters';
import { MessageStatus, MessageType } from '../shared/api/index';
import { buildAgentQuestionData } from './handlers/agent-question';
import {
  closeQuestionCard,
  type PendingQuestion,
  type PendingQuestionStore,
  type PendingToolQuestion,
  type QuestionAcceptance,
  type QuestionAnswerInput,
} from './pending-question-store';
import type { Run } from './run';
import type { HandlerDeps } from './types';

export const TOOL_QUESTION_PREFIX = 'tool-question:';

/** The Run an answer is applied to. */
type AnsweringRun = Pick<Run, 'runId' | 'organizationId' | 'projectId' | 'admitQuestionAnswer'>;

/** Answers being applied, so a repeated delivery waits instead of applying them twice. */
const applying = new Map<string, Promise<void>>();

const cardPayload = (
  record: Pick<PendingQuestion, 'requestId' | 'idempotencyToken'>,
  { sessionId, agentType, question }: PendingToolQuestion,
): AgentQuestionPayload => ({
  responseType: AgentQuestionPayloadResponseTypeEnum.AgentQuestionV1,
  requestId: record.requestId,
  sessionId,
  agentType,
  idempotencyToken: record.idempotencyToken,
  questions: [question],
  answers: null,
});

export class ToolQuestion {
  public constructor(
    private readonly deps: Pick<HandlerDeps, 'poster' | 'logger'>,
    private readonly questions: PendingQuestionStore,
  ) {}

  /** Shows the question and returns once it is on screen. */
  public async ask(run: Run, question: AgentQuestion): Promise<void> {
    const signal = run.activeTurn?.abortSignal;
    const sessionId = run.providerSessionId;
    if (!signal || !sessionId) {
      throw new Error('Asking a question requires an active provider session.');
    }
    signal.throwIfAborted();

    const asked: PendingToolQuestion = {
      kind: 'tool_question',
      sessionId,
      agentType: run.provider,
      question,
    };
    const requestId = TOOL_QUESTION_PREFIX + randomUUID();
    const idempotencyToken = randomUUID();
    const messageId = await this.deps.poster.createOutOfBand({
      organizationId: run.organizationId,
      projectId: run.projectId,
      conversationId: run.conversationId,
      dto: {
        type: MessageType.System,
        status: MessageStatus.Open,
        projectId: toOpenApiProjectId(run.projectId),
        data: buildAgentQuestionData(
          requestId,
          cardPayload({ requestId, idempotencyToken }, asked),
        ),
      },
      stamp: null,
    });
    await this.questions.save({
      version: 1,
      requestId,
      runId: run.runId,
      idempotencyToken,
      messageId,
      askedAt: new Date().toISOString(),
      question: asked,
    });
    this.deps.logger.info('local.tool_question.shown', { runId: run.runId, requestId });
  }

  /** Accepts an answer at any time after the question was shown. */
  public async accept(run: AnsweringRun, input: QuestionAnswerInput): Promise<QuestionAcceptance> {
    const { requestId } = input;
    const saved = await this.questions.read(requestId).catch((error: unknown) => {
      this.deps.logger.error('local.tool_question.unreadable', {
        runId: run.runId,
        requestId,
        error,
      });
      return undefined;
    });
    if (saved === undefined) {
      return { outcome: 'failed', reason: 'tool_question_unreadable' };
    }
    if (saved?.runId !== run.runId || saved.question.kind !== 'tool_question') {
      return { outcome: 'stale', reason: 'tool_question_not_pending' };
    }
    if (saved.idempotencyToken !== input.idempotencyToken) {
      return { outcome: 'stale', reason: 'tool_question_token_mismatch' };
    }
    if (saved.answer) {
      // A repeated delivery finishes whatever the first one could not.
      void this.apply(run, saved, input.userId);
      return { outcome: 'duplicate' };
    }
    if (!input.answers[saved.question.question.question]?.trim()) {
      return { outcome: 'failed', reason: 'tool_question_answer_missing' };
    }

    const answer = { answers: input.answers, answeredAt: new Date().toISOString() };
    const answered = await this.questions.update(requestId, (current) =>
      current?.answer ? current : { ...(current ?? saved), answer },
    );
    void this.apply(run, answered, input.userId);
    // Only the delivery whose answer was saved is the first; a racing one finds it already set.
    return answered.answer === answer ? { outcome: 'delivered' } : { outcome: 'duplicate' };
  }

  private apply(run: AnsweringRun, record: PendingQuestion, userId: string): Promise<void> {
    const inFlight = applying.get(record.requestId);
    if (inFlight) {
      return inFlight;
    }

    const work = this.applySteps(run, record, userId)
      .catch((error: unknown) => {
        this.deps.logger.error('local.tool_question.answer_apply_failed', {
          runId: run.runId,
          requestId: record.requestId,
          error,
        });
      })
      .finally(() => applying.delete(record.requestId));
    applying.set(record.requestId, work);
    return work;
  }

  private async applySteps(
    run: AnsweringRun,
    record: PendingQuestion,
    userId: string,
  ): Promise<void> {
    const { question, answer } = record;
    if (question.kind !== 'tool_question' || !answer) {
      return;
    }

    await closeQuestionCard(
      { questions: this.questions, poster: this.deps.poster, logger: this.deps.logger },
      run,
      record,
      buildAgentQuestionData(record.requestId, {
        ...cardPayload(record, question),
        answers: answer.answers,
        answeredAt: answer.answeredAt,
      }),
    );

    const asked = question.question.question;
    await run.admitQuestionAnswer({
      requestId: record.requestId,
      userId,
      userMessage: `I answered your question "${asked}": ${answer.answers[asked] ?? ''}`,
    });
  }
}
