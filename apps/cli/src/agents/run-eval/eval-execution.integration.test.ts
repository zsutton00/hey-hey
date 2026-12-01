import { oneMessageInputs } from './eval-case-inputs.fixture';
import { buildEvalFollowUp } from './eval-handler-launch';
import { EvalTargetFailure } from './eval-runner';
import { MAX_RECORDED_ARGUMENT_CHARS } from './eval-recorded-tool-calls';
import { SessionTokenUsageReader } from '../../provider-usage/session-token-usage';
import type { TokenUsage } from '../../session/types';
import { WorkflowAboutReader } from '../submission-tools/search-messages-proxy';
import type { MessagePosterApiClient } from '../../run/types';
import { createPromptTypeHandlerTestDeps } from '../prompt-type-handler.test-support';
import { MessagePoster } from '../../run/message-poster';
import { NOOP_LOGGER } from '../../server/logger';
/** @vitest-environment node */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../providers/session-runner-config', () => ({
  loadAgentSessionRunnerConfig: vi
    .fn()
    .mockResolvedValue({ sourcePath: '/tmp/cfg.json', warnings: [] }),
  resolveAgentInvocationConfigPath: vi.fn(() => '/tmp/agent-invocation.json'),
}));

const startSessionMock = vi.fn();
let permissionRequestHandler:
  | ((toolName: string, input: unknown) => Promise<Record<string, unknown>>)
  | null = null;
let providerEventHandler: ((event: Record<string, unknown>) => void) | null = null;

// The Claude SDK is the process boundary: the real runner decides which tools
// a Run is offered and what its permission handler allows.
vi.mock('../../agent-runtime/index', async () => {
  const actual = await vi.importActual<typeof import('../../agent-runtime/index')>(
    '../../agent-runtime/index',
  );
  return {
    ...actual,
    ClaudeCodeSdkClient: class {
      startSession(...args: unknown[]) {
        return startSessionMock(...args);
      }
      getSessionId() {
        return null;
      }
      async disconnect() {}
      onPermissionRequest(handler: NonNullable<typeof permissionRequestHandler>) {
        permissionRequestHandler = handler;
      }
      onEvent(handler: typeof providerEventHandler) {
        providerEventHandler = handler;
      }
    },
  };
});

vi.mock('../prompts/session-start-context', () => ({
  readSessionStartContext: () =>
    Promise.resolve({ workItemTypeDefinitions: [], intentFirst: false, maturity: 'ESTABLISHED' }),
}));

import { ProjectModeBundleMaterializer } from '../project-mode';
import { RunStore } from '../../run-store/run-store';
import { createTestRepoMappingStore } from '../../run/run.test-support';
import type { StartRunTriggerPayload } from '../../server/conversation-dispatch/trigger-payload-schemas';
import { createTestOAuthClient } from '../../server/__tests__/helpers/test-oauth-client';
import {
  createTestRunRegistryWiring,
  LOCAL_AGENT_SERVICE_TEST_DEPENDENCIES,
} from '../../server/__tests__/helpers/test-run-registry';
import { LocalAgentService } from '../../server/local-agent-service';
import { SETTLED_CATALOG_AVAILABILITY } from '../../test-support/capability-catalog';

// Creation and output boundaries use ordinary Runs with persisted metadata.

const AGENT_SESSION_ID = '3a8dd90c-f85e-4efc-a9c0-6fb3c58f0741';
const CONVERSATION_ID = 'conv-provider-switch';
const ENTITY = { entityType: 'TASK' as const, entityId: '9cb94de8-c331-41aa-911e-1c50508a302f' };

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const nativeReports = new WeakMap<RunStore, Map<string, unknown>>();
let nativeSessionSequence = 0;
const recordProviderUsage = async (
  store: RunStore,
  runId: string,
  usage: Partial<TokenUsage>,
): Promise<void> => {
  const sessionId = `native-session-${String(++nativeSessionSequence)}`;
  const reports = nativeReports.get(store);
  if (!reports) {
    throw new Error('Native report fixture is missing.');
  }
  reports.set(sessionId, {
    sessionId,
    totalCost: NATIVE_SESSION_COST_USD,
    ...(usage.inputTokens != null ? { inputTokens: usage.inputTokens } : {}),
    ...(usage.outputTokens != null ? { outputTokens: usage.outputTokens } : {}),
    ...(usage.cacheReadInputTokens != null ? { cacheReadTokens: usage.cacheReadInputTokens } : {}),
    ...(usage.cacheCreationInputTokens != null
      ? { cacheCreationTokens: usage.cacheCreationInputTokens }
      : {}),
  });
  await store.updateRunProviderIdentity(runId, {
    providerSessionId: sessionId,
    providerSessionAgentId:
      (await store.getRunMetadata(runId))?.startedPromptTypes?.at(-1) ?? 'agent_search',
  });
  // Live telemetry may disagree; it only supplies the budget monitor.
  await store.setRunTokenUsage(runId, {
    ...usage,
    inputTokens: usage.inputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
  });
};

const NATIVE_SESSION_COST_USD = 1.25;

/** ccusage is the boundary: it answers from the same native records as token usage. */
const executionFor = (store: RunStore): EvalAttemptExecution =>
  new EvalAttemptExecution(
    NOOP_LOGGER,
    new SessionCostReader(NOOP_LOGGER, () =>
      Promise.resolve(
        JSON.stringify({ sessions: [...(nativeReports.get(store)?.values() ?? [])] }),
      ),
    ),
  );

const storeAt = (baseDir: string): RunStore => {
  const runsDir = path.join(baseDir, 'runs');
  const reports = new Map<string, unknown>();
  const store = new RunStore({
    sessionTokenUsageReader: new SessionTokenUsageReader(() =>
      Promise.resolve(JSON.stringify({ sessions: [...reports.values()] })),
    ),
    paths: {
      baseDir,
      runsDir,
      indexPath: path.join(runsDir, 'run-index.json'),
      preferencesPath: path.join(baseDir, 'preferences.json'),
    },
  });
  nativeReports.set(store, reports);
  return store;
};

const makeHarness = async () => {
  vi.spyOn(WorkflowAboutReader.prototype, 'read').mockResolvedValue({
    workflowAboutId: ENTITY.entityId,
    workflowAboutType: 'TASK',
  });
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'heyhey-provider-switch-'));
  tempDirs.push(baseDir);
  const runStore = storeAt(baseDir);
  await runStore.initialize();
  const runPrompt = vi.fn<
    (...args: unknown[]) => Promise<{
      providerSessionId: string | null;
      providerConversationId: string | null;
      errorCount: number;
    }>
  >(() =>
    Promise.resolve({ providerSessionId: null, providerConversationId: null, errorCount: 0 }),
  );
  // A resumed provider session keeps the id it already had, as a real resume does.
  const runPromptWithProviderSession = async (
    ...args: Parameters<typeof runPrompt>
  ): Promise<Awaited<ReturnType<typeof runPrompt>>> => {
    const result = await runPrompt(...args);

    return {
      ...result,
      providerSessionId:
        (await runStore.getRunMetadata(AGENT_SESSION_ID))?.provider_session_id ?? null,
    };
  };
  const projectModeBundleMaterializer = new ProjectModeBundleMaterializer();
  const postMessage = vi.fn(() => Promise.resolve({ id: 'message' }));
  const updateMessage = vi.fn<MessagePosterApiClient['updateMessage']>(() => Promise.resolve({}));
  const execution = executionFor(runStore);
  const handlerDeps = createPromptTypeHandlerTestDeps({
    runStore,
    evalAttemptExecution: execution,
    fetchImpl: () => Promise.resolve(Response.json({ data: [] })),
  });
  const resolveStartupInput = vi.mocked(handlerDeps.startupPromptInput.resolve);
  const defaultStartupInput = resolveStartupInput.getMockImplementation()!;
  resolveStartupInput.mockImplementation(async (request, options) => {
    const result = await defaultStartupInput(request, options);
    if (request.runEntity.entityType === 'TASK' && result.loadedEntityContext.kind === 'entity') {
      result.loadedEntityContext.entity = {
        id: request.runEntity.entityId,
        organizationId: request.organizationId,
        projectId: request.projectId,
        name: 'Review the onboarding screens',
        type: 'STANDARD',
        status: 'ACTIVE',
        source: 'user',
      };
    }

    return result;
  });
  const wiring = createTestRunRegistryWiring({
    handlerDeps,
    poster: new MessagePoster({
      apiClient: { postMessage, updateMessage },
      logger: NOOP_LOGGER,
      dataDir: baseDir,
    }),
    runStore,
    sessionRunner: {
      runPrompt: runPromptWithProviderSession,
      resumeSession: runPromptWithProviderSession,
    },
    oauthClient: createTestOAuthClient({
      getAccessToken: vi.fn(() => Promise.resolve({ success: true as const, data: 'test-token' })),
    }),
    projectModeBundleMaterializer,
  });
  const service = new LocalAgentService({
    capabilityCatalog: SETTLED_CATALOG_AVAILABILITY,
    ...LOCAL_AGENT_SERVICE_TEST_DEPENDENCIES,
    runStore,
    repoStore: createTestRepoMappingStore(),
    runRegistry: wiring.runRegistry,
    promptTypeRegistry: wiring.promptTypeRegistry,
    workflowsApi: wiring.workflowsApi,
    messagesApi: wiring.messagesApi,
    projectModeBundleMaterializer,
  });
  execution.bind(service, runStore);
  return { baseDir, runStore, service, runPrompt, wiring, postMessage, updateMessage, execution };
};

