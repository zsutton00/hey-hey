import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import type {
  ProposalResponseDto,
  RequirementTestsReportPayload,
  TestsCardPayload,
} from '@hey-hey/contracts/api/models';
import { createTestMessagePoster, createTestRun } from '../../run/run.test-support';
import type { MessagePoster } from '../../run/message-poster';
import { handleAssistantComplete } from '../../run/handlers/assistant-complete';
import { makeDeps, makeTestTurn } from '../../run/handlers/__test-utils';
import { PendingQuestionStore } from '../../run/pending-question-store';
import type { Run } from '../../run/run';
import type { AssistantCompleteEvent } from '../../run/types';
import type { RegisteredChildLaunchRequest } from '../../run/child-agent-launcher';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import { PromptTypeRegistry } from '../prompt-type-registry';
import { PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES } from '../prompt-type-registry.test-support';
import { OFFER_TEST_SETUP_TOOL_NAME } from '../test-setup/test-setup';
import {
  DRAFT_REQUIREMENT_TESTS_TOOL_NAME,
  LIST_REQUIREMENT_TESTS_TOOL_NAME,
  requirementTestTools,
} from './coding-session-tools';
import { validateToolArgs } from '../submission-tools/argument-validation';
import type { SettledTurn } from './tests-card';
import {
  REQUIREMENT_TEST_DRAFTER_ID,
  buildRequirementTestDrafterPrompt,
  type RequirementTestDrafterPayload,
} from './requirement-test-drafter.handler';

const uuid = (tail: number) => `3f1c2b9a-6d4e-4a7b-9c21-${String(tail).padStart(12, '0')}`;

const taskId = uuid(1);
const lockout = { id: uuid(10), name: 'Account Lockout' };
const search = { id: uuid(11), name: 'Search' };
const requirements = {
  locks: { id: uuid(20), statement: 'Five failed sign-ins lock the account.' },
  unlocks: { id: uuid(21), statement: 'A locked account unlocks after 15 minutes.' },
  finds: { id: uuid(22), statement: 'Search finds an item by its title.' },
  internal: { id: uuid(23), statement: 'Search keeps its index under 1 GB.' },
};
const apiService = { id: uuid(30), name: 'API' };
const conversationId = uuid(40);

interface Requirement {
  id: string;
  statement: string;
  testsNotWanted?: { reason?: string; recordedAt?: string; recordedBy?: string };
  fulfilledBy?: { entityType: string; entityId: string; entityTitle: string }[];
}

/** A task that names the Services its work was done in. */
const workTask = (id: string, services: { id: string }[]) => ({
  id,
  name: `Work ${id.slice(-2)}`,
  type: 'STANDARD',
  status: 'ACTIVE',
  archivedAt: null,
  projectId: 'test-project-id',
  serviceRelations: services.map((service) => ({
    id: uuid(90),
    serviceId: service.id,
    taskId: id,
    createdAt: '2026-12-01T00:00:00Z',
  })),
});

const withoutTests = (service: { id: string; name: string }, scope?: string) => ({
  ...service,
  config: {
    testing: {
      version: 1,
      choice: 'not_wanted',
      reason: 'Prototype',
      ...(scope ? { scope } : {}),
      recordedAt: '2026-12-01T00:00:00Z',
      recordedBy: 'Ana',
    },
  },
});

const fulfilled = (feature: { id: string; name: string }, requirement: Requirement) => ({
  featureId: feature.id,
  featureName: feature.name,
  requirement: { designedBy: [], fulfilledBy: [], contracts: [], ...requirement },
});

const named = ({ featureId, requirement }: ReturnType<typeof fulfilled>) => ({
  featureId,
  requirementId: requirement.id,
});

const locks = named(fulfilled(lockout, requirements.locks));
const unlocks = named(fulfilled(lockout, requirements.unlocks));

const citing = (...pairs: [{ id: string }, { id: string }][]) => ({
  citations: pairs.map(([feature, requirement]) => ({
    featureId: feature.id,
    requirementId: requirement.id,
  })),
});

const liveTest = (id: string, name: string, content: object) => ({
  id,
  name,
  type: 'TEST',
  status: 'Ready',
  archivedAt: null,
  projectId: 'test-project-id',
  sections: [{ key: 'requirements', materializedMarkdown: JSON.stringify(content) }],
});

const mockup = (
  id: string,
  name: string,
  testsNotWanted?: { reason?: string; recordedAt?: string; recordedBy?: string },
) => ({
  id,
  name,
  type: 'mockup',
  status: 'Ready',
  archivedAt: null,
  projectId: 'test-project-id',
  sections: [],
  ...(testsNotWanted ? { testsNotWanted } : {}),
});

const testProposal = (
  id: string,
  overrides: Partial<Omit<ProposalResponseDto, 'conversationId'>> & { conversationId?: string },
  content?: object,
) => ({
  id,
  action: 'CREATE',
  status: 'DRAFT',
  title: `Proposed ${id.slice(-2)}`,
  targetEntityId: '00000000-0000-0000-0000-000000000000',
  targetEntityType: 'TASK',
  conversationId,
  createdAt: '2026-12-20T10:00:00.000Z',
  updates: {
    type: 'TEST',
    name: 'Test',
    ...(content ? { sections: [{ key: 'requirements', content }] } : {}),
  },
  ...overrides,
});

/** The project as the platform API serves it; tests change it as a drafter would. */
interface Platform {
  fulfilled: ReturnType<typeof fulfilled>[] | null;
  unreadableFeatures?: { featureId: string; featureName: string; reason: string }[];
  tests: ReturnType<typeof liveTest>[];
  proposals: ReturnType<typeof testProposal>[];
  services: object[];
  /** Work behind the requirements, served by id. */
  work?: ReturnType<typeof workTask>[];
  /** Tests lists the session saved before this process started, oldest first. */
  savedLists?: { id: string; payload: RequirementTestsReportPayload }[];
  /** System messages already in the conversation. */
  messages?: object[];
  messagesUnreadable?: boolean;
  /** Test results, served by id. */
  results?: { id: string; payload: object }[];
  /** Features that fail to load. */
  brokenFeatures?: string[];
  /** Mockups, served by id. */
  mockups?: ReturnType<typeof mockup>[];
  /** Mockups that fail to load. */
  brokenMockups?: string[];
}

const features = [lockout, search];

/** A Feature holding every requirement of these tests that belongs to it, as the platform serves it. */
const featureItem = (platform: Platform, feature: { id: string; name: string }) => {
  const own =
    feature.id === lockout.id
      ? [requirements.locks, requirements.unlocks]
      : [requirements.finds, requirements.internal];
  const records = own.map((entry) => {
    const linked = platform.fulfilled?.find(({ requirement }) => requirement.id === entry.id);
    return linked?.requirement ?? fulfilled(feature, entry).requirement;
  });
  return {
    id: feature.id,
    name: feature.name,
    type: 'FEATURE',
    status: 'ACTIVE',
    archivedAt: null,
    projectId: 'test-project-id',
    sections: [{ key: 'requirements', materializedMarkdown: JSON.stringify({ records }) }],
  };
};

