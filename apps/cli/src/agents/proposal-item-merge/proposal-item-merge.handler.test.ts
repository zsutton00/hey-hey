import { describe, expect, it, vi } from 'vitest';
import type { LocalProposalItemMergePromptPayload } from '@hey-hey/contracts/agent-bridge';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import type { AgenticSession } from '../../session/types';
import type { InternalRunPromptRequest } from '../../shared/agent-bridge-contract/contract';
import { SubmissionToolCorrectableError } from '../submission-tools/types';
import { PLANNING_MCP_TOOLS } from '../mcp-server-config';
import { resolveOwnerFollowup } from '../resolve-owner-followup';
import { proposalItemMergeHandler } from './proposal-item-merge.handler';
import type { ItemMergeSubmission } from './item-merge-submission';

const requirementId = '00000000-0000-4000-8000-000000000001';
const requirement = (statement: string) => ({
  id: requirementId,
  statement,
  designedBy: [],
  fulfilledBy: [],
  contracts: [],
});

const payload = (item: LocalProposalItemMergePromptPayload['item']) =>
  ({
    payloadVersion: 1,
    userMessage: 'Merge “Requirement” into one value.',
    proposal: {
      id: 'proposal',
      action: 'UPDATE',
      status: 'PENDING',
      targetEntityId: 'feature',
      targetEntityType: 'TASK',
      title: 'Clarify history',
      updates: { sections: { requirements: { records: [] } } },
    },
    item,
  }) satisfies LocalProposalItemMergePromptPayload;

const deps = {
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
} as unknown as PromptTypeHandlerDeps;
const runFor = (id: string) => ({ agentic_session_id: id }) as unknown as AgenticSession;
const tool = proposalItemMergeHandler.submissionTools![0] as ItemMergeSubmission;
const submit = (runId: string, value: unknown) => ({
  runId,
  args: { value },
});

describe('proposal item merge handler', () => {
  it('can only return a merge: no proposal, entity or edge writes', () => {
    expect(proposalItemMergeHandler.submissionTools!.map((entry) => entry.name)).toEqual([
      'submit_item_merge',
    ]);
    expect(proposalItemMergeHandler.mcpToolUseCase).toBe('planning');
    for (const write of ['update_proposal', 'edit_work_item', 'create_work_item', 'create_edge']) {
      expect(PLANNING_MCP_TOOLS).not.toContain(write);
    }
  });

  it('gives the agent the basis, both versions and the proposal intent', async () => {
    const item = {
      path: 'sections.requirements',
      requirementId,
      label: 'Requirement',
      original: requirement('Original'),
      current: requirement('Live wording'),
      proposal: requirement('Proposed wording'),
    };
    const prepared = await proposalItemMergeHandler.prepare!(
      runFor('prompt-run'),
      payload(item),
      deps,
    );
    const prompt = proposalItemMergeHandler.buildPrompt(prepared.payload);
    for (const text of ['Original', 'Live wording', 'Proposed wording', 'Clarify history']) {
      expect(prompt).toContain(text);
    }
  });

  it('returns invalid merges to the agent and posts a valid one for the editor only', async () => {
    const item = {
      path: 'sections.requirements',
      requirementId,
      label: 'Requirement',
      current: requirement('Live wording'),
      proposal: requirement('Proposed wording'),
    };
    await proposalItemMergeHandler.prepare!(runFor('requirement-run'), payload(item), deps);

    for (const invalid of ['Merged wording', { ...requirement('Merged'), id: 'another' }]) {
      expect(() => tool.execute(submit('requirement-run', invalid))).toThrow(
        SubmissionToolCorrectableError,
      );
    }

    const merged = requirement('Merged wording');
    expect(tool.execute(submit('requirement-run', merged)).content[0]).toMatchObject({
      type: 'text',
    });
    expect(tool.outOfBandSystemMessage(submit('requirement-run', merged))).toEqual({
      type: 'AGENT',
      response: 'Merged version ready in the editor.',
      proposalItemMerge: { path: 'sections.requirements', requirementId, value: merged },
    });
  });

  it('keeps a reply on this handler and the same item, so a revised merge is still unsaved', async () => {
    const item = {
      path: 'sections.description',
      label: 'Description',
      current: 'Live text',
      proposal: 'Proposed text',
    };
    await proposalItemMergeHandler.prepare!(runFor('reply-run'), payload(item), deps);

    const reply = resolveOwnerFollowup(proposalItemMergeHandler, {
      promptType: 'coding_freeform',
      payload: { promptType: 'coding_freeform', userMessage: 'Keep the live heading.' },
      triggerContext: null,
    } as unknown as InternalRunPromptRequest);
    expect(reply.promptType).toBe('proposal_item_merge');

    const replyPayload = reply.payload as unknown as LocalProposalItemMergePromptPayload;
    const prepared = await proposalItemMergeHandler.prepare!(
      runFor('reply-run'),
      replyPayload,
      deps,
    );
    expect(proposalItemMergeHandler.buildPrompt(prepared.payload)).toBe('Keep the live heading.');
    expect(() => tool.execute(submit('reply-run', { text: 'not text' }))).toThrow(
      SubmissionToolCorrectableError,
    );
    expect(tool.outOfBandSystemMessage(submit('reply-run', 'Revised text'))).toMatchObject({
      proposalItemMerge: { path: 'sections.description', value: 'Revised text' },
    });
  });
});
