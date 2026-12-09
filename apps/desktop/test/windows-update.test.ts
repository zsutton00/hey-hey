import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { safeStartupCause } from '@hey-hey/cli/local-supervisor';
import {
  DesktopUpdate,
  offeredDesktopUpdate,
  stageWindowsInstaller,
  windowsPublisherCheck,
} from '../src/desktop-update.ts';
import { parseReleaseFeed, releaseFeed, type ReleaseTarget } from '../src/release-channel.ts';

const channel = new URL('https://staging.example.com/desktop/windows/releases.json');
const installerBytes = Buffer.from('signed installer bytes');
const installerUrl = 'https://staging.example.com/desktop/windows/HeyHey-Setup-1.4.0-win32-x64.exe';

function target(overrides: Partial<ReleaseTarget> = {}): ReleaseTarget {
  return {
    version: '1.4.0',
    name: '1.4.0',
    pub_date: '2026-12-06T00:00:00.000Z',
    url: installerUrl,
    size: installerBytes.length,
    sha256: createHash('sha256').update(installerBytes).digest('hex'),
    platform: 'win32-x64',
    ...overrides,
  };
}

/** The channel at the network boundary: each URL answers with its published body. */
function channelServer(files: Record<string, unknown>): typeof fetch {
  return async (input) => {
    const body = files[String(input)];
    if (body === undefined) {
      return new Response('missing', { status: 404 });
    }
    return new Response(Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body));
  };
}

async function stagingDirectory(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'heyhey-update-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, 'updates');
}

async function stage(t: TestContext, metadata: unknown, installer: Buffer = installerBytes) {
  const offered = offeredDesktopUpdate(channel, '1.3.0', { currentRelease: '1.4.0' });
  assert.ok(offered);
  const directory = await stagingDirectory(t);
  const verified: string[] = [];
  const staging = stageWindowsInstaller(offered, {
    directory,
    fetch: channelServer({ [offered.feed.href]: metadata, [installerUrl]: installer }),
    verifyPublisher: async (path) => {
      verified.push(path);
    },
  });
  return { staging, directory, verified };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => assert.fail('The update was accepted'),
    (cause: unknown) => cause,
  );
  return safeStartupCause(error).code;
}

test('the channel offers the exact newer version from its pinned metadata', () => {
  const offered = offeredDesktopUpdate(channel, '1.3.9', { currentRelease: '1.4.0' });
  assert.equal(offered?.version, '1.4.0');
  assert.equal(
    offered?.feed.href,
    'https://staging.example.com/desktop/windows/releases-1.4.0.json',
  );
  assert.equal(offeredDesktopUpdate(channel, '1.4.0', { currentRelease: '1.4.0' }), null);
  assert.equal(offeredDesktopUpdate(channel, '1.10.0', { currentRelease: '1.4.0' }), null);
});

test('a valid Windows release is staged only after its size, digest and publisher match', async (t) => {
  const { staging, directory, verified } = await stage(t, releaseFeed(target()));
  const installer = await staging;

  assert.equal(installer, join(directory, 'HeyHey-Setup-1.4.0-win32-x64.exe'));
  assert.deepEqual(await readFile(installer), installerBytes);
  assert.deepEqual(verified, [installer]);
  assert.deepEqual(await readdir(directory), ['HeyHey-Setup-1.4.0-win32-x64.exe']);
});

