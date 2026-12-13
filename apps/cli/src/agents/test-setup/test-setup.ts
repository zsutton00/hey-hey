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

type SetupAnswer = z.infer<typeof setupAnswer>;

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

interface PendingSetup {
  payload: RequirementTestSetupPayload;
  resolve: (accepted: AcceptedSetup | undefined) => void;
}

interface AcceptedSetup {
  runId: string;
  idempotencyToken: string;
  answer: SetupAnswer;
  confirm?: () => Promise<void>;
}

/** The person's answer to the setup card, as the caller's callback sees it. */
export interface TestSetupAnswered {
  choice: SetupAnswer['choice'];
  testedService: RequirementTestSetupService;
  /** The Service the person chose to hold the tests, for an existing-Service answer. */
  testingService?: RequirementTestSetupService;
  /** The proposal recording that choice, when it was created. */
  proposalId?: string;
}

export const offerTestSetupTool = (
  targetOf: (run: Run) => string | null,
  /** Runs before the agent sees any answer to the setup card. */
  onAnswer?: (run: Run, answered: TestSetupAnswered) => Promise<void>,
): PassThroughSubmissionToolDeclaration => ({
  kind: 'pass_through',
  name: 'offer_requirement_test_setup',
  description:
    'Optionally ask where tests for a named project Service live when it has no recorded testing Service. Pass its Service ID. Waits for the person’s choice in this conversation. Choosing an existing Service creates a proposal for review. Continue your current work after any choice.',
  inputSchema: z.toJSONSchema(toolInput),
  maxDurationMs: 60 * 60 * 1000,
  async execute({ run, args }) {
    if (!run) {
      throw new Error('Test setup requires an active Run.');
    }
    const { serviceId } = toolInput.parse(args);
    const targetId = targetOf(run);
    if (!targetId) {
      throw new Error('Test setup requires a proposal target in this session.');
    }
    const result = await run.offerRequirementTestSetup(serviceId, targetId);
    if ('choice' in result && result.choice && onAnswer) {
      await onAnswer(run, {
        choice: result.choice,
        testedService: result.testedService,
        ...(result.testingService ? { testingService: result.testingService } : {}),
        ...(result.proposalId ? { proposalId: result.proposalId } : {}),
      });
    }
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  },
});

export interface RequirementTestSetupDependencies {
  services: Pick<ApiClientSet['services'], 'listServices'>;
  platform: PlatformMcpForwarder;
  /** Shared across Run instances so an idle eviction cannot lose a pending confirmation. */
  confirmations: Map<string, AcceptedSetup>;
}

export class RequirementTestSetup {
  private pending: PendingSetup | undefined;

  constructor(
    private readonly dependencies: RequirementTestSetupDependencies,
    private readonly poster: Pick<
      MessagePoster,
      'createOutOfBand' | 'complete' | 'completeConfirmed'
    >,
    private readonly logger: ServerLogger,
    private readonly runId: string,
  ) {}

  accept(input: { requestId: string; idempotencyToken: string; answers: Record<string, string> }) {
    const { requestId, idempotencyToken } = input;
    const accepted = this.dependencies.confirmations.get(requestId);
    if (accepted?.runId === this.runId) {
      if (accepted.idempotencyToken !== idempotencyToken) {
        return { outcome: 'stale', reason: 'test_setup_token_mismatch' } as const;
      }
      void this.confirmAnswer(requestId, accepted);
      return { outcome: 'duplicate' } as const;
    }

    const pending = this.pending;
    if (pending?.payload.requestId !== requestId) {
      return { outcome: 'stale', reason: 'test_setup_request_not_pending' } as const;
    }
    if (pending.payload.idempotencyToken !== idempotencyToken) {
      return { outcome: 'stale', reason: 'test_setup_token_mismatch' } as const;
    }
    const answer = setupAnswer.safeParse(input.answers);
    if (
      !answer.success ||
      (answer.data.choice === RequirementTestSetupChoice.Existing &&
        !pending.payload.services.some(({ id }) => id === input.answers['testingServiceId']))
    ) {
      return { outcome: 'failed', reason: 'invalid_test_setup_answer' } as const;
    }

    const confirmation = { runId: this.runId, idempotencyToken, answer: answer.data };
    this.dependencies.confirmations.set(requestId, confirmation);
    this.pending = undefined;
    pending.resolve(confirmation);
    return { outcome: 'delivered' } as const;
  }

