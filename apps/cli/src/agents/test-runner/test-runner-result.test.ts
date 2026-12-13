import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TestRunProgressStore, type FinishedTestRun } from './test-run-progress';
import { buildPlatformSystemPrompt } from '../prompts/common';
import { sessionPromptDeclarationsOf } from '../prompts/platform-prompt-context';
import { resolveMcpToolNames } from '../mcp-server-config';
import { testRunnerHandler } from './test-runner.handler';
import { CreateReportTool } from '../submission-tools/create-report-tool';
import { makeCreateReportProxy } from '../submission-tools/create-report-proxy.test-support';
import { AxiosHeaders } from 'axios';
import { createTestOAuthClient } from '../../auth/oauth-client.test-support';
import { MessagePoster } from '../../run/message-poster';
import type { MessagePosterApiClient } from '../../run/types';
import { createTestRun, createTestSession } from '../../run/run.test-support';
import { PlatformMcpForwarder } from '../platform-mcp-proxy/forwarder';
import type { RequirementTestSetupPayload } from '@hey-hey/contracts/api/models';
import { Turn } from '../../turn/turn';
import { NOOP_LOGGER } from '../../server/logger';
import type { RunCreatePayloadTestRunner } from '@hey-hey/contracts/agent-bridge';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';

import { buildTestRunReports } from './test-runner-result';

const test = {
  testId: 'baa5a4ad-2782-4a1c-b789-353d8de84f71',
  testVersion: '2026-11-24T20:00:00.000Z',
  requirements: [
    {
      featureId: '2e9a947d-5265-4600-ab2c-32f62477da14',
      requirementId: '457282c2-a227-4d40-a6ab-8cbe0bc239ec',
    },
  ],
  guidance: 'Use the seeded test account.',
  name: 'Checkout',
  steps: 'Open the cart. Place the order.',
  expectedOutcome: 'The confirmation shows an order number.',
};

const actionTexts = ['Open the cart.', 'Place the order.'] as const;
const checklist = [
  { id: 'step-1', text: actionTexts[0] },
  { id: 'step-2', text: actionTexts[1] },
  { id: 'expected-outcome', text: test.expectedOutcome },
];
const results: FinishedTestRun['results'] = [
  { checkId: 'step-1', outcome: 'PASSED', detail: 'The cart shows one item.' },
  { checkId: 'step-2', outcome: 'PASSED', detail: 'The order request completed.' },
  { checkId: 'expected-outcome', outcome: 'PASSED', detail: 'Order number 123 appeared.' },
];
const checkoutRun = {
  target: 'http://localhost:3000 with Chromium',
  failureReason: null,
  evidence: [{ label: 'Checkout trace', url: 'https://example.test/results/checkout.zip' }],
};
const finished: FinishedTestRun = { version: 1, test, checklist, results, conclusion: checkoutRun };

