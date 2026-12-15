import { AxiosHeaders } from 'axios';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createTestOAuthClient } from '../../auth/oauth-client.test-support';
import { makeTestTurn } from '../../run/handlers/__test-utils';
import { MessagePoster } from '../../run/message-poster';
import { PendingQuestionStore } from '../../run/pending-question-store';
import { RunRegistry } from '../../run/run-registry';
import type { MessagePosterApiClient } from '../../run/types';
import {
  createTestMonitorProjectContext,
  createTestRepoMappingStore,
  createTestRunEventPublisher,
  createTestRunOwnership,
  createTestRunStore,
  createTestRunnerPicker,
  createTestSession,
  createTestSessionRunnerFacade,
} from '../../run/run.test-support';
import { NOOP_LOGGER } from '../../server/logger';
import { RunReadRestoreCoordinator } from '../../server/restore-persisted-runs';
import { RunLifecycleEvents } from '../../server/run-lifecycle-events';
import { QuestionAnswerControlDispatcher } from '../../server/trigger-verification/question-answer-control-dispatcher';
import { PlatformMcpForwarder } from '../platform-mcp-proxy/forwarder';
import type { JsonRpcRequest } from '../platform-mcp-proxy/session';
import type { RequirementTestSetupPayload } from '@hey-hey/contracts/api/models';

const billingId = '32a9849a-9cfd-4a91-a0e4-9dfb6910dea1';
const browserTestsId = '7c1cbbf6-7234-4573-a0af-544ba14b403a';
const proposalId = '8d9cd25f-b667-4ca9-996d-83b611133822';
const projectId = '01864cf4-e49a-4dd7-a618-4ac2e16af638';
const testId = 'b26fa546-dcb7-46b3-a549-f85418c85b6c';
const organizationId = '0c178769-4dcf-4870-867c-401a3fc81e00';
const conversationId = '9095d2db-fa25-4d18-b6d0-6cef573e010f';

/** A CLI process: its own registry, poster and platform connection over shared disk state. */
function startCli({
  largeProject = false,
  questionsDirectory = mkdtempSync(join(tmpdir(), 'pending-questions-')),
} = {}) {
  const broadcaster = createTestRunEventPublisher();
  const updateMessage = vi
    .fn<MessagePosterApiClient['updateMessage']>()
    .mockResolvedValue(undefined);
  const poster = new MessagePoster({
    apiClient: {
      postMessage: async () => ({ data: { data: { id: 'setup-message' } } }),
      updateMessage,
    },
    logger: NOOP_LOGGER,
    dataDir: tmpdir(),
  });
  vi.spyOn(poster, 'createOutOfBand');
  const requests: JsonRpcRequest[] = [];
  const platform = new PlatformMcpForwarder({
    oauthClient: createTestOAuthClient(),
    endpointUrl: 'https://platform.example/mcp',
    logger: NOOP_LOGGER,
    fetchImpl: async (_url, init) => {
      const request: JsonRpcRequest = JSON.parse(String(init?.body));
      requests.push(request);
      const content =
        request.params?.['name'] === 'get_authoring_guidance'
          ? { authoringRootProof: 'returned-proof' }
          : { status: 'proposed', proposalId };
      return Response.json({
        id: request.id,
        jsonrpc: '2.0',
        result: { structuredContent: content },
      });
    },
  });
  const service = (id: string, name: string) => ({
    id,
    name,
    organizationId,
    projectId,
    status: 'ACTIVE' as const,
    createdAt: '2025-04-01T00:00:00.000Z',
    updatedAt: '2025-04-01T00:00:00.000Z',
  });
  const additionalServices = Array.from({ length: 50 }, (_, index) =>
    service(`0c178769-4dcf-4870-867c-${String(index).padStart(12, '0')}`, `Service ${index}`),
  );
  const ownership = createTestRunOwnership();
  const runStore = createTestRunStore();
  const registry = new RunRegistry({
    runCollaborators: {
      ...ownership,
      runStore,
      repoStore: createTestRepoMappingStore(),
      runnerPicker: createTestRunnerPicker(),
      handlerDeps: {} as never,
      broadcaster,
      poster,
      logger: NOOP_LOGGER,
      requirementTestSetup: {
        questions: new PendingQuestionStore(() => questionsDirectory),
        platform,
        services: {
          listServices: async (_scope, options) => ({
            data: {
              success: true,
              message: 'Services listed.',
              statusCode: 200,
              timestamp: '2025-04-01T00:00:00.000Z',
              data:
                largeProject && options?.params.page === 1
                  ? additionalServices
                  : [service(billingId, 'Billing API'), service(browserTestsId, 'Browser tests')],
            },
            status: 200,
            statusText: 'OK',
            headers: {},
            config: { headers: new AxiosHeaders() },
          }),
        },
      },
    },
    submissionToolRegistry: ownership.submissionToolRegistry,
    sessionRunnerFacade: createTestSessionRunnerFacade(),
    monitorProjectContext: createTestMonitorProjectContext(),
    runLifecycleEvents: new RunLifecycleEvents(),
  });
  const runId = 'test-run-id';
  const session = createTestSession();
  const runArgs = {
    runId,
    organizationId,
    projectId,
    conversationId,
    provider: 'codex',
    session: {
      ...session,
      provider: 'codex',
      provider_session_id: 'provider-session',
      conversationId,
      contextMetadata: { ...session.contextMetadata, organizationId, projectId },
    },
  } satisfies Parameters<RunRegistry['create']>[0];
  const run = registry.create(runArgs);
  const answer =
    (input: { requestId: string; idempotencyToken: string }) => (answers: Record<string, string>) =>
      registry.submitQuestionAnswer(runId, { ...input, answers, userId: 'user-1' });
  /** The agent's next turns, admitted through the durable follow-up queue. */
  const admittedTurns = () => vi.mocked(ownership.runFollowUpAdmission.admit).mock.calls;
  return {
    run,
    poster,
    registry,
    runStore,
    requests,
    updateMessage,
    answer,
    admittedTurns,
    questionsDirectory,
  };
}

