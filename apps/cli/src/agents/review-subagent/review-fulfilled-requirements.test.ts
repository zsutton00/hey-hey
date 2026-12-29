import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FulfilledRequirementsResponseDto } from '@hey-hey/contracts/api/models';
import type { ServerLogger } from '../../server/logger';
import type { AgenticSession } from '../../session/types';
import {
  createPromptTypeHandlerTestAuth,
  createPromptTypeHandlerTestDeps,
} from '../prompt-type-handler.test-support';
import { RequirementTests } from '../requirement-tests/requirement-tests';
import type { Run } from '../../run/run';
import { createTestMessagePoster } from '../../run/run.test-support';
import { reviewHandler } from './review.handler';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TASK_ID = '22222222-2222-4222-8222-222222222222';
const FULFILLED_PATH = `/organizations/org-1/projects/project-1/work-items/${TASK_ID}/fulfilled-requirements`;

const citation = (entityId: string, entityTitle: string) => ({
  entityType: 'TASK' as const,
  entityId,
  entityTitle,
});

const requirement = (featureName: string, suffix: string, statement: string) => ({
  featureId: `33333333-3333-4333-8333-33333333333${suffix}`,
  featureName,
  requirement: {
    id: `44444444-4444-4444-8444-44444444444${suffix}`,
    statement,
    designedBy: [],
    fulfilledBy: [citation(TASK_ID, 'Page records'), citation(OTHER_TASK_ID, 'Filter controls')],
    contracts: [],
  },
});

/** The project's Tests, proposals, Services and work; an omitted part answers 404. */
interface Project {
  tests?: object[];
  proposals?: object[];
  services?: object[];
  work?: object[];
  features?: { id: string }[];
}

const answerFrom = (project: Project, url: URL): object | undefined => {
  const feature = project.features?.find(({ id }) => url.pathname.endsWith(`/work-items/${id}`));
  if (feature) {
    return feature;
  }
  if (url.pathname.endsWith('/proposals')) {
    return project.proposals;
  }
  if (url.pathname.endsWith('/services')) {
    return project.services;
  }
  if (url.searchParams.get('type') === 'TEST') {
    return project.tests;
  }
  return url.searchParams.has('taskIds') ? project.work : undefined;
};

let server: Server | undefined;

afterEach(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
});

/** The prompt Review gets when the platform answers the lookup as given. */
const reviewPrompt = async (
  answer: { status: number; data?: FulfilledRequirementsResponseDto },
  entity: AgenticSession['entity'] = { entityType: 'TASK', entityId: TASK_ID },
  project: Project = {},
) => {
  const requested: string[] = [];
  server = createServer((request, response) => {
    requested.push(request.url ?? '');
    const url = new URL(request.url ?? '', 'http://platform.test');
    const items = answerFrom(project, url);
    if (items) {
      const data = url.pathname.endsWith('/proposals')
        ? { data: items, total: (items as object[]).length }
        : items;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ success: true, data }));
      return;
    }
    const found = request.url === FULFILLED_PATH;
    response.writeHead(found ? answer.status : 404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(found ? { success: true, data: answer.data } : {}));
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const warn = vi.fn();
  const logger: ServerLogger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn,
    error: vi.fn(),
    child: () => logger,
  };
  const deps = createPromptTypeHandlerTestDeps({
    auth: createPromptTypeHandlerTestAuth('token'),
    apiBaseUrl: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    logger,
    fetchImpl: fetch,
  });

  const session = {
    agentic_session_id: '55555555-5555-4555-8555-555555555555',
    entity,
    contextMetadata: { organizationId: 'org-1', projectId: 'project-1' },
    services: [],
  } as unknown as AgenticSession;
  const prepared = await reviewHandler.prepare!(session, {}, deps);

  return { prompt: reviewHandler.buildPrompt(prepared.payload), requested, warn, session, deps };
};