describe('Test runner reporting', () => {
  it('accepts the node only after all checks and the expected outcome pass', () => {
    const { report, verdict } = buildTestRunReports(finished);
    expect(report).toMatchObject({
      testId: test.testId,
      testVersion: test.testVersion,
      requirements: test.requirements,
      guidance: test.guidance,
      ...checkoutRun,
      reportType: 'TEST_REPORT',
      outcome: 'PASSED',
    });
    expect(report.steps).toHaveLength(3);
    expect(verdict).toMatchObject({ nodeId: test.testId, outcome: 'ACCEPTED' });
  });

  it('keeps the original script revision in the report when reused by a later Test version', () => {
    const script = {
      path: 'tests/checkout.spec.ts',
      commit: 'a'.repeat(40),
      testVersion: '2026-11-23T12:00:00.000Z',
    };
    const { report } = buildTestRunReports({
      ...finished,
      conclusion: { ...checkoutRun, script },
    });
    expect(report.testVersion).toBe(test.testVersion);
    for (const value of Object.values(script)) {
      expect(report.summary).toContain(value);
    }
  });

  it('records regeneration and the outstanding review when both the script and checked content changed', () => {
    const wordingFingerprint =
      'sha256:' +
      createHash('sha256')
        .update(JSON.stringify([test.steps, test.expectedOutcome]))
        .digest('hex');
    const run = {
      ...finished,
      test: {
        ...test,
        regenerate: true,
        ranAnyway: false,
        freshness: {
          wordingFingerprint,
          revision: 'accepted',
          changedItems: [{ item: test.requirements[0]!, label: 'Receipt requirement' }],
          scriptState: 'OLDER' as const,
          scriptVersion: '2026-11-21T00:00:00.000Z',
        },
      },
      conclusion: {
        ...checkoutRun,
        script: {
          path: 'tests/checkout.spec.ts',
          commit: 'd'.repeat(40),
          testVersion: test.testVersion,
          wordingFingerprint,
        },
      },
    };
    const { report } = buildTestRunReports(run);
    expect(report).toMatchObject({
      outcome: 'PASSED',
      ranAnyway: false,
      script: run.conclusion.script,
    });
    expect(report.summary).toMatch(/Regenerated.*Receipt requirement/);
    const mismatched = buildTestRunReports({
      ...run,
      conclusion: {
        ...run.conclusion,
        script: { ...run.conclusion.script, wordingFingerprint: 'sha256:' + '0'.repeat(64) },
      },
    });
    expect(mismatched.report.outcome).toBe('FAILED');
    expect(mismatched.report).not.toHaveProperty('script');
    const wrongVersion = buildTestRunReports({
      ...run,
      conclusion: {
        ...run.conclusion,
        script: { ...run.conclusion.script, testVersion: '2026-11-20T00:00:00.000Z' },
      },
    });
    expect(wrongVersion.report.outcome).toBe('FAILED');
    expect(wrongVersion.report).not.toHaveProperty('script');
    expect(wrongVersion.report.summary).toContain(run.conclusion.script.commit);
  });

  it('fails a run that passes every action but omits the final assertion', () => {
    const { report, verdict } = buildTestRunReports({
      ...finished,
      results: results.filter(({ checkId }) => checkId !== 'expected-outcome'),
    });
    expect(verdict.outcome).toBe('FAILED');
    expect(verdict.reason).toContain(test.expectedOutcome);
    expect(report.steps.at(-1)).toMatchObject({ name: test.expectedOutcome, outcome: 'NOT_RUN' });
  });

  it('names the failed check and cause in both records', () => {
    const { report, verdict } = buildTestRunReports({
      ...finished,
      results: [
        { checkId: 'step-1', outcome: 'PASSED', detail: 'The cart shows one item.' },
        { checkId: 'step-2', outcome: 'FAILED', detail: 'The order request timed out.' },
      ],
    });
    expect(report.outcome).toBe('FAILED');
    expect(verdict).toMatchObject({
      outcome: 'FAILED',
      reason: 'Place the order.: The order request timed out.',
    });
    expect(report.failureReason).toBe(verdict.reason);
  });

  it('records missing Playwright as a failure even with no checklist', () => {
    const failureReason =
      'Playwright setup is unavailable: the repository has no Playwright configuration.';
    const { report, verdict } = buildTestRunReports({
      ...finished,
      test: { ...test, guidance: null },
      checklist: [],
      results: [],
      conclusion: { target: null, failureReason, evidence: [] },
    });
    expect(report).toMatchObject({ guidance: null, outcome: 'FAILED', failureReason });
    expect(verdict).toMatchObject({ outcome: 'FAILED', reason: failureReason });
  });
});

let storage: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (storage) {
    await rm(storage, { recursive: true, force: true });
    storage = undefined;
  }
});