const serve = (platform: Platform) =>
  vi.fn<typeof fetch>(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const firstPage = (url.searchParams.get('page') ?? '1') === '1';
    const result = (platform.results ?? []).find(({ id }) =>
      url.pathname.endsWith(`/reports/${id}`),
    );
    if (result) {
      return Response.json({ data: { id: result.id, payload: result.payload } });
    }
    if (platform.brokenMockups?.some((id) => url.pathname.endsWith(`/work-items/${id}`))) {
      return new Response('unavailable', { status: 503 });
    }
    const shown = platform.mockups?.find(({ id }) => url.pathname.endsWith(`/work-items/${id}`));
    if (shown) {
      return Response.json({ data: shown });
    }
    const feature = features.find(({ id }) => url.pathname.endsWith(`/work-items/${id}`));
    if (feature) {
      return platform.brokenFeatures?.includes(feature.id)
        ? new Response('unavailable', { status: 503 })
        : Response.json({ data: featureItem(platform, feature) });
    }
    if (url.pathname.endsWith('/reports')) {
      const newestFirst = [...(platform.savedLists ?? [])].reverse();
      return Response.json({
        data: newestFirst.map((saved) => ({ ...saved, reportType: 'REQUIREMENT_TESTS' })),
      });
    }
    if (url.pathname.endsWith('/messages')) {
      if (platform.messagesUnreadable) {
        return new Response('unavailable', { status: 503 });
      }
      return Response.json({ data: firstPage ? (platform.messages ?? []) : [] });
    }
    if (url.pathname.endsWith('/fulfilled-requirements')) {
      return platform.fulfilled
        ? Response.json({
            data: {
              requirements: platform.fulfilled,
              unreadableFeatures: platform.unreadableFeatures ?? [],
            },
          })
        : new Response('unavailable', { status: 503 });
    }
    if (url.pathname.endsWith('/proposals')) {
      const conversations = url.searchParams.getAll('conversationIds');
      const status = url.searchParams.get('status');
      const data = platform.proposals.filter(
        (proposal) =>
          (!status || proposal.status === status) &&
          (conversations.length === 0 || conversations.includes(proposal.conversationId)),
      );
      return Response.json({ data: { data, total: data.length } });
    }
    if (url.pathname.endsWith('/services')) {
      return Response.json({ data: firstPage ? platform.services : [] });
    }
    if (url.searchParams.get('type') === 'TEST') {
      return Response.json({ data: firstPage ? platform.tests : [] });
    }
    if (url.searchParams.has('taskIds')) {
      const ids = url.searchParams.getAll('taskIds');
      const items = [...(platform.work ?? []), ...(platform.mockups ?? [])];
      return Response.json({ data: items.filter(({ id }) => ids.includes(id)) });
    }
    return new Response('not found', { status: 404 });
  });

type Check = (args: object) => Promise<{ status: string; problems: { code: string }[] }>;
/** Returns the drafter's last message, if it says anything. */
type Drafter = (
  check: Check,
  payload: RequirementTestDrafterPayload,
) => void | string | Promise<void | string>;

const toolNamed = (name: string) => {
  const tool = requirementTestTools.find((candidate) => candidate.name === name);
  if (!tool) {
    throw new Error(`${name} is not offered to coding sessions.`);
  }
  return tool;
};

const textOf = (content: readonly { [key: string]: unknown }[]) =>
  z.string().parse(content[0]?.['text']);

/** A drafter that drafts nothing and, as it must, records why for every requirement it was given. */
const draftsNothing: Drafter = async (check, payload) => {
  for (const featureId of new Set(payload.requirements.map(({ featureId }) => featureId))) {
    const notDrafted = payload.requirements
      .filter((requirement) => requirement.featureId === featureId)
      .map(({ id }) => ({ requirementId: id, reason: 'Nothing a person can see changes.' }));
    await check({ featureId, notDrafted });
  }
};

const codingTurn = {
  promptType: 'implement',
  terminalOutcome: 'COMPLETED',
  userMessage: null,
} as const;
const reviewTurn = {
  promptType: 'code_review',
  terminalOutcome: 'COMPLETED',
  userMessage: null,
} as const;

/** A coding session on the task, whose drafter does what `drafter` says. */
const startSession = (
  platform: Platform,
  drafter: Drafter = draftsNothing,
  questionsDirectory = join(tmpdir(), 'no-saved-questions'),
) => {
  const launches: { handlerId: string; request: RegisteredChildLaunchRequest }[] = [];
  const handlerDeps = {
    apiBaseUrl: 'https://platform.example.test',
    fetchImpl: serve(platform),
    auth: { getAccessToken: async () => 'token' },
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    childAgentLauncher: {
      launchRegistered: async (handlerId: string, request: RegisteredChildLaunchRequest) => {
        launches.push({ handlerId, request });
        const check: Check = async (args) => {
          const result = await request.childSubmissionTool!.execute({
            runId: 'child',
            args: { ...args },
          });
          return JSON.parse(textOf(result.content));
        };
        const said = await drafter(check, request.payload as RequirementTestDrafterPayload);
        return { assistantCompleted: true, ...(said ? { outputText: said } : {}) };
      },
    },
  } as unknown as PromptTypeHandlerDeps;
  const posted: Parameters<MessagePoster['createOutOfBand']>[0][] = [];
  const poster = createTestMessagePoster({
    createOutOfBand: (request) => {
      posted.push(request);
      return Promise.resolve(`message-${String(posted.length)}`);
    },
  });
  const updates: { messageId: string; data: object }[] = [];
  const updateCard = vi
    .spyOn(poster, 'completeConfirmed')
    .mockImplementation(async (_organizationId, _projectId, messageId, { data }) => {
      updates.push({ messageId, data: data ?? {} });
    });
  const followUps = {
    admit: vi.fn(() => Promise.resolve({ replayed: false })),
    durableInputReady: vi.fn(),
  };
  const run: Run = createTestRun(
    { conversationId },
    {
      handlerDeps,
      poster,
      runFollowUpAdmission: followUps,
      requirementTestSetup: {
        questions: new PendingQuestionStore(() => questionsDirectory),
        platform: {} as never,
        services: {} as never,
      },
    },
  );
  run.session.entity = { entityType: 'TASK', entityId: taskId };
  run.session.contextMetadata = {
    ...run.session.contextMetadata,
    organizationId: 'test-org-id',
    projectId: 'test-project-id',
  };
  run.session.services = [{ ...apiService, path: '/repo' }] as never;
  run.createAbortController();

  const saved: RequirementTestsReportPayload[] = [];
  const saveReport = vi.spyOn(run, 'saveReport').mockImplementation(async (args) => {
    saved.push(args['payload'] as RequirementTestsReportPayload);
    return uuid(700 + saved.length);
  });
  /** Calls a tool naming the linked requirements, unless the test names others. */
  const calling =
    (name: string) =>
    async (
      args: Record<string, unknown> = { requirements: (platform.fulfilled ?? []).map(named) },
    ) => {
      const result = await toolNamed(name).execute({ run, runId: run.runId, args });
      return textOf(result.content);
    };
  /** What the coding agent does when its work is done. */
  const list = calling(LIST_REQUIREMENT_TESTS_TOOL_NAME);
  /** What it does when the person asks for Tests. */
  const draft = calling(DRAFT_REQUIREMENT_TESTS_TOOL_NAME);
  const cardsIn = (data: object | undefined) =>
    ((data as { uiElements?: { type: string; payload: unknown }[] } | undefined)?.uiElements ?? [])
      .filter(({ type }) => type === 'tests_card')
      .map(({ payload }) => payload as TestsCardPayload);
  /** The Tests cards posted to the conversation, newest last. */
  const cards = () => posted.flatMap(({ dto }) => cardsIn(dto.data));
  /** What was written over cards already in the conversation, newest last. */
  const cardUpdates = () =>
    updates.flatMap(({ messageId, data }) => cardsIn(data).map((card) => ({ messageId, card })));
  let turns = 0;
  /**
   * One turn of the coding agent: it works, replies, and the turn settles. Returns the proposals
   * the reply it posted carries.
   */
  const turn = async (
    work: () => Promise<unknown>,
    settled: SettledTurn = codingTurn,
  ): Promise<string[]> => {
    turns += 1;
    const active = makeTestTurn(undefined, `turn-${String(turns)}`);
    run.setActiveTurn(active);
    await work();
    await handleAssistantComplete(
      { kind: 'assistant_complete', runId: run.runId, summary: 'Done.' } as AssistantCompleteEvent,
      run,
      makeDeps(poster),
      active,
    );
    const reply = posted.at(-1)?.dto as { proposalIds?: string[] };
    await run.requirementTests.card.showAfterTurn(settled);
    run.setActiveTurn(null);
    return reply.proposalIds ?? [];
  };
  return {
    run,
    list,
    draft,
    launches,
    saved,
    saveReport,
    cards,
    cardUpdates,
    updateCard,
    turn,
    followUps,
    logger: handlerDeps.logger,
  };
};

