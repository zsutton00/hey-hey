import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';

import type { MonitorCommandBody1 as MonitorCommandBody } from '@hey-hey/contracts/agent-bridge';
import type { CliReadProviderUsageResult } from '@hey-hey/contracts/agent-bridge';
import type { WorkItemExecutionStateObservation } from '@hey-hey/contracts/api/models';
import { UsageLimitWaitOwner } from '../agents/task-monitor/usage-limit-wait-owner';
import { TaskMonitorGuidanceEffect } from '../agents/task-monitor/state-machine/task-monitor-guidance-effect';
import { NOOP_LOGGER } from './logger';
import {
  CONVERSATION_ID,
  createFirstLaunchFixture,
  drainDurableTaskMonitorWork,
  firstStartCommand,
  FIRST_START_COMMAND_ID,
  FIRST_TASK_ID,
  MONITOR_ID,
  type FirstLaunchOwners,
} from './task-monitor-first-launch.integration.test-support';
import { TaskMonitorSettlementMachineAdapter } from './task-monitor-settlement-machine-adapter';
import {
  TaskMonitorStatePublication,
  taskMonitorStateProjection,
} from './task-monitor-state-publication';
import type { PlatformWebSocketManager } from './platform-ws';
import type { KeyPairStore } from '../credentials';
import { useTestCapabilityCatalog } from '../test-support/capability-catalog';

const RUN_ID = 'a1000000-0000-4000-8000-000000000001';
const directories: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

useTestCapabilityCatalog();

/** A window's reset is given in ms from when the reading is taken; null means none reported. */
type Window = { usedPercent: number; resetsInMs: number | null } | null;

const toLimitWindow = (window: Window) =>
  window === null
    ? null
    : {
        usedPercent: window.usedPercent,
        resetsAt: window.resetsInMs === null ? null : inMs(window.resetsInMs),
      };

/** A fresh Claude reading, taken when the monitor asks for it. */
const claudeUsage =
  (fiveHour: Window, weekly: Window) => async (): Promise<CliReadProviderUsageResult> => ({
    providers: [
      {
        provider: 'claude',
        status: 'reported',
        observedAt: new Date().toISOString(),
        fiveHour: toLimitWindow(fiveHour),
        weekly: toLimitWindow(weekly),
      },
    ],
  });

const inMs = (ms: number): string => new Date(Date.now() + ms).toISOString();

const command = (cause: 'PAUSE' | 'RESUME' | 'STOP'): MonitorCommandBody => ({
  ...firstStartCommand(),
  commandId: randomUUID(),
  createdAt: new Date().toISOString(),
  expiresAt: inMs(60_000),
  command: { cause },
});

/** A launched monitor watching its first node's session, with the platform boundaries stubbed. */
const waitingMonitor = async (usage: () => Promise<CliReadProviderUsageResult>) => {
  const fixture = await createFirstLaunchFixture();
  const { owners, activeRunAgentSessionId } = fixture;
  directories.push(owners.dataDir);
  vi.spyOn(owners.agentService, 'readProviderUsage').mockImplementation(usage);
  vi.spyOn(owners.infrastructure.runStore, 'lookupByAgentSessionId').mockReturnValue(RUN_ID);

  // The node's session receives the monitor's message through the signed guidance effect.
  const guidance: { url: string; guidance: string; effectId: string }[] = [];
  const delegate = fixture.startRun.getMockImplementation();
  fixture.startRun.mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/guidance-effects')) {
      const body = JSON.parse(String(init?.body)) as {
        guidance: string;
        proof: { effectId: string };
      };
      guidance.push({ url, guidance: body.guidance, effectId: body.proof.effectId });
      return Response.json({ data: { messageId: randomUUID() } });
    }
    return delegate ? delegate(input, init) : Response.json({});
  });

  const settlement = new TaskMonitorSettlementMachineAdapter(
    {
      readAgentSession: vi.fn().mockResolvedValue({
        autoDecide: false,
        conversationId: CONVERSATION_ID,
        config: {
          type: 'CODING_SESSION',
          version: 'v2',
          model: 'claude-opus-5-6',
          taskMonitorId: MONITOR_ID,
        },
      }),
    } as never,
    owners.infrastructure.runStore,
    owners.machineStore,
    owners.taskMonitorStateMachineInputAdapter,
    NOOP_LOGGER,
    owners.monitorRuntime.taskMonitorMachineOwner.usageLimitWaits,
  );
  const settle = (failureReason?: string) =>
    settlement.invoke(
      {
        kind: 'settled_turn',
        agentSessionId: activeRunAgentSessionId,
        turnId: randomUUID(),
        promptType: 'quick',
        terminalOutcome: failureReason ? 'FAILED' : 'COMPLETED',
        ...(failureReason ? { failureReason } : {}),
        completedAssistantMessageId: null,
        reports: [],
        settledAt: new Date().toISOString(),
      } as never,
      {} as never,
    );

  return { ...fixture, guidance, settle };
};

