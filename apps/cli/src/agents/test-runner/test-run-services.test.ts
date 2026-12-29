import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentEdgesApi, ServicesApi, TasksApi } from '@hey-hey/contracts/api';
import { Configuration } from '@hey-hey/contracts/api/configuration';
import { createTestRun } from '../../run/run.test-support';
import { toRepositoryPath } from '../../repo/index';
import { NOOP_LOGGER } from '../../server/logger';
import type { ApiRuntime } from '../../shared/runtime/clients/shared';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import { TaskMonitorNodeServices } from '../task-monitor/kinds/task-monitor-node-services';
import { codingWorktreeAttachGuidance } from '../prompts/common';
import { testRunnerHandler } from './test-runner.handler';

const API_BASE_URL = 'https://platform.example.test';
const ORGANIZATION_ID = '0f1e2d3c-0000-4000-8000-000000000001';
const PROJECT_ID = '0f1e2d3c-0000-4000-8000-000000000002';
const TEST_ID = '0f1e2d3c-0000-4000-8000-000000000003';
const FEATURE_ID = '0f1e2d3c-0000-4000-8000-000000000004';
const REQUIREMENT_ID = '0f1e2d3c-0000-4000-8000-000000000005';
const FULFILLING_TASK_ID = '0f1e2d3c-0000-4000-8000-000000000006';
const service = {
  docs: '0f1e2d3c-0000-4000-8000-0000000000d0',
  web: '0f1e2d3c-0000-4000-8000-0000000000a0',
  e2e: '0f1e2d3c-0000-4000-8000-0000000000e0',
  unit: '0f1e2d3c-0000-4000-8000-0000000000b0',
};
const CYPRESS = 'End-to-end browser tests with Cypress; signs in with the test-user fixture.';
const VITEST = 'Unit tests with Vitest.';
const steps = 'Open the cart. Place the order.';
const expectedOutcome = 'The confirmation shows an order number.';

interface ProjectOptions {
  edgesFail?: boolean;
  /** `web` is also recorded as tested by `unit`. */
  unitTester?: boolean;
  /** The Test cites nothing and links to `web` directly instead. */
  directLinkOnly?: boolean;
  /** Reads of the Test itself fail, as when the platform is unreachable on resume. */
  testUnreadable?: boolean;
  /** `web` has a recorded testing choice. */
  webTesting?: boolean;
  /** Goal and assumptions written on the Test. */
  goal?: string;
  assumptions?: string;
}

/**
 * A project where the Test cites a requirement fulfilled by work on `web`, which
 * is recorded as tested by `e2e`. `docs` is bound on the machine but unrelated.
 */
const projectApi = (options: ProjectOptions = {}) =>
  vi.fn<typeof fetch>((input) => Promise.resolve(respond(input, options)));

