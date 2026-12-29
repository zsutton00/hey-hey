import { asOrganizationId, asProjectId, asProposalId } from '../../test-utils/contract-ids';
import { describe, it, expect } from 'vitest';
import { buildProposalRefinerPrompt } from './proposal-refiner-prompt';
import type { ProposalRefinerPromptInput } from './types';
import { MAX_PROMPT_BYTES } from '../../run-store/durable-events';

const makeInput = (
  overrides?: Partial<ProposalRefinerPromptInput>,
): ProposalRefinerPromptInput => ({
  proposal: {
    id: 'prop-abc-123',
    action: 'UPDATE',
    status: 'PENDING',
    targetEntityId: 'task-xyz-789',
    targetEntityType: 'TASK',
    updates: {
      title: 'Implement JWT rotation',
      description: 'Add automatic JWT rotation with configurable intervals.',
    },
    influences: [
      {
        entityId: 'dd-auth-456',
        entityType: 'DESIGN_DOC',
        reasoning: 'Auth design doc specifies rotation requirements',
        reasonType: 'derived',
      },
    ],
    approvals: [{ userId: 'user-1', decision: 'APPROVED', createdAt: '2026-04-10T12:00:00Z' }],
  },
  ...overrides,
});

describe('buildProposalRefinerPrompt', () => {
  it('includes proposal details in the prompt', () => {
    const result = buildProposalRefinerPrompt(makeInput());
    expect(result).toContain('prop-abc-123');
    expect(result).toContain('UPDATE');
    expect(result).toContain('PENDING');
    expect(result).toContain('task-xyz-789');
    expect(result).toContain('TASK');
  });

  it('includes proposed changes as JSON', () => {
    const result = buildProposalRefinerPrompt(makeInput());
    expect(result).toContain('Implement JWT rotation');
    expect(result).toContain('automatic JWT rotation');
  });

  it('notes proposed images instead of putting their bytes in the prompt', () => {
    const base = makeInput();
    const result = buildProposalRefinerPrompt(
      makeInput({
        proposal: {
          ...base.proposal,
          updates: {
            sections: [
              { key: 'screenshot', content: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } },
            ],
          },
        },
      }),
    );

    expect(result).not.toContain('iVBORw0KGgo=');
    expect(result).toContain('Image section');
  });

  it('includes influences', () => {
    const result = buildProposalRefinerPrompt(makeInput());
    expect(result).toContain('dd-auth-456');
    expect(result).toContain('DESIGN_DOC');
    expect(result).toContain('Auth design doc specifies rotation requirements');
    expect(result).toContain('Current Influences');
  });

  it('includes approval history', () => {
    const result = buildProposalRefinerPrompt(makeInput());
    expect(result).toContain('Approval History');
    expect(result).toContain('APPROVED');
  });

  it('includes update_proposal usage instructions with proposal ID', () => {
    const result = buildProposalRefinerPrompt(makeInput());
    expect(result).toContain('update_proposal');
    expect(result).toContain('prop-abc-123');
    expect(result).toContain('full replacement');
  });

  it('includes context section when relatedEntities are provided', () => {
    const result = buildProposalRefinerPrompt(
      makeInput({
        relatedEntities: [
          {
            displayName: 'Auth Service',
            entityType: 'SERVICE',
            entityId: 'svc-123',
            status: 'ACTIVE',
            relationship: 'related-to',
            reasoning: 'Authored by an agent during edge discovery',
          },
        ],
      }),
    );
    expect(result).toContain('## CONTEXT');
    expect(result).toContain('Auth Service');
    expect(result).toContain('[related-to]');
    expect(result).toContain('Authored by an agent during edge discovery');
  });

  it('omits context section when no relatedEntities, agentSessions, or proposals', () => {
    const result = buildProposalRefinerPrompt(makeInput());
    expect(result).not.toContain('## CONTEXT');
  });

  it('includes proposal history in context when provided', () => {
    const result = buildProposalRefinerPrompt(
      makeInput({
        proposals: [
          {
            id: asProposalId('prop-old-111'),
            organizationId: asOrganizationId('org-1'),
            projectId: asProjectId('proj-1'),
            type: 'SINGLE' as const,
            action: 'CREATE' as const,
            status: 'APPROVED' as const,
            targetEntityId: 'task-xyz-789',
            targetEntityType: 'TASK' as const,
            updates: {},
            requestorId: 'user-1',
            approvals: [],
            requiredApprovals: 1,
            outOfDateStatus: 'NOT_APPLICABLE',
            reviewedFuture: null,
            createdAt: '2026-04-01T00:00:00Z',
            updatedAt: '2026-04-01T00:00:00Z',
          },
        ],
      }),
    );
    expect(result).toContain('Other proposals on this entity');
    expect(result).toContain('CREATE');
  });

  it('handles proposal with no influences or approvals', () => {
    const result = buildProposalRefinerPrompt(
      makeInput({
        proposal: {
          id: 'prop-minimal',
          action: 'CREATE',
          status: 'PENDING',
          targetEntityId: 'feat-1',
          targetEntityType: 'FEATURE',
          updates: { title: 'New feature' },
        },
      }),
    );
    expect(result).toContain('prop-minimal');
    expect(result).toContain('New feature');
    expect(result).not.toContain('Current Influences');
    expect(result).not.toContain('Approval History');
  });

  it('includes understanding proposal context section', () => {
    const result = buildProposalRefinerPrompt(makeInput());
    expect(result).toContain('Understanding Proposal Context');
    expect(result).toContain('get_full_entity');
  });

  it('does not re-embed ambient platform context — it rides on the additional system prompt', () => {
    const result = buildProposalRefinerPrompt(makeInput());
    expect(result).not.toContain('## Platform Context');
    expect(result).not.toContain('## Entity References (MANDATORY)');
    expect(result).not.toContain('## Link Discovery and Pruning');
  });

  it('includes behavior rules', () => {
    const result = buildProposalRefinerPrompt(makeInput());
    expect(result).toContain('BEHAVIOR — STRICT RULES');
    expect(result).toContain('Never respond with just an acknowledgement');
    expect(result).toContain('No auto-approval');
  });

  it('omits the structural-correction reflection rule', () => {
    const result = buildProposalRefinerPrompt(makeInput());
    expect(result).not.toContain('## Structural-Correction Reflection');
  });
});

