import { randomUUID } from 'node:crypto';
import {
  ExtendedUIFieldType,
  RequirementTestSetupChoice,
  type RequirementTestSetupGuide,
  type RequirementTestSetupPayload,
  type RequirementTestSetupRun,
  type RequirementTestSetupService,
} from '@hey-hey/contracts/api/models';
import { z } from 'zod/v4';
import type { Run } from '../../run/run';
import type { MessagePoster } from '../../run/message-poster';
import {
  type PendingQuestion,
  type PendingQuestionStore,
  type PendingTestSetupQuestion,
  type QuestionAcceptance,
  type QuestionAnswerInput,
} from '../../run/pending-question-store';
import type { ServerLogger } from '../../server/logger';
import { MessageStatus, MessageType, SystemMessageDataTypeEnum } from '../../shared/api/index';
import { toOpenApiProjectId } from '../../shared/api/identifierAdapters';
import type { ApiClientSet } from '../../shared/runtime/clients/createApiRuntime';
import type { McpSessionContext } from '../mcp-server-config';
import type { PlatformMcpForwarder } from '../platform-mcp-proxy/forwarder';
import type { JsonObject, JsonValue } from '../platform-mcp-proxy/session';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';

export const OFFER_TEST_SETUP_TOOL_NAME = 'offer_requirement_test_setup';
export const PROVE_TEST_SETUP_TOOL_NAME = 'run_test_to_prove_setup';
export const TEST_SETUP_REQUEST_PREFIX = 'requirement-test-setup:';

const toolInput = z.object({ serviceId: z.uuid() });
const existingAnswer = z.object({
  choice: z.literal(RequirementTestSetupChoice.Existing),
  testingServiceId: z.uuid(),
  description: z.string().trim().min(1),
});
/** Try again or Stop for now on a card whose setup couldn't be recorded. */
const recordingActionAnswer = z.strictObject({
  action: z.enum(['retry_record', 'stop_record']),
});
const setupAnswer = z.discriminatedUnion('choice', [
  existingAnswer,
  z.object({
    choice: z.enum([RequirementTestSetupChoice.NeedsSetup, RequirementTestSetupChoice.Skipped]),
  }),
]);

/** An answer is valid when it parses and any chosen Service was one of the card's choices. */
const isValidAnswer = (question: PendingTestSetupQuestion, answers: Record<string, string>) => {
  const answer = setupAnswer.safeParse(answers);
  if (!answer.success) {
    return false;
  }
  if (answer.data.choice !== RequirementTestSetupChoice.Existing) {
    return true;
  }
  const { testingServiceId } = answer.data;
  return question.services.some(({ id }) => id === testingServiceId);
};

/** The setup steps shown on the card. The agent receives the same text. */
export const buildTestSetupGuide = (testedServiceName: string): RequirementTestSetupGuide => ({
  heading: 'What setting up involves',
  intro: `Tests are plain-language checks that run with your project's own test runner. You can keep drafting Tests while ${testedServiceName} is being set up.`,
  steps: [
    'Pick the Service where tests will live. It can be an existing Service or a new one.',
    'Set up a test runner there that can open the app and sign in.',
    'Run a Test there. It must reach a pass or a fail; a fail is fine.',
    "I record the setup. There's nothing else to approve.",
  ],
  note: "I can do these with you now. I'll only change files in that Service when you tell me to.",
});

/** Opens a card posted again because a result was blocked on it. */
const SHOWN_AGAIN_LEAD =
  'Still waiting for your answer. This card is shown again here so you do not have to scroll back to find it.';

/** Tells the runner to settle a blocked run the person chose to stop. */
export const stoppedSetupInstruction = (testedServiceName: string) =>
  `The person chose Stop for now on the setup card. Run nothing. Submit setupNeeded now with this reason: No Service is recorded as testing ${testedServiceName}. What blocked the run is not the reason.`;

const nothingRecorded =
  'Nothing is recorded yet: a Test has to run with this setup and pass or fail first. Never tell the person to run it again.';

const keepFixing = `The person wants to keep fixing the blocked run with you, using this setup. ${nothingRecorded}`;

/** Codes the agent and the card show when recording a proven setup fails. */
type RecordingFailureCode = 'PLATFORM_UNAVAILABLE' | 'PLATFORM_REJECTED';

/** Recording a proven setup failed for a reason Hey Hey can name. */
class RecordingFailure extends Error {
  constructor(
    readonly code: RecordingFailureCode,
    readonly detail: string,
  ) {
    super(`${detail} (${code})`);
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The parts of an MCP tool result that say whether the tool refused the call. */
const toolResult = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ text: z.string().optional() })).optional(),
  structuredContent: z.unknown().optional(),
});