  async offer(
    run: Pick<
      Run,
      | 'providerSessionId'
      | 'provider'
      | 'organizationId'
      | 'projectId'
      | 'conversationId'
      | 'observeProviderPhase'
    > & {
      activeTurn: Pick<
        NonNullable<Run['activeTurn']>,
        'abortSignal' | 'recordCreatedProposal'
      > | null;
    },
    serviceId: string,
    targetEntityId: string,
    context: McpSessionContext,
  ) {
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
    if (this.pending) {
      throw new Error('This conversation already has a test setup question awaiting an answer.');
    }

    const requestId = TEST_SETUP_REQUEST_PREFIX + randomUUID();
    const payload: RequirementTestSetupPayload = {
      testedService,
      services,
      requestId,
      agentType: run.provider,
      sessionId,
      idempotencyToken: randomUUID(),
    };
    let resolve!: PendingSetup['resolve'];
    const promise = new Promise<AcceptedSetup | undefined>((settle) => {
      resolve = settle;
    });
    const pending = { payload, resolve };
    this.pending = pending;
    const abort = () => resolve(undefined);
    signal.addEventListener('abort', abort, { once: true });
    const systemData = (value: RequirementTestSetupPayload) => ({
      type: SystemMessageDataTypeEnum.Questions,
      response: `Where do tests for ${testedService.name} live?`,
      ragEnabled: false,
      detectedIntent: 'requirement_test_setup',
      intentConfidence: 1,
      triggerNotification: true,
      uiElements: [
        {
          id: requestId,
          type: ExtendedUIFieldType.RequirementTestSetup,
          label: 'Test setup',
          payload: value,
        },
      ],
    });

    try {
      const messageId = await this.poster.createOutOfBand({
        organizationId,
        projectId,
        conversationId,
        dto: {
          type: MessageType.System,
          status: MessageStatus.Open,
          projectId: toOpenApiProjectId(projectId),
          data: systemData(payload),
        },
        stamp: null,
      });
      if (this.pending === pending && !signal.aborted) {
        run.observeProviderPhase('awaiting_approval');
      }
      const accepted = await promise;
      const answer = accepted?.answer;
      let proposalId: string | undefined;
      let proposalError: string | undefined;
      if (answer?.choice === RequirementTestSetupChoice.Existing && !signal.aborted) {
        try {
          proposalId = await this.propose(context, targetEntityId, serviceId, answer, signal);
          turn.recordCreatedProposal(proposalId);
        } catch (error) {
          proposalError = error instanceof Error ? error.message : String(error);
          this.logger.error('test_setup.proposal_failed', { requestId, reason: proposalError });
        }
      }
      const testingService =
        answer?.choice === RequirementTestSetupChoice.Existing
          ? services.find(({ id }) => id === answer.testingServiceId)
          : undefined;
      const setupGuide =
        answer?.choice === RequirementTestSetupChoice.NeedsSetup
          ? buildTestSetupGuide(testedService.name)
          : undefined;
      const update = {
        status: MessageStatus.Completed,
        data: systemData({
          ...payload,
          ...(answer ? { answer } : {}),
          ...(proposalId ? { proposalId } : {}),
          ...(setupGuide ? { setupGuide } : {}),
        }),
      };
      if (accepted) {
        accepted.confirm = () =>
          this.poster.completeConfirmed(organizationId, projectId, messageId, update);
        void this.confirmAnswer(requestId, accepted);
      } else {
        await this.poster.complete(organizationId, projectId, messageId, update, null);
      }
      signal.throwIfAborted();
      return {
        ...answer,
        testedService,
        ...(testingService ? { testingService } : {}),
        proposalId,
        proposalError,
        ...(setupGuide ? { setupGuide, nextStep: NEEDS_SETUP_NEXT_STEP } : {}),
      };
    } finally {
      signal.removeEventListener('abort', abort);
      if (this.pending === pending) {
        this.pending = undefined;
      }
    }
  }

  private async confirmAnswer(requestId: string, accepted: AcceptedSetup): Promise<void> {
    const confirm = accepted.confirm;
    if (!confirm) {
      return;
    }

    delete accepted.confirm;
    try {
      await confirm();
      this.dependencies.confirmations.delete(requestId);
    } catch (error) {
      accepted.confirm = confirm;
      this.logger.error('test_setup.message_completion_failed', {
        requestId,
        runId: this.runId,
        error,
      });
    }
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
    targetEntityId: string,
    serviceId: string,
    answer: z.infer<typeof existingAnswer>,
    signal: AbortSignal,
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
      source: { refType: 'existing', id: serviceId },
      sourceEntityType: 'SERVICE',
      target: { refType: 'existing', id: answer.testingServiceId },
      targetEntityType: 'SERVICE',
      edgeType: 'TESTED_BY',
      reasoning: answer.description,
    } satisfies WorkItemMetaRelationshipCreateOperation;
    signal.throwIfAborted();
    const response = await this.call(context, 'edit_work_item', {
      targetEntityId,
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