it.each([
  { runResult: 'ACCEPTED', reportOutcome: 'PASSED', observations: results },
  { runResult: 'FAILED', reportOutcome: 'FAILED', observations: results.slice(0, 2) },
])(
  'persists the captured Test and a $runResult verdict through the report tool',
  async ({ runResult, reportOutcome, observations }) => {
    storage = await mkdtemp(join(tmpdir(), 'heyhey-test-result-'));
    vi.stubEnv('HEYHEY_SESSION_DIR', storage);
    const run = createTestRun({ projectId: 'project', conversationId: 'conversation' });
    run.session.promptType = 'test_runner';
    const taskResponse = Response.json({
      data: {
        id: test.testId,
        name: 'Checkout',
        projectId: run.session.contextMetadata.projectId,
        updatedAt: test.testVersion,
        isTestSuite: false,
        sections: [
          { key: 'steps', materializedMarkdown: 'Open the cart. Place the order.' },
          {
            key: 'expectedOutcome',
            materializedMarkdown: 'The confirmation shows an order number.',
          },
          {
            key: 'requirements',
            materializedMarkdown: JSON.stringify({
              citations: [
                {
                  ...test.requirements[0],
                  snapshot: {
                    fingerprint: `sha256:${'a'.repeat(64)}`,
                    takenAt: test.testVersion,
                  },
                },
                {
                  itemId: '81737435-577b-47c4-ad63-60ad6cae9e2c',
                  part: 'CONTENT',
                  snapshot: {
                    fingerprint: `sha256:${'b'.repeat(64)}`,
                    takenAt: test.testVersion,
                  },
                },
              ],
            }),
          },
        ],
      },
    });
    const readTest = vi.fn<typeof fetch>().mockResolvedValueOnce(taskResponse.clone());
    const wordingFingerprint =
      'sha256:' +
      createHash('sha256')
        .update(JSON.stringify([test.steps, test.expectedOutcome]))
        .digest('hex');
    readTest.mockResolvedValueOnce(
      Response.json({
        data: {
          revision: 'behind',
          wordingFingerprint,
          changedItems: [{ item: test.requirements[0], label: 'Receipt requirement' }],
          scriptState: 'OLDER',
          scriptVersion: '2026-11-22T00:00:00.000Z',
          scriptPath: 'specs/checkout.spec.ts',
          scriptCommit: 'd'.repeat(40),
        },
      }),
    );
    const config = {
      apiBaseUrl: 'https://platform.example.test',
      fetchImpl: readTest,
      auth: { getAccessToken: async () => 'token' },
      logger: NOOP_LOGGER,
    } as unknown as PromptTypeHandlerDeps;
    const payload = {
      promptType: 'test_runner',
      testRun: { targetItemId: test.testId, guidance: test.guidance },
    } satisfies RunCreatePayloadTestRunner;
    await expect(testRunnerHandler.prepare(run.session, payload, config)).rejects.toThrow(
      'Run anyway',
    );
    readTest.mockResolvedValueOnce(taskResponse.clone());
    readTest.mockResolvedValue(
      Response.json({
        data: {
          revision: 'behind',
          wordingFingerprint,
          changedItems: [{ item: test.requirements[0], label: 'Receipt requirement' }],
          scriptState: 'OLDER',
          scriptVersion: '2026-11-22T00:00:00.000Z',
          scriptPath: 'specs/checkout.spec.ts',
          scriptCommit: 'd'.repeat(40),
        },
      }),
    );
    const prepared = await testRunnerHandler.prepare(
      run.session,
      { ...payload, testRun: { ...payload.testRun, acceptedFreshnessRevision: 'behind' } },
      config,
    );
    const prompt = testRunnerHandler.buildPrompt(prepared.payload);
    expect(prompt).toContain('Open the cart. Place the order.');
    expect(prompt).toContain('The confirmation shows an order number.');
    expect(prompt).toContain(test.guidance);
    const context = { provider: 'claude' as const, model: null };
    const systemPrompt = buildPlatformSystemPrompt([], {
      ...context,
      ...sessionPromptDeclarationsOf(testRunnerHandler),
    });
    expect(systemPrompt).toBe(testRunnerHandler.leanRuntimeProfile.systemInstructions);
    expect(buildPlatformSystemPrompt([], context)).toContain('## Platform Primer');
    expect(resolveMcpToolNames({ useCase: testRunnerHandler.mcpToolUseCase }).sort()).toEqual([
      'get_context',
      'get_edges',
      'get_entity_identities',
      'get_full_entity',
      'get_report_schema',
      'unified_search',
    ]);
    expect(readTest).toHaveBeenCalled();

    run.setActiveTurn(
      new Turn({
        turnId: 'test-turn',
        runId: run.runId,
        handler: testRunnerHandler,
        payload: prepared.payload,
        resolvedPrompt: prompt,
        externalAgentNodeId: null,
        triggerMessageId: null,
        runner: { run: async () => {} },
        platformMcpProxy: null,
        abortController: new AbortController(),
        logger: NOOP_LOGGER,
        owner: run,
        effectiveRole: 'implementation',
        effectiveModel: null,
        effectiveReasoningEffort: null,
      }),
    );
    const toolNamed = (name: string) =>
      testRunnerHandler.submissionTools.find((tool) => tool.name === name);
    const register = toolNamed('register_test_checklist');
    const record = toolNamed('record_test_check');
    const toolContext = { run, runId: run.runId };
    await expect(
      register!.execute({ ...toolContext, args: { steps: [actionTexts[0]] } }),
    ).rejects.toThrow('complete written steps');
    await register!.execute({ ...toolContext, args: { steps: actionTexts } });
    await Promise.all(
      observations.map((result) => record!.execute({ ...toolContext, args: result })),
    );
    const restored = await new TestRunProgressStore(() => storage!).read(
      run.session.agentic_session_id,
    );
    expect(restored?.checklist).toEqual(checklist);
    expect(restored?.results).toEqual(observations);
    const resumed = await testRunnerHandler.prepare(
      run.session,
      { ...payload, testRun: { ...payload.testRun, acceptedFreshnessRevision: 'behind' } },
      config,
    );
    expect(testRunnerHandler.buildPrompt(resumed.payload)).toContain(
      'The order request completed.',
    );
    expect(readTest).toHaveBeenCalled();

    const proxy = makeCreateReportProxy();
    vi.mocked(proxy.create)
      .mockResolvedValueOnce({ content: [], reportId: 'test-report' })
      .mockRejectedValueOnce(new Error('Verdict storage unavailable'))
      .mockResolvedValueOnce({ content: [], reportId: 'verdict' });
    const tool = new CreateReportTool(proxy);
    const submission = {
      run,
      runId: run.runId,
      args: {
        reportType: 'TEST_REPORT',
        audience: 'PROJECT_VISIBLE',
        payload: {
          ...checkoutRun,
          script: {
            path: 'specs/checkout.spec.ts',
            commit: 'd'.repeat(40),
            testVersion: '2026-11-22T00:00:00.000Z',
            wordingFingerprint: 'sha256:' + 'c'.repeat(64),
          },
        },
      },
    };
    await Promise.all([
      expect(tool.execute(submission)).rejects.toThrow('Verdict storage unavailable'),
      expect(
        tool.execute({
          ...submission,
          args: { reportType: 'MONITOR_NODE_RESULT' },
        }),
      ).rejects.toThrow('A Test runner submits TEST_REPORT'),
    ]);
    await tool.execute(submission);
    await tool.execute(submission);

    const writes = vi.mocked(proxy.create).mock.calls.map(([input]) => input.args);
    expect(writes.map((input) => input['reportType'])).toEqual([
      'TEST_REPORT',
      'MONITOR_NODE_RESULT',
      'MONITOR_NODE_RESULT',
    ]);
    const entities = [
      { entityType: 'TASK', entityId: test.testId, relation: 'PRIMARY' },
      {
        entityType: 'AGENT_SESSION',
        entityId: run.session.agentic_session_id,
        relation: 'CONTEXT',
      },
    ];
    expect(writes[0]).toMatchObject({
      entities,
      neverExpires: true,
      payload: {
        testId: test.testId,
        testVersion: test.testVersion,
        requirements: test.requirements,
        ...checkoutRun,
        ranAnyway: true,
        freshness: {
          revision: 'behind',
          changedItems: [{ item: test.requirements[0], label: 'Receipt requirement' }],
          scriptState: 'OLDER',
        },
        outcome: reportOutcome,
        failureReason:
          runResult === 'FAILED' ? expect.stringContaining(test.expectedOutcome) : null,
        steps: checklist.map(({ id, text }) => {
          const observation = observations.find(({ checkId }) => checkId === id);
          return {
            name: text,
            detail: observation?.detail ?? 'No outcome was recorded.',
            outcome: observation?.outcome ?? 'NOT_RUN',
          };
        }),
      },
    });
    expect(writes[2]).toMatchObject({
      entities,
      payload: { nodeId: test.testId, outcome: runResult },
    });
  },
);

