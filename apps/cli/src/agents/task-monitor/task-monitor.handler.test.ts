import { asMessageId } from '../../test-utils/contract-ids';
import { describe, expect, it, vi } from 'vitest';
import type { AssistantCompleteEvent } from '../../run/types';
import type { AgenticSession } from '../../session/types';
import { NOOP_LOGGER, type ServerLogger } from '../../server/logger';
import type { TaskMonitorPromptPayload } from '@hey-hey/contracts/agent-bridge';
import { TaskMonitorLifecycleCause } from '@hey-hey/contracts/agent-bridge';
import type { OnCompleteDeps } from '../prompt-type-handler';
import {
  createOnCompleteTestDeps,
  createPromptTypeHandlerTestDeps,
} from '../prompt-type-handler.test-support';
import { TaskMonitorDecisionStore } from './task-monitor-decision-store';
import { TaskMonitorManagedTurnRuntime } from '../../server/task-monitor-managed-turn-runtime';
import { TaskMonitorHandler } from './task-monitor.handler';
import { TaskMonitorEventTool } from './monitor-event-tool';

vi.mock('./task-monitor-evidence', () => ({
  loadTaskMonitorCanonicalEvidence: vi.fn(async () => ({
    monitor: {
      id: 'monitor-1',
      status: 'ACTIVE',
      executionStatus: 'RUNNING',
      cursor: 0,
      reviewMode: 'AGENT_DECIDES',
      launch: {
        method: 'quick',
        provider: 'codex',
        model: 'gpt-5',
        reasoningEffort: 'high',
      },
    },
    planGuidance: null,
    selectedTask: {
      executionIndex: 0,
      id: 'task-1',
      title: 'Selected Task',
      type: 'STANDARD',
      status: 'ACTIVE',
      sections: [],
      featureHierarchy: [],
      contracts: [],
    },
    remainingWork: [],
    selectedSession: null,
    releasedTurn: null,
    reports: [],
  })),
}));

const createDecisionStore = () =>
  new TaskMonitorDecisionStore(NOOP_LOGGER, new TaskMonitorManagedTurnRuntime(NOOP_LOGGER));

const makeEvent = (summary: string): AssistantCompleteEvent => ({
  kind: 'assistant_complete',
  runId: 'run-1',
  source: 'provider',
  eventType: 'assistant_complete',
  timestamp: '2026-07-23T00:00:00.000Z',
  sessionId: 'provider-session-1',
  agentId: 'task-monitor-coordinator',
  payload: {},
  summary,
});

const makeLogger = (): ServerLogger =>
  ({
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(),
  }) as unknown as ServerLogger;

const makeDeps = (): OnCompleteDeps =>
  createOnCompleteTestDeps({
    fetchImpl: vi.fn() as unknown as typeof fetch,
    apiBaseUrl: 'http://localhost:3000',
    logger: makeLogger(),
  });

const context = {
  runId: 'run-1',
  organizationId: 'org-1',
  projectId: 'project-1',
  conversationId: 'conversation-1',
  messageId: 'message-1',
  stamp: null,
};

const makeRun = (): AgenticSession => ({
  agentic_session_id: 'run-1',
  entity: null,
  services: [],
  provider: 'codex',
  provider_session_id: 'provider-session-1',
  provider_conversation_id: null,
  status: 'idle',
  conversationId: 'conversation-1',
  createdAt: '2026-07-23T00:00:00.000Z',
  updatedAt: '2026-07-23T00:00:00.000Z',
  events: [],
  contextMetadata: {
    capturedAt: '2026-07-23T00:00:00.000Z',
    organizationId: 'org-1',
    projectId: 'project-1',
    agentSessionId: 'agent-session-1',
    userComments: [],
    fileReferences: { resolved: [], unresolved: [] },
  },
});

const settledTurn = {
  turnId: 'settled-turn-1',
  promptType: 'coding_freeform',
  terminalOutcome: 'COMPLETED' as const,
  completedAssistantMessage: null,
  reports: [],
};

