import { describe, expect, it } from 'vitest';
import { LocalPromptType, SessionRole } from '@hey-hey/contracts/agent-bridge';
import type { AgenticSession } from '../../session/types';
import type { InternalRunPromptRequest } from '../../shared/agent-bridge-contract/contract';
import type { PromptTypeHandlerContext } from '../prompt-type-handler';
import { createPromptTypeHandlerTestDeps } from '../prompt-type-handler.test-support';
import { resolveOwnerFollowup } from '../resolve-owner-followup';
import { systemDesignHandler } from './system-design.handler';

const run = (memos: AgenticSession['memos'] = []): AgenticSession =>
  ({
    agentic_session_id: 'design-session-1',
    entity: { entityType: 'TASK', entityId: 'feature-onboarding' },
    memos,
  }) as unknown as AgenticSession;

const turnContext = (startedPromptTypes: string[]): PromptTypeHandlerContext =>
  ({
    recentUserReplies: [],
    triggerParentMessageId: null,
    startedPromptTypes: new Set(startedPromptTypes),
  }) as unknown as PromptTypeHandlerContext;

const promptFor = async (
  session: AgenticSession,
  startedPromptTypes: string[] = [],
): Promise<string> => {
  const prepared = await systemDesignHandler.prepare!(
    session,
    { userMessage: 'Check the onboarding screens' },
    createPromptTypeHandlerTestDeps(),
    turnContext(startedPromptTypes),
  );
  return systemDesignHandler.buildPrompt(prepared.payload);
};

describe('System Design agent', () => {
  it('runs read-only with an explicit role and starts from any work item or the project', () => {
    expect(systemDesignHandler.readOnlyFilesystem).toBe(true);
    expect(systemDesignHandler.sessionRole).toBe(SessionRole.Planning);
    expect(systemDesignHandler.launchEntity).toBe('required');
    expect(systemDesignHandler.service).toBe('optional');
    expect(systemDesignHandler.eligibleWorkItemTypeKeys).toBeUndefined();
  });

  it('puts the user request first and drafts nothing in its first reply', async () => {
    const prompt = await promptFor(run());

    expect(prompt).toContain("**The user's specific request is the highest priority.**");
    expect(prompt).toContain("Address the user's request and use relevant project context.");
    expect(prompt).toContain('never create, edit, update or delete a proposal');
    expect(prompt).toContain('This is your first reply in the session.');
    expect(prompt).not.toContain('A prior Design turn started');
  });

  it('requires conversation evidence when the opening turn started but may have been interrupted', async () => {
    const prompt = await promptFor(run(), [LocalPromptType.SystemDesign]);

    expect(prompt).toContain('`get_agent_session` (session `design-session-1`)');
    expect(prompt).toContain('`data.actionHint: task_complete`');
    expect(prompt).toContain(
      'If the history cannot establish both delivery and a subsequent response, draft nothing.',
    );
    expect(prompt).toContain(
      'If the opening reply never reached the user, respond to their current request before drafting.',
    );
    expect(prompt).toContain(
      'If the user responded to a delivered recommendation, use their latest direction',
    );
  });

  it('never declares the design complete for the user and raises a missing artifact once', async () => {
    const prompt = await promptFor(run());

    expect(prompt).toContain('You never declare the design complete');
    expect(prompt).toContain('Raise each missing Diagram or Mockup once.');
  });

  it('works out undecided design with the user and records the agreed design as proposals', async () => {
    const prompt = await promptFor(run());

    expect(prompt).toContain('**Work out the design.**');
    expect(prompt).toContain('**Record it in the project.**');
    expect(prompt).toContain('including the design you settled together in conversation');
    expect(prompt).not.toMatch(/feature sync|feature_sync/i);
  });

  it('agrees on the owning Feature before drafting when the subject is the project', async () => {
    const projectRun = { ...run(), entity: { entityType: 'PROJECT', entityId: 'project-1' } };
    const heading = '## When the focal context is the whole project';

    expect(await promptFor(projectRun as AgenticSession)).toContain(heading);
    expect(await promptFor(run())).not.toContain(heading);
  });

  it('uses Project Assistant research only when a memo is on the Run', async () => {
    const withoutMemo = await promptFor(run());
    const withMemo = await promptFor(
      run([
        {
          source: LocalPromptType.ProjectAssistant,
          content: 'Research frame',
          writtenAt: '2026-11-28T00:00:00.000Z',
        },
      ]),
    );

    expect(withoutMemo).not.toContain('Project Assistant research is already in context');
    expect(withMemo).toContain('Project Assistant research is already in context');
  });

  it('takes Diagram and Mockup writing standards from type guidance, not its own prompt', async () => {
    const prompt = await promptFor(run());

    expect(prompt).toContain('`purpose: "maintenance"`');
    expect(prompt).toContain("read its type's authoring guidance with `get_tool_guidance`");
    for (const typeRule of [
      'SYSTEM_CONTEXT',
      'CONTAINER',
      'COMPONENT',
      'DIAGRAM_REFERENCE',
      'data-hh-id',
    ]) {
      expect(prompt).not.toContain(typeRule);
    }
  });

  it('keeps every ordinary reply in a Design session with the System Design agent', () => {
    const reply: InternalRunPromptRequest = {
      promptType: LocalPromptType.CodingFreeform,
      payload: { promptType: LocalPromptType.CodingFreeform, userMessage: 'Yes, update both' },
      triggerContext: null,
    } as InternalRunPromptRequest;

    const routed = resolveOwnerFollowup(systemDesignHandler, reply);

    expect(routed.promptType).toBe(LocalPromptType.SystemDesign);
    expect(routed.payload).toEqual({
      promptType: LocalPromptType.SystemDesign,
      userMessage: 'Yes, update both',
    });
  });
});
