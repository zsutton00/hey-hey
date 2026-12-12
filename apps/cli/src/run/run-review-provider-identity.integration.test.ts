import { CreateReportTool } from '../agents/submission-tools/create-report-tool';
import { SubmissionToolCorrectableError } from '../agents/submission-tools/types';
import { makeCreateReportProxy } from '../agents/submission-tools/create-report-proxy.test-support';
import { reportChangedFilesTool } from '../agents/submission-tools/report-changed-files-tool';
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PromptTypeRegistry } from '../agents/prompt-type-registry';
import { PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES } from '../agents/prompt-type-registry.test-support';
import {
  createOnCompleteTestDeps,
  createPromptTypeHandlerTestAuth,
  createPromptTypeHandlerTestDeps,
} from '../agents/prompt-type-handler.test-support';
import type { AgentRunResult } from '../agents/providers/session-runner';
import { RunStore } from '../run-store/run-store';
import { LocalAgentService } from '../server/local-agent-service';
import {
  createTestRunRegistryWiring,
  LOCAL_AGENT_SERVICE_TEST_DEPENDENCIES,
} from '../server/__tests__/helpers/test-run-registry';
import { SETTLED_CATALOG_AVAILABILITY } from '../test-support/capability-catalog';
import { LocalAgentEndpoint } from '../server/local-base-url';
import { NOOP_LOGGER } from '../server/logger';
import {
  toRunPromptRequest,
  validateConversationTrigger,
} from '../server/trigger-verification/dispatch';
import { LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import { ChildAgentLauncher } from './child-agent-launcher';
import { MessagePoster } from './message-poster';
import { Run, type RunCollaborators } from './run';
import { RunnerPicker } from './runners/pick-runner';
import { TaskReportChainReader } from '../server/services/task-report-chain-reader';
import {
  SessionReviewReportReader,
  type ReportListClient,
} from '../server/services/session-review-report-reader';
import {
  createRunTestOAuthClient,
  createTestRepoMappingStore,
  createTestRunChangedFilesReader,
  createTestRunEventPublisher,
  createTestRunOwnership,
  createTestSessionRunnerFacade,
} from './run.test-support';

/**
 * Review pressed after free-form coding must post its messages under the
 * reviewer's own provider session, while the Run keeps the implementer's. The
 * reviewer's session joins the Run's history under the Review handler.
 *
 * Real path: the platform `user_message` trigger body the Review button sends
 * → `buildConversationRequest` → `Run.handleMessage` → real registry
 * `code_review` handler → `RunnerPicker` → `SubagentRunner` →
 * `ChildAgentLauncher` → `SubAgent` → Run event ingress → dispatcher →
 * `MessagePoster` → platform message HTTP calls.
 *
 * Faked boundaries only: the provider (a scripted Claude SDK client for the
 * reviewer and a scripted session runner for the implementer), the platform
 * message HTTP client, and the platform MCP / session-start reads.
 *
 * These are controlled-provider assertions. They prove which identity the CLI
 * attributes and persists; they do not inspect a native Claude transcript.
 */

const IMPLEMENTER_SESSION = 'implementer-provider-session';
const REVIEWER_SESSION = 'reviewer-provider-session';
const RUN_ID = 'run-review-identity';

const reviewerSdk = vi.hoisted(() => ({
  startSessionConfigs: [] as Array<Record<string, unknown>>,
  holdCodex: undefined as Promise<void> | undefined,
  codexStartSessionConfigs: [] as Array<Record<string, unknown>>,
  permission: null as
    | null
    | ((tool: string, input: Record<string, unknown>) => Promise<{ behavior: string }>),
  script: null as null | ((emit: (event: Record<string, unknown>) => void) => void | Promise<void>),
}));

vi.mock('../agent-runtime/index', async () => {
  const actual =
    await vi.importActual<typeof import('../agent-runtime/index')>('../agent-runtime/index');
  return {
    ...actual,
    ClaudeCodeSdkClient: class {
      private handler: ((event: Record<string, unknown>) => void) | null = null;
      onEvent(handler: ((event: Record<string, unknown>) => void) | null) {
        this.handler = handler;
      }
      getSessionId = vi.fn().mockReturnValue(REVIEWER_SESSION);
      onPermissionRequest(handler: typeof reviewerSdk.permission) {
        reviewerSdk.permission = handler;
      }
      startSession(config: Record<string, unknown>): Promise<void> {
        reviewerSdk.startSessionConfigs.push(config);
        const emit = (event: Record<string, unknown>) => this.handler?.(event);
        return Promise.resolve(reviewerSdk.script?.(emit));
      }
      disconnect = vi.fn().mockResolvedValue(undefined);
    },
    CodexSdkClient: class {
      private handler:
        | ((event: { method: string; params?: Record<string, unknown> }) => void)
        | null = null;
      onEvent(handler: typeof this.handler) {
        this.handler = handler;
      }
      onServerRequest = vi.fn();
      onTokenUsage = vi.fn();
      getSessionId = vi.fn().mockReturnValue(REVIEWER_SESSION);
      getContextUsage = vi.fn().mockResolvedValue({ totalTokens: 777, maxTokens: 10000 });
      submitClientResponse = vi.fn();
      startSession(config: Record<string, unknown>): Promise<void> {
        reviewerSdk.codexStartSessionConfigs.push(config);
        this.handler?.({ method: 'thread/started', params: { thread: { id: REVIEWER_SESSION } } });
        this.handler?.({
          method: 'item/completed',
          params: { item: { id: 'item-1', type: 'agentMessage', text: 'Review complete.' } },
        });
        this.handler?.({
          method: 'turn/completed',
          params: { turn: { id: 'turn-1', status: 'completed' } },
        });
        return reviewerSdk.holdCodex ?? Promise.resolve();
      }
      disconnect = vi.fn().mockResolvedValue(undefined);
    },
  };
});

vi.mock('../agents/mcp-server-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agents/mcp-server-config')>()),
  buildMcpServerConfig: vi.fn().mockResolvedValue({ mcpServers: {}, allowedTools: [] }),
}));

vi.mock('../agents/prompts/session-start-context', () => ({
  readSessionStartContext: vi.fn().mockResolvedValue({
    workItemTypeDefinitions: [],
    intentFirst: false,
    maturity: 'ESTABLISHED',
  }),
}));

vi.mock('../server/services/run.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/services/run.service')>()),
  validateResolvedPromptReferences: vi.fn().mockResolvedValue(undefined),
}));

const tempDirs: string[] = [];