const createHandler = (decisionStore = createDecisionStore()) =>
  new TaskMonitorHandler(new TaskMonitorEventTool(decisionStore), decisionStore);

const taskMonitorHandler = createHandler();

describe('TaskMonitorHandler', () => {
  const conversationPayload = {
    promptType: 'task_monitor' as const,
    mode: 'CONVERSATION' as const,
    taskMonitorId: 'monitor-1',
    conversationId: 'conversation-1',
    sourceMessageId: 'user-message-1',
    userMessage: 'What is the current progress?',
  };

  it('returns ordinary prose for canonical conversation input without publishing a decision', async () => {
    const event = makeEvent('The selected work is still running and no judgment is needed.');
    expect(taskMonitorHandler.validateCompletion!(event, conversationPayload)).toEqual({
      ok: true,
    });
    expect(taskMonitorHandler.transformCompletionOutput!(event, conversationPayload)).toMatchObject(
      {
        data: { response: event.summary },
      },
    );
    const taskMonitorDecisionStore = createDecisionStore();
    const publish = vi.spyOn(taskMonitorDecisionStore, 'publish');
    await taskMonitorHandler.onComplete!(
      event,
      { ...context, payload: conversationPayload },
      { ...makeDeps(), taskMonitorDecisionStore },
    );
    expect(publish).not.toHaveBeenCalled();
  });
  it('owns its service-scope guidance instead of receiving the generic service-less note', () => {
    expect(taskMonitorHandler.omitServiceContextNote).toBe(true);
  });
  it('keeps provider reasoning continuity while enforcing a read-only session', () => {
    expect(taskMonitorHandler).toMatchObject({
      id: 'task-monitor-coordinator',
      runnerKind: 'provider_session',
      readOnlyFilesystem: true,
      mcpToolUseCase: 'task_monitor',
      builtinTools: [],
    });
    expect(taskMonitorHandler.prepare).toBeTypeOf('function');
  });

  it('accepts resolved judgment with prior settled-Turn evidence and binds Message correlation', async () => {
    const deps = createPromptTypeHandlerTestDeps();
    const payload: TaskMonitorPromptPayload = {
      monitorId: 'monitor-1',
      cause: 'JUDGMENT_RESOLVED',
      correlationId: 'judgment-request-1',
      judgment: {
        requestMessageId: asMessageId('judgment-request-1'),
        label: 'Your judgment',
        conclusion: 'Proceed with the safer behavior.',
      },
      settledTurn,
    };

    await expect(taskMonitorHandler.prepare!(makeRun(), payload, deps)).resolves.toMatchObject({
      payload,
    });
    expect(deps.taskMonitorDecisionStore.bind).toHaveBeenCalledWith('run-1', 'judgment-request-1');
  });

  it('keeps settled-Turn correlation validation for ordinary continuation', async () => {
    const deps = createPromptTypeHandlerTestDeps();
    const payload: TaskMonitorPromptPayload = {
      monitorId: 'monitor-1',
      cause: 'CONTINUE',
      correlationId: 'different-correlation-1',
      settledTurn,
    };

    await expect(taskMonitorHandler.prepare!(makeRun(), payload, deps)).rejects.toThrow(
      'Task Monitor continuation requires matching settled Turn evidence.',
    );
    expect(deps.taskMonitorDecisionStore.bind).not.toHaveBeenCalled();
  });

  it('cannot build a decision prompt before canonical evidence is loaded', () => {
    expect(() =>
      taskMonitorHandler.buildPrompt({
        monitorId: '11111111-1111-4111-8111-111111111111',
        cause: TaskMonitorLifecycleCause.Resume,
        correlationId: '22222222-2222-4222-8222-222222222222',
      }),
    ).toThrow('requires freshly loaded canonical evidence');
  });

  it('mounts the one monitor event tool as its only submission tool', () => {
    expect(taskMonitorHandler.submissionTools.map((tool) => tool.name)).toEqual(['monitor_event']);
  });
});