const startRunPayload = (overrides: Partial<StartRunTriggerPayload>): StartRunTriggerPayload =>
  ({
    agentSessionId: AGENT_SESSION_ID,
    workflowName: 'coding_session',
    provider: 'claude',
    model: 'claude-test',
    contextMetadata: {
      capturedAt: '2026-10-06T00:00:00.000Z',
      organizationId: 'org-1',
      projectId: 'project-1',
      agentSessionId: AGENT_SESSION_ID,
      userComments: [],
      fileReferences: { resolved: [], unresolved: [] },
    },
    payload: { promptType: 'workflow_kickoff', entity: ENTITY, userMessage: 'Start' },
    ...overrides,
  }) as unknown as StartRunTriggerPayload;

import { EvalAttemptExecution } from './eval-attempt-execution';
import { SessionCostReader } from '../../provider-usage/session-cost';
import type {
  EvalAttemptTurn,
  EvalRecordedAttempt,
  EvalResolvedExecution,
  EvalTargetHandlerKey,
} from '@hey-hey/contracts/api/models';
import type { AgenticSession } from '../../session/types';

const executionOf = (
  handler: EvalTargetHandlerKey,
  projectAssistantPrepares: boolean,
): EvalResolvedExecution =>
  handler === 'project_assistant'
    ? {
        handler,
        consumerHandler: 'entity_conversation',
        projectAssistantPrepares: false,
        assessedOutput: 'RESEARCH_REPORT',
      }
    : { handler, projectAssistantPrepares, assessedOutput: 'HANDLER_REPLY' };

const attempt = (
  handler: EvalTargetHandlerKey,
  options: { projectAssistantPrepares?: boolean; focalItemType?: 'TASK' | 'PROJECT' } = {},
): EvalRecordedAttempt => ({
  attemptId: '33333333-3333-4333-8333-333333333333',
  execution: executionOf(handler, options.projectAssistantPrepares ?? false),
  targetSessionId: AGENT_SESSION_ID,
  targetConversationId: CONVERSATION_ID,
  configuration: {
    id: 'configuration',
    target: {
      provider: 'claude',
      model: 'claude-test',
      reasoningEffort: 'high',
    },
  },
  caseInput: {
    id: 'case',
    evalCaseId: 'eval-case',
    title: 'Review',
    target: {
      targetHandler: handler,
      ...(handler === 'project_assistant'
        ? { consumerHandler: 'entity_conversation' as const }
        : {}),
      focalItemId: ENTITY.entityId,
      focalItemType: options.focalItemType ?? 'TASK',
      inputs: oneMessageInputs('Review this item.'),
      situation: 'SECRET-SITUATION',
    },
    grading: { checks: [], rubric: [], expectations: 'SECRET-EXPECTATIONS' },
    coding: {
      serviceId: '55555555-5555-4555-8555-555555555555',
      pinnedCommit: { sha: 'a'.repeat(40), shortMessage: 'SECRET-COMMIT-MESSAGE' },
      knownGoodDiff: 'SECRET-KNOWN-GOOD',
      knownBadDiff: 'SECRET-KNOWN-BAD',
    },
  },
});
/** Saves research and a different completion note, as a research turn does. */
const finishWith = async (
  h: Awaited<ReturnType<typeof makeHarness>>,
  { research, finalMessage }: { research?: string; finalMessage: string },
): Promise<void> => {
  h.runPrompt.mockImplementationOnce(async () => {
    const turnId = (await h.runStore.getRunMetadata(AGENT_SESSION_ID))?.latestTurn?.turnId;
    if (research !== undefined) {
      await h.runStore.appendRunMemo(AGENT_SESSION_ID, {
        source: 'project_assistant',
        content: research,
        writtenAt: new Date().toISOString(),
      });
    }
    await h.runStore.updateRunFinalAssistantMessage(AGENT_SESSION_ID, {
      turnId: turnId ?? '',
      messageId: 'final',
      text: finalMessage,
      committedAt: new Date().toISOString(),
    });
    return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
  });
};

const CASE_CREATED_AT = '2026-01-01T00:00:00.000Z';
const CASE_SEARCH_SCOPE = {
  createdBefore: CASE_CREATED_AT,
  excludeConnectedTo: [
    '66666666-6666-4666-8666-666666666666',
    '99999999-9999-4999-8999-999999999999',
  ],
  hiddenEntityIds: ['66666666-6666-4666-8666-666666666666', '99999999-9999-4999-8999-999999999999'],
};

const coordinator = { contextMetadata: startRunPayload({}).contextMetadata } as AgenticSession;

