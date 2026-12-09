import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { safeStartupCause } from '@hey-hey/cli/local-supervisor';
import {
  DesktopUpdate,
  desktopUpdateUrl,
  downloadDesktopUpdate,
  newestDesktopUpdate,
  offeredDesktopUpdate,
} from '../src/desktop-update.ts';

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
    download: (offered) => downloadDesktopUpdate(nativeUpdater, offered.feed, 100),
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
