import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  observeServerLogs,
  safeStartupCause,
  type DisclosedOwner,
  type ServerLogEntry,
} from '@hey-hey/cli/local-supervisor';
import { DesktopUpdate } from '../src/desktop-update.ts';
import type { StopDeadline, StopOutcome, SupervisedChild } from '../src/native-process.ts';
import {
  SHUTDOWN_BUDGET_MS,
  SHUTDOWN_ORDER,
  STOP_DEADLINES,
  stopBridge,
} from '../src/native-supervisor.ts';
import type { NativeService } from '../src/profile.ts';
import { QuitCheckpoint, type StoppableWorkspace } from '../src/quit-checkpoint.ts';

/** How long each service's stop takes on the (mocked) clock; null never finishes. */
type StopTimes = Record<NativeService, number | null>;

const quickStops: StopTimes = {
  bridge: 1_000,
  ui: 1_000,
  'graph-search': 1_000,
  api: 1_000,
  valkey: 1_000,
  postgres: 1_000,
};

function wait(ms: number | null): Promise<void> {
  return new Promise((resolve) => {
    if (ms !== null) {
      setTimeout(resolve, ms);
    }
  });
}

type Owners = StoppableWorkspace['owners'];
const noOwners: Owners = { inspect: async () => [], stop: async () => true };

/**
 * Stands in for the supervisor: a startup step that quit can cancel or must let settle, service
 * stops in SHUTDOWN_ORDER on the mocked clock, and the lock released last. A given bridge is
 * stopped through the supervisor's own stopBridge.
 */
class FakeWorkspace implements StoppableWorkspace {
  holdsLock = true;
  stopping: NativeService | undefined;
  readonly owners: Owners;
  readonly ownersStoppedSeen: boolean[] = [];
  private readonly events: string[];
  private readonly times: StopTimes;
  private readonly bridge: SupervisedChild | undefined;
  private readonly abort = new AbortController();
  private starting: Promise<void> | undefined;

  constructor(
    events: string[],
    times: StopTimes,
    owners: Owners = noOwners,
    bridge?: SupervisedChild,
  ) {
    this.events = events;
    this.times = times;
    this.owners = owners;
    this.bridge = bridge;
  }

  /** A startup step in progress: cancellable (a download) or not (a migration's transaction). */
  startStep(name: string, ms: number, cancellable: boolean): void {
    this.starting = new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.events.push(`${name} finished`);
        resolve();
      }, ms);
      if (cancellable) {
        this.abort.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          this.events.push(`${name} cancelled`);
          resolve();
        });
      }
    });
  }

  async settleStartup(): Promise<void> {
    this.abort.abort();
    await this.starting;
  }

  async shutdown(ownersStopped: boolean): Promise<void> {
    this.ownersStoppedSeen.push(ownersStopped);
    for (const service of SHUTDOWN_ORDER) {
      this.stopping = service;
      if (service === 'bridge' && this.bridge) {
        await stopBridge(this.bridge, ownersStopped);
        continue;
      }
      if (service === 'postgres') {
        this.events.push('pg_ctl stop');
      }
      await wait(this.times[service]);
      this.events.push(`${service} exited`);
    }
    this.stopping = undefined;
    this.holdsLock = false;
    this.events.push('lock released');
  }
}

/**
 * A bridge still finishing a run: it exits once `runtime.close` completes at `closesAt`, honouring
 * its stop message for as long as the stop's graceful wait allows.
 */
class FinishingBridge implements SupervisedChild {
  readonly service = 'bridge';
  readonly record = undefined;
  readonly pid = 4242;
  readonly exitStatus = undefined;
  running = true;
  private readonly events: string[];
  private readonly exited: Promise<void>;

  constructor(events: string[], closesAt: number) {
    this.events = events;
    this.exited = new Promise((resolve) => {
      setTimeout(() => {
        this.running = false;
        events.push('runtime.close finished');
        resolve();
      }, closesAt);
    });
  }

  async start(): Promise<void> {}
  send(): boolean {
    return true;
  }
  assertRunning(): void {}
  async assertLive(): Promise<void> {}
  expectExit(): void {}

