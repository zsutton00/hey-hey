import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { offeredDesktopUpdate, stageWindowsInstaller } from '../src/desktop-update.ts';
import {
  publishGitHubRelease,
  publishRelease,
  requireUnusedGitHubVersion,
  writeReleaseMetadata,
} from '../scripts/windows-channel.mjs';

const STAGING = 'https://staging.example.com/desktop/windows/releases.json';
const PRODUCTION = 'https://example.com/desktop/windows/releases.json';

async function workspace(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'heyhey-channel-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** A signed candidate as the Windows release build leaves it: the installer and build.json. */
async function candidate(root: string, version: string, bytes = `installer ${version}`) {
  const directory = await mkdtemp(join(root, `candidate-${version}-`));
  const installer = `HeyHey-Setup-${version}-win32-x64.exe`;
  await writeFile(join(directory, installer), bytes);
  await writeFile(
    join(directory, 'build.json'),
    JSON.stringify({
      version,
      revision: 'abc123',
      platform: 'win32-x64',
      installer,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }),
  );
  return directory;
}

/** Serves the channel directory at the channel URL's directory, as host nginx does. */
function served(channelUrl: string, directory: string, missing: string[] = []): typeof fetch {
  const base = new URL('./', channelUrl).href;
  return async (input) => {
    const url = String(input);
    const name = url.startsWith(base) ? url.slice(base.length) : '';
    if (!name || name.includes('/') || missing.includes(name)) {
      return new Response('not found', { status: 404 });
    }
    try {
      return new Response(new Uint8Array(await readFile(join(directory, name))));
    } catch {
      return new Response('not found', { status: 404 });
    }
  };
}

async function release(root: string, version: string, channel = STAGING, bytes?: string) {
  const destination = join(await mkdtemp(join(root, 'release-')), version);
  await writeReleaseMetadata(await candidate(root, version, bytes), channel, destination);
  return destination;
}

async function pointer(channelDirectory: string): Promise<unknown> {
  return JSON.parse(await readFile(join(channelDirectory, 'releases.json'), 'utf8'));
}

test('a published release is offered by the updater and installs from the same channel', async (t) => {
  const root = await workspace(t);
  const channel = join(root, 'channel');
  await mkdir(channel);
  const fetcher = served(STAGING, channel);

  assert.equal(
    await publishRelease(await release(root, '1.4.0'), channel, STAGING, { fetch: fetcher }),
    'advanced',
  );

  const offered = offeredDesktopUpdate(new URL(STAGING), '1.3.0', await pointer(channel));
  assert.equal(offered?.version, '1.4.0');
  const installer = await stageWindowsInstaller(offered!, {
    directory: join(root, 'updates'),
    fetch: fetcher,
    verifyPublisher: async () => undefined,
  });
  assert.equal(await readFile(installer, 'utf8'), 'installer 1.4.0');
});

test('staging and production metadata describe the same installer bytes on their own origins', async (t) => {
  const root = await workspace(t);
  const signed = await candidate(root, '1.4.0');
  const staging = await writeReleaseMetadata(signed, STAGING, join(root, 'staging'));
  const production = await writeReleaseMetadata(signed, PRODUCTION, join(root, 'production'));

  assert.equal(staging.sha256, production.sha256);
  assert.equal(staging.size, production.size);
  assert.equal(new URL(staging.url).origin, 'https://staging.example.com');
  assert.equal(new URL(production.url).origin, 'https://example.com');
});

test('a release that is not retrievable never advances the pointer, and a retry completes it', async (t) => {
  const root = await workspace(t);
  const channel = join(root, 'channel');
  await mkdir(channel);
  await publishRelease(await release(root, '1.4.0'), channel, STAGING, {
    fetch: served(STAGING, channel),
  });
  const before = await pointer(channel);
  const next = await release(root, '1.5.0');

  await assert.rejects(
    publishRelease(next, channel, STAGING, {
      fetch: served(STAGING, channel, ['HeyHey-Setup-1.5.0-win32-x64.exe']),
    }),
    { code: 'RELEASE_NOT_RETRIEVABLE' },
  );
  assert.deepEqual(await pointer(channel), before);

  assert.equal(
    await publishRelease(next, channel, STAGING, { fetch: served(STAGING, channel) }),
    'advanced',
  );
  assert.equal(
    await publishRelease(next, channel, STAGING, { fetch: served(STAGING, channel) }),
    'unchanged',
  );
  assert.equal(((await pointer(channel)) as { currentRelease: string }).currentRelease, '1.5.0');
});

test('conflicting content and older versions are refused and the last complete release stays', async (t) => {
  const root = await workspace(t);
  const channel = join(root, 'channel');
  await mkdir(channel);
  const fetcher = served(STAGING, channel);
  await publishRelease(await release(root, '1.5.0'), channel, STAGING, { fetch: fetcher });
  const before = await pointer(channel);

  const rebuilt = await release(root, '1.5.0', STAGING, 'different bytes');
  await assert.rejects(publishRelease(rebuilt, channel, STAGING, { fetch: fetcher }), {
    code: 'RELEASE_CONFLICT',
  });
  await assert.rejects(
    publishRelease(await release(root, '1.4.9'), channel, STAGING, { fetch: fetcher }),
    {
      code: 'RELEASE_DOWNGRADE',
    },
  );
  assert.deepEqual(await pointer(channel), before);
  assert.equal(
    await readFile(join(channel, 'HeyHey-Setup-1.5.0-win32-x64.exe'), 'utf8'),
    'installer 1.5.0',
  );
});

/** Publishes from a separate process; it prints "ready" once only the pointer is left to replace. */
function publishInAnotherProcess(releaseDirectory: string, channelDirectory: string) {
  const script = `
    import { readFile } from 'node:fs/promises';
    import { publishRelease } from ${JSON.stringify(import.meta.resolve('../scripts/windows-channel.mjs'))};
    const [release, channel] = process.argv.slice(1);
    const fetch = async (input) => {
      const name = new URL(input).pathname.split('/').at(-1);
      const response = new Response(await readFile(channel + '/' + name));
      if (name.startsWith('releases-')) console.log('ready');
      return response;
    };
    publishRelease(release, channel, ${JSON.stringify(STAGING)}, { fetch }).then(
      (outcome) => console.log(outcome),
      (error) => console.log(error.code ?? error.message),
    );
  `;
  const child = spawn(process.execPath, [
    '--input-type=module',
    '--eval',
    script,
    releaseDirectory,
    channelDirectory,
  ]);
  let output = '';
  const ready = new Promise<void>((resolve) => {
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('ready')) {
        resolve();
      }
    });
  });
  const finished = new Promise<string>((resolve) => {
    child.on('close', () => resolve(output.trim().split('\n').at(-1) ?? ''));
  });
  return { child, ready, finished };
}