const respond = (input: Parameters<typeof fetch>[0], options: ProjectOptions) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname.endsWith('/test-run-freshness')) {
    const wordingFingerprint =
      'sha256:' +
      createHash('sha256')
        .update(
          JSON.stringify([
            steps,
            expectedOutcome,
            ...(options.assumptions ? [options.assumptions] : []),
          ]),
        )
        .digest('hex');
    return Response.json({
      data: { revision: 'r1', wordingFingerprint, changedItems: [], scriptState: 'NONE' },
    });
  }
  if (url.pathname.includes('/services/')) {
    const serviceId = url.pathname.split('/services/')[1]?.split('/')[0];
    const testing =
      serviceId === service.web && options.webTesting
        ? {
            version: 1,
            choice: 'not_yet',
            reason: 'Runner not set up',
            recordedAt: '2026-11-01T00:00:00.000Z',
            recordedBy: 'Zac',
          }
        : undefined;
    return Response.json({ data: { id: serviceId, config: testing ? { testing } : undefined } });
  }
  if (url.pathname.endsWith(`/${TEST_ID}`)) {
    if (options.testUnreadable) {
      return Response.json({ message: 'Platform unavailable' }, { status: 503 });
    }
    // Like the platform, relations come back only when they are asked for.
    const relationsRequested = url.searchParams.get('includeServiceRelations') === 'true';
    const directLinks =
      options.directLinkOnly && relationsRequested
        ? [
            {
              id: '0f1e2d3c-0000-4000-8000-0000000000f2',
              serviceId: service.web,
              taskId: TEST_ID,
              createdAt: '2026-12-01T00:00:00.000Z',
            },
          ]
        : undefined;
    const citations = options.directLinkOnly
      ? []
      : [{ featureId: FEATURE_ID, requirementId: REQUIREMENT_ID }];
    return Response.json({
      data: {
        id: TEST_ID,
        name: 'Checkout',
        projectId: PROJECT_ID,
        updatedAt: '2026-12-10T00:00:00.000Z',
        isTestSuite: false,
        sections: [
          { key: 'goal', materializedMarkdown: options.goal ?? null },
          { key: 'assumptions', materializedMarkdown: options.assumptions ?? null },
          { key: 'steps', materializedMarkdown: steps },
          { key: 'expectedOutcome', materializedMarkdown: expectedOutcome },
          {
            key: 'requirements',
            materializedMarkdown: JSON.stringify({ citations }),
          },
        ],
        ...(directLinks ? { serviceRelations: directLinks } : {}),
      },
    });
  }
  if (url.pathname.endsWith('/agent-edges')) {
    if (options.edgesFail) {
      return Response.json({ message: 'Graph unavailable' }, { status: 503 });
    }
    const fromWeb = url.searchParams.get('sourceNodeId') === service.web;
    return Response.json({
      data: {
        content: fromWeb
          ? [
              {
                id: '0f1e2d3c-0000-4000-8000-0000000000f0',
                type: 'TESTED_BY',
                sourceNodeId: service.web,
                targetNodeId: service.e2e,
                targetNodeName: 'e2e',
                reasoning: CYPRESS,
              },
              ...(options.unitTester
                ? [
                    {
                      id: '0f1e2d3c-0000-4000-8000-0000000000f3',
                      type: 'TESTED_BY',
                      sourceNodeId: service.web,
                      targetNodeId: service.unit,
                      targetNodeName: 'unit',
                      reasoning: VITEST,
                    },
                  ]
                : []),
            ]
          : [],
        page: { totalPages: 1 },
      },
    });
  }

  const ids = url.searchParams.getAll('taskIds').flatMap((value) => value.split(','));
  const feature = {
    id: FEATURE_ID,
    sections: [
      {
        key: 'requirements',
        materializedMarkdown: JSON.stringify({
          records: [
            {
              id: REQUIREMENT_ID,
              statement: 'Placing an order shows its number.',
              designedBy: [],
              contracts: [],
              fulfilledBy: [
                { entityType: 'TASK', entityId: FULFILLING_TASK_ID, entityTitle: 'Checkout' },
              ],
            },
          ],
        }),
      },
    ],
  };
  const fulfilling = {
    id: FULFILLING_TASK_ID,
    serviceRelations: [
      {
        id: '0f1e2d3c-0000-4000-8000-0000000000f1',
        serviceId: service.web,
        taskId: FULFILLING_TASK_ID,
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ],
  };
  return Response.json({ data: [feature, fulfilling].filter(({ id }) => ids.includes(id)) });
};

const configuration = (fetchImpl: typeof fetch) =>
  new Configuration({
    accessToken: () => 'token',
    basePath: API_BASE_URL,
    baseOptions: { adapter: 'fetch', env: { fetch: fetchImpl } },
  });

/** The Test monitor's view of this machine: all four Services are bound. */
const monitorNodeServices = (fetchImpl: typeof fetch) =>
  new TaskMonitorNodeServices({
    apiRuntime: {
      clients: {
        services: {
          getService: (parameters: Parameters<ServicesApi['getService']>[0]) =>
            new ServicesApi(configuration(fetchImpl)).getService(parameters),
          listServices: () =>
            Promise.resolve({
              data: { data: Object.values(service).map((id) => ({ id })) },
            }),
        },
        tasks: new TasksApi(configuration(fetchImpl)),
        agentEdges: new AgentEdgesApi(configuration(fetchImpl)),
      },
    } as unknown as ApiRuntime,
    repoStore: {
      getBinding: (serviceId) =>
        Promise.resolve({
          serviceId,
          repositoryPath: toRepositoryPath(`/repositories/${serviceId}`),
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        }),
    },
    logger: NOOP_LOGGER,
  });

