import { describe, expect, it, vi } from 'vitest';
import { proposalRefinerHandler } from './proposal-refiner.handler';
import type { LocalProposalRefinerPromptPayload } from '@hey-hey/contracts/agent-bridge';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import type { AgenticSession } from '../../session/types';
import { MAX_PROMPT_BYTES } from '../../run-store/durable-events';

it('carries authoritative generated context through the refiner prompt and scoped candidate submission', async () => {
  const proposalId = '10000000-0000-4000-8000-000000000001';
  const state = {
    status: 'AGENT_FIX_REQUIRED',
    currentBases: [
      {
        entityType: 'TASK',
        entityId: proposalId,
        version: 'current-version',
        content: { name: 'Intervening content' },
      },
    ],
    revisions: [],
    conflictingPaths: [],
    interveningProposals: [],
    overlaps: [],
  };
  const response = (data: object) => new Response(JSON.stringify({ data }), { status: 200 });
  const neighboringHistory = {
    relatedEntities: [
      { entityId: 'related-1', entityType: 'TASK', displayName: 'Unrelated neighbor task' },
    ],
    agentSessions: [
      { entityId: 'session-1', entityType: 'AGENT_SESSION', displayName: 'Unrelated past session' },
    ],
    proposals: [{ id: 'history-1', title: 'Unrelated earlier proposal', status: 'APPROVED' }],
  };
  let reconciliationReads = 0;
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/context')) {
      return response(neighboringHistory);
    }
    if (init?.method === 'POST') {
      return response({ ...state, replacementProposalId: '10000000-0000-4000-8000-000000000002' });
    }
    reconciliationReads += 1;
    return response(state);
  });
  const deps = {
    apiBaseUrl: 'http://local.test',
    fetchImpl,
    auth: { getAccessToken: async () => 'test-token' },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as PromptTypeHandlerDeps;
  const run = {
    agentic_session_id: 'refiner-run',
    contextMetadata: { organizationId: 'org', projectId: 'project' },
  } as unknown as AgenticSession;
  const payload: LocalProposalRefinerPromptPayload = {
    payloadVersion: 1,
    userMessage: 'Reconcile this proposal while preserving intervening content.',
    proposal: {
      id: proposalId,
      action: 'UPDATE',
      status: 'PENDING',
      targetEntityId: proposalId,
      targetEntityType: 'TASK',
      updates: { name: 'Proposed' },
    },
  };
  const prepared = await proposalRefinerHandler.prepare!(run, payload, deps);
  expect(prepared.payload.proposal.reconciliation).toEqual(state);
  const prompt = proposalRefinerHandler.buildPrompt(prepared.payload);
  expect(deps.logger.info).toHaveBeenCalledWith('proposal_refiner.prompt.built', {
    runId: run.agentic_session_id,
    proposalId,
    reconciliationStatus: 'AGENT_FIX_REQUIRED',
    promptBytes: Buffer.byteLength(prompt, 'utf8'),
    limitBytes: MAX_PROMPT_BYTES,
  });
  expect(prompt).toContain('Intervening content');
  expect(prompt).toContain('Ask the user');
  expect(prompt).toContain('submit_proposal_reconciliation');
  expect(fetchImpl.mock.calls.some(([url]) => url.includes('/context'))).toBe(false);
  expect(prompt).not.toContain('Unrelated neighbor task');
  expect(prompt).not.toContain('Unrelated past session');
  expect(prompt).not.toContain('Unrelated earlier proposal');
  const tool = proposalRefinerHandler.submissionTools![0]!;
  if (tool.kind !== 'pass_through') throw new Error('Expected scoped reconciliation tool');
  await tool.execute({
    runId: run.agentic_session_id,
    args: { method: 'AGENT_FIX', proposedResult: { name: 'Reviewed' } },
  });
  expect(reconciliationReads).toBe(1);
  const submitCall = fetchImpl.mock.calls.find(([, init]) => init?.method === 'POST')!;
  const submitted = JSON.parse(String(submitCall[1]!.body));
  expect(submitted.expectedCurrentBases).toEqual(state.currentBases);
  expect(submitted.proposedResult).toEqual({ name: 'Reviewed' });
});

it('starts without a repository because Agent fix launches it from a proposal', () => {
  expect(proposalRefinerHandler.service).toBe('optional');
  expect(proposalRefinerHandler.launchEntity).toBe('required');
});
