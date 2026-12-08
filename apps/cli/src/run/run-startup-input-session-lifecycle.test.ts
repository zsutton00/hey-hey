import { describe, expect, it, vi } from 'vitest';
import {
  createRunTestOAuthClient,
  createTestMessagePoster,
  createTestRepoMappingStore,
  createTestRunChangedFilesReader,
  createTestRunEventPublisher,
  createTestRunOwnership,
  createTestRunStore,
  createTestSessionRunnerFacade,
} from './run.test-support';
import { PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES } from '../agents/prompt-type-registry.test-support';
import { PromptTypeRegistry } from '../agents/prompt-type-registry';
import type {
  AgentStartupPromptInputResult,
  PromptTypeHandlerDeps,
} from '../agents/prompt-type-handler';
import {
  FEATURE_SYNC_ACTIONS,
  submitNoDiscrepancyTool,
} from '../agents/feature-sync/submission-tools';
import type { SubmissionToolExecuteContext } from '../agents/submission-tools/types';
import { AgentStartupPromptInputError } from '../commands/agent-startup-prompt-input';
import { createReadinessSourceSnapshotFromStartupInput } from '../agents/implementation-readiness/source-snapshot';
import { RunSubagentsTool } from '../agents/submission-tools/run-subagents-tool';
import type { SubagentFanout } from '../agents/subagent-fanout/subagent-fanout-runtime';
import {
  createPromptTypeHandlerTestAuth,
  createPromptTypeHandlerTestDeps,
} from '../agents/prompt-type-handler.test-support';
import type {
  AgentRunResult,
  AgentSessionRunner,
  ResumeArgs,
  RunPromptArgs,
} from '../agents/providers/session-runner';
import type { RunStore } from '../run-store/run-store';
import type { InternalRunPromptRequest } from '../shared/agent-bridge-contract/contract';
import type { AgenticSession } from '../session/types';
import { LocalAgentEndpoint } from '../server/local-base-url';
import { Run, type RunArgs, type RunCollaborators } from './run';
import { readLaunchEntity } from '../server/conversation-dispatch/run-entity-ingress';
import { WorkflowAboutReader } from '../agents/submission-tools/search-messages-proxy';
import { ExternalRecordAgentHandler } from '../agents/external-record-agent/external-record-agent.handler';
import type { ExternalRecordDto } from '@hey-hey/contracts/api/models';
import { asOrganizationId, asProjectId } from '../test-utils/contract-ids';
import type { RunCreatePayloadExternalRecordAgent } from '@hey-hey/contracts/agent-bridge';
import { RunnerPicker } from './runners/pick-runner';

vi.mock('../server/services/run.service', () => ({
  validateResolvedPromptReferences: async () => {},
}));

type Provider = 'claude' | 'codex' | 'opencode';
type RunPromptFn = (args: RunPromptArgs) => Promise<AgentRunResult>;
type ResumeSessionFn = (args: ResumeArgs) => Promise<AgentRunResult>;

const retainedMemo = {
  source: 'project_assistant',
  content: 'RETAINED PROJECT ASSISTANT RESEARCH',
  writtenAt: '2026-09-15T07:25:41.851Z',
} as const;

const startupPromptInput: AgentStartupPromptInputResult = {
  startupInput: {
    task: {
      title: 'LEGACY TASK JSON',
      taskType: 'STANDARD',
      description: 'LEGACY TASK DESCRIPTION',
    },
    adjacentScopeTasks: [],
    evidenceItems: [],
  },
  renderedInput: 'CURRENT ENTITY CONTEXT',
  loadedEntityContext: {
    kind: 'entity',
    focalEntity: { entityType: 'TASK', entityId: 'task-1' },
    entity: {} as never,
    context: {} as never,
  },
  provenance: {
    templateKey: 'task',
    ownershipSource: { scope: 'CANONICAL' },
    revisionId: 'revision-1',
    revisionNumber: 1,
  },
  template: {
    templateKey: 'task',
    selector: { entityType: 'WORK_ITEM', workItemTypeKey: 'STANDARD' },
    syntaxVersion: 'V1',
    content: 'CURRENT ENTITY CONTEXT',
    provenance: {
      templateKey: 'task',
      ownershipSource: { scope: 'CANONICAL' },
      revisionId: 'revision-1',
      revisionNumber: 1,
    },
  },
};