test('a publisher overlapping another process waits for it and never moves the pointer back', async (t) => {
  const root = await workspace(t);
  const channel = join(root, 'channel');
  await mkdir(channel);
  await publishRelease(await release(root, '1.0.0'), channel, STAGING, {
    fetch: served(STAGING, channel),
  });
  const newer = await release(root, '1.2.0');

  // Stand in for a publisher of 1.2.0 that is between its comparison and its replacement.
  const lock = new DatabaseSync(join(channel, '.releases.json.lock'));
  t.after(() => lock.close());
  lock.exec('BEGIN EXCLUSIVE');
  const older = publishInAnotherProcess(await release(root, '1.1.0'), channel);
  t.after(() => older.child.kill());
  await older.ready;
  await delay(500);
  assert.equal(((await pointer(channel)) as { currentRelease: string }).currentRelease, '1.0.0');
  await copyFile(join(newer, 'releases-1.2.0.json'), join(channel, 'releases.json'));
  lock.exec('COMMIT');

  assert.equal(await older.finished, 'RELEASE_DOWNGRADE');
  assert.equal(((await pointer(channel)) as { currentRelease: string }).currentRelease, '1.2.0');
});

test('metadata is generated only for an installer that matches its build record', async (t) => {
  const root = await workspace(t);
  const signed = await candidate(root, '1.4.0');
  await writeFile(join(signed, 'HeyHey-Setup-1.4.0-win32-x64.exe'), 'replaced after signing');
  await assert.rejects(writeReleaseMetadata(signed, STAGING, join(root, 'out')), {
    code: 'UPDATE_DIGEST_MISMATCH',
  });
});

const REPO = 'owner/repo';