const resolveTestNode = (fetchImpl: typeof fetch, linkedServiceIds: string[] = []) =>
  monitorNodeServices(fetchImpl).resolve({
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    nodeId: TEST_ID,
    linkedServiceIds,
    fixedAgentMode: 'test_runner',
  });

describe('Services a Test run is given', () => {
  it('admits only the tested Service and the Service that tests it, launching in the tester', async () => {
    expect(await resolveTestNode(projectApi())).toEqual([service.e2e, service.web]);
  });

  it('leaves the choice between two bound testers to the agent', async () => {
    expect(await resolveTestNode(projectApi({ unitTester: true }))).toEqual([service.web]);
  });

  it('admits no Service when what the Test needs cannot be read', async () => {
    expect(await resolveTestNode(projectApi({ edgesFail: true }))).toEqual([]);
  });

  it('admits no Service when none is known for the Test', async () => {
    expect(await resolveTestNode(projectApi({ directLinkOnly: true }))).toEqual([]);
  });

  it('keeps a Service the Test links to directly when the rest cannot be read', async () => {
    expect(await resolveTestNode(projectApi({ edgesFail: true }), [service.web])).toEqual([
      service.web,
    ]);
  });
});

let storage: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (storage) {
    await rm(storage, { recursive: true, force: true });
    storage = undefined;
  }
});

/** Prepares the same Test run each call, so a second call resumes from the saved progress. */
const testRunner = async () => {
  storage = await mkdtemp(join(tmpdir(), 'heyhey-test-services-'));
  vi.stubEnv('HEYHEY_SESSION_DIR', storage);
  const run = createTestRun({ projectId: PROJECT_ID, conversationId: 'conversation' });
  const session = {
    ...run.session,
    contextMetadata: { ...run.session.contextMetadata, projectId: PROJECT_ID },
  };

  return async (options: ProjectOptions = {}) => {
    const deps = {
      apiBaseUrl: API_BASE_URL,
      fetchImpl: projectApi(options),
      auth: { getAccessToken: () => Promise.resolve('token') },
      logger: NOOP_LOGGER,
    } as unknown as PromptTypeHandlerDeps;
    const prepared = await testRunnerHandler.prepare(
      session,
      { promptType: 'test_runner', testRun: { targetItemId: TEST_ID } },
      deps,
    );
    return testRunnerHandler.buildPrompt(prepared.payload);
  };
};

it('tells the runner which Services the Test checks and what tests them', async () => {
  const prompt = await (await testRunner())();

  expect(prompt).toContain(service.web);
  expect(prompt).toContain(service.e2e);
  expect(prompt).toContain(CYPRESS);
  expect(prompt).not.toContain(service.docs);
  expect(prompt).toContain(codingWorktreeAttachGuidance);
  expect(testRunnerHandler.submissionTools.map(({ name }) => name)).toEqual(
    expect.arrayContaining([
      'offer_requirement_test_setup',
      'ask_test_runner_question',
      'request_agent_session_service_scope',
      'request_agent_session_worktree_attach',
    ]),
  );
});

it('keeps a Service the Test links to directly when the run first starts and when it resumes', async () => {
  const prepare = await testRunner();

  const first = await prepare({ directLinkOnly: true });
  const resumed = await prepare({ directLinkOnly: true, testUnreadable: true });

  for (const prompt of [first, resumed]) {
    expect(prompt).toContain(
      `\`${service.web}\` is tested by e2e (\`${service.e2e}\`): ${CYPRESS}`,
    );
  }
});

it("gives the runner a listed Service's testing choice with its date, even when nothing tests it", async () => {
  const prompt = await (await testRunner())({ directLinkOnly: true, webTesting: true });

  expect(prompt).toContain('not_yet (Runner not set up');
  expect(prompt).toContain('recorded 2026-11-01T00:00:00.000Z by Zac');
});

it('gives the runner what the Test assumes, and runs a Test that assumes nothing', async () => {
  const assumptions = 'You are signed in, and the cart has one item.';
  const goal = 'Show that an order gets a number.';
  const withBoth = await (await testRunner())({ goal, assumptions });
  expect(withBoth).toContain(JSON.stringify(assumptions));
  expect(withBoth).toContain(JSON.stringify(goal));

  const withNeither = await (await testRunner())();
  expect(withNeither).toContain(JSON.stringify(expectedOutcome));
  expect(withNeither).not.toContain('"assumptions":');
});