const leaf = (key: string, requirementIds: string[]) => ({
  key,
  name: key,
  requirementIds,
  goal: 'Show the requirement holds.',
  assumptions: 'An account exists.',
  steps: '1. Open the sign-in page.',
  expectedOutcome: 'The page says the account is locked.',
});

const emptyPlatform = (overrides: Partial<Platform> = {}): Platform => ({
  fulfilled: [fulfilled(lockout, requirements.locks), fulfilled(lockout, requirements.unlocks)],
  tests: [],
  proposals: [],
  services: [apiService],
  ...overrides,
});

/** One requirement wholly in API, which wants no Tests, and one also delivered in Web, which does. */
const apiAndWebPlatform = (apiScope?: string) => {
  const webService = { id: uuid(31), name: 'Web' };
  const webTask = workTask(uuid(2), [webService]);
  return emptyPlatform({
    fulfilled: [
      fulfilled(lockout, requirements.locks),
      fulfilled(lockout, {
        ...requirements.unlocks,
        fulfilledBy: [{ entityType: 'TASK', entityId: webTask.id, entityTitle: webTask.name }],
      }),
    ],
    services: [withoutTests(apiService, apiScope), webService],
    work: [workTask(taskId, [apiService]), webTask],
  });
};

describe('The list saved when coding work finishes', () => {
  it('keeps the valid items when some plans are invalid, and says which to correct', async () => {
    const session = startSession(emptyPlatform());
    const tool = toolNamed(LIST_REQUIREMENT_TESTS_TOOL_NAME);
    const [locks, unlocks] = (emptyPlatform().fulfilled ?? []).map(named);
    const args = {
      requirements: [
        { ...locks, plan: 'Fail to sign in five times and see the lock.' },
        { ...unlocks, plan: '   ' },
      ],
    };

    expect(validateToolArgs({ inputSchema: tool.boundarySchema! }, args)).toBeNull();
    const result = await tool.execute({ run: session.run, runId: session.run.runId, args });

    expect(textOf(result.content.slice(1))).toContain(unlocks!.requirementId);
    expect(textOf(result.content.slice(1))).not.toContain(locks!.requirementId);
    const [card] = session.saved;
    expect(card?.requirementsWithoutTests).toEqual([
      expect.objectContaining({ ...locks, plan: 'Fail to sign in five times and see the lock.' }),
      expect.not.objectContaining({ plan: expect.anything() }),
    ]);
  });

  it('names what is tested and untested, and drafts nothing', async () => {
    const existing = liveTest(uuid(50), 'Locks', citing([lockout, requirements.locks]));
    const platform = emptyPlatform({
      fulfilled: [
        fulfilled(lockout, requirements.locks),
        fulfilled(lockout, requirements.unlocks),
        fulfilled(search, requirements.finds),
      ],
      tests: [existing],
      // A Test waiting for approval, even from another session, counts as present.
      proposals: [
        testProposal(
          uuid(60),
          { conversationId: uuid(41) },
          citing([lockout, requirements.unlocks]),
        ),
      ],
    });
    const { run, list, launches, saved, cards } = startSession(platform);

    const reply = await list();
    await run.requirementTests.card.showAfterTurn(codingTurn);

    const coverage = {
      outcome: 'LISTED',
      testsAdded: [],
      testsUpdated: [],
      requirementsWithTests: [
        { ...locks, tests: [{ testId: existing.id }] },
        { ...unlocks, tests: [{ proposalId: uuid(60) }] },
      ],
      requirementsWithoutTests: [{ featureId: search.id, requirementId: requirements.finds.id }],
    };
    expect(launches).toEqual([]);
    expect(saved).toEqual([expect.objectContaining(coverage)]);
    expect(cards()).toEqual([expect.objectContaining(coverage)]);
    expect(reply).toContain(`@[task:${existing.id}|Locks]`);
    expect(reply).toContain(requirements.finds.statement);
  });

  it('shows the card when everything is already tested', async () => {
    const { run, list, cards } = startSession(
      emptyPlatform({
        fulfilled: [fulfilled(lockout, requirements.locks)],
        tests: [liveTest(uuid(50), 'Locks', citing([lockout, requirements.locks]))],
      }),
    );

    await list();
    await run.requirementTests.card.showAfterTurn(codingTurn);

    expect(cards()).toHaveLength(1);
  });

  it('still says why a requirement the person chose got no Test after a later turn lists again', async () => {
    const { list, draft, saved } = startSession(emptyPlatform());

    await list();
    await draft({ requirements: [unlocks] });
    await list();

    expect(saved.at(-1)).toMatchObject({ outcome: 'LISTED' });
    expect(saved.at(-1)?.requirementsWithoutTests).toEqual([
      locks,
      { ...unlocks, reason: 'Nothing a person can see changes.' },
    ]);
  });

  it('does not lose a request for Tests made while the list is still being read', async () => {
    const { list, draft, launches, saved } = startSession(emptyPlatform());

    await Promise.all([list(), draft({ requirements: [unlocks] })]);

    expect(launches).toHaveLength(1);
    expect(saved.map(({ outcome }) => outcome)).toEqual(['LISTED', 'DRAFTED']);
  });
});

