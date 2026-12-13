import { AxiosHeaders } from 'axios';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { createTestOAuthClient } from '../../auth/oauth-client.test-support';
import { makeTestTurn } from '../../run/handlers/__test-utils';
import { MessagePoster } from '../../run/message-poster';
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

function startSetup({ largeProject = false } = {}) {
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
  const completeConfirmed = vi.spyOn(poster, 'completeConfirmed');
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
        confirmations: new Map(),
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
  const turn = makeTestTurn();
  const recordCreatedProposal = vi.spyOn(turn, 'recordCreatedProposal');
  run.setActiveTurn(turn);
  const result = run.offerRequirementTestSetup(billingId, testId);

  const waitForPrompt = async () => {
    await vi.waitFor(() =>
      expect(broadcaster.emitAgentSessionCurrentStateObservation).toHaveBeenLastCalledWith(
        expect.objectContaining({ currentState: 'AWAITING_APPROVAL' }),
      ),
    );
    const [post] = vi.mocked(poster.createOutOfBand).mock.calls[0]!;
    expect(post.conversationId).toBe(conversationId);
    // The schema discriminates this payload by its UI element type.
    const field = post.dto.data?.uiElements?.[0];
    expect(field?.type).toBe('requirement_test_setup');
    const payload = field?.payload as RequirementTestSetupPayload;
    expect(payload.sessionId).toBe(run.providerSessionId);
    const answer = (answers: Record<string, string>) =>
      registry.submitQuestionAnswer(runId, {
        requestId: payload.requestId,
        idempotencyToken: payload.idempotencyToken,
        answers,
      });
    return { answer, payload };
  };
  return {
    waitForPrompt,
    result,
    requests,
    recordCreatedProposal,
    updateMessage,
    completeConfirmed,
    broadcaster,
    run,
    registry,
    runStore,
    restoreRun: () => registry.create(runArgs),
  };
}