  async waitForExit(timeoutMs: number): Promise<boolean> {
    const timedOut = Symbol('timeout');
    return (await Promise.race([this.exited, wait(timeoutMs).then(() => timedOut)])) !== timedOut;
  }

  async stop(deadline: StopDeadline): Promise<StopOutcome> {
    this.events.push(`stop message, graceful ${String(deadline.graceful)} ms`);
    if (await this.waitForExit(deadline.graceful)) {
      this.events.push('bridge exited');
      return 'stopped';
    }
    this.events.push('forced termination');
    this.running = false;
    return 'escalated';
  }
}

/** Advances the mocked clock a second at a time, letting promise work run between ticks. */
async function advance(t: TestContext, ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += 1_000) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1_000);
  }
  await new Promise((resolve) => setImmediate(resolve));
}

function mockClock(t: TestContext): void {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
}

function quitLogs(t: TestContext): ServerLogEntry[] {
  const logged: ServerLogEntry[] = [];
  const unsubscribe = observeServerLogs({
    append: (entry) => {
      if (entry.event === 'local.native.quit') {
        logged.push(entry);
      }
    },
  });
  t.after(unsubscribe);
  return logged;
}

const noRuns = {
  confirmInterrupt: async () => assert.fail('no runs are active'),
};

test('every stop deadline, including startup settling, fits inside the quit deadline', () => {
  const phases = [...SHUTDOWN_ORDER, 'startup'] as const;
  const longest = phases.reduce((total, phase) => {
    const { request, graceful, forced } = STOP_DEADLINES[phase];
    return total + request + graceful + forced;
  }, 0);
  assert.ok(longest < SHUTDOWN_BUDGET_MS);
});

test('quit waits for a slow PostgreSQL stop inside its deadline, then exits', async (t) => {
  mockClock(t);
  const events: string[] = [];
  // Longer than the old fixed 20 s quit deadline, inside PostgreSQL's own stop deadline.
  const postgres = 25_000;
  const { request, graceful, forced } = STOP_DEADLINES.postgres;
  assert.ok(postgres < request + graceful + forced);
  const workspace = new FakeWorkspace(events, { ...quickStops, postgres });

  const quitting = new QuitCheckpoint(workspace, noRuns).quit(() => events.push('app exit'));
  await advance(t, 35_000);

  assert.equal(await quitting, 'stopped');
  assert.deepEqual(events.slice(-3), ['postgres exited', 'lock released', 'app exit']);
});

test('quit during a slow model download cancels it, then stops PostgreSQL before exiting', async (t) => {
  mockClock(t);
  const events: string[] = [];
  const workspace = new FakeWorkspace(events, quickStops);
  // PostgreSQL is already running; the download would take ten minutes.
  workspace.startStep('model download', 600_000, true);

  const quitting = new QuitCheckpoint(workspace, noRuns).quit(() => events.push('app exit'));
  await advance(t, 10_000);

  assert.equal(await quitting, 'stopped');
  assert.equal(events[0], 'model download cancelled');
  assert.deepEqual(events.slice(-4), [
    'pg_ctl stop',
    'postgres exited',
    'lock released',
    'app exit',
  ]);
});

test('quit during a migration lets its transaction settle, then stops in order', async (t) => {
  mockClock(t);
  const events: string[] = [];
  const workspace = new FakeWorkspace(events, quickStops);
  // The migration ignores cancellation and commits 40 s later, inside its own settle wait.
  const migration = 40_000;
  assert.ok(migration < STOP_DEADLINES.startup.graceful);
  workspace.startStep('migration', migration, false);

  const quitting = new QuitCheckpoint(workspace, noRuns).quit(() => events.push('app exit'));
  await advance(t, 50_000);

  assert.equal(await quitting, 'stopped');
  assert.equal(events[0], 'migration finished');
  assert.deepEqual(events.slice(-4), [
    'pg_ctl stop',
    'postgres exited',
    'lock released',
    'app exit',
  ]);
});

