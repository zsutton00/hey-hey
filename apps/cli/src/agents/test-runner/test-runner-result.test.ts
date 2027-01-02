import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TestRunProgressStore, type FinishedTestRun } from './test-run-progress';
import { buildPlatformSystemPrompt } from '../prompts/common';
import { sessionPromptDeclarationsOf } from '../prompts/platform-prompt-context';
import { resolveMcpToolNames } from '../mcp-server-config';
import { readPreparedTest, testRunnerHandler } from './test-runner.handler';
import { CreateReportTool } from '../submission-tools/create-report-tool';
import { CreateReportProxy } from '../submission-tools/create-report-proxy';
import { makeCreateReportProxy } from '../submission-tools/create-report-proxy.test-support';
import { ReportEmissionEvents } from '../submission-tools/report-emission-events';
import { SubmissionToolAuth } from '../submission-tools/submission-tool-auth';
import { AxiosHeaders } from 'axios';
import { createTestOAuthClient } from '../../auth/oauth-client.test-support';
import { MessagePoster } from '../../run/message-poster';
import type { MessagePosterApiClient } from '../../run/types';
import { createTestRun, createTestSession } from '../../run/run.test-support';
import { PlatformMcpForwarder } from '../platform-mcp-proxy/forwarder';
import { PendingQuestionStore } from '../../run/pending-question-store';
import { Turn } from '../../turn/turn';
import { NOOP_LOGGER } from '../../server/logger';
import type { AgenticSession } from '../../session/types';
import type { RunCreatePayloadTestRunner } from '@hey-hey/contracts/agent-bridge';
import type { Run } from '../../run/run';
import type {
  AgentQuestionPayload,
  RequirementTestSetupPayload,
  TestReportPayload,
} from '@hey-hey/contracts/api/models';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import { createTestPlatformAuthContext } from '../../server/monitors/test-owners.test-support';
import {
  TaskMonitorKind,
  taskMonitorKindConfiguration,
} from '../task-monitor/kinds/task-monitor-kind';
import {
  fetchServingMonitorKinds,
  shippedTestMonitorKind,
} from '../task-monitor/kinds/task-monitor-kind.test-support';
import { TaskMonitorNodeResultReader } from '../task-monitor/kinds/task-monitor-node-result-reader';

import { buildTestRunReports } from './test-runner-result';
import { TestRunMedia } from './test-run-media';
import { RunAttachmentStore } from '../../server/run-attachment-store';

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
          origin: 'WRITTEN' as const,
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

  describe('where the script came from', () => {
    const current = `sha256:${'1'.repeat(64)}`;
    const older = `sha256:${'2'.repeat(64)}`;
    const recorded = 'a'.repeat(40);
    const newer = 'b'.repeat(40);
    const path = 'tests/checkout.spec.ts';
    const olderVersion = '2026-11-20T00:00:00.000Z';

    const reportFor = (
      script: FinishedTestRun['conclusion']['script'],
      { recordedCommit = recorded as string | null, regenerate = false } = {},
    ) =>
      buildTestRunReports({
        ...finished,
        test: {
          ...test,
          regenerate,
          freshness: {
            revision: 'checked',
            wordingFingerprint: current,
            changedItems: [],
            scriptState: 'CURRENT',
            scriptVersion: test.testVersion,
            scriptPath: path,
            ...(recordedCommit ? { scriptCommit: recordedCommit } : {}),
          },
        },
        conclusion: { ...checkoutRun, script },
      }).report;

    it('uses a script fixed since the last report and records its newer commit', () => {
      const script = {
        path,
        commit: newer,
        testVersion: test.testVersion,
        wordingFingerprint: current,
        origin: 'FOUND' as const,
      };
      const report = reportFor(script);
      expect(report).toMatchObject({ outcome: 'PASSED', script });
      expect(report.summary).not.toContain('older');
    });

    it.each([
      [{ wordingFingerprint: older }, 'older Test version'],
      [{}, 'unverified'],
    ])(
      'notes a found script with other wording even when the check before the run called it current (%o)',
      (wording, note) => {
        const script = {
          path,
          commit: newer,
          testVersion: olderVersion,
          ...wording,
          origin: 'FOUND' as const,
        };
        const report = reportFor(script);
        expect(report).toMatchObject({ outcome: 'PASSED', script });
        expect(report.summary).toContain(note);
      },
    );

    it('records a script left uncommitted without failing the Test', () => {
      const script = {
        path,
        testVersion: test.testVersion,
        wordingFingerprint: current,
        origin: 'WRITTEN' as const,
      };
      const report = reportFor(script);
      expect(report).toMatchObject({ outcome: 'PASSED', script });
      expect(report).not.toHaveProperty('script.commit');
      expect(report.summary).toContain('not saved to a branch');
    });

    it('accepts a brought-over script only when there was a recorded commit to bring it from', () => {
      const script = {
        path,
        commit: newer,
        testVersion: olderVersion,
        wordingFingerprint: older,
        origin: 'BROUGHT_OVER' as const,
      };
      expect(reportFor(script)).toMatchObject({ outcome: 'PASSED', script });
      const unexplained = reportFor(script, { recordedCommit: null });
      expect(unexplained.outcome).toBe('FAILED');
      expect(unexplained).not.toHaveProperty('script');
    });

    it('fails a run that was asked to regenerate and reused the script instead', () => {
      const report = reportFor(
        {
          path,
          commit: recorded,
          testVersion: test.testVersion,
          wordingFingerprint: current,
          origin: 'FOUND',
        },
        { regenerate: true },
      );
      expect(report.outcome).toBe('FAILED');
    });

    it('finishes a run saved before the origin was recorded', async () => {
      storage = await mkdtemp(join(tmpdir(), 'heyhey-test-saved-'));
      const store = new TestRunProgressStore(() => storage!);
      await store.capture('run', test);
      const folder = join(storage, 'test-run-progress');
      const [file] = await readdir(folder);
      const script = { path, commit: recorded, testVersion: test.testVersion };
      await writeFile(
        join(folder, file!),
        JSON.stringify({ ...finished, conclusion: { ...checkoutRun, script } }),
      );

      const saved = (await store.read('run')) as FinishedTestRun;
      expect(saved.conclusion.script).toEqual(script);
      expect(buildTestRunReports(saved).report.outcome).toBe('PASSED');
    });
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
      'create_work_item',
      'get_context',
      'get_edges',
      'get_entity_identities',
      'get_full_entity',
      'get_report_schema',
      'get_tool_guidance',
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
            origin: 'FOUND',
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

const billingId = '32a9849a-9cfd-4a91-a0e4-9dfb6910dea1';

const wordingFingerprintOf = ({ steps, expectedOutcome }: typeof test) =>
  'sha256:' +
  createHash('sha256')
    .update(JSON.stringify([steps, expectedOutcome]))
    .digest('hex');

interface SavedReport {
  id: string;
  reportType: string;
  createdAt: string;
  payload: Record<string, unknown>;
}

/** The platform a Test run talks to: serves the Test and stores the reports it accepts. */
class FakePlatform {
  test = test;
  freshness: Record<string, unknown> = { changedItems: [], scriptState: 'NONE' };
  readonly saved: SavedReport[] = [];
  /** How the next save of a report type goes wrong. */
  readonly failures: { reportType: string; how: 'NOT_SAVED' | 'REPLY_LOST' | 'INVALID' }[] = [];

  testReports() {
    return this.saved.filter(({ reportType }) => reportType === 'TEST_REPORT');
  }

  verdicts() {
    return this.saved.filter(({ reportType }) => reportType === 'MONITOR_NODE_RESULT');
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.endsWith('/reports')) {
      return init?.method === 'POST'
        ? this.save(JSON.parse(String(init.body)))
        : this.list(url.searchParams);
    }
    if (url.pathname.endsWith('/test-run-freshness')) {
      return Response.json({
        data: {
          // Each report names the script that ran, which changes the comparison.
          revision: `after-${this.testReports().length}`,
          wordingFingerprint: wordingFingerprintOf(this.test),
          ...this.freshness,
        },
      });
    }
    if (url.pathname.endsWith(`/work-items/${test.testId}`)) {
      return Response.json({
        data: {
          id: test.testId,
          name: this.test.name,
          projectId: /projects\/([^/]+)/u.exec(url.pathname)![1],
          updatedAt: this.test.testVersion,
          isTestSuite: false,
          sections: [
            { key: 'steps', materializedMarkdown: this.test.steps },
            { key: 'expectedOutcome', materializedMarkdown: this.test.expectedOutcome },
          ],
        },
      });
    }
    return Response.json({ message: 'Not found' }, { status: 404 });
  };

  private save(body: { reportType: string; payload: Record<string, unknown> }): Response {
    const failure =
      this.failures[0]?.reportType === body.reportType ? this.failures.shift()?.how : undefined;
    if (failure === 'INVALID') {
      return Response.json(
        {
          success: false,
          message: 'The report is invalid.',
          statusCode: 400,
          timestamp: test.testVersion,
          code: 'REPORT_PAYLOAD_INVALID',
          data: {
            reportType: body.reportType,
            schemaVersion: 1,
            issues: [{ path: '/payload/target', keyword: 'maxLength', message: 'is too long' }],
          },
        },
        { status: 400 },
      );
    }
    if (failure === 'NOT_SAVED') {
      return Response.json({ message: 'Unavailable' }, { status: 503 });
    }

    const report = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      reportType: body.reportType,
      payload: body.payload,
    };
    this.saved.push(report);
    if (failure === 'REPLY_LOST') {
      throw new TypeError('fetch failed');
    }
    return Response.json({ data: report }, { status: 201 });
  }

  private list(query: URLSearchParams): Response {
    const matching = this.saved.filter(({ reportType }) => reportType === query.get('reportType'));
    return Response.json({ data: matching.reverse().slice(0, Number(query.get('limit'))) });
  }
}

