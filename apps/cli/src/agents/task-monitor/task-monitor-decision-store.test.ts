import { describe, expect, it } from 'vitest';
import { NOOP_LOGGER } from '../../server/logger';
import { TaskMonitorManagedTurnRuntime } from '../../server/task-monitor-managed-turn-runtime';
import {
  TaskMonitorDecisionStore,
  describeSettledWithoutDecision,
} from './task-monitor-decision-store';

const createStore = () => {
  const managedTurns = new TaskMonitorManagedTurnRuntime(NOOP_LOGGER);
  return { managedTurns, store: new TaskMonitorDecisionStore(NOOP_LOGGER, managedTurns) };
};

const settle = (
  managedTurns: TaskMonitorManagedTurnRuntime,
  terminalOutcome: 'COMPLETED' | 'FAILED' | 'ABORTED',
) =>
  managedTurns.publishSettledTurn({
    agentSessionId: 'coordinator-run',
    turnId: 'coordinator-turn',
    promptType: 'task_monitor',
    terminalOutcome,
    completedAssistantMessageId: terminalOutcome === 'COMPLETED' ? 'assistant-message' : null,
    reports: [],
    settledAt: '2026-08-04T00:00:00.000Z',
  });

describe('Task Monitor decision store', () => {
  it('settles from the current Turn even after the machine accepts a decision', async () => {
    const { store, managedTurns } = createStore();
    store.bind('coordinator-run', 'released-turn', 'attempt-1');
    store.bindTurn('coordinator-run', 'attempt-1', 'coordinator-turn');
    let resolved = false;
    const waiting = store.wait('coordinator-run').then((result) => {
      resolved = true;
      return result;
    });

    store.markAccepted('coordinator-run', 'attempt-1');
    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(store.hasAccepted('coordinator-run', 'attempt-1')).toBe(true);

    await settle(managedTurns, 'COMPLETED');
    await expect(waiting).resolves.toEqual({
      status: 'TURN_SETTLED',
      terminalOutcome: 'COMPLETED',
    });
  });

  it('publishes malformed coordinator output as a bounded invalid result', async () => {
    const { store } = createStore();
    store.publish('coordinator-run', { status: 'INVALID', reason: 'INVALID_JSON' });

    await expect(store.wait('coordinator-run')).resolves.toEqual({
      status: 'INVALID',
      reason: 'INVALID_JSON',
    });
  });

  it.each(['COMPLETED', 'FAILED', 'ABORTED'] as const)(
    'resolves a decisionless %s coordinator Turn from canonical settlement',
    async (terminalOutcome) => {
      const { managedTurns, store } = createStore();
      const waiting = store.wait('coordinator-run');

      settle(managedTurns, terminalOutcome);

      await expect(waiting).resolves.toEqual({ status: 'TURN_SETTLED', terminalOutcome });
    },
  );

  it('states the failed coordinator Turn cause in the stop reason', async () => {
    const { managedTurns, store } = createStore();
    const waiting = store.wait('coordinator-run');
    const cause =
      'Prompt exceeds durable limit: prompt is 262532 bytes; durable limit is 262144 bytes.';

    await managedTurns.publishSettledTurn({
      agentSessionId: 'coordinator-run',
      turnId: 'coordinator-turn',
      promptType: 'task_monitor',
      terminalOutcome: 'FAILED',
      completedAssistantMessageId: null,
      reports: [],
      settledAt: '2026-08-04T00:00:00.000Z',
      failureReason: cause,
    });
    const result = await waiting;

    expect(result).toEqual({
      status: 'TURN_SETTLED',
      terminalOutcome: 'FAILED',
      failureReason: cause,
    });
    if (result.status !== 'TURN_SETTLED') throw new Error('Expected a settled Turn.');
    expect(describeSettledWithoutDecision('Task Monitor coordinator', result)).toContain(cause);
  });

  it('ignores settlement for an unbound, unwaited session', async () => {
    const { managedTurns, store } = createStore();

    settle(managedTurns, 'FAILED');
    const waiting = store.wait('coordinator-run');
    store.publish('coordinator-run', { status: 'INVALID', reason: 'current input rejected' });
    await expect(waiting).resolves.toEqual({ status: 'INVALID', reason: 'current input rejected' });
  });

  it('keeps a repeated publication idempotent', async () => {
    const { store } = createStore();
    store.publish('coordinator-run', { status: 'INVALID', reason: 'first' });
    store.publish('coordinator-run', { status: 'INVALID', reason: 'second' });

    await expect(store.wait('coordinator-run')).resolves.toEqual({
      status: 'INVALID',
      reason: 'first',
    });
  });

  it('does not replay a prior result when a coordinator Run is reused for a new correlation', async () => {
    const { store } = createStore();
    store.bind('coordinator-run', 'report-1');
    store.publish('coordinator-run', { status: 'INVALID', reason: 'first' });

    store.bind('coordinator-run', 'report-2');
    const waiting = store.wait('coordinator-run');
    store.publish('coordinator-run', {
      status: 'INVALID',
      reason: 'retry result',
    });

    await expect(waiting).resolves.toEqual({
      status: 'INVALID',
      reason: 'retry result',
    });
  });

  it('does not replay a failed attempt when the same run correlation is retried', async () => {
    const { managedTurns, store } = createStore();
    store.bind('coordinator-run', 'report-1');
    settle(managedTurns, 'FAILED');

    await expect(store.wait('coordinator-run')).resolves.toEqual({
      status: 'TURN_SETTLED',
      terminalOutcome: 'FAILED',
    });

    store.bind('coordinator-run', 'report-1');
    store.publish('coordinator-run', {
      status: 'INVALID',
      reason: 'retry result',
    });

    await expect(store.wait('coordinator-run')).resolves.toEqual({
      status: 'INVALID',
      reason: 'retry result',
    });
  });
});

it('ignores a prior coordinator settlement and output while a correction is pending', async () => {
  const { store, managedTurns } = createStore();
  store.bind('coordinator-run', 'released-turn', 'attempt-1');
  store.bindTurn('coordinator-run', 'attempt-1', 'coordinator-turn');
  store.publish(
    'coordinator-run',
    {
      status: 'INVALID',
      reason: 'Bad JSON',
      failure: { code: 'INVALID_JSON', message: 'Bad JSON', issues: [] },
    },
    'attempt-1',
  );
  store.bind('coordinator-run', 'released-turn', 'attempt-2');
  let resolved = false;
  const waiting = store.wait('coordinator-run').then((result) => {
    resolved = true;
    return result;
  });
  await settle(managedTurns, 'COMPLETED');
  store.publish('coordinator-run', { status: 'INVALID', reason: 'Old output' }, 'attempt-1');
  await Promise.resolve();
  expect(resolved).toBe(false);
  store.bindTurn('coordinator-run', 'attempt-2', 'corrected-turn');
  store.publish('coordinator-run', { status: 'INVALID', reason: 'Corrected output' }, 'attempt-2');
  await expect(waiting).resolves.toMatchObject({
    status: 'INVALID',
    reason: 'Corrected output',
  });
});
