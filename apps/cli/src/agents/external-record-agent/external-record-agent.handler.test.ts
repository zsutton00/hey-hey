import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExternalRecordAgentHandler } from './external-record-agent.handler';
import { WorkflowAboutReader } from '../submission-tools/search-messages-proxy';
import { createPromptTypeHandlerTestDeps } from '../prompt-type-handler.test-support';
import type { AgenticSession } from '../../session/types';
import type { PromptTypeHandlerContext } from '../prompt-type-handler';
import type { RunCreatePayloadExternalRecordAgent } from '@hey-hey/contracts/agent-bridge';

const entity = { entityType: 'EXTERNAL_RECORD', entityId: 'record-1' } as const;
const payload = {
  promptType: 'external_record_agent',
  entity,
  userMessage: 'What was reviewed?',
} satisfies RunCreatePayloadExternalRecordAgent;
const run = {
  agentic_session_id: 'run-1',
  conversationId: 'conversation-1',
  contextMetadata: { projectId: 'project-1' },
  entity,
} as AgenticSession;
const context = {
  loadedEntityContext: {
    kind: 'entity',
    focalEntity: entity,
    entity: { id: entity.entityId, recordType: 'GITHUB_PULL_REQUEST' },
  },
} as PromptTypeHandlerContext;

describe('External Record discussion scope', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(['record-1', 'other-record'])('checks the durable subject %s', async (subject) => {
    const deps = createPromptTypeHandlerTestDeps();
    const reader = new WorkflowAboutReader(deps);
    const read = vi.spyOn(reader, 'read').mockResolvedValue({
      workflowAboutId: subject,
      workflowAboutType: 'EXTERNAL_RECORD',
    });
    const handler = new ExternalRecordAgentHandler(reader, []);
    const result = handler.prepare(run, payload, deps, context);
    if (subject === entity.entityId) {
      await expect(result).resolves.toEqual({ payload });
    } else {
      await expect(result).rejects.toThrow(/conversation subject conflicts/);
    }
    expect(read).toHaveBeenCalledExactlyOnceWith({
      conversationId: run.conversationId,
      projectId: 'project-1',
    });
  });
});
