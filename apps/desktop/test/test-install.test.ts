import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

test(
  'fresh and resumed installs isolate the app profile while preserving the provider home',
  {
    skip: process.platform !== 'darwin',
  },
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'heyhey-launcher-test-')));
    const bundle = join(root, 'Hey Hey.app');
    const manifest = join(bundle, 'Contents/Resources/app/package.json');
    const executable = join(bundle, 'Contents/MacOS/Hey Hey');
    const receipt = join(root, 'launch.json');
    const env = { ...process.env, TMPDIR: root, RECEIPT: receipt };
    const launch = (...args: string[]) =>
      promisify(execFile)(
        process.execPath,
        [fileURLToPath(new URL('../scripts/test-install.mjs', import.meta.url)), ...args],
        { env },
      );
    try {
      await mkdir(dirname(manifest), { recursive: true });
      await mkdir(dirname(executable), { recursive: true });
      await writeFile(
        executable,
        '#!/usr/bin/env node\nrequire("node:fs").writeFileSync(process.env.RECEIPT, JSON.stringify({home: process.env.HOME, fixedHome: process.env.CFFIXED_USER_HOME, profile: process.env.HEYHEY_DESKTOP_PROFILE}));',
        { mode: 0o700 },
      );
      await writeFile(manifest, '{}');
      await assert.rejects(launch('fresh', bundle), /predates isolated Hey Hey profiles/);
      await writeFile(manifest, JSON.stringify({ supportsDesktopProfile: true }));
      await launch('fresh', bundle);
      const first = JSON.parse(await readFile(receipt, 'utf8'));
      const home = dirname(dirname(dirname(first.profile)));
      assert.equal(dirname(home), root);
      assert.equal(first.profile, join(home, 'Library/Application Support/HeyHey Desktop'));
      assert.equal(first.home, process.env['HOME']);
      assert.equal(first.fixedHome, process.env['CFFIXED_USER_HOME']);
      await launch('resume', bundle, home);
      assert.deepEqual(JSON.parse(await readFile(receipt, 'utf8')), first);
      await launch('fresh', bundle);
      assert.notEqual(JSON.parse(await readFile(receipt, 'utf8')).profile, first.profile);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
