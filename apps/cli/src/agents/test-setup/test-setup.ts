import { randomUUID } from 'node:crypto';
import {
  ExtendedUIFieldType,
  RequirementTestSetupChoice,
  type RequirementTestSetupGuide,
  type RequirementTestSetupPayload,
  type RequirementTestSetupRun,
  type RequirementTestSetupService,
  type WorkItemMetaRelationshipCreateOperation,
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
import { readCreatedProposalIds } from '../platform-mcp-proxy/proposal-result';
import type { JsonObject } from '../platform-mcp-proxy/session';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';

export const TEST_SETUP_REQUEST_PREFIX = 'requirement-test-setup:';

const toolInput = z.object({ serviceId: z.uuid() });
const existingAnswer = z.object({
  choice: z.literal(RequirementTestSetupChoice.Existing),
  testingServiceId: z.uuid(),
  description: z.string().trim().min(1),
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
    "Review the setup. It's recorded once you approve it.",
  ],
  note: "I can do these with you now. I'll only change files in that Service when you tell me to.",
});

/** Opens a card posted again because a result was blocked on it. */
const SHOWN_AGAIN_LEAD =
  'Still waiting for your answer. This card is shown again here so you do not have to scroll back to find it.';

const nothingRecorded =
  'Nothing is recorded yet: a Test has to run with this setup and pass or fail first. Never tell the person to run it again.';

/** What the agent is told when the card is shown. */
const CARD_SHOWN =
  'The card is your whole reply. Write nothing about it: no explanation, summary or pointer. Their answer, whenever they give it, arrives as a later message.';

