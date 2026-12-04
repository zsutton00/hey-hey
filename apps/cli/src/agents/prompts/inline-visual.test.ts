import { describe, expect, it } from 'vitest';
import { PromptTypeRegistry } from '../prompt-type-registry';
import { PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES } from '../prompt-type-registry.test-support';
import { CREATE_REPORT_TOOL_NAME } from '../submission-tools/create-report-tool';
import workItemTypesFixture from './__fixtures__/work-item-types.fixture';
import { buildPlatformSystemPrompt } from './common';
import { sessionPromptDeclarationsOf } from './platform-prompt-context';
import { isFollowUpReport } from './report-chain';

const registry = new PromptTypeRegistry(PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES);
const builtInTypes = workItemTypesFixture.map((summary) => summary.definition);

const receivers = registry
  .list()
  .filter((handler) =>
    buildPlatformSystemPrompt(builtInTypes, {
      provider: 'claude',
      model: null,
      ...sessionPromptDeclarationsOf(handler),
    }).includes('## Showing visuals in a reply'),
  );

describe('inline visuals', () => {
  it('are explained to the interactive conversation handlers', () => {
    expect(receivers.map((handler) => handler.id).sort()).toEqual([
      'coding_freeform',
      'daily_session_coach',
      'debug',
      'entity_conversation',
      'feature_tree_conversation',
      'free_form',
      'goal_pm',
      'project_mode',
      'quick',
      'research',
    ]);
  });

  it('are never explained to a handler that cannot create reports', () => {
    for (const handler of receivers) {
      expect(handler.excludedBaseSubmissionTools ?? []).not.toContain(CREATE_REPORT_TOOL_NAME);
    }
  });

  it('are left out of the prior reports handed to later Turns', () => {
    const entry = {
      createdAt: '2026-12-04T00:00:00.000Z',
      phase: 'free_form',
      reportId: 'visual-1',
      reportType: 'INLINE_VISUAL',
      summary: '',
      audience: 'EXTERNAL',
      sourceRunId: 'run-1',
    } as unknown as Parameters<typeof isFollowUpReport>[0];

    expect(isFollowUpReport(entry, 'run-1')).toBe(false);
  });
});
