import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StartupFailure } from '../src/native-supervisor.ts';
import { startupView } from '../src/startup-view.ts';
import { idleServiceSteps, type ServiceSteps } from '../src/service-steps.ts';

const failure: StartupFailure = {
  code: 'CHILD_EXITED',
  message: 'Starting graph and search: graph-search stopped unexpectedly (exit code 1).',
  attemptId: '8c1f1e7e-9f52-4a51-9e8f-1d8f4d7f3b11',
  sessionId: '0e0f3c5b-4c2e-4d4b-8f0c-2d0c8f6b9a21',
  attempt: 1,
  journalPath: '/profile/diagnostics/startup.jsonl',
  evidenceSaved: true,
  canCleanUp: false,
};

const statuses = (view: ReturnType<typeof startupView>) =>
  view.steps.map((step) => [step.id, step.status]);

/** Service progress as the supervisor reports it: every step waits unless a test says otherwise. */
function services(progress: Partial<ServiceSteps>): ServiceSteps {
  return { ...idleServiceSteps(), ...progress };
}

const apiReady = { phase: 'ready', startedAt: 1_000 } as const;
const graphReady = { phase: 'ready', startedAt: 2_000 } as const;

test('first launch gives each startup step its own row, in start order, as each step reports', () => {
  const downloading = startupView({
    kind: 'starting',
    stage: 'Downloading the search model',
    modelNeeded: true,
    detail: {
      kind: 'model',
      label: 'model_quantized.onnx',
      bytesDone: 12_500_000,
      bytesTotal: 34_000_000,
      percent: 36,
    },
    steps: services({}),
  });
  assert.equal(downloading.heading, 'Setting up your workspace');
  assert.deepEqual(
    downloading.steps.map((step) => step.label),
    [
      'Initializing database',
      'Downloading search model',
      'Starting API',
      'Starting graph search',
      'Starting agent bridge',
      'Opening workspace',
    ],
  );
  assert.deepEqual(statuses(downloading), [
    ['database', 'complete'],
    ['model', 'current'],
    ['api', 'waiting'],
    ['graph-search', 'waiting'],
    ['bridge', 'waiting'],
    ['workspace', 'waiting'],
  ]);
  assert.equal(downloading.progress, '12.5 MB of 34.0 MB');
  assert.equal(downloading.stage, 'Downloading the search model');

  // A started step is in progress with its start time; it is not complete until it reports ready.
  const apiRunning = startupView({
    kind: 'starting',
    stage: 'Starting the private API',
    modelNeeded: true,
    detail: null,
    steps: services({ api: { phase: 'started', startedAt: 1_000 } }),
  });
  assert.deepEqual(statuses(apiRunning), [
    ['database', 'complete'],
    ['model', 'complete'],
    ['api', 'current'],
    ['graph-search', 'waiting'],
    ['bridge', 'waiting'],
    ['workspace', 'waiting'],
  ]);
  assert.equal(apiRunning.steps[2]?.startedAt, 1_000);

  // The agent bridge row completes when the bridge reports ready for setup.
  const bridgeRunning = startupView({
    kind: 'starting',
    stage: 'Starting the Agent Bridge',
    modelNeeded: true,
    detail: null,
    steps: services({
      api: apiReady,
      'graph-search': graphReady,
      bridge: { phase: 'started', startedAt: 3_000 },
    }),
  });
  assert.deepEqual(statuses(bridgeRunning), [
    ['database', 'complete'],
    ['model', 'complete'],
    ['api', 'complete'],
    ['graph-search', 'complete'],
    ['bridge', 'current'],
    ['workspace', 'waiting'],
  ]);
});

test('a launch with the verified model already present skips the download row', () => {
  const running = startupView({
    kind: 'starting',
    stage: 'Starting the Agent Bridge',
    modelNeeded: false,
    detail: null,
    steps: services({
      api: apiReady,
      'graph-search': graphReady,
      bridge: { phase: 'started', startedAt: 3_000 },
    }),
  });
  assert.deepEqual(statuses(running), [
    ['database', 'complete'],
    ['api', 'complete'],
    ['graph-search', 'complete'],
    ['bridge', 'current'],
    ['workspace', 'waiting'],
  ]);

  const finished = startupView({
    kind: 'ready',
    origin: 'http://localhost:4100',
    workspaceUrl: 'http://localhost:4100/local',
    modelDownloaded: false,
  });
  assert.equal(finished.ready, true);
  assert.deepEqual(statuses(finished), [
    ['database', 'complete'],
    ['api', 'complete'],
    ['graph-search', 'complete'],
    ['bridge', 'complete'],
    ['workspace', 'complete'],
  ]);
});

test('a failed step is marked failed, no row stays in progress, and the prompt waits for a retry', () => {
  const first = startupView({
    kind: 'failed',
    stage: 'Starting graph and search',
    modelNeeded: false,
    failure,
    steps: services({ api: apiReady, 'graph-search': { phase: 'failed', startedAt: 2_000 } }),
  });
  assert.deepEqual(statuses(first), [
    ['database', 'complete'],
    ['api', 'complete'],
    ['graph-search', 'failed'],
    ['bridge', 'waiting'],
    ['workspace', 'waiting'],
  ]);
  assert.equal(first.ready, false);
  assert.equal(first.failure?.promptOffered, false);

  const retried = startupView({
    kind: 'failed',
    stage: 'Starting graph and search',
    modelNeeded: false,
    failure: { ...failure, attempt: 2 },
    steps: services({ api: apiReady, 'graph-search': { phase: 'failed', startedAt: 2_000 } }),
  });
  assert.equal(retried.failure?.promptOffered, true);

  const staleLock = startupView({
    kind: 'failed',
    stage: 'Locking the workspace data',
    modelNeeded: null,
    failure: { ...failure, attempt: 2, code: 'STALE_LIFECYCLE_LOCK', canCleanUp: true },
    steps: services({}),
  });
  assert.deepEqual(statuses(staleLock), [
    ['database', 'failed'],
    ['api', 'waiting'],
    ['graph-search', 'waiting'],
    ['bridge', 'waiting'],
    ['workspace', 'waiting'],
  ]);
  assert.equal(staleLock.failure?.promptOffered, false);
});
