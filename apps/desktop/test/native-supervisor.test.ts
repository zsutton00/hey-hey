import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NativeChild } from '../src/native-process.ts';
import {
  BundleInstallation,
  safeStartupCause,
  type ClipboardWriter,
} from '@hey-hey/cli/local-supervisor';
import {
  NativeSupervisor,
  stopInShutdownOrder,
  type SupervisorState,
} from '../src/native-supervisor.ts';
import { ContainmentError } from '../src/platform.ts';
import type { NativeService } from '../src/profile.ts';
import { QuitCheckpoint, type QuitConversation } from '../src/quit-checkpoint.ts';
import { childEnvironment, childMarker, inspectChild } from '../src/process-identity.ts';
import { startupView } from '../src/startup-view.ts';
import { fakeRuntime, temporaryDirectory } from './fake-runtime.ts';

const testBridge = fileURLToPath(new URL('./fixtures/test-bridge.mjs', import.meta.url));
const clipboard: ClipboardWriter = {
  copy: async () => ({ copied: false, cause: 'test clipboard' }),
};

function supervisor(
  runtimeDirectory: string,
  profileDirectory: string,
  release: string | null = null,
  containChildren?: () => Promise<void>,
) {
  return new NativeSupervisor({
    profileDirectory,
    runtimeDirectory,
    release,
    nodeExecutable: process.execPath,
    clipboard,
    readinessTimeoutMs: 5_000,
    ...(containChildren ? { containChildren } : {}),
  });
}

function failure(state: SupervisorState) {
  assert.equal(state.kind, 'failed', `expected a failed startup, got ${state.kind}`);
  return state.failure;
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function listen(t: TestContext): Promise<{ server: Server; port: number }> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { server, port: address.port };
}

