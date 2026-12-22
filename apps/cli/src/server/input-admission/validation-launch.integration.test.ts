import { createTestMessagePoster } from '../../run/run.test-support';
/** @vitest-environment node */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ValidationLaunchContextScopeEnum } from '@hey-hey/contracts/api';

vi.mock('../../agents/providers/session-runner-config', () => ({
  loadAgentSessionRunnerConfig: vi
    .fn()
    .mockResolvedValue({ sourcePath: '/tmp/cfg.json', warnings: [] }),
  resolveAgentInvocationConfigPath: vi.fn(() => '/tmp/agent-invocation.json'),
}));

const platform = vi.hoisted(() => ({ project: vi.fn(), settle: vi.fn() }));
vi.mock('@hey-hey/contracts/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ProjectsApi: class {
    projectInputExecution = platform.project;
  },
  AgentSessionsApi: class {
    settleAgentInteractionTurn = platform.settle;
  },
}));

import { createPromptTypeHandlerTestDeps } from '../../agents/prompt-type-handler.test-support';
import { createTestKeyPairStore } from '../../credentials/keypair.test-support';
import { RunStore } from '../../run-store/run-store';
import { createTestRepoMappingStore } from '../../run/run.test-support';
import { createTestOAuthClient } from '../__tests__/helpers/test-oauth-client';
import {
  createTestRunRegistryWiring,
  LOCAL_AGENT_SERVICE_TEST_DEPENDENCIES,
} from '../__tests__/helpers/test-run-registry';
import { LocalAgentService } from '../local-agent-service';
import type { ServerLogger } from '../logger';
import { InputAdmissionLifecycle } from './admission-lifecycle';
import { storedInput, type InputIdentity } from './input-admission-codec';
import { InputAdmissionOwner } from './input-admission-owner';
import { SETTLED_CATALOG_AVAILABILITY } from '../../test-support/capability-catalog';

/**
 * A validation Run launched with no Service selected runs its first Turn and a follow-up
 * Turn from the CLI's current directory. Only the provider runner, the platform HTTP
 * boundary and the machine credential are controlled; a missing `service: 'optional'`
 * declaration only shows when the Run resolves its workspace.
 */