test('an update waits for the same confirmed stop before it downloads', async (t) => {
  mockClock(t);
  const events: string[] = [];
  const workspace = new FakeWorkspace(events, { ...quickStops, postgres: 25_000 });
  const checkpoint = new QuitCheckpoint(workspace, noRuns);
  const update = new DesktopUpdate({
    check: async () => ({ version: '1.2.3', feed: new URL('https://example.invalid/feed.json') }),
    offer: async () => true,
    checkpoint: () => checkpoint.run('update'),
    download: async () => {
      events.push('download');
    },
    install: () => {
      events.push('install');
    },
    failed: (error) => assert.fail(String(error)),
  });

  const updating = update.run();
  await advance(t, 35_000);
  await updating;

  assert.deepEqual(events.slice(-4), ['postgres exited', 'lock released', 'download', 'install']);
});

test('a bridge whose owner stop timed out gets its graceful stop before any forced kill', async (t) => {
  mockClock(t);
  const events: string[] = [];
  const logged = quitLogs(t);
  const running = {
    file: 'bridge.json',
    owner: { pid: 4242, port: 7777 },
    work: { runIds: ['run-1'] },
  } satisfies DisclosedOwner;
  // The lifecycle request gives up after its 120 s timeout while runtime.close is still pending.
  const ownerTimeout = 120_000;
  const owners: Owners = {
    inspect: async () => [running],
    stop: async () => {
      await wait(ownerTimeout);
      throw Object.assign(new Error('timeout of 120000ms exceeded'), { code: 'ETIMEDOUT' });
    },
  };
  // runtime.close finishes 10 s later, inside the bridge's graceful wait.
  const bridge = new FinishingBridge(events, ownerTimeout + 10_000);
  const workspace = new FakeWorkspace(events, quickStops, owners, bridge);
  const confirm = { confirmInterrupt: async () => true };

  const quitting = new QuitCheckpoint(workspace, confirm).quit(() => events.push('app exit'));
  await advance(t, ownerTimeout + 30_000);

  assert.equal(await quitting, 'stopped');
  assert.deepEqual(workspace.ownersStoppedSeen, [false]);
  assert.deepEqual(events.slice(0, 3), [
    `stop message, graceful ${String(STOP_DEADLINES.bridge.graceful)} ms`,
    'runtime.close finished',
    'bridge exited',
  ]);
  assert.ok(!events.includes('forced termination'));
  const failure = logged.find((entry) => entry['outcome'] === 'owner_stop_failed');
  assert.ok(failure);
  assert.equal(safeStartupCause(failure['error']).code, 'ETIMEDOUT');
});

test('only a confirmed owner stop gives the bridge the short exit wait', async (t) => {
  mockClock(t);
  const events: string[] = [];
  const workspace = new FakeWorkspace(events, quickStops, {
    inspect: async () => [],
    stop: async () => true,
  });

  const quitting = new QuitCheckpoint(workspace, noRuns).quit(() => events.push('app exit'));
  await advance(t, 10_000);

  assert.equal(await quitting, 'stopped');
  assert.deepEqual(workspace.ownersStoppedSeen, [true]);
});

test('a stop past the quit deadline is logged with its service, and quit still completes', async (t) => {
  mockClock(t);
  const events: string[] = [];
  const logged = quitLogs(t);
  const workspace = new FakeWorkspace(events, { ...quickStops, postgres: null });

  const quitting = new QuitCheckpoint(workspace, noRuns).quit(() => events.push('app exit'));
  await advance(t, SHUTDOWN_BUDGET_MS + 1_000);

  assert.equal(await quitting, 'stop-failed');
  assert.equal(events.at(-1), 'app exit');
  assert.ok(!events.includes('lock released'));
  const unconfirmed = logged.find((entry) => entry['outcome'] === 'stop_unconfirmed');
  assert.ok(unconfirmed);
  assert.equal(unconfirmed['service'], 'postgres');
  assert.equal(safeStartupCause(unconfirmed['error']).code, 'CHILD_STOP_UNCONFIRMED');
});