afterEach(async () => {
  reviewerSdk.startSessionConfigs.length = 0;
  reviewerSdk.codexStartSessionConfigs.length = 0;
  reviewerSdk.script = null;
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A reviewer that narrates once, then finishes, all under its own SDK session. */
const scriptReviewer = (repairPath?: string): void => {
  reviewerSdk.script = async (emit) => {
    emit({ type: 'system', subtype: 'init', session_id: REVIEWER_SESSION });
    if (repairPath) {
      const decision = await reviewerSdk.permission!('Write', {
        file_path: repairPath,
        content: 'required repair',
      });
      expect(decision.behavior).toBe('deny');
    }
    emit({
      type: 'assistant',
      session_id: REVIEWER_SESSION,
      message: { content: [{ type: 'text', text: 'Reading the changed files.' }] },
    });
    emit({
      type: 'assistant',
      session_id: REVIEWER_SESSION,
      message: {
        content: [
          {
            type: 'text',
            text: repairPath
              ? 'Assessment: requirements not fulfilled. Findings: High — persistence is lost on restart; add durable storage. Verification: confirmed by inspection; no repairs applied.'
              : 'Review complete: no issues found.',
          },
        ],
      },
    });
    emit({ type: 'result', subtype: 'success', session_id: REVIEWER_SESSION });
  };
};

interface PersistedWrite {
  kind: 'create' | 'update';
  data: Record<string, unknown>;
}

interface RunSettings {
  model: string;
  reasoningEffort: 'low' | 'medium' | 'high';
}

const makeHarness = async (
  reportTool?: CreateReportTool,
  runSettings?: RunSettings,
  projectMode = false,
  options: {
    sessionReviewReportReader?: SessionReviewReportReader;
    /** Makes the Run task-scoped; the platform's report listing for that Task. */
    task?: { taskId: string; reports: (url: URL) => Record<string, unknown>[] };
  } = {},
) => {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'heyhey-review-identity-'));
  tempDirs.push(baseDir);
  vi.spyOn(os, 'homedir').mockReturnValue(baseDir);
  const runsDir = path.join(baseDir, 'runs');
  const runStore = new RunStore({
    paths: {
      baseDir,
      runsDir,
      indexPath: path.join(runsDir, 'run-index.json'),
      preferencesPath: path.join(baseDir, 'preferences.json'),
    },
  });
  await runStore.initialize();
  const repoDir = path.join(baseDir, 'repo');
  await mkdir(repoDir);
  execFileSync('git', ['init', '--quiet'], { cwd: repoDir });
  // An existing free-form coding Run that already owns the implementer's
  // provider session.
  await runStore.createRun({
    entity: options.task ? { entityType: 'TASK', entityId: options.task.taskId } : null,
    agentic_session_id: RUN_ID,
    services: [{ id: 'service-1', path: repoDir }],
    launchServiceId: 'service-1',
    provider: 'claude',
    provider_session_id: IMPLEMENTER_SESSION,
    provider_conversation_id: null,
    provider_session_agent_id: projectMode ? 'project_mode' : 'coding_freeform',
    ...(projectMode
      ? {
          config: {
            type: 'CODING_SESSION',
            version: 'v2',
            model: 'claude-opus',
            projectModeSelection: {
              schemaVersion: 'project-mode-selection.v1',
              modeId: '11111111-1111-4111-8111-111111111111',
            },
            projectModeSnapshot: {
              schemaVersion: 'project-mode-snapshot.v3',
              modeId: '11111111-1111-4111-8111-111111111111',
              catalogDescription: 'Captured mode',
              applicableWorkItemTypeKeys: ['STANDARD'],
              files: {
                schemaVersion: 'project-mode-files.v1',
                files: { 'MODE.md': 'Retain this mode.' },
              },
              snapshotHash: 'a'.repeat(64),
              projectAssistant: { enabled: false },
              sessionRole: 'implementation',
            },
          },
        }
      : {}),
    ...(runSettings
      ? { model: runSettings.model, reasoningEffort: runSettings.reasoningEffort }
      : {}),
    conversationId: 'conversation-1',
    contextMetadata: {
      organizationId: 'org-1',
      projectId: 'project-1',
      agentSessionId: RUN_ID,
    },
  } as never);
  await runStore.updateRunPromptType(RUN_ID, LocalPromptType.CodingFreeform);
  const session = await runStore.getRun(RUN_ID);
  if (!session) throw new Error('Expected the persisted Run.');

  const logger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn().mockReturnThis(),
  } as unknown as RunCollaborators['logger'];

  // Platform message HTTP boundary: every persisted create/update body.
  const writes: PersistedWrite[] = [];
  let nextMessageId = 0;
  const poster = new MessagePoster({
    apiClient: {
      postMessage: ({ createMessageDto }) => {
        writes.push({
          kind: 'create',
          data: (createMessageDto as { data?: Record<string, unknown> }).data ?? {},
        });
        nextMessageId += 1;
        return Promise.resolve({ data: { data: { id: `message-${String(nextMessageId)}` } } });
      },
      updateMessage: ({ updateMessageDto }) => {
        writes.push({
          kind: 'update',
          data: (updateMessageDto as { data?: Record<string, unknown> }).data ?? {},
        });
        return Promise.resolve({});
      },
    },
    logger: NOOP_LOGGER,
    dataDir: path.join(baseDir, 'message-poster'),
  });

  const promptTypes = new PromptTypeRegistry(PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES);
  const ownership = createTestRunOwnership((promptType) => promptTypes.get(promptType));

  // The implementer resumes the Run's existing provider session.
  const implementerStarts: Array<'mint' | 'resume'> = [];
  const implementerPrompts: string[] = [];
  const live: { run: Run | null } = { run: null };
  const implementerTurn = async (start: 'mint' | 'resume'): Promise<AgentRunResult> => {
    implementerStarts.push(start);
    if (!live.run) throw new Error('The Run is not constructed.');
    live.run.onAgentOutput({
      event: {
        source: 'provider',
        eventType: 'system',
        timestamp: new Date().toISOString(),
        sessionId: IMPLEMENTER_SESSION,
        agentId: 'claude',
        payload: { messageType: 'provider_event' },
      },
    });
    if (live.run.activeTurn?.handler.requiresChangedFileReporting) {
      await reportChangedFilesTool.execute({
        runId: live.run.runId,
        run: live.run,
        args: {
          turnId: live.run.activeTurn.turnId,
          providerSessionId: live.run.providerSessionId,
          changedFiles: [],
        },
      });
    }
    live.run.onAgentOutput({
      event: {
        source: 'provider',
        eventType: 'agent_output',
        timestamp: new Date().toISOString(),
        sessionId: IMPLEMENTER_SESSION,
        agentId: 'claude',
        payload: {
          messageType: 'assistant',
          taskComplete: true,
          summary: JSON.stringify({
            response: 'Implemented the change.',
            changedFiles: [],
          }),
        },
      },
    });
    return Promise.resolve({
      providerSessionId: IMPLEMENTER_SESSION,
      providerConversationId: null,
      errorCount: 0,
    });
  };
  const sessionRunnerFacade = createTestSessionRunnerFacade({
    runPrompt: vi.fn((args: { prompt: string }) => {
      implementerPrompts.push(args.prompt);
      return implementerTurn('mint');
    }),
    resumeSession: vi.fn((args: { prompt?: string }) => {
      implementerPrompts.push(args.prompt ?? '');
      return implementerTurn('resume');
    }),
    discardSession: vi.fn().mockResolvedValue(undefined),
    getContextUsage: vi.fn().mockResolvedValue({ totalTokens: 0, maxTokens: 0 }),
  });

  const platformFetch = (() =>
    Promise.resolve(
      new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )) as unknown as typeof fetch;
  const oauthClient = createRunTestOAuthClient({ success: true, data: 'token' });
  const localAgentEndpoint = new LocalAgentEndpoint();
  localAgentEndpoint.set('http://127.0.0.1:9999');
  const runnerPicker = new RunnerPicker({
    sessionRunnerFacade,
    childAgentLauncher: new ChildAgentLauncher({
      handlerDeps: createPromptTypeHandlerTestDeps(),
      promptTypeRegistry: ownership.promptTypeRegistry,
      repoStore: createTestRepoMappingStore(),
      oauthClient,
      submissionToolRegistry: ownership.submissionToolRegistry,
      localAgentEndpoint,
      logger,
    }),
    oauthClient,
    logger,
    runChangedFilesReader: createTestRunChangedFilesReader(),
    submissionToolRegistry: ownership.submissionToolRegistry,
    localAgentEndpoint,
  });

  const emitProviderIdentity = vi.fn();
  // The platform's Task report listing, read through the real Task seed.
  const taskReportChainReader = (task: NonNullable<typeof options.task>) =>
    new TaskReportChainReader({
      authContext: {
        resolve: () =>
          Promise.resolve({
            accessToken: 'token',
            organizationId: 'org-1',
            userId: 'user-1',
            projectId: 'project-1',
          }),
      },
      apiBaseUrl: 'https://api.example.test/api/v1',
      fetchImpl: ((input: string) =>
        Promise.resolve(
          new Response(JSON.stringify({ data: task.reports(new URL(input)) }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        )) as unknown as typeof fetch,
      logger,
    });
  const buildRun = (persisted: typeof session, hasProviderSession: boolean): Run =>
    new Run(
      {
        runId: RUN_ID,
        organizationId: 'org-1',
        projectId: 'project-1',
        conversationId: 'conversation-1',
        provider: 'claude',
        session: persisted,
        hasProviderSession,
        skipProjectAssistant: true,
      },
      {
        runStore,
        repoStore: createTestRepoMappingStore(),
        poster,
        broadcaster: createTestRunEventPublisher({ emitProviderIdentity }),
        ...ownership,
        baseSubmissionTools: reportTool ? [reportTool] : [],
        handlerDeps: createPromptTypeHandlerTestDeps({
          auth: createPromptTypeHandlerTestAuth('review-identity-token'),
          apiBaseUrl: 'https://api.example.test/api/v1',
          fetchImpl: platformFetch,
          logger,
          ...(options.sessionReviewReportReader
            ? { sessionReviewReportReader: options.sessionReviewReportReader }
            : {}),
        }),
        onCompleteDeps: createOnCompleteTestDeps({
          fetchImpl: platformFetch,
          logger,
          poster,
          runStore,
        }),
        runnerPicker,
        logger,
        ...(options.task ? { taskReportChainReader: taskReportChainReader(options.task) } : {}),
      },
    );
  let run = buildRun(session, true);
  live.run = run;

  /** Recreates the Run from its persisted state, as a CLI restart does. */
  const restart = async (hasProviderSession: boolean): Promise<void> => {
    run.cleanup();
    const persisted = await runStore.getRun(RUN_ID);
    if (!persisted) throw new Error('Expected the persisted Run.');
    run = buildRun(persisted, hasProviderSession);
    live.run = run;
  };

  const code = async (userMessage: string): Promise<void> => {
    await run.handleMessage({
      promptType: LocalPromptType.CodingFreeform,
      payload: { promptType: LocalPromptType.CodingFreeform, userMessage },
      references: { resolved: [], unresolved: [] },
      triggerContext: null,
    });
    await run.awaitIdle();
  };

  /** Presses Review exactly as the platform delivers the Action Capsule trigger. */
  const pressReview = async (focus: string, includeWalkthrough?: boolean): Promise<void> => {
    const request = toRunPromptRequest(
      validateConversationTrigger(
        {
          promptType: 'user_message',
          triggerMessageId: 'trigger-review',
          sourceUserMessageId: 'source-review',
          payload: {
            handlerPromptType: 'code_review',
            userMessage: focus,
            attachments: [],
            ...(includeWalkthrough === undefined ? {} : { includeWalkthrough }),
          },
        } as never,
        ownership.promptTypeRegistry,
      ),
    );
    expect(request.promptType).toBe(LocalPromptType.CodeReview);
    await run.handleMessage({ ...request, triggerContext: null });
    await run.awaitIdle();
  };

  /** A Commit or Review follow-up exactly as the platform delivers it, with the modal's selection. */
  const sendFollowUp = async (
    handlerPromptType: 'commit' | 'code_review',
    runtime?: Record<string, unknown>,
  ): Promise<void> => {
    const request = toRunPromptRequest(
      validateConversationTrigger(
        {
          promptType: 'user_message',
          triggerMessageId: 'trigger-follow-up',
          sourceUserMessageId: 'source-follow-up',
          payload: {
            handlerPromptType,
            userMessage: '',
            attachments: [],
            ...(runtime ? { runtime } : {}),
          },
        } as never,
        ownership.promptTypeRegistry,
      ),
    );
    await run.handleMessage({ ...request, triggerContext: null });
    await run.awaitIdle();
  };

  const writesBy = (promptHandler: string) =>
    writes.filter((write) => write.data['promptHandler'] === promptHandler);

  return {
    get run() {
      return run;
    },
    restart,
    implementerPrompts,
    runStore,
    writes,
    writesBy,
    implementerStarts,
    emitProviderIdentity,
    code,
    pressReview,
    sendFollowUp,
    repoDir,
    submissionToolRegistry: ownership.submissionToolRegistry,
  };
};

describe.each([
  ['with focus text', 'Did the test test the right thing?'],
  ['without focus text', ''],
])('Review after free-form coding (%s)', (_label, focus) => {
  it("persists Review output under the reviewer's provider session and keeps the Run's implementer session", async () => {
    const harness = await makeHarness();
    scriptReviewer();

    await harness.code('Implement the change.');
    await harness.pressReview(focus);

    // Implementation resumed the Run-owned session and was stamped with it.
    expect(harness.implementerStarts).toEqual(['resume']);
    const codingWrites = harness.writesBy(LocalPromptType.CodingFreeform);
    expect(codingWrites.length).toBeGreaterThan(0);
    for (const write of codingWrites) {
      expect(write.data['providerSessionId']).toBe(IMPLEMENTER_SESSION);
    }

    // Review started a fresh provider session: no resume of the implementer's.
    expect(reviewerSdk.startSessionConfigs).toHaveLength(1);
    const [reviewerStart = {}] = reviewerSdk.startSessionConfigs;
    expect(reviewerStart['resume']).toBeUndefined();
    expect(reviewerStart['resumeSessionId']).toBeUndefined();
    expect(JSON.stringify(reviewerStart)).not.toContain(IMPLEMENTER_SESSION);
    if (focus) expect(String(reviewerStart['prompt'])).toContain(focus);

    // Review narration (interstitial) and completion reached the platform.
    const reviewWrites = harness.writesBy(LocalPromptType.CodeReview);
    const responses = reviewWrites.map((write) => String(write.data['response']));
    expect(responses.some((text) => text.startsWith('Reading the changed files.'))).toBe(true);
    expect(responses).toContain('Review complete: no issues found.');

    // Every persisted Review write identifies the reviewer, not the implementer.
    expect(reviewWrites.map((write) => write.data['providerSessionId'])).toEqual(
      reviewWrites.map(() => REVIEWER_SESSION),
    );

    // The Run keeps the implementer's identity, stays resumable on it, and
    // announces only the implementer to the platform.
    expect(harness.run.providerSessionId).toBe(IMPLEMENTER_SESSION);
    expect(harness.run.hasProviderSession).toBe(true);
    expect(
      harness.emitProviderIdentity.mock.calls.map(
        ([identity]) => (identity as { providerSessionId: string }).providerSessionId,
      ),
    ).toEqual([IMPLEMENTER_SESSION]);

    // After a reload the reviewer is a history member under the Review
    // handler, so it can be opened, while the Run's own session is unchanged.
    const persisted = await harness.runStore.getRun(RUN_ID);
    expect(persisted?.provider_session_id).toBe(IMPLEMENTER_SESSION);
    expect(persisted?.provider_session_agent_id).toBe('coding_freeform');
    expect(
      (persisted?.provider_session_history ?? []).map(
        ({ providerSessionId, providerSessionAgentId }) => ({
          providerSessionId,
          providerSessionAgentId,
        }),
      ),
    ).toContainEqual({
      providerSessionId: REVIEWER_SESSION,
      providerSessionAgentId: 'code_review',
    });

    // The context gauge stays on the implementer after a one-off Review.
    expect(harness.run.contextProviderSessionId()).toBe(IMPLEMENTER_SESSION);
  });
});

describe.each(['human', 'automation'])('Review non-editing authority (%s)', (launch) => {
  it('denies a noncanonical in-scope edit through the shared Review handler', async () => {
    const harness = await makeHarness();
    const repair = path.join(harness.repoDir, 'required-regression.ts');
    expect(harness.run.getFileChangeProjection()).toEqual([]);
    scriptReviewer(repair);
    if (launch === 'human') await harness.pressReview('Repair the session defect.');
    else {
      await harness.run.handleMessage({
        promptType: LocalPromptType.CodeReview,
        payload: {},
        references: { resolved: [], unresolved: [] },
        triggerContext: null,
      });
      await harness.run.awaitIdle();
    }
    expect(existsSync(repair)).toBe(false);
    expect(
      harness.writesBy(LocalPromptType.CodeReview).map((write) => String(write.data['response'])),
    ).toContain(
      'Assessment: requirements not fulfilled. Findings: High — persistence is lost on restart; add durable storage. Verification: confirmed by inspection; no repairs applied.',
    );
    const config = reviewerSdk.startSessionConfigs[0];
    expect(config?.['builtinTools']).toEqual(['Read', 'Bash', 'Glob', 'Grep', 'ToolSearch']);
    expect(config?.['workspaceContainment']).toMatchObject({
      settings: {
        sandbox: {
          enabled: true,
          failIfUnavailable: true,
          allowUnsandboxedCommands: false,
          filesystem: { allowWrite: [], denyWrite: [realpathSync(harness.repoDir)] },
        },
      },
    });
    expect(reviewerSdk.startSessionConfigs).toHaveLength(1);
    expect(String(reviewerSdk.startSessionConfigs[0]?.['prompt'])).toContain(
      'No rating authorizes an edit',
    );
    expect(JSON.stringify(reviewerSdk.startSessionConfigs)).not.toContain(
      'request_review_file_scope',
    );
    expect(harness.run.session.reviewFileScopeRequestPresentations).toBeUndefined();
    expect(harness.run.providerSessionId).toBe(IMPLEMENTER_SESSION);
    expect(harness.run.getFileChangeProjection()).toEqual([]);
  });
});

/** The result a Review with nothing to report submits. */
const CLEAN_REVIEW_REPORT = {
  reportType: 'REVIEW',
  audience: 'PROJECT_VISIBLE',
  payload: {
    reportType: 'REVIEW',
    summary: 'The task outcome is met.',
    assessment: {
      taskOutcome: { criterion: 'Task outcome', result: 'MET', evidence: 'Inspected.' },
      acceptanceCriteria: [],
      featureRequirements: [],
    },
    findings: [],
    questions: [],
  },
};

type ReviewSubmission = 'saved' | 'rejected' | 'not submitted';

/** The canonical settled outcome of the Run's latest Turn. */
const latestOutcome = async (harness: Awaited<ReturnType<typeof makeHarness>>) => {
  const latest = (await harness.runStore.getRun(RUN_ID))?.latestTurn;
  return latest?.state === 'settled' ? latest.outcome : undefined;
};

/**
 * A reviewer that submits its report as told, then replies. The platform's
 * answer to the submission is the proxy boundary.
 */
const scriptReportingReviewer = (
  harness: Awaited<ReturnType<typeof makeHarness>>,
  tool: CreateReportTool,
  proxy: ReturnType<typeof makeCreateReportProxy>,
  submission: ReviewSubmission,
): void => {
  reviewerSdk.script = async (emit) => {
    emit({ type: 'system', subtype: 'init', session_id: REVIEWER_SESSION });
    if (submission !== 'not submitted') {
      const execution = { runId: harness.run.runId, run: harness.run, args: CLEAN_REVIEW_REPORT };
      if (submission === 'saved') {
        vi.mocked(proxy.create).mockResolvedValueOnce({
          content: [],
          reportId: `review-${String(reviewerSdk.startSessionConfigs.length)}`,
        });
        await tool.execute(execution);
      } else {
        vi.mocked(proxy.create).mockRejectedValueOnce(
          new SubmissionToolCorrectableError({ reason: 'REVIEW report is invalid', findings: [] }),
        );
        await expect(tool.execute(execution)).rejects.toThrow('REVIEW report is invalid');
      }
    }
    emit({
      type: 'assistant',
      session_id: REVIEWER_SESSION,
      message: { content: [{ type: 'text', text: 'Assessment: the task outcome is met.' }] },
    });
    emit({ type: 'result', subtype: 'success', session_id: REVIEWER_SESSION });
  };
};

describe.each(['human', 'automation'])('Review result settlement (%s)', (launch) => {
  const startReview = async (
    harness: Awaited<ReturnType<typeof makeHarness>>,
    includeWalkthrough: boolean,
  ): Promise<void> => {
    if (launch === 'human') {
      await harness.pressReview('', includeWalkthrough);
      return;
    }
    await harness.run.handleMessage({
      promptType: LocalPromptType.CodeReview,
      payload: { includeWalkthrough },
      references: { resolved: [], unresolved: [] },
      triggerContext: null,
    });
    await harness.run.awaitIdle();
  };
  const missingReportNotices = (harness: Awaited<ReturnType<typeof makeHarness>>) =>
    harness.writes.filter((write) =>
      String(write.data['response']).includes('without saving its Review report'),
    );

  it.each([true, false])(
    'succeeds with no changed files once the report is saved (walkthrough=%s)',
    async (includeWalkthrough) => {
      const proxy = makeCreateReportProxy();
      const tool = new CreateReportTool(proxy);
      const harness = await makeHarness(tool);
      scriptReportingReviewer(harness, tool, proxy, 'saved');

      await startReview(harness, includeWalkthrough);

      const prompt = String(reviewerSdk.startSessionConfigs[0]?.['prompt']);
      expect(prompt.includes('## Guided change explanation')).toBe(includeWalkthrough);

      expect(harness.run.getFileChangeProjection()).toEqual([]);
      expect(vi.mocked(proxy.create).mock.calls[0]?.[0].args).toMatchObject({
        reportType: 'REVIEW',
        schemaVersion: 4,
      });
      expect(await latestOutcome(harness)).toBe('COMPLETED');
      expect(missingReportNotices(harness)).toHaveLength(0);
    },
  );

  it.each(['rejected', 'not submitted'] as const)(
    'fails with the reason when the report is %s, despite the reply',
    async (submission) => {
      const proxy = makeCreateReportProxy();
      const tool = new CreateReportTool(proxy);
      const harness = await makeHarness(tool);
      scriptReportingReviewer(harness, tool, proxy, submission);

      await startReview(harness, false);

      expect(await latestOutcome(harness)).toBe('FAILED');
      expect(missingReportNotices(harness)).toHaveLength(1);
    },
  );

  it("does not accept an earlier Review's report for a later Review", async () => {
    const proxy = makeCreateReportProxy();
    const tool = new CreateReportTool(proxy);
    const harness = await makeHarness(tool);
    scriptReportingReviewer(harness, tool, proxy, 'saved');
    await startReview(harness, false);
    expect(await latestOutcome(harness)).toBe('COMPLETED');

    scriptReportingReviewer(harness, tool, proxy, 'not submitted');
    await startReview(harness, false);

    expect(await latestOutcome(harness)).toBe('FAILED');
  });
});

describe.each(['saved', 'unavailable'] as const)('Review walkthrough persistence: %s', (saving) => {
  it('keeps the universal submission tool callable and completes with findings regardless of saving', async () => {
    const proxy = makeCreateReportProxy();
    vi.mocked(proxy.create).mockImplementation(({ args }) => {
      if (args['reportType'] === 'CHANGE_WALKTHROUGH' && saving === 'unavailable') {
        return Promise.reject(new Error('Saving unavailable'));
      }
      return Promise.resolve({ content: [], reportId: `saved-${String(args['reportType'])}` });
    });
    const tool = new CreateReportTool(proxy);
    const harness = await makeHarness(tool);
    reviewerSdk.script = async (emit) => {
      emit({ type: 'system', subtype: 'init', session_id: REVIEWER_SESSION });
      expect(reviewerSdk.startSessionConfigs.at(-1)?.['allowedTools']).toContain(
        'mcp__heyhey-submission-tools__create_report',
      );
      expect(
        harness.submissionToolRegistry
          .getByRunId(harness.run.runId)
          ?.tools.some((declaration) => declaration.name === 'create_report'),
      ).toBe(true);
      try {
        await tool.execute({
          runId: harness.run.runId,
          run: harness.run,
          args: {
            reportType: 'CHANGE_WALKTHROUGH',
            audience: 'PROJECT_VISIBLE',
            schemaVersion: 2,
            payload: {
              reportType: 'CHANGE_WALKTHROUGH',
              summary: 'Behavior explained',
              targetRunId: '11111111-1111-4111-8111-111111111111',
              steps: [],
            },
          },
        });
      } catch (error) {
        expect(saving).toBe('unavailable');
        expect(String(error)).toContain('Saving unavailable');
      }
      await tool.execute({
        runId: harness.run.runId,
        run: harness.run,
        args: CLEAN_REVIEW_REPORT,
      });
      emit({
        type: 'assistant',
        session_id: REVIEWER_SESSION,
        message: {
          content: [
            {
              type: 'text',
              text: 'Overall: no issues. Change explanation: access is denied by default.',
            },
          ],
        },
      });
      emit({ type: 'result', subtype: 'success', session_id: REVIEWER_SESSION });
    };
    await harness.pressReview('');
    expect(proxy.create).toHaveBeenCalledTimes(2);
    expect(await latestOutcome(harness)).toBe('COMPLETED');
    expect(
      harness.writesBy(LocalPromptType.CodeReview).map((write) => String(write.data['response'])),
    ).toContain('Overall: no issues. Change explanation: access is denied by default.');
    expect(harness.run.activeTurn).toBeNull();
  });
});

describe.each(['code_review', 'commit'] as const)(
  '%s follow-up with a runtime selection',
  (handlerPromptType) => {
    it('returns ordinary replies to the captured project-mode provider session', async () => {
      const harness = await makeHarness(undefined, undefined, true);
      scriptReviewer();
      await harness.code('Continue the captured work.');
      await harness.sendFollowUp(handlerPromptType);
      await harness.code('Continue after the sub-agent.');

      expect(reviewerSdk.startSessionConfigs).toHaveLength(1);
      expect(harness.implementerStarts).toEqual(['resume', 'resume']);
      const writes = harness.writesBy(LocalPromptType.ProjectMode);
      expect(writes.length).toBeGreaterThan(0);
      expect(writes.every((write) => write.data['providerSessionId'] === IMPLEMENTER_SESSION)).toBe(
        true,
      );
      expect(harness.writesBy(LocalPromptType.CodingFreeform)).toHaveLength(0);
      const persisted = await harness.runStore.getRun(RUN_ID);
      expect(persisted?.provider_session_agent_id).toBe('project_mode');
      expect(persisted?.provider_session_id).toBe(IMPLEMENTER_SESSION);
      expect(persisted?.provider_session_history).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            providerSessionAgentId: handlerPromptType,
            providerSessionId: REVIEWER_SESSION,
          }),
        ]),
      );
    });
    const runSettings: RunSettings = { model: 'claude-sonnet-4-6', reasoningEffort: 'high' };

    it("runs the sub-agent on exactly the selection for that Turn and leaves the Run's runtime", async () => {
      const harness = await makeHarness(undefined, runSettings);
      scriptReviewer();

      await harness.sendFollowUp(handlerPromptType, {
        provider: 'claude',
        model: 'claude-haiku-4-5',
        reasoningEffort: 'low',
        fastMode: true,
      });

      expect(reviewerSdk.startSessionConfigs).toHaveLength(1);
      expect(reviewerSdk.startSessionConfigs[0]).toMatchObject({
        model: 'claude-haiku-4-5',
        reasoningEffort: 'low',
        fastMode: true,
      });
      const persisted = await harness.runStore.getRun(RUN_ID);
      expect(persisted).toMatchObject({
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        reasoningEffort: 'high',
      });
      expect(persisted?.fastMode).toBeUndefined();
      expect(harness.run.provider).toBe('claude');
    });

    it('does not fill a field the selection leaves out from the Run', async () => {
      const harness = await makeHarness(undefined, runSettings);
      scriptReviewer();

      await harness.sendFollowUp(handlerPromptType, {
        provider: 'claude',
        model: 'claude-haiku-4-5',
      });

      const [start = {}] = reviewerSdk.startSessionConfigs;
      expect(start['model']).toBe('claude-haiku-4-5');
      expect(start['reasoningEffort']).toBeUndefined();
      expect(start['fastMode']).toBe(false);
    });

    it("uses the Run's current settings when the user made no selection", async () => {
      const harness = await makeHarness(undefined, runSettings);
      scriptReviewer();

      await harness.sendFollowUp(handlerPromptType);

      expect(reviewerSdk.startSessionConfigs).toHaveLength(1);
      expect(reviewerSdk.startSessionConfigs[0]).toMatchObject({
        model: 'claude-sonnet-4-6',
        reasoningEffort: 'high',
        fastMode: false,
      });
    });

    it('switches Context between live, finished and restored sessions with their own costs', async () => {
      const harness = await makeHarness(undefined, runSettings);
      await harness.code('Implement the change.');
      const { runStore } = harness;
      const repoStore = createTestRepoMappingStore();
      const sessionRunnerFacade = createTestSessionRunnerFacade();
      const resume = vi
        .spyOn(sessionRunnerFacade, 'readContextUsageByResume')
        .mockRejectedValue(new Error('unexpected resume'));
      const service = new LocalAgentService({
        capabilityCatalog: SETTLED_CATALOG_AVAILABILITY,
        ...LOCAL_AGENT_SERVICE_TEST_DEPENDENCIES,
        ...createTestRunRegistryWiring({ runStore, repoStore }),
        runStore,
        repoStore,
        sessionRunnerFacade,
        readCcusageSessionJson: async (provider) =>
          JSON.stringify({
            sessions:
              provider === 'codex'
                ? [{ sessionId: REVIEWER_SESSION, costUSD: 3 }]
                : [{ sessionId: IMPLEMENTER_SESSION, costUSD: 1 }],
          }),
      });
      let release!: () => void;
      reviewerSdk.holdCodex = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pending = harness.sendFollowUp(handlerPromptType, {
        provider: 'codex',
        model: 'gpt-5.5',
        reasoningEffort: 'medium',
        fastMode: false,
      });
      const review = () => service.readRunContextUsage(harness.run, REVIEWER_SESSION);
      try {
        await vi.waitFor(() =>
          expect(harness.run.session.provider_session_history).toContainEqual(
            expect.objectContaining({ providerSessionId: REVIEWER_SESSION }),
          ),
        );
        const live = await review();
        resume.mockResolvedValue(live.contextData);
        expect(live).toMatchObject({
          contextData: { totalTokens: 777 },
          cost: { amountUsd: 3 },
        });
        expect(resume).not.toHaveBeenCalled();
      } finally {
        reviewerSdk.holdCodex = undefined;
        release();
        await pending;
      }
      for (const restored of [false, true]) {
        if (restored) {
          await harness.restart(true);
        }
        expect((await review()).cost).toMatchObject({ amountUsd: 3 });
        expect(resume).toHaveBeenLastCalledWith(
          expect.objectContaining({ provider: 'codex' }),
          REVIEWER_SESSION,
        );
        expect(
          (await service.readRunContextUsage(harness.run, IMPLEMENTER_SESSION)).cost,
        ).toMatchObject({ amountUsd: 1 });
        expect(harness.run.provider).toBe('claude');
      }
      expect(resume).toHaveBeenLastCalledWith(
        expect.objectContaining({ provider: 'claude' }),
        IMPLEMENTER_SESSION,
      );
    });

    it("runs on the selected provider when it differs from the Run's, never on the Run's", async () => {
      const harness = await makeHarness(undefined, runSettings);
      scriptReviewer();

      await harness.sendFollowUp(handlerPromptType, {
        provider: 'codex',
        model: 'gpt-5.5',
        reasoningEffort: 'medium',
        fastMode: false,
      });

      expect(reviewerSdk.startSessionConfigs).toHaveLength(0);
      expect(reviewerSdk.codexStartSessionConfigs).toHaveLength(1);
      expect(reviewerSdk.codexStartSessionConfigs[0]).toMatchObject({
        model: 'gpt-5.5',
        effort: 'medium',
        serviceTier: 'default',
      });
      const persisted = await harness.runStore.getRun(RUN_ID);
      expect(persisted?.provider_session_history).toContainEqual(
        expect.objectContaining({ provider: 'codex', providerSessionId: REVIEWER_SESSION }),
      );
      expect(persisted).toMatchObject({ provider: 'claude', model: 'claude-sonnet-4-6' });
      expect(harness.run.provider).toBe('claude');
    });
  },
);