it('snapshots the complete reconciliation prompt, including semantic choices and review-only submission', () => {
  const input = makeInput();
  input.proposal.reconciliation = {
    status: 'AGENT_FIX_REQUIRED',
    conflictingPaths: ['/sections/description'],
    currentBases: [
      {
        entityType: 'TASK',
        entityId: '10000000-0000-4000-8000-000000000001',
        version: 'current',
        content: { name: 'Current task', sections: { description: 'Intervening decision' } },
      },
    ],
    interveningProposals: [],
    overlaps: [],
    revisions: [],
  };
  expect(buildProposalRefinerPrompt(input)).toMatchSnapshot();
});

describe('reconcile-mode prompt for a proposal with a long history', () => {
  const targetId = '20000000-0000-4000-8000-000000000001';
  const revisionId = (index: number) => `30000000-0000-4000-8000-00000000000${index}`;
  const paragraph = (marker: string) =>
    `${marker}: The onboarding flow walks a new member through workspace setup, invites, notification preferences and the first project. `.repeat(
      40,
    );
  const featureContent = (marker: string) => ({
    name: `Onboarding (${marker})`,
    sections: {
      description: { content: paragraph(`${marker} description`) },
      requirements: { content: paragraph(`${marker} requirements`) },
      design: { content: paragraph(`${marker} design`) },
      rollout: { content: paragraph(`${marker} rollout`) },
    },
  });
  const basis = (marker: string, version: string) => ({
    entityType: 'TASK' as const,
    entityId: targetId,
    version,
    content: featureContent(marker),
  });

  const revisions = [1, 2, 3, 4, 5, 6].map((index) => ({
    id: revisionId(index),
    proposalId: targetId,
    source: index === 1 ? ('AUTHORING' as const) : ('AGENT_FIX' as const),
    bases: [basis(`baseline-${index}`, `v${index}`)],
    proposedResult: featureContent(`result-${index}`),
    intent: `Intent of revision ${index}`,
    createdAt: `2026-11-2${index}T10:00:00.000Z`,
  }));
  const reviewed = revisions[4]!;

  const state: NonNullable<ProposalRefinerPromptInput['proposal']['reconciliation']> = {
    status: 'AGENT_FIX_REQUIRED',
    futureRevision: 7,
    candidateRevisionId: reviewed.id,
    writtenAt: reviewed.createdAt,
    conflictingPaths: ['sections.description', 'sections.rollout'],
    currentBases: [basis('current-live', 'v-live-9')],
    // Server order is not promised; the reviewed revision is chosen by id.
    revisions: [...revisions].reverse(),
    suggestions: [1, 2, 3, 4, 5].map((index) => ({
      id: `40000000-0000-4000-8000-00000000000${index}`,
      organizationId: '50000000-0000-4000-8000-000000000001',
      projectId: '50000000-0000-4000-8000-000000000002',
      proposalId: targetId,
      status: 'SUPERSEDED' as const,
      candidateRevisionId: revisionId(index),
      proposedResult: featureContent(`suggestion-${index}`),
      createdAt: `2026-11-1${index}T10:00:00.000Z`,
    })),
    interveningProposals: [1, 2, 3].map((index) => ({
      proposalId: `60000000-0000-4000-8000-00000000000${index}`,
      title: `Intervening change ${index}`,
      approvedById: 'user-2',
      approvedByName: 'Robin',
      approvedAt: `2026-11-2${index}T12:00:00.000Z`,
      changedPaths: ['sections.description'],
      overlappingPaths: index === 1 ? ['sections.description'] : [],
      changes: [
        {
          path: 'sections.description',
          before: `intervening-${index}-before`,
          after: `intervening-${index}-after`,
        },
      ],
    })),
    overlaps: [
      {
        path: 'sections.description',
        proposedValue: 'overlap-proposed-value',
        currentValue: 'overlap-current-value',
        interveningProposalId: '60000000-0000-4000-8000-000000000001',
      },
    ],
    mergedResult: featureContent('merge-result'),
  };

  const prompt = buildProposalRefinerPrompt(
    makeInput({
      proposal: {
        ...makeInput().proposal,
        updates: featureContent('proposal-updates'),
        reconciliation: state,
      },
    }),
  );

  it('fits the durable prompt limit that the full state exceeded', () => {
    expect(Buffer.byteLength(JSON.stringify(state, null, 2), 'utf8')).toBeGreaterThan(
      MAX_PROMPT_BYTES,
    );
    expect(Buffer.byteLength(prompt, 'utf8')).toBeLessThan(MAX_PROMPT_BYTES);
  });

  it('keeps everything the agent needs to resolve the whole conflict', () => {
    expect(prompt).toContain('version v-live-9');
    expect(prompt).toContain('current-live description');
    expect(prompt).toContain(`Revision ${reviewed.id}`);
    expect(prompt).toContain('baseline-5 description');
    expect(prompt).toContain('result-5 description');
    expect(prompt).toContain('Intent of revision 5');
    expect(prompt).toContain('sections.description, sections.rollout');
    expect(prompt).toContain('merge-result description');
    for (const index of [1, 2, 3]) {
      expect(prompt).toContain(`Intervening change ${index}`);
      expect(prompt).toContain(`intervening-${index}-after`);
    }
    expect(prompt).toContain('overlap-proposed-value');
    expect(prompt).toContain('overlap-current-value');
  });

  it('leaves out earlier revisions, earlier suggestions and the repeated proposed changes', () => {
    for (const index of [1, 2, 3, 4, 6]) {
      expect(prompt).not.toContain(`result-${index} description`);
      expect(prompt).not.toContain(`baseline-${index} description`);
    }
    expect(prompt).not.toContain('suggestion-');
    expect(prompt).not.toContain('proposal-updates');
    expect(prompt).not.toContain('### Proposed Changes');
  });

  it('contains no indented JSON', () => {
    expect(prompt).not.toMatch(/^\s+"[^"]+": /mu);
  });
});