const testedByEdges = z.object({
  structuredContent: z.object({
    edgesByEntity: z.record(
      z.string(),
      z.array(
        z.object({
          direction: z.string(),
          edgeType: z.string(),
          otherEndpoint: z.object({ entityId: z.string() }),
        }),
      ),
    ),
  }),
});

/** What the agent learns from recording a proven setup. */
export type TestSetupRecordingResult =
  | { recorded: true; testedService: string; testingService: string }
  | { recorded: false; code: RecordingFailureCode; detail: string };

/** What the agent is told when the card is shown. */
const CARD_SHOWN =
  'The card is your whole reply. Write nothing about it: no explanation, summary or pointer. Their answer, whenever they give it, arrives as a later message.';

export const offerTestSetupTool = (
  targetOf: (run: Run) => string | null | Promise<string | null>,
  options: {
    lead: (testedServiceName: string) => string;
    /** Refuse a second card in the same session, whatever the first one's answer. */
    oncePerSession?: boolean;
    /** Runs once the card is shown. Returns what the agent should do next. */
    onOffered?: (
      run: Run,
      testedService: RequirementTestSetupService,
      requestId: string,
    ) => Promise<string>;
  },
): PassThroughSubmissionToolDeclaration => ({
  kind: 'pass_through',
  name: OFFER_TEST_SETUP_TOOL_NAME,
  description:
    'Ask where tests for a named project Service live when it has no recorded testing Service. Pass its Service ID. The card is your whole reply: write nothing before or after it. The person’s answer arrives as a later message.',
  inputSchema: z.toJSONSchema(toolInput),
  async execute({ run, args }) {
    if (!run) {
      throw new Error('Test setup requires an active Run.');
    }
    const { serviceId } = toolInput.parse(args);
    const targetId = await targetOf(run);
    if (!targetId) {
      throw new Error('Test setup requires a proposal target in this session.');
    }
    if (options.oncePerSession && (await run.requirementTestSetup?.wasOffered())) {
      throw new Error(
        'Test setup was already raised in this session. Do not raise it again; end your turn.',
      );
    }
    const { testedService, requestId } = await run.offerRequirementTestSetup(
      serviceId,
      targetId,
      options.lead,
    );
    const next = (await options.onOffered?.(run, testedService, requestId)) ?? CARD_SHOWN;
    return {
      content: [{ type: 'text', text: JSON.stringify({ testedService, requestId, next }) }],
    };
  },
});

const recordInput = z.object({ requestId: z.string().min(1) });

/**
 * The agent's own last step after a setup run passes or fails: record that the testing Service
 * tests the tested one. Offered to every agent that runs a setup chosen on the card.
 */
export const recordTestSetupTool: PassThroughSubmissionToolDeclaration = {
  kind: 'pass_through',
  name: 'record_test_setup',
  description:
    "Record the test setup chosen on a setup card, once a Test has run with it and its TEST_REPORT is saved with a pass or a fail. Pass the card's requestId. Records that the testing Service tests the tested one, naming that run; nothing needs approving. Returns whether it was recorded, or why not.",
  inputSchema: z.toJSONSchema(recordInput),
  async execute({ run, args }) {
    if (!run?.requirementTestSetup) {
      throw new Error('Recording a test setup requires an active Run.');
    }
    const { requestId } = recordInput.parse(args);
    const result = await run.requirementTestSetup.record(run, requestId);
    const next = result.recorded
      ? 'The card now shows the setup as recorded. Do not describe the card.'
      : 'Tell the person in one plain sentence that recording the setup failed and why, using the detail above. The card offers Try again, which records without running the Test again, so never ask them to run the Test again.';
    return { content: [{ type: 'text', text: JSON.stringify({ ...result, next }) }] };
  },
};

const proveSetupInput = z.strictObject({
  requestId: z.string().trim().min(1),
  testId: z.uuid(),
  testingServiceId: z.uuid().optional(),
  description: z.string().trim().min(1).optional(),
});

/** Runs one approved Test with the setup chosen on a card, which is what proves that setup. */
export const proveTestSetupTool: PassThroughSubmissionToolDeclaration = {
  kind: 'pass_through',
  name: PROVE_TEST_SETUP_TOOL_NAME,
  description:
    'After the person answers a test setup card, run one approved leaf Test with that setup using the general Test runner. Supply the card requestId and the Test. When they asked for help, also supply the testing Service and how its tests run. Finish your turn without writing anything about the run.',
  inputSchema: z.toJSONSchema(proveSetupInput),
  execute: async ({ run, args }) => {
    if (!run?.requirementTestSetup) {
      throw new Error('Running a Test requires an active authoring Run.');
    }
    const input = proveSetupInput.parse(args);
    const selection = await run.requirementTestSetup.selection(input.requestId);
    if (!selection?.userId) {
      throw new Error('That card has no chosen setup to run.');
    }
    const { answer, services } = selection;
    const setup = answer.choice === RequirementTestSetupChoice.Existing ? answer : input;
    const testingService = services.find(({ id }) => id === setup.testingServiceId);
    if (!testingService || !setup.description) {
      throw new Error('Name the testing Service in this project and how its tests run.');
    }
    await run.admitTestSetupRun({
      requestId: input.requestId,
      userId: selection.userId,
      round: selection.round,
      testId: input.testId,
      guidance: `Use the tests in Service "${testingService.name}" (${testingService.id}): ${setup.description}`,
    });
    return {
      content: [{ type: 'text', text: 'The Test runs next. Finish your turn now.' }],
    };
  },
};

