import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MonitorCommandBody1 as MonitorCommandBody } from '@hey-hey/contracts/agent-bridge';

import { MachineRegistry, MachineRuntime, MachineStateStore } from '../../state-machine';
import { NOOP_LOGGER, type ServerLogger } from '../../server/logger';
import { TaskMonitorManagedTurnRuntime } from '../../server/task-monitor-managed-turn-runtime';
import type { Request, Response } from 'express';
import { createTestMessagePoster, createTestRunRegistry } from '../../run/run.test-support';
import type { Run } from '../../run/run';
import { SubmissionToolsHttpController } from '../submission-tools/http-mcp';
import { SubmissionToolRegistry } from '../submission-tools/registry';
import { SubmissionToolCorrectableError } from '../submission-tools/types';
import { createPromptTypeHandlerTestDeps } from '../prompt-type-handler.test-support';
import type { TaskMonitorFollowUp } from '@hey-hey/contracts/api/models';
import type {
  TaskMonitorFollowUpRecording,
  TaskMonitorFollowUpUpdate,
  TaskMonitorFollowUpUpdateResult,
} from '../../server/task-monitor-start';
import { TaskMonitorEventTool } from './monitor-event-tool';
import { loadTaskMonitorReviewReport } from './task-monitor-evidence';
import { mixedMonitorKinds, taskMonitorTypeBody } from './kinds/task-monitor-kind.test-support';
import { TaskMonitorDecisionStore } from './task-monitor-decision-store';
import { TaskMonitorHandler } from './task-monitor.handler';
import {
  createTaskMonitorDefinition,
  taskMonitorStateStoreCodec,
  type TaskMonitorMachineRegistry,
  type TaskMonitorStateStore,
} from './state-machine/machine';

const MONITOR_ID = '40000000-0000-4000-8000-000000000004';
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => fs.rm(directory, { recursive: true })),
  );
});

const startCommand = (): MonitorCommandBody => ({
  version: 1,
  kind: 'task_monitor_command',
  commandId: '10000000-0000-4000-8000-000000000001',
  createdAt: '2026-11-26T00:00:00.000Z',
  expiresAt: '2026-11-26T00:15:00.000Z',
  organizationId: '20000000-0000-4000-8000-000000000002',
  projectId: '30000000-0000-4000-8000-000000000003',
  target: { workItemType: 'TASK_MONITOR', workItemId: MONITOR_ID },
  command: {
    cause: 'START',
    launchConfig: {
      taskId: '60000000-0000-4000-8000-000000000006',
      method: 'quick',
      provider: 'codex',
      model: 'gpt-5.6',
      reasoningEffort: 'high',
    },
  },
});

/** A started monitor in its real store, loading its plan, with nothing awaiting the agent. */
const startedMonitor = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'heyhey-monitor-event-tool-'));
  directories.push(directory);
  const store: TaskMonitorStateStore = new MachineStateStore(
    path.join(directory, 'machines.json'),
    taskMonitorStateStoreCodec,
  );
  const registry: TaskMonitorMachineRegistry = new MachineRegistry(new MachineRuntime(store));
  registry.register(createTaskMonitorDefinition());
  const start = startCommand();
  await registry.admit(
    { machineType: 'TASK_MONITOR', instanceId: MONITOR_ID },
    start.commandId,
    start,
  );

  const logger = {
    ...NOOP_LOGGER,
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: () => logger,
  } as unknown as ServerLogger;
  const decisionStore = new TaskMonitorDecisionStore(
    NOOP_LOGGER,
    new TaskMonitorManagedTurnRuntime(NOOP_LOGGER),
  );
  const tool = new TaskMonitorEventTool(decisionStore, logger);
  tool.bindMachine(registry, store);

  return { tool, decisionStore, logger, store };
};

/** Commits a provider permission request the monitor holds for the agent. */
const holdPermissionRequest = async (store: TaskMonitorStateStore, fingerprint: string) => {
  const stored = await store.findByInstanceId(MONITOR_ID);
  if (!stored) throw new Error('Expected a started monitor.');
  const { snapshot } = stored;
  const state = {
    RUNNING: {
      control: 'ACTIVE',
      work: 'OBSERVING_RUN',
      intervention: 'PENDING',
      input: 'WAITING_FOR_INPUT',
    },
  } as const;

  await store.commit({
    expectedRevision: snapshot.revision,
    eventType: 'EXACT_ACTION_REQUIRED',
    priorRevision: snapshot.revision,
    priorState: snapshot.state,
    result: {
      status: 'accepted',
      ingressId: `permission-request-${fingerprint}`,
      effects: [],
      snapshot: {
        identity: snapshot.identity,
        revision: snapshot.revision + 1,
        state,
        context: {
          ...snapshot.context,
          activeRunAgentSessionId: 'agent-session-1',
          pendingIntervention: {
            interventionId: 'intervention-1',
            providerActionId: 'provider-action-1',
            providerSessionId: 'provider-session-1',
            runId: 'coding-run-1',
            agentSessionId: 'agent-session-1',
            action: 'Bash',
            target: 'pnpm test',
            fingerprint,
            createdAt: '2026-11-26T00:00:00.000Z',
            expiresAt: null,
            owner: 'MONITOR',
            decision: null,
            applicationFailure: null,
          },
        },
      },
    },
  });
};