describe('a coordination turn is decided only by an accepted monitor event', () => {
  const decisionPayload = {
    monitorId: 'monitor-1',
    cause: 'CONTINUE',
    correlationId: 'released-turn',
    coordinatorAttemptId: 'attempt-1',
    _coordinatorRunId: 'run-1',
  };
  const finalMessage = makeEvent(
    JSON.stringify({ action: 'ACCEPT_TASK', rationale: 'Printed, not sent.' }),
  );

  it('asks the agent to send its decision when the turn ends without an accepted event', () => {
    const decisionStore = createDecisionStore();
    const handler = createHandler(decisionStore);
    decisionStore.bind('run-1', 'released-turn', 'attempt-1');

    expect(handler.validateCompletion(finalMessage, decisionPayload)).toMatchObject({
      ok: false,
      error: { code: 'NO_MONITOR_EVENT' },
    });
    expect(handler.transformCompletionOutput(finalMessage, decisionPayload)).toBeNull();
  });

  it('completes the turn once the tool handed over an accepted decision', () => {
    const decisionStore = createDecisionStore();
    const handler = createHandler(decisionStore);
    decisionStore.bind('run-1', 'released-turn', 'attempt-1');
    decisionStore.publish(
      'run-1',
      { status: 'DECISION', decision: { action: 'WAIT', rationale: 'Waiting on the user.' } },
      'attempt-1',
    );

    expect(handler.validateCompletion(finalMessage, decisionPayload)).toEqual({ ok: true });
    expect(handler.transformCompletionOutput(finalMessage, decisionPayload)).toMatchObject({
      data: { type: 'AGENT' },
    });
  });

  it('does not ask a replaced attempt to correct itself', () => {
    const decisionStore = createDecisionStore();
    const handler = createHandler(decisionStore);
    decisionStore.bind('run-1', 'released-turn', 'attempt-2');

    expect(handler.validateCompletion(finalMessage, decisionPayload)).toEqual({ ok: true });
  });
});

it('records the rejection cause before resolving the attempt and ignores stale completion receipts', async () => {
  const taskMonitorDecisionStore = createDecisionStore();
  const handler = createHandler(taskMonitorDecisionStore);
  const deps = { ...makeDeps(), taskMonitorDecisionStore };
  const persist = vi
    .spyOn(deps.runStore, 'updateRunSessionContext')
    .mockImplementation(async () => makeRun());
  const publish = vi.spyOn(taskMonitorDecisionStore, 'publish');
  taskMonitorDecisionStore.bind('run-1', 'released-turn', 'attempt-1');
  const ctx = {
    ...context,
    payload: {
      monitorId: 'monitor-1',
      cause: 'CONTINUE',
      correlationId: 'released-turn',
      coordinatorAttemptId: 'attempt-1',
    },
  };
  await handler.onInvalidCompletion(makeEvent('I think we should wait.'), ctx, deps, {
    code: 'NO_MONITOR_EVENT',
    message: 'No decision was accepted.',
    issues: ['/event no decision was accepted through monitor_event'],
  });
  expect(persist).toHaveBeenCalledWith('run-1', {
    taskMonitorCoordinatorReceipt: {
      attemptId: 'attempt-1',
      failure: {
        code: 'NO_MONITOR_EVENT',
        message: 'No decision was accepted.',
        issues: ['/event no decision was accepted through monitor_event'],
      },
      finalMessage: 'I think we should wait.',
    },
  });
  expect(persist.mock.invocationCallOrder[0]!).toBeLessThan(publish.mock.invocationCallOrder[0]!);
  await expect(taskMonitorDecisionStore.wait('run-1')).resolves.toMatchObject({
    status: 'INVALID',
    failure: { code: 'NO_MONITOR_EVENT' },
  });
  taskMonitorDecisionStore.bind('run-1', 'released-turn', 'attempt-2');
  await handler.onInvalidCompletion(makeEvent('stale'), ctx, deps, {
    code: 'NO_MONITOR_EVENT',
    message: 'Stale.',
  });
  expect(persist).toHaveBeenCalledTimes(1);
});