test('wrong-platform, stale, malformed and off-channel releases are refused before download', async (t) => {
  const macFeed = { currentRelease: '1.4.0', releases: [{ version: '1.4.0', updateTo: target() }] };
  delete (macFeed.releases[0]!.updateTo as Partial<ReleaseTarget>).platform;
  const cases: [unknown, string][] = [
    [macFeed, 'UPDATE_PLATFORM_MISMATCH'],
    [releaseFeed(target({ platform: 'darwin-arm64' })), 'UPDATE_PLATFORM_MISMATCH'],
    [releaseFeed(target({ version: '1.3.5', name: '1.3.5' })), 'RELEASE_MISMATCH'],
    [releaseFeed(target({ sha256: 'not-a-digest' })), 'UPDATE_METADATA_INVALID'],
    [
      releaseFeed(target({ url: installerUrl.replace('https:', 'http:') })),
      'UPDATE_LOCATION_UNTRUSTED',
    ],
    [
      releaseFeed(target({ url: 'https://elsewhere.example.com/HeyHey.exe' })),
      'UPDATE_LOCATION_UNTRUSTED',
    ],
    [{ currentRelease: '1.4.0' }, 'UPDATE_METADATA_INVALID'],
  ];
  for (const [metadata, code] of cases) {
    const { staging, directory, verified } = await stage(t, metadata);
    assert.equal(await refusal(staging), code);
    assert.deepEqual(verified, []);
    await assert.rejects(readdir(directory), { code: 'ENOENT' });
  }
});

test('a changed, truncated or oversized installer never reaches the publisher check', async (t) => {
  const tampered = Buffer.from(installerBytes);
  tampered[0] = tampered[0]! ^ 1;
  const cases: [Buffer, string][] = [
    [tampered, 'UPDATE_DIGEST_MISMATCH'],
    [installerBytes.subarray(1), 'UPDATE_SIZE_MISMATCH'],
    [Buffer.concat([installerBytes, Buffer.from('x')]), 'UPDATE_SIZE_MISMATCH'],
  ];
  for (const [bytes, code] of cases) {
    const { staging, directory, verified } = await stage(t, releaseFeed(target()), bytes);
    assert.equal(await refusal(staging), code);
    assert.deepEqual(verified, []);
    await assert.rejects(readdir(directory), { code: 'ENOENT' });
  }
});

const githubChannel = new URL(
  'https://github.com/owner/repo/releases/download/windows-latest/releases.json',
);
const githubInstaller =
  'https://github.com/owner/repo/releases/download/windows-latest/HeyHey-Setup-1.4.0-win32-x64.exe';

/** GitHub answers release downloads with a redirect to its asset host; fetch reports the end. */
function githubServer(files: Record<string, unknown>, assetHost: string): typeof fetch {
  return async (input) => {
    const body = files[String(input)];
    if (body === undefined) {
      return new Response('missing', { status: 404 });
    }
    const response = new Response(
      Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
    );
    Object.defineProperty(response, 'url', { value: `${assetHost}/asset?token=redirected` });
    return response;
  };
}

async function stageFromGitHub(t: TestContext, metadata: unknown, assetHost: string) {
  const offered = offeredDesktopUpdate(githubChannel, '1.3.0', { currentRelease: '1.4.0' });
  assert.ok(offered);
  return stageWindowsInstaller(offered, {
    directory: await stagingDirectory(t),
    fetch: githubServer(
      { [offered.feed.href]: metadata, [githubInstaller]: installerBytes },
      assetHost,
    ),
    verifyPublisher: async () => undefined,
  });
}

test('a GitHub release is staged through its download redirect, within its own release', async (t) => {
  const assets = 'https://release-assets.githubusercontent.com';
  const staged = await stageFromGitHub(
    t,
    releaseFeed(target({ url: githubInstaller })),
    assets,
  );
  assert.deepEqual(await readFile(staged), installerBytes);

  const otherReleases = [
    'https://github.com/owner/repo/releases/download/windows-v1.4.0/HeyHey-Setup-1.4.0-win32-x64.exe',
    'https://github.com/owner/repo/releases/download/mac-latest/HeyHey-Setup-1.4.0-win32-x64.exe',
    'https://github.com/other/repo/releases/download/windows-latest/HeyHey-Setup-1.4.0-win32-x64.exe',
  ];
  for (const url of otherReleases) {
    assert.equal(
      await refusal(stageFromGitHub(t, releaseFeed(target({ url })), assets)),
      'UPDATE_LOCATION_UNTRUSTED',
    );
  }
  assert.equal(
    await refusal(
      stageFromGitHub(t, releaseFeed(target({ url: githubInstaller })), 'http://insecure.example.com'),
    ),
    'UPDATE_LOCATION_UNTRUSTED',
  );
});