const published = async (owners: FirstLaunchOwners, waits = ownerOf(owners)) => {
  const stored = await owners.machineStore.findByInstanceId(MONITOR_ID);
  if (!stored) throw new Error('The monitor was not saved.');
  return taskMonitorStateProjection(stored.snapshot, waits.waitFor(MONITOR_ID));
};

/** The saved waits sit beside the machine store, under the platform's scope directory. */
const waitDirectory = async (owners: FirstLaunchOwners): Promise<string> => {
  const root = path.join(owners.dataDir, 'state-machines');
  const [scope] = (await fs.readdir(root)).filter((name) => name !== 'snapshots.json');
  if (!scope) throw new Error('No platform-scoped machine directory was written.');
  return path.join(root, scope, 'task-monitor-usage-limit-waits');
};

const ownerOf = (owners: FirstLaunchOwners) =>
  owners.monitorRuntime.taskMonitorMachineOwner.usageLimitWaits;

/** A new wait owner over the same saved waits and machine store, as after a CLI restart. */
const restartedOwner = async (owners: FirstLaunchOwners, startRun: unknown) => {
  const owner = new UsageLimitWaitOwner({
    directory: await waitDirectory(owners),
    agentService: owners.agentService,
    authContext: owners.infrastructure.platformAuthContext,
    guidanceEffect: new TaskMonitorGuidanceEffect(
      'http://localhost',
      startRun as typeof fetch,
      owners.infrastructure.keyPairStore,
    ),
    logger: NOOP_LOGGER,
  });
  const connect = () =>
    owner.connect(
      owners.machineRuntime,
      owners.machineStore,
      owners.taskMonitorStateMachineInputAdapter,
    );
  return { owner, connect };
};

const nodeOutcomes = async (owners: FirstLaunchOwners) =>
  (await owners.machineStore.findByInstanceId(MONITOR_ID))?.snapshot.context.executionPlan.map(
    ({ outcome }) => outcome ?? null,
  );