const organizationToken = [
  'header',
  Buffer.from(JSON.stringify({ organizationId: 'organization' })).toString('base64url'),
  'signature',
].join('.');

/** A prepared Test run that has recorded nothing yet. */
async function startTestRun({
  monitored = false,
  places = {},
}: { monitored?: boolean; places?: Partial<AgenticSession> } = {}) {
  const platformCalls: { name: string; arguments: Record<string, unknown> }[] = [];
  const refusals: string[] = [];
  storage = await mkdtemp(join(tmpdir(), 'heyhey-test-setup-needed-'));
  vi.stubEnv('HEYHEY_SESSION_DIR', storage);
  const platform = new FakePlatform();
  const config = {
    apiBaseUrl: 'https://platform.example.test',
    fetchImpl: platform.fetch,
    auth: { getAccessToken: async () => 'token' },
    logger: NOOP_LOGGER,
  } as unknown as PromptTypeHandlerDeps;
  const updateMessage = vi
    .fn<MessagePosterApiClient['updateMessage']>()
    .mockResolvedValue(undefined);
  const poster = new MessagePoster({
    apiClient: {
      postMessage: async () => ({ data: { data: { id: 'setup-message' } } }),
      updateMessage,
    },
    logger: NOOP_LOGGER,
    dataDir: storage,
  });
  const posted = vi.spyOn(poster, 'createOutOfBand');
  const session = createTestSession();
  if (monitored) {
    session.contextMetadata = { ...session.contextMetadata, taskMonitorId: 'monitor-1' };
  }
  const run = createTestRun(
    {
      projectId: 'project',
      conversationId: 'conversation',
      session: {
        ...session,
        ...places,
        agentic_session_id: '7d0f4b52-6f0f-4c7e-9a53-0a4c4d1d2f10',
        provider_session_id: 'provider-session',
      },
    },
    {
      poster,
      handlerDeps: config,
      requirementTestSetup: {
        questions: new PendingQuestionStore(() => storage!),
        platform: new PlatformMcpForwarder({
          oauthClient: createTestOAuthClient(),
          endpointUrl: 'https://platform.example/mcp',
          logger: NOOP_LOGGER,
          fetchImpl: async (_url, init) => {
            const request = JSON.parse(String(init?.body));
            platformCalls.push(request.params);
            if (request.params.name === 'create_edge' && refusals.length > 0) {
              return Response.json({
                id: request.id,
                jsonrpc: '2.0',
                result: { isError: true, content: [{ type: 'text', text: refusals.shift() }] },
              });
            }
            const contents: Record<string, unknown> = {
              get_authoring_guidance: { authoringRootProof: 'proof' },
              get_edges: { edgesByEntity: { [billingId]: [] }, omittedEntities: [] },
              create_edge: { id: '8d9cd25f-b667-4ca9-996d-83b611133822', type: 'TESTED_BY' },
            };
            const content = contents[request.params.name] ?? {};
            return Response.json({
              id: request.id,
              jsonrpc: '2.0',
              result: { structuredContent: content },
            });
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

  const wordingFingerprint = wordingFingerprintOf(test);
  const prepared = await testRunnerHandler.prepare(
    run.session,
    { promptType: 'test_runner', testRun: { targetItemId: test.testId } },
    config,
  );
  const startTurn = (turnId: string, payload: object, resolvedPrompt: string) =>
    run.setActiveTurn(
      new Turn({
        turnId,
        runId: run.runId,
        handler: testRunnerHandler,
        payload,
        resolvedPrompt,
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
  startTurn('setup-turn', prepared.payload, testRunnerHandler.buildPrompt(prepared.payload));

  const cardNow = () => {
    const data = posted.mock.calls.at(-1)![0].dto.data as {
      uiElements: { payload: RequirementTestSetupPayload }[];
    };
    return data.uiElements[0]!.payload;
  };
  const proxy = new CreateReportProxy({
    auth: new SubmissionToolAuth(
      createTestOAuthClient({ success: true, data: organizationToken }),
      'Sign in again.',
    ),
    apiBaseUrl: config.apiBaseUrl,
    fetchImpl: platform.fetch,
    reportEmissionEvents: new ReportEmissionEvents(),
  });
  const create = vi.spyOn(proxy, 'create');
  const createReportTool = () =>
    new CreateReportTool(
      proxy,
      undefined,
      undefined,
      undefined,
      undefined,
      new TestRunMedia({ loadCurrentMachineId: async () => 'machine-1' }),
    );
  let reportTool = createReportTool();
  let turns = 0;
  const nextTurn = () => startTurn(`turn-${++turns}`, prepared.payload, '');
  const submit = (payload: Record<string, unknown>) =>
    reportTool.execute({
      run,
      runId: run.runId,
      args: { reportType: 'TEST_REPORT', audience: 'PROJECT_VISIBLE', payload },
    });
  const answer = async (answers: Record<string, string>) => {
    const current = cardNow();
    await run.answerRequirementTestSetup({
      requestId: current.requestId,
      idempotencyToken: current.idempotencyToken,
      answers,
      userId: 'user-1',
    });
    await vi.waitFor(() => expect(cardNow().answer).toBeDefined());
    nextTurn();
  };
  const tool = (name: string) =>
    testRunnerHandler.submissionTools.find((candidate) => candidate.name === name)!;
  const runChecks = async (lastOutcome: 'PASSED' | 'FAILED') => {
    await tool('register_test_checklist').execute({
      run,
      runId: run.runId,
      args: { steps: [...actionTexts] },
    });
    for (const [checkId, outcome] of [
      ['step-1', 'PASSED'],
      ['step-2', lastOutcome],
    ]) {
      await tool('record_test_check').execute({
        run,
        runId: run.runId,
        args: { checkId, outcome, detail: `Observed ${checkId}.` },
      });
    }
  };
  const registerChecklist = () =>
    tool('register_test_checklist').execute({
      run,
      runId: run.runId,
      args: { steps: [...actionTexts] },
    });
  const reports = () => create.mock.calls.map(([input]) => input.args);
  const call = async (name: string, args: Record<string, unknown>) =>
    JSON.stringify(await tool(name).execute({ run, runId: run.runId, args }));
  const record = (checkId: string, outcome: 'PASSED' | 'FAILED', detail = `Observed ${checkId}.`) =>
    call('record_test_check', { checkId, outcome, detail });
  /** Records every check of a whole run. */
  const runWholeTest = async (outcome: 'PASSED' | 'FAILED') => {
    await runChecks('PASSED');
    await record('expected-outcome', outcome);
  };
  /** A new Turn after the CLI restarted: only what was written to disk is left. */
  const restart = () => {
    reportTool = createReportTool();
    nextTurn();
  };

  return {
    run,
    /** The script this run generated and committed. */
    script: {
      path: 'specs/checkout.spec.ts',
      commit: 'd'.repeat(40),
      testVersion: test.testVersion,
      wordingFingerprint,
      origin: 'WRITTEN',
    },
    cardNow,
    tool,
    posted,
    updateMessage,
    platformCalls,
    prompt: testRunnerHandler.buildPrompt(prepared.payload),
    refusals,
    submit,
    answer,
    runChecks,
    registerChecklist,
    nextTurn,
    reports,
    config,
    platform,
    call,
    record,
    runWholeTest,
    restart,
    startAgain: async (args: Record<string, unknown> = {}) => {
      const { content } = await tool('start_test_run').execute({ run, runId: run.runId, args });
      const [told] = content;
      return JSON.parse(told?.type === 'text' ? String(told['text']) : '{}');
    },
  };
}

describe('where a run works', () => {
  const services = [{ id: billingId, path: '/code/billing' }] as AgenticSession['services'];
  const worktree = {
    repoPath: '/code/billing',
    worktreePath: '/code/billing/.worktrees/tests',
    branch: 'tests/nightly',
  };

  it.each([
    {
      place: 'the main folder on its branch',
      places: { services, mainFolderBranches: { [billingId]: 'main' } },
      told: 'main folder `/code/billing`, on branch `main`',
    },
    {
      place: 'a main folder with no branch checked out',
      places: { services, mainFolderBranches: { [billingId]: null } },
      told: 'main folder `/code/billing`, no branch checked out',
    },
    {
      place: 'a main folder whose branch could not be read',
      places: { services },
      told: 'main folder `/code/billing`, its branch could not be read',
    },
    {
      place: "a Test monitor's branch",
      monitored: true,
      places: {
        services,
        worktree: { enabled: true as const, branch: worktree.branch },
        worktreeState: { [billingId]: worktree },
      },
      told: 'worktree `/code/billing/.worktrees/tests`, on branch `tests/nightly`',
    },
  ])('tells the runner it works in $place', async ({ places, monitored = false, told }) => {
    const cli = await startTestRun({ places, monitored });
    expect(cli.prompt).toContain(`\`${billingId}\`: ${told}`);
    cli.run.activeTurn?.abort();
  });

  it('returns a report that does not say where its script came from', async () => {
    const cli = await startTestRun();
    await cli.runChecks('PASSED');
    const { origin: _origin, ...script } = cli.script;
    await expect(cli.submit({ ...ran, script })).rejects.toThrow('where the script came from');
    expect(cli.reports()).toEqual([]);
    cli.run.activeTurn?.abort();
  });
});

/** A Test run whose agent has just shown the setup card for Billing API. */
async function showSetupCardInTestRun(options?: { monitored?: boolean }) {
  const cli = await startTestRun(options);
  await cli.tool('offer_requirement_test_setup').execute({
    run: cli.run,
    runId: cli.run.runId,
    args: { serviceId: billingId },
  });
  return { ...cli, card: cli.cardNow() };
}

const noRun = { target: null, failureReason: null, evidence: [] };
const ran = { ...noRun, target: 'local' };
const blocker = {
  reason: "This session's sandbox can't launch a browser.",
  step: 'Run `pnpm test` in the billing repository and paste the output here.',
};

/** The Test monitor's verdict on a settled Turn that left this node result. */
function settleInTestMonitor(payload: unknown) {
  const reportId = 'c2a4f0de-8f5b-4a31-9a0e-1f6f2b7d9a10';
  const agentSessionId = '7d0f4b52-6f0f-4c7e-9a53-0a4c4d1d2f10';
  const authContext = createTestPlatformAuthContext(null, 'token');
  const results = new TaskMonitorNodeResultReader({
    apiBaseUrl: 'https://platform.example.test',
    fetchImpl: fetchServingMonitorKinds({}, undefined, [{ reportId, agentSessionId, payload }]),
    authContext,
    logger: NOOP_LOGGER,
  });
  const published = shippedTestMonitorKind();
  const kind = new TaskMonitorKind(
    {
      runtime: {} as never,
      authContext,
      apiBaseUrl: 'https://platform.example.test',
      fetchImpl: vi.fn<typeof fetch>(),
      logger: NOOP_LOGGER,
      results,
    },
    taskMonitorKindConfiguration(published.key, published),
  );

  return kind.judgeSettled({
    organizationId: '10000000-0000-4000-8000-000000000001',
    projectId: 'project',
    nodeId: test.testId,
    agentSessionId,
    turnReportIds: [reportId],
  });
}

it('saves no result for a run something other than setup blocked, then continues from the reply', async () => {
  const cli = await startTestRun();

  // A run that never started is no failure, however it is worded.
  await expect(cli.submit({ ...noRun, failureReason: blocker.reason })).rejects.toThrow('blocked');
  await cli.submit({ ...noRun, blocked: blocker });
  expect(cli.reports()).toEqual([]);

  cli.nextTurn();
  await cli.runChecks('PASSED');
  await cli.tool('record_test_check').execute({
    run: cli.run,
    runId: cli.run.runId,
    args: { checkId: 'expected-outcome', outcome: 'PASSED', detail: 'The order number shows.' },
  });
  await cli.submit({ ...ran, script: cli.script });
  expect(cli.reports()).toMatchObject([
    { reportType: 'TEST_REPORT', payload: { outcome: 'PASSED' } },
    { reportType: 'MONITOR_NODE_RESULT', payload: { outcome: 'ACCEPTED' } },
  ]);
  cli.run.activeTurn?.abort();
});

it('tells the Test monitor why a blocked Test did not run, and leaves its Test result alone', async () => {
  const cli = await startTestRun({ monitored: true });
  // Nobody may be there to answer, so a choice between setups has to reach the monitor.
  const choice = {
    reason: 'Two testing setups fit this Test.',
    step: 'Say which to use: Playwright in Web E2E, or Vitest in Billing API.',
  };
  await cli.submit({ ...noRun, blocked: choice });

  expect(cli.reports()).toMatchObject([
    {
      reportType: 'MONITOR_NODE_RESULT',
      payload: { nodeId: test.testId, outcome: 'NOT_RUN', ...choice },
    },
  ]);
  await expect(settleInTestMonitor(cli.reports()[0]!['payload'])).resolves.toEqual({
    accept: false,
    outcome: 'NOT_RUN',
    ...choice,
  });
  cli.run.activeTurn?.abort();
});

it('asks the person which setup to use in a single run', async () => {
  const cli = await startTestRun();

  expect(cli.prompt).toContain('ask_test_runner_question');
  cli.run.activeTurn?.abort();
});

it('records Setup needed for the missing setup, not the blocker, when the person stops', async () => {
  const cli = await showSetupCardInTestRun();
  const settle = vi.spyOn(cli.run, 'admitTestSetupRun').mockResolvedValue();
  await cli.answer({
    choice: 'existing',
    testingServiceId: billingId,
    description: 'Run pnpm test.',
  });
  await cli.submit({ ...noRun, blocked: blocker, setup: { command: 'pnpm test' } });
  await cli.answer({ choice: 'skipped' });

  await vi.waitFor(() => expect(settle).toHaveBeenCalledOnce());
  const { testId, requestId, guidance } = settle.mock.calls[0]![0];
  const stopped = await testRunnerHandler.prepare(
    cli.run.session,
    {
      promptType: 'test_runner',
      testRun: { targetItemId: testId, setupRequestId: requestId, guidance },
    },
    cli.config,
  );
  const reason = 'No Service is recorded as testing Billing API.';
  expect(testRunnerHandler.buildPrompt(stopped.payload)).toContain(reason);

  await cli.submit({ ...noRun, setupNeeded: reason });
  expect(cli.reports()).toMatchObject([
    { payload: { outcome: 'SETUP_NEEDED', failureReason: reason } },
    { payload: { outcome: 'SETUP_NEEDED', reason } },
  ]);
  expect(cli.platformCalls.filter(({ name }) => name === 'create_edge')).toEqual([]);
  cli.run.activeTurn?.abort();
});

it('lets the agent record what tests a Service only after a Test has passed or failed with that setup', async () => {
  const cli = await showSetupCardInTestRun();

  // The closing instruction names one last action per outcome, not two.
  const closing = cli.prompt;
  expect(closing).not.toContain('Finish with create_report');

  // An unanswered card records nothing.
  await expect(cli.submit(noRun)).rejects.toThrow('still waiting');
  expect(cli.reports()).toEqual([]);

  // The blocked report puts the card back at the bottom instead of leaving it where it was.
  expect(cli.posted).toHaveBeenCalledTimes(2);
  expect(cli.cardNow()).toMatchObject({
    requestId: cli.card.requestId,
    idempotencyToken: cli.card.idempotencyToken,
    lead: expect.stringContaining('Still waiting'),
  });
  expect(cli.cardNow()).not.toHaveProperty('answer');
  expect(cli.run.activeTurn?.repliesWithCard).toBe(true);
  expect(cli.updateMessage).not.toHaveBeenCalled();

  await cli.answer({
    choice: 'existing',
    testingServiceId: billingId,
    description: 'Run pnpm test.',
  });
  expect(cli.platformCalls).toEqual([]);

  // A run that cannot start and names no blocker saves nothing until it does.
  await expect(cli.submit({ ...noRun, setup: { command: 'pnpm test' } })).rejects.toThrow(
    'setupNeeded',
  );
  expect(cli.reports()).toEqual([]);
  expect(cli.cardNow()).not.toHaveProperty('run');

  // A blocked run proves nothing: the card gives the person's step and no result is saved.
  await cli.submit({ ...noRun, blocked: blocker, setup: { command: 'pnpm test' } });
  expect(cli.platformCalls).toEqual([]);
  expect(cli.reports()).toEqual([]);
  expect(cli.cardNow()).toMatchObject({
    run: { outcome: 'NOT_RUN', detail: blocker.reason, step: blocker.step },
  });
  expect(cli.cardNow()).not.toHaveProperty('answer');

  // Once it runs, a failed check is still proof. A reply in the conversation keeps the setup
  // chosen on the card, so the agent does not have to name the testing Service again.
  cli.nextTurn();
  await cli.runChecks('FAILED');
  await expect(cli.submit(ran)).rejects.toThrow('setup');
  await cli.submit({ ...ran, setup: { command: 'pnpm test' } });

  // Saving the report records nothing; the agent records the setup as its own last step.
  expect(cli.platformCalls).toEqual([]);
  expect(cli.reports().at(-2)).toMatchObject({ payload: { outcome: 'FAILED' } });
  const reportsBeforeRecording = cli.reports().length;
  const record = () =>
    testRunnerHandler.submissionTools
      .find((candidate) => candidate.name === 'record_test_setup')!
      .execute({ run: cli.run, runId: cli.run.runId, args: { requestId: cli.card.requestId } });

  // A refusal leaves the card answerable; recording again reuses the saved run.
  cli.refusals.push('Tested-by links need a description.');
  await record();
  expect(cli.cardNow()).toMatchObject({ recording: { state: 'FAILED' } });
  expect(cli.platformCalls.filter(({ name }) => name === 'create_edge')).toHaveLength(1);
  await record();
  expect(cli.reports()).toHaveLength(reportsBeforeRecording);

  const links = cli.platformCalls.filter(({ name }) => name === 'create_edge');
  expect(links).toHaveLength(2);
  expect(links[1]!.arguments).toMatchObject({ type: 'TESTED_BY', sourceNodeId: billingId });
  expect(links[1]!.arguments['reasoning']).toMatch(/“Checkout” with `pnpm test`: it failed/);
  expect(cli.platformCalls.some(({ name }) => name === 'edit_work_item')).toBe(false);
  expect(cli.cardNow()).toMatchObject({
    run: { outcome: 'FAILED', command: 'pnpm test', testingServiceId: billingId },
    recording: { state: 'RECORDED' },
  });
  // Every change arrived as a new message; none was edited in place.
  expect(cli.updateMessage).not.toHaveBeenCalled();

  // The setup is recorded, so running the Test again needs no proof of it.
  const recordedCard = cli.cardNow();
  await cli.startAgain();
  await cli.runWholeTest('PASSED');
  await cli.submit({ ...ran, script: cli.script });
  expect(cli.platform.testReports().map(({ payload }) => payload['outcome'])).toEqual([
    'FAILED',
    'PASSED',
  ]);
  expect(cli.cardNow()).toEqual(recordedCard);
  cli.run.activeTurn?.abort();
});

it('records Setup needed at once in a Test monitor, which cannot wait for an answer', async () => {
  const cli = await showSetupCardInTestRun({ monitored: true });

  await cli.submit(noRun);

  const reason = expect.stringContaining('Billing API');
  expect(cli.reports()).toMatchObject([
    { payload: { outcome: 'SETUP_NEEDED', failureReason: reason } },
    { reportType: 'MONITOR_NODE_RESULT', payload: { outcome: 'SETUP_NEEDED', reason } },
  ]);

  const userMessage = 'Set up Playwright in the billing repository.';
  const resumed = await testRunnerHandler.prepare(cli.run.session, { userMessage }, cli.config);
  const prompt = testRunnerHandler.buildPrompt(resumed.payload);
  expect(prompt).toContain(userMessage);
  expect(prompt).toContain(test.testId);
  expect(readPreparedTest(resumed.payload).progress.setupRequestId).toBe(cli.card.requestId);
  cli.run.activeTurn?.abort();
});

it('runs a blocked Test again with the corrected setup', async () => {
  const cli = await showSetupCardInTestRun();
  const proofRun = (guidance: string) =>
    testRunnerHandler.prepare(
      cli.run.session,
      {
        promptType: 'test_runner',
        testRun: { targetItemId: test.testId, setupRequestId: cli.card.requestId, guidance },
      },
      cli.config,
    );
  await cli.answer({ choice: 'needs_setup' });
  await cli.submit({ ...noRun, setupNeeded: 'Billing API has no test runner.' });

  const corrected = await proofRun('Sign in with the project setup.');

  expect(readPreparedTest(corrected.payload).progress).toMatchObject({
    conclusion: null,
    test: { guidance: 'Sign in with the project setup.' },
  });
  cli.run.activeTurn?.abort();
});

describe("running the Test's script outside the sandbox", () => {
  const startScriptRun = async (options: { monitored?: boolean } = {}) => {
    const folder = await mkdtemp(join(tmpdir(), 'heyhey-testing-service-'));
    const cli = await startTestRun({
      ...options,
      places: { services: [{ id: billingId, path: folder }] as AgenticSession['services'] },
    });
    cli.run.createAbortController();
    const runScript = async (args: Record<string, unknown>) =>
      JSON.stringify(
        await cli.tool('run_test_script').execute({ run: cli.run, runId: cli.run.runId, args }),
      );
    const ask = async (command: string) => {
      const asked = await runScript({
        serviceId: billingId,
        command,
        reason: 'It starts another sandbox.',
      });
      expect(cli.posted).not.toHaveBeenCalled();
      await cli.run.toolQuestion.showAfterTurn(cli.run, 'COMPLETED');
      return /tool-question:[0-9a-f-]+/u.exec(asked)![0];
    };
    const card = () => {
      const { data } = cli.posted.mock.calls.at(-1)![0].dto as unknown as {
        data: { uiElements: { payload: AgentQuestionPayload }[] };
      };
      return data.uiElements[0]!.payload;
    };
    const choose = async (option: 0 | 1) => {
      const { requestId, idempotencyToken, questions } = card();
      const { question, options } = questions[0]!;
      await cli.run.toolQuestion.accept(
        { ...scopeOf(cli.run), admitQuestionAnswer: async () => {} },
        {
          requestId,
          idempotencyToken,
          answers: { [question]: options[option]!.label },
          userId: 'user-1',
        },
      );
    };
    const finish = async () => {
      cli.run.abort();
      await rm(folder, { recursive: true });
    };
    return { ...cli, folder, runScript, ask, card, choose, finish };
  };
  const scopeOf = ({ runId, organizationId, projectId }: Run) => ({
    runId,
    organizationId,
    projectId,
  });

  it('shows the command, and runs it once only after the person approves', async () => {
    const { folder, ask, card, choose, runScript, finish } = await startScriptRun();
    const command = 'echo "order 123" | tee -a ran; echo "no receipt" >&2; exit 3';
    const approvalId = await ask(command);

    expect(card().commandApproval).toMatchObject({
      reason: 'It starts another sandbox.',
      command,
      folder,
    });
    await expect(runScript({ approvalId })).rejects.toThrow('has not approved');
    expect(await readdir(folder)).toEqual([]);

    await choose(0);
    const result = await runScript({ approvalId });
    expect(result).toContain('order 123');
    expect(result).toContain('no receipt');
    expect(result).toContain('exited with code 3');

    await expect(runScript({ approvalId })).rejects.toThrow('already used');
    expect(await readFile(join(folder, 'ran'), 'utf8')).toBe('order 123\n');
    await finish();
  });

  it('runs nothing when the person declines', async () => {
    const { folder, ask, choose, runScript, finish } = await startScriptRun();
    const approvalId = await ask('touch ran');
    await choose(1);

    await expect(runScript({ approvalId })).rejects.toThrow('has not approved');
    expect(await readdir(folder)).toEqual([]);
    await finish();
  });

  it('asks nothing and runs nothing in a Test monitor', async () => {
    const { folder, posted, runScript, finish } = await startScriptRun({ monitored: true });
    const result = await runScript({
      serviceId: billingId,
      command: 'touch ran',
      reason: 'It starts another sandbox.',
    });

    expect(result).toContain('blocked');
    expect(posted).not.toHaveBeenCalled();
    expect(await readdir(folder)).toEqual([]);
    await finish();
  });

  it('stops the script and everything it started when the run is stopped', async () => {
    const { folder, run, ask, choose, runScript, finish } = await startScriptRun();
    const approvalId = await ask('sh -c "sleep 3; touch survived" & echo started > ready; wait');
    await choose(0);
    const running = runScript({ approvalId });
    await vi.waitFor(() => readFile(join(folder, 'ready')));

    run.abort();

    expect(await running).toContain('stopped by SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 3_500));
    expect(await readdir(folder)).toEqual(['ready']);
    await finish();
  });
});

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
    await expect(store.block('run', { ...noRun, blocked: blocker })).rejects.toThrow(
      'Submit failureReason instead',
    );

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

describe('a run that saved a video and screenshots', () => {
  const png = Buffer.from('\x89PNG\r\n\x1a\nscreenshot', 'latin1');
  const webm = Buffer.from('\x1a\x45\xdf\xa3video', 'latin1');
  const mp4 = Buffer.from('\x00\x00\x00\x20ftypisomvideo', 'latin1');

  /** Writes a runner's output folder and returns its folder and the files' absolute paths. */
  const saveOutput = async (files: Record<string, Buffer>) => {
    const folder = join(storage!, 'runner-output');
    const paths: string[] = [];
    for (const [name, bytes] of Object.entries(files)) {
      const filePath = join(folder, name);
      await mkdir(join(filePath, '..'), { recursive: true });
      await writeFile(filePath, bytes);
      paths.push(filePath);
    }
    return { folder, paths };
  };
  const reportOf = (cli: Awaited<ReturnType<typeof startTestRun>>) =>
    cli.reports()[0]!['payload'] as TestReportPayload;

  it.each([
    {
      runner: 'Cypress',
      outcome: 'FAILED' as const,
      output: {
        'videos/checkout.cy.ts.mp4': mp4,
        'screenshots/checkout.cy.ts/Checkout -- pays (failed).png': png,
      },
      media: [
        { fileName: 'checkout.cy.ts.mp4', mediaType: 'video/mp4' },
        { fileName: 'Checkout -- pays (failed).png', mediaType: 'image/png' },
      ],
    },
    {
      runner: 'Playwright',
      outcome: 'PASSED' as const,
      output: {
        'checkout-chromium/video.webm': webm,
        'checkout-chromium/test-finished-1.png': png,
      },
      media: [
        { fileName: 'video.webm', mediaType: 'video/webm' },
        { fileName: 'test-finished-1.png', mediaType: 'image/png' },
      ],
    },
  ])(
    'keeps its own copy of $runner output that outlives the output folder',
    async ({ outcome, output, media }) => {
      const cli = await startTestRun();
      const { folder, paths } = await saveOutput(output);
      await cli.runChecks(outcome);
      await cli.submit({ ...ran, script: cli.script, media: paths });
      await rm(folder, { recursive: true });

      const runId = cli.run.session.agentic_session_id;
      const report = reportOf(cli);
      expect(report.media).toMatchObject({ runId, machineId: 'machine-1', files: media });
      expect(JSON.stringify(cli.reports())).not.toContain(storage);
      const kept = await Promise.all(
        report.media!.files.map(async ({ mediaId }) =>
          readFile((await new RunAttachmentStore().findById(runId, mediaId!))!),
        ),
      );
      expect(kept).toEqual(Object.values(output));
    },
  );

  it('still records the report when a file cannot be kept, and tells the agent which', async () => {
    const cli = await startTestRun();
    const { folder, paths } = await saveOutput({
      'video.webm': webm,
      'fake.png': Buffer.from('not an image'),
      'trace.zip': Buffer.from('PK'),
    });
    await cli.runChecks('PASSED');
    const result = await cli.submit({
      ...ran,
      script: cli.script,
      media: [join(folder, 'deleted.png'), ...paths],
    });

    expect(reportOf(cli).media!.files).toEqual([
      { mediaId: null, fileName: 'deleted.png', mediaType: 'image/png' },
      { mediaId: expect.any(String), fileName: 'video.webm', mediaType: 'video/webm' },
      { mediaId: null, fileName: 'fake.png', mediaType: 'image/png' },
    ]);
    const told = JSON.stringify(result.content);
    expect(told).toContain('deleted.png');
    expect(told).toContain('fake.png');
    expect(told).toContain('trace.zip');
  });

  it('saves nothing more when a saved result is submitted again', async () => {
    const cli = await startTestRun();
    const { folder, paths } = await saveOutput({ 'video.webm': webm });
    await cli.runChecks('PASSED');
    const submission = { ...ran, script: cli.script, media: paths };
    await cli.submit(submission);
    const saved = structuredClone(cli.platform.saved);
    await rm(folder, { recursive: true });
    cli.nextTurn();

    const told = JSON.stringify(await cli.submit(submission));
    expect(told).toContain(`@[report:${saved[0]!.id}|`);
    expect(told).toContain('start_test_run');
    expect(cli.platform.saved).toEqual(saved);
  });

  it('reuses the copies when a result that failed to save is submitted again', async () => {
    const cli = await startTestRun();
    const { folder, paths } = await saveOutput({ 'video.webm': webm });
    await cli.runChecks('PASSED');
    const submission = { ...ran, script: cli.script, media: paths };
    cli.platform.failures.push({ reportType: 'TEST_REPORT', how: 'NOT_SAVED' });
    await expect(cli.submit(submission)).rejects.toThrow('503');
    await rm(folder, { recursive: true });
    cli.restart();
    await cli.submit(submission);

    const [failed, saved] = cli.reports().map(({ payload }) => payload as TestReportPayload);
    expect(failed!.media!.files[0]!.mediaId).not.toBeNull();
    expect(saved!.media).toEqual(failed!.media);
  });

  it('keeps showing an earlier run’s media after later runs', async () => {
    const cli = await startTestRun();
    const keptIn = async ({ payload }: SavedReport) => {
      const { runId, files } = (payload as unknown as TestReportPayload).media!;
      return readFile((await new RunAttachmentStore().findById(runId, files[0]!.mediaId!))!);
    };
    const first = await saveOutput({ 'video.webm': webm });
    await cli.runWholeTest('FAILED');
    await cli.submit({ ...ran, script: cli.script, media: first.paths });
    await cli.startAgain();
    const second = await saveOutput({ 'video.webm': Buffer.concat([webm, Buffer.from(' two')]) });
    await cli.runWholeTest('PASSED');
    await cli.submit({ ...ran, script: cli.script, media: second.paths });

    const [failed, passed] = cli.platform.testReports();
    expect(await keptIn(failed!)).toEqual(webm);
    expect(String(await keptIn(passed!))).toContain('two');
  });
});

describe('an error the run finds in the application', () => {
  const question = {
    header: 'App error',
    question: 'The toolbar covers Place order. File a Bug, or work around it?',
    options: [
      { label: 'File a Bug', description: 'The application gets fixed.' },
      { label: 'Work around it', description: 'Only a workaround: the toolbar still covers it.' },
    ],
  };
  const workaround = 'The toolbar covers Place order, so the script minimises it first.';

  it.each([{ monitored: false }, { monitored: true }])(
    'keeps the failed result while the question waits (Test monitor: $monitored)',
    async ({ monitored }) => {
      const cli = await startTestRun({ monitored });
      await cli.runWholeTest('FAILED');
      await cli.submit({ ...ran, script: cli.script });

      await cli.call('ask_test_runner_question', question);
      await cli.run.toolQuestion.showAfterTurn(cli.run, 'COMPLETED');

      expect(cli.posted).toHaveBeenCalledOnce();
      expect(JSON.stringify(cli.posted.mock.calls[0]![0].dto)).toContain(question.question);
      expect(cli.platform.verdicts().map(({ payload }) => payload['outcome'])).toEqual(['FAILED']);
      cli.run.activeTurn?.abort();
    },
  );

  it('passes a run that used the chosen workaround, and says so in its report and verdict', async () => {
    const cli = await startTestRun();
    await cli.runWholeTest('FAILED');
    await cli.submit({ ...ran, script: cli.script });
    cli.restart();
    await cli.startAgain();
    await cli.runWholeTest('PASSED');
    await cli.call('record_test_check', {
      checkId: 'step-2',
      outcome: 'PASSED',
      detail: 'The order was placed.',
      workaround,
    });
    await cli.submit({ ...ran, script: cli.script });

    const { payload } = cli.platform.testReports()[1]!;
    const stillBroken = expect.stringMatching(/workaround.*still needs fixing.*toolbar covers/su);
    expect(payload).toMatchObject({ outcome: 'PASSED', failureReason: null, summary: stillBroken });
    expect((payload['steps'] as { detail: string }[])[1]!.detail).toEqual(stillBroken);
    expect(cli.platform.verdicts()[1]!.payload).toMatchObject({
      outcome: 'ACCEPTED',
      summary: stillBroken,
    });
    cli.run.activeTurn?.abort();
  });
});

describe('running the Test again in the same session', () => {
  it.each([
    { first: 'FAILED', second: 'PASSED', later: false },
    { first: 'FAILED', second: 'PASSED', later: true },
    { first: 'PASSED', second: 'FAILED', later: false },
    { first: 'PASSED', second: 'FAILED', later: true },
  ] as const)(
    'saves a $second result after a $first one as its own report (in a later Turn: $later)',
    async ({ first, second, later }) => {
      const cli = await startTestRun();
      await cli.runWholeTest(first);
      await cli.submit({ ...ran, script: cli.script });
      const firstReport = structuredClone(cli.platform.testReports()[0]!);
      expect(firstReport.payload['outcome']).toBe(first);

      if (later) {
        cli.restart();
      }
      await expect(cli.record('expected-outcome', second)).rejects.toThrow('start_test_run');
      expect(await cli.startAgain()).toMatchObject({ started: true });
      await cli.runWholeTest(second);
      await cli.submit({ ...ran, script: cli.script });

      const reports = cli.platform.testReports();
      expect(reports).toHaveLength(2);
      expect(reports[0]).toEqual(firstReport);
      expect(reports[1]!.payload['outcome']).toBe(second);
      expect(cli.platform.verdicts().map(({ payload }) => payload['outcome'])).toEqual(
        [first, second].map((outcome) => (outcome === 'PASSED' ? 'ACCEPTED' : 'FAILED')),
      );
      cli.run.activeTurn?.abort();
    },
  );

  it('starts with no checks, so a part that was not run again cannot count as passed', async () => {
    const cli = await startTestRun();
    await cli.runWholeTest('FAILED');
    await cli.submit({ ...ran, script: cli.script });

    await cli.startAgain();
    await cli.registerChecklist();
    await cli.record('expected-outcome', 'PASSED');
    await cli.submit({ ...ran, script: cli.script });

    expect(cli.platform.testReports()[1]!.payload).toMatchObject({
      outcome: 'FAILED',
      steps: [{ outcome: 'NOT_RUN' }, { outcome: 'NOT_RUN' }, { outcome: 'PASSED' }],
    });
    cli.run.activeTurn?.abort();
  });

  it('lets a wrongly recorded check be corrected until the result is submitted', async () => {
    const cli = await startTestRun();
    await cli.runWholeTest('FAILED');
    await cli.record('expected-outcome', 'PASSED', 'The order number was below the fold.');
    await cli.submit({ ...ran, script: cli.script });

    const { outcome, steps } = cli.platform.testReports()[0]!
      .payload as unknown as TestReportPayload;
    expect(outcome).toBe('PASSED');
    expect(steps.at(-1)!.detail).toBe('The order number was below the fold.');
    cli.run.activeTurn?.abort();
  });

  it('runs the Test as it is now when it was edited between runs', async () => {
    const cli = await startTestRun();
    await cli.runWholeTest('FAILED');
    await cli.submit({ ...ran, script: cli.script });
    const edited = {
      ...test,
      testVersion: '2026-11-25T09:00:00.000Z',
      steps: 'Open the cart.',
      expectedOutcome: 'The cart shows one item.',
    };
    cli.platform.test = edited;

    expect(await cli.startAgain()).toMatchObject({
      started: true,
      testVersion: edited.testVersion,
      test: { steps: edited.steps },
    });
    await cli.tool('register_test_checklist').execute({
      run: cli.run,
      runId: cli.run.runId,
      args: { steps: [edited.steps] },
    });
    await cli.record('step-1', 'PASSED');
    await cli.record('expected-outcome', 'PASSED');
    await cli.submit({
      ...ran,
      script: {
        ...cli.script,
        testVersion: edited.testVersion,
        wordingFingerprint: wordingFingerprintOf(edited),
      },
    });

    const [before, after] = cli.platform.testReports();
    expect(before!.payload['testVersion']).toBe(test.testVersion);
    expect(after!.payload).toMatchObject({ testVersion: edited.testVersion, outcome: 'PASSED' });
    cli.run.activeTurn?.abort();
  });

  it('starts nothing for a Test that is behind until someone chooses, then keeps that choice', async () => {
    const cli = await startTestRun();
    await cli.runWholeTest('FAILED');
    await cli.submit({ ...ran, script: cli.script });
    const receipt = { item: test.requirements[0], label: 'Receipt requirement' };
    cli.platform.freshness = { changedItems: [receipt], scriptState: 'CURRENT' };

    const refused = await cli.startAgain();
    expect(refused).toMatchObject({ started: false, changed: ['Receipt requirement'] });
    await expect(cli.record('step-1', 'PASSED')).rejects.toThrow('start_test_run');

    const { revision } = refused;
    expect(await cli.startAgain({ choice: 'RUN_ANYWAY', revision })).toMatchObject({
      started: true,
    });
    await cli.runWholeTest('PASSED');
    await cli.submit({ ...ran, script: cli.script });
    expect(cli.platform.testReports()[1]!.payload['ranAnyway']).toBe(true);

    // Saving a report changes the revision, but nothing more is behind.
    expect(await cli.startAgain()).toMatchObject({ started: true });
    await cli.submit({ ...noRun, blocked: blocker });
    cli.platform.freshness = {
      changedItems: [
        receipt,
        { item: { itemId: billingId, part: 'CONTENT' }, label: 'Cart mockup' },
      ],
      scriptState: 'CURRENT',
    };
    expect(await cli.startAgain()).toMatchObject({ started: false });
    cli.run.activeTurn?.abort();
  });

  it.each([{ monitored: false }, { monitored: true }])(
    'keeps the saved result when a rerun is blocked (in a Test monitor: $monitored)',
    async ({ monitored }) => {
      const cli = await startTestRun({ monitored });
      await cli.runWholeTest('PASSED');
      await cli.submit({ ...ran, script: cli.script });
      const saved = structuredClone(cli.platform.saved);

      await cli.startAgain();
      await cli.submit({ ...noRun, blocked: blocker });
      expect(cli.platform.saved).toEqual(saved);

      cli.nextTurn();
      await cli.runWholeTest('FAILED');
      await cli.submit({ ...ran, script: cli.script });
      expect(cli.platform.testReports()).toHaveLength(2);
      cli.run.activeTurn?.abort();
    },
  );
});

describe('a result that did not save the first time', () => {
  it.each([
    { reportType: 'TEST_REPORT', how: 'NOT_SAVED', restarted: false },
    { reportType: 'TEST_REPORT', how: 'NOT_SAVED', restarted: true },
    { reportType: 'TEST_REPORT', how: 'REPLY_LOST', restarted: false },
    { reportType: 'TEST_REPORT', how: 'REPLY_LOST', restarted: true },
    { reportType: 'MONITOR_NODE_RESULT', how: 'NOT_SAVED', restarted: false },
    { reportType: 'MONITOR_NODE_RESULT', how: 'NOT_SAVED', restarted: true },
  ] as const)(
    'ends with one report when $reportType was $how (after a restart: $restarted)',
    async ({ reportType, how, restarted }) => {
      const cli = await startTestRun();
      // An earlier report with the same outcome must not be mistaken for the one being saved.
      await cli.runWholeTest('PASSED');
      await cli.submit({ ...ran, script: cli.script });
      await cli.startAgain();
      await cli.runWholeTest('PASSED');
      cli.platform.failures.push({ reportType, how });
      await expect(cli.submit({ ...ran, script: cli.script })).rejects.toThrow();

      if (restarted) {
        cli.restart();
      }
      await expect(cli.startAgain()).rejects.toThrow('create_report again');
      await expect(cli.record('step-1', 'FAILED')).rejects.toThrow('create_report again');
      await cli.submit({ ...ran, script: cli.script });

      expect(cli.platform.testReports()).toHaveLength(2);
      expect(cli.platform.verdicts()).toHaveLength(2);
      expect(await cli.startAgain()).toMatchObject({ started: true });
      cli.run.activeTurn?.abort();
    },
  );

  it('keeps the checks when the platform rejects the report, so a corrected one can be sent', async () => {
    const cli = await startTestRun();
    await cli.runWholeTest('PASSED');
    cli.platform.failures.push({ reportType: 'TEST_REPORT', how: 'INVALID' });
    await expect(cli.submit({ ...ran, script: cli.script })).rejects.toThrow();
    await cli.submit({ ...ran, target: 'staging', script: cli.script });

    expect(cli.platform.testReports()).toMatchObject([
      { payload: { outcome: 'PASSED', target: 'staging' } },
    ]);
    cli.run.activeTurn?.abort();
  });

  it('saves one report when the same result is submitted twice at once', async () => {
    const cli = await startTestRun();
    await cli.runWholeTest('PASSED');
    const submission = { ...ran, script: cli.script };
    await Promise.all([cli.submit(submission), cli.submit(submission)]);

    expect(cli.platform.saved).toHaveLength(2);
    cli.run.activeTurn?.abort();
  });
});

describe('a session from before results were tracked', () => {
  /** Rewrites the progress file as the previous version left it. */
  const asSavedBefore = async () => {
    const folder = join(storage!, 'test-run-progress');
    const [file] = await readdir(folder);
    const path = join(folder, file!);
    const { lastTestReport: _report, ...progress } = JSON.parse(await readFile(path, 'utf8'));
    delete progress.conclusion?.saving;
    await writeFile(path, JSON.stringify(progress));
  };

  it('continues a run that had no result yet', async () => {
    const cli = await startTestRun();
    await cli.runChecks('PASSED');
    await asSavedBefore();
    cli.restart();

    await cli.record('expected-outcome', 'PASSED');
    await cli.submit({ ...ran, script: cli.script });
    expect(cli.platform.testReports()).toMatchObject([{ payload: { outcome: 'PASSED' } }]);
    cli.run.activeTurn?.abort();
  });

  it.each([{ next: 'submit' }, { next: 'start' }] as const)(
    'can $next again after a result it cannot tell was saved',
    async ({ next }) => {
      const cli = await startTestRun();
      await cli.runWholeTest('FAILED');
      cli.platform.failures.push({ reportType: 'TEST_REPORT', how: 'NOT_SAVED' });
      await expect(cli.submit({ ...ran, script: cli.script })).rejects.toThrow();
      await asSavedBefore();
      cli.restart();

      await expect(cli.record('step-1', 'PASSED')).rejects.toThrow('start_test_run');
      if (next === 'start') {
        expect(await cli.startAgain()).toMatchObject({ started: true });
        await cli.runWholeTest('PASSED');
      }
      await cli.submit({ ...ran, script: cli.script });
      expect(cli.platform.testReports()).toMatchObject([
        { payload: { outcome: next === 'start' ? 'PASSED' : 'FAILED' } },
      ]);
      cli.run.activeTurn?.abort();
    },
  );
});