describe('Tests a person asks for', () => {
  it('lists Tests added, updated and missing across Features, with no files changed', async () => {
    const existing = liveTest(uuid(50), 'Search by title', citing([search, requirements.finds]));
    const platform = emptyPlatform({
      fulfilled: [
        fulfilled(lockout, requirements.locks),
        fulfilled(lockout, requirements.unlocks),
        fulfilled(search, requirements.finds),
        fulfilled(search, requirements.internal),
      ],
      tests: [existing],
    });
    const { draft, saved } = startSession(platform, async (check) => {
      const both = [requirements.locks.id, requirements.unlocks.id];
      const ready = await check({ featureId: lockout.id, drafts: [leaf('lockout', both)] });
      expect(ready.status).toBe('ready');
      const gap = { requirementId: requirements.internal.id, reason: 'Nobody can see the index.' };
      await check({ featureId: search.id, notDrafted: [gap] });
      platform.proposals.push(
        testProposal(
          uuid(60),
          {},
          citing([lockout, requirements.locks], [lockout, requirements.unlocks]),
        ),
        testProposal(uuid(61), { action: 'UPDATE', targetEntityId: existing.id, updates: {} }),
        testProposal(uuid(62), {
          action: 'UPDATE',
          targetEntityId: existing.id,
          updates: {},
          createdAt: '2026-12-20T11:00:00.000Z',
        }),
      );
    });

    await draft();

    expect(saved).toEqual([
      expect.objectContaining({
        outcome: 'DRAFTED',
        testsAdded: [{ proposalId: uuid(60) }],
        testsUpdated: [{ testId: existing.id, proposalId: uuid(62) }],
        requirementsWithoutTests: [
          {
            featureId: search.id,
            requirementId: requirements.internal.id,
            reason: 'Nobody can see the index.',
          },
        ],
      }),
    ]);
  });

  it('refuses a second Test for a requirement a live or waiting Test already checks', async () => {
    const platform = emptyPlatform({
      tests: [liveTest(uuid(50), 'Locks', citing([lockout, requirements.locks]))],
      // Waiting for review from another session.
      proposals: [
        testProposal(
          uuid(60),
          { conversationId: uuid(41) },
          citing([lockout, requirements.unlocks]),
        ),
      ],
    });
    const codes: string[][] = [];
    const { draft, saved } = startSession(platform, async (check) => {
      for (const { id } of [requirements.locks, requirements.unlocks]) {
        const result = await check({ featureId: lockout.id, drafts: [leaf('again', [id])] });
        codes.push(result.problems.map(({ code }) => code));
      }
    });

    await draft();

    expect(codes).toEqual([['already_covered'], ['already_covered']]);
    expect(saved[0]).toMatchObject({ testsAdded: [], requirementsWithoutTests: [] });
  });

  it('keeps unwanted requirements away from the drafter, and says why a chosen one got no Test', async () => {
    const marked = {
      ...requirements.locks,
      testsNotWanted: { reason: 'Checked by the bank.', recordedAt: '2026-12-01T00:00:00Z' },
    };
    const platform = emptyPlatform({
      fulfilled: [fulfilled(lockout, marked), fulfilled(lockout, requirements.unlocks)],
      // Whether work falls inside a scope is the drafter's call.
      services: [withoutTests(apiService, 'The sign-in prototype')],
    });
    const { draft, launches, saved } = startSession(platform, async (check) => {
      const entry = { requirementId: requirements.unlocks.id, reason: 'All of it is in API.' };
      await expect(
        check({ featureId: lockout.id, notDrafted: [{ ...entry, serviceId: uuid(99) }] }),
      ).rejects.toThrow('not marked');
      await check({
        featureId: lockout.id,
        notDrafted: [{ ...entry, serviceId: apiService.id }],
      });
    });

    const reply = await draft();

    const payload = launches[0]?.request.payload as RequirementTestDrafterPayload;
    expect(payload.requirements.map(({ id }) => id)).toEqual([requirements.unlocks.id]);
    expect(saved[0]?.requirementsWithoutTests).toEqual([
      { ...unlocks, reason: 'All of it is in API.' },
    ]);
    expect(reply).toContain('Checked by the bank.');
    expect(reply).not.toContain(OFFER_TEST_SETUP_TOOL_NAME);
  });

  it('lists the requirements as having no Test when drafting fails, and never throws', async () => {
    const platform = emptyPlatform();
    const { draft, saved } = startSession(platform, () => {
      // One Test was proposed before the drafter stopped.
      platform.proposals.push(testProposal(uuid(60), {}, citing([lockout, requirements.locks])));
      throw new Error('The provider stopped.');
    });

    await draft();

    expect(saved[0]).toMatchObject({
      outcome: 'FAILED',
      failureReason: 'The provider stopped.',
      testsAdded: [{ proposalId: uuid(60) }],
      requirementsWithoutTests: [
        { requirementId: requirements.unlocks.id, reason: 'The provider stopped.' },
      ],
    });
  });

  it("gives the drafter's own words as the reason when it finishes without a Test or a recorded reason", async () => {
    const said = 'check_test_drafts was refused, so I could not propose the Test I wrote.';
    const { list, draft, turn, saved, cards, cardUpdates } = startSession(
      emptyPlatform(),
      () => said,
    );
    await turn(list);

    let reply = '';
    await turn(async () => {
      reply = await draft();
    });

    expect(saved.at(-1)).toMatchObject({
      outcome: 'FAILED',
      failureReason: expect.stringContaining(said),
      requirementsWithoutTests: [
        { requirementId: requirements.locks.id, reason: expect.stringContaining(said) },
        { requirementId: requirements.unlocks.id, reason: expect.stringContaining(said) },
      ],
    });
    expect(reply).toContain(said);
    expect(cards()).toHaveLength(1);
    expect(cardUpdates()).toEqual([
      { messageId: 'message-2', card: expect.objectContaining({ outcome: 'FAILED' }) },
    ]);
  });

  it('keeps work wholly in a Service that wants no Tests off the gaps when drafting stops early', async () => {
    const { draft, launches, saved } = startSession(apiAndWebPlatform(), () => {
      throw new Error('The provider stopped.');
    });

    const reply = await draft();

    const payload = launches[0]?.request.payload as RequirementTestDrafterPayload;
    expect(payload.requirements.map(({ id }) => id)).toEqual([requirements.unlocks.id]);
    expect(saved[0]).toMatchObject({ outcome: 'FAILED' });
    expect(saved[0]?.requirementsWithoutTests).toEqual([
      {
        featureId: lockout.id,
        requirementId: requirements.unlocks.id,
        reason: 'The provider stopped.',
      },
    ]);
    expect(reply).toContain('Prototype');
  });

  it('applies a Service choice to work no link records', async () => {
    const platform = emptyPlatform({
      fulfilled: [],
      services: [withoutTests(apiService)],
      work: [workTask(taskId, [apiService])],
    });
    const { draft, launches, saved } = startSession(platform);

    const reply = await draft({ requirements: [locks] });

    expect(launches).toEqual([]);
    expect(saved[0]?.requirementsWithoutTests).toEqual([]);
    expect(reply).toContain('Prototype');
  });

  it.each([
    ['all of API', undefined],
    ['the parts of API a scope names', 'The sign-in prototype'],
  ])(
    'lists a requirement also delivered in Web when the drafter leaves it out because %s wants no Tests',
    async (_name, apiScope) => {
      const refused: string[] = [];
      const { draft, saved } = startSession(apiAndWebPlatform(apiScope), async (check, payload) => {
        for (const { id, featureId } of payload.requirements) {
          const entry = { requirementId: id, reason: 'It is in API.', serviceId: apiService.id };
          await check({ featureId, notDrafted: [entry] }).catch(() => refused.push(id));
        }
      });

      await draft();

      expect(refused).toEqual([requirements.unlocks.id]);
      // The drafter recorded no accepted reason for it, so drafting counts as failed.
      expect(saved[0]).toMatchObject({ outcome: 'FAILED' });
      expect(saved[0]?.requirementsWithoutTests).toContainEqual(expect.objectContaining(unlocks));
    },
  );

  it('drafts for a task no requirement lists, and posts no card for a request made in chat', async () => {
    const platform = emptyPlatform({ fulfilled: [] });
    const { draft, turn, saved, cards } = startSession(platform);

    await turn(() => draft({ requirements: [locks] }));

    expect(saved[0]?.requirementsWithoutTests).toMatchObject([locks]);
    expect(cards()).toEqual([]);
  });

  it('gives only the recorded links when nothing is named', async () => {
    const { list, launches, saved } = startSession(emptyPlatform());

    const reply = await list({});

    expect(reply).toContain(requirements.locks.id);
    expect(launches).toEqual([]);
    expect(saved).toEqual([]);
  });

  it('lists the named requirements when the recorded links cannot be read', async () => {
    const { list, saved } = startSession(emptyPlatform({ fulfilled: null }));

    await list({ requirements: [locks] });

    expect(saved[0]).toMatchObject({ outcome: 'LISTED', requirementsWithoutTests: [locks] });
  });

  it('keeps going past an unknown requirement and an unreadable Feature', async () => {
    const platform = emptyPlatform({ brokenFeatures: [search.id] });
    const { list, saved, logger } = startSession(platform);
    const unknown = { featureId: lockout.id, requirementId: uuid(99) };

    const reply = await list({
      requirements: [
        unknown,
        locks,
        { featureId: search.id, requirementId: requirements.finds.id },
      ],
    });

    expect(saved[0]).toMatchObject({
      requirementsWithoutTests: [locks],
      unreadableFeatureIds: [search.id],
    });
    expect(reply).toContain(unknown.requirementId);
    expect(logger.warn).toHaveBeenCalledWith(
      'requirement_tests.requirement_not_found',
      expect.objectContaining(unknown),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'requirement_tests.feature_unreadable',
      expect.objectContaining({ featureId: search.id }),
    );
  });

  it('takes a requirement off the list when the agent sends a corrected one', async () => {
    const { list, saved } = startSession(emptyPlatform());

    await list();
    await list({ requirements: [locks] });

    expect(saved.at(-1)?.requirementsWithoutTests).toMatchObject([locks]);
  });

  it('keeps the earlier list when a request for Tests follows a restart', async () => {
    const platform = emptyPlatform({
      tests: [liveTest(uuid(50), 'Finds', citing([search, requirements.finds]))],
      savedLists: [
        {
          id: uuid(750),
          payload: {
            reportType: 'REQUIREMENT_TESTS',
            summary: 'Two gaps.',
            outcome: 'DRAFTED',
            testsAdded: [],
            testsUpdated: [],
            requirementsWithTests: [
              { ...named(fulfilled(search, requirements.finds)), tests: [{ testId: uuid(50) }] },
            ],
            requirementsWithoutTests: [locks, unlocks],
            unreadableFeatureIds: [],
          },
        },
      ],
    });
    const { draft, saved } = startSession(platform);

    await draft({ requirements: [unlocks] });

    expect(saved[0]?.requirementsWithTests).toHaveLength(1);
    expect(saved[0]?.requirementsWithoutTests).toMatchObject([locks, unlocks]);
  });

  it('still reports when the report itself cannot be saved', async () => {
    const unsaved = startSession(emptyPlatform());
    unsaved.saveReport.mockRejectedValue(new Error('HTTP 500'));
    expect(await unsaved.draft()).toContain('"listSaved": false');
  });

  it('saves nothing when the work delivers no requirement, but still offers setup', async () => {
    const { list, launches, saved } = startSession(emptyPlatform({ fulfilled: [] }));
    const reply = await list();
    expect(launches).toEqual([]);
    expect(saved).toEqual([]);
    expect(reply).toContain(OFFER_TEST_SETUP_TOOL_NAME);
    expect(reply).toContain(apiService.id);

    const declined = startSession(
      emptyPlatform({ fulfilled: [], services: [withoutTests(apiService)] }),
    );
    expect(await declined.list()).not.toContain(OFFER_TEST_SETUP_TOOL_NAME);
  });

  it('gives the drafter the requirements, the plan and the guidance, but no way to see the code', async () => {
    const { draft, launches } = startSession(emptyPlatform());
    await draft({
      requirements: [locks],
      howToReach: 'Open /sign-in.',
      plannedTests: 'Lockout Test',
      guidance: 'One simple Test, not five cases.',
    });

    const [launch] = launches;
    expect(launch?.handlerId).toBe(REQUIREMENT_TEST_DRAFTER_ID);
    // No Services means no repository; the handler declares no file or shell tools either.
    expect(launch?.request.serviceIds).toEqual([]);
    const handler = new PromptTypeRegistry(PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES).getChildHandler(
      REQUIREMENT_TEST_DRAFTER_ID,
    );
    expect(handler?.childConfig).toMatchObject({
      mcpOnly: true,
      builtinAllowedTools: ['ToolSearch'],
    });
    const prompt = buildRequirementTestDrafterPrompt(
      launch?.request.payload as RequirementTestDrafterPayload,
    );
    expect(prompt).toContain(requirements.locks.statement);
    expect(prompt).toContain('Open /sign-in.');
    expect(prompt).toContain('Lockout Test');
    expect(prompt).toContain('One simple Test, not five cases.');
  });

  it('asks about test setup at most once per session, even past an unreadable saved card', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'setup-cards-'));
    try {
      const { run, draft } = startSession(emptyPlatform(), undefined, directory);
      expect(await draft()).toContain(OFFER_TEST_SETUP_TOOL_NAME);

      const offered = vi.spyOn(run, 'offerRequirementTestSetup').mockResolvedValue({
        testedService: apiService,
        requestId: 'card-1',
      });
      const offer = () =>
        toolNamed(OFFER_TEST_SETUP_TOOL_NAME).execute({
          run,
          runId: run.runId,
          args: { serviceId: apiService.id },
        });
      await offer();
      await mkdir(join(directory, 'pending-questions'), { recursive: true });
      await writeFile(join(directory, 'pending-questions', 'broken.json'), '{');
      await new PendingQuestionStore(() => directory).save({
        version: 1,
        requestId: 'card-1',
        runId: run.runId,
        idempotencyToken: 'token',
        messageId: 'message',
        askedAt: '2026-12-20T10:00:00.000Z',
        question: {
          kind: 'test_setup',
          targetEntityId: taskId,
          testedService: apiService,
          services: [apiService],
          sessionId: 'provider-session',
          agentType: 'claude',
        },
      });

      await expect(offer()).rejects.toThrow('already raised');
      expect(offered).toHaveBeenCalledTimes(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

/** A session the Task Monitor launched, whose list names one proposed Test. */
const startMonitoredSession = async () => {
  const platform = emptyPlatform();
  const session = startSession(platform);
  session.run.session.contextMetadata = {
    ...session.run.session.contextMetadata,
    taskMonitorId: uuid(80),
  };
  platform.proposals.push(
    testProposal(
      uuid(60),
      {},
      citing([lockout, requirements.locks], [lockout, requirements.unlocks]),
    ),
  );
  await session.list();
  return session;
};

describe('The Tests card shown when coding work finishes', () => {
  const lockoutTest = () =>
    testProposal(
      uuid(60),
      {},
      citing([lockout, requirements.locks], [lockout, requirements.unlocks]),
    );

  it('shows one card naming the Tests and gaps by ID, even with no files changed', async () => {
    const platform = emptyPlatform({
      fulfilled: [fulfilled(lockout, requirements.locks), fulfilled(search, requirements.finds)],
      proposals: [testProposal(uuid(60), {}, citing([lockout, requirements.locks]))],
    });
    const { run, list, turn, cards } = startSession(platform);

    await turn(list);
    // Review, or any later turn that saved nothing new, adds no second copy.
    await turn(async () => undefined);

    expect(cards()).toEqual([
      expect.objectContaining({
        requestId: run.requirementTests.card.requestId,
        taskId,
        reportId: uuid(701),
        outcome: 'LISTED',
        testsAdded: [{ proposalId: uuid(60) }],
        testsUpdated: [],
        requirementsWithoutTests: [
          expect.objectContaining({ featureId: search.id, requirementId: requirements.finds.id }),
        ],
      }),
    ]);
  });

  it('posts a card of its own for a later round of work', async () => {
    const { list, turn, cards } = startSession(emptyPlatform());

    await turn(() => list({ requirements: [locks] }));
    await turn(() => list({ requirements: [locks, unlocks] }));

    expect(cards().map(({ requirementsWithoutTests }) => requirementsWithoutTests)).toEqual([
      [locks],
      [locks, unlocks],
    ]);
    expect(new Set(cards().map(({ requestId }) => requestId)).size).toBe(1);
  });

  it('waits in a Task Monitor session for the Review the monitor requested, then posts once', async () => {
    const { run, cards } = await startMonitoredSession();
    const card = run.requirementTests.card;

    await card.showAfterTurn(codingTurn);
    expect(cards()).toEqual([]);

    // A Review that did not finish is not the decision point either.
    await card.showAfterTurn({ ...reviewTurn, terminalOutcome: 'FAILED' });
    expect(cards()).toEqual([]);

    await card.showAfterTurn(reviewTurn);
    await card.showAtAcceptance();

    expect(cards()).toEqual([
      expect.objectContaining({ reportId: uuid(701), testsAdded: [{ proposalId: uuid(60) }] }),
    ]);
  });

  it('posts once in a Task Monitor session when the monitor accepts without a Review', async () => {
    const { run, draft, turn, cards, cardUpdates } = await startMonitoredSession();
    const card = run.requirementTests.card;

    await card.showAfterTurn(codingTurn);
    expect(cards()).toEqual([]);

    await card.showAtAcceptance();
    expect(cards()).toEqual([expect.objectContaining({ reportId: uuid(701) })]);

    // Drafting after acceptance updates that card and posts nothing.
    await turn(draft);
    expect(cards()).toHaveLength(1);
    expect(cardUpdates().map(({ card: { reportId } }) => reportId)).toEqual([uuid(702)]);
  });

  it('posts a held first card once, with the Tests drafted while the monitor held it', async () => {
    const { run, list, draft, turn, cards, cardUpdates } = startSession(
      emptyPlatform({
        proposals: [testProposal(uuid(60), {}, citing([lockout, requirements.locks]))],
      }),
    );
    run.session.contextMetadata = { ...run.session.contextMetadata, taskMonitorId: uuid(80) };

    await turn(list);
    await turn(draft);
    expect(cards()).toEqual([]);

    await run.requirementTests.card.showAtAcceptance();

    expect(cards()).toEqual([expect.objectContaining({ reportId: uuid(702) })]);
    expect(cardUpdates()).toEqual([]);
  });

  describe('after the CLI restarted', () => {
    const listedPayload: RequirementTestsReportPayload = {
      reportType: 'REQUIREMENT_TESTS',
      summary: 'One gap.',
      outcome: 'LISTED',
      testsAdded: [],
      testsUpdated: [],
      requirementsWithoutTests: [locks],
      unreadableFeatureIds: [],
    };
    const listed = { id: uuid(749), payload: listedPayload };
    const drafted = {
      id: uuid(750),
      payload: {
        ...listedPayload,
        summary: 'One Test drafted.',
        outcome: 'DRAFTED' as const,
        testsAdded: [{ proposalId: uuid(60) }],
        requirementsWithoutTests: [],
      },
    };

    /** A session whose new process saved nothing: its lists are only on the platform. */
    const restartedSession = (platform: Partial<Platform>, monitored = true) => {
      const session = startSession(emptyPlatform(platform));
      if (monitored) {
        session.run.session.contextMetadata = {
          ...session.run.session.contextMetadata,
          taskMonitorId: uuid(80),
        };
      }
      return session;
    };
    const postedCard = (
      messageId: string,
      createdAt: string,
      reportId: string,
      payload: Partial<TestsCardPayload> = {},
    ) => ({
      id: messageId,
      type: 'SYSTEM',
      createdAt,
      data: {
        type: 'AGENT',
        uiElements: [
          {
            id: 'tests',
            type: 'tests_card',
            payload: { requestId: 'tests-card:test-run-id', reportId, ...payload },
          },
        ],
      },
    });

    it('shows the held card when the requested Review completes', async () => {
      const { run, cards } = restartedSession({ savedLists: [listed, drafted] });

      await run.requirementTests.card.showAfterTurn(reviewTurn);

      expect(cards()).toEqual([
        expect.objectContaining({
          reportId: drafted.id,
          taskId,
          testsAdded: [{ proposalId: uuid(60) }],
        }),
      ]);
    });

    it('posts no card for Tests drafted in chat when no list was ever saved', async () => {
      const { run, cards } = restartedSession({ savedLists: [drafted] });

      await run.requirementTests.card.showAtAcceptance();

      expect(cards()).toEqual([]);
    });

    it('writes nothing when the conversation already shows that list', async () => {
      const { run, cards, cardUpdates, logger } = restartedSession({
        savedLists: [listed],
        messages: [postedCard('card', '2026-12-20T10:00:00.000Z', listed.id)],
      });

      await run.requirementTests.card.showAtAcceptance();

      expect(cards()).toEqual([]);
      expect(cardUpdates()).toEqual([]);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('updates the posted card with a saved drafting result it does not show yet', async () => {
      const { run, cards, cardUpdates } = restartedSession({
        savedLists: [listed, drafted],
        messages: [postedCard('card', '2026-12-20T10:00:00.000Z', listed.id)],
      });

      await run.requirementTests.card.showAtAcceptance();

      expect(cards()).toEqual([]);
      expect(cardUpdates()).toEqual([
        { messageId: 'card', card: expect.objectContaining({ reportId: drafted.id }) },
      ]);
    });

    it('updates the newest posted card when Tests are drafted, and posts none', async () => {
      const { draft, turn, cards, cardUpdates } = restartedSession(
        {
          savedLists: [listed],
          messages: [
            postedCard('newest', '2026-12-20T11:00:00.000Z', listed.id),
            postedCard('older', '2026-12-20T10:00:00.000Z', uuid(740)),
          ],
        },
        false,
      );

      await turn(draft);

      expect(cards()).toEqual([]);
      expect(cardUpdates().map(({ messageId }) => messageId)).toEqual(['newest']);
    });

    it('keeps what was put off before the restart when the card is answered and Tests are drafted', async () => {
      const { run, draft, turn, cards, cardUpdates } = restartedSession(
        {
          savedLists: [listed],
          messages: [
            postedCard('card', '2026-12-20T10:00:00.000Z', listed.id, {
              requirementsWithoutTests: [locks, unlocks],
              notNowRequirements: [locks],
            }),
          ],
        },
        false,
      );

      await run.requirementTests.card.accept({
        requestId: run.requirementTests.card.requestId,
        idempotencyToken: 'click-1',
        userId: 'user-1',
        answers: {
          action: 'not_now',
          notNowRequirements: `${unlocks.featureId}:${unlocks.requirementId}`,
        },
      });
      await turn(draft);

      expect(cards()).toEqual([]);
      const [answered, drafted] = cardUpdates();
      // The rest of the posted card is written back as it was.
      expect(answered).toEqual({
        messageId: 'card',
        card: {
          requestId: 'tests-card:test-run-id',
          reportId: listed.id,
          requirementsWithoutTests: [locks, unlocks],
          notNowRequirements: [locks, unlocks],
        },
      });
      expect(drafted?.card).toEqual(
        expect.objectContaining({ notNowRequirements: [locks, unlocks] }),
      );
    });

    it('posts nothing and logs why when the conversation cannot be read', async () => {
      const { draft, list, turn, cards, cardUpdates, logger } = restartedSession(
        { savedLists: [listed], messagesUnreadable: true },
        false,
      );

      await turn(async () => {
        await draft();
        await list();
      });

      expect(cards()).toEqual([]);
      expect(cardUpdates()).toEqual([]);
      expect(logger.error).toHaveBeenCalledWith(
        'requirement_tests.card.lookup_failed',
        expect.objectContaining({ reason: expect.stringContaining('503') }),
      );
    });
  });

  it('shows no card when the work delivers no requirement', async () => {
    const { run, list, cards } = startSession(emptyPlatform({ fulfilled: [] }));

    await list();
    await run.requirementTests.card.showAfterTurn(codingTurn);

    expect(cards()).toEqual([]);
  });

  it('hands every chosen requirement and the guidance to one turn, which drafts only those', async () => {
    const finds = named(fulfilled(search, requirements.finds));
    const platform = emptyPlatform({
      fulfilled: [
        fulfilled(lockout, requirements.locks),
        fulfilled(lockout, requirements.unlocks),
        fulfilled(search, requirements.finds),
      ],
    });
    const { run, list, draft, turn, launches, saved, cards, cardUpdates, followUps } =
      startSession(platform);
    await turn(list);
    const guidance = 'One simple Test for both, not five cases.';

    const accepted = await run.requirementTests.card.accept({
      requestId: run.requirementTests.card.requestId,
      idempotencyToken: 'click-1',
      userId: 'user-1',
      answers: {
        action: 'add_tests',
        requirements: [unlocks, finds]
          .map(({ featureId, requirementId }) => `${featureId}:${requirementId}`)
          .join(','),
        guidance,
      },
    });

    expect(accepted).toEqual({ outcome: 'delivered' });
    expect(followUps.admit).toHaveBeenCalledTimes(1);
    const [[admission]] = followUps.admit.mock.calls as unknown as [
      [{ payload: { agentInput: { userMessage: string } } }],
    ];
    const message = admission.payload.agentInput.userMessage;
    expect(message).toContain(JSON.stringify([unlocks, finds]));
    expect(message).toContain(guidance);

    // The coding agent's next turn calls the drafting step as the answer asks.
    await turn(() => draft({ requirements: [unlocks, finds], guidance }));

    expect(launches).toHaveLength(1);
    const drafted = launches[0]?.request.payload as RequirementTestDrafterPayload;
    expect(drafted.requirements.map(({ id }) => id)).toEqual([
      unlocks.requirementId,
      finds.requirementId,
    ]);
    expect(drafted.guidance).toBe(guidance);
    const reason = 'Nothing a person can see changes.';
    expect(saved.at(-1)?.requirementsWithoutTests).toEqual([
      locks,
      { ...unlocks, reason },
      { ...finds, reason },
    ]);
    expect(cards()).toHaveLength(1);
    expect(cardUpdates().at(-1)?.card.requirementsWithoutTests).toEqual([
      locks,
      { ...unlocks, reason },
      { ...finds, reason },
    ]);
  });

  /** Submits the card, and returns the message the coding agent receives. */
  const submit = async (
    { run, followUps }: ReturnType<typeof startSession>,
    answers: Record<string, string>,
  ) => {
    const accepted = await run.requirementTests.card.accept({
      requestId: run.requirementTests.card.requestId,
      idempotencyToken: 'click-1',
      userId: 'user-1',
      answers,
    });
    expect(accepted).toEqual({ outcome: 'delivered' });
    const [admission] = followUps.admit.mock.calls.at(-1) as unknown as [
      { payload: { agentInput: { userMessage: string } } },
    ];
    return admission.payload.agentInput.userMessage;
  };
  const refOf = ({ featureId, requirementId }: typeof locks) => `${featureId}:${requirementId}`;
  const screenRef = { featureId: lockout.id, mockupId: uuid(90) };

  it.each([
    ['a request for Tests', { action: 'add_tests', requirements: refOf(locks) }],
    ["Don't offer again", { action: 'not_wanted', requirements: refOf(locks) }],
    ['nothing else', { action: 'not_now' }],
  ])('tells the agent in one turn what was put off beside %s', async (_name, answers) => {
    const session = startSession(emptyPlatform());

    const message = await submit(session, {
      ...answers,
      notNowRequirements: refOf(unlocks),
      notNowMockups: `${screenRef.featureId}:${screenRef.mockupId}`,
      guidance: 'Keep it short.',
    });

    expect(session.followUps.admit).toHaveBeenCalledTimes(1);
    expect(message).toContain(
      `Not now for one requirement and one Mockup: requirements ${JSON.stringify([unlocks])} and mockups ${JSON.stringify([screenRef])}`,
    );
    expect(message).toContain('Keep it short.');
    // Only a request for Tests names the drafting step, and never with an item that was put off.
    expect(message.includes(DRAFT_REQUIREMENT_TESTS_TOOL_NAME)).toBe(
      answers.action === 'add_tests',
    );
    expect(session.launches).toHaveLength(0);
  });

  it("still accepts an earlier card's answer with only the lasting choice", async () => {
    const session = startSession(emptyPlatform());

    const message = await submit(session, { action: 'not_wanted', requirements: refOf(unlocks) });

    expect(message).toContain(JSON.stringify([unlocks]));
    expect(message).not.toContain('Not now');
    expect(session.launches).toHaveLength(0);
  });

  it('keeps Not now on the answered card through drafting, and starts the next card without it', async () => {
    const platform = emptyPlatform();
    const session = startSession(platform, () => {
      platform.proposals.push(testProposal(uuid(60), {}, citing([lockout, requirements.locks])));
    });
    const { turn, list, draft, cards, cardUpdates } = session;
    await turn(list);

    // The card is answered while a newer list waits for the end of its turn.
    await turn(async () => {
      await list({ requirements: [unlocks] });
      await submit(session, { action: 'not_now', notNowRequirements: refOf(unlocks) });
      await vi.waitFor(() => expect(cardUpdates()).toHaveLength(1));
    });
    expect(cardUpdates()[0]?.card).toEqual({ ...cards()[0], notNowRequirements: [unlocks] });
    expect(cards()).toHaveLength(2);
    expect(cards()[1]).not.toHaveProperty('notNowRequirements');

    // Submissions add up, and drafting keeps them.
    await submit(session, {
      action: 'add_tests',
      requirements: refOf(locks),
      notNowRequirements: refOf(unlocks),
    });
    await submit(session, {
      action: 'not_now',
      notNowMockups: `${screenRef.featureId}:${screenRef.mockupId}`,
    });
    await turn(() => draft({ requirements: [locks] }));
    expect(cards()).toHaveLength(2);
    expect(cardUpdates().at(-1)?.card).toEqual(
      expect.objectContaining({
        testsAdded: [{ proposalId: uuid(60) }],
        notNowRequirements: [unlocks],
        notNowMockups: [screenRef],
      }),
    );
  });

  it('counts the answer and logs why when the card cannot remember it', async () => {
    const session = startSession(emptyPlatform());
    await session.turn(session.list);
    session.updateCard.mockRejectedValue(new Error('HTTP 500'));

    await submit(session, { action: 'not_now', notNowRequirements: refOf(unlocks) });

    await vi.waitFor(() =>
      expect(session.logger.error).toHaveBeenCalledWith(
        'requirement_tests.card.update_failed',
        expect.objectContaining({ reason: 'HTTP 500' }),
      ),
    );
  });

  it.each([
    ['an unknown action', { action: 'run_everything' }],
    ['a requirement without its Feature', { action: 'add_tests', requirements: uuid(20) }],
    ['no requirement', { action: 'add_tests', requirements: '' }],
    ['no item put off', { action: 'not_now', guidance: 'Later.' }],
  ])('refuses and logs an answer with %s', async (_name, answers) => {
    const { run, followUps, logger } = startSession(emptyPlatform());

    const accepted = await run.requirementTests.card.accept({
      requestId: run.requirementTests.card.requestId,
      idempotencyToken: 'click-1',
      userId: 'user-1',
      answers,
    });

    expect(accepted).toEqual({ outcome: 'failed', reason: 'invalid_tests_card_answer' });
    expect(followUps.admit).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      'requirement_tests.card.answer_invalid',
      expect.anything(),
    );
  });
});

describe('Tests drafted from the Tests card', () => {
  const lockTest = () => testProposal(uuid(60), {}, citing([lockout, requirements.locks]));
  const unlockTest = () => testProposal(uuid(61), {}, citing([lockout, requirements.unlocks]));

  it('puts every drafted Test on the reply as a proposal and posts no second card', async () => {
    const platform = emptyPlatform();
    const session = startSession(platform, () => {
      platform.proposals.push(lockTest(), unlockTest());
    });
    await session.turn(session.list);
    expect(session.cards()).toHaveLength(1);

    const proposalsOnReply = await session.turn(session.draft);

    expect(proposalsOnReply).toEqual([uuid(60), uuid(61)]);
    expect(session.cards()).toHaveLength(1);
    // The card the person submitted now names each item's proposal.
    expect(session.cardUpdates()).toEqual([
      {
        messageId: 'message-2',
        card: expect.objectContaining({
          requirementsWithTests: [
            { ...locks, tests: [{ proposalId: uuid(60) }] },
            { ...unlocks, tests: [{ proposalId: uuid(61) }] },
          ],
          requirementsWithoutTests: [],
        }),
      },
    ]);
  });

  it('carries a change to an existing Test, but no rejected or unrelated proposal', async () => {
    const existing = liveTest(uuid(50), 'Locks', citing([lockout, requirements.locks]));
    const platform = emptyPlatform({
      tests: [existing],
      proposals: [
        testProposal(uuid(70), { status: 'REJECTED' }, citing([lockout, requirements.unlocks])),
        testProposal(uuid(71), {}, citing([search, requirements.finds])),
      ],
    });
    const { draft, turn } = startSession(platform, () => {
      platform.proposals.push(
        testProposal(uuid(61), { action: 'UPDATE', targetEntityId: existing.id, updates: {} }),
        testProposal(uuid(62), { status: 'REJECTED' }, citing([lockout, requirements.unlocks])),
      );
    });

    expect(await turn(draft)).toEqual([uuid(61)]);
  });

  it('carries the Tests proposed before drafting failed, and posts no second card', async () => {
    const platform = emptyPlatform();
    const { list, draft, turn, cards } = startSession(platform, () => {
      platform.proposals.push(lockTest());
      throw new Error('The provider stopped.');
    });
    await turn(list);

    expect(await turn(draft)).toEqual([uuid(60)]);
    expect(cards()).toHaveLength(1);
  });

  it('shows the waiting proposal again when the person asks twice', async () => {
    const platform = emptyPlatform({ proposals: [unlockTest()] });
    const { draft, turn } = startSession(platform, () => {
      platform.proposals.push(lockTest());
    });

    await turn(() => draft({ requirements: [locks] }));

    expect(await turn(() => draft({ requirements: [locks] }))).toEqual([uuid(60)]);
  });

  it.each([['drafts then lists'], ['lists then drafts']])(
    'updates the card and posts no other when one turn %s',
    async (order) => {
      const platform = emptyPlatform();
      const { list, draft, turn, cards, cardUpdates } = startSession(platform, () => {
        platform.proposals.push(lockTest());
      });
      await turn(list);

      const steps = order === 'drafts then lists' ? [draft, list] : [list, draft];
      const proposalsOnReply = await turn(async () => {
        for (const step of steps) {
          await step();
        }
      });

      expect(proposalsOnReply).toEqual([uuid(60)]);
      expect(cards()).toHaveLength(1);
      expect(cardUpdates().at(-1)?.card.reportId).toBe(uuid(703));
    },
  );

  it('still counts the drafted Tests as covering their requirements on the next list', async () => {
    const platform = emptyPlatform();
    const { list, draft, turn, saved } = startSession(platform, () => {
      platform.proposals.push(lockTest());
    });

    await turn(draft);
    await turn(list);

    expect(saved.at(-1)?.requirementsWithTests).toEqual([
      { ...locks, tests: [{ proposalId: uuid(60) }] },
    ]);
  });

  it('still carries the proposals when the card cannot be updated', async () => {
    const platform = emptyPlatform();
    const session = startSession(platform, () => {
      platform.proposals.push(lockTest());
    });
    await session.turn(session.list);
    session.updateCard.mockRejectedValue(new Error('HTTP 500'));

    expect(await session.turn(session.draft)).toEqual([uuid(60)]);
    expect(session.cards()).toHaveLength(1);
    expect(session.logger.error).toHaveBeenCalledWith(
      'requirement_tests.card.update_failed',
      expect.objectContaining({ reason: 'HTTP 500' }),
    );
  });

  it('logs the proposals it could not show when the person stopped the turn', async () => {
    const platform = emptyPlatform();
    const session = startSession(platform, () => {
      platform.proposals.push(lockTest());
      session.run.activeTurn?.abort();
    });

    await session.turn(session.draft);

    expect(session.logger.error).toHaveBeenCalledWith(
      'requirement_tests.proposals_not_on_reply',
      expect.objectContaining({ proposalIds: [uuid(60)] }),
    );
  });
});

describe('Mockups and plans on the list', () => {
  const lockScreen = { featureId: lockout.id, mockupId: uuid(90) };
  const resultsScreen = { featureId: search.id, mockupId: uuid(91) };
  const screens = () => [
    mockup(lockScreen.mockupId, 'Locked account screen'),
    mockup(resultsScreen.mockupId, 'Search results'),
  ];
  const plan = 'Sign in wrongly five times and check the lock screen.';

  it('saves each plan and Mockup gap, and keeps them through a restart', async () => {
    const platform = emptyPlatform({ mockups: screens() });
    const first = startSession(platform);

    await first.list({
      requirements: [{ ...locks, plan }],
      mockups: [{ ...lockScreen, plan }],
    });

    const saved = first.saved.at(-1);
    expect(saved?.requirementsWithoutTests).toEqual([expect.objectContaining({ ...locks, plan })]);
    expect(saved?.mockupsWithoutTests).toEqual([expect.objectContaining({ ...lockScreen, plan })]);

    platform.savedLists = [{ id: uuid(750), payload: saved! }];
    const restarted = startSession(platform);
    await restarted.draft({ requirements: [locks] });

    expect(restarted.saved.at(-1)?.requirementsWithoutTests).toEqual([
      expect.objectContaining({ ...locks, plan }),
    ]);
    expect(restarted.saved.at(-1)?.mockupsWithoutTests).toEqual([
      expect.objectContaining({ ...lockScreen, plan }),
    ]);
  });

  it('keeps the plan of a covered item through a restart, for when its Test is rejected', async () => {
    const platform = emptyPlatform({
      mockups: screens(),
      proposals: [
        testProposal(
          uuid(60),
          {},
          {
            citations: [
              { featureId: locks.featureId, requirementId: locks.requirementId },
              { itemId: lockScreen.mockupId, part: 'CONTENT' },
            ],
          },
        ),
      ],
    });
    const first = startSession(platform);

    await first.list({
      requirements: [{ ...locks, plan }],
      mockups: [{ ...lockScreen, plan }],
    });
    platform.savedLists = [{ id: uuid(750), payload: first.saved.at(-1)! }];
    const restarted = startSession(platform);
    await restarted.draft({ requirements: [locks] });

    expect(restarted.saved.at(-1)?.requirementsWithTests).toEqual([
      expect.objectContaining({ ...locks, plan }),
    ]);
    expect(restarted.saved.at(-1)?.mockupsWithTests).toEqual([
      expect.objectContaining({ ...lockScreen, plan }),
    ]);
  });

  it('counts a Mockup a waiting Test checks, and leaves out one a person chose not to test', async () => {
    const notWanted = { recordedAt: '2026-12-01T10:00:00.000Z', recordedBy: 'Ana' };
    const platform = emptyPlatform({
      mockups: [
        mockup(lockScreen.mockupId, 'Locked account screen'),
        mockup(resultsScreen.mockupId, 'Search results', notWanted),
      ],
      proposals: [
        testProposal(
          uuid(60),
          {},
          { citations: [{ itemId: lockScreen.mockupId, part: 'CONTENT' }] },
        ),
      ],
    });
    const { list, saved } = startSession(platform);

    const answer = await list({ requirements: [], mockups: [lockScreen, resultsScreen] });

    expect(saved.at(-1)?.mockupsWithTests).toEqual([
      expect.objectContaining({ ...lockScreen, tests: [{ proposalId: uuid(60) }] }),
    ]);
    expect(saved.at(-1)?.mockupsWithoutTests ?? []).toEqual([]);
    expect(answer).toContain('Ana');
  });

  it('keeps the other Mockups when one cannot be read', async () => {
    const platform = emptyPlatform({
      mockups: screens(),
      brokenMockups: [resultsScreen.mockupId],
    });
    const { list, saved, logger } = startSession(platform);

    await list({ requirements: [], mockups: [lockScreen, resultsScreen] });

    expect(saved.at(-1)?.mockupsWithoutTests?.map(({ mockupId }) => mockupId)).toEqual([
      lockScreen.mockupId,
      resultsScreen.mockupId,
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      'requirement_tests.mockup_unreadable',
      expect.objectContaining({ mockupId: resultsScreen.mockupId }),
    );
  });

  it('drafts a Test that checks only the chosen Mockup', async () => {
    const platform = emptyPlatform({ mockups: screens() });
    let status: string | undefined;
    const { draft, launches } = startSession(platform, async (check) => {
      const result = await check({
        featureId: lockout.id,
        drafts: [{ ...leaf('lock-screen', []), mockupIds: [lockScreen.mockupId] }],
      });
      status = result.status;
    });

    await draft({ mockups: [lockScreen] });

    const payload = launches[0]?.request.payload as RequirementTestDrafterPayload;
    expect(payload.mockups.map(({ mockupId }) => mockupId)).toEqual([lockScreen.mockupId]);
    expect(status).toBe('ready');
  });

  it('passes the Mockups a person chose on the card to one turn', async () => {
    const { run, followUps } = startSession(emptyPlatform({ mockups: screens() }));

    const accepted = await run.requirementTests.card.accept({
      requestId: run.requirementTests.card.requestId,
      idempotencyToken: 'click-1',
      userId: 'user-1',
      answers: {
        action: 'add_tests',
        mockups: `${lockScreen.featureId}:${lockScreen.mockupId}`,
      },
    });

    expect(accepted).toEqual({ outcome: 'delivered' });
    const [[admission]] = followUps.admit.mock.calls as unknown as [
      [{ payload: { agentInput: { userMessage: string } } }],
    ];
    expect(admission.payload.agentInput.userMessage).toContain(lockScreen.mockupId);
  });
});