async function journal(path: string): Promise<Array<Record<string, unknown>>> {
  return (await readFile(path, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

test('a second supervisor on the same profile is refused while the first holds it', async (t) => {
  const runtime = await fakeRuntime();
  const profile = await temporaryDirectory('heyhey-profile-');
  const first = supervisor(runtime, profile);
  t.after(() => first.shutdown());

  // The fake runtime gets as far as creating the database, so the first launch holds the lock.
  assert.equal(await first.start(), false);
  assert.equal(failure(first.state).code, 'INITDB_FAILED');
  assert.ok(first.holdsLock);
  const identity = await readFile(join(profile, 'installation.json'), 'utf8');
  const ports = await readFile(join(profile, 'ports.json'), 'utf8');

  const second = supervisor(runtime, profile);
  t.after(() => second.shutdown());
  assert.equal(await second.start(), false);
  const refused = failure(second.state);
  assert.equal(refused.code, 'STORAGE_LOCKED');
  assert.equal(refused.canCleanUp, false);
  assert.equal(second.holdsLock, false);
  assert.equal(await readFile(join(profile, 'installation.json'), 'utf8'), identity);
  assert.equal(await readFile(join(profile, 'ports.json'), 'utf8'), ports);
  assert.equal(await exists(join(profile, 'postgres')), false);

  // Quitting the refused instance leaves the first instance's workspace alone.
  await writeFile(join(profile, 'children.json'), '[]');
  assert.equal(
    await new QuitCheckpoint(second, new ScriptedConversation([])).run('quit'),
    'stopped',
  );
  assert.ok(await exists(join(profile, 'children.json')));
  assert.ok(await exists(join(profile, 'lifecycle.lock')));

  await first.shutdown();
  assert.equal(await exists(join(profile, 'lifecycle.lock')), false);
});

test('a busy saved web port keeps the workspace closed and leaves saved evidence and a prompt', async (t) => {
  const runtime = await fakeRuntime();
  const profile = await temporaryDirectory('heyhey-profile-');
  const occupied = await listen(t);
  const bridge = await listen(t);
  await writeFile(
    join(profile, 'ports.json'),
    JSON.stringify({ web: occupied.port, bridge: bridge.port }),
  );
  bridge.server.close();
  const app = supervisor(runtime, profile);
  t.after(() => app.shutdown());

  assert.equal(await app.start(), false);
  const first = failure(app.state);
  assert.equal(first.code, 'PORT_IN_USE');
  assert.match(first.message, new RegExp(String(occupied.port)));
  assert.equal(first.attempt, 1);
  assert.ok(first.evidenceSaved);
  // The origin is never moved: the saved port record is unchanged.
  assert.deepEqual(JSON.parse(await readFile(join(profile, 'ports.json'), 'utf8')), {
    web: occupied.port,
    bridge: bridge.port,
  });
  assert.equal(startupView(app.state).failure?.promptOffered, false);

  const records = await journal(first.journalPath);
  const recorded = records.find(
    (record) =>
      record['event'] === 'local.application.failure' && record['attemptId'] === first.attemptId,
  );
  assert.ok(recorded, 'the failure is in the saved journal under its attempt');
  assert.deepEqual(recorded['error'], { code: 'PORT_IN_USE' });
  assert.equal(recorded['action'], 'Preparing installation identity');

  const prompt = await app.troubleshootingPrompt();
  assert.ok(prompt);
  assert.match(prompt.text, new RegExp(first.attemptId));
  assert.match(prompt.text, /Hey Hey desktop app/);
  assert.ok(prompt.savedPath && (await exists(prompt.savedPath)));
  assert.match(await app.copyPrompt(prompt), /Clipboard unavailable \(test clipboard\)/);

  // Removing the cause lets the retry move past the port check, in the same session.
  occupied.server.close();
  assert.equal(await app.retry(), false);
  const second = failure(app.state);
  assert.equal(second.code, 'INITDB_FAILED');
  assert.equal(second.sessionId, first.sessionId);
  assert.notEqual(second.attemptId, first.attemptId);
  assert.equal(startupView(app.state).failure?.promptOffered, true);
});

test('a lock left by a crashed run is reclaimed only on request, without touching data', async (t) => {
  const runtime = await fakeRuntime();
  const profile = await temporaryDirectory('heyhey-profile-');
  await new BundleInstallation(profile).prepare(null);
  const secrets = await readFile(join(profile, 'secrets.json'), 'utf8');
  const ended = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => ended.once('exit', resolve));
  await writeFile(join(profile, 'lifecycle.lock'), JSON.stringify(ended.pid));
  const app = supervisor(runtime, profile);
  t.after(() => app.shutdown());

  assert.equal(await app.start(), false);
  const stale = failure(app.state);
  assert.equal(stale.code, 'STALE_LIFECYCLE_LOCK');
  assert.equal(stale.canCleanUp, true);
  assert.equal(startupView(app.state).failure?.canCleanUp, true);

  assert.equal(await app.cleanUpAndRetry(), false);
  assert.equal(failure(app.state).code, 'INITDB_FAILED');
  assert.ok(app.holdsLock);
  assert.equal(await readFile(join(profile, 'secrets.json'), 'utf8'), secrets);
});

test('a workspace last opened by a newer release is left untouched', async (t) => {
  const runtime = await fakeRuntime('1.4.0');
  const profile = await temporaryDirectory('heyhey-profile-');
  await new BundleInstallation(profile).prepare('1.10.0');
  const app = supervisor(runtime, profile, '1.4.0');
  t.after(() => app.shutdown());

  assert.equal(await app.start(), false);
  const refused = failure(app.state);
  assert.equal(refused.code, 'PROFILE_RELEASE_NEWER');
  assert.match(refused.message, /1\.10\.0/);
  assert.equal((await new BundleInstallation(profile).read())?.release, '1.10.0');
  assert.equal(await exists(join(profile, 'postgres')), false);
});

/** Starts the stand-in bridge and waits until it is a registered lifecycle owner. */
async function startBridge(
  t: TestContext,
  app: NativeSupervisor,
  runs: string[],
): Promise<{ child: ChildProcess; runsFile: string }> {
  const runsFile = join(app.profile.directory, 'test-runs.json');
  await writeFile(runsFile, JSON.stringify(runs));
  const child = spawn(process.execPath, [testBridge], {
    env: {
      ...process.env,
      HEYHEY_LOCAL_PROFILE: app.profile.directory,
      HEYHEY_TEST_BRIDGE_RUNS: runsFile,
    },
    stdio: 'ignore',
  });
  t.after(() => {
    child.kill('SIGKILL');
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    const owners = await app.owners.inspect().catch(() => []);
    if (owners.some((item) => item.owner.pid === child.pid)) {
      return { child, runsFile };
    }
    await delay(100);
  }
  throw new Error('The stand-in bridge did not register.');
}

class ScriptedConversation implements QuitConversation {
  readonly asked: number[] = [];
  private readonly answers: Array<() => Promise<boolean>>;

  constructor(answers: Array<() => Promise<boolean>>) {
    this.answers = answers;
  }

  async confirmInterrupt(activeCount: number): Promise<boolean> {
    this.asked.push(activeCount);
    const answer = this.answers.shift();
    assert.ok(answer, 'asked more often than expected');
    return answer();
  }
}

async function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  await new Promise((resolve) => child.once('exit', resolve));
}

test('quit keeps active runs by default and rechecks before interrupting', async (t) => {
  const runtime = await fakeRuntime();
  const profile = await temporaryDirectory('heyhey-profile-');
  const app = supervisor(runtime, profile);
  t.after(() => app.shutdown());
  await app.start();
  const firstRun = randomUUID();
  const { child, runsFile } = await startBridge(t, app, [firstRun]);

  const cancel = new ScriptedConversation([async () => false]);
  assert.equal(await new QuitCheckpoint(app, cancel).run('quit'), 'cancelled');
  assert.deepEqual(cancel.asked, [1]);
  assert.ok(app.holdsLock);
  assert.equal(child.exitCode, null);
  assert.equal((await app.owners.inspect()).length, 1);

  // A run starts while the dialog is open, so the checkpoint asks again with the new count.
  const confirm = new ScriptedConversation([
    async () => {
      await writeFile(runsFile, JSON.stringify([firstRun, randomUUID()]));
      return true;
    },
    async () => true,
  ]);
  assert.equal(await new QuitCheckpoint(app, confirm).run('quit'), 'stopped');
  assert.deepEqual(confirm.asked, [1, 2]);
  await exited(child);
  assert.equal(app.state.kind, 'stopped');
  assert.equal(app.holdsLock, false);
  assert.equal(await exists(join(profile, 'lifecycle.lock')), false);
});

test('quit still stops everything without asking when active work cannot be checked', async (t) => {
  const runtime = await fakeRuntime();
  const profile = await temporaryDirectory('heyhey-profile-');
  const app = supervisor(runtime, profile);
  t.after(() => app.shutdown());
  await app.start();
  // An owner that is alive (this test process) but does not answer.
  const silent = await listen(t);
  silent.server.close();
  await mkdir(join(profile, 'bridges'), { recursive: true });
  await writeFile(
    join(profile, 'bridges', `${randomUUID()}.json`),
    JSON.stringify({ pid: process.pid, port: silent.port }),
  );

  const conversation = new ScriptedConversation([]);
  assert.equal(await new QuitCheckpoint(app, conversation).run('quit'), 'stopped');
  assert.deepEqual(conversation.asked, []);
  assert.equal(app.state.kind, 'stopped');
  assert.equal(app.holdsLock, false);
});

test('recovery leaves live processes alone when their start time, marker or profile does not match', async () => {
  const runtime = await fakeRuntime();
  const profile = await temporaryDirectory('heyhey-profile-');
  const marker = childMarker(join(profile, 'another-profile'));
  const child = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], {
    env: childEnvironment(marker),
  });
  const app = supervisor(runtime, profile);
  try {
    const pid = child.pid;
    assert.ok(pid);
    const record = { service: 'ui', pid, marker } as const;
    const startedAt = await inspectChild(record);
    assert.ok(startedAt);
    for (const stale of [
      { ...record, startedAt: 'a different start time' },
      { ...record, startedAt, marker: childMarker(profile) },
      { ...record, startedAt },
    ]) {
      await app.profile.recordChildren([stale]);
      assert.equal(await app.start(), false);
      assert.equal(failure(app.state).code, 'CHILD_OWNERSHIP_UNVERIFIED');
      assert.deepEqual(await app.profile.readChildren(), [stale]);
      assert.equal(child.exitCode, null);
      assert.equal(child.signalCode, null);
    }
  } finally {
    child.kill('SIGKILL');
    await exited(child);
    await app.shutdown();
  }
});