describe('Review requirements the originating task fulfills', () => {
  it('lists each cited requirement across Features with its other fulfillers', async () => {
    const data = {
      requirements: [
        requirement('Exports', '1', 'Exports keep the paging order'),
        requirement('Records', '2', 'Loaded records stay visible'),
      ],
      unreadableFeatures: [],
    };

    const { prompt } = await reviewPrompt({ status: 200, data });

    const listed = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(prompt)?.[1] ?? 'null') as unknown;
    expect(listed).toEqual(
      data.requirements.map(({ featureId, featureName, requirement: record }) => ({
        featureId,
        featureName,
        requirementId: record.id,
        requirement: record.statement,
        otherFulfillers: [citation(OTHER_TASK_ID, 'Filter controls')],
        designedBy: [],
        contracts: [],
      })),
    );
    expect(prompt).toContain("Judge this task's contribution");
    expect(prompt).toContain('whether or not it cites the task');
  });

  it('has Review judge what was delivered when nothing names the task', async () => {
    const { prompt } = await reviewPrompt({
      status: 200,
      data: { requirements: [], unreadableFeatures: [] },
    });

    expect(prompt).toContain('No current Feature requirement names the originating task');
    expect(prompt).toContain('Judge which Feature requirements this work delivers');
    expect(prompt).toContain('read_requirement_tests');
    expect(prompt).toContain('whether or not it cites the task');
  });

  it('names an unreadable Feature instead of reporting that nothing cites the task', async () => {
    const { prompt } = await reviewPrompt({
      status: 200,
      data: {
        requirements: [],
        unreadableFeatures: [
          { featureId: OTHER_TASK_ID, featureName: 'Imported', reason: 'invalid_content: bad' },
        ],
      },
    });

    expect(prompt).toContain(`"Imported" (\`${OTHER_TASK_ID}\`): invalid_content: bad`);
    expect(prompt).not.toContain('No current Feature requirement names');
  });

  it('continues when the list cannot be loaded and says the cause', async () => {
    const { prompt, warn } = await reviewPrompt({ status: 500 });

    expect(prompt).toContain('could not list the requirements');
    expect(prompt).toContain('HTTP 500');
    expect(prompt).not.toContain('No current Feature requirement names');
    expect(warn).toHaveBeenCalledWith(
      'local.review.fulfilled_requirements.unavailable',
      expect.objectContaining({ originatingTaskId: TASK_ID, cause: 'HTTP 500' }),
    );
  });

  it('reads nothing for a session with no originating task', async () => {
    const { prompt, requested } = await reviewPrompt({ status: 200 }, null);

    expect(prompt).toContain('This session has no originating task');
    expect(requested).toEqual([]);
  });
});

const SERVICE_ID = '66666666-6666-4666-8666-666666666666';
const OTHER_SERVICE_ID = '77777777-7777-4777-8777-777777777777';
const testId = (suffix: string) => `88888888-8888-4888-8888-88888888888${suffix}`;

const checking = (...entries: ReturnType<typeof requirement>[]) => ({
  citations: entries.map(({ featureId, requirement: { id } }) => ({
    featureId,
    requirementId: id,
  })),
});

const liveTest = (suffix: string, name: string, content: object | string) => ({
  id: testId(suffix),
  name,
  type: 'TEST',
  status: 'Ready',
  archivedAt: null,
  sections: [
    {
      key: 'requirements',
      materializedMarkdown: typeof content === 'string' ? content : JSON.stringify(content),
    },
  ],
});

const proposedTest = (suffix: string, title: string, content: object) => ({
  id: testId(suffix),
  action: 'CREATE',
  status: 'DRAFT',
  title,
  targetEntityId: '00000000-0000-0000-0000-000000000000',
  createdAt: '2026-12-20T10:00:00.000Z',
  updates: { type: 'TEST', sections: [{ key: 'requirements', content }] },
});

const proposedChange = (suffix: string, title: string, target: string) => ({
  ...proposedTest(suffix, title, {}),
  action: 'UPDATE',
  targetEntityId: target,
  updates: { sections: [{ key: 'steps', content: '1. Open the list.' }] },
});