test('an untrusted publisher discards the installer and the update never installs', async (t) => {
  const offered = offeredDesktopUpdate(channel, '1.3.0', { currentRelease: '1.4.0' });
  assert.ok(offered);
  const directory = await stagingDirectory(t);
  const check = windowsPublisherCheck(
    async () => 'NotSigned|Valid|False\r\n',
    'C:\\App\\Hey Hey.exe',
  );
  const failures: [string, boolean][] = [];
  const update = new DesktopUpdate<string>({
    check: async () => offered,
    offer: async () => true,
    checkpoint: async () => 'stopped',
    download: (pending) =>
      stageWindowsInstaller(pending, {
        directory,
        fetch: channelServer({
          [pending.feed.href]: releaseFeed(target()),
          [installerUrl]: installerBytes,
        }),
        verifyPublisher: check,
      }),
    install: () => assert.fail('An untrusted installer was launched'),
    failed: (error, workspaceStopped) => {
      failures.push([safeStartupCause(error).code, workspaceStopped]);
    },
  });

  await update.run();
  assert.deepEqual(failures, [['UPDATE_PUBLISHER_UNTRUSTED', true]]);
  await assert.rejects(readdir(directory), { code: 'ENOENT' });
});

test('the publisher check accepts only two valid signatures from the same signer', async () => {
  const installer =
    "C:\\Users\\O'Neil\\AppData\\Local\\HeyHey\\updates\\HeyHey-Setup-1.4.0-win32-x64.exe";
  let script = '';
  await windowsPublisherCheck(async (args) => {
    script = args.at(-1)!;
    return 'Valid|Valid|True\r\n';
  }, 'C:\\App\\Hey Hey.exe')(installer);
  assert.match(script, /-LiteralPath 'C:\\Users\\O''Neil\\/);

  for (const output of ['Valid|Valid|False', 'HashMismatch|Valid|True', 'Valid|NotSigned|False']) {
    const check = windowsPublisherCheck(async () => output, 'C:\\App\\Hey Hey.exe');
    assert.equal(await refusal(check(installer)), 'UPDATE_PUBLISHER_UNTRUSTED');
  }
});

test('declining the update or the run interruption leaves the workspace running', async () => {
  const events: string[] = [];
  for (const [consent, outcome] of [
    [false, 'stopped'],
    [true, 'cancelled'],
  ] as const) {
    await new DesktopUpdate<string>({
      check: async () => offeredDesktopUpdate(channel, '1.3.0', { currentRelease: '1.4.0' }),
      offer: async () => consent,
      checkpoint: async () => {
        events.push('checkpoint');
        return outcome;
      },
      download: async () => assert.fail('Downloaded without consent and shutdown'),
      install: () => assert.fail('Installed without consent and shutdown'),
      failed: assert.fail,
    }).run();
  }
  assert.deepEqual(events, ['checkpoint']);
});

test('feeds published before the platform field still read as Mac releases', () => {
  // The shape scripts/release.mjs has published for every Mac release so far.
  const published = {
    currentRelease: '0.9.2',
    releases: [
      {
        version: '0.9.2',
        updateTo: {
          version: '0.9.2',
          name: '0.9.2',
          pub_date: '2026-10-01T00:00:00.000Z',
          url: 'https://github.com/owner/repo/releases/download/mac-latest/Hey-Hey-0.9.2-arm64-mac.zip',
          size: 123456789,
          sha256: 'a'.repeat(64),
        },
      },
    ],
  };
  const feed = parseReleaseFeed(
    published,
    new URL('https://github.com/owner/repo/releases/download/mac-latest/releases.json'),
  );
  assert.equal(feed.releases[0].updateTo.platform, undefined);
  assert.equal(
    offeredDesktopUpdate(new URL('https://github.com/x/releases.json'), '0.9.1', published)
      ?.version,
    '0.9.2',
  );
});
