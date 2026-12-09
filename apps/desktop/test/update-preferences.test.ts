import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DesktopProfile } from '../src/profile.ts';

test('pre-release updates are off until turned on, and the choice survives a relaunch', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'heyhey-update-preferences-'));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const profile = new DesktopProfile(directory);
  assert.equal(await profile.includesPrereleaseUpdates(), false);

  await profile.setIncludesPrereleaseUpdates(true);
  assert.equal(await new DesktopProfile(directory).includesPrereleaseUpdates(), true);
});
