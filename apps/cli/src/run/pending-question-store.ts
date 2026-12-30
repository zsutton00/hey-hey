/**
 * Questions a Hey Hey tool showed to the person, kept on disk until they are answered.
 *
 * Asking a question ends the agent's turn; the person's answer starts the next one. The answer can
 * arrive at any time, including after the CLI restarts or the Run is cleared from memory, so
 * everything needed to accept it and close the card is saved here. The answer's turn goes through
 * the Run's durable follow-up queue, keyed by the question, so it starts at most once.
 */

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { writeJsonFileAtomic } from '../agent-runtime/credentials/storage/fileUtils';
import type { ServerLogger } from '../server/logger';
import { MessageStatus, type SystemMessageData } from '../shared/api/index';
import { resolveBaseDir } from '../session/paths';
import type { MessagePoster } from './message-poster';

const text = z.string().trim().min(1);
const service = z.strictObject({ id: z.uuid(), name: z.string() });
const agentType = z.enum(['claude', 'codex', 'opencode', 'antigravity']);

const testSetupQuestion = z.strictObject({
  kind: z.literal('test_setup'),
  /** The work item a chosen testing Service is proposed on. */
  targetEntityId: z.uuid(),
  testedService: service,
  services: z.array(service),
  sessionId: text,
  agentType,
  /** Why the card appeared. */
  lead: text.optional(),
});

/** The latest run of a Test with the setup chosen on a test setup card. */
const testSetupRun = z.strictObject({
  outcome: z.enum(['PASSED', 'FAILED', 'SETUP_NEEDED', 'NOT_RUN']),
  testName: z.string(),
  /** The Test and its guidance, so Stop for now can hand the same run back to the runner. */
  testId: z.uuid().optional(),
  guidance: text.optional(),
  testingServiceId: z.uuid().optional(),
  command: text.optional(),
  detail: text.optional(),
  /** What the person can do so a run that something blocked can start. */
  step: text.optional(),
});

const toolQuestion = z.strictObject({
  kind: z.literal('tool_question'),
  sessionId: text,
  agentType,
  question: z.strictObject({
    question: text,
    header: z.string(),
    multiSelect: z.boolean(),
    options: z.array(z.strictObject({ label: text, description: z.string() })).min(1),
  }),
  /** What Hey Hey runs outside the sandbox when the person picks `approveLabel`. */
  outsideSandbox: z
    .strictObject({
      reason: text,
      command: text,
      folder: text,
      approveLabel: text,
      declineLabel: text,
    })
    .optional(),
});

const pendingQuestion = z.strictObject({
  version: z.literal(1),
  requestId: text,
  /** The Run that asked; only it accepts the answer. */
  runId: text,
  idempotencyToken: text,
  /** The question card's message. */
  messageId: text,
  askedAt: z.iso.datetime({ offset: true }),
  question: z.discriminatedUnion('kind', [testSetupQuestion, toolQuestion]),
  /** Set once, by the first valid answer. Later deliveries are duplicates. */
  answer: z
    .strictObject({
      answers: z.record(z.string(), z.string()),
      answeredAt: z.iso.datetime({ offset: true }),
      userId: text.optional(),
    })
    .optional(),
  testRun: testSetupRun.optional(),
  /** The setup a passed or failed run proved, which the agent records with record_test_setup. */
  provenSetup: z.strictObject({ testingServiceId: z.uuid(), description: text }).optional(),
  /** A blocked run asked the question again, so its next answer starts another turn. */
  reopened: z.boolean().optional(),
  /**
   * The card waits for Keep fixing it with me or Stop for now on a blocked run. `answer` still
   * holds the chosen setup, so a person who replies in chat instead keeps it.
   */
  awaitingBlockedRun: z.boolean().optional(),
  /** Whether the agent recorded the proven setup, and why not when it failed. */
  recording: z
    .discriminatedUnion('state', [
      z.strictObject({ state: z.literal('RECORDED') }),
      z.strictObject({ state: z.literal('FAILED'), code: text, detail: text }),
    ])
    .optional(),
  /** The person's Try again or Stop for now on a Couldn't record card, set once per copy. */
  recordingAction: z
    .strictObject({
      action: z.enum(['retry_record', 'stop_record']),
      answeredAt: z.iso.datetime({ offset: true }),
      userId: text,
    })
    .optional(),
  /** A tested-by proposal from before the agent recorded setups itself; already handled. */
  proposalId: z.string().optional(),
  /** Why such a proposal could not be created. The setup is still unrecorded. */
  proposalError: z.string().optional(),
  /** The approved command was started. One approval starts it once. */
  approvalUsed: z.boolean().optional(),
  /** The card shows the answer and offers no more choices. */
  cardClosed: z.boolean().optional(),
});