/** GitHub at the boundary: releases hold named assets, served at public download URLs. */
function github() {
  const releases = new Map<string, Map<string, Buffer>>();
  const calls: string[][] = [];
  const failures = { replacement: '' };
  const gh = async (args: string[]) => {
    calls.push(args);
    const [, action, tag] = args;
    if (action === 'list') {
      return JSON.stringify([...releases.keys()]);
    }
    if (action === 'upload' && args.includes('--clobber') && basename(args[3]!) === failures.replacement) {
      // gh deletes the old asset before it uploads the new one.
      releases.get(tag!)!.delete(basename(args[3]!));
      failures.replacement = '';
      throw new Error('upload interrupted');
    }
    if (action === 'view') {
      const assets = releases.get(tag!);
      if (!assets) {
        throw new Error('release not found');
      }
      return JSON.stringify([...assets.keys()]);
    }
    const files = args.filter((arg, i) => i > 2 && !arg.startsWith('--') && args[i - 1] !== '--repo' && args[i - 1] !== '--target' && args[i - 1] !== '--title' && args[i - 1] !== '--notes');
    if (action === 'create') {
      releases.set(tag!, new Map());
    }
    for (const file of files) {
      releases.get(tag!)!.set(basename(file), await readFile(file));
    }
    return '';
  };
  const fetcher: typeof fetch = async (input) => {
    const [tag, name] = String(input).replace(`https://github.com/${REPO}/releases/download/`, '').split('/');
    const bytes = releases.get(tag!)?.get(name!);
    return bytes ? new Response(new Uint8Array(bytes)) : new Response('not found', { status: 404 });
  };
  return { releases, calls, failures, gh, fetch: fetcher };
}

const latest = (hub: ReturnType<typeof github>) => hub.releases.get('windows-latest')!;

test('a GitHub publish ends with the pointer and never touches the repository latest or tags', async (t) => {
  const root = await workspace(t);
  const hub = github();

  assert.equal(await publishGitHubRelease(await candidate(root, '1.4.0'), REPO, hub), '1.4.0');

  assert.deepEqual([...hub.releases.get('windows-v1.4.0')!.keys()].sort(), [
    'HeyHey-Setup-1.4.0-win32-x64.exe',
    'releases-1.4.0.json',
  ]);
  const uploaded = hub.calls.filter((c) => c[1] === 'upload' && c[2] === 'windows-latest');
  assert.deepEqual(
    uploaded.map((c) => basename(c[3]!)),
    ['HeyHey-Setup-1.4.0-win32-x64.exe', 'releases-1.4.0.json', 'HeyHey-Setup-win32-x64.exe', 'releases.json'],
  );
  const created = hub.calls.filter((c) => c[1] === 'create');
  assert.ok(created.length === 2 && created.every((c) => c.includes('--latest=false')));
  assert.ok(hub.calls.every((c) => !c.some((arg) => arg === '--latest' || arg === '--latest=true')));
  assert.deepEqual(latest(hub).get('HeyHey-Setup-win32-x64.exe'), latest(hub).get('HeyHey-Setup-1.4.0-win32-x64.exe'));

  const served = JSON.parse(latest(hub).get('releases.json')!.toString());
  assert.equal(served.currentRelease, '1.4.0');
  assert.equal(
    served.releases[0].updateTo.url,
    `https://github.com/${REPO}/releases/download/windows-latest/HeyHey-Setup-1.4.0-win32-x64.exe`,
  );
});

test('a GitHub publish refuses older versions and changed bytes, and an identical rerun changes nothing', async (t) => {
  const root = await workspace(t);
  const hub = github();
  await publishGitHubRelease(await candidate(root, '1.4.0'), REPO, hub);
  const pointer = latest(hub).get('releases.json')!;

  const before = hub.calls.length;
  await publishGitHubRelease(await candidate(root, '1.4.0'), REPO, hub);
  assert.deepEqual(latest(hub).get('releases.json'), pointer);
  assert.ok(hub.calls.slice(before).every((c) => c[1] !== 'create'));

  const older = hub.calls.length;
  await assert.rejects(publishGitHubRelease(await candidate(root, '1.3.0'), REPO, hub), {
    code: 'RELEASE_DOWNGRADE',
  });
  await assert.rejects(
    publishGitHubRelease(await candidate(root, '1.4.0', 'different bytes'), REPO, hub),
    { code: 'RELEASE_CONFLICT' },
  );
  assert.ok(hub.calls.slice(older).every((c) => c[1] === 'view' || c[1] === 'list'));
  assert.deepEqual(latest(hub).get('releases.json'), pointer);
});

