import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StartupFailure } from '../src/native-supervisor.ts';
import { startupView } from '../src/startup-view.ts';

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

test('first launch shows the three First Launch steps as the work moves', () => {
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
  });
  assert.equal(downloading.heading, 'Setting up your workspace');
  assert.deepEqual(
    downloading.steps.map((step) => step.label),
    ['Initializing database', 'Downloading search model', 'Starting workspace'],
  );
  assert.deepEqual(statuses(downloading), [
    ['database', 'complete'],
    ['model', 'current'],
    ['workspace', 'waiting'],
  ]);
  assert.equal(downloading.steps[1]?.note, 'Runs once, needs internet');
  assert.equal(downloading.progress, '12.5 MB of 34.0 MB');
  assert.equal(downloading.stage, 'Downloading the search model');

  const migrating = startupView({
    kind: 'starting',
    stage: 'Migrating the workspace database',
    modelNeeded: true,
    detail: null,
  });
  assert.deepEqual(statuses(migrating), [
    ['database', 'current'],
    ['model', 'waiting'],
    ['workspace', 'waiting'],
  ]);
  assert.equal(migrating.stage, 'Migrating the workspace database');
  const opening = startupView({
    kind: 'starting',
    stage: 'Opening the workspace',
    modelNeeded: true,
    detail: null,
  });
  assert.deepEqual(statuses(opening), [
    ['database', 'complete'],
    ['model', 'complete'],
    ['workspace', 'current'],
  ]);
});

test('a launch with the verified model already present skips the download step', () => {
  const view = startupView({
    kind: 'starting',
    stage: 'Starting the Agent Bridge',
    modelNeeded: false,
    detail: null,
  });
  assert.deepEqual(statuses(view), [
    ['database', 'complete'],
    ['workspace', 'current'],
  ]);
  const ready = startupView({
    kind: 'ready',
    origin: 'http://localhost:4100',
    workspaceUrl: 'http://localhost:4100/local',
    modelDownloaded: false,
  });
  assert.equal(ready.ready, true);
  assert.deepEqual(statuses(ready), [
    ['database', 'complete'],
    ['workspace', 'complete'],
  ]);
});

test('a failure marks the step that failed and offers the prompt only after a retry fails', () => {
  const first = startupView({
    kind: 'failed',
    stage: 'Starting graph and search',
    modelNeeded: false,
    failure,
  });
  assert.deepEqual(statuses(first), [
    ['database', 'complete'],
    ['workspace', 'failed'],
  ]);
  assert.equal(first.ready, false);
  assert.equal(first.failure?.promptOffered, false);

  const retried = startupView({
    kind: 'failed',
    stage: 'Starting graph and search',
    modelNeeded: false,
    failure: { ...failure, attempt: 2 },
  });
  assert.equal(retried.failure?.promptOffered, true);

  const staleLock = startupView({
    kind: 'failed',
    stage: 'Locking the workspace data',
    modelNeeded: null,
    failure: { ...failure, attempt: 2, code: 'STALE_LIFECYCLE_LOCK', canCleanUp: true },
  });
  assert.deepEqual(statuses(staleLock), [
    ['database', 'failed'],
    ['workspace', 'waiting'],
  ]);
  assert.equal(staleLock.failure?.promptOffered, false);
});
