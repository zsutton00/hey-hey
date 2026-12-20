import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { safeStartupCause } from '@hey-hey/cli/local-supervisor';
import {
  DesktopUpdate,
  desktopUpdateUrl,
  downloadDesktopUpdate,
  newestDesktopUpdate,
  offeredDesktopUpdate,
  updateFailureDetail,
} from '../src/desktop-update.ts';
import type { WriteAccessProbe } from '../src/desktop-update.ts';
import { DesktopProfile } from '../src/profile.ts';
import { parseReleaseFeed, pointerBuild } from '../src/release-channel.ts';

const channel = desktopUpdateUrl('https://downloads.example.com/mac/releases.json');
const update = { version: '1.10.0', feed: new URL('releases-1.10.0.json', channel) };

test('an available version resolves to its own feed and older releases are ignored', () => {
  assert.deepEqual(offeredDesktopUpdate(channel, '1.9.0', { currentRelease: '1.10.0' }), update);
  assert.equal(offeredDesktopUpdate(channel, '1.10.0', { currentRelease: '1.10.0' }), null);
  assert.equal(offeredDesktopUpdate(channel, '2.0.0', { currentRelease: '1.10.0' }), null);
  assert.throws(() => offeredDesktopUpdate(channel, '1.0.0', { currentRelease: '../bad' }));
});

const prereleaseChannel = desktopUpdateUrl(
  'https://downloads.example.com/mac-prerelease/releases.json',
);

function newest(current: string, released: string, prerelease?: string) {
  return newestDesktopUpdate(
    current,
    { channel, pointer: { currentRelease: released } },
    prerelease
      ? { channel: prereleaseChannel, pointer: { currentRelease: prerelease } }
      : undefined,
    (error) => assert.fail(String(error)),
  );
}

test('an opted-in install is offered the newer channel, preferring public on a tie', () => {
  assert.equal(
    newest('1.0.0', '1.1.0', '1.2.0')?.feed.href,
    'https://downloads.example.com/mac-prerelease/releases-1.2.0.json',
  );
  assert.equal(
    newest('1.0.0', '1.3.0', '1.2.0')?.feed.href,
    'https://downloads.example.com/mac/releases-1.3.0.json',
  );
  assert.equal(
    newest('1.0.0', '1.2.0', '1.2.0')?.feed.href,
    'https://downloads.example.com/mac/releases-1.2.0.json',
  );
});

test('neither channel downgrades an install that is on a pre-release', () => {
  assert.equal(newest('1.2.0', '1.1.0'), null);
  assert.equal(newest('1.2.0', '1.1.0', '1.2.0'), null);
});

function feedAt(version: string, build?: number) {
  return { currentRelease: version, releases: [{ version, updateTo: build ? { build } : {} }] };
}

test('a rebuild of the running version is offered, and an equal or older build is not', () => {
  const offered = offeredDesktopUpdate(channel, '1.4.0', feedAt('1.4.0', 213), 212);
  assert.equal(offered?.build, 213);
  assert.equal(offered?.feed.href, 'https://downloads.example.com/mac/releases-1.4.0.json');
  assert.equal(offeredDesktopUpdate(channel, '1.4.0', feedAt('1.4.0', 212), 212), null);
  assert.equal(offeredDesktopUpdate(channel, '1.4.0', feedAt('1.4.0', 211), 212), null);
  // A feed or app without a build is build 0, and a higher version is still offered.
  assert.equal(offeredDesktopUpdate(channel, '1.4.0', feedAt('1.4.0'), 0), null);
  assert.equal(offeredDesktopUpdate(channel, '1.4.0', feedAt('1.4.0', 1), 0)?.build, 1);
  assert.equal(offeredDesktopUpdate(channel, '1.3.0', feedAt('1.4.0'), 900)?.version, '1.4.0');
  assert.equal(offeredDesktopUpdate(channel, '1.4.0', feedAt('1.3.0', 999), 5), null);
});

test('builds decide between channels and never move a newer build backwards', () => {
  const choose = (installedBuild: number, released: number, prerelease?: number) =>
    newestDesktopUpdate(
      '1.4.0',
      { channel, pointer: feedAt('1.4.0', released) },
      prerelease === undefined
        ? undefined
        : { channel: prereleaseChannel, pointer: feedAt('1.4.0', prerelease) },
      (error) => assert.fail(String(error)),
      installedBuild,
    );

  assert.equal(choose(10, 20, 30)?.feed.href.includes('mac-prerelease'), true);
  assert.equal(choose(10, 30, 20)?.feed.href.includes('mac-prerelease'), false);
  assert.equal(choose(10, 30, 30)?.feed.href.includes('mac-prerelease'), false);
  // Pre-release updates turned off on a Mac running a newer pre-release build.
  assert.equal(choose(30, 20), null);
  assert.equal(choose(30, 20, 25), null);
});

