import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ClipboardWriter } from '@hey-hey/cli/local-supervisor';
import type { StopDeadline, StopOutcome, SupervisedChild } from '../src/native-process.ts';
import {
  NativeSupervisor,
  SHUTDOWN_BUDGET_MS,
  STOP_DEADLINES,
  type NativeProcesses,
} from '../src/native-supervisor.ts';
import { DesktopProfile, type ChildRecord, type NativeService } from '../src/profile.ts';
import { QuitCheckpoint } from '../src/quit-checkpoint.ts';
import { fakeRuntime, temporaryDirectory } from './fake-runtime.ts';

// Kept before the clock is mocked, to give real file work time to finish between ticks.
const realSetTimeout = globalThis.setTimeout;
const clipboard: ClipboardWriter = {
  copy: async () => ({ copied: false, cause: 'test clipboard' }),
};

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let nextPid = 70_000;

/** A service process at the system boundary: running from start until it is stopped or exits. */
class FakeService implements SupervisedChild {
  readonly service: NativeService;
  record: ChildRecord | undefined;
  running = false;
  readonly exitStatus = undefined;
  private readonly onExit: Array<() => void> = [];
  private readonly postmasterPid: string | undefined;

  constructor(service: NativeService, postmasterPid?: string) {
    this.service = service;
    this.postmasterPid = postmasterPid;
  }

  get pid(): number | undefined {
    return this.record?.pid;
  }

  async start(): Promise<void> {
    const pid = (nextPid += 1);
    this.record = { service: this.service, pid, marker: 'fake', startedAt: 'fake start' };
    this.running = true;
    if (this.postmasterPid) {
      await writeFile(this.postmasterPid, `${String(pid)}\n`);
    }
  }

  exit(): void {
    if (!this.running) {
      return;
    }
    this.running = false;
    if (this.postmasterPid) {
      void rm(this.postmasterPid, { force: true });
    }
    for (const listener of this.onExit.splice(0)) {
      listener();
    }
  }

  exited(): Promise<void> {
    return this.running ? new Promise((resolve) => this.onExit.push(resolve)) : Promise.resolve();
  }

  send(): boolean {
    return false;
  }
  assertRunning(): void {}
  async assertLive(): Promise<void> {}
  expectExit(): void {}

  async waitForExit(timeoutMs: number): Promise<boolean> {
    const timedOut = Symbol('timeout');
    const winner = await Promise.race([this.exited(), wait(timeoutMs).then(() => timedOut)]);
    return winner !== timedOut;
  }

  async stop(_deadline: StopDeadline): Promise<StopOutcome> {
    this.exit();
    return 'stopped';
  }
}

/**
 * Fake processes for a workspace whose startup has PostgreSQL and Valkey running and is migrating.
 * `pg_ctl stop -m fast` takes `fastStopMs`, then PostgreSQL exits, failing a migration in progress.
 * PostgreSQL runs as a child on every host, so the fixture never depends on a detached `pg_ctl start`.
 */
class FakeProcesses implements NativeProcesses {
  readonly postgresLaunch = 'direct';
  // Global setTimeout, so the mocked clock drives the startup allowance.
  wait: NativeProcesses['wait'] = (ms) => wait(ms);
  readonly events: Array<{ at: number; event: string }> = [];
  readonly pgCtlStops: Array<{ at: number; timeoutMs: number }> = [];
  migrations = 0;
  private readonly services = new Map<NativeService, FakeService>();
  private readonly profile: DesktopProfile;
  private readonly migrationMs: number | null;
  private readonly fastStopMs: number;

  constructor(profile: DesktopProfile, migrationMs: number | null, fastStopMs: number) {
    this.profile = profile;
    this.migrationMs = migrationMs;
    this.fastStopMs = fastStopMs;
  }

  private note(event: string): void {
    this.events.push({ at: Date.now(), event });
  }

  runTool: NativeProcesses['runTool'] = async (command, args, options) => {
    if (command.includes('initdb')) {
      const staging = args[args.indexOf('-D') + 1] ?? '';
      await mkdir(staging, { recursive: true });
      await writeFile(join(staging, 'PG_VERSION'), '17\n');
      return;
    }
    if (command.includes('pg_ctl') && args[0] === 'stop') {
      this.pgCtlStops.push({ at: Date.now(), timeoutMs: options.timeoutMs });
      this.note('pg_ctl stop -m fast');
      await wait(this.fastStopMs);
      this.services.get('postgres')?.exit();
      this.note('postgres exited');
    }
  };

  exec: NativeProcesses['exec'] = async (_command, args) => ({
    stdout: args.includes('PING') ? 'PONG' : '',
  });

  child: NativeProcesses['child'] = (service) => {
    const postmasterPid =
      service === 'postgres' ? join(this.profile.postgresData, 'postmaster.pid') : undefined;
    const fake = new FakeService(service, postmasterPid);
    this.services.set(service, fake);
    return fake;
  };

  migrate: NativeProcesses['migrate'] = async () => {
    this.migrations += 1;
    this.note('migration started');
    const postgres = this.services.get('postgres');
    // The migration commits after migrationMs, or fails once PostgreSQL stops under it.
    await Promise.race([
      this.migrationMs === null ? new Promise(() => undefined) : wait(this.migrationMs),
      postgres?.exited().then(() => {
        throw new Error('terminating connection due to administrator command');
      }),
    ]);
    this.note('migration committed');
    return { applied: [] };
  };