it.each([
  { answer: 'needs_setup', answers: { choice: 'needs_setup' } },
  { answer: 'skipped', answers: { choice: 'skipped' } },
  {
    answer: 'existing',
    answers: {
      choice: 'existing',
      testingServiceId: '32a9849a-9cfd-4a91-a0e4-9dfb6910dea1',
      description: 'Playwright end-to-end tests.',
    },
  },
])(
  'records Setup needed with its reason for a $answer answer to the setup card',
  async ({ answers }) => {
    storage = await mkdtemp(join(tmpdir(), 'heyhey-test-setup-needed-'));
    vi.stubEnv('HEYHEY_SESSION_DIR', storage);
    const billingId = '32a9849a-9cfd-4a91-a0e4-9dfb6910dea1';
    const poster = new MessagePoster({
      apiClient: {
        postMessage: async () => ({ data: { data: { id: 'setup-message' } } }),
        updateMessage: vi
          .fn<MessagePosterApiClient['updateMessage']>()
          .mockResolvedValue(undefined),
      },
      logger: NOOP_LOGGER,
      dataDir: storage,
    });
    const posted = vi.spyOn(poster, 'createOutOfBand');
    const session = createTestSession();
    const run = createTestRun(
      {
        projectId: 'project',
        conversationId: 'conversation',
        session: { ...session, provider_session_id: 'provider-session' },
      },
      {
        poster,
        requirementTestSetup: {
          confirmations: new Map(),
          platform: new PlatformMcpForwarder({
            oauthClient: createTestOAuthClient(),
            endpointUrl: 'https://platform.example/mcp',
            logger: NOOP_LOGGER,
            fetchImpl: async () => {
              throw new Error('Proposal storage is unavailable in this test.');
            },
          }),
          services: {
            listServices: async () => ({
              data: {
                success: true,
                message: 'Services listed.',
                statusCode: 200,
                timestamp: '2025-04-01T00:00:00.000Z',
                data: [
                  {
                    id: billingId,
                    name: 'Billing API',
                    organizationId: run.organizationId,
                    projectId: run.projectId,
                    status: 'ACTIVE' as const,
                    createdAt: '2025-04-01T00:00:00.000Z',
                    updatedAt: '2025-04-01T00:00:00.000Z',
                  },
                ],
              },
              status: 200,
              statusText: 'OK',
              headers: {},
              config: { headers: new AxiosHeaders() },
            }),
          },
        },
      },
    );
    run.session.promptType = 'test_runner';

    const wordingFingerprint =
      'sha256:' +
      createHash('sha256')
        .update(JSON.stringify([test.steps, test.expectedOutcome]))
        .digest('hex');
    const platformApi = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          data: {
            id: test.testId,
            name: test.name,
            projectId: run.session.contextMetadata.projectId,
            updatedAt: test.testVersion,
            isTestSuite: false,
            sections: [
              { key: 'steps', materializedMarkdown: test.steps },
              { key: 'expectedOutcome', materializedMarkdown: test.expectedOutcome },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          data: { revision: 'current', wordingFingerprint, changedItems: [], scriptState: 'NONE' },
        }),
      );
    const config = {
      apiBaseUrl: 'https://platform.example.test',
      fetchImpl: platformApi,
      auth: { getAccessToken: async () => 'token' },
      logger: NOOP_LOGGER,
    } as unknown as PromptTypeHandlerDeps;
    const prepared = await testRunnerHandler.prepare(
      run.session,
      { promptType: 'test_runner', testRun: { targetItemId: test.testId } },
      config,
    );
    run.setActiveTurn(
      new Turn({
        turnId: 'setup-turn',
        runId: run.runId,
        handler: testRunnerHandler,
        payload: prepared.payload,
        resolvedPrompt: testRunnerHandler.buildPrompt(prepared.payload),
        externalAgentNodeId: null,
        triggerMessageId: null,
        runner: { run: async () => {} },
        platformMcpProxy: null,
        abortController: new AbortController(),
        logger: NOOP_LOGGER,
        owner: run,
        effectiveRole: 'implementation',
        effectiveModel: null,
        effectiveReasoningEffort: null,
      }),
    );

    const offer = testRunnerHandler.submissionTools.find(
      (tool) => tool.name === 'offer_requirement_test_setup',
    );
    const offered = offer!.execute({ run, runId: run.runId, args: { serviceId: billingId } });
    await vi.waitFor(() => expect(posted).toHaveBeenCalled());
    const card = posted.mock.calls[0]![0].dto.data?.uiElements?.[0]
      ?.payload as RequirementTestSetupPayload;
    expect(
      run.requirementTestSetup!.accept({
        requestId: card.requestId,
        idempotencyToken: card.idempotencyToken,
        answers,
      }),
    ).toEqual({ outcome: 'delivered' });
    await offered;

    // The agent submits an ordinary conclusion; the result fixed at the card wins.
    const proxy = makeCreateReportProxy();
    vi.mocked(proxy.create)
      .mockResolvedValueOnce({ content: [], reportId: 'test-report' })
      .mockResolvedValueOnce({ content: [], reportId: 'verdict' });
    await new CreateReportTool(proxy).execute({
      run,
      runId: run.runId,
      args: {
        reportType: 'TEST_REPORT',
        audience: 'PROJECT_VISIBLE',
        payload: { target: null, failureReason: 'Tests are not set up.', evidence: [] },
      },
    });

    const [report, verdict] = vi.mocked(proxy.create).mock.calls.map(([input]) => input.args);
    const reason = expect.stringContaining('Billing API');
    expect(report).toMatchObject({
      reportType: 'TEST_REPORT',
      payload: { outcome: 'SETUP_NEEDED', failureReason: reason, steps: [] },
    });
    expect(verdict).toMatchObject({
      reportType: 'MONITOR_NODE_RESULT',
      payload: { nodeId: test.testId, outcome: 'SETUP_NEEDED', reason },
    });
  },
);

