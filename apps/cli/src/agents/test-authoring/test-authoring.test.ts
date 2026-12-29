import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PromptTypeRegistry } from '../prompt-type-registry';
import { PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES } from '../prompt-type-registry.test-support';
import { resolveRunWorkspace } from '../run-scope';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import type { RunCreatePayloadTestAuthoring } from '@hey-hey/contracts/agent-bridge';
import { createTestRun, createTestRepoMappingStore } from '../../run/run.test-support';
import { resolveMcpToolNames } from '../mcp-server-config';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import { parseRequirementRecords } from '../entity-context/feature-requirements';
import { TestAuthoringHandler } from './test-authoring.handler';
import type { CheckTestDraftsResult, TestProposalInput } from './test-drafts';

const featureId = '3f1c2b9a-6d4e-4a7b-9c21-5e8f0a1b2c3d';
const otherFeatureId = '8a2d4c6e-1b3f-4d5a-8e7c-9f0a1b2c3d4e';

const requirement = {
  lockAfterFailures: '0b6f3d2a-1c4e-4f5a-9b8c-7d6e5f4a3b21',
  lockMessage: '1c7a4e3b-2d5f-4a6b-8c9d-0e1f2a3b4c52',
  unlockAfterWait: '2d8b5f4c-3e6a-4b7c-9d0e-1f2a3b4c5d63',
  resetLink: '3e9c6a5d-4f7b-4c8d-8e1f-2a3b4c5d6e74',
  resetExpiry: '4f0d7b6e-5a8c-4d9e-9f2a-3b4c5d6e7f85',
  auditRetention: '5a1e8c7f-6b9d-4e0f-8a3b-4c5d6e7f8a96',
};

const requirementRecord = (id: string, statement: string, group?: string) => ({
  id,
  statement,
  ...(group ? { group } : {}),
  designedBy: [],
  fulfilledBy: [],
  contracts: [],
});

/** A Feature as the API returns it, with grouped requirements in its stored section. */
const featureTask = {
  id: featureId,
  name: 'Account Lockout',
  type: 'FEATURE',
  status: 'ACTIVE',
  archivedAt: null,
  projectId: 'test-project-id',
  sections: [
    {
      key: 'requirements',
      materializedMarkdown: JSON.stringify({
        records: [
          requirementRecord(
            requirement.lockAfterFailures,
            'After five consecutive failed sign-in attempts, the account is locked.',
            'Sign-in',
          ),
          requirementRecord(
            requirement.lockMessage,
            'A locked account sees "Your account is locked. Try again in 15 minutes." on the sign-in page.',
            'Sign-in',
          ),
          requirementRecord(
            requirement.unlockAfterWait,
            'A locked account can sign in again 15 minutes after it was locked.',
            'Sign-in',
          ),
          requirementRecord(
            requirement.resetLink,
            'The sign-in page offers a password reset link to a locked account.',
            'Recovery',
          ),
          requirementRecord(
            requirement.resetExpiry,
            'A password reset link stops working 30 minutes after it is sent.',
            'Recovery',
          ),
          requirementRecord(requirement.auditRetention, 'Lockout events are retained for 90 days.'),
        ],
      }),
    },
  ],
};

const testTask = (
  id: string,
  name: string,
  citations: Record<string, unknown>[] | string,
  overrides: Record<string, unknown> = {},
) => ({
  id,
  name,
  type: 'TEST',
  status: 'Ready',
  archivedAt: null,
  projectId: 'test-project-id',
  sections: [
    {
      key: 'requirements',
      materializedMarkdown:
        typeof citations === 'string' ? citations : JSON.stringify({ citations }),
    },
  ],
  ...overrides,
});