test('a bridge storage refusal survives child exit with its macOS cause', async () => {
  const profile = await temporaryDirectory('heyhey-bridge-failure-');
  const child = new NativeChild(
    'bridge',
    process.execPath,
    [
      '-e',
      "process.send({kind:'storage-failed',code:'STORAGE_FAILURE',osStatus:-25308}, () => process.exit(1))",
    ],
    { cwd: profile, env: {}, onMessage() {} },
    join(profile, 'bridge.log'),
  );
  await child.start(profile);
  assert.equal(await child.waitForExit(5000), true);
  assert.throws(
    () => child.assertRunning(),
    (error: unknown) => {
      assert.deepEqual(safeStartupCause(error), { code: 'STORAGE_LOCKED', osStatus: -25308 });
      assert.match(String(error), /locked/i);
      return true;
    },
  );
});

test('quit leaves at once and does not wait on a shutdown that never finishes', async (t) => {
  const runtime = await fakeRuntime();
  const profile = await temporaryDirectory('heyhey-profile-');
  const app = supervisor(runtime, profile);
  t.after(() => app.shutdown());
  await app.start();
  // A setup step that is still running holds shutdown open indefinitely.
  const stuck = t.mock.method(app, 'shutdown', () => new Promise<void>(() => undefined));

  const left: string[] = [];
  const checkpoint = new QuitCheckpoint(
    app,
    {
      confirmInterrupt: async () => {
        throw new Error('No runs are active');
      },
      leaving: (reason) => left.push(reason),
    },
    50,
  );
  assert.equal(await checkpoint.run('quit'), 'stop-failed');
  assert.deepEqual(left, ['quit']);
  stuck.mock.restore();
});