test('an unreadable pre-release channel is reported and does not block public updates', () => {
  const unreadable = [
    { error: new Error('offline') },
    { channel: prereleaseChannel, pointer: { message: 'Not Found' } },
  ];
  for (const prerelease of unreadable) {
    const reported: unknown[] = [];
    const offered = newestDesktopUpdate(
      '1.0.0',
      { channel, pointer: { currentRelease: '1.1.0' } },
      prerelease,
      (error) => reported.push(error),
    );
    assert.equal(offered?.version, '1.1.0');
    assert.equal(reported.length, 1);
  }
});

test('cancelling with active runs never stages an update, and a later confirmation installs it', async () => {
  const events: string[] = [];
  let shutdownConfirmed = false;
  const updater = new DesktopUpdate({
    check: async () => update,
    offer: async () => true,
    checkpoint: async () => {
      events.push('checkpoint');
      return shutdownConfirmed ? 'stopped' : 'cancelled';
    },
    download: async (offered) => {
      events.push(offered.feed.href);
    },
    install: () => {
      events.push('install');
    },
    failed: assert.fail,
  });

  await updater.run();
  assert.deepEqual(events, ['checkpoint']);

  shutdownConfirmed = true;
  await Promise.all([updater.run(), updater.run()]);
  assert.deepEqual(events, ['checkpoint', 'checkpoint', update.feed.href, 'install']);
});

test('a download failure after shutdown invokes workspace recovery without installing', async () => {
  const failure = new Error('download refused');
  const failures: unknown[] = [];
  const updater = new DesktopUpdate({
    check: async () => update,
    offer: async () => true,
    checkpoint: async () => 'stopped',
    download: async () => {
      throw failure;
    },
    install: () => assert.fail('Failed download was installed'),
    failed: (error, workspaceStopped) => {
      failures.push({ error, workspaceStopped });
    },
  });

  await updater.run();
  assert.deepEqual(failures, [{ error: failure, workspaceStopped: true }]);
});

const pinnedFeed = {
  currentRelease: '1.10.0',
  releases: [
    {
      version: '1.10.0',
      updateTo: {
        version: '1.10.0',
        build: 213,
        name: '1.10.0',
        pub_date: '2026-12-09T00:00:00.000Z',
        url: 'https://downloads.example.com/mac/Hey-Hey-1.10.0-arm64.zip',
        size: 1234,
        sha256: 'a'.repeat(64),
      },
    },
  ],
};
const fetchPinned: typeof fetch = async () => Response.json(pinnedFeed);

test('the native updater is not given a version it could refuse a rebuild by', async () => {
  let feed: { url: string; serverType?: string } | undefined;
  const nativeUpdater = Object.assign(new EventEmitter(), {
    getFeedURL: () => update.feed.href,
    quitAndInstall: () => assert.fail('Native update installed unexpectedly'),
    setFeedURL: (options: { url: string; serverType?: string }) => {
      feed = options;
    },
    checkForUpdates: () => {
      nativeUpdater.emit('update-downloaded');
    },
  });

  await downloadDesktopUpdate(nativeUpdater, update, { fetch: fetchPinned });

  assert.equal(feed?.serverType, 'default');
  const metadata = await (await fetch(feed!.url)).json();
  assert.deepEqual(metadata, {
    url: pinnedFeed.releases[0]!.updateTo.url,
    name: '1.10.0',
    pub_date: '2026-12-09T00:00:00.000Z',
  });
});

test('a stalled native download releases the update and ignores a late completion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const nativeUpdater = Object.assign(new EventEmitter(), {
    getFeedURL: () => update.feed.href,
    setFeedURL: () => undefined,
    quitAndInstall: () => assert.fail('Native update installed unexpectedly'),
    checkForUpdates: t.mock.fn(),
  });
  const recover = t.mock.fn((_error: unknown, _workspaceStopped: boolean) => undefined);
  const install = t.mock.fn();
  const updater = new DesktopUpdate({
    check: async () => update,
    offer: async () => true,
    checkpoint: async () => 'stopped',
    download: (offered) =>
      downloadDesktopUpdate(nativeUpdater, offered, { fetch: fetchPinned, timeoutMs: 100 }),
    install,
    failed: recover,
  });

  const running = updater.run();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(nativeUpdater.checkForUpdates.mock.callCount(), 1);
  assert.equal(updater.inProgress, true);

  t.mock.timers.tick(100);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(recover.mock.callCount(), 1);
  await running;
  assert.equal(updater.inProgress, false);
  const [error, workspaceStopped] = recover.mock.calls[0]!.arguments;
  assert.equal(safeStartupCause(error).code, 'ETIMEDOUT');
  assert.equal(workspaceStopped, true);
  assert.equal(nativeUpdater.listenerCount('error'), 0);
  nativeUpdater.emit('update-downloaded');
  assert.equal(install.mock.callCount(), 0);
});