  verify: NativeProcesses['verify'] = async (record) =>
    [...this.services.values()].some((item) => item.running && item.pid === record.pid);

  waitForExit: NativeProcesses['waitForExit'] = async (record, timeoutMs) => {
    const service = [...this.services.values()].find((item) => item.pid === record.pid);
    return service ? service.waitForExit(timeoutMs) : true;
  };

  kill: NativeProcesses['kill'] = async () => false;
}

/** Starts the real supervisor and mocks the clock once it is migrating, with PostgreSQL running. */
async function migratingWorkspace(
  t: TestContext,
  migrationMs: number | null,
  fastStopMs: number,
): Promise<{ app: NativeSupervisor; processes: FakeProcesses; lock: string }> {
  const runtime = await fakeRuntime();
  const directory = await temporaryDirectory('heyhey-profile-');
  const processes = new FakeProcesses(new DesktopProfile(directory), migrationMs, fastStopMs);
  const app = new NativeSupervisor({
    profileDirectory: directory,
    runtimeDirectory: runtime,
    release: null,
    nodeExecutable: process.execPath,
    clipboard,
    readinessTimeoutMs: 5_000,
    containChildren: async () => undefined,
    processes,
  });
  const migrating = new Promise<void>((resolve, reject) => {
    app.on('change', (state) => {
      if (state.kind === 'starting' && state.stage === 'Migrating the workspace database') {
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
        resolve();
      }
      if (state.kind === 'failed') {
        reject(new Error(`startup failed before migrating: ${JSON.stringify(state.failure)}`));
      }
    });
  });
  void app.start();
  await migrating;
  return { app, processes, lock: join(directory, 'lifecycle.lock') };
}

/** Moves the mocked clock a second at a time until `done` settles, giving real I/O time between. */
async function runUntil(t: TestContext, done: Promise<unknown>, limitMs: number): Promise<void> {
  let settled = false;
  void done.finally(() => {
    settled = true;
  });
  for (let elapsed = 0; !settled && elapsed <= limitMs; elapsed += 1_000) {
    await new Promise((resolve) => realSetTimeout(resolve, 2));
    t.mock.timers.tick(1_000);
  }
  await new Promise((resolve) => realSetTimeout(resolve, 2));
  assert.ok(settled, `still running after ${String(limitMs)} ms`);
}

const noRuns = { confirmInterrupt: async () => assert.fail('no runs are active') };

test('quit during a migration that never settles stops PostgreSQL with its full deadline after the startup allowance', async (t) => {
  // Longer than any shortened deadline would allow, inside PostgreSQL's own fast-stop deadline.
  const fastStopMs = 65_000;
  const { app, processes, lock } = await migratingWorkspace(t, null, fastStopMs);
  t.after(() => t.mock.timers.reset());
  const exits: Array<{ at: number; locked: boolean }> = [];

  const quitting = new QuitCheckpoint(app, noRuns).quit(() =>
    exits.push({ at: Date.now(), locked: existsSync(lock) }),
  );
  await runUntil(t, quitting, SHUTDOWN_BUDGET_MS);

  assert.equal(await quitting, 'stopped');
  const allowance = STOP_DEADLINES.startup.graceful;
  // The startup allowance is spent once: PostgreSQL's stop starts at 120 s, not 240 s.
  assert.equal(processes.pgCtlStops.length, 1);
  const [stop] = processes.pgCtlStops;
  assert.ok(stop && stop.at >= allowance && stop.at < allowance + 5_000, JSON.stringify(stop));
  assert.equal(stop.timeoutMs, STOP_DEADLINES.postgres.request);
  assert.deepEqual(
    processes.events.map(({ event }) => event),
    ['migration started', 'pg_ctl stop -m fast', 'postgres exited'],
  );
  // The lock was released before exit, and everything fit in the budget.
  assert.equal(exits.length, 1);
  const [exit] = exits;
  assert.ok(exit && exit.locked === false && exit.at >= stop.at + fastStopMs);
  assert.ok(exit.at <= SHUTDOWN_BUDGET_MS, `${String(exit.at)} > ${String(SHUTDOWN_BUDGET_MS)}`);
  assert.equal(processes.migrations, 1);
  assert.equal(app.holdsLock, false);
});

test('quit during a migration that settles at 40 s stops in order with no second wait', async (t) => {
  const { app, processes, lock } = await migratingWorkspace(t, 40_000, 2_000);
  t.after(() => t.mock.timers.reset());
  const exits: Array<{ at: number; locked: boolean }> = [];

  const quitting = new QuitCheckpoint(app, noRuns).quit(() =>
    exits.push({ at: Date.now(), locked: existsSync(lock) }),
  );
  await runUntil(t, quitting, SHUTDOWN_BUDGET_MS);

  assert.equal(await quitting, 'stopped');
  assert.deepEqual(
    processes.events.map(({ event }) => event),
    ['migration started', 'migration committed', 'pg_ctl stop -m fast', 'postgres exited'],
  );
  const [stop] = processes.pgCtlStops;
  // Stopping began as soon as the migration committed, not after a second startup wait.
  assert.ok(stop && stop.at >= 40_000 && stop.at < 45_000, JSON.stringify(stop));
  const [exit] = exits;
  assert.ok(exit && exit.locked === false && exit.at < 50_000, JSON.stringify(exit));
});