describe('Task Monitor waits out a provider usage limit', () => {
  it('waits for the later reset without failing the node, then continues the same session once', async () => {
    const { owners, guidance, settle, activeRunAgentSessionId } = await waitingMonitor(
      claudeUsage({ usedPercent: 100, resetsInMs: 300 }, { usedPercent: 100, resetsInMs: 600 }),
    );

    await expect(settle('CLAUDE_USAGE_LIMIT')).resolves.toMatchObject({ status: 'HANDLED' });
    await drainDurableTaskMonitorWork(owners.effectRunner);

    expect(await nodeOutcomes(owners)).toEqual([null, null]);
    const waiting = await published(owners);
    expect(waiting.execution).toMatchObject({ control: 'ACTIVE', work: 'OBSERVING_RUN' });
    expect(waiting.failure).toBeUndefined();
    expect(waiting.usageLimitWait).toEqual({
      status: 'WAITING',
      provider: 'claude',
      taskId: FIRST_TASK_ID,
      agentSessionId: activeRunAgentSessionId,
      stoppedAt: expect.any(String),
      continueAt: expect.any(String),
    });
    const usage = await vi.mocked(owners.agentService.readProviderUsage).mock.results[0]?.value;
    expect(waiting.usageLimitWait?.continueAt).toBe(usage?.providers[0]?.weekly?.resetsAt);
    expect(waiting.availableActions.map(({ kind }) => kind).sort()).toEqual([
      'PAUSE',
      'STOP',
      'USAGE_LIMIT_CONTINUATION',
    ]);
    expect(guidance).toEqual([]);

    await vi.waitFor(() => expect(guidance).toHaveLength(1), { timeout: 3_000 });
    expect(guidance[0]?.guidance).toBe('please continue');
    expect(guidance[0]?.url).toContain(
      `/commands/${FIRST_START_COMMAND_ID}/agent-sessions/${activeRunAgentSessionId}/conversations/${CONVERSATION_ID}/`,
    );
    await vi.waitFor(async () => expect((await published(owners)).usageLimitWait).toBeUndefined());

    // The continued turn settles normally and reaches ordinary supervision.
    await settle();
    const evaluated = await owners.machineStore.findByInstanceId(MONITOR_ID);
    expect(evaluated?.snapshot.state).toMatchObject({ RUNNING: { work: 'EVALUATING_RUN' } });
    expect(guidance).toHaveLength(1);
  });

  it('waits again when the continued session hits the limit again', async () => {
    const { owners, guidance, settle } = await waitingMonitor(
      claudeUsage({ usedPercent: 100, resetsInMs: 200 }, null),
    );

    await settle('CLAUDE_USAGE_LIMIT');
    await vi.waitFor(() => expect(guidance).toHaveLength(1), { timeout: 3_000 });
    vi.spyOn(owners.agentService, 'readProviderUsage').mockImplementation(
      claudeUsage({ usedPercent: 100, resetsInMs: 60_000 }, null),
    );
    await settle('CLAUDE_USAGE_LIMIT');

    expect((await published(owners)).usageLimitWait).toMatchObject({ status: 'WAITING' });
    expect(await nodeOutcomes(owners)).toEqual([null, null]);
  });

  it('picks the wait up after a restart and continues exactly once, with the same message identity', async () => {
    const { owners, guidance, settle, startRun } = await waitingMonitor(
      claudeUsage({ usedPercent: 100, resetsInMs: 400 }, null),
    );
    await settle('CLAUDE_USAGE_LIMIT');
    const saved = ownerOf(owners).waitFor(MONITOR_ID);
    ownerOf(owners).dispose();

    // A restart just before the reset re-arms from what was saved.
    const first = await restartedOwner(owners, startRun);
    await first.connect();
    await vi.waitFor(() => expect(guidance).toHaveLength(1), { timeout: 3_000 });
    expect(guidance[0]?.effectId).toBe(saved?.continueId);
    await vi.waitFor(() => expect(first.owner.waitFor(MONITOR_ID)).toBeNull());
    first.owner.dispose();

    // A restart after the continue went out finds nothing left to send.
    const second = await restartedOwner(owners, startRun);
    await second.connect();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(guidance).toHaveLength(1);
    second.owner.dispose();
  });

  it('keeps Pause, Stop and Resume while waiting, and Resume continues at once', async () => {
    const { owners, guidance, settle } = await waitingMonitor(
      claudeUsage({ usedPercent: 100, resetsInMs: 3_600_000 }, null),
    );
    const adapter = owners.taskMonitorStateMachineInputAdapter;
    await settle('CLAUDE_USAGE_LIMIT');

    await adapter.admit(command('PAUSE'));
    await drainDurableTaskMonitorWork(owners.effectRunner);
    const paused = await published(owners);
    expect(paused.execution.control).toBe('PAUSED');
    expect(paused.usageLimitWait).toMatchObject({ status: 'WAITING' });
    expect(paused.availableActions.map(({ kind }) => kind).sort()).toEqual([
      'PAUSED_CONTINUATION',
      'STOP',
    ]);

    await expect(adapter.admit(command('RESUME'))).resolves.toMatchObject({ status: 'ADMITTED' });
    await drainDurableTaskMonitorWork(owners.effectRunner);
    await vi.waitFor(() => expect(guidance).toHaveLength(1), { timeout: 3_000 });
    const resumed = await owners.machineStore.findByInstanceId(MONITOR_ID);
    expect(resumed?.snapshot.state).toMatchObject({
      RUNNING: { control: 'ACTIVE', work: 'OBSERVING_RUN' },
    });

    // Waiting under active control, Resume sends at once.
    vi.spyOn(owners.agentService, 'readProviderUsage').mockImplementation(
      claudeUsage({ usedPercent: 100, resetsInMs: 3_600_000 }, null),
    );
    await settle('CLAUDE_USAGE_LIMIT');
    await expect(adapter.admit(command('RESUME'))).resolves.toMatchObject({ status: 'ADMITTED' });
    await vi.waitFor(() => expect(guidance).toHaveLength(2), { timeout: 3_000 });

    await settle('CLAUDE_USAGE_LIMIT');
    await adapter.admit(command('STOP'));
    await drainDurableTaskMonitorWork(owners.effectRunner);
    const stopped = await published(owners);
    expect(stopped.execution.lifecycle).toBe('HALTED');
    expect(stopped.usageLimitWait).toBeUndefined();
    await vi.waitFor(() => expect(ownerOf(owners).waitFor(MONITOR_ID)).toBeNull());
  });

  it('pauses with a stated reason, not a failure, when no reset time is known', async () => {
    const { owners, guidance, settle } = await waitingMonitor(
      claudeUsage({ usedPercent: 100, resetsInMs: null }, { usedPercent: 40, resetsInMs: 1 }),
    );

    await settle('CLAUDE_USAGE_LIMIT');
    await drainDurableTaskMonitorWork(owners.effectRunner);

    const paused = await published(owners);
    expect(paused.execution.control).toBe('PAUSED');
    expect(paused.failure).toBeUndefined();
    expect(paused.usageLimitWait).toMatchObject({ status: 'PAUSED_NO_RESET_TIME' });
    expect(paused.usageLimitWait?.continueAt).toBeUndefined();
    expect(await nodeOutcomes(owners)).toEqual([null, null]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(guidance).toEqual([]);

    // Only the user's Resume continues it.
    await owners.taskMonitorStateMachineInputAdapter.admit(command('RESUME'));
    await drainDurableTaskMonitorWork(owners.effectRunner);
    await vi.waitFor(() => expect(guidance).toHaveLength(1), { timeout: 3_000 });
  });

  it('applies a no-reset pause that a restart interrupted before showing it', async () => {
    const { owners, settle, startRun } = await waitingMonitor(
      claudeUsage({ usedPercent: 100, resetsInMs: null }, null),
    );
    // The CLI exits after the wait is saved and before the pause reaches the machine.
    vi.spyOn(owners.taskMonitorStateMachineInputAdapter, 'admitVerified').mockRejectedValueOnce(
      new Error('CLI exited'),
    );
    await settle('CLAUDE_USAGE_LIMIT').catch(() => undefined);
    ownerOf(owners).dispose();

    const interrupted = await published(owners);
    expect(interrupted.execution.control).toBe('ACTIVE');
    expect(interrupted.usageLimitWait).toBeUndefined();

    const restarted = await restartedOwner(owners, startRun);
    await restarted.connect();
    await drainDurableTaskMonitorWork(owners.effectRunner);

    const paused = await published(owners, restarted.owner);
    expect(paused.execution.control).toBe('PAUSED');
    expect(paused.usageLimitWait).toMatchObject({ status: 'PAUSED_NO_RESET_TIME' });
    restarted.owner.dispose();
  });

  it('leaves any other failure to the existing failure rules', async () => {
    const { owners, guidance, settle } = await waitingMonitor(
      claudeUsage({ usedPercent: 100, resetsInMs: 60_000 }, null),
    );

    await settle('PROVIDER_ERROR');

    const stored = await owners.machineStore.findByInstanceId(MONITOR_ID);
    expect(stored?.snapshot.state).toMatchObject({ RUNNING: { work: 'EVALUATING_RUN' } });
    expect(stored?.snapshot.context.settledRun).toMatchObject({ outcome: 'FAILED' });
    expect(ownerOf(owners).waitFor(MONITOR_ID)).toBeNull();
    expect(guidance).toEqual([]);
  });
});

/** The report schema exactly as release 1.9.0 shipped it, which rejects any detail it lacks. */
const release190Report = async () => {
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  for (const name of ['task-monitor-state.yaml', 'work-item-execution-state.yaml']) {
    const file = path.join(__dirname, '../test-support/fixtures/v1.9.0', name);
    ajv.addSchema(parse(await fs.readFile(file, 'utf8')), name);
  }
  const validate = ajv.getSchema(
    'work-item-execution-state.yaml#/WorkItemExecutionStateObservation',
  );
  if (!validate) throw new Error('The 1.9.0 report schema did not load.');
  return (report: WorkItemExecutionStateObservation) =>
    validate(report) ? [] : (validate.errors ?? []);
};

/** The real publication over the monitor's machine, capturing what reaches the platform. */
const publicationTo = (
  owners: FirstLaunchOwners,
  platform: { listsTheWait: boolean },
  waits = ownerOf(owners),
) => {
  const reports: WorkItemExecutionStateObservation[] = [];
  const publication = new TaskMonitorStatePublication(
    owners.machineRuntime,
    owners.machineStore,
    {
      onReconnect: () => () => undefined,
      supportsExecutionStateDetail: () => platform.listsTheWait,
      reportWorkItemExecutionStateObservation: async (
        report: WorkItemExecutionStateObservation,
      ) => {
        reports.push(report);
        return { kind: 'SKIPPED' };
      },
    } as unknown as PlatformWebSocketManager,
    { loadCurrentMachineId: async () => RUN_ID } as unknown as KeyPairStore,
    NOOP_LOGGER,
    waits,
  );
  const report = async () => {
    await publication.replay();
    const latest = reports.at(-1);
    if (!latest) throw new Error('Nothing was reported.');
    return latest;
  };

  return { publication, report };
};

const actionsOf = (report: WorkItemExecutionStateObservation) =>
  report.state.projection.availableActions.map(({ kind }) => kind).sort();

describe('Task Monitor reports a usage-limit wait across releases', () => {
  it('sends every waiting state in a form release 1.9.0 accepts, and still continues', async () => {
    const rejectionsBy190 = await release190Report();
    const { owners, guidance, settle } = await waitingMonitor(
      claudeUsage({ usedPercent: 100, resetsInMs: 3_600_000 }, null),
    );
    const adapter = owners.taskMonitorStateMachineInputAdapter;
    const older = publicationTo(owners, { listsTheWait: false });
    const current = publicationTo(owners, { listsTheWait: true });
    const olderForm = async () => {
      const report = await older.report();
      expect(rejectionsBy190(report)).toEqual([]);
      // Only the wait and its action are left out; condition, failures and the rest stand.
      const { usageLimitWait, availableActions, ...rest } = (await current.report()).state
        .projection;
      expect(report.state.projection).toEqual({
        ...rest,
        availableActions: availableActions.filter(
          ({ kind }) => kind !== 'USAGE_LIMIT_CONTINUATION',
        ),
      });
      return report;
    };

    await settle('CLAUDE_USAGE_LIMIT');
    await drainDurableTaskMonitorWork(owners.effectRunner);
    // The full form is what 1.9.0 cannot read, so the check below is a real one.
    const full = await current.report();
    expect(full.state.projection.usageLimitWait).toMatchObject({ status: 'WAITING' });
    expect(actionsOf(full)).toContain('USAGE_LIMIT_CONTINUATION');
    expect(rejectionsBy190(full)).not.toEqual([]);
    expect(actionsOf(await olderForm())).toEqual(['PAUSE', 'STOP']);

    await adapter.admit(command('PAUSE'));
    await drainDurableTaskMonitorWork(owners.effectRunner);
    expect(actionsOf(await olderForm())).toEqual(['PAUSED_CONTINUATION', 'STOP']);

    await adapter.admit(command('RESUME'));
    await drainDurableTaskMonitorWork(owners.effectRunner);
    await vi.waitFor(() => expect(guidance).toHaveLength(1), { timeout: 3_000 });
    await olderForm();

    await settle('CLAUDE_USAGE_LIMIT');
    await adapter.admit(command('STOP'));
    await drainDurableTaskMonitorWork(owners.effectRunner);
    expect((await olderForm()).state.projection.execution.lifecycle).toBe('HALTED');

    older.publication.dispose();
    current.publication.dispose();
  });

  it('continues at the reset time on a platform that never hears about the wait', async () => {
    const { owners, guidance, settle } = await waitingMonitor(
      claudeUsage({ usedPercent: 100, resetsInMs: 300 }, null),
    );
    const older = publicationTo(owners, { listsTheWait: false });

    await settle('CLAUDE_USAGE_LIMIT');
    await vi.waitFor(() => expect(guidance).toHaveLength(1), { timeout: 3_000 });

    older.publication.dispose();
  });

  it('sends 1.9.0 a pause with no known reset time', async () => {
    const rejectionsBy190 = await release190Report();
    const { owners, settle } = await waitingMonitor(
      claudeUsage({ usedPercent: 100, resetsInMs: null }, null),
    );
    const older = publicationTo(owners, { listsTheWait: false });

    await settle('CLAUDE_USAGE_LIMIT');
    await drainDurableTaskMonitorWork(owners.effectRunner);

    const report = await older.report();
    expect(rejectionsBy190(report)).toEqual([]);
    expect(report.state.projection.execution.control).toBe('PAUSED');
    expect(actionsOf(report)).toEqual(['PAUSED_CONTINUATION', 'STOP']);
    older.publication.dispose();
  });

  it('includes a saved wait in a replay that starts while the waits are still loading', async () => {
    const { owners, settle, startRun } = await waitingMonitor(
      claudeUsage({ usedPercent: 100, resetsInMs: 3_600_000 }, null),
    );
    await settle('CLAUDE_USAGE_LIMIT');
    ownerOf(owners).dispose();

    const restarted = await restartedOwner(owners, startRun);
    const connected = restarted.connect();
    const current = publicationTo(owners, { listsTheWait: true }, restarted.owner);

    expect((await current.report()).state.projection.usageLimitWait).toMatchObject({
      status: 'WAITING',
    });
    await connected;
    current.publication.dispose();
    restarted.owner.dispose();
  });
});