const startupInputForWorkItem = (type: string): AgentStartupPromptInputResult => ({
  ...startupPromptInput,
  loadedEntityContext: {
    ...startupPromptInput.loadedEntityContext,
    entity: { id: 'task-1', type, name: 'Focal work item' },
    context: {
      entityId: 'task-1',
      entityType: 'TASK',
      displayName: 'Focal work item',
      createdAt: '2026-11-24T00:00:00.000Z',
      featureHierarchy: [],
    },
  } as unknown as AgentStartupPromptInputResult['loadedEntityContext'],
});

const makeSession = (provider: Provider): AgenticSession =>
  ({
    entity: { entityType: 'TASK', entityId: 'task-1' },
    agentic_session_id: 'run-1',
    provider,
    provider_session_id: null,
    provider_conversation_id: null,
    provider_session_agent_id: null,
    status: 'idle',
    services: [{ id: 'svc-1', path: '/tmp/repo' }],
    launchServiceId: 'svc-1',
    conversationId: 'conv-1',
    contextMetadata: { organizationId: 'org-1', projectId: 'proj-1' },
    events: [],
  }) as unknown as AgenticSession;

const makeRunStore = (provider: Provider): RunStore => {
  const store = createTestRunStore();
  const session = makeSession(provider);
  vi.spyOn(store, 'updateRunPromptType').mockResolvedValue(session);
  vi.spyOn(store, 'updateRunSessionContext').mockResolvedValue(session);
  vi.spyOn(store, 'updateRunTriggerContext').mockResolvedValue(session);
  vi.spyOn(store, 'updateRunWorktreeState').mockResolvedValue(session);
  vi.spyOn(store, 'updateRunPreviousProviderSession').mockResolvedValue(session);
  vi.spyOn(store, 'updateRunProviderIdentity').mockResolvedValue(session);
  vi.spyOn(store, 'addTouchedFiles').mockResolvedValue(undefined);
  vi.spyOn(store, 'addToolUsage').mockResolvedValue(undefined);
  vi.spyOn(store, 'getRun').mockResolvedValue(null);
  return store;
};

const makeInput = (promptType: string): InternalRunPromptRequest =>
  ({
    promptType,
    payload: { promptType, userMessage: `input for ${promptType}` },
    references: { resolved: [], unresolved: [] },
    triggerContext: null,
  }) as InternalRunPromptRequest;

const runTurn = async (run: Run, promptType: string): Promise<void> => {
  await run.handleMessage(makeInput(promptType));
  await run.awaitIdle();
};