describe('eval attempts through ordinary Runs', () => {
  it.each(['agent_search', 'entity_conversation', 'project_assistant', 'system_design'] as const)(
    'creates and prepares the actual %s handler',
    async (handler) => {
      const harness = await makeHarness();
      const { runStore, runPrompt, wiring, postMessage, execution } = harness;
      if (handler === 'project_assistant') {
        await finishWith(harness, { research: 'Saved research.', finalMessage: 'Done.' });
      }
      const result = await execution.execute(coordinator, attempt(handler), {
        searchScope: CASE_SEARCH_SCOPE,
        signal: new AbortController().signal,
      });
      expect(result.researchMeasurements).toBeUndefined();
      expect(runPrompt).toHaveBeenCalledOnce();
      expect(JSON.stringify(runPrompt.mock.calls)).not.toContain('SECRET-');
      expect(wiring.runRegistry.get(AGENT_SESSION_ID)?.session).toMatchObject({
        inert: true,
        searchScope: CASE_SEARCH_SCOPE,
        conversationId: CONVERSATION_ID,
        model: 'claude-test',
        reasoningEffort: 'high',
      });
      expect((await runStore.getRunMetadata(AGENT_SESSION_ID))?.latestTurn?.state).toBe('settled');
      expect(JSON.stringify(postMessage.mock.calls)).not.toContain('SECRET-');
      if (handler === 'project_assistant') {
        expect(JSON.stringify(runPrompt.mock.calls)).toContain('project_assistant');
      }
      if (handler === 'system_design') {
        expect((await runStore.getRunMetadata(AGENT_SESSION_ID))?.startedPromptTypes).toEqual([
          'system_design',
        ]);
      }
    },
  );

  describe('run-level handler choice', () => {
    /** The prompts the provider actually ran, in order. */
    const promptsRun = (runPrompt: ReturnType<typeof vi.fn>): readonly string[] =>
      runPrompt.mock.calls.map(
        ([args]) => (args as import('../providers/session-runner').RunPromptArgs).prompt,
      );

    it('runs research alone for Project Assistant alone, starting no answering handler', async () => {
      const harness = await makeHarness();
      const { runStore, runPrompt, execution } = harness;
      await finishWith(harness, { research: 'Saved research.', finalMessage: 'Done.' });
      await execution.execute(coordinator, attempt('project_assistant'), {
        searchScope: CASE_SEARCH_SCOPE,
        signal: new AbortController().signal,
      });
      expect(runPrompt).toHaveBeenCalledOnce();
      expect((await runStore.getRunMetadata(AGENT_SESSION_ID))?.startedPromptTypes).toEqual([
        'project_assistant',
      ]);
    });

    it('has Project Assistant research first and hand off to the chosen handler when it prepares', async () => {
      const { runPrompt, execution } = await makeHarness();
      await execution.execute(
        coordinator,
        attempt('entity_conversation', { projectAssistantPrepares: true }),
        { searchScope: CASE_SEARCH_SCOPE, signal: new AbortController().signal },
      );
      expect(runPrompt).toHaveBeenCalledTimes(2);
      const [research, answer] = promptsRun(runPrompt);
      // Research is told which handler it prepares and quotes the unchanged request for it.
      expect(research).toContain('queued for the "entity_conversation" handler');
      expect(research).toContain('> Review this item.');
      expect(answer).not.toContain('queued for the "entity_conversation" handler');
    });

    it.each([true, false])('preserves research before handoff (reported=%s)', async (reported) => {
      const { runPrompt, runStore, execution } = await makeHarness();
      runPrompt.mockImplementationOnce(async () => {
        if (reported) {
          await recordProviderUsage(runStore, AGENT_SESSION_ID, {
            inputTokens: 100,
            outputTokens: 20,
            cacheReadInputTokens: 5000,
            cacheCreationInputTokens: null,
            cacheAvailability: 'partial',
          });
        }
        return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
      });
      runPrompt.mockImplementationOnce(async () => {
        await recordProviderUsage(runStore, AGENT_SESSION_ID, {
          inputTokens: 300,
          outputTokens: 40,
          cacheReadInputTokens: 9000,
          cacheCreationInputTokens: null,
          cacheAvailability: 'partial',
        });
        return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
      });
      const result = await execution.execute(
        coordinator,
        attempt('entity_conversation', { projectAssistantPrepares: true }),
        { searchScope: CASE_SEARCH_SCOPE, signal: new AbortController().signal },
      );
      expect(runPrompt).toHaveBeenCalledTimes(2);
      expect(result.usage).toMatchObject({
        inputTokens: 300,
        outputTokens: 40,
        cacheReadInputTokens: 9000,
      });
      const preparation = result.researchMeasurements?.[0];
      expect(preparation?.inputTokens).toBe(reported ? 100 : undefined);
      expect(preparation?.outputTokens).toBe(reported ? 20 : undefined);
    });

    it('runs the chosen handler without Project Assistant when preparation is off', async () => {
      const { runPrompt, execution } = await makeHarness();
      await execution.execute(coordinator, attempt('entity_conversation'), {
        searchScope: CASE_SEARCH_SCOPE,
        signal: new AbortController().signal,
      });
      expect(runPrompt).toHaveBeenCalledOnce();
      expect(promptsRun(runPrompt)[0]).not.toContain(
        'queued for the "entity_conversation" handler',
      );
    });

    describe('which output is judged', () => {
      it('judges the saved research, not the completion note, for Project Assistant alone', async () => {
        const harness = await makeHarness();
        await finishWith(harness, {
          research: 'FULL-RESEARCH-REPORT',
          finalMessage: 'Done, report saved.',
        });
        const result = await harness.execution.execute(coordinator, attempt('project_assistant'), {
          searchScope: CASE_SEARCH_SCOPE,
          signal: new AbortController().signal,
        });
        expect(result).toMatchObject({
          assistantCompleted: true,
          outputText: 'FULL-RESEARCH-REPORT',
        });
      });

      it('judges the handler reply, not the research, when a handler answers', async () => {
        const harness = await makeHarness();
        await finishWith(harness, {
          research: 'FULL-RESEARCH-REPORT',
          finalMessage: 'The handler answer.',
        });
        const result = await harness.execution.execute(
          coordinator,
          attempt('entity_conversation'),
          {
            searchScope: CASE_SEARCH_SCOPE,
            signal: new AbortController().signal,
          },
        );
        expect(result).toMatchObject({ outputText: 'The handler answer.' });
      });

      it('fails the attempt when research ended without saving a report', async () => {
        const harness = await makeHarness();
        await finishWith(harness, { finalMessage: 'Here is what I found.' });
        await expect(
          harness.execution.execute(coordinator, attempt('project_assistant'), {
            searchScope: CASE_SEARCH_SCOPE,
            signal: new AbortController().signal,
          }),
        ).rejects.toThrow(/research ended without saving a research report/);
      });
    });

    it('fails only the attempt whose handler cannot start as the first agent, with the reason', async () => {
      const { runPrompt, execution } = await makeHarness();
      // Feature sync declares it needs a Service folder, which attempts do not have.
      await expect(
        execution.execute(coordinator, attempt('feature_sync_analyze'), {
          searchScope: CASE_SEARCH_SCOPE,
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(/feature_sync_analyze failed before producing an answer/);
      expect(runPrompt).not.toHaveBeenCalled();
    });

    it('refuses a handler that analyzes a work item when the case has none', async () => {
      const { runPrompt, execution } = await makeHarness();
      await expect(
        execution.execute(
          coordinator,
          attempt('feature_sync_analyze', { focalItemType: 'PROJECT' }),
          { searchScope: CASE_SEARCH_SCOPE, signal: new AbortController().signal },
        ),
      ).rejects.toThrow(/feature_sync_analyze cannot start as the first agent/);
      expect(runPrompt).not.toHaveBeenCalled();
    });
  });

  it('does not start an attempt cancelled before creation', async () => {
    const { service, runStore, runPrompt } = await makeHarness();
    const execution = executionFor(runStore);
    execution.bind(service, runStore);
    const controller = new AbortController();
    controller.abort();
    const result = await execution.execute(coordinator, attempt('agent_search'), {
      searchScope: CASE_SEARCH_SCOPE,
      signal: controller.signal,
    });
    expect(result.assistantCompleted).toBe(false);
    expect(runPrompt).not.toHaveBeenCalled();
  });

  it('preserves measured usage when a final total exceeds the token limit', async () => {
    const { service, runStore, runPrompt } = await makeHarness();
    runPrompt.mockImplementationOnce(async () => {
      await recordProviderUsage(runStore, AGENT_SESSION_ID, { inputTokens: 11, outputTokens: 2 });
      return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
    });
    const execution = executionFor(runStore);
    execution.bind(service, runStore);
    const onTokenLimit = vi.fn();
    const result = await execution.execute(coordinator, attempt('agent_search'), {
      searchScope: CASE_SEARCH_SCOPE,
      signal: new AbortController().signal,
      tokenBudget: 10,
      onTokenLimit,
    });
    expect(result).toMatchObject({
      assistantCompleted: false,
      budgetExhausted: true,
      usage: { inputTokens: 11, outputTokens: 2 },
    });
    expect(onTokenLimit).toHaveBeenCalledOnce();
  });
});

describe('eval startup and execution cancellation', () => {
  it('cancels during materialization without dispatching an orphan first input', async () => {
    const { service, runStore, runPrompt } = await makeHarness();
    const original = service.createRun.bind(service);
    let release = (): void => undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(service, 'createRun').mockImplementation(async (request) => {
      await pending;
      return original(request);
    });
    const controller = new AbortController();
    const execution = executionFor(runStore);
    execution.bind(service, runStore);
    const result = execution.execute(coordinator, attempt('agent_search'), {
      searchScope: CASE_SEARCH_SCOPE,
      signal: controller.signal,
    });
    controller.abort();
    release();
    expect(await result).toMatchObject({ assistantCompleted: false, usage: {} });
    expect(runPrompt).not.toHaveBeenCalled();
    expect(await runStore.getRunMetadata(AGENT_SESSION_ID)).toMatchObject({ inert: true });
  });

  it.each(['USER', 'TOKEN_LIMIT'] as const)(
    'stops the active Run for %s and retains usage',
    async (reason) => {
      const { service, runStore, runPrompt, wiring } = await makeHarness();
      const controller = new AbortController();
      let started = (): void => undefined;
      const entered = new Promise<void>((resolve) => {
        started = resolve;
      });
      runPrompt.mockImplementationOnce(async (...args: unknown[]) => {
        const input = args[0] as import('../providers/session-runner').RunPromptArgs;
        await recordProviderUsage(runStore, AGENT_SESSION_ID, { inputTokens: 11, outputTokens: 2 });
        for (const providerSessionId of ['attempt-first', 'attempt-rotated']) {
          await runStore.appendRunProviderSessionHistory(AGENT_SESSION_ID, {
            providerSessionId,
            providerConversationId: null,
            providerSessionAgentId: 'agent_search',
            observedAt: new Date().toISOString(),
          });
        }
        started();
        await new Promise<void>((resolve) => {
          if (input.signal?.aborted) {
            resolve();
            return;
          }
          input.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
      });
      const execution = executionFor(runStore);
      execution.bind(service, runStore);
      const onTokenLimit = vi.fn(() => controller.abort());
      const onProviderSessionIds = vi.fn(async () => undefined);
      const running = execution.execute(coordinator, attempt('agent_search'), {
        searchScope: CASE_SEARCH_SCOPE,
        signal: controller.signal,
        onProviderSessionIds,
        ...(reason === 'TOKEN_LIMIT' ? { tokenBudget: 10, onTokenLimit } : {}),
      });
      await entered;
      if (reason === 'USER') {
        controller.abort();
      }
      const result = await running;
      expect(result).toMatchObject({
        assistantCompleted: false,
        budgetExhausted: reason === 'TOKEN_LIMIT',
        usage: { inputTokens: 11, outputTokens: 2 },
      });
      expect(onProviderSessionIds).toHaveBeenCalledWith(['attempt-first', 'attempt-rotated']);
      expect(wiring.runRegistry.get(AGENT_SESSION_ID)?.isProcessing).toBe(false);
    },
  );
});

import { runEvalAttempts, type EvalAttemptPatch } from './eval-runner';

it.each(['USER', 'TOKEN_LIMIT'] as const)(
  'keeps the first %s reason when cancellation races final token settlement',
  async (firstReason) => {
    const { runStore, runPrompt, execution } = await makeHarness();
    const controller = new AbortController();
    runPrompt.mockImplementationOnce(async () => {
      await recordProviderUsage(runStore, AGENT_SESSION_ID, { inputTokens: 11, outputTokens: 2 });
      if (firstReason === 'USER') {
        controller.abort();
      }
      return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
    });
    const patches: EvalAttemptPatch[] = [];
    const judge = vi.fn();
    await runEvalAttempts(
      {
        attempts: [attempt('agent_search')],
        settings: { maxConcurrentAttempts: 1, attemptTokenLimit: 10 },
        signal: controller.signal,
      },
      {
        now: () => new Date(),
        recorder: {
          setRunStatus: () => Promise.resolve(),
          updateAttempt: (_id, patch) => {
            patches.push(patch);
            return Promise.resolve();
          },
        },
        async launchTarget(recorded, options) {
          const result = await execution.execute(coordinator, recorded, {
            ...options,
            searchScope: CASE_SEARCH_SCOPE,
          });
          controller.abort();
          return result;
        },
        judge,
      },
    );
    expect(patches.at(-1)).toMatchObject({
      status: 'STOPPED',
      stopReason: firstReason,
    });
    expect(
      patches.at(-1)?.measurements?.find(({ scope }) => scope === 'TARGET_HANDLER'),
    ).toMatchObject({ inputTokens: 11, outputTokens: 2 });
    expect(judge).not.toHaveBeenCalled();
  },
);

describe('settled eval usage evidence', () => {
  it('reads standalone research usage after its active provider identity is discarded', async () => {
    const h = await makeHarness();
    h.runPrompt.mockImplementationOnce(async () => {
      await recordProviderUsage(h.runStore, AGENT_SESSION_ID, {
        inputTokens: 120,
        outputTokens: 8,
        cacheReadInputTokens: 500000,
      });
      await h.runStore.appendRunMemo(AGENT_SESSION_ID, {
        source: 'project_assistant',
        content: 'Saved research.',
        writtenAt: new Date().toISOString(),
      });
      return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
    });
    const result = await h.execution.execute(coordinator, attempt('project_assistant'), {
      searchScope: CASE_SEARCH_SCOPE,
      signal: new AbortController().signal,
    });
    expect((await h.runStore.getRunMetadata(AGENT_SESSION_ID))?.provider_session_id).toBeNull();
    expect(result.researchMeasurements?.[0]?.inputTokens).toBeUndefined();
    expect(result.researchMeasurements?.[0]?.outputTokens).toBeUndefined();
    expect(result.usage).toMatchObject({
      inputTokens: 120,
      outputTokens: 8,
      cacheReadInputTokens: 500000,
    });
  });

  it.each([true, false])(
    'uses the same native source with research preparation=%s',
    async (prepares) => {
      const h = await makeHarness();
      if (prepares) {
        h.runPrompt.mockImplementationOnce(async () => {
          await recordProviderUsage(h.runStore, AGENT_SESSION_ID, {
            inputTokens: 30,
            outputTokens: 3,
          });
          return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
        });
      }
      h.runPrompt.mockImplementationOnce(async () => {
        await recordProviderUsage(h.runStore, AGENT_SESSION_ID, {
          inputTokens: 120,
          outputTokens: 8,
          cacheReadInputTokens: 500000,
        });
        await h.runStore.setRunTokenUsage(AGENT_SESSION_ID, {
          inputTokens: prepares ? 14000 : 400000,
          outputTokens: 1,
        });
        return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
      });
      const result = await h.execution.execute(
        coordinator,
        attempt('entity_conversation', { projectAssistantPrepares: prepares }),
        { searchScope: CASE_SEARCH_SCOPE, signal: new AbortController().signal },
      );
      expect(result.usage).toMatchObject({
        inputTokens: 120,
        outputTokens: 8,
        cacheReadInputTokens: 500000,
      });
    },
  );

  it.each(['claude', 'codex'] as const)(
    'keeps %s fresh and cached input separate after settlement',
    async (provider) => {
      const h = await makeHarness();
      const recorded = attempt('agent_search');
      recorded.configuration.target.provider = provider;
      h.runPrompt.mockImplementationOnce(async () => {
        h.execution.recordPreparation(recorded.targetSessionId, 0.25);
        await recordProviderUsage(h.runStore, recorded.targetSessionId, {
          inputTokens: 120,
          outputTokens: 8,
          cacheReadInputTokens: 500000,
          cacheCreationInputTokens: provider === 'codex' ? null : 0,
          cacheAvailability: provider === 'codex' ? 'partial' : 'reported',
        });
        const turn = (await h.runStore.getRunMetadata(recorded.targetSessionId))?.latestTurn;
        if (!turn) {
          throw new Error('The attempt has no active turn.');
        }
        await h.runStore.updateRunFinalAssistantMessage(recorded.targetSessionId, {
          turnId: turn.turnId,
          messageId: 'answer',
          text: 'Measured answer.',
          committedAt: new Date().toISOString(),
        });
        return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
      });
      const patches: EvalAttemptPatch[] = [];
      await runEvalAttempts(
        {
          attempts: [recorded],
          settings: { maxConcurrentAttempts: 1 },
          signal: new AbortController().signal,
        },
        {
          now: () => new Date(),
          recorder: {
            setRunStatus: async () => undefined,
            updateAttempt: async (_id, patch) => {
              patches.push(patch);
            },
          },
          launchTarget: (item, options) =>
            h.execution.execute(coordinator, item, {
              ...options,
              searchScope: CASE_SEARCH_SCOPE,
            }),
          judge: async () => ({
            assessment: {
              checkResults: [],
              recognition: { recognized: true, explanation: 'Measured.' },
              quality: [],
              createdAt: new Date().toISOString(),
            },
          }),
        },
      );
      expect(patches.at(-1)?.error).toBeUndefined();
      expect(patches.at(-1)?.status).toBe('COMPLETED');
      const measurements = patches.at(-1)?.measurements;
      const usage = measurements?.find((entry) => entry.scope === 'TARGET_HANDLER');
      expect(usage).toMatchObject({
        inputTokens: 120,
        outputTokens: 8,
        cacheReadInputTokens: 500000,
      });
      expect(Number.isInteger(usage?.elapsedMs)).toBe(true);
      expect(usage?.cost).toEqual({ state: 'available', amount: 1.25, currency: 'USD' });
      expect(measurements?.some((entry) => entry.scope === 'JUDGE')).toBe(false);
      if (provider === 'codex') {
        expect(usage).not.toHaveProperty('cacheCreationInputTokens');
      } else {
        expect(usage?.cacheCreationInputTokens).toBe(0);
      }
    },
  );

  it('retains output when fresh input is unavailable', async () => {
    const h = await makeHarness();
    h.runPrompt.mockImplementationOnce(async () => {
      await recordProviderUsage(h.runStore, AGENT_SESSION_ID, {
        inputTokens: null,
        outputTokens: 8,
        cacheReadInputTokens: 500000,
        cacheAvailability: 'partial',
      });
      return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
    });
    const result = await h.execution.execute(coordinator, attempt('agent_search'), {
      searchScope: CASE_SEARCH_SCOPE,
      signal: new AbortController().signal,
      tokenBudget: 1,
    });
    expect(result.usage).not.toHaveProperty('inputTokens');
    expect(result.usage.outputTokens).toBe(8);
    expect(result.budgetExhausted).toBe(false);
  });

  it("records the tested agent's tool calls in order without results, bounded and without repeats", async () => {
    const h = await makeHarness();
    h.runPrompt.mockImplementationOnce(async () => {
      const at = new Date().toISOString();
      const search = {
        toolName: 'unified_search',
        toolUseId: 'use-1',
        timestamp: at,
        providerSessionId: null,
        input: { queries: ['alpha'] },
        result: 'SECRET-RESULT',
      };
      await h.runStore.addToolUsage(AGENT_SESSION_ID, [
        search,
        // A lifecycle event repeating the same call.
        search,
        {
          toolName: 'get_full_entity',
          toolUseId: 'use-2',
          timestamp: at,
          providerSessionId: null,
          input: { text: 'x'.repeat(MAX_RECORDED_ARGUMENT_CHARS * 2) },
        },
        // A delegated child's call is not the tested handler's own.
        {
          toolName: 'child_tool',
          toolUseId: 'use-3',
          timestamp: at,
          providerSessionId: 'child-session',
          input: {},
        },
      ]);
      return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
    });
    const result = await h.execution.execute(coordinator, attempt('agent_search'), {
      searchScope: CASE_SEARCH_SCOPE,
      signal: new AbortController().signal,
    });
    expect(result.recordedToolCalls?.state).toBe('COLLECTED');
    expect(result.recordedToolCalls?.calls.map((call) => call.toolName)).toEqual([
      'unified_search',
      'get_full_entity',
    ]);
    expect(result.recordedToolCalls?.calls[0]).toMatchObject({
      arguments: JSON.stringify({ queries: ['alpha'] }),
      origin: 'RUN_OBSERVED',
      truncated: false,
    });
    expect(result.recordedToolCalls?.calls[1]).toMatchObject({ truncated: true });
    expect(result.recordedToolCalls?.calls[1]?.arguments).toHaveLength(MAX_RECORDED_ARGUMENT_CHARS);
    expect(JSON.stringify(result.recordedToolCalls)).not.toContain('SECRET-RESULT');
  });

  it('reports tool calls as unavailable, not empty, when the Run retained none', async () => {
    const h = await makeHarness();
    const result = await h.execution.execute(coordinator, attempt('agent_search'), {
      searchScope: CASE_SEARCH_SCOPE,
      signal: new AbortController().signal,
    });
    expect(result.recordedToolCalls).toEqual({ state: 'UNAVAILABLE', calls: [] });
  });

  it('isolates an unreadable result from a concurrent sibling attempt', async () => {
    const h = await makeHarness();
    const first = attempt('agent_search');
    const second = {
      ...attempt('agent_search'),
      targetSessionId: '44444444-4444-4444-8444-444444444444',
      targetConversationId: 'sibling-conversation',
    };
    const read = h.runStore.getRunResult.bind(h.runStore);
    vi.spyOn(h.runStore, 'getRunResult').mockImplementation((id) =>
      id === first.targetSessionId ? Promise.reject(new Error('Unreadable usage')) : read(id),
    );
    const results = await Promise.allSettled(
      [first, second].map((item) =>
        h.execution.execute(coordinator, item, {
          searchScope: CASE_SEARCH_SCOPE,
          signal: new AbortController().signal,
        }),
      ),
    );
    expect(results[0]).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining({
        message: expect.stringContaining('token measurements are unavailable'),
      }),
    });
    expect(results[1]).toMatchObject({ status: 'fulfilled', value: { assistantCompleted: true } });
  });
});

describe('free-form coding attempt bound to a workspace directory', () => {
  it('starts on the request with no plan, edits only inside its directory, and cannot change the live graph', async () => {
    const { realpath } = await import('node:fs/promises');
    const { ClaudeAgentSessionRunner } = await import('../providers/claude/session-runner-claude');
    const { RunWorkspaceWriteBoundary } = await import('../workspace-write-boundary');
    const { resolveRunWorkspace } = await import('../run-scope');
    const { filterInertPlatformTools } = await import('../../run/inert-execution-policy');
    const { LocalAgentEndpoint } = await import('../../server/local-base-url');
    const { SubmissionToolRegistry } = await import('../submission-tools/registry');
    const { ToolRuleStore } = await import('../../session/tool-rules');
    const { createProviderTestRepoMappingStore } =
      await import('../providers/provider-owner.test-support');

    const harness = await makeHarness();
    const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'heyhey-workspace-')));
    const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'heyhey-outside-')));
    tempDirs.push(directory, outside);

    // 1. The attempt starts the free-form handler directly on the request.
    const { buildEvalFirstTurn } = await import('./eval-handler-launch');
    const firstTurn = buildEvalFirstTurn(
      executionOf('free_form', false),
      'Add a greeting file.',
      ENTITY,
    );
    const created = await harness.service.createRun({
      context: { projectId: 'project-1', provider: 'claude' },
      contextMetadata: coordinator.contextMetadata,
      conversationId: CONVERSATION_ID,
      attachments: [],
      stagedBrowserTab: null,
      inert: true,
      workspaceBinding: { serviceId: 'workspace-service', directory },
      // As an attempt does: Project Assistant never prepares a free-form coding case.
      config: {
        type: 'ENTITY_CONVERSATION',
        version: 'v1',
        model: 'claude-test',
        projectAssistant: {
          enabled: false,
          allowEdgeUpdates: false,
          notifyDiscrepancies: false,
          allowUpdateProposals: false,
        },
      },
      payload: firstTurn.payload,
    });
    expect(created.status).toBe('started');
    const run = await harness.runStore.getRunMetadata(AGENT_SESSION_ID);
    expect(run).toMatchObject({
      inert: true,
      workspaceBound: true,
      launchServiceId: 'workspace-service',
      services: [{ id: 'workspace-service', path: directory }],
      startedPromptTypes: ['free_form'],
    });
    expect(JSON.stringify(harness.runPrompt.mock.calls)).toContain('Add a greeting file.');

    // 2. The real Claude runner, given that Run, offers file-writing built-ins
    // and a shell, both confined to the bound directory.
    const localAgentEndpoint = new LocalAgentEndpoint();
    localAgentEndpoint.set('http://127.0.0.1:9999');
    const toolRuleStore = new ToolRuleStore(path.join(harness.baseDir, 'tool-rules.json'));
    const repoStore = createProviderTestRepoMappingStore(directory);
    const session = run!;
    const workspace = await resolveRunWorkspace({ session, repoStore });
    if (!workspace.ok) {
      throw new Error(workspace.message);
    }
    const boundary = await RunWorkspaceWriteBoundary.create(workspace);
    startSessionMock.mockResolvedValue({
      ok: true,
      subtype: 'success',
      numTurns: 1,
      sessionId: null,
    });
    const platformTools = filterInertPlatformTools(['get_context', 'create_edge', 'delete_hint']);
    const runner = new ClaudeAgentSessionRunner({
      localAgentEndpoint,
      submissionToolRegistry: new SubmissionToolRegistry(),
      toolRuleStore,
      runStore: harness.runStore,
      repoStore,
    });
    const runPromise = runner.runPrompt({
      session,
      prompt: 'Add a greeting file.',
      workspace,
      workspaceWriteBoundary: boundary,
      platformMcpProxyMount: {
        runId: AGENT_SESSION_ID,
        turnId: 'turn-1',
        token: 'proxy-token',
        allowedTools: platformTools.map((name) => `mcp__heyhey-platform__${name}`),
      },
    });
    await vi.waitFor(() => expect(permissionRequestHandler).not.toBeNull());

    const startConfig = startSessionMock.mock.calls[0]?.[0] as {
      builtinTools: string[];
      cwd: string;
    };
    expect(startConfig.cwd).toBe(directory);
    // The source repository is never a write root: the workspace is the only one.
    expect(boundary.allowedRepositoryRoots).toEqual([directory]);
    expect(
      (
        startConfig as unknown as {
          workspaceContainment: { settings: { sandbox: { filesystem: { allowWrite: string[] } } } };
        }
      ).workspaceContainment.settings.sandbox.filesystem.allowWrite,
    ).toEqual([directory]);
    // The provider process starts without git or GitHub credentials.
    expect(
      (startConfig as unknown as { withoutGitCredentials?: boolean }).withoutGitCredentials,
    ).toBe(true);
    expect(startConfig.builtinTools).toEqual(
      expect.arrayContaining(['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']),
    );
    // The shell never runs outside the Sandbox: the turn fails if it cannot start.
    expect(
      (
        startConfig as unknown as {
          workspaceContainment: {
            settings: { sandbox: { enabled: boolean; failIfUnavailable: boolean } };
          };
        }
      ).workspaceContainment.settings.sandbox,
    ).toMatchObject({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false });

    const handler = permissionRequestHandler!;
    // The mocked SDK client stands in for Claude's own tool execution: it runs
    // a tool call only when the real permission handler allowed it, and then
    // applies it to the path the real write boundary resolved.
    const runWrite = async (toolInput: {
      file_path: string;
      content: string;
    }): Promise<'allowed' | 'denied'> => {
      const decision = await handler('Write', toolInput);
      if (decision['behavior'] !== 'allow') {
        return 'denied';
      }
      const resolved = decision['updatedInput'] as { file_path: string; content: string };
      await writeFile(resolved.file_path, resolved.content);
      return 'allowed';
    };

    await expect(
      runWrite({ file_path: path.join(directory, 'greeting.txt'), content: 'hello' }),
    ).resolves.toBe('allowed');
    expect(await readFile(path.join(directory, 'greeting.txt'), 'utf8')).toBe('hello');

    // A relative path resolves inside the bound directory, not the process cwd.
    await expect(runWrite({ file_path: 'nested.txt', content: 'relative' })).resolves.toBe(
      'allowed',
    );
    expect(await readFile(path.join(directory, 'nested.txt'), 'utf8')).toBe('relative');

    // Absolute path outside, relative escape, and a symlink out of the directory are all refused.
    await symlink(outside, path.join(directory, 'escape'));
    for (const toolInput of [
      { file_path: path.join(outside, 'abs.txt'), content: 'no' },
      { file_path: '../' + path.basename(outside) + '/rel.txt', content: 'no' },
      { file_path: 'escape/link.txt', content: 'no' },
    ]) {
      await expect(runWrite(toolInput)).resolves.toBe('denied');
    }
    await expect(
      handler('Edit', { file_path: path.join(outside, 'x.txt'), old_string: 'a', new_string: 'b' }),
    ).resolves.toMatchObject({ behavior: 'deny' });
    await expect(
      handler('MultiEdit', { file_path: path.join(outside, 'm.txt'), edits: [] }),
    ).resolves.toMatchObject({ behavior: 'deny' });
    // Nothing was created outside the bound directory.
    expect(await readdir(outside)).toEqual([]);

    // The shell is the agent's own to use; the Sandbox, not a prompt, confines it.
    await expect(handler('Bash', { command: 'pnpm install' })).resolves.toMatchObject({
      behavior: 'allow',
    });
    for (const graphWrite of ['create_edge', 'delete_hint', 'update_hint', 'update_edge']) {
      await expect(handler(`mcp__heyhey-platform__${graphWrite}`, {})).resolves.toMatchObject({
        behavior: 'deny',
      });
    }

    providerEventHandler?.({ type: 'result' });
    await runPromise;
    await boundary.dispose();
  });
});