/** Tests already in the project, under this Feature and elsewhere. */
const existingTests = [
  testTask('a1b2c3d4-0001-4a00-8000-000000000001', 'Account locks after five failures', [
    { featureId, requirementId: requirement.lockAfterFailures },
  ]),
  // Sits under another Feature but also verifies this Feature's reset link.
  // Stored as Hey Hey writes it on approval: every entry carries a snapshot,
  // and it also checks a Mockup, which is not requirement coverage.
  testTask('a1b2c3d4-0002-4a00-8000-000000000002', 'Locked user recovers access', [
    {
      featureId: otherFeatureId,
      requirementId: '6b2f9d8a-7c0e-4f1a-9b4c-5d6e7f8a9b07',
      snapshot: { fingerprint: `sha256:${'a'.repeat(64)}`, takenAt: '2026-11-30T08:00:00.000Z' },
    },
    {
      featureId,
      requirementId: requirement.resetLink,
      snapshot: { fingerprint: `sha256:${'b'.repeat(64)}`, takenAt: '2026-11-30T08:00:00.000Z' },
    },
    {
      itemId: '8d4b1f0c-9e2a-4b3c-8d6e-7f8a9b0c1d29',
      part: 'CONTENT',
      snapshot: { fingerprint: `sha256:${'c'.repeat(64)}`, takenAt: '2026-11-30T08:00:00.000Z' },
    },
  ]),
  testTask('a1b2c3d4-0003-4a00-8000-000000000003', 'Unrelated profile Test', [
    { featureId: otherFeatureId, requirementId: '7c3a0e9b-8d1f-4a2b-8c5d-6e7f8a9b0c18' },
  ]),
  testTask(
    'a1b2c3d4-0004-4a00-8000-000000000004',
    'Archived message Test',
    [{ featureId, requirementId: requirement.lockMessage }],
    { status: 'ARCHIVED', archivedAt: '2026-11-01T00:00:00.000Z' },
  ),
  testTask('a1b2c3d4-0005-4a00-8000-000000000005', 'Hand-edited Test', '{"citations": "oops"}'),
];

/** The work behind a Feature and the project's Services, as the API lists them. */
interface FeatureWork {
  subtree: unknown[];
  fulfilling: unknown[];
  services: { id: string; name: string }[];
}

/**
 * Serves the Feature and the project's Tests at the network boundary, and the
 * Feature's work and Services when given; without them those reads fail.
 */
const platformApi = (
  tests: () => unknown[],
  target: { id: string } = featureTask,
  work?: FeatureWork,
) =>
  vi.fn<typeof fetch>(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.endsWith(`/${target.id}`)) {
      return Response.json({ data: target });
    }
    if (url.searchParams.get('type') === 'TEST') {
      return Response.json({ data: url.searchParams.get('page') === '1' ? tests() : [] });
    }
    if (work && url.pathname.endsWith('/services')) {
      return Response.json({ data: url.searchParams.get('page') === '1' ? work.services : [] });
    }
    if (work && url.searchParams.get('parentTaskId') === target.id) {
      return Response.json({ data: url.searchParams.get('page') === '1' ? work.subtree : [] });
    }
    if (work && url.searchParams.has('taskIds')) {
      const ids = url.searchParams.getAll('taskIds');
      return Response.json({
        data: work.fulfilling.filter((task) => ids.includes((task as { id: string }).id)),
      });
    }
    return new Response('not found', { status: 404 });
  });

const startAuthoring = async (
  tests: () => unknown[] = () => existingTests,
  target: { id: string } = featureTask,
  work?: FeatureWork,
) => {
  const handler = new TestAuthoringHandler();
  const run = createTestRun();
  run.session.entity = { entityType: 'TASK', entityId: target.id };
  run.session.contextMetadata = {
    ...run.session.contextMetadata,
    organizationId: 'test-org-id',
    projectId: 'test-project-id',
  };
  const fetchImpl = platformApi(tests, target, work);
  const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const deps = {
    apiBaseUrl: 'https://platform.example.test',
    fetchImpl,
    auth: { getAccessToken: async () => 'token' },
    logger,
  } as unknown as PromptTypeHandlerDeps;
  const payload = {
    promptType: 'test_authoring',
    entity: { entityType: 'TASK', entityId: target.id },
    userMessage: '',
  } satisfies RunCreatePayloadTestAuthoring;

  run.createAbortController();
  const context = {
    abortSignal: () => run.abortSignal,
    runId: run.session.agentic_session_id,
    recentUserReplies: [],
    triggerParentMessageId: null,
  };
  await handler.prepare(run.session, payload, deps, context);
  const prompt = handler.buildPrompt(payload, context);
  const [checkDrafts] = handler.submissionTools;
  const check = async (args: Record<string, unknown>): Promise<CheckTestDraftsResult> => {
    const result = await checkDrafts!.execute({ run, runId: run.runId, args });
    const text = z.string().parse(result.content[0]?.['text']);
    return JSON.parse(text) as CheckTestDraftsResult;
  };
  return { handler, prompt, check, deps, logger, run };
};