const makeRuntime = (
  provider: Provider,
  options: {
    persistedPromptType?: AgenticSession['promptType'];
    providerSessionId?: string;
    recordLaunch?: RunCreatePayloadExternalRecordAgent;
    conversationRecordId?: string;
  } = {},
) => {
  let mintCount = 0;
  const runPrompt = vi.fn<RunPromptFn>().mockImplementation(async () => {
    mintCount += 1;
    return {
      providerSessionId: `provider-session-${mintCount}`,
      providerConversationId: null,
      errorCount: 0,
    };
  });
  const resumeSession = vi.fn<ResumeSessionFn>().mockResolvedValue({
    providerSessionId: 'provider-session-resumed',
    providerConversationId: null,
    errorCount: 0,
  });
  const discardSession = vi.fn().mockResolvedValue(undefined);
  const sessionRunnerFacade = createTestSessionRunnerFacade({
    runPrompt,
    resumeSession,
    discardSession,
    getContextUsage: vi.fn(),
  } as unknown as AgentSessionRunner);
  const warn = vi.fn<RunCollaborators['logger']['warn']>();
  const logger = {
    info: vi.fn(),
    debug: vi.fn(),
    warn,
    error: vi.fn(),
    child: vi.fn().mockReturnThis(),
  } as unknown as RunCollaborators['logger'];
  let projectionCount = 0;
  const startupResolve = vi.fn().mockImplementation(async () => {
    projectionCount += 1;
    return {
      ...startupPromptInput,
      renderedInput: `CURRENT ENTITY CONTEXT ${projectionCount}`,
    };
  });
  const recordLaunch = options.recordLaunch;
  const conversationReader = new WorkflowAboutReader({
    auth: createPromptTypeHandlerTestAuth('lifecycle-test-token'),
    apiBaseUrl: 'https://api.example.test',
  });
  const readConversation = vi.spyOn(conversationReader, 'read').mockResolvedValue({
    workflowAboutId: options.conversationRecordId ?? recordLaunch?.entity.entityId ?? null,
    workflowAboutType: 'EXTERNAL_RECORD',
  });
  const registeredHandlers = new PromptTypeRegistry({
    ...PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES,
    externalRecordAgent: new ExternalRecordAgentHandler(conversationReader, []),
  });
  const ownership = createTestRunOwnership((promptType) => registeredHandlers.get(promptType));
  const handlerDeps = createPromptTypeHandlerTestDeps({
    startupPromptInput: {
      resolve: startupResolve,
      validateExternalRecordSessionBinding: vi.fn().mockResolvedValue(undefined),
    } as unknown as PromptTypeHandlerDeps['startupPromptInput'],
    auth: createPromptTypeHandlerTestAuth('lifecycle-test-token'),
    apiBaseUrl: 'https://api.example.test/api/v1',
    fetchImpl: (async () =>
      new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch,
    logger,
  });
  const runnerPicker = new RunnerPicker({
    sessionRunnerFacade,
    oauthClient: createRunTestOAuthClient(),
    logger,
    runChangedFilesReader: createTestRunChangedFilesReader(),
    submissionToolRegistry: ownership.submissionToolRegistry,
    localAgentEndpoint: new LocalAgentEndpoint(),
  });
  const session = makeSession(provider);
  if (recordLaunch) {
    session.entity = readLaunchEntity(recordLaunch, registeredHandlers);
    session.contextMetadata = { ...session.contextMetadata, agentSessionId: 'agent-session-1' };
    startupResolve.mockResolvedValue({
      ...startupPromptInput,
      loadedEntityContext: {
        kind: 'entity',
        focalEntity: recordLaunch.entity,
        entity: {
          id: recordLaunch.entity.entityId as ExternalRecordDto['id'],
          organizationId: asOrganizationId('org-1'),
          projectId: asProjectId('proj-1'),
          integrationId: 'integration-1',
          provider: 'GITHUB',
          recordType: 'GITHUB_PULL_REQUEST',
          externalIdentity: '482',
          sourceUrl: 'https://github.com/example/example/pull/14',
          observedAt: '2026-11-24T00:00:00.000Z',
          revision: '2',
          displayLabel: 'example/example #14: Update the reporting flow',
          schemaVersion: 1,
          locator: {
            type: 'GITHUB_PULL_REQUEST',
            repositoryName: 'example/example',
            pullRequestNumber: 14,
          },
        },
        context: {
          entityId: recordLaunch.entity.entityId,
          entityType: 'EXTERNAL_RECORD',
          displayName: 'example/example #14: Update the reporting flow',
          createdAt: '2026-11-24T00:00:00.000Z',
          featureHierarchy: [],
        },
      },
    } satisfies AgentStartupPromptInputResult);
  }
  if (options.persistedPromptType) {
    session.provider_session_id = options.providerSessionId ?? 'persisted-provider-session';
    session.provider_session_agent_id = options.persistedPromptType;
    session.promptType = options.persistedPromptType;
  }
  const args: RunArgs = {
    runId: 'run-1',
    organizationId: 'org-1',
    projectId: 'proj-1',
    conversationId: 'conv-1',
    provider,
    session,
    hasProviderSession: options.persistedPromptType !== undefined,
    skipProjectAssistant: options.persistedPromptType !== undefined,
  };
  const collaborators: RunCollaborators = {
    runStore: makeRunStore(provider),
    repoStore: createTestRepoMappingStore(),
    poster: createTestMessagePoster(),
    broadcaster: createTestRunEventPublisher(),
    ...ownership,
    handlerDeps,
    runnerPicker,
    logger,
  };

  const run = new Run(args, collaborators);
  if (!recordLaunch) {
    run.appendMemo(retainedMemo);
  }

  return {
    run,
    runPrompt,
    resumeSession,
    startupResolve,
    readConversation,
    logger,
    warn,
  };
};

describe.each<Provider>(['claude', 'codex', 'opencode'])(
  '%s startup input provider-session lifecycle',
  (provider) => {
    it('delivers fresh context on every mint and remint while resumes stay turn-only', async () => {
      const { run, runPrompt, resumeSession, startupResolve, logger } = makeRuntime(provider);

      await runTurn(run, 'coding_freeform');
      await runTurn(run, 'coding_freeform');
      await runTurn(run, 'coding_freeform');
      await runTurn(run, 'research');
      await runTurn(run, 'quick');
      await runTurn(run, 'daily_session');
      await runTurn(run, 'daily_session');

      expect(startupResolve).toHaveBeenCalledTimes(5);
      for (const call of startupResolve.mock.calls.slice(1)) {
        expect(call[1]).toEqual({ cachedTemplate: startupPromptInput.template });
      }
      expect(runPrompt).toHaveBeenCalledTimes(5);
      expect(resumeSession).toHaveBeenCalledTimes(2);

      for (const [index, call] of runPrompt.mock.calls.entries()) {
        const prompt = call[0].prompt;
        const expectedProjection = `CURRENT ENTITY CONTEXT ${index + 1}`;
        expect(prompt.startsWith(`${expectedProjection}\n\n---\n\n`)).toBe(true);
        expect(prompt.match(/CURRENT ENTITY CONTEXT/g)).toHaveLength(1);
        expect(prompt.indexOf(expectedProjection)).toBeLessThan(prompt.indexOf('input for '));
        expect(prompt).not.toContain('LEGACY TASK JSON');
        expect(prompt).not.toContain('LEGACY TASK DESCRIPTION');
        expect(prompt).not.toContain('## Task Context');
        expect(prompt).not.toContain('## Startup Context');
        expect(prompt).toContain('## Context from prior phases');
        expect(prompt).toContain(retainedMemo.content);
        expect(prompt.match(/RETAINED PROJECT ASSISTANT RESEARCH/g)).toHaveLength(1);
      }
      for (const call of resumeSession.mock.calls) {
        expect(call[0].prompt).not.toContain('CURRENT ENTITY CONTEXT');
        expect(call[0].prompt).not.toContain('## Context from prior phases');
        expect(call[0].prompt).not.toContain(retainedMemo.content);
        expect(call[0].prompt).toContain('input for coding_freeform');
      }

      const decisions = (logger.info as ReturnType<typeof vi.fn>).mock.calls
        .filter((call) => call[0] === 'local.run.provider_session.decision')
        .map((call) => (call[1] as { decision: string }).decision);
      expect(decisions).toEqual([
        'first-turn-mint',
        'resume',
        'resume',
        'agent-transition-mint',
        'agent-transition-mint',
        'agent-transition-mint',
        'per-turn-mint',
      ]);
    });

    it('reloads the focal context a restored run lost without sending it to the provider', async () => {
      const { run, runPrompt, resumeSession, startupResolve, logger } = makeRuntime(provider, {
        persistedPromptType: 'coding_freeform',
      });

      await runTurn(run, 'coding_freeform');
      await runTurn(run, 'coding_freeform');

      expect(startupResolve).toHaveBeenCalledOnce();
      expect(run.loadedEntityContext).toEqual(startupPromptInput.loadedEntityContext);
      expect(run.entityContextLoadStatus).toBe('loaded');
      expect(runPrompt).not.toHaveBeenCalled();
      expect(resumeSession).toHaveBeenCalledTimes(2);
      const resumed = resumeSession.mock.calls[0]?.[0];
      expect(resumed?.providerSessionId ?? resumed?.session.provider_session_id).toBe(
        'persisted-provider-session',
      );
      for (const [call] of resumeSession.mock.calls) {
        expect(call.prompt).toContain('input for coding_freeform');
        expect(call.prompt).not.toContain('CURRENT ENTITY CONTEXT');
        expect(call.prompt).not.toContain('## Context from prior phases');
        expect(call.prompt).not.toContain(retainedMemo.content);
      }

      const decisions = (logger.info as ReturnType<typeof vi.fn>).mock.calls
        .filter((call) => call[0] === 'local.run.provider_session.decision')
        .map((call) => (call[1] as { decision: string }).decision);
      expect(decisions).toEqual(['resume', 'resume']);
    });

    it('delivers the message when the reload fails and retries on the next reply', async () => {
      const { run, resumeSession, startupResolve, warn } = makeRuntime(provider, {
        persistedPromptType: 'coding_freeform',
      });
      const failure = new AgentStartupPromptInputError('read failed', 'entity_context_loader');
      startupResolve.mockRejectedValueOnce(failure);

      await runTurn(run, 'coding_freeform');

      expect(resumeSession).toHaveBeenCalledOnce();
      expect(resumeSession.mock.calls[0]?.[0].prompt).toContain('input for coding_freeform');
      expect(run.entityContextLoadStatus).toBe('failed');
      expect(warn).toHaveBeenCalledWith(
        'local.run.prompt.resume_context_restore_failed',
        expect.objectContaining({ boundary: 'entity_context_loader', error: failure }),
      );

      await runTurn(run, 'coding_freeform');

      expect(startupResolve).toHaveBeenCalledTimes(2);
      expect(resumeSession).toHaveBeenCalledTimes(2);
      expect(run.entityContextLoadStatus).toBe('loaded');
    });

    it('holds research subagents until a restored Feature conversation has read its type', async () => {
      const subagents = new RunSubagentsTool();
      const launchChildren = vi.fn<SubagentFanout['run']>().mockResolvedValue([]);
      subagents.bindFanout({ run: launchChildren });
      const { run, runPrompt, resumeSession, startupResolve } = makeRuntime(provider, {
        persistedPromptType: 'project_assistant',
      });
      startupResolve
        .mockRejectedValueOnce(
          new AgentStartupPromptInputError('read failed', 'entity_context_loader'),
        )
        .mockResolvedValue(startupInputForWorkItem('FEATURE'));
      const toolCalls: PromiseSettledResult<unknown>[] = [];
      const callRunSubagents = async () => {
        toolCalls.push(
          ...(await Promise.allSettled([
            subagents.execute({ runId: run.runId, args: { objectives: ['an angle'] }, run }),
          ])),
        );
        return {
          providerSessionId: 'persisted-provider-session',
          providerConversationId: null,
          errorCount: 0,
        };
      };
      // The restored Turn resumes the leftover session; Project Assistant mints the next one.
      resumeSession.mockImplementation(callRunSubagents);
      runPrompt.mockImplementation(callRunSubagents);
      const reply = (userMessage: string): InternalRunPromptRequest =>
        ({
          promptType: 'project_assistant',
          payload: {
            promptType: 'project_assistant',
            userMessage,
            projectAssistantHandoff: {
              consumerHandlerId: 'coding_freeform',
              policy: {
                allowEdgeUpdates: true,
                notifyDiscrepancies: true,
                workItemProposalMode: 'all',
              },
            },
          },
          references: { resolved: [], unresolved: [] },
          triggerContext: null,
        }) as unknown as InternalRunPromptRequest;

      await run.handleMessage(reply('first reply after the restart'));
      await run.awaitIdle();

      expect(resumeSession.mock.calls[0]?.[0].prompt).toContain('first reply after the restart');
      expect(toolCalls[0]).toMatchObject({
        status: 'rejected',
        reason: { name: 'SubmissionToolCorrectableError' },
      });
      expect(launchChildren).not.toHaveBeenCalled();

      await run.handleMessage(reply('second reply'));
      await run.awaitIdle();

      expect(startupResolve).toHaveBeenCalledTimes(2);
      expect(resumeSession).toHaveBeenCalledOnce();
      expect(runPrompt).toHaveBeenCalledOnce();
      expect(toolCalls[1]).toMatchObject({ status: 'fulfilled' });
      expect(launchChildren).toHaveBeenCalledOnce();
      expect(launchChildren.mock.calls[0]?.[0].projectAssistantChecks).toMatchObject({
        fulfilledBySuggestionEligible: false,
      });
    });

    it('lets a restored feature verification finish with no discrepancy', async () => {
      const { run, resumeSession, startupResolve } = makeRuntime(provider, {
        persistedPromptType: 'verify_feature',
      });
      startupResolve.mockResolvedValue(startupInputForWorkItem('FEATURE'));

      await runTurn(run, 'verify_feature');

      expect(resumeSession).toHaveBeenCalledOnce();
      expect(run.workItemType).toBe('FEATURE');
      expect(
        await submitNoDiscrepancyTool.execute({ run } as unknown as SubmissionToolExecuteContext),
      ).toEqual({ action: FEATURE_SYNC_ACTIONS.NO_DISCREPANCY });
    });

    it('lets a restored session submit implementation readiness', async () => {
      const { run, startupResolve } = makeRuntime(provider, {
        persistedPromptType: 'coding_freeform',
      });
      const reloaded = startupInputForWorkItem('STANDARD');
      startupResolve.mockResolvedValue(reloaded);
      const reloadedRevision = createReadinessSourceSnapshotFromStartupInput({
        runId: 'run-1',
        startupPromptInput: reloaded,
        capturedAt: '2026-11-29T00:00:00.000Z',
      })?.sourceRevision;
      const agentRevision = 'revision-the-agent-copied';
      expect(reloadedRevision).toEqual(expect.any(String));
      expect(reloadedRevision).not.toBe(agentRevision);

      await runTurn(run, 'coding_freeform');
      await run.persistImplementationReadinessFromAgentResponse({
        state: 'CLEAR',
        sourceSnapshot: {
          runId: 'run-1',
          focalEntityId: 'task-1',
          focalEntityType: 'TASK',
          sourceRevision: agentRevision,
          capturedAt: '2026-11-29T00:00:00.000Z',
        },
        finding: null,
        resolution: { kind: 'NONE' },
      });

      expect(run.session.sessionContext).toMatchObject({
        implementationReadiness: {
          state: 'CLEAR',
          sourceSnapshot: {
            runId: 'run-1',
            focalEntityId: 'task-1',
            sourceRevision: reloadedRevision,
          },
        },
      });
    });

    it('keeps the admitted work-item type when continuing a restored HTML/CSS mockup revision', async () => {
      const { run, runPrompt, resumeSession, startupResolve } = makeRuntime(provider, {
        persistedPromptType: 'html_css_mockup_revision',
      });
      startupResolve.mockResolvedValue(startupInputForWorkItem('BUG'));

      await runTurn(run, 'html_css_mockup_revision');

      expect(runPrompt).not.toHaveBeenCalled();
      expect(resumeSession).toHaveBeenCalledTimes(1);
      const resumed = resumeSession.mock.calls[0]?.[0];
      expect(resumed?.providerSessionId ?? resumed?.session.provider_session_id).toBe(
        'persisted-provider-session',
      );
      expect(resumed?.prompt).toContain('input for html_css_mockup_revision');
    });

    it('rechecks work-item eligibility for a new annotation revision on a restored run', async () => {
      const { run, runPrompt, resumeSession, startupResolve } = makeRuntime(provider, {
        persistedPromptType: 'html_css_mockup_revision',
      });
      startupResolve.mockResolvedValueOnce({
        ...startupPromptInput,
        loadedEntityContext: {
          ...startupPromptInput.loadedEntityContext,
          entity: { id: 'task-1', type: 'BUG' },
        },
      });

      await run.handleMessage({
        promptType: 'html_css_mockup_revision',
        payload: {
          promptType: 'html_css_mockup_revision',
          payloadVersion: 1,
          entity: { entityType: 'TASK', entityId: 'task-1' },
          section: {
            key: 'mockup',
            html: '<h1 data-hh-id="hero-title">Hello</h1>',
            css: 'h1 { color: #777; }',
            sizeKey: 'desktop',
            renderedSize: { width: 1440, height: 900 },
            materializedProposalId: '11111111-1111-4111-8111-111111111111',
          },
          annotations: [],
        },
        references: { resolved: [], unresolved: [] },
        triggerContext: null,
      });
      await run.awaitIdle();

      expect(startupResolve).toHaveBeenCalledOnce();
      expect(runPrompt).not.toHaveBeenCalled();
      expect(resumeSession).not.toHaveBeenCalled();
    });
  },
);

const recordLaunch = {
  promptType: 'external_record_agent',
  entity: {
    entityType: 'EXTERNAL_RECORD',
    entityId: '00000000-0000-4000-8000-000000000014',
  },
  userMessage: 'What changed in this pull request?',
} satisfies RunCreatePayloadExternalRecordAgent;

async function sendRecordMessage(run: Run, payload = recordLaunch) {
  await run.handleMessage({
    promptType: payload.promptType,
    payload,
    references: { resolved: [], unresolved: [] },
    triggerContext: null,
  });
  await run.awaitIdle();
}

describe('External Record provider-session lifecycle', () => {
  it('starts from a scoped launch and resumes the same provider session after reopening', async () => {
    const started = makeRuntime('codex', { recordLaunch });
    await sendRecordMessage(started.run);

    expect(started.logger.error).not.toHaveBeenCalled();
    expect(started.runPrompt).toHaveBeenCalledTimes(1);
    expect(started.runPrompt.mock.calls[0]?.[0]).toMatchObject({
      session: { conversationId: 'conv-1', entity: recordLaunch.entity },
      additionalAllowedTools: ['get_external_record_current_source'],
    });
    const providerResult = started.runPrompt.mock.results[0];
    const providerSessionId = (await providerResult?.value)?.providerSessionId;
    if (!providerSessionId) {
      throw new Error('Expected a minted provider session.');
    }
    expect(started.run.ownsProviderSession(providerSessionId)).toBe(true);
    expect(started.readConversation).toHaveBeenCalledExactlyOnceWith({
      conversationId: 'conv-1',
      projectId: 'proj-1',
    });

    const reopened = makeRuntime('codex', {
      recordLaunch,
      persistedPromptType: recordLaunch.promptType,
      providerSessionId: providerSessionId,
    });
    const followUp = 'Has the review state changed since then?';
    await sendRecordMessage(reopened.run, { ...recordLaunch, userMessage: followUp });

    expect(reopened.runPrompt).not.toHaveBeenCalled();
    expect(reopened.resumeSession).toHaveBeenCalledTimes(1);
    const resumed = reopened.resumeSession.mock.calls[0]![0];
    expect(resumed.providerSessionId ?? resumed.session.provider_session_id).toBe(
      providerSessionId,
    );
    expect(resumed.session.conversationId).toBe('conv-1');
    expect(resumed.prompt).toBe(followUp);
    expect(resumed.additionalAllowedTools).toContain('get_external_record_current_source');
    expect(reopened.startupResolve).not.toHaveBeenCalled();
  });

  it('rejects a conflicting durable conversation subject before calling the provider', async () => {
    const runtime = makeRuntime('codex', {
      recordLaunch,
      conversationRecordId: '00000000-0000-4000-8000-000000000015',
    });
    await sendRecordMessage(runtime.run);

    expect(runtime.logger.error).toHaveBeenCalledWith(
      'local.run.start_turn.resolve_failed',
      expect.objectContaining({
        error: expect.objectContaining({
          message: expect.stringMatching(/conversation subject conflicts/),
        }),
      }),
    );

    expect(runtime.readConversation).toHaveBeenCalledTimes(1);
    expect(runtime.runPrompt).not.toHaveBeenCalled();
    expect(runtime.resumeSession).not.toHaveBeenCalled();
  });
});
