import { randomUUID } from 'node:crypto';
import {
  ExtendedUIFieldType,
  RequirementTestSetupChoice,
  type RequirementTestSetupGuide,
  type RequirementTestSetupPayload,
  type RequirementTestSetupService,
  type WorkItemMetaRelationshipCreateOperation,
} from '@hey-hey/contracts/api/models';
import { z } from 'zod/v4';
import type { Run } from '../../run/run';
import type { MessagePoster } from '../../run/message-poster';
import {
  closeQuestionCard,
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

/**
 * The fixed explanation shown on the setup card after "Tests still need setting up".
 * The agent receives the same text, so the card and the conversation never drift.
 */
export const buildTestSetupGuide = (testedServiceName: string): RequirementTestSetupGuide => ({
  heading: 'Setting up tests',
  intro:
    "Tests are plain-language checks that run with your project's own test runner. Hey Hey needs to know which Service holds those tests.",
  steps: [
    'Pick the Service where tests will live. It can be an existing Service or a new one.',
    'Set up a test runner there that can open the app and sign in.',
    `Record that this Service tests ${testedServiceName}.`,
    'Run the Test again.',
  ],
  note: 'Nothing has been recorded yet.',
});

const NEEDS_SETUP_NEXT_STEP =
  'The person can already see these steps on the setup card, so do not repeat them. Offer to help with them, starting with where the tests should live. If they decline, leave it there and carry on with your work.';

/** What the agent is told when the card is shown. */
const CARD_SHOWN =
  'The question is shown to the person. Do not wait for it: their answer, whenever they give it, arrives as a later message.';

export const offerTestSetupTool = (
  targetOf: (run: Run) => string | null | Promise<string | null>,
  /** Runs before the card is shown, so its effect holds whether or not the person answers. */
  onOffered?: (run: Run, testedService: RequirementTestSetupService) => Promise<void>,
): PassThroughSubmissionToolDeclaration => ({
  kind: 'pass_through',
  name: 'offer_requirement_test_setup',
  description:
    'Optionally ask where tests for a named project Service live when it has no recorded testing Service. Pass its Service ID. Shows the question and returns at once; the person’s answer arrives as a later message. Choosing an existing Service creates a proposal for review.',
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
    const { testedService } = await run.offerRequirementTestSetup(
      serviceId,
      targetId,
      onOffered ? (service) => onOffered(run, service) : undefined,
    );
    return {
      content: [{ type: 'text', text: JSON.stringify({ testedService, next: CARD_SHOWN }) }],
    };
  },
});

export interface RequirementTestSetupDependencies {
  services: Pick<ApiClientSet['services'], 'listServices'>;
  platform: PlatformMcpForwarder;
  /** Shown cards waiting for an answer, kept across CLI restarts. */
  questions: PendingQuestionStore;
}

/** The Run a setup card answer is applied to. */
type AnsweringRun = Pick<
  Run,
  'organizationId' | 'projectId' | 'mcpSessionContext' | 'recordProposal' | 'admitQuestionAnswer'
>;

/** Answers being applied, so a repeated delivery waits instead of applying them twice. */
const applying = new Map<string, Promise<void>>();

export class RequirementTestSetup {
  constructor(
    private readonly dependencies: RequirementTestSetupDependencies,
    private readonly poster: Pick<MessagePoster, 'createOutOfBand' | 'completeConfirmed'>,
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
    onOffered?: (testedService: RequirementTestSetupService) => Promise<void>,
  ): Promise<{ testedService: RequirementTestSetupService }> {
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
    await onOffered?.(testedService);
    signal.throwIfAborted();

    const question: PendingTestSetupQuestion = {
      kind: 'test_setup',
      targetEntityId,
      testedService,
      services,
      sessionId,
      agentType: run.provider,
    };
    const requestId = TEST_SETUP_REQUEST_PREFIX + randomUUID();
    const idempotencyToken = randomUUID();
    const messageId = await this.poster.createOutOfBand({
      organizationId,
      projectId,
      conversationId,
      dto: {
        type: MessageType.System,
        status: MessageStatus.Open,
        projectId: toOpenApiProjectId(projectId),
        data: cardData(cardPayload(requestId, idempotencyToken, question)),
      },
      stamp: null,
    });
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
    return { testedService };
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

    const answer = { answers: input.answers, answeredAt: new Date().toISOString() };
    const answered = await this.dependencies.questions.update(requestId, (current) =>
      current?.answer ? current : { ...(current ?? saved), answer },
    );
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
    const { questions } = this.dependencies;
    let record = initial;
    const { question } = record;
    const answer = setupAnswer.parse(record.answer?.answers);
    if (question.kind !== 'test_setup') {
      return;
    }

    if (
      answer.choice === RequirementTestSetupChoice.Existing &&
      !record.proposalId &&
      !record.proposalError
    ) {
      const proposal = await this.propose(run.mcpSessionContext(), question, answer).then(
        (proposalId) => ({ proposalId }),
        (error: unknown) => {
          const proposalError = error instanceof Error ? error.message : String(error);
          this.logger.error('test_setup.proposal_failed', {
            requestId: record.requestId,
            reason: proposalError,
          });
          return { proposalError };
        },
      );
      if ('proposalId' in proposal) {
        run.recordProposal(proposal.proposalId);
      }
      record = await questions.update(record.requestId, (current) => ({
        ...(current ?? record),
        ...proposal,
      }));
    }

    const testingService =
      answer.choice === RequirementTestSetupChoice.Existing
        ? question.services.find(({ id }) => id === answer.testingServiceId)
        : undefined;
    const setupGuide =
      answer.choice === RequirementTestSetupChoice.NeedsSetup
        ? buildTestSetupGuide(question.testedService.name)
        : undefined;

    await closeQuestionCard(
      { questions, poster: this.poster, logger: this.logger },
      run,
      record,
      cardData({
        ...cardPayload(record.requestId, record.idempotencyToken, question),
        answer,
        ...(record.proposalId ? { proposalId: record.proposalId } : {}),
        ...(setupGuide ? { setupGuide } : {}),
      }),
    );

    const result = {
      ...answer,
      testedService: question.testedService,
      ...(testingService ? { testingService } : {}),
      ...(record.proposalId ? { proposalId: record.proposalId } : {}),
      ...(record.proposalError ? { proposalError: record.proposalError } : {}),
      ...(setupGuide ? { setupGuide, nextStep: NEEDS_SETUP_NEXT_STEP } : {}),
    };
    await run.admitQuestionAnswer({
      requestId: record.requestId,
      userId,
      userMessage: `I answered your test setup question about ${question.testedService.name}:\n\n${JSON.stringify(result)}`,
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
    answer: z.infer<typeof existingAnswer>,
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
      target: { refType: 'existing', id: answer.testingServiceId },
      targetEntityType: 'SERVICE',
      edgeType: 'TESTED_BY',
      reasoning: answer.description,
    } satisfies WorkItemMetaRelationshipCreateOperation;
    const response = await this.call(context, 'edit_work_item', {
      targetEntityId: question.targetEntityId,
      authoringRootProof,
      eli5: 'Record which Service owns the tests and how they run.',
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

const cardPayload = (
  requestId: string,
  idempotencyToken: string,
  { testedService, services, sessionId, agentType }: PendingTestSetupQuestion,
): RequirementTestSetupPayload => ({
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