const signInSuite = {
  key: 'sign-in-lockout',
  name: 'Sign-in lockout',
  purpose: 'Proves a locked account is told why and when it can sign in again.',
  scope:
    'The sign-in page for a locked account. Locking itself and password reset are out of scope.',
  children: [
    {
      key: 'lock-message',
      name: 'Locked account sees the lockout message',
      requirementIds: [requirement.lockMessage],
      goal: 'Show that a locked account is told why.',
      assumptions: 'The account `ana@example.com` exists.',
      steps:
        '1. Lock the account `ana@example.com` by entering a wrong password five times on the sign-in page.\n2. Enter `ana@example.com` and the correct password, then select Sign in.',
      expectedOutcome:
        'The sign-in page shows "Your account is locked. Try again in 15 minutes." and stays on the sign-in page.',
    },
    {
      key: 'unlock-after-wait',
      name: 'Locked account signs in after 15 minutes',
      requirementIds: [requirement.unlockAfterWait],
      goal: 'Show that a lock ends after 15 minutes.',
      assumptions: 'The account `ana@example.com` exists.',
      steps:
        '1. Lock the account `ana@example.com`.\n2. Wait 15 minutes.\n3. Sign in with `ana@example.com` and the correct password.',
      expectedOutcome: 'Sign-in succeeds and the home page opens.',
    },
  ],
};

const resetExpiryLeaf = {
  key: 'reset-expiry',
  name: 'Reset link expires after 30 minutes',
  requirementIds: [requirement.resetExpiry],
  goal: 'Show that a reset link stops working after 30 minutes.',
  assumptions: 'The account `ana@example.com` exists and receives email.',
  steps:
    '1. Request a password reset for `ana@example.com`.\n2. Wait 31 minutes.\n3. Open the reset link from the email.',
  expectedOutcome: 'The reset page says the link has expired and offers to send a new one.',
};