/** How a run with the chosen setup ended. */
export interface TestSetupRunReport {
  outcome: 'PASSED' | 'FAILED' | 'SETUP_NEEDED' | 'NOT_RUN';
  testName: string;
  testId?: string;
  guidance?: string;
  /** The failed check, or what blocks the run. */
  detail?: string;
  /** What the person can do so a run that something blocked can start. */
  step?: string;
  command?: string;
  /** Named by the run when the card did not: the person asked for help setting up. */
  testingServiceId?: string;
  description?: string;
}

export interface RequirementTestSetupDependencies {
  services: Pick<ApiClientSet['services'], 'listServices'>;
  platform: PlatformMcpForwarder;
  /** Shown cards and what happened to them, kept across CLI restarts. */
  questions: PendingQuestionStore;
}

/** The Run a setup card answer is applied to. */
type AnsweringRun = Pick<
  Run,
  | 'organizationId'
  | 'projectId'
  | 'conversationId'
  | 'mcpSessionContext'
  | 'admitQuestionAnswer'
  | 'admitTestSetupRun'
>;

/** Answers being applied, so a repeated delivery waits instead of applying them twice. */
const applying = new Map<string, Promise<void>>();

/** Setups being recorded, so a second call waits for the first instead of recording twice. */
const recordings = new Map<string, Promise<TestSetupRecordingResult>>();

export class RequirementTestSetup {
  constructor(
    private readonly dependencies: RequirementTestSetupDependencies,
    private readonly poster: Pick<MessagePoster, 'createOutOfBand'>,
    private readonly logger: ServerLogger,
    private readonly runId: string,
  ) {}

  /**
   * Shows the setup card and returns without waiting for an answer. The card stays answerable
   * until the person answers it; their answer starts the agent's next turn.
   */
  async offer(
    run: Pick<
      Run,
      'providerSessionId' | 'provider' | 'organizationId' | 'projectId' | 'conversationId'
    > & {
      activeTurn: Pick<NonNullable<Run['activeTurn']>, 'abortSignal'> | null;
    },
    serviceId: string,
    targetEntityId: string,
    lead: (testedServiceName: string) => string,
  ): Promise<{ testedService: RequirementTestSetupService; requestId: string }> {
    const turn = run.activeTurn;
    const sessionId = run.providerSessionId;
    if (!turn || !sessionId) {
      throw new Error('Test setup requires an active provider session.');
    }
    const signal = turn.abortSignal;
    const { organizationId, projectId, conversationId } = run;
    const services = await this.readServices(organizationId, projectId, signal);
    const testedService = services.find(({ id }) => id === serviceId);
    if (!testedService) {
      throw new Error('The Service under test was not found in this project.');
    }

    signal.throwIfAborted();

    const question: PendingTestSetupQuestion = {
      kind: 'test_setup',
      targetEntityId,
      testedService,
      services,
      sessionId,
      agentType: run.provider,
      lead: lead(testedService.name),
    };
    const requestId = TEST_SETUP_REQUEST_PREFIX + randomUUID();
    const idempotencyToken = randomUUID();
    const messageId = await this.postCard(
      { organizationId, projectId, conversationId },
      MessageStatus.Open,
      cardPayload(requestId, idempotencyToken, question),
    );
    await this.dependencies.questions.save({
      version: 1,
      requestId,
      runId: this.runId,
      idempotencyToken,
      messageId,
      askedAt: new Date().toISOString(),
      question,
    });
    this.logger.info('test_setup.card_shown', {
      requestId,
      runId: this.runId,
      testedServiceId: testedService.id,
    });
    return { testedService, requestId };
  }

  /** Whether this session has already shown a setup card, including before a CLI restart. */
  async wasOffered(): Promise<boolean> {
    const { questions, unreadable } = await this.dependencies.questions.readForRun(this.runId);
    for (const { file, reason } of unreadable) {
      this.logger.warn('test_setup.saved_question_unreadable', { runId: this.runId, file, reason });
    }
    return questions.some(({ question }) => question.kind === 'test_setup');
  }

