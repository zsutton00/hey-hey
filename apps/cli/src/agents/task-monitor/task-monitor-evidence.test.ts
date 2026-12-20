import { mixedMonitorKinds, taskMonitorTypeBody } from './kinds/task-monitor-kind.test-support';
import { describe, expect, it, vi } from 'vitest';
import { ReportType, type TaskMonitorFollowUp } from '@hey-hey/contracts/api/models';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import { createPromptTypeHandlerTestDeps } from '../prompt-type-handler.test-support';
import type { ServerLogger } from '../../server/logger';
import { EARLIER_REPORT_WINDOW, loadTaskMonitorCanonicalEvidence } from './task-monitor-evidence';

const ORGANIZATION_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const MONITOR_ID = '33333333-3333-4333-8333-333333333333';
const TASK_ID = '44444444-4444-4444-8444-444444444444';
const NEXT_TASK_ID = '55555555-5555-4555-8555-555555555555';
const SESSION_ID = '66666666-6666-4666-8666-666666666666';
const CONVERSATION_ID = '77777777-7777-4777-8777-777777777777';
const IMPLEMENT_REPORT_ID = '99999999-9999-4999-8999-999999999999';
const REVIEW_REPORT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PLAN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const STAGE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DESIGN_DOC_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const launchConfiguration = {
  method: 'quick',
  provider: 'codex',
  model: 'gpt-5',
  reasoningEffort: 'high',
} as const;

const envelope = (data: object | object[]): Response =>
  new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const standardType = {
  definition: {
    statuses: [
      { name: 'ACTIVE', meaning: { kind: 'IN_PROGRESS' as const } },
      { name: 'COMPLETED', meaning: { kind: 'COMPLETED' as const } },
    ],
  },
};

const workItem = (id: string, name: string) => ({
  id,
  name,
  type: 'STANDARD',
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
  status: 'ACTIVE',
  source: 'user',
  sections: [{ key: 'description', materializedMarkdown: `${name} body` }],
});

const report = (id: string, reportType: string) => ({
  id,
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
  reportType,
  sourceExecutionId: SESSION_ID,
  createdAt: '2026-08-02T00:00:00.000Z',
  payload: {
    reportType,
    summary: `${reportType} evidence`,
  },
});

const logger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  child: vi.fn(),
} as unknown as ServerLogger;

/** Reads for a one-Task monitor whose selected session answers Report lists with `listReports`. */
const selectedSessionReads = (
  listReports: (url: URL) => Response,
  followUps: readonly TaskMonitorFollowUp[] = [],
) => {
  const fetchImpl = vi.fn(async (input: string | URL | Request): Promise<Response> => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl);
    const path = url.pathname;
    if (path.endsWith('/work-item-types/STANDARD')) {
      return envelope(standardType);
    }
    if (path.endsWith(`/work-items/${MONITOR_ID}`)) {
      return envelope({
        ...workItem(MONITOR_ID, 'Release monitor'),
        type: 'TASK_MONITOR',
        sections: [
          {
            key: 'executionDefinition',
            materializedMarkdown: JSON.stringify({
              kind: 'task',
              executionPlan: [
                {
                  taskId: TASK_ID,
                  dependsOnTaskIds: [],
                  launchConfiguration,
                  agentSessionId: SESSION_ID,
                },
              ],
              launchPolicy: {
                terminalSupervision: { mode: 'AGENT_DECIDES' },
              },
              cursor: 0,
              ...(followUps.length > 0 ? { followUps } : {}),
            }),
          },
        ],
      });
    }
    if (path.endsWith(`/work-items/${TASK_ID}`)) {
      return envelope(workItem(TASK_ID, 'Current Task'));
    }
    if (path.endsWith(`/entities/TASK/${TASK_ID}/context`)) {
      return envelope({
        entityId: TASK_ID,
        entityType: 'TASK',
        displayName: 'Current Task',
        createdAt: '2026-09-07T00:00:00.000Z',
      });
    }
    if (path.endsWith(`/agent-sessions/${SESSION_ID}`)) {
      return envelope({
        id: SESSION_ID,
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        status: 'IN_PROGRESS',
        conversationId: CONVERSATION_ID,
        serviceIds: ['service-1'],
        launchServiceId: 'service-1',
        config: {
          version: 'v2',
          type: 'CODING_SESSION',
          taskMonitorId: MONITOR_ID,
        },
      });
    }
    if (path.endsWith('/reports')) return listReports(url);
    return new Response('not found', { status: 404 });
  });
  const deps = createPromptTypeHandlerTestDeps({
    fetchImpl: (input, init) =>
      String(input).endsWith('/work-item-types/TASK_MONITOR')
        ? Promise.resolve(Response.json(taskMonitorTypeBody(PROJECT_ID, mixedMonitorKinds())))
        : fetchImpl(input),
    apiBaseUrl: 'https://api.test/v1',
    logger,
  });

  return { fetchImpl, deps };
};

