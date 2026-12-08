// Boots the real native stack from an empty profile, the way Hey Hey.app does, without the
// Electron window. Needs:
//   HEYHEY_DESKTOP_RUNTIME  a staged runtime from scripts/desktop-runtime/build.sh
//   HEYHEY_DESKTOP_MODEL    the pinned model files (apps/graph-search/scripts/fetch-model.sh)
// plus the built API (apps/api/dist) and UI (apps/ui/dist). Skipped when they are missing.
import assert from 'node:assert/strict';
import { ChildProcess, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { access, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import { basename, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  BundleInstallation,
  observeServerLogs,
  type ClipboardWriter,
  type ServerLogEntry,
} from '@hey-hey/cli/local-supervisor';
import {
  NativeSupervisor,
  type NativeSupervisorOptions,
  type SupervisorState,
} from '../src/native-supervisor.ts';
import { QuitCheckpoint, type QuitConversation } from '../src/quit-checkpoint.ts';
import { idleServiceSteps, SERVICE_STEPS } from '../src/service-steps.ts';
import { repository, temporaryDirectory } from './fake-runtime.ts';

const runtimeDirectory = process.env['HEYHEY_DESKTOP_RUNTIME'];
const modelSource = process.env['HEYHEY_DESKTOP_MODEL'];
const apiEntry = join(repository, 'apps/api/dist/main.js');
const uiDist = join(repository, 'apps/ui/dist');
const migrations = join(repository, 'apps/api/db/flyway');
const testBridge = fileURLToPath(new URL('./fixtures/test-bridge.mjs', import.meta.url));
const crashRunner = fileURLToPath(new URL('./fixtures/run-supervisor.ts', import.meta.url));
const clipboard: ClipboardWriter = {
  copy: async () => ({ copied: false, cause: 'test clipboard' }),
};

async function present(path: string | undefined): Promise<boolean> {
  return (
    path !== undefined &&
    (await access(path).then(
      () => true,
      () => false,
    ))
  );
}

const missing = [
  ...(!(await present(runtimeDirectory)) ? ['HEYHEY_DESKTOP_RUNTIME'] : []),
  ...(!(await present(modelSource)) ? ['HEYHEY_DESKTOP_MODEL'] : []),
  ...(!(await present(apiEntry)) ? ['apps/api/dist'] : []),
  ...(!(await present(uiDist)) ? ['apps/ui/dist'] : []),
];
const skip = missing.length > 0 ? `needs ${missing.join(', ')}` : false;

/** Serves the pinned model files and counts downloads; can serve corrupted bytes on request. */
async function modelFixture(t: TestContext) {
  const state = { downloads: 0, corrupt: false };
  const server = createHttpServer(async (request, response) => {
    state.downloads += 1;
    try {
      const content = await readFile(join(modelSource ?? '', basename(request.url ?? '')));
      response.end(state.corrupt ? Buffer.concat([content, Buffer.from('corrupted')]) : content);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { state, baseUrl: `http://127.0.0.1:${String(address.port)}` };
}

function options(profileDirectory: string, modelBaseUrl: string): NativeSupervisorOptions {
  assert.ok(runtimeDirectory);
  return {
    profileDirectory,
    runtimeDirectory,
    release: null,
    nodeExecutable: process.execPath,
    clipboard,
    modelBaseUrl,
    migrationsDirectory: migrations,
    uiDistDirectory: uiDist,
    workers: {
      api: { entrypoint: apiEntry, cwd: join(repository, 'apps/api') },
      ui: {
        entrypoint: join(repository, 'apps/ui/docker/server.mjs'),
        cwd: join(repository, 'apps/ui'),
      },
      cli: { entrypoint: testBridge, cwd: join(repository, 'apps/desktop') },
    },
  };
}

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

async function webPort(profile: string): Promise<number> {
  return JSON.parse(await readFile(join(profile, 'ports.json'), 'utf8')).web;
}

/**
 * Records every stage, whether the browser-facing port accepted connections at that stage, and
 * each service step's reported transitions in order, ending with the ready state.
 */
function watch(app: NativeSupervisor, profile: string) {
  const stages: string[] = [];
  const steps: string[] = [];
  const earlyIngress: Array<Promise<string | null>> = [];
  let previous = idleServiceSteps();
  app.on('change', (state: SupervisorState) => {
    if (state.kind === 'ready') {
      steps.push('ready');
    }
    if (state.kind === 'starting' || state.kind === 'failed') {
      for (const step of SERVICE_STEPS) {
        if (state.steps[step].phase !== previous[step].phase) {
          steps.push(`${step}:${state.steps[step].phase}`);
        }
      }
      previous = state.steps;
    }
    if (state.kind !== 'starting' || stages.at(-1) === state.stage) {
      return;
    }
    stages.push(state.stage);
    if (state.stage !== 'Opening the workspace') {
      const stage = state.stage;
      earlyIngress.push(
        webPort(profile).then(
          async (port) => ((await accepts(port)) ? stage : null),
          () => null,
        ),
      );
    }
  });
  return {
    stages,
    steps,
    async ingressBeforeReady(): Promise<string[]> {
      return (await Promise.all(earlyIngress)).filter((stage) => stage !== null);
    },
  };
}

const exec = promisify(execFile);

/** Runs SQL through the runtime's own psql; returns one string per result row. */
async function sql(
  profile: string,
  database: string,
  query: string,
  port: number,
): Promise<string[]> {
  const secrets = await new BundleInstallation(profile).secrets();
  const { stdout } = await exec(
    join(runtimeDirectory ?? '', 'postgres/bin/psql'),
    [
      '-XAtq',
      '-v',
      'ON_ERROR_STOP=1',
      '-h',
      '127.0.0.1',
      '-p',
      String(port),
      '-U',
      'postgres',
      '-d',
      database,
      '-c',
      query,
    ],
    { env: { PATH: '/usr/bin:/bin', PGPASSWORD: secrets.admin } },
  );
  return stdout.split('\n').filter((line) => line !== '');
}

/** The private PostgreSQL port changes every launch; read it from the running process's arguments. */
async function postgresPort(profile: string): Promise<number> {
  const pid = await readFile(join(profile, 'postgres', 'postmaster.pid'), 'utf8');
  return Number(pid.split('\n')[3]);
}

class Answers implements QuitConversation {
  readonly asked: number[] = [];
  private readonly replies: boolean[];

  constructor(replies: boolean[]) {
    this.replies = replies;
  }

  async confirmInterrupt(activeCount: number): Promise<boolean> {
    this.asked.push(activeCount);
    return this.replies.shift() ?? false;
  }
}

test(
  'the native workspace opens, survives restart and quits safely',
  { skip, timeout: 900_000 },
  async (t) => {
    const profile = await temporaryDirectory('heyhey-native-profile-');
    const model = await modelFixture(t);
    const first = new NativeSupervisor(options(profile, model.baseUrl));
    t.after(() => first.shutdown());
    const progress = watch(first, profile);

    // Empty profile: every phase runs, in order, and the browser-facing port opens last.
    assert.equal(await first.start(), true, JSON.stringify(first.state));
    assert.deepEqual(progress.stages, [
      'Locking the workspace data',
      'Cleaning up after an earlier run',
      'Validating the app bundle',
      'Preparing installation identity',
      'Initializing the database',
      'Starting PostgreSQL',
      'Starting Valkey',
      'Provisioning the application databases',
      'Migrating the workspace database',
      'Downloading the search model',
      'Starting the private API',
      'Starting graph and search',
      'Starting the Agent Bridge',
      'Opening the workspace',
    ]);
    // Each service reports started, then ready, in start order. The workspace completes before
    // the ready state, so its row is complete before the workspace opens.
    assert.deepEqual(progress.steps, [
      'api:started',
      'api:ready',
      'graph-search:started',
      'graph-search:ready',
      'bridge:started',
      'bridge:ready',
      'workspace:started',
      'workspace:ready',
      'ready',
    ]);
    assert.deepEqual(await progress.ingressBeforeReady(), []);
    assert.equal(first.state.kind, 'ready');
    assert.ok(model.state.downloads > 0);
    const { origin, workspaceUrl } = first.state;

    // The shell opens Get Started with an installation-issued, single-use browser session.
    const setup = new URL(workspaceUrl);
    assert.equal(setup.origin, origin);
    assert.equal(setup.pathname, '/local');
    const handoffToken = new URLSearchParams(setup.hash.slice(1)).get('handoff');
    assert.ok(handoffToken);
    const exchange = (fetchSite = 'same-origin') =>
      fetch(`${origin}/api/v1/auth/local/handoff`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'sec-fetch-site': fetchSite },
        body: JSON.stringify({ handoffToken }),
      });
    assert.equal((await exchange('cross-site')).status, 401);
    const session = await exchange();
    assert.equal(session.status, 200);
    assert.ok(session.headers.getSetCookie().some((cookie) => /httponly/i.test(cookie)));
    assert.equal((await exchange()).status, 401);

    const page = await fetch(`${origin}/local`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<html/i);
    assert.equal((await fetch(`${origin}/api/v1/auth/jwks`)).status, 200);
    assert.equal((await fetch(`${origin}/socket.io/?EIO=4&transport=polling`)).status, 200);

    // Both migration paths finished: the desktop history holds the newest shipped migration.
    const port = await postgresPort(profile);
    const newest = (await readdir(migrations, { recursive: true }))
      .map((file) => basename(file))
      .filter((file) => /^V.*\.sql$/.test(file))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .at(-1);
    const applied = await sql(
      profile,
      'heyhey',
      'SELECT name FROM heyhey_desktop_migrations.applied',
      port,
    );
    assert.ok(
      applied.some((name) => name.includes(newest ?? '<none>')),
      `missing ${String(newest)}`,
    );
    await sql(
      profile,
      'heyhey',
      "CREATE TABLE persistence_check (value text); INSERT INTO persistence_check VALUES ('kept')",
      port,
    );
    await sql(
      profile,
      'heyhey_graph_search',
      "CREATE TABLE persistence_check (value text); INSERT INTO persistence_check VALUES ('kept')",
      port,
    );

    // A competing instance cannot start against the same data.
    const competitor = new NativeSupervisor(options(profile, model.baseUrl));
    t.after(() => competitor.shutdown());
    assert.equal(await competitor.start(), false);
    assert.equal(
      competitor.state.kind === 'failed' && competitor.state.failure.code,
      'STORAGE_LOCKED',
    );

    // Quit: cancelling keeps every service; confirming stops them in reverse dependency order.
    await writeFile(join(profile, 'test-runs.json'), JSON.stringify([randomUUID()]));
    const cancel = new Answers([false]);
    assert.equal(await new QuitCheckpoint(first, cancel).run('quit'), 'cancelled');
    assert.deepEqual(cancel.asked, [1]);
    assert.equal((await fetch(`${origin}/health`)).status, 200);
    assert.equal((await fetch(`${origin}/api/v1/auth/jwks`)).status, 200);

    // Each process's actual exit, and whether the lock was still held at that moment.
    const exited: Array<{ service: string; locked: boolean }> = [];
    const lockPath = join(profile, 'lifecycle.lock');
    const unsubscribe = observeServerLogs({
      append(entry: ServerLogEntry) {
        if (entry.event === 'local.native.child_exited' && typeof entry['service'] === 'string') {
          exited.push({ service: entry['service'], locked: existsSync(lockPath) });
        }
      },
    });
    assert.equal(await new QuitCheckpoint(first, new Answers([true])).run('quit'), 'stopped');
    unsubscribe();
    assert.deepEqual(
      exited.map(({ service }) => service),
      ['bridge', 'ui', 'graph-search', 'api', 'valkey', 'postgres'],
    );
    assert.ok(exited.every(({ locked }) => locked));
    assert.equal(await accepts(await webPort(profile)), false);
    await assert.rejects(access(lockPath));

    // Relaunch reuses the verified model and keeps the data.
    await writeFile(join(profile, 'test-runs.json'), '[]');
    model.state.downloads = 0;
    const second = new NativeSupervisor(options(profile, model.baseUrl));
    t.after(() => second.shutdown());
    const relaunch = watch(second, profile);
    assert.equal(await second.start(), true, JSON.stringify(second.state));
    assert.equal(model.state.downloads, 0);
    assert.ok(!relaunch.stages.includes('Downloading the search model'));
    const again = await postgresPort(profile);
    assert.deepEqual(await sql(profile, 'heyhey', 'SELECT value FROM persistence_check', again), [
      'kept',
    ]);
    assert.deepEqual(
      await sql(profile, 'heyhey_graph_search', 'SELECT value FROM persistence_check', again),
      ['kept'],
    );
    assert.equal(await new QuitCheckpoint(second, new Answers([])).run('quit'), 'stopped');
  },
);

test(
  'failed startup keeps the workspace closed and retry recovers',
  { skip, timeout: 900_000 },
  async (t) => {
    const profile = await temporaryDirectory('heyhey-native-profile-');
    const model = await modelFixture(t);
    const app = new NativeSupervisor(options(profile, model.baseUrl));
    t.after(() => app.shutdown());

    // A corrupted download fails its checksum.
    model.state.corrupt = true;
    assert.equal(await app.start(), false);
    assert.equal(app.state.kind === 'failed' && app.state.stage, 'Downloading the search model');
    assert.equal(await accepts(await webPort(profile)), false);

    // Search passes its own readiness check and dies as the next dependency starts.
    model.state.corrupt = false;
    const port = await webPort(profile);
    const admitted: string[] = [];
    const probes: Promise<void>[] = [];
    const probe = setInterval(() => {
      for (const path of ['/local', '/api/v1/health', '/socket.io/?EIO=4&transport=polling']) {
        probes.push(
          fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(1_000) }).then(
            () => {
              admitted.push(path);
            },
            () => undefined,
          ),
        );
      }
    }, 100);
    t.after(() => clearInterval(probe));
    const readyStates: SupervisorState[] = [];
    let graphKilled = false;
    const killGraph = (state: SupervisorState) => {
      if (state.kind === 'ready') {
        readyStates.push(state);
      }
      // The stage is announced again as each step reports, so kill the graph service only once.
      if (
        state.kind === 'starting' &&
        state.stage === 'Starting the Agent Bridge' &&
        !graphKilled
      ) {
        graphKilled = true;
        const children = JSON.parse(readFileSync(join(profile, 'children.json'), 'utf8'));
        const graph = children.find(
          (child: { service: string }) => child.service === 'graph-search',
        );
        assert.ok(graph);
        process.kill(graph.pid, 'SIGKILL');
      }
    };
    app.on('change', killGraph);
    assert.equal(await app.retry(), false);
    app.off('change', killGraph);
    clearInterval(probe);
    await Promise.all(probes);
    assert.deepEqual(readyStates, []);
    assert.deepEqual(admitted, []);
    assert.equal(app.state.kind === 'failed' && app.state.failure.code, 'CHILD_EXITED');
    // The step that failed is marked failed; none is left in progress.
    const failedState = app.state;
    assert.ok(failedState.kind === 'failed');
    assert.ok(SERVICE_STEPS.every((step) => failedState.steps[step].phase !== 'started'));
    assert.equal(await accepts(await webPort(profile)), false);
    const prompt = await app.troubleshootingPrompt();
    assert.ok(prompt?.savedPath);

    assert.equal(await app.retry(), true, JSON.stringify(app.state));
    const saved = await app.profile.readChildren();
    const ui = saved.find((child) => child.service === 'ui');
    assert.ok(ui);
    // The UI ignores its stop message and every signal, so the stop can never be confirmed.
    const signals: string[] = [];
    const disconnect = ChildProcess.prototype.disconnect;
    const ignoreStop = t.mock.method(
      ChildProcess.prototype,
      'disconnect',
      function (this: ChildProcess) {
        if (this.pid === ui.pid) {
          signals.push('disconnect');
          return;
        }
        disconnect.call(this);
      },
    );
    const kill = ChildProcess.prototype.kill;
    const suppressExit = t.mock.method(
      ChildProcess.prototype,
      'kill',
      function (this: ChildProcess, signal?: NodeJS.Signals | number) {
        if (this.pid === ui.pid) {
          signals.push(String(signal));
          return true;
        }
        return kill.call(this, signal);
      },
    );
    const checkpoint = new QuitCheckpoint(app, {
      confirmInterrupt: async () => {
        throw new Error('No runs are active');
      },
    });
    try {
      assert.equal(await checkpoint.run('update'), 'stop-failed');
      // Its own stop message first, forced termination only after the bounded wait.
      assert.deepEqual(signals, ['disconnect', 'SIGKILL']);
      assert.ok(app.holdsLock);
      assert.deepEqual(await app.profile.readChildren(), saved);
      assert.equal(await accepts(port), false);
    } finally {
      ignoreStop.mock.restore();
      suppressExit.mock.restore();
    }
    assert.equal(await checkpoint.run('quit'), 'stopped');
    assert.equal(app.holdsLock, false);
  },
);

test(
  'after a crash the stale lock and leftover services are cleaned up without data loss',
  { skip, timeout: 900_000 },
  async (t) => {
    const profile = await temporaryDirectory('heyhey-native-profile-');
    const model = await modelFixture(t);
    const crashed = spawn(
      process.execPath,
      [crashRunner, JSON.stringify(options(profile, model.baseUrl))],
      {
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    );
    t.after(() => {
      if (crashed.exitCode === null && crashed.signalCode === null) {
        crashed.kill('SIGKILL');
      }
    });
    assert.ok(crashed.stdout);
    const output = createInterface({ input: crashed.stdout });
    let result: string | undefined;
    for await (const line of output) {
      if (line === 'ready' || line.startsWith('failed ')) {
        result = line;
        break;
      }
    }
    assert.equal(result, 'ready', result);
    const port = await postgresPort(profile);
    await sql(
      profile,
      'heyhey',
      "CREATE TABLE crash_check (value text); INSERT INTO crash_check VALUES ('kept')",
      port,
    );
    crashed.kill('SIGKILL');
    await new Promise((resolve) => crashed.once('exit', resolve));

    const app = new NativeSupervisor(options(profile, model.baseUrl));
    t.after(() => app.shutdown());
    assert.equal(await app.start(), false);
    assert.equal(app.state.kind === 'failed' && app.state.failure.canCleanUp, true);
    assert.equal(await app.cleanUpAndRetry(), true, JSON.stringify(app.state));
    const again = await postgresPort(profile);
    assert.deepEqual(await sql(profile, 'heyhey', 'SELECT value FROM crash_check', again), [
      'kept',
    ]);
    assert.equal(await new QuitCheckpoint(app, new Answers([])).run('quit'), 'stopped');
  },
);

test(
  'the embedded Bridge is ready for setup before a machine is connected or authorized',
  {
    skip:
      skip ||
      (!(await present(join(repository, 'apps/cli/dist/desktop-bridge.mjs'))) &&
        'needs the built desktop bridge'),
    timeout: 300_000,
  },
  async (t) => {
    const profile = await temporaryDirectory('heyhey-desktop-bridge-profile-');
    const model = await modelFixture(t);
    const configuration = options(profile, model.baseUrl);
    const app = new NativeSupervisor({
      ...configuration,
      workers: {
        ...configuration.workers,
        cli: {
          entrypoint: join(repository, 'apps/cli/dist/desktop-bridge.mjs'),
          cwd: join(repository, 'apps/cli'),
        },
      },
      onBridgeMessage: () => undefined,
    });
    t.after(() => app.shutdown());

    assert.equal(await app.start(), true, JSON.stringify(app.state));
    assert.equal(app.state.kind, 'ready');
    const setup = new URL(app.state.workspaceUrl);
    const handoffToken = new URLSearchParams(setup.hash.slice(1)).get('handoff');
    assert.ok(handoffToken);
    const session = await fetch(new URL('/api/v1/auth/local/handoff', setup), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: setup.origin,
        'sec-fetch-site': 'same-origin',
      },
      body: JSON.stringify({ handoffToken }),
    });
    assert.equal(session.status, 200);
    const { data } = await session.json();
    assert.equal(typeof data.accessToken, 'string');

    const saveName = async () => {
      const response = await fetch(new URL('/api/v1/auth/local/name', setup), {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: setup.origin,
          'sec-fetch-site': 'same-origin',
          authorization: `Bearer ${data.accessToken}`,
        },
        body: JSON.stringify({ name: 'Sam Example' }),
      });
      assert.equal(response.status, 200);
      return (await response.json()).data;
    };
    const first = await saveName();
    assert.equal(first.nameComplete, true);
    assert.equal(first.machineConnected, false);
    assert.equal(first.executionReady, false);
    assert.equal(typeof first.setupProjectId, 'string');
    const retry = await saveName();
    assert.equal(retry.setupProjectId, first.setupProjectId);
    assert.equal(await new QuitCheckpoint(app, new Answers([])).run('quit'), 'stopped');
  },
);