test('a feed build must be a positive whole number and otherwise round-trips', () => {
  const pointer = new URL('https://downloads.example.com/mac/releases.json');
  const feedWith = (build: unknown) => ({
    currentRelease: '1.4.0',
    releases: [
      {
        version: '1.4.0',
        updateTo: {
          version: '1.4.0',
          build,
          name: '1.4.0',
          pub_date: '2026-12-09T00:00:00.000Z',
          url: 'https://downloads.example.com/mac/Hey-Hey-1.4.0-arm64.zip',
          size: 1234,
          sha256: 'a'.repeat(64),
        },
      },
    ],
  });

  assert.equal(parseReleaseFeed(feedWith(212), pointer).releases[0].updateTo.build, 212);
  assert.equal(pointerBuild(feedWith(212)), 212);
  assert.equal(pointerBuild({ currentRelease: '1.4.0' }), 0);
  for (const bad of [0, -1, 1.5, '212', null]) {
    assert.throws(() => parseReleaseFeed(feedWith(bad), pointer), /build/);
    assert.throws(() => pointerBuild(feedWith(bad)), /build/);
  }
});

/** The failure left by a native updater that reports `error`, or nothing at all, once started. */
async function nativeFailure(
  error?: Error,
  writeAccessProbe: WriteAccessProbe = { location: 'app', fsCode: 'EACCES' },
): Promise<unknown> {
  const nativeUpdater = Object.assign(new EventEmitter(), {
    getFeedURL: () => update.feed.href,
    quitAndInstall: () => assert.fail('Native update installed unexpectedly'),
    setFeedURL: () => undefined,
    checkForUpdates: () => {
      if (error) {
        nativeUpdater.emit('error', error);
      }
    },
  });
  return downloadDesktopUpdate(nativeUpdater, update, {
    fetch: fetchPinned,
    timeoutMs: 50,
    writeAccessProbe,
  }).then(
    () => assert.fail('The update did not fail'),
    (failure: unknown) => failure,
  );
}

function macError(domain: string, code: number): Error {
  return Object.assign(new Error('/Users/someone/private detail'), { domain, code });
}

test('an update without administrator approval says so, and no failure shows a code', async () => {
  const refused = [-60005, -60006, -60007].map((code) => macError('NSOSStatusErrorDomain', code));
  for (const error of [...refused, undefined]) {
    const detail = updateFailureDetail(safeStartupCause(await nativeFailure(error)), true);
    assert.match(detail, /administrator's approval/u);
    assert.match(detail, /try again/u);
  }

  const others = [
    await nativeFailure(macError('NSURLErrorDomain', -1009)),
    Object.assign(new Error(), { code: 1 }),
    Object.assign(new Error(), { code: 'ENOSPC' }),
    Object.assign(new Error(), { code: 'UPDATE_UNAVAILABLE', status: 503 }),
  ];
  for (const error of others) {
    const detail = updateFailureDetail(safeStartupCause(error), true);
    assert.doesNotMatch(detail, /[A-Z]{3,}|_|\d|administrator/u);
  }
});

test('a timeout is blamed on approval only for a permission failure, and keeps which check failed', async () => {
  const denied = safeStartupCause(await nativeFailure());
  assert.equal(denied.code, 'UPDATE_APPROVAL_TIMEOUT');
  assert.deepEqual(denied.writeAccessProbe, { location: 'app', fsCode: 'EACCES' });

  const missing = safeStartupCause(
    await nativeFailure(undefined, { location: 'folder', fsCode: 'ENOENT' }),
  );
  assert.equal(missing.code, 'ETIMEDOUT');
  assert.deepEqual(missing.writeAccessProbe, { location: 'folder', fsCode: 'ENOENT' });
});

test('the saved update failure keeps the macOS error domain and number, not its message', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'heyhey-update-failure-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cause = safeStartupCause(await nativeFailure(macError('NSOSStatusErrorDomain', -60006)));

  const profile = new DesktopProfile(directory);
  await profile.recordUpdateFailure({
    timestamp: '2026-12-19T12:54:00.000Z',
    release: '0.9.5',
    workspaceStopped: true,
    cause,
  });

  const saved = await readFile(join(profile.diagnostics, 'last-update-failure.json'), 'utf8');
  assert.deepEqual(JSON.parse(saved).cause, {
    code: 'UPDATE_APPROVAL_DECLINED',
    nativeError: { domain: 'NSOSStatusErrorDomain', code: -60006 },
  });
  assert.doesNotMatch(saved, /private detail/u);
});