/** Commits that the monitor is waiting on the agent's decision for `coordinationTurn`. */
const awaitAgentDecision = async (store: TaskMonitorStateStore) => {
  const stored = await store.findByInstanceId(MONITOR_ID);
  if (!stored) throw new Error('Expected a started monitor.');
  const { snapshot } = stored;

  await store.commit({
    expectedRevision: snapshot.revision,
    eventType: 'RUN_SETTLED',
    priorRevision: snapshot.revision,
    priorState: snapshot.state,
    result: {
      status: 'accepted',
      ingressId: 'awaiting-decision',
      effects: [],
      snapshot: {
        identity: snapshot.identity,
        revision: snapshot.revision + 1,
        state: {
          RUNNING: {
            control: 'ACTIVE',
            work: 'EVALUATING_RUN',
            intervention: 'CLEAR',
            input: 'WAITING_FOR_INPUT',
          },
        },
        context: {
          ...snapshot.context,
          // An earlier assessment's decision, as on any monitor past its first Turn.
          acceptedSupervisionAttemptId: 'attempt-0',
          coordinatorDecision: {
            correlationId: 'settled-turn-1',
            coordinatorAttemptId: 'attempt-1',
            action: null,
          },
        },
      },
    },
  });
};

const permissionTurn = {
  monitorId: MONITOR_ID,
  cause: 'PERMISSION_REQUEST',
  correlationId: 'intervention-1',
  coordinatorAttemptId: 'attempt-1',
  monitoredPermissionRequest: { interventionId: 'intervention-1', fingerprint: 'fingerprint-1' },
};

/** Calls the tool the way a provider does, through the Run's tool endpoint. */
const callEndpoint = async (
  tool: TaskMonitorEventTool,
  logger: ServerLogger,
  args: Record<string, unknown>,
): Promise<unknown> => {
  const registry = new SubmissionToolRegistry();
  const { token } = registry.register({
    runId: 'coordinator-run-1',
    organizationId: 'organization-1',
    projectId: 'project-1',
    conversationId: 'conversation-1',
    externalAgentNodeId: null,
    triggerMessageId: null,
    tools: [tool],
  });
  const runRegistry = createTestRunRegistry();
  vi.spyOn(runRegistry, 'get').mockReturnValue({
    organizationId: 'organization-1',
    projectId: 'project-1',
    conversationId: 'conversation-1',
    activeTurn: { payload: coordinationTurn, changedFileReporting: { isRepairing: false } },
  } as unknown as Run);
  const controller = new SubmissionToolsHttpController(
    registry,
    runRegistry,
    createTestMessagePoster(),
    logger,
  );
  let body: unknown;
  const response = {
    status() {
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as unknown as Response;

  await controller.handle(
    {
      params: { token },
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: tool.name, arguments: args },
      },
    } as unknown as Request,
    response,
  );

  return body;
};

const coordinationTurn = {
  monitorId: MONITOR_ID,
  cause: 'CONTINUE',
  correlationId: 'settled-turn-1',
  coordinatorAttemptId: 'attempt-1',
};

const callTool = (
  tool: TaskMonitorEventTool,
  args: Record<string, unknown>,
  payload: Record<string, unknown> = coordinationTurn,
) =>
  tool.execute({
    runId: 'coordinator-run-1',
    args,
    run: { activeTurn: { payload } } as never,
  });

