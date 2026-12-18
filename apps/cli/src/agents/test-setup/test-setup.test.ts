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
import { NOOP_LOGGER, type ServerLogger } from '../../server/logger';
import { RunReadRestoreCoordinator } from '../../server/restore-persisted-runs';
import { RunLifecycleEvents } from '../../server/run-lifecycle-events';
import { QuestionAnswerControlDispatcher } from '../../server/trigger-verification/question-answer-control-dispatcher';
import { PlatformMcpForwarder } from '../platform-mcp-proxy/forwarder';
import { TestAuthoringHandler } from '../test-authoring/test-authoring.handler';
import { recordTestSetupTool, type TestSetupRunReport } from './test-setup';
import type { JsonRpcRequest } from '../platform-mcp-proxy/session';
import type { RequirementTestSetupPayload } from '@hey-hey/contracts/api/models';

const billingId = '32a9849a-9cfd-4a91-a0e4-9dfb6910dea1';
const browserTestsId = '7c1cbbf6-7234-4573-a0af-544ba14b403a';
const edgeId = '8d9cd25f-b667-4ca9-996d-83b611133822';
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
  /** Set while the platform cannot be reached. */
  const platformState = { down: false };
  const logger: ServerLogger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: () => logger,
  };
  const platform = new PlatformMcpForwarder({
    oauthClient: createTestOAuthClient(),
    endpointUrl: 'https://platform.example/mcp',
    logger,
    fetchImpl: async (_url, init) => {
      const request: JsonRpcRequest = JSON.parse(String(init?.body));
      requests.push(request);
      if (platformState.down) {
        return new Response('<html>Bad gateway</html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        });
      }
      const contents: Record<string, unknown> = {
        get_authoring_guidance: { authoringRootProof: 'returned-proof' },
        get_edges: { edgesByEntity: { [billingId]: [] }, omittedEntities: [] },
        create_edge: { id: edgeId, type: 'TESTED_BY' },
      };
      return Response.json({
        id: request.id,
        jsonrpc: '2.0',
        result: { structuredContent: contents[String(request.params?.['name'])] ?? {} },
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
      logger,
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
    platformState,
    logger,
  };
}

/** Starts a CLI and has its agent show the setup card for Billing API. */
async function showSetupCard(options: { largeProject?: boolean } = {}) {
  const cli = startCli(options);
  const turn = makeTestTurn();
  cli.run.setActiveTurn(turn);
  const result = await cli.run.offerRequirementTestSetup(
    billingId,
    testId,
    (name) => `Nothing is recorded as testing ${name} yet.`,
  );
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

/** The card copies posted so far, oldest first. A copy is never edited after it is posted. */
const cardCopies = (poster: ReturnType<typeof startCli>['poster']) =>
  vi.mocked(poster.createOutOfBand).mock.calls.map(([post]) => ({
    status: post.dto.status,
    payload: post.dto.data?.uiElements?.[0]?.payload as RequirementTestSetupPayload,
  }));

describe('requirement test setup', () => {
  it('shows the card and returns without waiting for an answer', async () => {
    const { result, updateMessage, admittedTurns, requests } = await showSetupCard();

    expect(result.testedService).toMatchObject({ id: billingId, name: 'Billing API' });
    expect(updateMessage).not.toHaveBeenCalled();
    expect(admittedTurns()).toEqual([]);
    expect(requests).toEqual([]);
  });

  it.each([billingId, browserTestsId])(
    'starts the next turn with chosen tester %s once, and proposes nothing before a run',
    async (testingServiceId) => {
      const { answer, requests, updateMessage, poster, admittedTurns, payload } =
        await showSetupCard();
      const answers = { choice: 'existing', testingServiceId, description: 'Run the checks.' };

      expect(await answer(answers)).toEqual({ outcome: 'delivered' });
      expect(await answer(answers)).toEqual({ outcome: 'duplicate' });
      await vi.waitFor(() => expect(admittedTurns().length).toBeGreaterThan(0));

      expect(requests).toEqual([]);
      expect(updateMessage).not.toHaveBeenCalled();
      const copies = cardCopies(poster);
      expect(copies).toHaveLength(2);
      expect(copies[1]).toMatchObject({
        status: 'completed',
        payload: {
          answer: answers,
          requestId: payload.requestId,
          idempotencyToken: payload.idempotencyToken,
        },
      });
      const turns = admittedTurns().map(([call]) => answerTurn(call));
      expect(new Set(turns.map(({ stableKey }) => stableKey)).size).toBe(1);
      expect(turns[0]!.stableKey).toContain(payload.requestId);
      expect(turns[0]!.result).toMatchObject({
        ...answers,
        testedService: { id: billingId },
        testingService: { id: testingServiceId },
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

    expect(after.updateMessage).not.toHaveBeenCalled();
    expect(cardCopies(after.poster)).toMatchObject([
      { status: 'completed', payload: { answer: { choice: 'skipped' } } },
    ]);
    expect(answerTurn(after.admittedTurns()[0]![0]).result).toMatchObject({ choice: 'skipped' });
    expect(
      await answer({ choice: 'existing', testingServiceId: billingId, description: 'Late.' }),
    ).toEqual({ outcome: 'duplicate' });
    expect(after.requests).toEqual([]);
  });

  it('posts the answered card on a repeated delivery after the first post failed', async () => {
    const { answer, poster, admittedTurns, requests } = await showSetupCard();
    vi.mocked(poster.createOutOfBand).mockRejectedValueOnce(new Error('Post unavailable'));
    const answers = { choice: 'existing', testingServiceId: billingId, description: 'Checks.' };

    // The agent's next turn does not wait for the card.
    expect(await answer(answers)).toEqual({ outcome: 'delivered' });
    await vi.waitFor(() => expect(admittedTurns()).toHaveLength(1));
    await vi.waitFor(() => expect(poster.createOutOfBand).toHaveBeenCalledTimes(2));

    expect(await answer({ choice: 'needs_setup' })).toEqual({ outcome: 'duplicate' });
    await vi.waitFor(() => expect(poster.createOutOfBand).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(admittedTurns()).toHaveLength(2));

    // The repeat re-sends the same turn key, so the queue still starts only one turn.
    const keys = admittedTurns().map(([call]) => answerTurn(call).stableKey);
    expect(new Set(keys).size).toBe(1);
    expect(cardCopies(poster)[2]).toMatchObject({ payload: { answer: answers } });

    // Once the answered copy is posted, further deliveries post nothing more.
    expect(await answer(answers)).toEqual({ outcome: 'duplicate' });
    await vi.waitFor(() => expect(admittedTurns()).toHaveLength(3));
    expect(poster.createOutOfBand).toHaveBeenCalledTimes(3);
    expect(requests).toEqual([]);
  });

  it('posts the open card again without editing the first copy', async () => {
    const { run, poster, updateMessage, payload } = await showSetupCard();

    await run.showRequirementTestSetupAgain(payload.requestId);

    const copies = cardCopies(poster);
    expect(copies).toHaveLength(2);
    expect(copies[1]).toMatchObject({
      status: 'open',
      payload: {
        requestId: payload.requestId,
        idempotencyToken: payload.idempotencyToken,
        lead: expect.stringContaining('Still waiting'),
      },
    });
    expect(copies[1]!.payload).not.toHaveProperty('answer');
    expect(updateMessage).not.toHaveBeenCalled();
    expect(run.activeTurn?.repliesWithCard).toBe(true);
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
    expect(requests).toEqual([]);
  });

  it('shows the setup steps before the answer and gives the agent the same ones', async () => {
    const { payload, answer, requests, admittedTurns } = await showSetupCard();
    expect(await answer({ choice: 'needs_setup' })).toEqual({ outcome: 'delivered' });
    await vi.waitFor(() => expect(admittedTurns()).toHaveLength(1));

    const { result } = answerTurn(admittedTurns()[0]![0]);
    expect(result).toMatchObject({ choice: 'needs_setup', nextStep: expect.any(String) });
    expect(result.setupGuide).toEqual(payload.setupGuide);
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

  it('hands a setup chosen while authoring to the Test runner in the same session', async () => {
    const { run, answer, payload, admittedTurns } = await showSetupCard();
    await answer({ choice: 'existing', testingServiceId: browserTestsId, description: 'Run it.' });
    await vi.waitFor(() => expect(admittedTurns()).toHaveLength(1));
    const prove = new TestAuthoringHandler().submissionTools.find(
      (tool) => tool.name === 'run_test_to_prove_setup',
    )!;

    await prove.execute({
      run,
      runId: run.runId,
      args: { requestId: payload.requestId, testId },
    });

    expect(admittedTurns()[1]![0]).toMatchObject({
      payload: {
        agentInput: {
          promptType: 'test_runner',
          testRun: {
            targetItemId: testId,
            setupRequestId: payload.requestId,
            guidance: expect.stringContaining(browserTestsId),
          },
        },
      },
    });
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

  describe('recording a proven setup', () => {
    const failedRun: TestSetupRunReport = {
      outcome: 'FAILED',
      testName: 'Invoices',
      command: 'pnpm cy:run',
      detail: 'Step 3 failed.',
    };

    /** The person chose Browser tests, and a run there failed, proving the setup. */
    async function proveSetup() {
      const cli = await showSetupCard();
      await cli.answer({
        choice: 'existing',
        testingServiceId: browserTestsId,
        description: 'Cypress: `pnpm cy:run`.',
      });
      await vi.waitFor(() => expect(cli.admittedTurns()).toHaveLength(1));
      await cli.run.requirementTestSetup!.conclude(cli.run, cli.payload.requestId, failedRun);
      const record = () =>
        recordTestSetupTool.execute({
          run: cli.run,
          runId: cli.run.runId,
          args: { requestId: cli.payload.requestId },
        });
      const recorded = async () => {
        const [content] = (await record()).content;
        return JSON.parse(String(content?.['text']));
      };
      return { ...cli, recorded };
    }

    const createdEdges = (requests: JsonRpcRequest[]) =>
      requests.filter(({ params }) => params?.['name'] === 'create_edge');

    it('records nothing when the report is saved, then records the link when the agent asks', async () => {
      const { requests, poster, recorded } = await proveSetup();

      // Saving the report only remembers the run: no platform call, no new card.
      expect(requests).toEqual([]);
      expect(cardCopies(poster)).toHaveLength(2);

      expect(await recorded()).toMatchObject({
        recorded: true,
        testedService: 'Billing API',
        testingService: 'Browser tests',
      });
      const [create] = createdEdges(requests);
      expect(create?.params?.['arguments']).toMatchObject({
        authoringRootProof: 'returned-proof',
        sourceNodeId: billingId,
        targetNodeId: browserTestsId,
        type: 'TESTED_BY',
        reasoning: expect.stringMatching(
          /^Cypress: `pnpm cy:run`\.[\s\S]*Invoices[\s\S]*pnpm cy:run[\s\S]*failed\.$/,
        ),
      });
      expect(cardCopies(poster).at(-1)).toMatchObject({
        status: 'completed',
        payload: { recording: { state: 'RECORDED' }, run: { outcome: 'FAILED' } },
      });

      // Asking again returns the saved result without another link.
      expect(await recorded()).toMatchObject({ recorded: true });
      expect(createdEdges(requests)).toHaveLength(1);
    });

    it("shows Couldn't record with the reason, tells the agent, and Try again records without a new run", async () => {
      const cli = await proveSetup();
      cli.platformState.down = true;

      const failed = await cli.recorded();

      expect(failed).toMatchObject({
        recorded: false,
        code: 'PLATFORM_UNAVAILABLE',
        detail: expect.stringContaining('HTTP 502'),
        next: expect.stringContaining('one plain sentence'),
      });
      expect(cli.logger.error).toHaveBeenCalledWith(
        'test_setup.record_failed',
        expect.objectContaining({
          requestId: cli.payload.requestId,
          code: 'PLATFORM_UNAVAILABLE',
          detail: failed.detail,
        }),
      );
      const couldNotRecord = cardCopies(cli.poster).at(-1)!;
      expect(couldNotRecord).toMatchObject({
        status: 'open',
        payload: { recording: { state: 'FAILED', code: 'PLATFORM_UNAVAILABLE' } },
      });
      expect(couldNotRecord.payload.idempotencyToken).not.toBe(cli.payload.idempotencyToken);

      cli.platformState.down = false;
      const retry = () =>
        cli.registry.submitQuestionAnswer(cli.run.runId, {
          requestId: couldNotRecord.payload.requestId,
          idempotencyToken: couldNotRecord.payload.idempotencyToken,
          answers: { action: 'retry_record' },
          userId: 'user-1',
        });
      expect(await retry()).toEqual({ outcome: 'delivered' });
      expect(await retry()).toEqual({ outcome: 'duplicate' });
      await vi.waitFor(() => expect(cli.admittedTurns().length).toBeGreaterThanOrEqual(2));

      // The agent's next turn is told to record, not handed a new Test run.
      const turns = cli
        .admittedTurns()
        .slice(1)
        .map(
          ([call]) =>
            call as {
              stableKey: string;
              payload: { agentInput: { promptType: string; userMessage: string } };
            },
        );
      expect(new Set(turns.map(({ stableKey }) => stableKey)).size).toBe(1);
      expect(turns[0]!.payload.agentInput).toMatchObject({
        promptType: 'coding_freeform',
        userMessage: expect.stringContaining('record_test_setup'),
      });

      expect(await cli.recorded()).toMatchObject({ recorded: true });
      expect(createdEdges(cli.requests)).toHaveLength(1);
      expect(cardCopies(cli.poster).at(-1)).toMatchObject({
        status: 'completed',
        payload: { recording: { state: 'RECORDED' } },
      });
    });
  });
});