const service = (id: string, scope?: string) => ({
  id,
  name: `Service ${id.slice(0, 1)}`,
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

const workIn = (id: string, serviceId: string) => ({
  id,
  status: 'ACTIVE',
  archivedAt: null,
  serviceRelations: [{ serviceId }],
});

const featureHolding = ({
  featureId,
  featureName,
  requirement: record,
}: ReturnType<typeof requirement>) => ({
  id: featureId,
  name: featureName,
  type: 'FEATURE',
  status: 'ACTIVE',
  archivedAt: null,
  projectId: 'project-1',
  sections: [{ key: 'requirements', materializedMarkdown: JSON.stringify({ records: [record] }) }],
});

/** What Review's read tool returns for requirements it names on a task no requirement lists. */
const readTests = async (project: Project, named: ReturnType<typeof requirement>[]) => {
  const { session, deps } = await reviewPrompt(
    { status: 200, data: { requirements: [], unreadableFeatures: [] } },
    undefined,
    project,
  );
  const run = {
    session,
    runId: session.agentic_session_id,
    ...session.contextMetadata,
  } as unknown as Run;
  const requirementTests = new RequirementTests(run, deps, createTestMessagePoster());
  const [tool] = reviewHandler.submissionTools ?? [];
  if (tool?.kind !== 'pass_through') {
    throw new Error('Review has no tool to read Requirement Tests.');
  }
  const result = await tool.execute({
    run: { requirementTests } as unknown as Run,
    runId: session.agentic_session_id,
    args: {
      requirements: named.map(({ featureId, requirement: { id } }) => ({
        featureId,
        requirementId: id,
      })),
    },
  });
  return JSON.parse(String(result.content[0]?.['text'])) as {
    byRequirementId?: Record<string, { tests?: object[] }>;
  };
};

const [order, visible, marked] = [
  requirement('Exports', '1', 'Exports keep the paging order'),
  requirement('Records', '2', 'Loaded records stay visible'),
  requirement('Records', '3', 'Old records are archived'),
] as const;

describe('Review of the Tests behind those requirements', () => {
  const review = async (project: Project, requirements = [order, visible]) => {
    const { prompt, warn } = await reviewPrompt(
      { status: 200, data: { requirements, unreadableFeatures: [] } },
      undefined,
      project,
    );
    const rows = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(prompt)?.[1] ?? '[]') as {
      requirementId: string;
      tests?: object[];
      testsNotWanted?: string;
      testsNotWantedForPart?: string;
    }[];
    const rowFor = (entry: typeof order) =>
      rows.find(({ requirementId }) => requirementId === entry.requirement.id);
    return { prompt, rowFor, warn };
  };

  it('tells approved, waiting and missing Tests apart, with waiting changes to a Test', async () => {
    const live = liveTest('1', 'Paging', checking(order));
    const { rowFor, prompt } = await review(
      {
        tests: [live, liveTest('4', 'Broken', '{')],
        proposals: [
          proposedTest('2', 'Records', checking(visible)),
          proposedChange('3', 'Reword', live.id),
        ],
        services: [],
      },
      [order, visible, marked],
    );

    expect(rowFor(order)?.tests).toEqual([
      {
        test: `@[task:${live.id}|Paging]`,
        awaitingApproval: false,
        pendingChanges: [`@[proposal:${testId('3')}|Reword]`],
      },
    ]);
    expect(rowFor(visible)?.tests).toEqual([
      { test: `@[proposal:${testId('2')}|Records]`, awaitingApproval: true },
    ]);
    expect(rowFor(marked)?.tests).toEqual([]);
    expect(prompt).toContain(`could not be read: @[task:${testId('4')}|Broken]`);
  });

  it("passes on a person's choice to go without Tests for a requirement", async () => {
    const choice = {
      ...marked,
      requirement: {
        ...marked.requirement,
        testsNotWanted: { reason: 'Checked by the bank.', recordedBy: 'Ana' },
      },
    };
    const { rowFor } = await review({ tests: [], proposals: [], services: [] }, [order, choice]);

    expect(rowFor(marked)?.testsNotWanted).toContain('Checked by the bank.');
    expect(rowFor(order)).not.toHaveProperty('testsNotWanted');
  });

  it.each([
    ['all its work is in Services that want none', SERVICE_ID, undefined, 'testsNotWanted'],
    ['the choice names part of a Service', SERVICE_ID, 'The prototype', 'testsNotWantedForPart'],
    ['other work is in a Service that wants Tests', OTHER_SERVICE_ID, undefined, undefined],
  ] as const)('reads the Service choice when %s', async (_name, otherService, scope, expected) => {
    const { rowFor } = await review({
      tests: [],
      proposals: [],
      services: [service(SERVICE_ID, scope), { id: OTHER_SERVICE_ID, name: 'Web', config: null }],
      work: [workIn(TASK_ID, SERVICE_ID), workIn(OTHER_TASK_ID, otherService)],
    });

    const choices = Object.keys(rowFor(order) ?? {}).filter((key) =>
      key.startsWith('testsNotWanted'),
    );
    expect(choices).toEqual(expected ? [expected] : []);
  });

  it('never shows unreadable Tests as missing ones, and says why', async () => {
    const { prompt, rowFor, warn } = await review({ services: [] });

    expect(rowFor(order)).not.toHaveProperty('tests');
    expect(prompt).toContain("The project's Tests could not be read");
    expect(warn).toHaveBeenCalledWith(
      'local.review.requirement_tests.unreadable',
      expect.objectContaining({ originatingTaskId: TASK_ID }),
    );
  });

  it('reads Tests and choices for a requirement Review names with no recorded link', async () => {
    const platform: Project = {
      tests: [liveTest('1', 'Paging', checking(order))],
      proposals: [proposedTest('2', 'Records', checking(visible))],
      services: [],
      features: [featureHolding(order), featureHolding(visible)],
    };

    const facts = await readTests(platform, [order, visible]);

    expect(facts.byRequirementId?.[order.requirement.id]?.tests).toEqual([
      expect.objectContaining({ awaitingApproval: false }),
    ]);
    expect(facts.byRequirementId?.[visible.requirement.id]?.tests).toEqual([
      expect.objectContaining({ awaitingApproval: true }),
    ]);
  });
});