export const offerTestSetupTool = (
  targetOf: (run: Run) => string | null | Promise<string | null>,
  options: {
    lead: (testedServiceName: string) => string;
    /** Runs once the card is shown. Returns what the agent should do next. */
    onOffered?: (
      run: Run,
      testedService: RequirementTestSetupService,
      requestId: string,
    ) => Promise<string>;
  },
): PassThroughSubmissionToolDeclaration => ({
  kind: 'pass_through',
  name: 'offer_requirement_test_setup',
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

/** How a run with the chosen setup ended. */
export interface TestSetupRunReport {
  outcome: 'PASSED' | 'FAILED' | 'SETUP_NEEDED';
  testName: string;
  /** The failed check, or what blocks the run. */
  detail?: string;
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
  | 'recordProposal'
  | 'admitQuestionAnswer'
>;

/** Answers being applied, so a repeated delivery waits instead of applying them twice. */
const applying = new Map<string, Promise<void>>();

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
    if (saved.answer) {
      // A repeated delivery finishes whatever the first one could not.
      void this.apply(run, saved, input.userId);
      return { outcome: 'duplicate' };
    }

    if (!isValidAnswer(saved.question, input.answers)) {
      return { outcome: 'failed', reason: 'invalid_test_setup_answer' };
    }

    const answer = {
      answers: input.answers,
      answeredAt: new Date().toISOString(),
      userId: input.userId,
    };
    const answered = await this.dependencies.questions.update(requestId, (current) => {
      if (current?.answer) {
        return current;
      }
      const next = { ...(current ?? saved), answer, cardClosed: false };
      delete next.testRun;
      return next;
    });
    void this.apply(run, answered, input.userId);
    // Only the delivery whose answer was saved is the first; a racing one finds it already set.
    return answered.answer === answer ? { outcome: 'delivered' } : { outcome: 'duplicate' };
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
    let record = initial;
    const { question } = record;
    const answer = setupAnswer.parse(record.answer?.answers);
    if (question.kind !== 'test_setup') {
      return;
    }

    // A repeated delivery retries a proposal that failed after a run, without running again.
    if (record.provenSetup && !record.proposalId) {
      record = await this.proposeProvenSetup(run, record);
    }
    if (!record.cardClosed) {
      await this.showCard(run, record);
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
        : { nextStep: nothingRecorded }),
    };
    await run.admitQuestionAnswer({
      requestId: record.requestId,
      ...(record.reopened ? { round: record.idempotencyToken } : {}),
      userId,
      userMessage: `I answered your test setup question about ${question.testedService.name}:\n\n${JSON.stringify(result)}`,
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
   * Shows how the run ended on the card. A pass or a fail proves the setup and proposes it for
   * review; a blocked run asks the person whether to keep fixing it.
   */
  async conclude(run: AnsweringRun, requestId: string, report: TestSetupRunReport): Promise<void> {
    const { questions } = this.dependencies;
    const saved = await questions.read(requestId);
    const selection = await this.selection(requestId);
    if (!saved || !selection || saved.proposalId) {
      return;
    }

    const { answer } = selection;
    const chosen =
      answer.choice === RequirementTestSetupChoice.Existing
        ? { testingServiceId: answer.testingServiceId, description: answer.description }
        : { testingServiceId: report.testingServiceId, description: report.description };
    const testRun = {
      outcome: report.outcome,
      testName: report.testName,
      ...(chosen.testingServiceId ? { testingServiceId: chosen.testingServiceId } : {}),
      ...(report.command ? { command: report.command } : {}),
      ...(report.detail ? { detail: report.detail } : {}),
    };

    let record = await questions.update(requestId, (current) => {
      const next: PendingQuestion = { ...(current ?? saved), testRun, cardClosed: false };
      delete next.proposalError;
      delete next.provenSetup;
      if (report.outcome === 'SETUP_NEEDED') {
        delete next.answer;
        next.reopened = true;
        next.idempotencyToken = randomUUID();
        return next;
      }
      const { testingServiceId, description } = chosen;
      if (testingServiceId && description) {
        next.provenSetup = { testingServiceId, description };
      }
      return next;
    });

    if (record.provenSetup) {
      record = await this.proposeProvenSetup(run, record);
    }
    await this.showCard(run, record);
    this.logger.info('test_setup.run_concluded', {
      requestId,
      runId: this.runId,
      outcome: report.outcome,
      proposalId: record.proposalId,
    });
  }

  private async proposeProvenSetup(
    run: AnsweringRun,
    record: PendingQuestion,
  ): Promise<PendingQuestion> {
    const { question, testRun, provenSetup } = record;
    if (question.kind !== 'test_setup' || !testRun || !provenSetup) {
      return record;
    }

    const proposal = await this.propose(
      run.mcpSessionContext(),
      question,
      provenSetup,
      testRun,
    ).then(
      (proposalId) => ({ proposalId }),
      (error: unknown) => {
        const proposalError = error instanceof Error ? error.message : String(error);
        this.logger.error('test_setup.proposal_failed', {
          requestId: record.requestId,
          runId: this.runId,
          reason: proposalError,
        });
        return { proposalError };
      },
    );
    if ('proposalId' in proposal) {
      run.recordProposal(proposal.proposalId);
    }
    return this.dependencies.questions.update(record.requestId, (current) => {
      const next: PendingQuestion = { ...(current ?? record), ...proposal, cardClosed: false };
      if ('proposalId' in proposal) {
        delete next.proposalError;
      }
      return next;
    });
  }

  /**
   * Posts the card's latest state as a new message at the bottom of the conversation; earlier
   * copies are never edited. A failure is logged and left for the next delivery of the answer to
   * retry; it never holds back the agent.
   */
  private async showCard(
    scope: { organizationId: string; projectId: string; conversationId: string },
    record: PendingQuestion,
  ): Promise<void> {
    const { question } = record;
    if (question.kind !== 'test_setup') {
      return;
    }

    const answer = record.answer ? setupAnswer.parse(record.answer.answers) : undefined;
    try {
      const messageId = await this.postCard(
        scope,
        answer ? MessageStatus.Completed : MessageStatus.Open,
        {
          ...cardPayload(record.requestId, record.idempotencyToken, question),
          ...(answer ? { answer } : {}),
          ...(record.testRun ? { run: toCardRun(record.testRun) } : {}),
          ...(record.proposalId ? { proposalId: record.proposalId } : {}),
          ...(record.proposalError ? { proposalError: record.proposalError } : {}),
        },
      );
      // cardClosed means the latest state has been posted.
      await this.dependencies.questions.update(record.requestId, (current) => ({
        ...(current ?? record),
        messageId,
        cardClosed: true,
      }));
    } catch (error) {
      this.logger.error('local.question_card.close_failed', {
        requestId: record.requestId,
        runId: record.runId,
        messageId: record.messageId,
        error,
      });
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

  private async call(context: McpSessionContext, name: string, args: JsonObject) {
    const response = await this.dependencies.platform.forward(
      { jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: args } },
      context,
    );
    if ('error' in response) {
      throw new Error(response.error.message);
    }
    return response;
  }

  private async propose(
    context: McpSessionContext,
    question: PendingTestSetupQuestion,
    setup: { testingServiceId: string; description: string },
    testRun: NonNullable<PendingQuestion['testRun']>,
  ) {
    const guidance = await this.call(context, 'get_authoring_guidance', {});
    const { authoringRootProof } = z
      .object({
        structuredContent: z.object({ authoringRootProof: z.string() }),
      })
      .parse(guidance.result).structuredContent;
    const relationship = {
      op: 'relationship.create',
      ref: { refType: 'temporary', tempId: 'tested-by' },
      source: { refType: 'existing', id: question.testedService.id },
      sourceEntityType: 'SERVICE',
      target: { refType: 'existing', id: setup.testingServiceId },
      targetEntityType: 'SERVICE',
      edgeType: 'TESTED_BY',
      reasoning: setup.description,
    } satisfies WorkItemMetaRelationshipCreateOperation;
    const response = await this.call(context, 'edit_work_item', {
      targetEntityId: question.targetEntityId,
      authoringRootProof,
      eli5: describeProof(question, setup.testingServiceId, testRun),
      operations: [relationship],
    });
    const [proposalId] = readCreatedProposalIds('edit_work_item', {
      statusCode: 200,
      body: response,
    });
    if (!proposalId) {
      const rejected = z
        .object({
          structuredContent: z.object({ status: z.string() }).optional(),
          content: z.array(z.object({ text: z.string().optional() })).optional(),
        })
        .safeParse(response.result);
      const detail = rejected.data?.structuredContent?.status ?? rejected.data?.content?.[0]?.text;
      throw new Error(detail ?? 'The tested-by proposal was not returned.');
    }
    return proposalId;
  }
}

const toCardRun = ({
  outcome,
  testName,
  testingServiceId,
  command,
  detail,
}: NonNullable<PendingQuestion['testRun']>): RequirementTestSetupRun => ({
  outcome,
  testName,
  ...(testingServiceId ? { testingServiceId } : {}),
  ...(command ? { command } : {}),
  ...(detail ? { detail } : {}),
});

/** The proposal names the run that proved the setup. */
const describeProof = (
  { testedService, services }: PendingTestSetupQuestion,
  testingServiceId: string,
  { testName, command, outcome }: NonNullable<PendingQuestion['testRun']>,
) => {
  const testingName = services.find(({ id }) => id === testingServiceId)?.name ?? testingServiceId;
  const ran = command ? ` with \`${command}\`` : '';
  return `Record that ${testingName} tests ${testedService.name}. Proven by running the Test “${testName}”${ran}: it ${outcome === 'PASSED' ? 'passed' : 'failed'}.`;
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