test('startup stops before any service when child containment cannot be set up', async (t) => {
  const runtime = await fakeRuntime();
  const profile = await temporaryDirectory('heyhey-profile-');
  let attempts = 0;
  const app = supervisor(runtime, profile, null, async () => {
    attempts += 1;
    throw new ContainmentError('ASSIGN_APP', 5);
  });
  t.after(() => app.shutdown());

  assert.equal(await app.start(), false);
  // One retry, then startup fails with the specific cause.
  assert.equal(attempts, 2);
  const failed = failure(app.state);
  assert.equal(failed.code, 'CHILD_CONTAINMENT_UNAVAILABLE');
  assert.match(failed.message, /ASSIGN_APP:5/);
  assert.equal(startupView(app.state).failure?.code, 'CHILD_CONTAINMENT_UNAVAILABLE');

  // Nothing after containment ran: no ports chosen, no database, no service started.
  assert.equal(await exists(join(profile, 'ports.json')), false);
  assert.equal(await exists(join(profile, 'postgres')), false);
  assert.equal(await exists(join(profile, 'children.json')), false);
  assert.ok(app.state.kind === 'failed');
  assert.ok(Object.values(app.state.steps).every((step) => step.phase === 'waiting'));

  // The failed step and Windows error code are in the offline diagnostics.
  const containment = (await journal(failed.journalPath)).filter(
    (entry) => entry['event'] === 'local.native.containment',
  );
  assert.deepEqual(
    containment.map(({ outcome, attempt, step, windowsError }) => ({
      outcome,
      attempt,
      step,
      windowsError,
    })),
    [
      { outcome: 'failed', attempt: 1, step: 'ASSIGN_APP', windowsError: 5 },
      { outcome: 'failed', attempt: 2, step: 'ASSIGN_APP', windowsError: 5 },
    ],
  );

  // A failure is never remembered: Retry tries again from the start.
  assert.equal(await app.retry(), false);
  assert.equal(attempts, 4);
});

test('a later launch tries containment again, and a retry that succeeds lets startup go on', async (t) => {
  const runtime = await fakeRuntime();
  const profile = await temporaryDirectory('heyhey-profile-');
  const failing = supervisor(runtime, profile, null, async () => {
    throw new ContainmentError('CREATE_JOB', 1450);
  });
  assert.equal(await failing.start(), false);
  await failing.shutdown();

  let attempts = 0;
  const next = supervisor(runtime, profile, null, async () => {
    attempts += 1;
    if (attempts === 1) {
      throw new ContainmentError('CREATE_JOB', 1450);
    }
  });
  t.after(() => next.shutdown());
  assert.equal(await next.start(), false);
  assert.equal(attempts, 2);
  // Past containment, the fake runtime fails at its first native step as usual.
  assert.equal(failure(next.state).code, 'INITDB_FAILED');

  // Success is remembered for this launch: the app is already contained.
  assert.equal(await next.retry(), false);
  assert.equal(attempts, 2);
});

test('services stop one at a time, the bridge first and PostgreSQL last', async () => {
  const startup: NativeService[] = ['postgres', 'valkey', 'api', 'graph-search', 'bridge', 'ui'];
  const running = new Map(startup.map((service, index) => [service, index]));
  const completed: NativeService[] = [];

  await stopInShutdownOrder(running, async (service, index) => {
    // Later-started services take longer to stop, so stops that overlapped or ran out of order
    // would finish in a different order.
    await delay(10 * (index + 1));
    completed.push(service);
  });

  assert.deepEqual(completed, ['bridge', 'ui', 'graph-search', 'api', 'valkey', 'postgres']);
});
