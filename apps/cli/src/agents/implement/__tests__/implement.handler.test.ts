import { requirementTestTools } from '../../requirement-tests/coding-session-tools';
import { describe, expect, it, vi } from 'vitest';
import { LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import type { AgenticSession } from '../../../session/types';
import type { PromptTypeHandlerDeps } from '../../prompt-type-handler';
import {
  createPromptTypeHandlerTestAuth,
  createPromptTypeHandlerTestDeps,
} from '../../prompt-type-handler.test-support';
import { PromptTypeRegistry } from '../../prompt-type-registry';
import { PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES } from '../../prompt-type-registry.test-support';
import { NOOP_LOGGER } from '../../../server/logger';
import { implementHandler } from '../implement.handler';
import type { EnrichedImplementPromptPayload } from '../prompts';

const makeSession = (overrides: Partial<AgenticSession> = {}): AgenticSession =>
  ({
    agentic_session_id: 'agentic-1',
    services: [{ id: 'svc-1', path: '/tmp/repo' }],
    launchServiceId: 'svc-1',
    provider: 'claude',
    provider_session_id: 'pending_abc',
    provider_conversation_id: null,
    status: 'idle',
    conversationId: 'conv-1',
    contextMetadata: {
      organizationId: 'org-1',
      projectId: 'proj-1',
      agentSessionId: 'coding-session-1',
    },
    createdAt: '2026-04-18T00:00:00.000Z',
    updatedAt: '2026-04-18T00:00:00.000Z',
    events: [],
    ...overrides,
  }) as unknown as AgenticSession;

const makeDeps = (fetchImpl: typeof fetch): PromptTypeHandlerDeps =>
  createPromptTypeHandlerTestDeps({
    fetchImpl,
    auth: createPromptTypeHandlerTestAuth('test-token'),
    apiBaseUrl: 'https://api.test',
    logger: NOOP_LOGGER,
  });

describe('implementHandler', () => {
  it('registers under the implement prompt type', () => {
    expect(implementHandler.promptType).toBe(LocalPromptType.Implement);
  });

  it('runs on the Run-lifetime provider session under the coding tool use case', () => {
    expect(implementHandler.runnerKind).toBe('provider_session');
    expect(implementHandler.subagentConfig).toBeUndefined();
    expect(implementHandler.mcpToolUseCase).toBe('coding');
  });

  it('registers the coding-only Service-scope request tool', () => {
    expect(implementHandler.submissionTools?.map((tool) => tool.name)).toEqual([
      'report_changed_files',
      'request_agent_session_service_scope',
      'request_agent_session_worktree_attach',
      ...requirementTestTools.map((tool) => tool.name),
    ]);
  });

  describe('buildPrompt', () => {
    it('returns a non-empty system prompt', () => {
      const prompt = implementHandler.buildPrompt({});
      expect(prompt.length).toBeGreaterThan(0);
    });

    it('does not mention submission tools', () => {
      const prompt = implementHandler.buildPrompt({});
      expect(prompt).not.toMatch(/submission tool/i);
      expect(prompt).not.toContain('submit_done');
    });

    it('instructs the agent to read the plan from the conversation log', () => {
      const prompt = implementHandler.buildPrompt({});
      expect(prompt).toMatch(/conversation/i);
      expect(prompt).toMatch(/plan/i);
    });

    it('formats a user-message injection through addUserMessage', () => {
      const injection = implementHandler.addUserMessage({
        userMessage: 'start with the router changes',
      });
      expect(injection).toContain('start with the router changes');
    });

    it('returns null from addUserMessage when the payload has none', () => {
      expect(implementHandler.addUserMessage({})).toBeNull();
    });

    it('inlines the enriched approved plan under its own section', () => {
      const enriched: EnrichedImplementPromptPayload = {
        _approvedPlan: '{"responseType":"startup_plan_v1"}',
      };
      const prompt = implementHandler.buildPrompt(enriched);
      expect(prompt).toContain('## Approved plan');
      expect(prompt).toContain('startup_plan_v1');
    });

    it('inlines session context identifiers when enriched', () => {
      const enriched: EnrichedImplementPromptPayload = {
        _services: [{ id: 'svc-7', path: '/tmp/repo' }],
        _launchServiceId: 'svc-7',
        _codingSessionId: 'coding-9',
        _agenticSessionId: 'agentic-2',
      };
      const prompt = implementHandler.buildPrompt(enriched);
      expect(prompt).toContain('## Session context');
      expect(prompt).toContain('svc-7');
      expect(prompt).toContain('coding-9');
      expect(prompt).toContain('agentic-2');
    });

    it('keeps internal mechanics out of user-facing register rules', () => {
      const prompt = implementHandler.buildPrompt({});
      expect(prompt).toMatch(/never describe your internal workings/i);
      expect(prompt).toMatch(/never meta-narrate/i);
    });

    it('declares the agent strictly one-shot with no mid-turn user interaction', () => {
      const prompt = implementHandler.buildPrompt({});
      expect(prompt).toMatch(/strictly one-shot/i);
      expect(prompt).toMatch(/never interact with the user mid-turn/i);
      expect(prompt).toMatch(/do not ask the user/i);
    });

    it('directs the agent to ground itself via repo search before declaring a block', () => {
      const prompt = implementHandler.buildPrompt({});
      expect(prompt).toMatch(/Read,\s*Grep,\s*Glob/);
      expect(prompt).toMatch(/MCP search/i);
    });
  });

  describe('prepare', () => {
    it('hands conversational intent, technical decisions, replies and approval feedback to implementation without reading reports', async () => {
      const approvedVersion = {
        responseType: 'coding_plan_version_v1' as const,
        markdown:
          '\n# Plan\n\nUsers can reply before explicit approval.\nPreserve keyboard access and existing session identity. Retain explicit approval.',
        requiredServiceIds: ['a8fb6fbb-5747-4480-89e3-fc4a43ab7745'],
      };
      const fetchImpl = vi.fn<typeof fetch>();
      const result = await implementHandler.prepare!(
        makeSession(),
        {
          approvedVersion,
          planningDiscussion: 'First reply: keyboard support. Second reply: keep approval.',
          approvalFeedback: 'Use the selected runtime.',
        },
        makeDeps(fetchImpl),
      );
      expect(fetchImpl).not.toHaveBeenCalled();
      const prompt = implementHandler.buildPrompt(result.payload);
      expect(prompt).toContain(`treat a listed discrepancy as a blocker`);
      expect(prompt).toContain(
        `\n\n${approvedVersion.markdown}\n\n## Supporting planning discussion\nFirst reply`,
      );
      expect(prompt).toContain('First reply: keyboard support. Second reply: keep approval.');
      expect(prompt).toContain('Approval feedback: Use the selected runtime.');
    });

    it('carries the Run context on a reply without looking for a plan', async () => {
      const fetchImpl = vi.fn<typeof fetch>();

      const result = await implementHandler.prepare!(
        makeSession(),
        { userMessage: 'one more change' },
        makeDeps(fetchImpl),
      );

      expect(fetchImpl).not.toHaveBeenCalled();
      expect(result.payload).toMatchObject({
        userMessage: 'one more change',
        _services: [{ id: 'svc-1', path: '/tmp/repo' }],
        _launchServiceId: 'svc-1',
        _codingSessionId: 'coding-session-1',
        _agenticSessionId: 'agentic-1',
      });
    });

    it('uses Run-owned worktree paths in the Implement Services context', async () => {
      const run = makeSession({
        services: [
          { id: 'svc-1', path: '/host/service-a' },
          { id: 'svc-2', path: '/host/service-b' },
        ],
        launchServiceId: 'svc-2',
        worktreeState: {
          'svc-1': {
            repoPath: '/host/service-a',
            worktreePath: '/worktrees/service-a',
            branch: 'feature/worktrees',
          },
          'svc-2': {
            repoPath: '/host/service-b',
            worktreePath: '/worktrees/service-b',
            branch: 'feature/worktrees',
          },
        },
      });

      const result = await implementHandler.prepare!(run, {}, makeDeps(vi.fn<typeof fetch>()));
      const prompt = implementHandler.buildPrompt(result.payload);

      expect(prompt).toContain('Launch service `svc-2`: worktree `/worktrees/service-b`');
      expect(prompt).toContain('`svc-1`: worktree `/worktrees/service-a`');
      expect(prompt).not.toContain('/host/service-a');
      expect(prompt).not.toContain('/host/service-b');
    });
  });
});

describe('implement registry wiring', () => {
  const registry = new PromptTypeRegistry(PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES);

  it('registers the handler under its promptType key', async () => {
    expect(registry.get(LocalPromptType.Implement)?.promptType).toBe(LocalPromptType.Implement);
  });

  it('does not resolve typo or sibling-shaped promptTypes to the implement handler', async () => {
    expect(registry.get('IMPLEMENT')).toBeUndefined();
    expect(registry.get('implement_done')).toBeUndefined();
  });
});