/** A Review result with one confirmed finding, as Review saves it. */
const REVIEW_WITH_FINDING = {
  reportType: 'REVIEW',
  audience: 'PROJECT_VISIBLE',
  schemaVersion: 4,
  payload: {
    reportType: 'REVIEW',
    summary: 'One finding: delegated research launches without discovery.',
    assessment: {
      taskOutcome: { criterion: 'Task outcome', result: 'NOT_MET', evidence: 'Inspected.' },
      acceptanceCriteria: [],
      featureRequirements: [],
    },
    findings: [
      {
        title: 'Delegated research cannot load deferred tools',
        behaviorMismatch: { level: 'HIGH', reason: 'Research stops at the first platform read.' },
        frequency: { level: 'HIGH', reason: 'Every delegated research launch.' },
        productImpact: { level: 'HIGH', reason: 'Planning has no research to work from.' },
        evidence: 'FINDING_BODY_EVIDENCE child-agent-launcher omits ToolSearch.',
        recommendation: 'Grant discovery to delegated research launches.',
      },
    ],
    questions: [],
  },
};

const WALKTHROUGH = {
  reportType: 'CHANGE_WALKTHROUGH',
  audience: 'PROJECT_VISIBLE',
  schemaVersion: 2,
  payload: {
    reportType: 'CHANGE_WALKTHROUGH',
    summary: 'How delegated research now starts.',
    targetRunId: '11111111-1111-4111-8111-111111111111',
    steps: [],
  },
};