describe('loadTaskMonitorCanonicalEvidence', () => {
  it('projects reusable-item content and operation policies without Task-only sections or Plan reads', async () => {
    const kind = {
      ...mixedMonitorKinds()[1]!,
      allowedNodeTypes: ['reusable_check'],
      supervision: { type: 'COORDINATOR_REVIEW' as const },
    };
    const sections = [
      {
        key: 'scenario',
        materializedMarkdown:
          'Check a populated customer release with custom fields and older saved settings.',
      },
      {
        key: 'expectations',
        materializedMarkdown: 'Supply compatibility evidence to the dependent release check.',
      },
    ];
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/work-item-types/TASK_MONITOR')) {
        return Response.json(taskMonitorTypeBody(PROJECT_ID, [kind]));
      }
      if (url.pathname.endsWith(`/work-items/${MONITOR_ID}`)) {
        return envelope({
          ...workItem(MONITOR_ID, 'Reusable checks'),
          type: 'TASK_MONITOR',
          sections: [
            {
              key: 'executionDefinition',
              materializedMarkdown: JSON.stringify({
                kind: kind.key,
                cursor: 0,
                launchPolicy: { terminalSupervision: { mode: 'AGENT_DECIDES' } },
                executionPlan: [
                  {
                    taskId: TASK_ID,
                    dependsOnTaskIds: [],
                    launchConfiguration,
                    agentSessionId: SESSION_ID,
                    operationEvidence: {
                      agentSessionId: SESSION_ID,
                      turnId: 'operation-turn',
                      reportId: IMPLEMENT_REPORT_ID,
                    },
                  },
                  {
                    taskId: NEXT_TASK_ID,
                    dependsOnTaskIds: [TASK_ID],
                    launchConfiguration,
                    agentSessionId: null,
                  },
                ],
              }),
            },
          ],
        });
      }
      if (url.pathname.endsWith('/context')) {
        return envelope({
          entityId: TASK_ID,
          entityType: 'TASK',
          displayName: 'Compatibility check',
          relatedEntities: [
            {
              entityId: DESIGN_DOC_ID,
              entityType: 'TASK',
              taskType: 'CONTRACT',
              displayName: 'Release compatibility',
              relationship: 'DEPENDS_ON',
            },
          ],
        });
      }
      if (url.pathname.includes('/work-items/')) {
        return envelope({
          ...workItem(url.pathname.split('/').at(-1)!, 'Compatibility check'),
          type: 'reusable_check',
          sections,
        });
      }
      if (url.pathname.endsWith(`/agent-sessions/${SESSION_ID}`)) {
        return envelope({
          id: SESSION_ID,
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          status: 'IN_PROGRESS',
          conversationId: CONVERSATION_ID,
          serviceIds: ['service-1'],
          launchServiceId: 'service-1',
          config: { type: 'CODING_SESSION', version: 'v2', taskMonitorId: MONITOR_ID },
        });
      }
      if (url.pathname.endsWith('/reports')) {
        return envelope([report(IMPLEMENT_REPORT_ID, 'SESSION_SUMMARY')]);
      }
      throw new Error(`Unexpected reusable operation read: ${url.pathname}`);
    });
    const evidence = await loadTaskMonitorCanonicalEvidence(
      createPromptTypeHandlerTestDeps({ apiBaseUrl: 'https://api.test/v1', fetchImpl, logger }),
      {
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        monitorId: MONITOR_ID,
        accessToken: 'token',
      },
    );
    expect(evidence).toMatchObject({
      operationPolicy: {
        done: { type: 'NORMALIZED_RESULT' },
        acceptance: { type: 'NO_STATUS_CHANGE' },
      },
      operationEvidence: {
        agentSessionId: SESSION_ID,
        turnId: 'operation-turn',
        reportId: IMPLEMENT_REPORT_ID,
      },
      planGuidance: null,
      selectedTask: { type: 'reusable_check', sections, contracts: [{ id: DESIGN_DOC_ID }] },
      selectedSession: { id: SESSION_ID },
      remainingWork: [{ taskId: NEXT_TASK_ID, dependsOnTaskIds: [TASK_ID] }],
    });
    expect(evidence.reports.map(({ id }) => id)).toEqual([IMPLEMENT_REPORT_ID]);
  });

  it('loads and correlates monitor, Tasks, graph context, session, and the Report list', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(rawUrl);
      const path = url.pathname;

      if (path.endsWith('/work-item-types/STANDARD')) {
        return envelope(standardType);
      }

      if (path.endsWith(`/work-items/${MONITOR_ID}`)) {
        return envelope({
          ...workItem(MONITOR_ID, 'Release monitor'),
          type: 'TASK_MONITOR',
          sections: [
            {
              key: 'executionDefinition',
              materializedMarkdown: JSON.stringify({
                kind: 'task',
                executionPlan: [
                  {
                    taskId: TASK_ID,
                    dependsOnTaskIds: [],
                    launchConfiguration,
                    agentSessionId: SESSION_ID,
                  },
                  {
                    taskId: NEXT_TASK_ID,
                    dependsOnTaskIds: [TASK_ID],
                    launchConfiguration: { ...launchConfiguration, method: 'open' },
                  },
                ],
                launchPolicy: {
                  // Saved by a monitor before Require full verification was retired.
                  terminalSupervision: { mode: 'REQUIRE_REVIEW', requireFullVerification: true },
                },
                cursor: 0,
              }),
            },
          ],
        });
      }
      if (path.endsWith(`/work-items/${TASK_ID}`)) {
        return envelope(workItem(TASK_ID, 'Current Task'));
      }
      if (path.endsWith(`/work-items/${NEXT_TASK_ID}`)) {
        return envelope(workItem(NEXT_TASK_ID, 'Next Task'));
      }
      if (path.endsWith(`/entities/TASK/${TASK_ID}/context`)) {
        return envelope({
          entityId: TASK_ID,
          entityType: 'TASK',
          displayName: 'Current Task',
          createdAt: '2026-09-07T00:00:00.000Z',
          relatedEntities: [
            {
              entityId: NEXT_TASK_ID,
              entityType: 'TASK',
              displayName: 'Review contract',
              taskType: 'CONTRACT',
              relationship: 'DEPENDS_ON',
            },
            {
              entityId: NEXT_TASK_ID,
              entityType: 'TASK',
              displayName: 'Review contract',
              taskType: 'CONTRACT',
              relationship: 'DEPENDS_ON',
            },
          ],
          featureHierarchy: [
            {
              id: MONITOR_ID,
              name: 'Task Monitor Supervision',
              tag: 'AI',
              relationshipType: 'structural',
              relationship: 'ancestor',
              distance: 1,
            },
            {
              id: MONITOR_ID,
              name: 'Task Monitor Supervision',
              tag: 'AI',
              relationshipType: 'structural',
              relationship: 'ancestor',
              distance: 1,
            },
          ],
          planContext: {
            parentPlan: {
              id: PLAN_ID,
              entityType: 'TASK',
              taskType: 'PLAN',
              displayName: 'Delivery Plan',
            },
            parentStage: {
              id: STAGE_ID,
              entityType: 'TASK',
              taskType: 'PLAN_STAGE',
              displayName: 'Implementation',
            },
          },
        });
      }
      if (path.endsWith(`/work-items/${PLAN_ID}`)) {
        return envelope({
          id: PLAN_ID,
          name: 'Delivery Plan',
          type: 'PLAN',
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          status: 'ACTIVE',
          source: 'system',
          sections: [
            {
              id: 'plan-outcome',
              key: 'outcome',
              order: 0,
              materializedMarkdown: 'Release checks are available.',
            },
          ],
        });
      }
      if (path.endsWith(`/work-items/${STAGE_ID}`)) {
        return envelope({
          id: STAGE_ID,
          name: 'Implementation',
          type: 'PLAN_STAGE',
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          status: 'ACTIVE',
          source: 'system',
          sections: [
            {
              id: 'stage-description',
              key: 'description',
              order: 0,
              materializedMarkdown: 'Implement the release checks.',
            },
          ],
        });
      }
      if (path.endsWith('/design-docs')) {
        return envelope([{ id: DESIGN_DOC_ID, template: 'PLAN_DOCUMENT' }]);
      }
      if (path.endsWith(`/design-docs/${DESIGN_DOC_ID}`)) {
        return envelope({
          id: DESIGN_DOC_ID,
          name: 'Release Checks Design',
          sections: [
            {
              key: 'approach',
              order: 0,
              materializedMarkdown: 'Ground supervision in the approved release-check design.',
            },
          ],
        });
      }
      if (path.endsWith(`/agent-sessions/${SESSION_ID}`)) {
        return envelope({
          id: SESSION_ID,
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          status: 'IN_PROGRESS',
          conversationId: CONVERSATION_ID,
          serviceIds: ['service-1', 'service-2'],
          launchServiceId: 'service-1',
          config: {
            version: 'v2',
            type: 'CODING_SESSION',
            taskMonitorId: MONITOR_ID,
          },
        });
      }
      if (path.endsWith('/reports')) {
        // The API answers the newest-first request newest first.
        return envelope([
          report(REVIEW_REPORT_ID, 'RISK_ALERT'),
          report(IMPLEMENT_REPORT_ID, 'SESSION_SUMMARY'),
        ]);
      }
      return new Response('not found', { status: 404 });
    });
    const deps = createPromptTypeHandlerTestDeps({
      fetchImpl: (input, init) =>
        String(input).endsWith('/work-item-types/TASK_MONITOR')
          ? Promise.resolve(Response.json(taskMonitorTypeBody(PROJECT_ID, mixedMonitorKinds())))
          : fetchImpl(input),
      apiBaseUrl: 'https://api.test/v1',
      logger,
    });

    const evidence = await loadTaskMonitorCanonicalEvidence(deps, {
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      monitorId: MONITOR_ID,
      accessToken: 'token',
      settledTurn: {
        turnId: 'turn-review-1',
        promptType: 'code_review',
        terminalOutcome: 'COMPLETED',
        completedAssistantMessage: { messageId: 'message-1', content: 'Review complete.' },
        reports: [{ reportId: REVIEW_REPORT_ID, reportType: 'RISK_ALERT' }],
      },
    });

    expect(evidence).toMatchObject({
      monitor: {
        id: MONITOR_ID,
        cursor: 0,
        reviewMode: 'REQUIRE_REVIEW',
      },
      selectedTask: { executionIndex: 0, id: TASK_ID },
      planGuidance: {
        plan: { id: PLAN_ID },
        designDoc: {
          id: DESIGN_DOC_ID,
          sections: {
            approach: 'Ground supervision in the approved release-check design.',
          },
        },
        stage: { id: STAGE_ID },
        step: { id: TASK_ID },
      },
      remainingWork: [{ executionIndex: 1, taskId: NEXT_TASK_ID }],
      selectedSession: {
        id: SESSION_ID,
        status: 'IN_PROGRESS',
        conversationId: CONVERSATION_ID,
        serviceIds: ['service-1', 'service-2'],
        launchServiceId: 'service-1',
      },
      releasedTurn: { turnId: 'turn-review-1', promptType: 'code_review' },
    });
    expect(evidence.monitor).not.toHaveProperty('requireFullVerification');
    expect(evidence.reports.map(({ id }) => id)).toEqual([IMPLEMENT_REPORT_ID, REVIEW_REPORT_ID]);
    expect(evidence.selectedTask.featureHierarchy).toHaveLength(1);
    expect(evidence.selectedTask.contracts).toHaveLength(1);
    // Bodies stay with Reports; the coordinator reads the ones it needs by id.
    expect(evidence.reports).toEqual([
      {
        id: IMPLEMENT_REPORT_ID,
        reportType: 'SESSION_SUMMARY',
        createdAt: '2026-08-02T00:00:00.000Z',
        sourceExecutionId: SESSION_ID,
        summary: 'SESSION_SUMMARY evidence',
        isNew: false,
      },
      {
        id: REVIEW_REPORT_ID,
        reportType: 'RISK_ALERT',
        createdAt: '2026-08-02T00:00:00.000Z',
        sourceExecutionId: SESSION_ID,
        summary: 'RISK_ALERT evidence',
        isNew: true,
      },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(13);
    const reportListSources = fetchImpl.mock.calls
      .map(([input]) => new URL(String(input)))
      .filter(({ pathname }) => pathname.endsWith('/reports'))
      .map(({ searchParams }) => [
        searchParams.get('sourceExecutionId'),
        searchParams.get('sortOrder'),
      ]);
    expect(reportListSources).toEqual([[SESSION_ID, 'DESC']]);
  });

  it('treats zero Reports as ordinary selected-session evidence', async () => {
    const { fetchImpl, deps } = selectedSessionReads(() => envelope([]));

    await expect(
      loadTaskMonitorCanonicalEvidence(deps, {
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        monitorId: MONITOR_ID,
        accessToken: 'token',
        settledTurn: {
          turnId: 'turn-1',
          promptType: 'quick',
          terminalOutcome: 'COMPLETED',
          completedAssistantMessage: null,
          reports: [],
        },
      }),
    ).resolves.toMatchObject({ reports: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(7);
  });

  it('shows every open follow-up in full and each resolved one by identity only', async () => {
    const recorded = {
      kind: 'CHECK_TO_RUN',
      whyNotBlocking: 'The sandbox cannot install dependencies.',
      settledBy: 'One full check in the shared worktree.',
      sourceTaskId: NEXT_TASK_ID,
      evidence: { summary: 'The install was blocked.', agentSessionId: SESSION_ID },
      recordedAt: '2026-12-04T00:00:00.000Z',
    } as const;
    const open: TaskMonitorFollowUp = {
      ...recorded,
      id: `${NEXT_TASK_ID}:CHECK_TO_RUN:full-check`,
      summary: 'Run the full check',
      state: 'OPEN',
      addedEvidence: [{ sourceTaskId: TASK_ID, summary: 'Blocked again.' }],
      updatedAt: '2026-12-05T00:00:00.000Z',
    };
    const dismissed: TaskMonitorFollowUp = {
      ...recorded,
      id: `${NEXT_TASK_ID}:CHECK_TO_RUN:device`,
      summary: 'Try it on a device',
      state: 'DISMISSED',
      resolvedAt: '2026-12-05T00:00:00.000Z',
      resolvedBy: SESSION_ID,
    };
    const { deps } = selectedSessionReads(() => envelope([]), [open, dismissed]);

    const evidence = await loadTaskMonitorCanonicalEvidence(deps, {
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      monitorId: MONITOR_ID,
      accessToken: 'token',
    });

    expect(evidence.followUps).toEqual([
      {
        id: open.id,
        key: 'full-check',
        kind: 'CHECK_TO_RUN',
        summary: 'Run the full check',
        whyNotBlocking: recorded.whyNotBlocking,
        settledBy: recorded.settledBy,
        state: 'OPEN',
        sourceTaskIds: [NEXT_TASK_ID, TASK_ID],
        evidence: ['The install was blocked.', 'Blocked again.'],
      },
      {
        id: dismissed.id,
        key: 'device',
        kind: 'CHECK_TO_RUN',
        summary: 'Try it on a device',
        state: 'DISMISSED',
      },
    ]);
  });

  it('lists the released Turn and a recent window of a long session, flagging older Reports', async () => {
    const reportId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const sessionReports = (count: number) =>
      Array.from({ length: count }, (_, index) => report(reportId(index + 1), 'IMPLEMENT'));
    const assess = async (count: number) => {
      // The API pages newest first and honors the requested limit.
      const { deps } = selectedSessionReads((url) =>
        envelope(
          sessionReports(count)
            .reverse()
            .slice(0, Number(url.searchParams.get('limit'))),
        ),
      );

      return loadTaskMonitorCanonicalEvidence(deps, {
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        monitorId: MONITOR_ID,
        accessToken: 'token',
        settledTurn: {
          turnId: 'turn-1',
          promptType: 'quick',
          terminalOutcome: 'COMPLETED',
          completedAssistantMessage: null,
          // The Turn released the session's two newest Reports.
          reports: [count - 1, count].map((n) => ({
            reportId: reportId(n),
            reportType: ReportType.Implement,
          })),
        },
      });
    };

    const long = await assess(100);
    expect(long.earlierReportsOmitted).toBe(true);
    expect(long.reports.map(({ id }) => id)).toEqual(
      Array.from({ length: EARLIER_REPORT_WINDOW + 2 }, (_, index) =>
        reportId(100 - EARLIER_REPORT_WINDOW - 1 + index),
      ),
    );
    expect(long.reports.filter(({ isNew }) => isNew).map(({ id }) => id)).toEqual([
      reportId(99),
      reportId(100),
    ]);

    const short = await assess(EARLIER_REPORT_WINDOW + 2);
    expect(short.earlierReportsOmitted).toBe(false);
    expect(short.reports).toHaveLength(EARLIER_REPORT_WINDOW + 2);
  });

  it('keeps canonical work evidence usable before a session is selected', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const path = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input : input.url,
      ).pathname;
      if (path.endsWith('/work-item-types/STANDARD')) {
        return envelope(standardType);
      }
      if (path.endsWith(`/work-items/${MONITOR_ID}`)) {
        return envelope({
          ...workItem(MONITOR_ID, 'Release monitor'),
          type: 'TASK_MONITOR',
          sections: [
            {
              key: 'executionDefinition',
              materializedMarkdown: JSON.stringify({
                kind: 'task',
                executionPlan: [{ taskId: TASK_ID, dependsOnTaskIds: [], launchConfiguration }],
                launchPolicy: { terminalSupervision: { mode: 'AGENT_DECIDES' } },
                cursor: 0,
              }),
            },
          ],
        });
      }
      if (path.endsWith(`/work-items/${TASK_ID}`))
        return envelope(workItem(TASK_ID, 'Current Task'));
      if (path.endsWith(`/entities/TASK/${TASK_ID}/context`)) {
        return envelope({
          entityId: TASK_ID,
          entityType: 'TASK',
          displayName: 'Current Task',
          createdAt: '2026-09-07T00:00:00.000Z',
          relatedEntities: [],
          featureHierarchy: [],
        });
      }
      return new Response('not found', { status: 404 });
    });

    await expect(
      loadTaskMonitorCanonicalEvidence(
        createPromptTypeHandlerTestDeps({
          fetchImpl: (input, init) =>
            String(input).endsWith('/work-item-types/TASK_MONITOR')
              ? Promise.resolve(Response.json(taskMonitorTypeBody(PROJECT_ID, mixedMonitorKinds())))
              : fetchImpl(input),
          apiBaseUrl: 'https://api.test/v1',
          logger,
        }),
        {
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          monitorId: MONITOR_ID,
          accessToken: 'token',
        },
      ),
    ).resolves.toMatchObject({
      selectedTask: { id: TASK_ID },
      selectedSession: null,
      reports: [],
      releasedTurn: null,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it('rejects a selected session whose launch service is outside its service scope', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/work-item-types/STANDARD')) {
        return envelope(standardType);
      }
      if (path.endsWith(`/work-items/${MONITOR_ID}`)) {
        return envelope({
          ...workItem(MONITOR_ID, 'Release monitor'),
          type: 'TASK_MONITOR',
          sections: [
            {
              key: 'executionDefinition',
              materializedMarkdown: JSON.stringify({
                kind: 'task',
                executionPlan: [
                  {
                    taskId: TASK_ID,
                    dependsOnTaskIds: [],
                    launchConfiguration,
                    agentSessionId: SESSION_ID,
                  },
                ],
                launchPolicy: {
                  terminalSupervision: { mode: 'AGENT_DECIDES' },
                },
                cursor: 0,
              }),
            },
          ],
        });
      }
      if (path.endsWith(`/work-items/${TASK_ID}`)) return envelope(workItem(TASK_ID, 'Task'));
      if (path.endsWith(`/entities/TASK/${TASK_ID}/context`)) {
        return envelope({
          entityId: TASK_ID,
          entityType: 'TASK',
          displayName: 'Task',
          createdAt: '2026-09-07T00:00:00.000Z',
        });
      }
      if (path.endsWith(`/agent-sessions/${SESSION_ID}`)) {
        return envelope({
          id: SESSION_ID,
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          status: 'IN_PROGRESS',
          conversationId: CONVERSATION_ID,
          serviceIds: ['service-1'],
          launchServiceId: 'service-2',
          config: { version: 'v2', type: 'CODING_SESSION', taskMonitorId: MONITOR_ID },
        });
      }
      return new Response('not found', { status: 404 });
    });
    const deps = createPromptTypeHandlerTestDeps({
      fetchImpl: (input, init) =>
        String(input).endsWith('/work-item-types/TASK_MONITOR')
          ? Promise.resolve(Response.json(taskMonitorTypeBody(PROJECT_ID, mixedMonitorKinds())))
          : fetchImpl(input),
      apiBaseUrl: 'https://api.test/v1',
      logger,
    });

    await expect(
      loadTaskMonitorCanonicalEvidence(deps, {
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        monitorId: MONITOR_ID,
        accessToken: 'token',
      }),
    ).rejects.toThrow(/valid launch service scope/i);
  });

  it('rejects canonical work responses outside the requested identity and ownership scope', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const path = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input : input.url,
      ).pathname;
      if (path.endsWith('/work-item-types/STANDARD')) {
        return envelope(standardType);
      }
      if (path.endsWith(`/work-items/${MONITOR_ID}`)) {
        return envelope({
          ...workItem('88888888-8888-4888-8888-888888888888', 'Different monitor'),
          type: 'TASK_MONITOR',
        });
      }
      throw new Error(`Unexpected request: ${path}`);
    });

    await expect(
      loadTaskMonitorCanonicalEvidence(
        createPromptTypeHandlerTestDeps({
          fetchImpl: (input, init) =>
            String(input).endsWith('/work-item-types/TASK_MONITOR')
              ? Promise.resolve(Response.json(taskMonitorTypeBody(PROJECT_ID, mixedMonitorKinds())))
              : fetchImpl(input),
          apiBaseUrl: 'https://api.test/v1',
          logger,
        }),
        {
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          monitorId: MONITOR_ID,
          accessToken: 'token',
        },
      ),
    ).rejects.toThrow(/identity or ownership/i);
  });
});
