import { SessionRole } from '@hey-hey/contracts/agent-bridge';
import { describe, expect, it, vi } from 'vitest';
import type { PromptTypeHandler, PromptTypeHandlerDeps } from '../agents/prompt-type-handler';
import type { AgenticSession } from '../session/types';
import type { InternalRunPromptRequest } from '../shared/agent-bridge-contract/contract';
import { NOOP_LOGGER } from '../server/logger';
import { Run, type RunCollaborators } from './run';
import {
  createTestMessagePoster,
  createTestRepoMappingStore,
  createTestRunEventPublisher,
  createTestRunOwnership,
  createTestRunStore,
  createTestRunnerPicker,
  createTestSessionRunnerFacade,
} from './run.test-support';
import { NewSessionRunner } from './runners/new-session-runner';
import { ResumeRunner } from './runners/resume-runner';

vi.mock('./resolve-prompt', () => ({
  resolvePrompt: () =>
    Promise.resolve({
      resolvedPrompt: 'resolved prompt',
      startingMessage: undefined,
      sessionContext: undefined,
      preparedPayload: undefined,
      isSubagentOwned: false,
      consumedPreviousProviderSession: false,
      promptTypeChanged: false,
    }),
}));

vi.mock('../server/services/run.service', () => ({
  validateResolvedPromptReferences: () => Promise.resolve(),
}));

type HandlerId = 'project_assistant' | 'coding_freeform';

const handlerFor = (id: HandlerId): PromptTypeHandler<unknown> => ({
  id,
  promptType: id,
  service: 'optional',
  launchEntity: 'none',
  implementationReadiness: 'none',
  sessionRole: SessionRole.Research,
  runnerKind: 'provider_session',
  providerSessionCountsForContext: true,
  ...(id === 'project_assistant' ? { providerSessionLifetime: 'turn' as const } : {}),
  reports: [],
  buildPrompt: () => 'system prompt',
});

const session = {
  agentic_session_id: 'run-1',
  provider: 'codex',
  provider_session_id: null,
  provider_conversation_id: null,
  status: 'ACTIVE',
  services: [],
  conversationId: 'conv-1',
  contextMetadata: { organizationId: 'org-1', projectId: 'proj-1' },
  events: [],
} as unknown as AgenticSession;

const inputFor = (promptType: HandlerId): InternalRunPromptRequest => ({
  promptType,
  payload: { userMessage: 'continue' },
  references: { resolved: [], unresolved: [] },
  triggerContext: null,
});

describe('Project Assistant large tool results on a Codex Run', () => {
  it('asks the provider for them on Project Assistant calls only', async () => {
    const facade = createTestSessionRunnerFacade();
    const result = {
      providerSessionId: 'thread-1',
      providerConversationId: null,
      errorCount: 0,
    };
    const runPrompt = vi.spyOn(facade, 'runPrompt').mockResolvedValue(result);
    const resumeSession = vi.spyOn(facade, 'resumeSession').mockResolvedValue(result);

    const store = createTestRunStore();
    vi.spyOn(store, 'updateRunPromptType').mockResolvedValue(session);
    vi.spyOn(store, 'updateRunSessionContext').mockResolvedValue(session);
    vi.spyOn(store, 'updateRunPreviousProviderSession').mockResolvedValue(session);
    vi.spyOn(store, 'updateRunProviderIdentity').mockResolvedValue(session);
    vi.spyOn(store, 'getRun').mockResolvedValue(null);

    const collaborators: RunCollaborators = {
      runStore: store,
      repoStore: createTestRepoMappingStore(),
      poster: createTestMessagePoster({
        createOutOfBand: vi.fn().mockResolvedValue('message-1'),
      }),
      broadcaster: createTestRunEventPublisher(),
      ...createTestRunOwnership((promptType) =>
        handlerFor(promptType === 'project_assistant' ? 'project_assistant' : 'coding_freeform'),
      ),
      handlerDeps: {} as unknown as PromptTypeHandlerDeps,
      runnerPicker: createTestRunnerPicker((ctx) => {
        const deps = { sessionRunnerFacade: facade, logger: NOOP_LOGGER };
        const runner = ctx.run.hasProviderSession
          ? new ResumeRunner(ctx, deps)
          : new NewSessionRunner(ctx, deps);
        return {
          run: async (signal) => {
            await runner.run(signal);
            // The same call resumes its provider session, for example to repair a report.
            await runner.continueTurn('continue', signal, { reportingRepair: false });
          },
        };
      }),
      logger: NOOP_LOGGER,
    };
    const run = new Run(
      {
        runId: 'run-1',
        organizationId: 'org-1',
        projectId: 'proj-1',
        conversationId: 'conv-1',
        provider: 'codex',
        session,
        skipProjectAssistant: true,
      },
      collaborators,
    );

    for (const promptType of ['project_assistant', 'coding_freeform', 'coding_freeform'] as const) {
      await run.handleMessage(inputFor(promptType));
      await run.awaitIdle();
    }

    const started = runPrompt.mock.calls.map(([, args]) => args);
    const resumed = resumeSession.mock.calls.map(([, args]) => args);
    expect(started.map((args) => args.largeToolResults)).toEqual([true, undefined]);
    // Project Assistant's continuation, then the writing handler's continuation, resume and
    // continuation.
    expect(resumed.map((args) => args.largeToolResults)).toEqual([
      true,
      undefined,
      undefined,
      undefined,
    ]);
  });
});