describe('a recorded test setup that cannot be used', () => {
  const missing =
    'e2e (Playwright end-to-end tests) cannot run: Playwright is not installed in that repository.';

  const started = async (results: FinishedTestRun['results']) => {
    storage = await mkdtemp(join(tmpdir(), 'heyhey-test-setup-unusable-'));
    const store = new TestRunProgressStore(() => storage!);
    await store.capture('run', test);
    await store.register('run', [...actionTexts]);
    for (const result of results) {
      await store.record('run', result);
    }
    return store;
  };

  it('records Setup needed naming what is missing when nothing ran', async () => {
    const store = await started([]);
    const finishedRun = await store.finish('run', {
      target: null,
      failureReason: null,
      evidence: [],
      setupNeeded: missing,
    });

    const { report, verdict } = buildTestRunReports(finishedRun);
    expect(report).toMatchObject({ outcome: 'SETUP_NEEDED', failureReason: missing });
    expect(verdict).toMatchObject({ outcome: 'SETUP_NEEDED', reason: missing });
  });

  it('refuses Setup needed once a check has run, so the run stays a real pass or fail', async () => {
    const store = await started([results[0]!]);
    await expect(
      store.finish('run', {
        target: null,
        failureReason: null,
        evidence: [],
        setupNeeded: missing,
      }),
    ).rejects.toThrow('Submit failureReason instead');

    const failedRun = await store.finish('run', {
      target: 'http://localhost:3000',
      failureReason: 'The browser closed before the order was placed.',
      evidence: [],
    });
    expect(buildTestRunReports(failedRun).verdict.outcome).toBe('FAILED');
  });

  it('refuses a submission naming both a failure and Setup needed', async () => {
    const store = await started([]);
    await expect(
      store.finish('run', {
        target: null,
        failureReason: 'Playwright crashed.',
        evidence: [],
        setupNeeded: missing,
      }),
    ).rejects.toThrow('not both');
  });
});