interface SavedSessionReport {
  id: string;
  reportType: 'REVIEW' | 'CHANGE_WALKTHROUGH';
  createdAt: string;
  summary: string;
  agentSessionId: string;
}

/**
 * The platform's session report listing: Agent Session and type filters,
 * creation-then-ID order and the continuation boundary, one page at a time.
 */
const platformSessionReports = (saved: SavedSessionReport[], failures = { remaining: 0 }) => {
  const listReports = vi.fn(
    (params: {
      reportType?: string;
      entityId?: string;
      limit?: number;
      afterCreatedAt?: string;
      afterId?: string;
    }) => {
      if (failures.remaining > 0) {
        failures.remaining -= 1;
        return Promise.reject(new Error('Request failed with status code 503'));
      }
      const key = (report: { createdAt: string; id: string }) =>
        `${new Date(report.createdAt).toISOString()}|${report.id}`;
      const boundary =
        params.afterCreatedAt && params.afterId
          ? key({ createdAt: params.afterCreatedAt, id: params.afterId })
          : '';
      const page = saved
        .filter((report) => report.agentSessionId === params.entityId)
        .filter((report) => report.reportType === params.reportType)
        .sort((left, right) => key(left).localeCompare(key(right)))
        .filter((report) => key(report) > boundary)
        .slice(0, params.limit ?? 50);
      return Promise.resolve({
        data: {
          data: page.map((report) => ({
            id: report.id,
            reportType: report.reportType,
            createdAt: report.createdAt,
            audience: 'PROJECT_VISIBLE',
            payload: { reportType: report.reportType, summary: report.summary },
          })),
        },
      });
    },
  );
  const reader = new SessionReviewReportReader({
    authContext: {
      resolve: () =>
        Promise.resolve({
          accessToken: 'token',
          organizationId: 'org-1',
          userId: 'user-1',
          projectId: 'project-1',
        }),
    },
    apiBaseUrl: 'https://api.example.test/api/v1',
    logger: NOOP_LOGGER,
    createClient: () => ({ listReports }) as unknown as ReportListClient,
  });
  return { reader, listReports };
};