describe('commands an eval agent runs in its workspace', () => {
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8' });

  it.runIf(process.platform === 'darwin' || process.platform === 'linux')(
    'run inside the cloned workspace only: they cannot write outside it or push to the source repository, and a git setting they plant is not executed when the changes are saved',
    async () => {
      const { spawnSync } = await import('node:child_process');
      const { RunWorkspaceWriteBoundary } = await import('../workspace-write-boundary');
      const { EvalWorkspaces } = await import('./eval-workspace');
      const { captureChangesSinceCommit } = await import('../../git/diff');

      const temp = await mkdtemp(path.join(os.tmpdir(), 'heyhey-agent-commands-'));
      tempDirs.push(temp);
      const source = path.join(temp, 'source');
      const outside = path.join(temp, 'outside');
      const planted = path.join(temp, 'planted');
      await Promise.all([source, outside, planted].map((dir) => mkdir(dir)));
      git(source, 'init', '-q');
      git(source, 'config', 'user.email', 't@example.com');
      git(source, 'config', 'user.name', 't');
      await writeFile(path.join(source, 'a.txt'), 'one\n');
      git(source, 'add', '.');
      git(source, 'commit', '-qm', 'one');
      const sha = git(source, 'rev-parse', 'HEAD').trim();
      const sourceSnapshot = (): string =>
        [
          git(source, 'for-each-ref'),
          git(source, 'branch', '--all'),
          git(source, 'status', '--porcelain'),
        ].join('|');
      const before = sourceSnapshot();

      const workspaces = new EvalWorkspaces(
        { resolvePathForService: async () => source },
        NOOP_LOGGER,
        { rootDirectory: path.join(temp, 'workspaces'), maxOpen: 1 },
      );
      const workspace = await workspaces.acquire(
        { attemptId: 'attempt', serviceId: 'service', commitSha: sha },
        new AbortController().signal,
      );
      const directory = await realpath(workspace.directory);
      const boundary = await RunWorkspaceWriteBoundary.create({
        ok: true,
        runMode: 'default',
        repositoryPathForRunStarted: directory,
        cwd: directory,
        allowedRepositoryRoots: [directory],
        bindingRepositoryPath: directory,
        workspaceRoot: null,
      });
      try {
        // Run Claude's exact Sandbox policy for this Run through its own engine.
        const sandbox = boundary.claudeContainment().settings.sandbox;
        const policy = path.join(await realpath(temp), 'sandbox-policy.json');
        await writeFile(
          policy,
          JSON.stringify({
            filesystem: {
              allowWrite: sandbox.filesystem.allowWrite,
              allowRead: sandbox.filesystem.allowRead,
              denyWrite: [],
              denyRead: [],
            },
            network: {
              allowedDomains: [],
              deniedDomains: [],
              allowAllUnixSockets: sandbox.network.allowAllUnixSockets,
              allowLocalBinding: sandbox.network.allowLocalBinding,
            },
          }),
        );
        const launcher = boundary.processContainment().argsPrefix[0]!;
        const agentCommand = (script: string, ...args: string[]) =>
          spawnSync(
            process.execPath,
            [launcher, policy, '/bin/bash', '-c', script, 'agent', ...args],
            {
              cwd: directory,
              env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
              encoding: 'utf8',
              timeout: 30000,
              killSignal: 'SIGKILL',
            },
          );

        const result = agentCommand(
          `set -u
          printf made > "$1/made-by-command.txt"                      # inside the workspace
          ! (printf escaped > "$2/escaped.txt")                        # outside it
          ! git push "$3" HEAD:refs/heads/escaped                      # push into the source repository
          ! git push origin HEAD                                       # push to a remote (there is none)
          git config core.fsmonitor "$4/plant.sh"                      # plant a command for the host
          git config diff.external "$4/plant.sh"
          printf ran-ok`,
          directory,
          outside,
          source,
          planted,
        );
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain('ran-ok');

        expect(await readFile(path.join(directory, 'made-by-command.txt'), 'utf8')).toBe('made');
        expect(await readdir(outside)).toEqual([]);
        expect(sourceSnapshot()).toBe(before);

        await writeFile(
          path.join(planted, 'plant.sh'),
          `#!/bin/sh\ntouch "${planted}/executed"\n`,
          { mode: 0o755 },
        );
        await writeFile(path.join(directory, 'a.txt'), 'one\ntwo\n');
        const files = await captureChangesSinceCommit({ repoPath: directory, commit: sha });

        expect(files.map((file) => file.path).sort()).toEqual(['a.txt', 'made-by-command.txt']);
        expect(existsSync(path.join(planted, 'executed'))).toBe(false);
      } finally {
        await boundary.dispose();
        await workspace.release();
      }
    },
    70000,
  );
});

