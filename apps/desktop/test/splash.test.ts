import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DesktopProfile } from '../src/profile.ts';
import { SPLASH_DURATION_MS, SplashGate } from '../src/splash-gate.ts';

const workspace = { origin: 'http://localhost:3000', url: 'http://localhost:3000/welcome' };

test('a fast first start waits and opens the latest requested page', () => {
  const splash = new SplashGate(true);
  assert.equal(splash.hold(workspace), true);
  const enrollment = { ...workspace, url: 'http://localhost:3000/local' };
  assert.equal(splash.hold(enrollment), true);
  assert.deepEqual(splash.release(), enrollment);
  assert.equal(splash.release(), undefined);
});

test('a slow start opens when ready after the splash has finished or been interrupted', () => {
  const splash = new SplashGate(true);
  assert.equal(splash.release(), undefined);
  assert.equal(splash.hold(workspace), false);
});

test('a later launch can open while the splash is playing', () => {
  const splash = new SplashGate(false);
  assert.equal(splash.playing, true);
  assert.equal(splash.hold(workspace), false);
  assert.equal(splash.release(), undefined);
});

test('quitting before first playback finishes lets a ready workspace open on relaunch', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'heyhey-splash-profile-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const profile = new DesktopProfile(directory);
  assert.equal(await profile.hasPlayedSplash(), false);
  const firstLaunch = new SplashGate(!(await profile.hasPlayedSplash()));
  await profile.recordSplashPlayed();
  assert.equal(firstLaunch.hold(workspace), true);
  // Quit without releasing the first launch gate or finishing its timer.
  const relaunchedProfile = new DesktopProfile(directory);
  const nextLaunch = new SplashGate(!(await relaunchedProfile.hasPlayedSplash()));
  assert.equal(nextLaunch.playing, true);
  assert.equal(nextLaunch.hold(workspace), false);
});

test('the bundled animation has transparent frames, plays once and matches the handoff timer', async () => {
  const gif = await readFile(
    new URL('../../../packages/ui-common/hattie/coffee.gif', import.meta.url),
  );
  assert.equal(gif.toString('ascii', 0, 6), 'GIF89a');
  const colorTableSize = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let offset = 13 + colorTableSize(gif.readUInt8(10));
  let duration = 0;
  let frames = 0;
  let transparent = false;
  const skipSubBlocks = () => {
    let size = gif.readUInt8(offset++);
    while (size > 0) {
      offset += size;
      size = gif.readUInt8(offset++);
    }
  };

  while (gif.readUInt8(offset) !== 0x3b) {
    const block = gif.readUInt8(offset++);
    if (block === 0x21) {
      const extension = gif.readUInt8(offset++);
      if (extension === 0xf9) {
        transparent = (gif.readUInt8(offset + 1) & 1) === 1;
        duration += gif.readUInt16LE(offset + 2) * 10;
      }
      if (extension === 0xff) {
        const identifier = gif.toString('ascii', offset + 1, offset + 12);
        assert.notEqual(identifier, 'NETSCAPE2.0');
        assert.notEqual(identifier, 'ANIMEXTS1.0');
      }
    } else {
      assert.equal(block, 0x2c);
      assert.equal(transparent, true);
      transparent = false;
      frames++;
      offset += 10 + colorTableSize(gif.readUInt8(offset + 8));
    }
    skipSubBlocks();
  }

  assert.equal(frames, 124);
  assert.equal(duration, SPLASH_DURATION_MS);
});