  /**
   * Posts the still-open card again at the bottom of the conversation, so a person whose answer is
   * blocking a result finds it without scrolling back. The earlier copy is left as it was.
   */
  async showAgain(
    run: Pick<Run, 'organizationId' | 'projectId' | 'conversationId'>,
    requestId: string,
  ): Promise<void> {
    const saved = await this.dependencies.questions.read(requestId);
    if (saved?.runId !== this.runId || saved.question.kind !== 'test_setup') {
      throw new Error('The setup card for this request is not available.');
    }

    const messageId = await this.postCard(run, MessageStatus.Open, {
      ...cardPayload(requestId, saved.idempotencyToken, {
        ...saved.question,
        lead: SHOWN_AGAIN_LEAD,
      }),
      ...(saved.testRun ? { run: toCardRun(saved.testRun) } : {}),
    });
    await this.dependencies.questions.update(requestId, (current) => ({
      ...(current ?? saved),
      messageId,
    }));
    this.logger.info('test_setup.card_shown_again', { requestId, runId: this.runId });
  }

  /**
   * Accepts an answer to a card this Run showed, at any time after it was shown. Records it,
   * then closes the card and starts the agent's next turn with it.
   */
  async accept(run: AnsweringRun, input: QuestionAnswerInput): Promise<QuestionAcceptance> {
    const { requestId, idempotencyToken } = input;
    const saved = await this.dependencies.questions.read(requestId).catch((error: unknown) => {
      this.logger.error('test_setup.question_unreadable', { requestId, runId: this.runId, error });
      return undefined;
    });
    if (saved === undefined) {
      return { outcome: 'failed', reason: 'test_setup_question_unreadable' };
    }
    if (saved?.runId !== this.runId || saved.question.kind !== 'test_setup') {
      return { outcome: 'stale', reason: 'test_setup_request_not_pending' };
    }
    if (saved.idempotencyToken !== idempotencyToken) {
      return { outcome: 'stale', reason: 'test_setup_token_mismatch' };
    }
    const recordingAction = recordingActionAnswer.safeParse(input.answers);
    if (recordingAction.success) {
      return this.acceptRecordingAction(run, saved, recordingAction.data.action, input.userId);
    }
    if (saved.answer && !saved.awaitingBlockedRun) {
      // A repeated delivery finishes whatever the first one could not.
      void this.apply(run, saved, input.userId);
      return { outcome: 'duplicate' };
    }

    if (!isValidAnswer(saved.question, input.answers)) {
      return { outcome: 'failed', reason: 'invalid_test_setup_answer' };
    }

    const stopped = input.answers['choice'] === RequirementTestSetupChoice.Skipped;
    const answer = {
      // Keep fixing a blocked run continues with the setup already chosen.
      answers: stopped ? input.answers : (saved.answer?.answers ?? input.answers),
      answeredAt: new Date().toISOString(),
      userId: input.userId,
    };
    const answered = await this.dependencies.questions.update(requestId, (current) => {
      if (current?.answer && !current.awaitingBlockedRun) {
        return current;
      }
      const next: PendingQuestion = { ...(current ?? saved), answer, cardClosed: false };
      // Stop for now still needs the blocked run, to settle that Test's result.
      if (!(stopped && next.awaitingBlockedRun)) {
        delete next.testRun;
      }
      delete next.awaitingBlockedRun;
      return next;
    });
    void this.apply(run, answered, input.userId);
    // Only the delivery whose answer was saved is the first; a racing one finds it already set.
    return answered.answer === answer ? { outcome: 'delivered' } : { outcome: 'duplicate' };
  }

  /**
   * Accepts Try again or Stop for now on a card whose setup couldn't be recorded. The choice is
   * saved once; a repeated delivery re-sends the same turn, which starts at most once.
   */
  private async acceptRecordingAction(
    run: AnsweringRun,
    saved: PendingQuestion,
    action: z.infer<typeof recordingActionAnswer>['action'],
    userId: string,
  ): Promise<QuestionAcceptance> {
    if (saved.recording?.state !== 'FAILED') {
      return { outcome: 'stale', reason: 'test_setup_recording_not_failed' };
    }
    const chosen = { action, answeredAt: new Date().toISOString(), userId };
    const updated = await this.dependencies.questions.update(saved.requestId, (current) => {
      const record = current ?? saved;
      if (record.recordingAction) {
        return record;
      }
      // Stop for now posts a settled copy; Try again leaves that to the recording.
      return {
        ...record,
        recordingAction: chosen,
        cardClosed: action === 'stop_record' ? false : record.cardClosed,
      };
    });
    void this.apply(run, updated, userId);
    return updated.recordingAction === chosen ? { outcome: 'delivered' } : { outcome: 'duplicate' };
  }