describe('Test authoring', () => {
  it('starts from the Feature requirements and what existing Tests already cover', async () => {
    const { prompt } = await startAuthoring();

    expect(prompt).toContain(
      `${requirement.lockAfterFailures} [group: Sign-in]: After five consecutive failed sign-in attempts, the account is locked. — already cited by @[task:a1b2c3d4-0001-4a00-8000-000000000001|Account locks after five failures]`,
    );
    // A Test under another Feature still covers this Feature's requirement.
    expect(prompt).toContain(
      `${requirement.resetLink} [group: Recovery]: The sign-in page offers a password reset link to a locked account. — already cited by @[task:a1b2c3d4-0002-4a00-8000-000000000002|Locked user recovers access]`,
    );
    // An archived Test no longer covers anything.
    expect(prompt).toContain(`${requirement.lockMessage} [group: Sign-in]: A locked account sees`);
    expect(prompt).toMatch(new RegExp(`${requirement.lockMessage}[^\\n]*— no Test yet`));
    expect(prompt).toContain('@[task:a1b2c3d4-0005-4a00-8000-000000000005|Hand-edited Test]');
    // A snapshotted Test that also checks a Mockup is read, not reported unreadable.
    expect(prompt.split('could not be read')[1] ?? '').not.toContain(
      'a1b2c3d4-0002-4a00-8000-000000000002',
    );
    expect(prompt).toContain('never from what the product does today');
  });

  it('names the Services behind the Feature and how to find what tests them', async () => {
    const authApi = { id: '6a0c3e1f-2b4d-4c5e-8f6a-7b8c9d0e1f20', name: 'Auth API' };
    const mailer = { id: '7b1d4f2a-3c5e-4d6f-9a7b-8c9d0e1f2a31', name: 'Mailer' };
    const work = (id: string, name: string, serviceId: string) => ({
      ...testTask(id, name, []),
      type: 'STANDARD',
      sections: [],
      serviceRelations: [
        { id: `${id.slice(0, -1)}9`, serviceId, taskId: id, createdAt: '2026-11-01T00:00:00Z' },
      ],
    });
    const lockTask = work('c1d2e3f4-0001-4a00-8000-000000000001', 'Lock accounts', authApi.id);
    // Fulfils the reset link requirement from outside the Feature's subtree.
    const resetTask = work('c1d2e3f4-0002-4a00-8000-000000000002', 'Send reset emails', mailer.id);
    const stored = parseRequirementRecords(featureTask.sections[0]?.materializedMarkdown ?? '');
    const records = (stored ?? []).map((record) =>
      record.id === requirement.resetLink
        ? {
            ...record,
            fulfilledBy: [
              { entityType: 'TASK', entityId: resetTask.id, entityTitle: resetTask.name },
            ],
          }
        : record,
    );
    const feature = {
      ...featureTask,
      sections: [{ key: 'requirements', materializedMarkdown: JSON.stringify({ records }) }],
    };

    const { prompt, handler } = await startAuthoring(() => existingTests, feature, {
      subtree: [lockTask],
      fulfilling: [resetTask],
      services: [authApi, mailer],
    });

    expect(prompt).toMatch(
      new RegExp(
        `@\\[service:${authApi.id}\\|Auth API\\][^\\n]*@\\[task:${lockTask.id}\\|Lock accounts\\]`,
      ),
    );
    expect(prompt).toMatch(
      new RegExp(
        `@\\[service:${mailer.id}\\|Mailer\\][^\\n]*@\\[task:${resetTask.id}\\|Send reset emails\\]`,
      ),
    );
    expect(prompt).toMatch(
      new RegExp(
        `${requirement.resetLink}[^\\n]*fulfilled by @\\[task:${resetTask.id}\\|Send reset emails\\]`,
      ),
    );
    expect(prompt).toContain('TESTED_BY');
    expect(prompt).toContain('offer_requirement_test_setup');
    // The recorded testing choice rides on the same get_edges read, with its date.
    expect(prompt).toContain('testingByService');
    expect(prompt).toMatch(/not_wanted[\s\S]*not_yet/);
    expect(handler.submissionTools.map(({ name }) => name)).toContain(
      'offer_requirement_test_setup',
    );
  });

  it('still prepares authoring when the Services behind the Feature cannot be read', async () => {
    const { prompt, logger } = await startAuthoring();

    expect(prompt).toContain(requirement.lockAfterFailures);
    expect(prompt).not.toContain('@[service:');
    expect(logger.warn).toHaveBeenCalledWith(
      'test_authoring.involved_services.unreadable',
      expect.objectContaining({ featureId }),
    );
  });

  it('turns checked drafts into Test proposals under the Feature that cite its requirements', async () => {
    const { check } = await startAuthoring();

    const result = await check({ drafts: [signInSuite, resetExpiryLeaf] });

    expect(result.status).toBe('ready');
    expect(result.problems).toEqual([]);
    const [suiteGroup, standalone] = result.submissions;
    expect(suiteGroup?.kind).toBe('suite_group');
    const tests = suiteGroup?.kind === 'suite_group' ? suiteGroup.tests : [];
    expect(tests.map((test) => [test.draftKey, test.parent])).toEqual([
      ['sign-in-lockout', { featureId }],
      ['lock-message', { draftKey: 'sign-in-lockout' }],
      ['unlock-after-wait', { draftKey: 'sign-in-lockout' }],
    ]);
    const sectionsOf = (test: TestProposalInput | undefined) =>
      Object.fromEntries(test?.sections.map((section) => [section.key, section.content]) ?? []);

    expect(tests.every((test) => test.type === 'TEST')).toBe(true);
    expect(sectionsOf(tests[0])).toEqual({
      purpose: signInSuite.purpose,
      scope: signInSuite.scope,
      requirements: {
        citations: [
          { featureId, requirementId: requirement.lockMessage },
          { featureId, requirementId: requirement.unlockAfterWait },
        ],
      },
    });
    expect(sectionsOf(tests[1])).toEqual({
      goal: signInSuite.children[0]!.goal,
      assumptions: signInSuite.children[0]!.assumptions,
      steps: signInSuite.children[0]!.steps,
      expectedOutcome: signInSuite.children[0]!.expectedOutcome,
      requirements: { citations: [{ featureId, requirementId: requirement.lockMessage }] },
    });

    expect(standalone).toEqual({
      kind: 'standalone',
      test: {
        draftKey: 'reset-expiry',
        type: 'TEST',
        name: resetExpiryLeaf.name,
        parent: { featureId },
        sections: [
          { key: 'goal', content: resetExpiryLeaf.goal },
          { key: 'assumptions', content: resetExpiryLeaf.assumptions },
          { key: 'steps', content: resetExpiryLeaf.steps },
          { key: 'expectedOutcome', content: resetExpiryLeaf.expectedOutcome },
          {
            key: 'requirements',
            content: { citations: [{ featureId, requirementId: requirement.resetExpiry }] },
          },
        ],
      },
    });
    expect(result.uncoveredRequirements).toEqual([
      {
        requirementId: requirement.auditRetention,
        statement: 'Lockout events are retained for 90 days.',
      },
    ]);
  });

  it('proposes one Test for several requirements, the Diagram element and the Mockup it checks', async () => {
    const element = {
      ...testTask('d1e2f3a4-0001-4a00-8000-000000000001', 'Lockout store', []),
      type: 'DIAGRAM_ELEMENT',
      sections: [],
    };
    const removed = { ...element, id: 'd1e2f3a4-0002-4a00-8000-000000000002', status: 'ARCHIVED' };
    const mockup = {
      ...element,
      id: 'd1e2f3a4-0003-4a00-8000-000000000003',
      name: 'Locked sign-in page',
      type: 'mockup',
    };
    const { check } = await startAuthoring(() => existingTests, featureTask, {
      subtree: [],
      fulfilling: [element, removed, mockup],
      services: [],
    });
    const requirementIds = [
      requirement.lockMessage,
      requirement.unlockAfterWait,
      requirement.resetExpiry,
    ];
    const draft = {
      ...resetExpiryLeaf,
      requirementIds,
      diagramElementIds: [element.id],
      mockupIds: [mockup.id],
    };

    const result = await check({ drafts: [draft] });

    expect(result.problems).toEqual([]);
    const [submission] = result.submissions;
    const test = submission?.kind === 'standalone' ? submission.test : undefined;
    expect(test?.sections.find(({ key }) => key === 'requirements')?.content).toEqual({
      citations: [
        ...requirementIds.map((requirementId) => ({ featureId, requirementId })),
        { itemId: element.id, part: 'CONTENT' },
        { itemId: mockup.id, part: 'CONTENT' },
      ],
    });

    const refused = await check({ drafts: [{ ...draft, diagramElementIds: [removed.id] }] });
    expect(refused.problems.map(({ code }) => code)).toEqual(['unknown_diagram_element']);

    const notMockup = await check({ drafts: [{ ...draft, mockupIds: [element.id] }] });
    expect(notMockup.problems.map(({ code }) => code)).toEqual(['unknown_mockup']);
  });

  it('refuses a leaf without a goal or assumptions', async () => {
    const { check } = await startAuthoring();
    const { goal: _goal, assumptions: _assumptions, ...draft } = resetExpiryLeaf;

    const result = await check({ drafts: [draft] });

    expect(result.problems.map(({ code }) => code)).toEqual([
      'leaf_missing_goal',
      'leaf_missing_assumptions',
    ]);
  });

  it('skips a requirement marked as not wanting Tests and tells the agent who chose it, when and why', async () => {
    const testsNotWanted = {
      reason: 'Retention is checked by the yearly audit.',
      recordedAt: '2026-12-19T09:30:00.000Z',
      recordedBy: 'Ana',
    };
    const stored = JSON.parse(featureTask.sections[0]!.materializedMarkdown) as {
      records: { id: string }[];
    };
    const records = stored.records.map((record) =>
      record.id === requirement.auditRetention ? { ...record, testsNotWanted } : record,
    );
    const marked = {
      ...featureTask,
      sections: [{ key: 'requirements', materializedMarkdown: JSON.stringify({ records }) }],
    };

    const { check, prompt } = await startAuthoring(() => existingTests, marked);
    const result = await check({ drafts: [resetExpiryLeaf] });

    const lineFor = (id: string) => prompt.split('\n').find((line) => line.startsWith(`- ${id}`));
    expect(lineFor(requirement.auditRetention)).toContain('2026-12-19');
    expect(lineFor(requirement.auditRetention)).toContain(testsNotWanted.recordedBy);
    expect(lineFor(requirement.auditRetention)).toContain(testsNotWanted.reason);
    expect(lineFor(requirement.resetExpiry)).not.toContain(testsNotWanted.reason);

    expect(result.uncoveredRequirements.map(({ requirementId }) => requirementId)).toEqual([
      requirement.lockMessage,
      requirement.unlockAfterWait,
    ]);
    expect(result.testsNotWantedRequirements).toEqual([
      {
        requirementId: requirement.auditRetention,
        statement: 'Lockout events are retained for 90 days.',
        testsNotWanted,
      },
    ]);
  });

  it('refuses incomplete drafts and citations outside the Feature', async () => {
    const { check } = await startAuthoring();

    const result = await check({
      drafts: [
        {
          ...signInSuite,
          scope: ' ',
          children: [{ ...signInSuite.children[0]!, expectedOutcome: '' }],
        },
        { ...resetExpiryLeaf, requirementIds: ['7c3a0e9b-8d1f-4a2b-8c5d-6e7f8a9b0c18'] },
        {
          key: 'no-citation',
          name: 'Uncited',
          goal: 'Show the page opens.',
          assumptions: 'Nothing is needed.',
          steps: '1. Open the sign-in page.',
          expectedOutcome: 'It opens.',
        },
      ],
    });

    expect(result.status).toBe('needs_changes');
    expect(result.submissions).toEqual([]);
    expect(result.problems.map(({ draftKey, code }) => [draftKey, code])).toEqual([
      ['sign-in-lockout', 'suite_missing_scope'],
      ['lock-message', 'leaf_missing_expected_outcome'],
      ['reset-expiry', 'unknown_requirement'],
      ['no-citation', 'leaf_without_citation'],
    ]);
  });

  it('gives an already-tested requirement no new Test unless the person asked for one', async () => {
    const { check } = await startAuthoring();
    const duplicate = {
      key: 'lock-again',
      name: 'Account locks after five failures from a new device',
      requirementIds: [requirement.lockAfterFailures],
      goal: 'Show that a new device changes nothing.',
      assumptions: 'The account `ana@example.com` exists.',
      steps:
        '1. On a new browser, enter `ana@example.com` with a wrong password five times on the sign-in page.',
      expectedOutcome:
        'The account is locked: a sixth attempt with the correct password is refused.',
    };

    const refused = await check({ drafts: [duplicate] });
    expect(refused.status).toBe('needs_changes');
    expect(refused.problems).toEqual([
      expect.objectContaining({ draftKey: 'lock-again', code: 'already_covered' }),
    ]);

    const asked = await check({
      drafts: [duplicate],
      duplicatesRequestedFor: [requirement.lockAfterFailures],
    });
    expect(asked.status).toBe('ready');
    expect(asked.submissions).toHaveLength(1);
  });

  it.each(['cancelled', 'completed'])('stops serving drafts after the Turn is %s', async (end) => {
    const { run, check } = await startAuthoring();
    if (end === 'cancelled') {
      run.abort();
    } else {
      run.resetAbort();
    }
    await expect(check({ drafts: [resetExpiryLeaf] })).rejects.toThrow(
      'prepared Test authoring session',
    );
  });

  it('counts Tests approved during the session as coverage', async () => {
    let tests = existingTests;
    const { check } = await startAuthoring(() => tests);
    expect((await check({ drafts: [resetExpiryLeaf] })).status).toBe('ready');

    tests = [
      ...existingTests,
      testTask('a1b2c3d4-0006-4a00-8000-000000000006', 'Reset link expires after 30 minutes', [
        { featureId, requirementId: requirement.resetExpiry },
      ]),
    ];

    const afterApproval = await check({ drafts: [resetExpiryLeaf] });
    expect(afterApproval.problems).toEqual([
      expect.objectContaining({ draftKey: 'reset-expiry', code: 'already_covered' }),
    ]);
  });

  it('prepares a review on the existing leaf without enumerating other Tests', async () => {
    const target = { ...existingTests[0]!, isTestSuite: false };
    const listTests = vi.fn(() => existingTests);
    const { prompt, handler, run } = await startAuthoring(listTests, target);
    expect(prompt).toContain(target.id);
    expect(prompt).toContain('edit_work_item');
    expect(handler.resolveAdditionalAllowedTools({ session: run.session })).toContain(
      'edit_work_item',
    );
    expect(listTests).not.toHaveBeenCalled();
  });

  it('can only propose Tests, never write a work item or code directly', async () => {
    const { handler } = await startAuthoring();
    const tools = resolveMcpToolNames({ useCase: handler.mcpToolUseCase });

    expect(tools).toContain('create_work_item');
    for (const directWrite of [
      'edit_work_item',
      'create_edge',
      'update_edge',
      'delete_edge',
      'create_design_doc',
      'edit_design_doc',
      'update_proposal',
      'propose_future_revision',
      'create_hint',
    ]) {
      expect(tools).not.toContain(directWrite);
    }
    expect(handler.builtinTools).toEqual([]);
    expect(handler.eligibleWorkItemTypeKeys).toEqual(['FEATURE', 'TEST']);
  });
});