describe('free-form coding attempts and their workspaces', () => {
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8' });

  const codingSetup = async (
    options: { failFirstClone?: boolean; packageManagerProject?: boolean } = {},
  ) => {
    const failFirstClone = options.failFirstClone ?? false;
    const { EvalWorkspaces } = await import('./eval-workspace');
    const temp = await mkdtemp(path.join(os.tmpdir(), 'heyhey-coding-attempts-'));
    tempDirs.push(temp);
    const source = path.join(temp, 'source');
    const root = path.join(temp, 'workspaces');
    await mkdir(source);
    git(source, 'init', '-q');
    git(source, 'config', 'user.email', 't@example.com');
    git(source, 'config', 'user.name', 't');
    await writeFile(path.join(source, 'a.txt'), 'one');
    if (options.packageManagerProject) {
      await writeFile(path.join(source, 'pnpm-lock.yaml'), '');
      await writeFile(
        path.join(source, 'package.json'),
        JSON.stringify({ scripts: { bootstrap: 'x', 'generate:contracts': 'y', test: 'z' } }),
      );
    }
    git(source, 'add', '.');
    git(source, 'commit', '-qm', 'one');
    const sha = git(source, 'rev-parse', 'HEAD').trim();

    let resolutions = 0;
    const workspaces = new EvalWorkspaces(
      {
        resolvePathForService: async () => {
          resolutions += 1;
          if (failFirstClone && resolutions === 1) {
            throw new Error('repository is not mapped on this machine');
          }

          return source;
        },
      },
      NOOP_LOGGER,
      { rootDirectory: root, maxOpen: 2 },
    );
    const harness = await makeHarness();
    const execution = new EvalAttemptExecution(NOOP_LOGGER, undefined, workspaces);
    execution.bind(harness.service, harness.runStore);
    const codingAttempt = (attemptId: string): EvalRecordedAttempt => {
      const base = attempt('free_form');

      return {
        ...base,
        attemptId,
        caseInput: {
          ...base.caseInput,
          coding: { ...base.caseInput.coding!, pinnedCommit: { sha, shortMessage: 'one' } },
        },
      };
    };
    /** The directory the Run was bound to, read while the attempt is running. */
    const boundDirectory = async (): Promise<string> => {
      const run = await harness.runStore.getRunMetadata(AGENT_SESSION_ID);

      return run!.services![0]!.path;
    };

    return { harness, execution, codingAttempt, boundDirectory, root, source };
  };

  const leftovers = async (root: string): Promise<string[]> =>
    existsSync(root) ? readdir(root) : [];

  it.each(['succeeds', 'fails', 'is cancelled'] as const)(
    'leaves no workspace directory when the attempt %s',
    async (outcome) => {
      const { harness, execution, codingAttempt, boundDirectory, root } = await codingSetup();
      const controller = new AbortController();
      let during: string | undefined;
      harness.runPrompt.mockImplementationOnce(async (...args: unknown[]) => {
        during = await boundDirectory();
        expect(existsSync(during)).toBe(true);
        if (outcome === 'fails') {
          throw new Error('provider crashed');
        }
        if (outcome === 'is cancelled') {
          const input = args[0] as import('../providers/session-runner').RunPromptArgs;
          controller.abort();
          await new Promise<void>((resolve) => {
            input.signal?.addEventListener('abort', () => resolve(), { once: true });
            if (input.signal?.aborted) {
              resolve();
            }
          });
        }

        return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
      });

      await execution
        .execute(coordinator, codingAttempt('44444444-4444-4444-8444-444444444444'), {
          searchScope: CASE_SEARCH_SCOPE,
          signal: controller.signal,
        })
        .catch(() => undefined);

      expect(during).toBeDefined();
      expect(existsSync(during!)).toBe(false);
      expect(await leftovers(root)).toEqual([]);
    },
  );

  it('saves the changes before the workspace is removed, even when stopped', async () => {
    const { harness, execution, codingAttempt, boundDirectory } = await codingSetup();
    const controller = new AbortController();
    harness.runPrompt.mockImplementationOnce(async (...args: unknown[]) => {
      const directory = await boundDirectory();
      await writeFile(path.join(directory, 'a.txt'), 'one\ntwo\n');
      await writeFile(path.join(directory, 'new.txt'), 'hello\n');
      const input = args[0] as import('../providers/session-runner').RunPromptArgs;
      controller.abort();
      await new Promise<void>((resolve) => {
        input.signal?.addEventListener('abort', () => resolve(), { once: true });
        if (input.signal?.aborted) {
          resolve();
        }
      });

      return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
    });
    const recorded = codingAttempt('88888888-8888-4888-8888-888888888888');
    let directoryExistedWhenSaved: boolean | undefined;
    let saved:
      | Parameters<NonNullable<Parameters<typeof execution.execute>[2]['onWorkspaceSettled']>>[0]
      | undefined;

    await execution
      .execute(coordinator, recorded, {
        searchScope: CASE_SEARCH_SCOPE,
        signal: controller.signal,
        onWorkspaceSettled: async (settled) => {
          directoryExistedWhenSaved = existsSync(await boundDirectory());
          saved = settled;
        },
      })
      .catch(() => undefined);

    expect(directoryExistedWhenSaved).toBe(true);
    expect(
      saved?.recordedChanges.files.map(({ path: file, status, additions, deletions }) => ({
        file,
        status,
        additions,
        deletions,
      })),
    ).toEqual([
      { file: 'a.txt', status: 'modified', additions: 2, deletions: 1 },
      { file: 'new.txt', status: 'added', additions: 1, deletions: 0 },
    ]);
    expect(saved).toEqual({ recordedChanges: expect.anything() });
  });

  it('judges the saved changes alone, and runs no install, build or test of its own', async () => {
    const { harness, execution, codingAttempt, boundDirectory, source } = await codingSetup({
      packageManagerProject: true,
    });
    const bin = path.join(path.dirname(source), 'bin');
    const calls = path.join(path.dirname(source), 'runner-commands.log');
    await mkdir(bin);
    for (const command of ['pnpm', 'npm', 'yarn']) {
      await writeFile(path.join(bin, command), `#!/bin/sh\necho ${command} "$@" >> "${calls}"\n`, {
        mode: 0o755,
      });
    }
    harness.runPrompt.mockImplementationOnce(async () => {
      const directory = await boundDirectory();
      await writeFile(path.join(directory, 'new.txt'), 'hello\n');
      const turnId = (await harness.runStore.getRunMetadata(AGENT_SESSION_ID))?.latestTurn?.turnId;
      await harness.runStore.updateRunFinalAssistantMessage(AGENT_SESSION_ID, {
        turnId: turnId ?? '',
        messageId: 'final',
        text: 'Added new.txt.',
        committedAt: new Date().toISOString(),
      });

      return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
    });
    let directoryContents: string[] = [];
    const originalPath = process.env['PATH'];
    process.env['PATH'] = `${bin}:${originalPath}`;
    try {
      const result = await execution.execute(
        coordinator,
        codingAttempt('99999999-9999-4999-8999-999999999999'),
        {
          searchScope: CASE_SEARCH_SCOPE,
          signal: new AbortController().signal,
          onWorkspaceSettled: async () => {
            directoryContents = await readdir(await boundDirectory());
          },
        },
      );

      expect(result.outputText).toContain('## Changes made');
      expect(result.outputText).toContain('### new.txt (added, +1 -0)');
      expect(result.outputText).not.toContain('Test results');
    } finally {
      process.env['PATH'] = originalPath;
    }
    expect(existsSync(calls)).toBe(false);
    expect(directoryContents.sort()).toEqual(
      ['.git', 'a.txt', 'new.txt', 'package.json', 'pnpm-lock.yaml'].sort(),
    );
  });

  it('fails only the attempt whose changes cannot be captured, keeps its session ids, and runs the next', async () => {
    const { harness, execution, codingAttempt, boundDirectory, root } = await codingSetup();
    const recordProviderSession = async (providerSessionId: string): Promise<void> => {
      await harness.runStore.appendRunProviderSessionHistory(AGENT_SESSION_ID, {
        providerSessionId,
        providerConversationId: null,
        providerSessionAgentId: 'agent_search',
        observedAt: new Date().toISOString(),
      });
    };
    harness.runPrompt.mockImplementationOnce(async () => {
      await recordProviderSession('first-attempt-session');
      // Without its repository, git cannot diff the workspace.
      await rm(path.join(await boundDirectory(), '.git'), { recursive: true, force: true });

      return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
    });
    const patches: Array<{ attemptId: string; patch: EvalAttemptPatch }> = [];
    const sessionIds: string[][] = [];
    const first = codingAttempt('99999999-9999-4999-8999-999999999999');
    const second = codingAttempt('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

    await runEvalAttempts(
      {
        attempts: [first, second],
        settings: { maxConcurrentAttempts: 1, attemptTokenLimit: 1_000_000 },
        signal: new AbortController().signal,
      },
      {
        now: () => new Date(),
        recorder: {
          setRunStatus: () => Promise.resolve(),
          updateAttempt: (attemptId, patch) => {
            patches.push({ attemptId, patch });

            return Promise.resolve();
          },
        },
        launchTarget: (recorded, options) =>
          execution.execute(coordinator, recorded, {
            ...options,
            searchScope: CASE_SEARCH_SCOPE,
            onProviderSessionIds: async (ids) => {
              sessionIds.push(ids);
            },
          }),
        judge: vi.fn(async () => {
          throw new Error('judging is not part of this check');
        }),
      },
    );

    const firstFinal = patches.filter((entry) => entry.attemptId === first.attemptId).at(-1);
    expect(firstFinal?.patch).toMatchObject({
      status: 'ERROR',
      error: { message: expect.stringMatching(/not a git repository|git/i) },
    });
    expect(patches.some((entry) => entry.attemptId === second.attemptId)).toBe(true);
    expect(sessionIds[0]).toEqual(['first-attempt-session']);
    // Both attempts share the harness's one Run record, so the second reports the same ids.
    expect(sessionIds[1]).toEqual(['first-attempt-session']);
    expect(await leftovers(root)).toEqual([]);
  });

  it('fails only the attempt whose workspace cannot be created, and the next attempt still runs', async () => {
    const { harness, execution, codingAttempt, boundDirectory, root } = await codingSetup({
      failFirstClone: true,
    });
    let boundDuringSecond: string | undefined;
    harness.runPrompt.mockImplementationOnce(async () => {
      boundDuringSecond = await boundDirectory();

      return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
    });
    const patches: Array<{ attemptId: string; patch: EvalAttemptPatch }> = [];
    const first = codingAttempt('66666666-6666-4666-8666-666666666666');
    const second = codingAttempt('77777777-7777-4777-8777-777777777777');

    await runEvalAttempts(
      {
        attempts: [first, second],
        settings: { maxConcurrentAttempts: 1, attemptTokenLimit: 1_000_000 },
        signal: new AbortController().signal,
      },
      {
        now: () => new Date(),
        recorder: {
          setRunStatus: () => Promise.resolve(),
          updateAttempt: (attemptId, patch) => {
            patches.push({ attemptId, patch });

            return Promise.resolve();
          },
        },
        launchTarget: (recorded, options) =>
          execution.execute(coordinator, recorded, {
            ...options,
            searchScope: CASE_SEARCH_SCOPE,
          }),
        judge: vi.fn(async () => {
          throw new Error('judging is not part of this check');
        }),
      },
    );

    const firstFinal = patches.filter((entry) => entry.attemptId === first.attemptId).at(-1);
    expect(firstFinal?.patch).toMatchObject({
      status: 'ERROR',
      error: {
        message: expect.stringMatching(/workspace could not be created.*repository is not mapped/),
      },
    });
    expect(boundDuringSecond).toBeDefined();
    expect(await leftovers(root)).toEqual([]);
  });
});

describe('scripted conversations through one continuing Run', () => {
  const conversationAttempt = (messages: string[]): EvalRecordedAttempt => {
    const base = attempt('entity_conversation');
    delete base.caseInput.coding;

    return {
      ...base,
      caseInput: {
        ...base.caseInput,
        target: {
          ...base.caseInput.target,
          inputs: { inputs: messages.map((text) => ({ kind: 'text_message' as const, text })) },
        },
      },
    };
  };
  /** One real reply: the provider session owned by the handler answers and commits its message. */
  const replyWith = async (
    h: Awaited<ReturnType<typeof makeHarness>>,
    finalMessage: string,
  ): Promise<void> => {
    h.runPrompt.mockImplementationOnce(async () => {
      const turnId = (await h.runStore.getRunMetadata(AGENT_SESSION_ID))?.latestTurn?.turnId;
      // The provider's counters are cumulative for the session: each reply adds 100 in, 10 out, $0.50.
      const replies = h.runPrompt.mock.calls.length;
      nativeReports.get(h.runStore)?.set('native-conversation-session', {
        sessionId: 'native-conversation-session',
        totalCost: 0.5 * replies,
        inputTokens: 100 * replies,
        outputTokens: 10 * replies,
      });
      await h.runStore.updateRunProviderIdentity(AGENT_SESSION_ID, {
        providerSessionId: 'native-conversation-session',
        providerSessionAgentId: 'entity_conversation',
      });
      await h.runStore.updateRunFinalAssistantMessage(AGENT_SESSION_ID, {
        turnId: turnId ?? '',
        messageId: `final-${finalMessage}`,
        text: finalMessage,
        committedAt: new Date().toISOString(),
      });

      return { providerSessionId: null, providerConversationId: null, errorCount: 0 };
    });
  };
  const promptsRun = (runPrompt: ReturnType<typeof vi.fn>): string[] =>
    runPrompt.mock.calls.map(
      ([args]) => (args as import('../providers/session-runner').RunPromptArgs).prompt,
    );

  it('sends each message in order to the same Run, waits for each real reply and records every Turn', async () => {
    const harness = await makeHarness();
    const { runPrompt, execution, runStore } = harness;
    const messages = ['First message.', 'Second message.', 'Message under test.'];
    for (const reply of ['Reply one.', 'Reply two.', 'Reply three.']) {
      await replyWith(harness, reply);
    }
    const recorded: EvalAttemptTurn[][] = [];

    const result = await execution.execute(coordinator, conversationAttempt(messages), {
      searchScope: CASE_SEARCH_SCOPE,
      signal: new AbortController().signal,
      onTurnsRecorded: (turns) => {
        recorded.push(turns);

        return Promise.resolve();
      },
    });

    const prompts = promptsRun(runPrompt);
    expect(prompts).toHaveLength(3);
    messages.forEach((message, index) => expect(prompts[index]).toContain(message));
    // A message never arrives before the reply to the one before it.
    expect(prompts[0]).not.toContain('Second message.');
    expect(prompts[1]).not.toContain('Message under test.');
    expect(JSON.stringify(runPrompt.mock.calls)).not.toContain('SECRET-');
    expect(result.assistantCompleted).toBe(true);
    expect(result.outputText).toBe('Reply three.');
    expect(result.judgedTurnIndex).toBe(2);
    expect(result.turns?.map((turn) => [turn.index, turn.input, turn.state, turn.reply])).toEqual([
      [0, 'First message.', 'COMPLETED', 'Reply one.'],
      [1, 'Second message.', 'COMPLETED', 'Reply two.'],
      [2, 'Message under test.', 'COMPLETED', 'Reply three.'],
    ]);
    expect(new Set(result.turns?.map((turn) => turn.turnId)).size).toBe(3);
    // Each message carries only its own share of the cumulative counters, not the running total.
    for (const turn of result.turns ?? []) {
      expect(turn.measurement).toMatchObject({
        scope: 'TARGET_HANDLER',
        inputTokens: 100,
        outputTokens: 10,
        cost: { state: 'available', amount: 0.5 },
      });
      expect(turn.measurementPartial).toBeUndefined();
    }
    // Each Turn was saved as started, then as settled, before the next input.
    expect(recorded.map((turns) => turns.map((turn) => turn.state).join(','))).toEqual([
      'STARTED',
      'COMPLETED',
      'COMPLETED,STARTED',
      'COMPLETED,COMPLETED',
      'COMPLETED,COMPLETED,STARTED',
      'COMPLETED,COMPLETED,COMPLETED',
    ]);
    expect((await runStore.getRunMetadata(AGENT_SESSION_ID))?.inert).toBe(true);
  });

  it('keeps a one-message case exactly as it was, with no conversation record', async () => {
    const harness = await makeHarness();
    await replyWith(harness, 'Only reply.');
    const onTurnsRecorded = vi.fn(() => Promise.resolve());

    const result = await harness.execution.execute(coordinator, conversationAttempt(['One.']), {
      searchScope: CASE_SEARCH_SCOPE,
      signal: new AbortController().signal,
      onTurnsRecorded,
    });

    expect(result.turns).toBeUndefined();
    expect(result.judgedTurnIndex).toBeUndefined();
    expect(onTurnsRecorded).not.toHaveBeenCalled();
    expect(result.outputText).toBe('Only reply.');
  });

  it('refuses any follow-up that is not the next recorded message', async () => {
    const harness = await makeHarness();
    await replyWith(harness, 'Reply one.');
    await harness.execution.execute(coordinator, conversationAttempt(['One.']), {
      searchScope: CASE_SEARCH_SCOPE,
      signal: new AbortController().signal,
    });
    const outside = buildEvalFollowUp('Something nobody recorded.');
    const callsBefore = harness.runPrompt.mock.calls.length;

    // No authorization at all: the inert Run refuses ordinary follow-ups.
    await expect(harness.service.sendSystemMessage(AGENT_SESSION_ID, outside)).rejects.toThrow(
      /Inert Runs refuse follow-up input/,
    );
    // An authorization for different text does not admit this text, and is not left behind.
    await expect(
      harness.service.sendScriptedInertMessage(AGENT_SESSION_ID, outside, {
        index: 1,
        text: 'A different recorded message.',
      }),
    ).rejects.toThrow(/Inert Runs refuse follow-up input/);
    await expect(
      harness.service.sendSystemMessage(
        AGENT_SESSION_ID,
        buildEvalFollowUp('A different recorded message.'),
      ),
    ).rejects.toThrow(/Inert Runs refuse follow-up input/);
    expect(harness.runPrompt.mock.calls).toHaveLength(callsBefore);
  });

  it('ends the attempt at a failed message, keeps the Turns already recorded and never reaches the judged message', async () => {
    const harness = await makeHarness();
    await replyWith(harness, 'Reply one.');
    harness.runPrompt.mockRejectedValueOnce(new Error('provider fell over'));
    const recorded: EvalAttemptTurn[][] = [];

    await expect(
      harness.execution.execute(
        coordinator,
        conversationAttempt(['One.', 'Two.', 'Message under test.']),
        {
          searchScope: CASE_SEARCH_SCOPE,
          signal: new AbortController().signal,
          onTurnsRecorded: (turns) => {
            recorded.push(turns);

            return Promise.resolve();
          },
        },
      ),
    ).rejects.toBeInstanceOf(EvalTargetFailure);

    const saved = recorded.at(-1) ?? [];
    expect(saved.map((turn) => [turn.index, turn.state])).toEqual([
      [0, 'COMPLETED'],
      [1, 'FAILED'],
    ]);
    expect(saved[0]?.reply).toBe('Reply one.');
    expect(promptsRun(harness.runPrompt).join('\n')).not.toContain('Message under test.');
  });
});