  /** Applies a recorded answer once, step by step, so a retry resumes where it stopped. */
  private apply(run: AnsweringRun, record: PendingQuestion, userId: string): Promise<void> {
    const inFlight = applying.get(record.requestId);
    if (inFlight) {
      return inFlight;
    }

    const work = this.applySteps(run, record, userId)
      .catch((error: unknown) => {
        this.logger.error('test_setup.answer_apply_failed', {
          requestId: record.requestId,
          runId: this.runId,
          error,
        });
      })
      .finally(() => applying.delete(record.requestId));
    applying.set(record.requestId, work);
    return work;
  }

  private async applySteps(
    run: AnsweringRun,
    initial: PendingQuestion,
    userId: string,
  ): Promise<void> {
    const record = initial;
    const { question } = record;
    if (question.kind !== 'test_setup') {
      return;
    }
    if (record.recordingAction) {
      await this.applyRecordingAction(run, record, question);
      return;
    }

    const answer = setupAnswer.parse(record.answer?.answers);
    if (!record.cardClosed) {
      await this.showCard(run, record);
    }

    const { testRun } = record;
    if (
      answer.choice === RequirementTestSetupChoice.Skipped &&
      testRun?.outcome === 'NOT_RUN' &&
      testRun.testId
    ) {
      // The runner settles its own Test, whichever agent owns this session.
      await run.admitTestSetupRun({
        requestId: record.requestId,
        userId,
        round: record.idempotencyToken,
        testId: testRun.testId,
        guidance: testRun.guidance ?? '',
      });
      return;
    }

    const testingService =
      answer.choice === RequirementTestSetupChoice.Existing
        ? question.services.find(({ id }) => id === answer.testingServiceId)
        : undefined;
    const result = {
      ...answer,
      requestId: record.requestId,
      testedService: question.testedService,
      ...(testingService ? { testingService } : {}),
      ...(answer.choice === RequirementTestSetupChoice.NeedsSetup
        ? { setupGuide: buildTestSetupGuide(question.testedService.name) }
        : {}),
      ...(answer.choice === RequirementTestSetupChoice.Skipped
        ? {}
        : { nextStep: record.reopened ? keepFixing : nothingRecorded }),
    };
    await run.admitQuestionAnswer({
      requestId: record.requestId,
      ...(record.reopened ? { round: record.idempotencyToken } : {}),
      userId,
      userMessage: `I answered your test setup question about ${question.testedService.name}:\n\n${JSON.stringify(result)}`,
    });
  }

  /** Hands Try again back to the agent, or settles the card on Stop for now. */
  private async applyRecordingAction(
    run: AnsweringRun,
    record: PendingQuestion,
    question: PendingTestSetupQuestion,
  ): Promise<void> {
    const { recordingAction } = record;
    if (!recordingAction) {
      return;
    }
    const testedName = question.testedService.name;
    // Each Couldn't record copy has its own token, so each Try again starts its own turn.
    const turn = {
      requestId: record.requestId,
      round: `record:${record.idempotencyToken}`,
      userId: recordingAction.userId,
    };

    if (recordingAction.action === 'retry_record') {
      this.logger.info('test_setup.record_retry_requested', {
        requestId: record.requestId,
        runId: this.runId,
      });
      await run.admitQuestionAnswer({
        ...turn,
        userMessage: `I asked you to try recording the test setup for ${testedName} again. Call record_test_setup with requestId "${record.requestId}" now. Don't run the Test again: the earlier run already proved the setup.`,
      });
      return;
    }

    if (!record.cardClosed) {
      await this.showCard(run, record);
    }
    this.logger.info('test_setup.record_stopped', {
      requestId: record.requestId,
      runId: this.runId,
    });
    await run.admitQuestionAnswer({
      ...turn,
      userMessage: `I chose Stop for now on recording the test setup for ${testedName}. Nothing is recorded as testing ${testedName}. Don't try to record it again unless I ask.`,
    });
  }

  /** The setup the person chose on a card this Run showed, or null when there is none to prove. */
  async selection(requestId: string) {
    const record = await this.dependencies.questions.read(requestId);
    if (record?.runId !== this.runId || record.question.kind !== 'test_setup' || !record.answer) {
      return null;
    }
    const answer = setupAnswer.parse(record.answer.answers);
    if (answer.choice === RequirementTestSetupChoice.Skipped) {
      return null;
    }
    const { testedService, services } = record.question;
    return {
      answer,
      testedService,
      services,
      userId: record.answer.userId,
      /** Changes each time the card is asked again. */
      round: record.idempotencyToken,
      /** A run with this setup reached a pass or a fail, whether or not it was recorded since. */
      proven: ['PASSED', 'FAILED'].includes(record.testRun?.outcome ?? ''),
      /** Later runs don't have to prove it again. */
      recorded: record.recording?.state === 'RECORDED' || record.proposalId !== undefined,
    };
  }