/** One delivery of a person's answer to a question card. */
export interface QuestionAnswerInput {
  requestId: string;
  idempotencyToken: string;
  answers: Record<string, string>;
  /** The person who answered; their answer starts the next turn on their behalf. */
  userId: string;
}

/** What one answer delivery achieved; never throws. */
export type QuestionAcceptance =
  | { outcome: 'delivered' }
  | { outcome: 'duplicate' }
  | { outcome: 'stale'; reason: string }
  | { outcome: 'dropped'; reason: string }
  | { outcome: 'failed'; reason: string };

export type PendingQuestion = z.infer<typeof pendingQuestion>;
export type PendingTestSetupQuestion = z.infer<typeof testSetupQuestion>;
export type PendingToolQuestion = z.infer<typeof toolQuestion>;

export class PendingQuestionStore {
  private readonly writes = new Map<string, Promise<unknown>>();

  constructor(private readonly dataDirectory: () => string = resolveBaseDir) {}

  private directory(): string {
    return join(this.dataDirectory(), 'pending-questions');
  }

  private pathFor(requestId: string): string {
    const key = createHash('sha256').update(requestId).digest('hex');
    return join(this.directory(), `${key}.json`);
  }

  /** Every question a Run has asked. A file that cannot be read is returned apart, with why. */
  async readForRun(runId: string): Promise<{
    questions: PendingQuestion[];
    unreadable: { file: string; reason: string }[];
  }> {
    const files = await readdir(this.directory()).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return [];
      }
      throw error;
    });

    const questions: PendingQuestion[] = [];
    const unreadable: { file: string; reason: string }[] = [];
    for (const file of files.filter((name) => name.endsWith('.json'))) {
      try {
        const body = await readFile(join(this.directory(), file), 'utf8');
        const question = pendingQuestion.parse(JSON.parse(body));
        if (question.runId === runId) {
          questions.push(question);
        }
      } catch (error) {
        unreadable.push({ file, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    return { questions, unreadable };
  }

  async read(requestId: string): Promise<PendingQuestion | null> {
    try {
      return pendingQuestion.parse(JSON.parse(await readFile(this.pathFor(requestId), 'utf8')));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  async save(record: PendingQuestion): Promise<void> {
    await this.update(record.requestId, () => record);
  }

  /** Applies `apply` to the saved record, one write at a time per question. */
  async update(
    requestId: string,
    apply: (current: PendingQuestion | null) => PendingQuestion,
  ): Promise<PendingQuestion> {
    const path = this.pathFor(requestId);
    const previous = this.writes.get(path);
    const write = (async () => {
      // A failed write must not block the next one.
      await previous?.catch(() => undefined);
      const current = await this.read(requestId);
      const next = apply(current);
      if (next !== current) {
        await writeJsonFileAtomic(path, pendingQuestion.parse(next));
      }
      return next;
    })();
    this.writes.set(path, write);
    try {
      return await write;
    } finally {
      if (this.writes.get(path) === write) {
        this.writes.delete(path);
      }
    }
  }
}

/** Shared so writes to one question from different Run instances stay ordered. */
export const pendingQuestions = new PendingQuestionStore();

/**
 * Shows the answer on the question card and marks it closed once the platform stored it. A failure
 * is logged and left for the next delivery of the same answer to retry; it never holds back the
 * agent's next turn.
 */
export async function closeQuestionCard(
  dependencies: {
    questions: PendingQuestionStore;
    poster: Pick<MessagePoster, 'completeConfirmed'>;
    logger: ServerLogger;
  },
  scope: { organizationId: string; projectId: string },
  record: PendingQuestion,
  data: SystemMessageData,
): Promise<void> {
  if (record.cardClosed) {
    return;
  }

  try {
    await dependencies.poster.completeConfirmed(
      scope.organizationId,
      scope.projectId,
      record.messageId,
      {
        status: MessageStatus.Completed,
        data,
      },
    );
    await dependencies.questions.update(record.requestId, (current) => ({
      ...(current ?? record),
      cardClosed: true,
    }));
  } catch (error) {
    dependencies.logger.error('local.question_card.close_failed', {
      requestId: record.requestId,
      runId: record.runId,
      messageId: record.messageId,
      error,
    });
  }
}