describe('validation launched without a Service', () => {
  const machineId = randomUUID();
  const organizationId = randomUUID();
  const projectId = randomUUID();
  const userId = randomUUID();
  const agentSessionId = randomUUID();
  const conversationId = randomUUID();
  const targetId = randomUUID();
  let directory: string;
  const cleanups: Array<() => void | Promise<void>> = [];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'validation-launch-'));
    platform.project.mockResolvedValue({ data: { data: { accepted: true } } });
    platform.settle.mockResolvedValue({ data: { data: { accepted: true } } });
  });
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    vi.clearAllMocks();
    await rm(directory, { recursive: true, force: true });
  });

  const harness = async () => {
    const errors: Array<{ event: string; fields: Record<string, unknown> }> = [];
    const logger = {
      trace: () => undefined,
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: (event: string, fields: Record<string, unknown> = {}) => {
        errors.push({ event, fields });
      },
      child() {
        return this;
      },
    } as unknown as ServerLogger;

    const runStore = new RunStore({
      paths: {
        baseDir: join(directory, 'runs-base'),
        runsDir: join(directory, 'runs-base', 'runs'),
        indexPath: join(directory, 'runs-base', 'runs', 'run-index.json'),
        preferencesPath: join(directory, 'runs-base', 'preferences.json'),
      },
    });
    await runStore.initialize();
    const repoStore = createTestRepoMappingStore();

    // Controlled provider boundary: every Turn the Run executes reaches it.
    const providerTurns: Array<{
      session: {
        agentic_session_id: string;
        promptType?: string;
        services: unknown[];
        provider_session_agent_id?: string | null;
      };
      prompt: string;
      readOnlyFilesystem?: boolean;
    }> = [];
    const runProvider = vi.fn(async (_run: unknown, args: (typeof providerTurns)[number]) => {
      // Project Assistant prepares the first Turn on its own provider session.
      if (args.session.promptType === 'project_assistant') {
        return {
          providerSessionId: 'research-session',
          providerConversationId: null,
          errorCount: 0,
        };
      }
      providerTurns.push(args);
      const providerSessionId = 'validation-provider-session';
      // Every shipped runner saves which agent owns the provider session, so a reply resumes it.
      await runStore.updateRunProviderIdentity(args.session.agentic_session_id, {
        providerSessionId,
        providerConversationId: null,
        providerSessionAgentId: args.session.provider_session_agent_id ?? null,
      });
      return {
        providerSessionId,
        providerConversationId: null,
        errorCount: 0,
      };
    });

    // Controlled platform boundary: the conversation has no earlier messages.
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );

    const wiring = createTestRunRegistryWiring({
      runStore,
      repoStore,
      logger,
      handlerDeps: createPromptTypeHandlerTestDeps({
        runStore,
        fetchImpl,
        apiBaseUrl: 'https://api.example.test/api/v1',
        logger,
      }),
      sessionRunner: {
        runPrompt: vi.fn((args) => runProvider(null, args as never)),
        resumeSession: vi.fn((args) => runProvider(null, args as never)),
      },
      oauthClient: createTestOAuthClient({
        getAccessToken: vi.fn(() =>
          Promise.resolve({ success: true as const, data: 'test-token' }),
        ),
      }),
    });
    const service = new LocalAgentService({
      capabilityCatalog: SETTLED_CATALOG_AVAILABILITY,
      ...LOCAL_AGENT_SERVICE_TEST_DEPENDENCIES,
      logger,
      runStore,
      repoStore,
      runRegistry: wiring.runRegistry,
      promptTypeRegistry: wiring.promptTypeRegistry,
      workflowsApi: wiring.workflowsApi,
      messagesApi: wiring.messagesApi,
    });

    const keyPairStore = createTestKeyPairStore({ currentMachineId: machineId });
    vi.spyOn(keyPairStore, 'loadMachineCredential').mockResolvedValue('machine-credential');
    const owner = new InputAdmissionOwner(
      { directory: join(directory, 'inputs'), legacyStoreFile: join(directory, 'inputs.json') },
      logger,
    );
    const lifecycle = new InputAdmissionLifecycle(
      owner,
      service,
      wiring.runRegistry,
      keyPairStore,
      'https://api.example.test/api/v1',
      logger,
      () => true,
      runStore,
      createTestMessagePoster(),
    );
    service.bindInputAdmission(lifecycle);
    await lifecycle.start();
    cleanups.push(async () => {
      const disposed = lifecycle.dispose();
      wiring.runRegistry.get(agentSessionId)?.cleanup();
      await disposed;
    });

    const admit = async (
      event: Record<string, unknown>,
      identity: Pick<InputIdentity, 'key' | 'messageId'>,
    ) =>
      lifecycle.admitInput(
        {
          ...identity,
          fingerprint: 'a'.repeat(64),
          agentSessionId,
          runId: agentSessionId,
          organizationId,
          projectId,
          machineId,
          userId,
        },
        storedInput('trigger_frame', 'operation', {
          conversationId,
          signedEvent: event,
          event,
        }),
      );

    const settled = async () => {
      await vi.waitFor(async () => {
        const run = wiring.runRegistry.get(agentSessionId);
        expect(run?.isProcessing).toBe(false);
        expect(await owner.openRecords(agentSessionId)).toEqual([]);
      });
    };

    return { errors, runStore, owner, providerTurns, fetchImpl, admit, settled };
  };

  const startRunEvent = (operationId: string, scope: ValidationLaunchContextScopeEnum) => ({
    promptType: 'start_run',
    operationId,
    operationFingerprint: 'a'.repeat(64),
    triggerMessageId: randomUUID(),
    payload: {
      handlerPromptType: 'validation_walkthrough',
      payload: {
        promptType: 'validation_walkthrough',
        entity: { entityType: 'TASK', entityId: targetId },
        scope,
        entityId: targetId,
      },
      attachments: [],
      agentSessionId,
      model: 'claude-test',
      provider: 'claude',
      config: {
        type: 'VALIDATION',
        version: 'v1',
        model: 'claude-test',
        target: { scope, entityId: targetId },
      },
      contextMetadata: {
        organizationId,
        projectId,
        agentSessionId,
        capturedAt: '2026-12-22T00:00:00.000Z',
        userComments: [],
        fileReferences: { resolved: [], unresolved: [] },
      },
    },
  });

  it.each([
    [ValidationLaunchContextScopeEnum.Task, 'single task'],
    [ValidationLaunchContextScopeEnum.ParentTask, 'parent task with split children'],
    [ValidationLaunchContextScopeEnum.PlanStage, 'plan stage'],
  ])('reaches its first Turn and a follow-up Turn for scope %s', async (scope, guidance) => {
    const { errors, runStore, owner, providerTurns, admit, settled } = await harness();

    const launchKey = randomUUID();
    await admit(startRunEvent(launchKey, scope), { key: launchKey, messageId: null });
    await vi.waitFor(() => expect(providerTurns).toHaveLength(1));
    await settled();

    const persisted = await runStore.getRun(agentSessionId);
    expect(persisted?.promptType).toBe('validation_walkthrough');
    expect(persisted?.services).toEqual([]);
    expect(persisted?.entity).toEqual({ entityType: 'TASK', entityId: targetId });
    expect(providerTurns[0]?.prompt).toContain(`## Launch context: ${guidance}`);
    expect(providerTurns[0]?.prompt).toContain(targetId);
    expect(providerTurns[0]?.readOnlyFilesystem).toBe(true);

    const replyKey = randomUUID();
    await admit(
      {
        promptType: 'user_message',
        operationId: replyKey,
        operationFingerprint: 'a'.repeat(64),
        triggerMessageId: randomUUID(),
        sourceUserMessageId: randomUUID(),
        payload: {
          handlerPromptType: 'validation_walkthrough',
          userMessage: 'How do I start the app for the first check?',
          attachments: [],
        },
      },
      { key: replyKey, messageId: randomUUID() },
    );
    await vi.waitFor(() => expect(providerTurns).toHaveLength(2));
    await settled();

    expect(providerTurns[1]?.session.promptType).toBe('validation_walkthrough');
    expect(providerTurns[1]?.prompt).toContain('How do I start the app for the first check?');
    expect(providerTurns[1]?.readOnlyFilesystem).toBe(true);
    expect(errors.filter(({ event }) => event.includes('resolve_failed'))).toEqual([]);
    expect(
      (await owner.session(agentSessionId)).map((record) => [record.key, record.state]),
    ).toEqual([
      [launchKey, 'settled'],
      [replyKey, 'settled'],
    ]);
  });
});