it('keeps drafting isolated and hands requested edits only to the admitted testing Service', async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), 'runner-setup-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const testing = { id: 'testing', path: join(root, 'testing') };
  await mkdir(testing.path);
  const registry = new PromptTypeRegistry(PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES);
  const { handler, run } = await startAuthoring();
  run.session.services = [{ id: 'app', path: root }];
  run.session.launchServiceId = 'app';
  const launchRegistered = vi
    .fn<PromptTypeHandlerDeps['childAgentLauncher']['launchRegistered']>()
    .mockImplementation(async (id, { parentSession }) => {
      const config = registry.getChildHandler(id)?.childConfig;
      expect(config?.builtinAllowedTools).toContain('Write');
      expect(config?.codexSandboxMode).toBe('workspace-write');
      const workspace = await resolveRunWorkspace({
        session: parentSession,
        repoStore: createTestRepoMappingStore(),
      });
      if (!workspace.ok) {
        throw new Error(workspace.message);
      }
      expect(workspace.cwd).toBe(testing.path);
      await writeFile(join(workspace.cwd, 'runner.config.json'), '{}');
      return { assistantCompleted: true, outputText: 'Added runner configuration', usage: {} };
    });
  vi.spyOn(run, 'childAgentLauncher', 'get').mockReturnValue({
    launchRegistered,
    resolveChildHandler: vi.fn(),
  });
  expect(handler.builtinTools).toEqual([]);
  expect(handler.submissionTools.map((tool) => tool.name)).toContain(
    'request_agent_session_service_scope',
  );
  const tool = handler.submissionTools.find((tool) => tool.name === 'setup_test_runner')!;
  const args = { serviceId: 'testing', editInstructions: 'Add the runner configuration' };
  const execute = () => tool.execute({ run, runId: run.runId, args });
  await expect(execute()).rejects.toThrow();
  expect(launchRegistered).not.toHaveBeenCalled();

  run.session.services.push(testing);
  await execute();
  expect(await readFile(join(testing.path, 'runner.config.json'), 'utf8')).toBe('{}');
  await expect(readFile(join(root, 'runner.config.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
  expect(launchRegistered).toHaveBeenCalledWith(
    'setup_test_runner',
    expect.objectContaining({
      payload: args,
      parentSession: expect.objectContaining({ launchServiceId: 'testing', services: [testing] }),
    }),
  );
  expect(run.session.services).toHaveLength(2);
});
