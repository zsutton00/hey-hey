import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { freeLoopbackPort } from '../src/profile.ts';
import { repository, temporaryDirectory } from './fake-runtime.ts';

const server = join(repository, 'apps/ui/docker/server.mjs');

async function serve(t: TestContext, env: Record<string, string>): Promise<string> {
  const port = await freeLoopbackPort();
  const child = spawn(process.execPath, [server], {
    env: { PATH: process.env['PATH'] ?? '', HOST: '127.0.0.1', PORT: String(port), ...env },
    stdio: 'ignore',
  });
  t.after(() => {
    child.kill('SIGKILL');
  });
  const origin = `http://127.0.0.1:${String(port)}`;
  for (let attempt = 0; attempt < 100; attempt++) {
    const healthy = await fetch(`${origin}/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (healthy) {
      return origin;
    }
    await delay(100);
  }
  throw new Error('The UI server did not start.');
}

async function distDirectory(): Promise<string> {
  const dist = join(await temporaryDirectory('heyhey-ui-dist-'), 'dist');
  await mkdir(dist);
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>Hey Hey</title>');
  return dist;
}

test('with RUNTIME_CONFIG_PATH the web server leaves the signed assets untouched', async (t) => {
  const dist = await distDirectory();
  const profile = await temporaryDirectory('heyhey-profile-');
  const configPath = join(profile, 'ui', 'runtime-config.js');
  const origin = await serve(t, {
    DIST_DIR: dist,
    RUNTIME_CONFIG_PATH: configPath,
    VITE_DEPLOYMENT: 'local',
    VITE_API_URL: '/api/v1',
    VITE_LOCAL_AGENT_PORT: '4101',
  });

  const served = await (await fetch(`${origin}/runtime-config.js`)).text();
  assert.match(served, /"deployment": "local"/);
  assert.match(served, /"localAgentPort": "4101"/);
  assert.equal(await readFile(configPath, 'utf8'), served);
  await assert.rejects(access(join(dist, 'runtime-config.js')));
});

test('without RUNTIME_CONFIG_PATH the web server keeps writing its config beside its assets', async (t) => {
  const dist = await distDirectory();
  const origin = await serve(t, { DIST_DIR: dist, VITE_DEPLOYMENT: 'hosted' });

  const served = await (await fetch(`${origin}/runtime-config.js`)).text();
  assert.match(served, /"deployment": "hosted"/);
  assert.equal(await readFile(join(dist, 'runtime-config.js'), 'utf8'), served);
});