  /** Whether the card is still waiting, was skipped, or has a setup to prove. */
  async state(requestId: string): Promise<'unanswered' | 'skipped' | 'chosen'> {
    const record = await this.dependencies.questions.read(requestId);
    if (!record?.answer) {
      return 'unanswered';
    }
    const { choice } = setupAnswer.parse(record.answer.answers);
    return choice === RequirementTestSetupChoice.Skipped ? 'skipped' : 'chosen';
  }

  /**
   * Saves how the run with the chosen setup ended. A pass or a fail proves the setup, which the
   * agent then records itself with `record_test_setup`; nothing is recorded here. A run that could
   * not start asks the person whether to keep fixing it; one blocked by something other than setup
   * keeps the chosen setup meanwhile. Returns whether a new copy of the card was shown.
   */
  async conclude(
    run: AnsweringRun,
    requestId: string,
    report: TestSetupRunReport,
  ): Promise<boolean> {
    const { questions } = this.dependencies;
    const saved = await questions.read(requestId);
    const selection = await this.selection(requestId);
    // A setup already recorded, or proposed before agents recorded setups, stays as it is.
    if (!saved || !selection || saved.proposalId || saved.recording?.state === 'RECORDED') {
      return false;
    }

    const { answer } = selection;
    const chosen =
      answer.choice === RequirementTestSetupChoice.Existing
        ? { testingServiceId: answer.testingServiceId, description: answer.description }
        : { testingServiceId: report.testingServiceId, description: report.description };
    const testRun = {
      outcome: report.outcome,
      testName: report.testName,
      ...(report.testId ? { testId: report.testId } : {}),
      ...(report.guidance ? { guidance: report.guidance } : {}),
      ...(chosen.testingServiceId ? { testingServiceId: chosen.testingServiceId } : {}),
      ...(report.command ? { command: report.command } : {}),
      ...(report.detail ? { detail: report.detail } : {}),
      ...(report.step ? { step: report.step } : {}),
    };
    const couldNotStart = report.outcome === 'SETUP_NEEDED' || report.outcome === 'NOT_RUN';

    const record = await questions.update(requestId, (current) => {
      const next: PendingQuestion = { ...(current ?? saved), testRun };
      delete next.proposalError;
      delete next.provenSetup;
      delete next.recording;
      delete next.recordingAction;
      if (couldNotStart || next.awaitingBlockedRun) {
        // An earlier copy still waiting on the blocked run can no longer be answered.
        next.idempotencyToken = randomUUID();
      }
      delete next.awaitingBlockedRun;
      if (couldNotStart) {
        next.reopened = true;
        next.cardClosed = false;
        if (report.outcome === 'NOT_RUN') {
          next.awaitingBlockedRun = true;
        } else {
          delete next.answer;
        }
        return next;
      }
      const { testingServiceId, description } = chosen;
      if (testingServiceId && description) {
        next.provenSetup = { testingServiceId, description };
      }
      return next;
    });

    // The agent's recording posts the next copy of the card after a pass or a fail.
    const shown = couldNotStart && (await this.showCard(run, record));
    this.logger.info('test_setup.run_concluded', {
      requestId,
      runId: this.runId,
      outcome: report.outcome,
      provenSetup: record.provenSetup !== undefined,
      cardShown: shown,
    });
    return shown;
  }

  /**
   * Records the setup a saved run proved, as the agent's own last step: a tested-by link from the
   * tested Service to the testing Service, made in the agent's MCP session and naming the run. The
   * outcome goes to a new copy of the card and back to the agent. Whether to record is the
   * agent's call; this only needs the run, so the link can name it.
   */
  record(run: AnsweringRun, requestId: string): Promise<TestSetupRecordingResult> {
    const inFlight = recordings.get(requestId);
    if (inFlight) {
      return inFlight;
    }
    const work = this.recordProvenSetup(run, requestId).finally(() => recordings.delete(requestId));
    recordings.set(requestId, work);
    return work;
  }