describe('requirement test setup', () => {
  it.each([billingId, browserTestsId])(
    'proposes the chosen tester %s through edit_work_item',
    async (testingServiceId) => {
      const { waitForPrompt, result, requests, recordCreatedProposal, updateMessage, broadcaster } =
        startSetup();
      const answers = {
        choice: 'existing',
        testingServiceId,
        description: 'Run the billing checks.',
      };
      const { answer } = await waitForPrompt();
      expect(answer(answers)).toEqual({ outcome: 'delivered' });
      expect(answer(answers)).toEqual({ outcome: 'duplicate' });
      expect(broadcaster.emitAgentSessionCurrentStateObservation).toHaveBeenLastCalledWith(
        expect.objectContaining({ currentState: 'THINKING' }),
      );
      expect(await result).toMatchObject({ ...answers, proposalId });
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
      expect(recordCreatedProposal).toHaveBeenCalledExactlyOnceWith(proposalId);
      expect(updateMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'setup-message',
          updateMessageDto: expect.objectContaining({
            status: 'completed',
            data: expect.objectContaining({
              uiElements: [
                expect.objectContaining({
                  payload: expect.objectContaining({ answer: answers, proposalId }),
                }),
              ],
            }),
          }),
        }),
      );
    },
  );

  it.each([
    [
      { choice: 'existing', testingServiceId: browserTestsId, description: 'Run browser checks.' },
      1,
    ],
    [{ choice: 'skipped' }, 0],
  ] as const)(
    'retries %j in the same Run after the selected socket disconnects',
    async (answers, proposalCount) => {
      const {
        waitForPrompt,
        result,
        requests,
        updateMessage,
        broadcaster,
        run,
        registry,
        runStore,
      } = startSetup();
      const { payload } = await waitForPrompt();
      vi.spyOn(runStore, 'lookupByConversationId').mockImplementation((id) =>
        id === conversationId ? run.runId : null,
      );
      const restore = new RunReadRestoreCoordinator({
        runStore,
        runRegistry: registry,
        logger: NOOP_LOGGER,
      });
      const dispatcher = new QuestionAnswerControlDispatcher(
        runStore,
        registry,
        restore,
        NOOP_LOGGER,
      );
      const room = new EventEmitter();
      const receive = dispatcher.dispatch.bind(dispatcher);
      room.on('trigger.control', receive);
      const selectedRoom = room;
      const input = {
        conversationId,
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        agentType: payload.agentType,
        idempotencyToken: payload.idempotencyToken,
        answers,
        userId: 'user-1',
      };

      // The server has already selected the recipient when its socket leaves the room.
      room.off('trigger.control', receive);
      selectedRoom.emit('trigger.control', { ...input, nonce: 'first-delivery' });
      expect(updateMessage).not.toHaveBeenCalled();
      expect(requests).toEqual([]);
      expect(broadcaster.emitAgentSessionCurrentStateObservation).toHaveBeenLastCalledWith(
        expect.objectContaining({ currentState: 'AWAITING_APPROVAL' }),
      );

      room.on('trigger.control', receive);
      selectedRoom.emit('trigger.control', { ...input, nonce: 'retry' });
      selectedRoom.emit('trigger.control', { ...input, nonce: 'replay' });
      expect(await result).toMatchObject(answers);
      expect(registry.get(run.runId)).toBe(run);
      expect(run.providerSessionId).toBe(payload.sessionId);
      expect(broadcaster.emitAgentSessionCurrentStateObservation).toHaveBeenLastCalledWith(
        expect.objectContaining({ currentState: 'THINKING' }),
      );
      expect(requests.filter(({ params }) => params?.['name'] === 'edit_work_item')).toHaveLength(
        proposalCount,
      );
      expect(updateMessage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          id: 'setup-message',
          updateMessageDto: expect.objectContaining({
            data: expect.objectContaining({
              uiElements: [
                expect.objectContaining({
                  payload: expect.objectContaining({
                    requestId: payload.requestId,
                    idempotencyToken: payload.idempotencyToken,
                    answer: answers,
                  }),
                }),
              ],
            }),
          }),
        }),
      );
    },
  );

  it.each([
    [
      { choice: 'existing', testingServiceId: billingId, description: 'Run billing checks.' },
      proposalId,
      false,
    ],
    [{ choice: 'skipped' }, undefined, true],
  ] as const)(
    'recovers the card for %j after the message update fails',
    async (answers, expectedProposalId, evictAfterFailure) => {
      const {
        waitForPrompt,
        result,
        requests,
        updateMessage,
        completeConfirmed,
        broadcaster,
        run,
        registry,
        restoreRun,
      } = startSetup();
      const savedUpdates: Parameters<MessagePosterApiClient['updateMessage']>[0][] = [];
      const failure = new Error('Message update unavailable');
      let failUpdate!: (error: Error) => void;
      const firstUpdate = new Promise<never>((_resolve, reject) => {
        failUpdate = reject;
      });
      updateMessage.mockReturnValueOnce(firstUpdate);
      updateMessage.mockImplementation(async (update) => {
        savedUpdates.push(update);
      });

      const { answer, payload } = await waitForPrompt();
      expect(answer(answers)).toEqual({ outcome: 'delivered' });
      expect(await result).toMatchObject({ ...answers, proposalId: expectedProposalId });
      expect(updateMessage).toHaveBeenCalledTimes(1);
      expect(savedUpdates).toEqual([]);
      failUpdate(failure);
      await expect(completeConfirmed.mock.results[0]?.value).rejects.toBe(failure);

      if (evictAfterFailure) {
        run.setActiveTurn(null);
        expect(registry.claimAndEvict(run)).toBe(true);
        expect(restoreRun()).not.toBe(run);
      }
      const input = { requestId: payload.requestId, idempotencyToken: payload.idempotencyToken };
      expect(
        registry.submitQuestionAnswer(run.runId, {
          ...input,
          idempotencyToken: 'wrong-token',
          answers,
        }),
      ).toMatchObject({ outcome: 'stale' });
      expect(updateMessage).toHaveBeenCalledTimes(1);
      expect(answer({ choice: 'needs_setup' })).toEqual({ outcome: 'duplicate' });
      expect(answer(answers)).toEqual({ outcome: 'duplicate' });
      await vi.waitFor(() => expect(savedUpdates).toHaveLength(1));
      await completeConfirmed.mock.results[1]?.value;
      expect(answer(answers)).toMatchObject({ outcome: 'stale' });
      expect(updateMessage).toHaveBeenCalledTimes(2);
      expect(updateMessage.mock.calls[1]).toEqual(updateMessage.mock.calls[0]);
      expect(savedUpdates[0]).toMatchObject({
        id: 'setup-message',
        updateMessageDto: {
          status: 'completed',
          data: {
            uiElements: [
              {
                payload: {
                  requestId: payload.requestId,
                  idempotencyToken: payload.idempotencyToken,
                  answer: answers,
                  ...(expectedProposalId ? { proposalId: expectedProposalId } : {}),
                },
              },
            ],
          },
        },
      });
      expect(
        vi
          .mocked(broadcaster.emitAgentSessionCurrentStateObservation)
          .mock.calls.filter(([state]) => state.currentState === 'THINKING'),
      ).toHaveLength(1);
      expect(requests.filter(({ params }) => params?.['name'] === 'edit_work_item')).toHaveLength(
        expectedProposalId ? 1 : 0,
      );
    },
  );

  it('offers Services from later pages in a large project', async () => {
    const { waitForPrompt, result } = startSetup({ largeProject: true });
    const { answer } = await waitForPrompt();
    expect(
      await answer({
        choice: 'existing',
        testingServiceId: browserTestsId,
        description: 'Run the browser tests.',
      }),
    ).toEqual({ outcome: 'delivered' });
    expect(await result).toMatchObject({ testingServiceId: browserTestsId, proposalId });
  });

  it('returns a skip without a setup guide or a proposal', async () => {
    const { waitForPrompt, result, requests, updateMessage } = startSetup();
    const { answer } = await waitForPrompt();
    expect(await answer({ choice: 'skipped' })).toEqual({ outcome: 'delivered' });
    const returned = await result;
    expect(returned).toMatchObject({ choice: 'skipped' });
    expect(returned).not.toHaveProperty('setupGuide');
    expect(returned).not.toHaveProperty('nextStep');
    await vi.waitFor(() => expect(updateMessage).toHaveBeenCalled());
    const [update] = updateMessage.mock.calls[0]!;
    expect(update).toMatchObject({
      updateMessageDto: { data: { uiElements: [{ payload: { answer: { choice: 'skipped' } } }] } },
    });
    expect(JSON.stringify(update)).not.toContain('setupGuide');
    expect(requests).toEqual([]);
  });

  it('gives the person and the agent the same setup guide when tests need setting up', async () => {
    const { waitForPrompt, result, requests, updateMessage } = startSetup();
    const { answer } = await waitForPrompt();
    expect(await answer({ choice: 'needs_setup' })).toEqual({ outcome: 'delivered' });

    const returned = await result;
    expect(returned).toMatchObject({ choice: 'needs_setup', nextStep: expect.any(String) });
    expect(returned.proposalId).toBeUndefined();
    const guide = returned.setupGuide;
    expect(guide?.steps).toHaveLength(4);
    expect(guide?.steps[2]).toContain('Billing API');

    await vi.waitFor(() => expect(updateMessage).toHaveBeenCalled());
    const [update] = updateMessage.mock.calls[0]!;
    expect(update).toMatchObject({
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
    const { waitForPrompt, result, requests } = startSetup();
    const { answer } = await waitForPrompt();
    expect(
      await answer({ choice: 'existing', testingServiceId: testId, description: 'Run checks.' }),
    ).toMatchObject({ outcome: 'failed' });
    expect(await answer({ choice: 'skipped' })).toEqual({ outcome: 'delivered' });
    expect(await result).toMatchObject({ choice: 'skipped' });
    expect(requests).toEqual([]);
  });
});
