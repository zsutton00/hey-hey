import { request } from '../../agents/repository-feature-enrichment/repository-feature-enrichment.test-fixture';
import { describe, expect, it } from 'vitest';
import { LocalPromptType, type AgentTrigger } from '@hey-hey/contracts/agent-bridge';
import { validateTriggerPayload } from '../conversation-dispatch/trigger-payload-schemas';
import { toStoredTriggerFrame } from './input-admission-payload';

const followUp = (payload: Record<string, unknown>): AgentTrigger =>
  ({
    promptType: 'user_message',
    operationId: '11111111-1111-4111-8111-111111111111',
    operationFingerprint: 'a'.repeat(64),
    triggerMessageId: 'trigger-1',
    sourceUserMessageId: 'source-1',
    payload,
  }) as unknown as AgentTrigger;

describe('toStoredTriggerFrame', () => {
  it('keeps the runtime a user picked for a Commit follow-up, so a restored input runs on it', () => {
    const runtime = { provider: 'antigravity', model: 'gemini-3.5-flash', reasoningEffort: 'low' };
    const payload = { handlerPromptType: 'commit', userMessage: '', attachments: [], runtime };

    const stored = toStoredTriggerFrame(null, followUp(payload), payload);

    expect(stored.event).toMatchObject({ payload: { runtime } });
  });

  it('keeps a Review opt-out from the walkthrough, so a restored input still skips it', () => {
    const payload = {
      handlerPromptType: 'code_review',
      userMessage: '',
      attachments: [],
      includeWalkthrough: false,
    };

    const stored = toStoredTriggerFrame(null, followUp(payload), payload);

    expect(stored.event).toMatchObject({ payload: { includeWalkthrough: false } });
  });

  it('stores a follow-up without a selection without one', () => {
    const payload = { handlerPromptType: 'code_review', userMessage: '', attachments: [] };

    const stored = toStoredTriggerFrame(null, followUp(payload), payload);

    expect((stored.event as { payload: object }).payload).not.toHaveProperty('runtime');
  });

  it('stores a handoff with the created Feature identities', () => {
    const payload = request;
    const event = {
      promptType: LocalPromptType.RepositoryFeatureEnrichment,
      nodeId: 'onboarding-repository-feature-enrichment',
      triggerMessageId: 'trigger-1',
      payload,
    } as unknown as AgentTrigger;
    const validated = validateTriggerPayload(LocalPromptType.RepositoryFeatureEnrichment, payload);

    const stored = toStoredTriggerFrame(null, event, validated);

    expect(stored.event).toMatchObject({
      payload: { materializedFeatureIds: payload.materializedFeatureIds },
    });
  });

  it('stores a start-run for a local onboarding session, which the newest storage version admits', () => {
    const payload = {
      handlerPromptType: LocalPromptType.LocalOnboarding,
      model: 'claude-haiku-5-5',
      provider: 'claude',
      contextMetadata: {},
      agentSessionId: '22222222-2222-4222-8222-222222222222',
    };
    const event = {
      promptType: 'start_run',
      operationId: '11111111-1111-4111-8111-111111111111',
      operationFingerprint: 'a'.repeat(64),
      triggerMessageId: 'trigger-1',
      payload,
    } as unknown as AgentTrigger;

    const stored = toStoredTriggerFrame(null, event, payload);

    expect(stored.event).toMatchObject({ payload: { handlerPromptType: 'local_onboarding' } });
  });
});