/** Starts a CLI and has its agent show the setup card for Billing API. */
async function showSetupCard(options: { largeProject?: boolean } = {}) {
  const cli = startCli(options);
  const turn = makeTestTurn();
  cli.run.setActiveTurn(turn);
  const result = await cli.run.offerRequirementTestSetup(billingId, testId);
  const [post] = vi.mocked(cli.poster.createOutOfBand).mock.calls[0]!;
  expect(post.conversationId).toBe(conversationId);
  // The schema discriminates this payload by its UI element type.
  const field = post.dto.data?.uiElements?.[0];
  expect(field?.type).toBe('requirement_test_setup');
  const payload = field?.payload as RequirementTestSetupPayload;
  expect(payload.sessionId).toBe(cli.run.providerSessionId);
  return { ...cli, turn, result, payload, answer: cli.answer(payload) };
}

/** The message that starts the agent's next turn, with the answer's JSON parsed. */
const answerTurn = (call: unknown) => {
  const { stableKey, payload } = call as {
    stableKey: string;
    payload: { agentInput: { userMessage: string } };
  };
  const message = payload.agentInput.userMessage;
  return { stableKey, message, result: JSON.parse(message.slice(message.indexOf('{'))) };
};

const cardUpdate = (updateMessage: ReturnType<typeof startCli>['updateMessage'], index = 0) =>
  updateMessage.mock.calls[index]![0];