  private async recordProvenSetup(
    run: AnsweringRun,
    requestId: string,
  ): Promise<TestSetupRecordingResult> {
    const saved = await this.dependencies.questions.read(requestId);
    if (saved?.runId !== this.runId || saved.question.kind !== 'test_setup') {
      throw new Error('The setup card for this request is not available in this session.');
    }
    const { question, testRun, provenSetup } = saved;
    const testingName = serviceName(question, provenSetup?.testingServiceId);
    const names = { testedService: question.testedService.name, testingService: testingName };
    if (saved.recording?.state === 'RECORDED' || saved.proposalId) {
      return { recorded: true, ...names };
    }
    // Only a saved run that got far enough to prove the setup leaves one; its outcome is not judged here.
    if (!testRun || !provenSetup) {
      throw new Error(
        'No run with this setup has been saved yet. Submit the Test report first; recording names the run that proved the setup.',
      );
    }

    const outcome = await this.writeTestedBy(
      run.mcpSessionContext(),
      question,
      provenSetup,
      testRun,
    ).then(
      () => ({ state: 'RECORDED' as const }),
      (error: unknown) =>
        error instanceof RecordingFailure
          ? { state: 'FAILED' as const, code: error.code, detail: error.detail }
          : {
              state: 'FAILED' as const,
              code: 'PLATFORM_UNAVAILABLE' as const,
              detail: messageOf(error),
            },
    );

    const record = await this.dependencies.questions.update(requestId, (current) => {
      const next: PendingQuestion = {
        ...(current ?? saved),
        recording: outcome,
        cardClosed: false,
      };
      delete next.recordingAction;
      delete next.proposalError;
      // A Couldn't record copy is answerable, so it carries its own token.
      if (outcome.state === 'FAILED') {
        next.idempotencyToken = randomUUID();
      }
      return next;
    });
    await this.showCard(run, record);

    if (outcome.state === 'FAILED') {
      this.logger.error('test_setup.record_failed', {
        requestId,
        runId: this.runId,
        testRunOutcome: testRun.outcome,
        code: outcome.code,
        detail: outcome.detail,
      });
      return { recorded: false, code: outcome.code, detail: outcome.detail };
    }
    this.logger.info('test_setup.recorded', {
      requestId,
      runId: this.runId,
      testedServiceId: question.testedService.id,
      testingServiceId: provenSetup.testingServiceId,
    });
    return { recorded: true, ...names };
  }

  /** Creates the tested-by link, or finds the same link already recorded. */
  private async writeTestedBy(
    context: McpSessionContext,
    question: PendingTestSetupQuestion,
    setup: { testingServiceId: string; description: string },
    testRun: NonNullable<PendingQuestion['testRun']>,
  ): Promise<void> {
    const testedId = question.testedService.id;
    const guidance = await this.callTool(context, 'get_authoring_guidance', {});
    const proof = z
      .object({ structuredContent: z.object({ authoringRootProof: z.string() }) })
      .safeParse(guidance);
    if (!proof.success) {
      throw new RecordingFailure(
        'PLATFORM_REJECTED',
        'Authoring guidance came back without the proof needed to record links.',
      );
    }

    const existing = testedByEdges.safeParse(
      await this.callTool(context, 'get_edges', {
        edgeType: 'TESTED_BY',
        entities: [{ entityType: 'SERVICE', entityId: testedId }],
      }),
    );
    if (!existing.success) {
      this.logger.warn('test_setup.existing_links_unreadable', {
        testedServiceId: testedId,
        reason: existing.error.message,
      });
    }
    const alreadyRecorded = (existing.data?.structuredContent.edgesByEntity[testedId] ?? []).some(
      (edge) =>
        edge.edgeType === 'TESTED_BY' &&
        edge.direction === 'out' &&
        edge.otherEndpoint.entityId === setup.testingServiceId,
    );
    if (alreadyRecorded) {
      return;
    }

    await this.callTool(context, 'create_edge', {
      authoringRootProof: proof.data.structuredContent.authoringRootProof,
      sourceNodeId: testedId,
      targetNodeId: setup.testingServiceId,
      type: 'TESTED_BY',
      reasoning: `${setup.description}\n\n${describeProof(testRun)}`,
    });
  }

  /** Calls a platform tool, naming why it failed in terms the person and the agent can act on. */
  private async callTool(context: McpSessionContext, name: string, args: JsonObject) {
    const response = await this.dependencies.platform
      .forward(
        {
          jsonrpc: '2.0',
          id: randomUUID(),
          method: 'tools/call',
          params: { name, arguments: args },
        },
        context,
      )
      .catch((error: unknown) => {
        throw new RecordingFailure('PLATFORM_UNAVAILABLE', messageOf(error));
      });
    if ('error' in response) {
      this.logger.warn('test_setup.platform_tool_error', {
        tool: name,
        code: response.error.code,
        message: response.error.message,
      });
      throw new RecordingFailure('PLATFORM_REJECTED', response.error.message);
    }
    const result: JsonValue = response.result;
    const parsed = toolResult.safeParse(result);
    if (parsed.data?.isError) {
      const detail = parsed.data.content?.find(({ text }) => text)?.text;
      throw new RecordingFailure('PLATFORM_REJECTED', detail ?? `${name} was refused.`);
    }
    return result;
  }