test('an interrupted pointer replacement is never mistaken for a first publish', async (t) => {
  const root = await workspace(t);
  const hub = github();
  await publishGitHubRelease(await candidate(root, '1.4.0'), REPO, hub);

  hub.failures.replacement = 'releases.json';
  await assert.rejects(publishGitHubRelease(await candidate(root, '1.5.0'), REPO, hub));
  assert.equal(latest(hub).has('releases.json'), false);

  await assert.rejects(publishGitHubRelease(await candidate(root, '1.3.0'), REPO, hub), {
    code: 'RELEASE_DOWNGRADE',
  });
  // The pointer comes back at the newest durable release, never an older one.
  assert.equal(JSON.parse(latest(hub).get('releases.json')!.toString()).currentRelease, '1.5.0');
});

test('a GitHub publish waits for fresh uploads to become downloadable', async (t) => {
  const root = await workspace(t);
  const hub = github();
  const pending = new Map<string, number>();
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('releases-1.4.0.json') && (pending.get(url) ?? 0) < 2) {
      pending.set(url, (pending.get(url) ?? 0) + 1);
      return new Response('not found', { status: 404 });
    }
    return hub.fetch(input, init);
  };

  await publishGitHubRelease(await candidate(root, '1.4.0'), REPO, {
    ...hub,
    fetch: fetcher,
    delayMs: 0,
  });

  assert.equal(JSON.parse(latest(hub).get('releases.json')!.toString()).currentRelease, '1.4.0');
});

test('a first GitHub publish never asks for a download address before its file exists', async (t) => {
  const root = await workspace(t);
  const hub = github();
  const early: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const [tag, name] = String(input)
      .replace(`https://github.com/${REPO}/releases/download/`, '')
      .split('/');
    if (!hub.releases.get(tag!)?.has(name!)) {
      early.push(`${tag}/${name}`);
    }
    return hub.fetch(input, init);
  };

  await publishGitHubRelease(await candidate(root, '1.4.0'), REPO, { ...hub, fetch: fetcher });

  assert.deepEqual(early, []);
});

test('a new candidate needs a version no Windows release has used', async (t) => {
  const root = await workspace(t);
  const hub = github();
  await requireUnusedGitHubVersion('1.4.0', REPO, hub);
  await publishGitHubRelease(await candidate(root, '1.4.0'), REPO, hub);
  await publishGitHubRelease(await candidate(root, '1.6.0'), REPO, hub);

  const before = hub.calls.length;
  await assert.rejects(requireUnusedGitHubVersion('1.6.0', REPO, hub), {
    code: 'RELEASE_CONFLICT',
    message: /1\.6\.0 .*windows-v1\.6\.0.*newer than 1\.6\.0/,
  });
  await assert.rejects(requireUnusedGitHubVersion('1.4.0', REPO, hub), {
    code: 'RELEASE_CONFLICT',
    message: /1\.4\.0 .*windows-v1\.4\.0.*newer than 1\.6\.0/,
  });
  await assert.rejects(requireUnusedGitHubVersion('1.5.0', REPO, hub), {
    code: 'RELEASE_DOWNGRADE',
    message: /1\.5\.0 .*newer than 1\.6\.0/,
  });
  await requireUnusedGitHubVersion('1.6.1', REPO, hub);
  assert.ok(hub.calls.slice(before).every((c) => c[1] === 'view' || c[1] === 'list'));
});

test('a version whose promotion stopped partway is used, and its own candidate still completes', async (t) => {
  const root = await workspace(t);
  const hub = github();
  await publishGitHubRelease(await candidate(root, '1.4.0'), REPO, hub);
  const pointer = latest(hub).get('releases.json')!;
  const signed = await candidate(root, '1.5.0');
  await publishGitHubRelease(signed, REPO, hub);
  latest(hub).set('releases.json', pointer);

  await assert.rejects(requireUnusedGitHubVersion('1.5.0', REPO, hub), {
    code: 'RELEASE_CONFLICT',
  });
  // Files left in windows-latest still conflict after the version's own release is deleted.
  const versionRelease = hub.releases.get('windows-v1.5.0')!;
  hub.releases.delete('windows-v1.5.0');
  await assert.rejects(requireUnusedGitHubVersion('1.5.0', REPO, hub), {
    code: 'RELEASE_CONFLICT',
  });
  hub.releases.set('windows-v1.5.0', versionRelease);

  assert.equal(await publishGitHubRelease(signed, REPO, hub), '1.5.0');
  assert.equal(JSON.parse(latest(hub).get('releases.json')!.toString()).currentRelease, '1.5.0');
});