describe('requirement test setup', () => {
  it('shows the card and returns without waiting for an answer', async () => {
    const { result, updateMessage, admittedTurns, requests } = await showSetupCard();

    expect(result.testedService).toMatchObject({ id: billingId, name: 'Billing API' });
    expect(updateMessage).not.toHaveBeenCalled();
    expect(admittedTurns()).toEqual([]);
    expect(requests).toEqual([]);
  });

  it.each([billingId, browserTestsId])(
    'proposes the chosen tester %s, closes the card and starts the next turn once',
    async (testingServiceId) => {
      const { answer, requests, updateMessage, admittedTurns, payload } = await showSetupCard();
      const answers = { choice: 'existing', testingServiceId, description: 'Run the checks.' };

      expect(await answer(answers)).toEqual({ outcome: 'delivered' });
      expect(await answer(answers)).toEqual({ outcome: 'duplicate' });
      await vi.waitFor(() => expect(admittedTurns().length).toBeGreaterThan(0));

      expect(requests.map(({ params }) => params?.['name'])).toEqual([
        'get_authoring_guidance',
        'edit_work_item',
      ]);
      expect(requests[1]?.params?.['arguments']).toMatchObject({
        targetEntityId: testId,
        authoringRootProof: 'returned-proof',
        operations: [
          {
            op: 'relationship.create',
            edgeType: 'TESTED_BY',
            source: { refType: 'existing', id: billingId },
            sourceEntityType: 'SERVICE',
            target: { refType: 'existing', id: testingServiceId },
            targetEntityType: 'SERVICE',
            reasoning: answers.description,
          },
        ],
      });
      expect(updateMessage).toHaveBeenCalledOnce();
      expect(cardUpdate(updateMessage)).toMatchObject({
        id: 'setup-message',
        updateMessageDto: {
          status: 'completed',
          data: { uiElements: [{ payload: { answer: answers, proposalId } }] },
        },
      });
      const turns = admittedTurns().map(([call]) => answerTurn(call));
      expect(new Set(turns.map(({ stableKey }) => stableKey)).size).toBe(1);
      expect(turns[0]!.stableKey).toContain(payload.requestId);
      expect(turns[0]!.result).toMatchObject({
        ...answers,
        testedService: { id: billingId },
        testingService: { id: testingServiceId },
        proposalId,
      });
    },
  );

  it('accepts an answer given after the CLI restarts', async () => {
    const before = await showSetupCard();
    before.run.setActiveTurn(null);
    expect(before.registry.claimAndEvict(before.run)).toBe(true);

    // A new CLI process reads the shown card from disk.
    const after = startCli({ questionsDirectory: before.questionsDirectory });
    const answer = after.answer(before.payload);
    expect(await answer({ choice: 'skipped' })).toEqual({ outcome: 'delivered' });
    await vi.waitFor(() => expect(after.admittedTurns()).toHaveLength(1));

    expect(cardUpdate(after.updateMessage)).toMatchObject({
      id: 'setup-message',
      updateMessageDto: {
        status: 'completed',
        data: { uiElements: [{ payload: { answer: { choice: 'skipped' } } }] },
      },
    });
    expect(answerTurn(after.admittedTurns()[0]![0]).result).toMatchObject({ choice: 'skipped' });
    expect(
      await answer({ choice: 'existing', testingServiceId: billingId, description: 'Late.' }),
    ).toEqual({ outcome: 'duplicate' });
    expect(after.requests).toEqual([]);
  });

  it('finishes closing the card on a repeated delivery after the update failed', async () => {
    const { answer, updateMessage, admittedTurns, requests } = await showSetupCard();
    updateMessage.mockRejectedValueOnce(new Error('Message update unavailable'));
    const answers = { choice: 'existing', testingServiceId: billingId, description: 'Checks.' };

    // The agent's next turn does not wait for the card.
    expect(await answer(answers)).toEqual({ outcome: 'delivered' });
    await vi.waitFor(() => expect(admittedTurns()).toHaveLength(1));
    expect(updateMessage).toHaveBeenCalledOnce();

    expect(await answer({ choice: 'needs_setup' })).toEqual({ outcome: 'duplicate' });
    await vi.waitFor(() => expect(updateMessage).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(admittedTurns()).toHaveLength(2));

    // The repeat re-sends the same turn key, so the queue still starts only one turn.
    const keys = admittedTurns().map(([call]) => answerTurn(call).stableKey);
    expect(new Set(keys).size).toBe(1);
    expect(cardUpdate(updateMessage, 1)).toMatchObject({
      updateMessageDto: { data: { uiElements: [{ payload: { answer: answers, proposalId } }] } },
    });
    expect(requests.filter(({ params }) => params?.['name'] === 'edit_work_item')).toHaveLength(1);
  });

  it('delivers an answer through the signed control', async () => {
    const { payload, run, registry, runStore, admittedTurns } = await showSetupCard();
    vi.spyOn(runStore, 'lookupByConversationId').mockImplementation((id) =>
      id === conversationId ? run.runId : null,
    );
    const dispatcher = new QuestionAnswerControlDispatcher(
      runStore,
      registry,
      new RunReadRestoreCoordinator({ runStore, runRegistry: registry, logger: NOOP_LOGGER }),
      NOOP_LOGGER,
    );
    const room = new EventEmitter();
    room.on('trigger.control', dispatcher.dispatch.bind(dispatcher));
    const input = {
      conversationId,
      requestId: payload.requestId,
      sessionId: payload.sessionId,
      agentType: payload.agentType,
      idempotencyToken: payload.idempotencyToken,
      answers: { choice: 'skipped' },
      userId: 'user-1',
    };

    room.emit('trigger.control', { ...input, nonce: 'first-delivery' });
    room.emit('trigger.control', { ...input, nonce: 'replay' });
    await vi.waitFor(() => expect(admittedTurns().length).toBeGreaterThan(0));

    const keys = admittedTurns().map(([call]) => answerTurn(call).stableKey);
    expect(new Set(keys).size).toBe(1);
  });

  it('offers Services from later pages in a large project', async () => {
    const { answer, admittedTurns } = await showSetupCard({ largeProject: true });
    expect(
      await answer({
        choice: 'existing',
        testingServiceId: browserTestsId,
        description: 'Run the browser tests.',
      }),
    ).toEqual({ outcome: 'delivered' });
    await vi.waitFor(() => expect(admittedTurns()).toHaveLength(1));
    expect(answerTurn(admittedTurns()[0]![0]).result).toMatchObject({
      testingServiceId: browserTestsId,
      proposalId,
    });
  });

  it('passes on a skip without a setup guide or a proposal', async () => {
    const { answer, requests, updateMessage, admittedTurns } = await showSetupCard();
    expect(await answer({ choice: 'skipped' })).toEqual({ outcome: 'delivered' });
    await vi.waitFor(() => expect(admittedTurns()).toHaveLength(1));

    const { result } = answerTurn(admittedTurns()[0]![0]);
    expect(result).toMatchObject({ choice: 'skipped' });
    expect(result).not.toHaveProperty('setupGuide');
    expect(result).not.toHaveProperty('nextStep');
    expect(JSON.stringify(cardUpdate(updateMessage))).not.toContain('setupGuide');
    expect(requests).toEqual([]);
  });

  it('gives the person and the agent the same setup guide when tests need setting up', async () => {
    const { answer, requests, updateMessage, admittedTurns } = await showSetupCard();
    expect(await answer({ choice: 'needs_setup' })).toEqual({ outcome: 'delivered' });
    await vi.waitFor(() => expect(admittedTurns()).toHaveLength(1));

    const { result } = answerTurn(admittedTurns()[0]![0]);
    expect(result).toMatchObject({ choice: 'needs_setup', nextStep: expect.any(String) });
    expect(result).not.toHaveProperty('proposalId');
    const guide = result.setupGuide;
    expect(guide.steps).toHaveLength(4);
    expect(guide.steps[2]).toContain('Billing API');
    expect(cardUpdate(updateMessage)).toMatchObject({
      updateMessageDto: {
        status: 'completed',
        data: {
          uiElements: [{ payload: { answer: { choice: 'needs_setup' }, setupGuide: guide } }],
        },
      },
    });
    expect(requests).toEqual([]);
  });

  it('rejects a tester outside the choices and accepts a subsequent skip', async () => {
    const { answer, requests, admittedTurns } = await showSetupCard();
    expect(
      await answer({ choice: 'existing', testingServiceId: testId, description: 'Run checks.' }),
    ).toMatchObject({ outcome: 'failed' });
    expect(await answer({ choice: 'skipped' })).toEqual({ outcome: 'delivered' });
    await vi.waitFor(() => expect(admittedTurns()).toHaveLength(1));
    expect(requests).toEqual([]);
  });

  it('rejects an answer with the wrong token', async () => {
    const { payload, registry, run } = await showSetupCard();
    expect(
      await registry.submitQuestionAnswer(run.runId, {
        requestId: payload.requestId,
        idempotencyToken: 'wrong-token',
        answers: { choice: 'skipped' },
        userId: 'user-1',
      }),
    ).toMatchObject({ outcome: 'stale' });
  });
});