/** A reviewer that saves the given reports through create_report, then gives Verification. */
const scriptSavingReviewer = (
  harness: Awaited<ReturnType<typeof makeHarness>>,
  tool: CreateReportTool,
  submissions: ReadonlyArray<Record<string, unknown>>,
): void => {
  reviewerSdk.script = async (emit) => {
    emit({ type: 'system', subtype: 'init', session_id: REVIEWER_SESSION });
    for (const args of submissions) {
      await tool.execute({ runId: harness.run.runId, run: harness.run, args });
    }
    emit({
      type: 'assistant',
      session_id: REVIEWER_SESSION,
      message: { content: [{ type: 'text', text: 'Verification: read the launcher and tests.' }] },
    });
    emit({ type: 'result', subtype: 'success', session_id: REVIEWER_SESSION });
  };
};

/** The platform's answer to each save: its identity and creation time. */
const savingProxy = (saves: Array<{ reportId: string; createdAt: string }>) => {
  const proxy = makeCreateReportProxy();
  vi.mocked(proxy.create).mockImplementation(() => {
    const next = saves.shift();
    if (!next) return Promise.reject(new Error('Unexpected report save.'));
    return Promise.resolve({ content: [], ...next });
  });
  return proxy;
};

const reportListing = (prompt: string) => prompt.split('\n\n---\n\n')[0] ?? '';