  /**
   * Posts the card's latest state as a new message at the bottom of the conversation; earlier
   * copies are never edited. A failure is logged and left for the next delivery of the answer to
   * retry; it never holds back the agent. Returns whether it was posted.
   */
  private async showCard(
    scope: { organizationId: string; projectId: string; conversationId: string },
    record: PendingQuestion,
  ): Promise<boolean> {
    const { question } = record;
    if (question.kind !== 'test_setup') {
      return false;
    }

    // A blocked run's card waits for the person, so it does not show the setup it kept.
    const answer =
      record.answer && !record.awaitingBlockedRun
        ? setupAnswer.parse(record.answer.answers)
        : undefined;
    // A Couldn't record copy waits for Try again or Stop for now until one is chosen.
    const awaitsRecordingAction = record.recording?.state === 'FAILED' && !record.recordingAction;
    try {
      const messageId = await this.postCard(
        scope,
        answer && !awaitsRecordingAction ? MessageStatus.Completed : MessageStatus.Open,
        {
          ...cardPayload(record.requestId, record.idempotencyToken, question),
          ...(answer ? { answer } : {}),
          ...(record.testRun ? { run: toCardRun(record.testRun) } : {}),
          ...(record.recording ? { recording: record.recording } : {}),
          ...(record.proposalId ? { proposalId: record.proposalId } : {}),
        },
      );
      // cardClosed means the latest state has been posted.
      await this.dependencies.questions.update(record.requestId, (current) => ({
        ...(current ?? record),
        messageId,
        cardClosed: true,
      }));
      return true;
    } catch (error) {
      this.logger.error('local.question_card.close_failed', {
        requestId: record.requestId,
        runId: record.runId,
        messageId: record.messageId,
        error,
      });
      return false;
    }
  }

  private postCard(
    {
      organizationId,
      projectId,
      conversationId,
    }: {
      organizationId: string;
      projectId: string;
      conversationId: string;
    },
    status: MessageStatus,
    payload: RequirementTestSetupPayload,
  ): Promise<string> {
    return this.poster.createOutOfBand({
      organizationId,
      projectId,
      conversationId,
      dto: {
        type: MessageType.System,
        status,
        projectId: toOpenApiProjectId(projectId),
        data: cardData(payload),
      },
      stamp: null,
    });
  }

  private async readServices(organizationId: string, projectId: string, signal: AbortSignal) {
    const limit = 50;
    const services = new Map<string, RequirementTestSetupService>();
    for (let page = 1; ; page += 1) {
      // The Service controller supports pagination through these query parameters.
      const { data } = await this.dependencies.services.listServices(
        { organizationId, projectId },
        { signal, params: { page, limit } },
      );
      const entries = data.data ?? [];
      for (const { id, name } of entries) {
        services.set(id, { id, name });
      }
      if (entries.length < limit) {
        return [...services.values()];
      }
    }
  }
}

const toCardRun = ({
  outcome,
  testName,
  testingServiceId,
  command,
  detail,
  step,
}: NonNullable<PendingQuestion['testRun']>): RequirementTestSetupRun => ({
  outcome,
  testName,
  ...(testingServiceId ? { testingServiceId } : {}),
  ...(command ? { command } : {}),
  ...(detail ? { detail } : {}),
  ...(step ? { step } : {}),
});

const serviceName = (
  { services }: PendingTestSetupQuestion,
  serviceId: string | undefined,
): string => services.find(({ id }) => id === serviceId)?.name ?? 'the chosen Service';

/** The tested-by link names the run that proved the setup. */
const describeProof = ({ testName, command, outcome }: NonNullable<PendingQuestion['testRun']>) => {
  const ran = command ? ` with \`${command}\`` : '';
  return `Proven by running the Test “${testName}”${ran}: it ${outcome === 'PASSED' ? 'passed' : 'failed'}.`;
};

const cardPayload = (
  requestId: string,
  idempotencyToken: string,
  { testedService, services, sessionId, agentType, lead }: PendingTestSetupQuestion,
): RequirementTestSetupPayload => ({
  ...(lead ? { lead } : {}),
  setupGuide: buildTestSetupGuide(testedService.name),
  testedService,
  services,
  requestId,
  agentType,
  sessionId,
  idempotencyToken,
});

const cardData = (payload: RequirementTestSetupPayload) => ({
  type: SystemMessageDataTypeEnum.Questions,
  response: `Where do tests for ${payload.testedService.name} live?`,
  ragEnabled: false,
  detectedIntent: 'requirement_test_setup',
  intentConfidence: 1,
  triggerNotification: true,
  uiElements: [
    {
      id: payload.requestId,
      type: ExtendedUIFieldType.RequirementTestSetup,
      label: 'Test setup',
      payload,
    },
  ],
});