describe('monitor_event', () => {
  it('lists what the monitor accepts now, with the user-only controls not sendable', async () => {
    const { tool, decisionStore } = await startedMonitor();
    decisionStore.bind('coordinator-run-1', 'settled-turn-1', 'attempt-1');

    const result = await callTool(tool, { operation: 'LIST' });
    const listed = JSON.parse(String(result.content[0]?.['text'])) as {
      state: string[];
      events: { event: string; actor: string; sendable: boolean }[];
    };

    expect(listed.state).toContain('RUNNING.work.LOADING_MONITOR');
    expect(listed.events).toEqual(
      expect.arrayContaining([
        { event: 'STOP', actor: 'user', sendable: false },
        { event: 'PAUSE', actor: 'user', sendable: false },
      ]),
    );
    expect(listed.events.some(({ sendable }) => sendable)).toBe(false);
  });

  it('rejects an event the machine does not accept now, with the legal set and a logged cause', async () => {
    const { tool, decisionStore, logger, store } = await startedMonitor();
    decisionStore.bind('coordinator-run-1', 'settled-turn-1', 'attempt-1');
    const before = await store.findByInstanceId(MONITOR_ID);

    const sent = callTool(tool, {
      operation: 'SEND',
      event: { action: 'WAIT', rationale: 'Nothing to decide yet.' },
    });

    await expect(sent).rejects.toBeInstanceOf(SubmissionToolCorrectableError);
    await expect(sent).rejects.toMatchObject({
      findings: [
        expect.objectContaining({
          code: 'REQUEST_CLOSED',
          correction: expect.stringContaining('STOP (user)'),
        }),
      ],
    });
    expect(logger.warn).toHaveBeenCalledWith(
      'task_monitor.monitor_event.rejected',
      expect.objectContaining({ code: 'REQUEST_CLOSED', action: 'WAIT' }),
    );
    const after = await store.findByInstanceId(MONITOR_ID);
    expect(after?.snapshot.revision).toBe(before?.snapshot.revision);
  });

  it('rejects a decision from an attempt that a newer one has replaced', async () => {
    const { tool, decisionStore, logger } = await startedMonitor();
    decisionStore.bind('coordinator-run-1', 'settled-turn-1', 'attempt-2');

    await expect(
      callTool(tool, { operation: 'SEND', event: { action: 'WAIT', rationale: 'Stale.' } }),
    ).rejects.toMatchObject({
      findings: [expect.objectContaining({ code: 'NO_PENDING_COORDINATION' })],
    });
    expect(logger.warn).toHaveBeenCalledWith(
      'task_monitor.monitor_event.rejected',
      expect.objectContaining({ code: 'NO_PENDING_COORDINATION' }),
    );
  });

  it('rejects a permission ruling during a coordination turn', async () => {
    const { tool, decisionStore } = await startedMonitor();
    decisionStore.bind('coordinator-run-1', 'settled-turn-1', 'attempt-1');

    await expect(
      callTool(tool, {
        operation: 'SEND',
        event: { action: 'APPROVE_PERMISSION', rationale: 'Not a permission turn.' },
      }),
    ).rejects.toMatchObject({
      findings: [expect.objectContaining({ code: 'WRONG_DECISION_KIND' })],
    });
  });

  it('reports only the named decision’s problems, logged against the monitor and attempt', async () => {
    const { tool, decisionStore, logger } = await startedMonitor();
    decisionStore.bind('coordinator-run-1', 'settled-turn-1', 'attempt-1');

    const body = await callEndpoint(tool, logger, {
      operation: 'SEND',
      event: { action: 'REQUEST_CHANGES', rationale: 'The tests are missing.' },
    });

    const { findings } = (
      body as { result: { structuredContent: { findings: { field: string; code: string }[] } } }
    ).result.structuredContent;
    expect(findings.map(({ field, code }) => `${field} ${code}`)).toEqual([
      '/event/guidance required',
      'event EVENT_INVALID',
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      'task_monitor.monitor_event.rejected',
      expect.objectContaining({
        taskMonitorId: MONITOR_ID,
        coordinatorAttemptId: 'attempt-1',
        code: 'EVENT_INVALID',
        action: 'REQUEST_CHANGES',
        issues: ["/event/guidance must have required property 'guidance'"],
      }),
    );
  });

  it('lets a turn end once its permission request changes between listing and sending', async () => {
    const { tool, decisionStore, store } = await startedMonitor();
    const handler = new TaskMonitorHandler(tool, decisionStore);
    const prepared = { ...permissionTurn, _coordinatorRunId: 'coordinator-run-1' };
    const completion = { type: 'assistant_complete', summary: 'Done.' } as never;
    const sendableNow = async () => {
      const result = await callTool(tool, { operation: 'LIST' }, permissionTurn);
      const listed = JSON.parse(String(result.content[0]?.['text'])) as {
        events: { event: string; sendable: boolean }[];
      };
      return listed.events.filter(({ sendable }) => sendable).map(({ event }) => event);
    };
    decisionStore.bind('coordinator-run-1', 'intervention-1', 'attempt-1');
    await holdPermissionRequest(store, 'fingerprint-1');

    expect(await sendableNow()).toContain('APPROVE_PERMISSION');
    expect(handler.validateCompletion(completion, prepared)).toMatchObject({ ok: false });

    await holdPermissionRequest(store, 'fingerprint-2');

    await expect(
      callTool(
        tool,
        { operation: 'SEND', event: { action: 'APPROVE_PERMISSION', rationale: 'Run tests.' } },
        permissionTurn,
      ),
    ).rejects.toMatchObject({ findings: [expect.objectContaining({ code: 'REQUEST_CLOSED' })] });
    expect(await sendableNow()).toEqual([]);
    expect(handler.validateCompletion(completion, prepared)).toEqual({ ok: true });
  });

  it('never writes to the machine from a conversation turn', async () => {
    const { tool, store } = await startedMonitor();
    const before = await store.findByInstanceId(MONITOR_ID);

    await expect(
      callTool(
        tool,
        { operation: 'SEND', event: { action: 'HALT', rationale: 'x', failureContext: 'y' } },
        {
          promptType: 'task_monitor',
          mode: 'CONVERSATION',
          taskMonitorId: MONITOR_ID,
          conversationId: 'conversation-1',
          sourceMessageId: 'message-1',
          userMessage: 'How is it going?',
        },
      ),
    ).rejects.toMatchObject({
      findings: [expect.objectContaining({ code: 'NO_PENDING_COORDINATION' })],
    });
    expect((await store.findByInstanceId(MONITOR_ID))?.snapshot.revision).toBe(
      before?.snapshot.revision,
    );
  });

  it('saves several follow-ups without deciding, and names each once in the activity', async () => {
    const { tool, decisionStore, store } = await startedMonitor();
    await awaitAgentDecision(store);
    decisionStore.bind('coordinator-run-1', 'settled-turn-1', 'attempt-1');
    const saved = new Map<string, unknown>();
    const createOutOfBand = vi.fn().mockResolvedValue('message-1');
    tool.bindFollowUps({
      monitors: {
        recordFollowUp: vi.fn(async (_monitor, followUp) => {
          const record = saved.get(followUp.id) ?? { ...followUp, state: 'OPEN' };
          saved.set(followUp.id, record);
          return record as never;
        }),
        updateFollowUp: vi.fn(),
        readMonitor: vi.fn(),
      },
      messagePoster: { createOutOfBand },
      readReview: vi.fn(),
    });
    const turn = {
      ...coordinationTurn,
      _canonicalEvidence: {
        monitor: { id: MONITOR_ID },
        selectedTask: { id: '60000000-0000-4000-8000-000000000006' },
        selectedSession: null,
        releasedTurn: null,
      },
    };
    const followUp = (key: string, summary: string) => ({
      operation: 'SEND',
      event: {
        action: 'RECORD_FOLLOW_UP',
        kind: 'CHECK_TO_RUN',
        key,
        summary,
        whyNotBlocking: 'The run has no database.',
        settledBy: 'Run it against a database.',
        evidence: 'The check was reported as not run.',
      },
    });
    const send = (args: Record<string, unknown>) =>
      tool.execute({
        runId: 'coordinator-run-1',
        args,
        run: {
          activeTurn: { payload: turn },
          organizationId: 'organization-1',
          projectId: '30000000-0000-4000-8000-000000000003',
          conversationId: 'conversation-1',
        } as never,
      });
    const before = await store.findByInstanceId(MONITOR_ID);

    await send(followUp('migration', 'Verify the migration'));
    await send(followUp('browser', 'Browser check'));
    await send(followUp('migration', 'Run the migration check'));

    expect(saved.size).toBe(2);
    const messageKeys = createOutOfBand.mock.calls.map(([message]) => message.dto.idempotencyKey);
    expect(new Set(messageKeys).size).toBe(2);
    expect((await store.findByInstanceId(MONITOR_ID))?.snapshot.revision).toBe(
      before?.snapshot.revision,
    );
    const listed = await callTool(tool, { operation: 'LIST' }, turn);
    expect(String(listed.content[0]?.['text'])).toContain('ACCEPT_TASK');
    expect(String(listed.content[0]?.['text'])).not.toContain('MARK_NODE_FAILED');
  });

  const ORGANIZATION_ID = '20000000-0000-4000-8000-000000000002';
  const PROJECT_ID = '30000000-0000-4000-8000-000000000003';
  const TASK_ID = '60000000-0000-4000-8000-000000000006';
  const SESSION_ID = '70000000-0000-4000-8000-000000000007';
  const REVIEW_ID = '80000000-0000-4000-8000-000000000008';
  const reportDto = (id: string, reportType: string, payload: Record<string, unknown>) => ({
    id,
    reportType,
    createdAt: '2026-12-05T00:00:00.000Z',
    sourceExecutionId: SESSION_ID,
    payload: { reportType, summary: 'Evidence', ...payload },
  });
  const reviewWithCheck = reportDto(REVIEW_ID, 'REVIEW', {
    checksLeftForUser: [{ key: 'migration', check: 'Migration test', settledBy: 'Run it.' }],
  });

  /**
   * A coordinator turn prepared from a session whose Report list is full before its released
   * Review, with the Review readable only by ID.
   */
  const preparedReviewTurn = async (
    readById: () => globalThis.Response,
    saved: readonly TaskMonitorFollowUp[] = [],
  ) => {
    const monitor = await startedMonitor();
    await awaitAgentDecision(monitor.store);
    const workItem = (id: string, type: string, sections: unknown[]) => ({
      data: {
        id,
        name: 'Item',
        type,
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        status: 'ACTIVE',
        source: 'user',
        sections,
      },
    });
    const followUps: TaskMonitorFollowUp[] = [...saved];
    const definition = {
      kind: 'task',
      cursor: 0,
      launchPolicy: { terminalSupervision: { mode: 'REQUIRE_REVIEW' } },
      executionPlan: [
        {
          taskId: TASK_ID,
          dependsOnTaskIds: [],
          launchConfiguration: {
            method: 'quick',
            provider: 'codex',
            model: 'gpt-5',
            reasoningEffort: 'high',
          },
          agentSessionId: SESSION_ID,
        },
      ],
    };
    // The oldest 100 Reports of the session, none of them the released Review.
    const earlierReports = Array.from({ length: 100 }, (_, index) =>
      reportDto(
        `90000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        'SESSION_SUMMARY',
        {},
      ),
    );
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const { pathname } = new URL(String(input as string));
      const json = (body: unknown) => globalThis.Response.json(body);
      if (pathname.endsWith(`/work-items/${MONITOR_ID}`)) {
        return json(
          workItem(MONITOR_ID, 'TASK_MONITOR', [
            { key: 'executionDefinition', materializedMarkdown: JSON.stringify(definition) },
          ]),
        );
      }
      if (pathname.endsWith('/work-item-types/TASK_MONITOR')) {
        return json(taskMonitorTypeBody(PROJECT_ID, mixedMonitorKinds()));
      }
      if (pathname.endsWith('/work-item-types/STANDARD')) {
        return json({
          data: {
            definition: { statuses: [{ name: 'COMPLETED', meaning: { kind: 'COMPLETED' } }] },
          },
        });
      }
      if (pathname.endsWith(`/work-items/${TASK_ID}`)) {
        return json(
          workItem(TASK_ID, 'STANDARD', [{ key: 'description', materializedMarkdown: 'Do it.' }]),
        );
      }
      if (pathname.endsWith('/context')) {
        return json({
          data: {
            entityId: TASK_ID,
            entityType: 'TASK',
            displayName: 'Item',
            createdAt: '2026-12-05T00:00:00.000Z',
            relatedEntities: [],
            featureHierarchy: [],
          },
        });
      }
      if (pathname.endsWith(`/agent-sessions/${SESSION_ID}`)) {
        return json({
          data: {
            id: SESSION_ID,
            organizationId: ORGANIZATION_ID,
            projectId: PROJECT_ID,
            status: 'IN_PROGRESS',
            conversationId: 'a0000000-0000-4000-8000-00000000000a',
            serviceIds: ['service-1'],
            launchServiceId: 'service-1',
          },
        });
      }
      if (pathname.endsWith('/reports')) {
        return json({ data: earlierReports });
      }
      if (pathname.endsWith(`/reports/${REVIEW_ID}`)) {
        return readById();
      }
      return new globalThis.Response('not found', { status: 404 });
    });
    const deps = createPromptTypeHandlerTestDeps({
      apiBaseUrl: 'https://api.test/v1',
      fetchImpl,
    });
    const recordFollowUp = vi.fn(
      async (_monitor: unknown, followUp: TaskMonitorFollowUpRecording) => {
        const record: TaskMonitorFollowUp = {
          ...followUp,
          state: 'OPEN',
          recordedAt: '2026-12-05T00:00:00.000Z',
        };
        followUps.push(record);
        return record;
      },
    );
    // Stands in for the runtime's own rules, which its tests cover against the API.
    const updateFollowUp = vi.fn(
      async (
        _monitor: unknown,
        followUpId: string,
        update: TaskMonitorFollowUpUpdate,
      ): Promise<TaskMonitorFollowUpUpdateResult> => {
        const index = followUps.findIndex(({ id }) => id === followUpId);
        const current = followUps[index];
        if (!current || current.state !== 'OPEN' || current.proposalId) {
          return { status: 'refused', reason: `follow-up "${followUpId}" cannot be updated` };
        }
        if (current.updateIds?.includes(update.updateId)) {
          return { status: 'unchanged', followUp: current };
        }
        const updated: TaskMonitorFollowUp = {
          ...current,
          summary: update.summary ?? current.summary,
          whyNotBlocking: update.whyNotBlocking ?? current.whyNotBlocking,
          settledBy: update.settledBy ?? current.settledBy,
          addedEvidence: [...(current.addedEvidence ?? []), update.evidence],
          updateIds: [...(current.updateIds ?? []), update.updateId],
          updatedAt: '2026-12-05T01:00:00.000Z',
        };
        followUps[index] = updated;
        return { status: 'updated', followUp: updated };
      },
    );
    const createOutOfBand = vi.fn().mockResolvedValue('message-1');
    monitor.tool.bindFollowUps({
      monitors: {
        recordFollowUp,
        updateFollowUp,
        readMonitor: vi.fn(async () => ({ definition: { followUps } }) as never),
      },
      messagePoster: { createOutOfBand },
      readReview: (input) => loadTaskMonitorReviewReport(deps, { ...input, accessToken: 'token' }),
    });
    const run = {
      agentic_session_id: 'coordinator-run-1',
      conversationId: 'conversation-1',
      contextMetadata: { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID },
    };
    const prepared = await new TaskMonitorHandler(monitor.tool, monitor.decisionStore).prepare(
      run as never,
      {
        ...coordinationTurn,
        settledTurn: {
          turnId: 'settled-turn-1',
          promptType: 'code_review',
          terminalOutcome: 'COMPLETED',
          completedAssistantMessage: null,
          reports: [{ reportId: REVIEW_ID, reportType: 'REVIEW' }],
        },
      } as never,
      deps,
    );
    monitor.decisionStore.bind('coordinator-run-1', 'settled-turn-1', 'attempt-1');
    const send = (event: Record<string, unknown>) =>
      monitor.tool.execute({
        runId: 'coordinator-run-1',
        args: { operation: 'SEND', event },
        run: {
          activeTurn: { payload: prepared.payload },
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          conversationId: 'conversation-1',
        } as never,
      });

    return {
      send,
      payload: prepared.payload,
      followUps,
      recordFollowUp,
      updateFollowUp,
      createOutOfBand,
    };
  };
  const accept = { action: 'ACCEPT_TASK', rationale: 'The work and runnable checks pass.' };

  it('holds acceptance for a check left by a Review beyond the first page of Reports', async () => {
    const { send, payload } = await preparedReviewTurn(() =>
      globalThis.Response.json({ data: reviewWithCheck }),
    );

    // Listed as new without its body; acceptance still reads it from Reports.
    expect(JSON.stringify(payload)).toContain(`"id":"${REVIEW_ID}","reportType":"REVIEW"`);
    expect(JSON.stringify(payload)).not.toContain('checksLeftForUser');
    await expect(send(accept)).rejects.toMatchObject({
      findings: [{ code: 'FOLLOW_UP_MISSING' }],
    });
    await send({
      action: 'RECORD_FOLLOW_UP',
      kind: 'CHECK_TO_RUN',
      key: 'migration',
      summary: 'Run the migration test',
      whyNotBlocking: 'The run has no database.',
      settledBy: 'Run it against a database.',
      evidence: 'The Review left it for the user.',
    });
    const accepted = await send(accept);

    expect(String(accepted.content[0]?.['text'])).toContain('ACCEPT_TASK was accepted');
  });

  describe('a later Task whose Review left a check an earlier follow-up covers', () => {
    const OTHER_TASK_ID = '61000000-0000-4000-8000-000000000061';
    const earlier = (overrides: Partial<TaskMonitorFollowUp> = {}): TaskMonitorFollowUp => ({
      id: `${OTHER_TASK_ID}:CHECK_TO_RUN:database-checks`,
      kind: 'CHECK_TO_RUN',
      summary: 'Run the database checks outside the sandbox',
      whyNotBlocking: 'The sandbox has no database.',
      settledBy: 'One full check run with a database.',
      sourceTaskId: OTHER_TASK_ID,
      evidence: { summary: 'The earlier Task could not reach a database.' },
      state: 'OPEN',
      recordedAt: '2026-12-04T00:00:00.000Z',
      ...overrides,
    });
    const acceptCovered = (followUpId: string) => ({
      ...accept,
      coveredChecks: [{ checkKey: 'migration', followUpId }],
    });

    it.each([
      [
        'the user dismissed',
        earlier({
          state: 'DISMISSED',
          resolvedAt: '2026-12-04T12:00:00.000Z',
          resolvedBy: '90000000-0000-4000-8000-000000000009',
        }),
      ],
      [
        'points at a pending proposal',
        earlier({ proposalId: '91000000-0000-4000-8000-000000000091' }),
      ],
    ])(
      'is accepted against one %s, without recording or changing a follow-up',
      async (_case, saved) => {
        const { send, followUps, recordFollowUp, updateFollowUp } = await preparedReviewTurn(
          () => globalThis.Response.json({ data: reviewWithCheck }),
          [saved],
        );

        const accepted = await send(acceptCovered(saved.id));

        expect(String(accepted.content[0]?.['text'])).toContain('ACCEPT_TASK was accepted');
        expect(recordFollowUp).not.toHaveBeenCalled();
        expect(updateFollowUp).not.toHaveBeenCalled();
        expect(followUps).toEqual([saved]);
      },
    );

    it('needs an open one updated to list this Task first, and names the update in the activity', async () => {
      const saved = earlier();
      const { send, followUps, createOutOfBand } = await preparedReviewTurn(
        () => globalThis.Response.json({ data: reviewWithCheck }),
        [saved],
      );

      await expect(send(acceptCovered(saved.id))).rejects.toMatchObject({
        findings: [{ code: 'FOLLOW_UP_MISSING' }],
      });
      await send({
        action: 'UPDATE_FOLLOW_UP',
        followUpId: saved.id,
        evidence: 'The Review left the migration test for the user.',
      });
      const accepted = await send(acceptCovered(saved.id));

      expect(String(accepted.content[0]?.['text'])).toContain('ACCEPT_TASK was accepted');
      expect(followUps).toEqual([
        expect.objectContaining({
          id: saved.id,
          kind: saved.kind,
          evidence: saved.evidence,
          addedEvidence: [
            expect.objectContaining({
              sourceTaskId: TASK_ID,
              summary: 'The Review left the migration test for the user.',
              agentSessionId: SESSION_ID,
            }),
          ],
        }),
      ]);
      expect(createOutOfBand).toHaveBeenCalledWith(
        expect.objectContaining({
          dto: expect.objectContaining({
            data: expect.objectContaining({
              outcome: 'FOLLOW_UP_UPDATED',
              followUpId: saved.id,
              sourceTaskId: TASK_ID,
            }),
          }),
        }),
      );
    });

    it('posts one activity entry per update, and none when either is replayed', async () => {
      const saved = earlier();
      const { send, followUps, createOutOfBand } = await preparedReviewTurn(
        () => globalThis.Response.json({ data: reviewWithCheck }),
        [saved],
      );
      // Like the platform: a repeat with the same key and data is dropped, different data refused.
      const entries = new Map<string, unknown>();
      const refusedReposts: string[] = [];
      createOutOfBand.mockImplementation(async ({ dto }: { dto: Record<string, unknown> }) => {
        const key = String(dto['idempotencyKey']);
        if (entries.has(key) && !isDeepStrictEqual(entries.get(key), dto['data'])) {
          refusedReposts.push(key);
          throw new Error('Idempotency key reused with different data.');
        }
        entries.set(key, dto['data']);
        return 'message-1';
      });
      const evidence = 'The Review left the migration test for the user.';
      const updateA = { action: 'UPDATE_FOLLOW_UP', followUpId: saved.id, evidence };
      const updateB = { ...updateA, settledBy: 'One check run against a real database.' };

      await send(updateA);
      await send(updateB);
      await send(updateA);
      await send(updateB);

      expect(followUps[0]).toMatchObject({ settledBy: updateB.settledBy });
      expect(followUps[0]?.updateIds).toHaveLength(2);
      expect([...entries.values()]).toEqual([
        expect.objectContaining({ outcome: 'FOLLOW_UP_UPDATED', settledBy: saved.settledBy }),
        expect.objectContaining({ outcome: 'FOLLOW_UP_UPDATED', settledBy: updateB.settledBy }),
      ]);
      expect(refusedReposts).toEqual([]);
    });

    it('refuses to update one the user resolved, leaving the decision open', async () => {
      const saved = earlier({
        state: 'DONE',
        resolvedAt: '2026-12-04T12:00:00.000Z',
        resolvedBy: '90000000-0000-4000-8000-000000000009',
      });
      const { send, followUps } = await preparedReviewTurn(
        () => globalThis.Response.json({ data: reviewWithCheck }),
        [saved],
      );

      await expect(
        send({ action: 'UPDATE_FOLLOW_UP', followUpId: saved.id, evidence: 'Seen again.' }),
      ).rejects.toMatchObject({ findings: [{ code: 'FOLLOW_UP_NOT_UPDATABLE' }] });
      expect(followUps).toEqual([saved]);
      const accepted = await send(acceptCovered(saved.id));
      expect(String(accepted.content[0]?.['text'])).toContain('ACCEPT_TASK was accepted');
    });

    it('still holds acceptance for a check no follow-up covers', async () => {
      const { send } = await preparedReviewTurn(
        () => globalThis.Response.json({ data: reviewWithCheck }),
        [earlier()],
      );

      await expect(send(accept)).rejects.toMatchObject({
        findings: [{ code: 'FOLLOW_UP_MISSING' }],
      });
    });
  });

  it.each([
    ['the read fails', () => new globalThis.Response('unavailable', { status: 503 })],
    [
      'the payload is unreadable',
      () =>
        globalThis.Response.json({
          data: reportDto(REVIEW_ID, 'REVIEW', { checksLeftForUser: 'migration' }),
        }),
    ],
  ])('rejects acceptance, leaving the decision open, when %s', async (_case, readById) => {
    const { send } = await preparedReviewTurn(readById);

    // Twice: a rejection records no decision, so the next send is judged the same way.
    for (const attempt of [accept, accept]) {
      await expect(send(attempt)).rejects.toMatchObject({
        findings: [{ code: 'REVIEW_UNREADABLE' }],
      });
    }
  });

  it('posts the activity entry a restart lost between saving a follow-up and posting it', async () => {
    const followUps: unknown[] = [];
    const recorder = await startedMonitor();
    await awaitAgentDecision(recorder.store);
    recorder.decisionStore.bind('coordinator-run-1', 'settled-turn-1', 'attempt-1');
    const lostPost = vi.fn().mockRejectedValue(new Error('The CLI stopped before posting.'));
    recorder.tool.bindFollowUps({
      monitors: {
        recordFollowUp: vi.fn(async (_monitor, followUp) => {
          const record = {
            ...followUp,
            state: 'OPEN' as const,
            recordedAt: '2026-12-05T00:00:00.000Z',
          };
          followUps.push(record);
          return record;
        }),
        updateFollowUp: vi.fn(),
        readMonitor: vi.fn(),
      },
      messagePoster: { createOutOfBand: lostPost },
      readReview: vi.fn(),
    });
    const organizationId = '20000000-0000-4000-8000-000000000002';
    const projectId = '30000000-0000-4000-8000-000000000003';
    const taskId = '60000000-0000-4000-8000-000000000006';
    await recorder.tool.execute({
      runId: 'coordinator-run-1',
      args: {
        operation: 'SEND',
        event: {
          action: 'RECORD_FOLLOW_UP',
          kind: 'CHECK_TO_RUN',
          key: 'migration',
          summary: 'Run the migration test',
          whyNotBlocking: 'The run has no database.',
          settledBy: 'Run it against a database.',
          evidence: 'The check was reported as not run.',
        },
      },
      run: {
        activeTurn: {
          payload: {
            ...coordinationTurn,
            _canonicalEvidence: {
              monitor: { id: MONITOR_ID },
              selectedTask: { id: taskId },
              selectedSession: null,
              releasedTurn: null,
            },
          },
        },
        organizationId,
        projectId,
        conversationId: 'conversation-1',
      } as never,
    });

    const restarted = await startedMonitor();
    const createOutOfBand = vi.fn().mockResolvedValue('message-1');
    restarted.tool.bindFollowUps({
      monitors: { recordFollowUp: vi.fn(), updateFollowUp: vi.fn(), readMonitor: vi.fn() },
      messagePoster: { createOutOfBand },
      readReview: vi.fn(),
    });
    const definition = {
      kind: 'task',
      cursor: 0,
      launchPolicy: { terminalSupervision: { mode: 'AGENT_DECIDES' } },
      executionPlan: [
        {
          taskId,
          dependsOnTaskIds: [],
          launchConfiguration: {
            method: 'quick',
            provider: 'codex',
            model: 'gpt-5',
            reasoningEffort: 'high',
          },
          agentSessionId: null,
        },
      ],
      followUps,
    };
    // Only the monitor can be read: the entry is posted before the rest of the evidence is built.
    const fetchImpl = vi.fn<typeof fetch>(async (input) =>
      String(input as string).endsWith(`/work-items/${MONITOR_ID}`)
        ? globalThis.Response.json({
            data: {
              id: MONITOR_ID,
              name: 'Monitor',
              type: 'TASK_MONITOR',
              organizationId,
              projectId,
              status: 'ACTIVE',
              source: 'user',
              sections: [
                { key: 'executionDefinition', materializedMarkdown: JSON.stringify(definition) },
              ],
            },
          })
        : new globalThis.Response(null, { status: 503 }),
    );
    const handler = new TaskMonitorHandler(restarted.tool, restarted.decisionStore);

    await expect(
      handler.prepare(
        {
          agentic_session_id: 'coordinator-run-2',
          conversationId: 'conversation-1',
          contextMetadata: { organizationId, projectId },
        } as never,
        { monitorId: MONITOR_ID, cause: 'START', correlationId: 'start-1' } as never,
        createPromptTypeHandlerTestDeps({ apiBaseUrl: 'https://api.test/v1', fetchImpl }),
      ),
    ).rejects.toThrow();

    expect(createOutOfBand).toHaveBeenCalledTimes(1);
    expect(createOutOfBand.mock.calls[0]).toEqual(lostPost.mock.calls[0]);
  });
});