const REVIEW_1 = '11111111-0000-4000-8000-000000000001';
const WALKTHROUGH_1 = '11111111-0000-4000-8000-000000000002';
const REVIEW_2 = '11111111-0000-4000-8000-000000000003';

describe("Review's saved reports in later coding replies", () => {
  it('lists Review and walkthrough references on the resumed reply, latest Review marked, without bodies', async () => {
    const proxy = savingProxy([
      { reportId: REVIEW_1, createdAt: '2026-11-30T22:25:52.000Z' },
      { reportId: WALKTHROUGH_1, createdAt: '2026-11-30T22:26:36.000Z' },
      { reportId: REVIEW_2, createdAt: '2026-11-30T23:10:00.000Z' },
    ]);
    const tool = new CreateReportTool(proxy);
    const harness = await makeHarness(tool);

    await harness.code('Implement the change.');
    scriptSavingReviewer(harness, tool, [REVIEW_WITH_FINDING, WALKTHROUGH]);
    await harness.pressReview('', true);
    await harness.code('can you see finding 1?');

    // Review's own reply is still the Verification paragraph only.
    expect(
      harness.writesBy(LocalPromptType.CodeReview).map((write) => String(write.data['response'])),
    ).toContain('Verification: read the launcher and tests.');

    // The first reply after Review resumes the implementer's session and lists both.
    expect(harness.implementerStarts).toEqual(['resume', 'resume']);
    const afterFirstReview = reportListing(harness.implementerPrompts.at(-1) ?? '');
    expect(afterFirstReview).toContain(
      `### REVIEW report — 2026-11-30T22:25:52.000Z (latest Review)\n- reportId: \`${REVIEW_1}\``,
    );
    expect(afterFirstReview).toContain(
      `### CHANGE_WALKTHROUGH report — 2026-11-30T22:26:36.000Z\n- reportId: \`${WALKTHROUGH_1}\``,
    );
    expect(afterFirstReview).toContain(
      'One finding: delegated research launches without discovery.',
    );
    expect(afterFirstReview).toContain('get_report_body');
    expect(harness.implementerPrompts.at(-1)).not.toContain('FINDING_BODY_EVIDENCE');

    // A later Review is given the same reports it always was: none of Review's.
    scriptSavingReviewer(harness, tool, [REVIEW_WITH_FINDING]);
    await harness.pressReview('');
    const secondReviewPrompt = String(reviewerSdk.startSessionConfigs.at(-1)?.['prompt']);
    expect(secondReviewPrompt).not.toContain(REVIEW_1);
    expect(secondReviewPrompt).not.toContain(WALKTHROUGH_1);

    // Every Review is listed with its time; only the newest REVIEW is marked latest.
    await harness.code('what about finding 1 now?');
    const afterSecondReview = reportListing(harness.implementerPrompts.at(-1) ?? '');
    expect(afterSecondReview).toContain(
      `### REVIEW report — 2026-11-30T22:25:52.000Z\n- reportId: \`${REVIEW_1}\``,
    );
    expect(afterSecondReview).toContain(
      `### REVIEW report — 2026-11-30T23:10:00.000Z (latest Review)\n- reportId: \`${REVIEW_2}\``,
    );
    expect(afterSecondReview.match(/\(latest Review\)/g)).toHaveLength(1);
    expect(afterSecondReview.indexOf(REVIEW_1)).toBeLessThan(
      afterSecondReview.indexOf(WALKTHROUGH_1),
    );
    expect(afterSecondReview.indexOf(WALKTHROUGH_1)).toBeLessThan(
      afterSecondReview.indexOf(REVIEW_2),
    );
  });

  it('lists only the findings report for a Review without a walkthrough', async () => {
    const proxy = savingProxy([{ reportId: REVIEW_1, createdAt: '2026-11-30T22:25:52.000Z' }]);
    const tool = new CreateReportTool(proxy);
    const harness = await makeHarness(tool);

    scriptSavingReviewer(harness, tool, [REVIEW_WITH_FINDING]);
    await harness.pressReview('', false);
    await harness.code('can you see finding 1?');

    const listing = reportListing(harness.implementerPrompts.at(-1) ?? '');
    expect(listing).toContain(REVIEW_1);
    expect(listing).not.toContain('CHANGE_WALKTHROUGH');
  });

  it.each([
    ['resumes the provider session', true, 'resume'],
    ['starts a new provider session', false, 'mint'],
  ] as const)(
    'keeps both references after a restart that %s, retrying a failed history read',
    async (_label, hasProviderSession, start) => {
      const proxy = savingProxy([
        { reportId: REVIEW_1, createdAt: '2026-11-30T22:25:52.000Z' },
        { reportId: WALKTHROUGH_1, createdAt: '2026-11-30T22:26:36.000Z' },
      ]);
      const tool = new CreateReportTool(proxy);
      const failures = { remaining: 2 };
      const platform = platformSessionReports([], failures);
      const harness = await makeHarness(tool, undefined, false, {
        sessionReviewReportReader: platform.reader,
      });

      scriptSavingReviewer(harness, tool, [REVIEW_WITH_FINDING, WALKTHROUGH]);
      await harness.pressReview('', true);
      await harness.restart(hasProviderSession);
      failures.remaining = 2;
      await harness.code('can you see finding 1?');

      // The platform history was unavailable; the Run's own journal still lists both.
      expect(harness.implementerStarts.at(-1)).toBe(start);
      const listing = reportListing(harness.implementerPrompts.at(-1) ?? '');
      expect(listing).toContain(`${REVIEW_1}\``);
      expect(listing).toContain(`${WALKTHROUGH_1}\``);
      expect(listing).toContain('(latest Review)');

      // The failed reads are tried again on the next reply.
      const callsBefore = platform.listReports.mock.calls.length;
      await harness.code('and finding 2?');
      expect(platform.listReports.mock.calls.length).toBeGreaterThan(callsBefore);
      expect(reportListing(harness.implementerPrompts.at(-1) ?? '')).toContain(REVIEW_1);
    },
  );

  it("recovers a pre-change session's Reviews from the platform, every page and only this session", async () => {
    const tiedAt = '2026-11-30T20:00:00.000Z';
    const olderReviews: SavedSessionReport[] = Array.from({ length: 201 }, (_, index) => ({
      id: `22222222-0000-4000-8000-${String(index).padStart(12, '0')}`,
      reportType: 'REVIEW',
      createdAt:
        index < 150 ? tiedAt : `2026-11-30T21:${String(index - 150).padStart(2, '0')}:00.000Z`,
      summary: `Older Review ${String(index)}`,
      agentSessionId: RUN_ID,
    }));
    const latest: SavedSessionReport = {
      id: REVIEW_1,
      reportType: 'REVIEW',
      createdAt: '2026-11-30T22:25:52.000Z',
      summary: 'One finding: delegated research launches without discovery.',
      agentSessionId: RUN_ID,
    };
    const walkthrough: SavedSessionReport = {
      id: WALKTHROUGH_1,
      reportType: 'CHANGE_WALKTHROUGH',
      createdAt: '2026-11-30T22:26:36.000Z',
      summary: 'How delegated research now starts.',
      agentSessionId: RUN_ID,
    };
    const otherSession: SavedSessionReport = {
      id: REVIEW_2,
      reportType: 'REVIEW',
      createdAt: '2026-11-30T23:00:00.000Z',
      summary: 'Another session on the same task.',
      agentSessionId: 'other-agent-session',
    };
    const platform = platformSessionReports([...olderReviews, latest, walkthrough, otherSession]);
    // An older CLI kept no local record of Review's reports.
    const harness = await makeHarness(undefined, undefined, false, {
      sessionReviewReportReader: platform.reader,
    });

    await harness.code('can you see finding 1?');

    const listing = reportListing(harness.implementerPrompts.at(-1) ?? '');
    const listedIds = [...listing.matchAll(/- reportId: `([^`]+)`/g)].map((match) => match[1]);
    expect(listedIds).toEqual([
      ...olderReviews.map((review) => review.id),
      REVIEW_1,
      WALKTHROUGH_1,
    ]);
    expect(listing).toContain(
      `2026-11-30T22:25:52.000Z (latest Review)\n- reportId: \`${REVIEW_1}\``,
    );
    expect(listing).not.toContain(REVIEW_2);
    expect(platform.listReports).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: 'AGENT_SESSION',
        entityId: RUN_ID,
        projectId: 'project-1',
      }),
    );

    // A restart into a fresh provider session lists the same references.
    await harness.restart(false);
    await harness.code('and after a restart?');
    expect(harness.implementerStarts.at(-1)).toBe('mint');
    expect(
      [
        ...reportListing(harness.implementerPrompts.at(-1) ?? '').matchAll(
          /- reportId: `([^`]+)`/g,
        ),
      ].map((match) => match[1]),
    ).toEqual(listedIds);
  });

  it("never lists another session's Review that was linked to the shared Task", async () => {
    const TASK_ID = '33333333-0000-4000-8000-000000000001';
    const OTHER_REVIEW = '33333333-0000-4000-8000-000000000002';
    const taskListings: string[] = [];
    const proxy = savingProxy([{ reportId: REVIEW_1, createdAt: '2026-11-30T22:25:52.000Z' }]);
    const tool = new CreateReportTool(proxy);
    const platform = platformSessionReports([
      {
        id: REVIEW_1,
        reportType: 'REVIEW',
        createdAt: '2026-11-30T22:25:52.000Z',
        summary: 'One finding: delegated research launches without discovery.',
        agentSessionId: RUN_ID,
      },
    ]);
    const harness = await makeHarness(tool, undefined, false, {
      sessionReviewReportReader: platform.reader,
      task: {
        taskId: TASK_ID,
        // Both sessions' Reviews named the Task in create_report entities, so
        // the Task listing returns both; the other session's is newer.
        reports: (url) => {
          taskListings.push(url.searchParams.get('entityId') ?? '');
          return [
            {
              id: REVIEW_1,
              reportType: 'REVIEW',
              audience: 'PROJECT_VISIBLE',
              createdAt: '2026-11-30T22:25:52.000Z',
              payload: {
                reportType: 'REVIEW',
                summary: 'One finding: delegated research launches without discovery.',
              },
            },
            {
              id: OTHER_REVIEW,
              reportType: 'REVIEW',
              audience: 'PROJECT_VISIBLE',
              createdAt: '2026-11-30T23:40:00.000Z',
              payload: {
                reportType: 'REVIEW',
                summary: 'OTHER_SESSION_FINDING about a different change.',
              },
            },
          ];
        },
      },
    });

    scriptSavingReviewer(harness, tool, [REVIEW_WITH_FINDING]);
    await harness.pressReview('', false);

    // Before and after a restart, which reseeds the Run from the Task.
    for (const restart of [false, true]) {
      if (restart) await harness.restart(true);
      await harness.code('can you see finding 1?');
      const listing = reportListing(harness.implementerPrompts.at(-1) ?? '');
      expect(listing).toContain(
        `2026-11-30T22:25:52.000Z (latest Review)\n- reportId: \`${REVIEW_1}\``,
      );
      expect(listing).not.toContain(OTHER_REVIEW);
      expect(listing).not.toContain('OTHER_SESSION_FINDING');
    }
    expect(taskListings).toEqual([TASK_ID, TASK_ID]);
  });
});
