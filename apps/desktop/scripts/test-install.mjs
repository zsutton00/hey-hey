// Start the shipped executable, not Electron in development mode. Never reset a workspace.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, open, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

async function main([mode, bundle, existing, ...extra]) {
  if (
    process.platform !== 'darwin' ||
    !bundle ||
    extra.length ||
    !((mode === 'fresh' && !existing) || (mode === 'resume' && existing))
  ) {
    throw new Error(
      'Usage: node apps/desktop/scripts/test-install.mjs fresh APP | resume APP TEST_HOME',
    );
  }
  const executable = await realpath(join(resolve(bundle), 'Contents/MacOS/Hey Hey'));
  const parent = await realpath(tmpdir());
  const home =
    mode === 'fresh' ? await mkdtemp(join(parent, 'heyhey-test-home-')) : await realpath(existing);
  const info = await lstat(home);
  if (
    dirname(home) !== parent ||
    !basename(home).startsWith('heyhey-test-home-') ||
    info.uid !== process.getuid() ||
    (info.mode & 0o077) !== 0
  ) {
    throw new Error('Refusing to launch outside a private disposable test home.');
  }
  const env = { ...process.env, HOME: home, CFFIXED_USER_HOME: home };
  const keychain = join(home, 'Library/Keychains/login.keychain-db');
  const marker = join(home, '.test-keychain-password');
  const security = (...args) => execFileSync('/usr/bin/security', args, { env, encoding: 'utf8' });
  if (mode === 'fresh') {
    const password = randomBytes(32).toString('hex');
    await writeFile(marker, password, { flag: 'wx', mode: 0o600 });
    await mkdir(dirname(keychain), { recursive: true, mode: 0o700 });
    security('create-keychain', '-p', password, keychain);
  }
  const selected = security('default-keychain', '-d', 'user').trim().replace(/^"|"$/g, '');
  if ((await realpath(selected)) !== (await realpath(keychain))) {
    throw new Error(
      'The disposable keychain is not selected. Refusing to use a different keychain.',
    );
  }
  // Nobody knows this random password, so a macOS unlock prompt cannot be answered. A new keychain
  // is already unlocked (and unlocking it straight after creation failed), but an existing one may
  // have locked.
  if (mode === 'resume') {
    security('unlock-keychain', '-p', await readFile(marker, 'utf8'), keychain);
  }
  // Keep it from locking on idle or sleep.
  security('set-keychain-settings', keychain);

  const log = await open(join(home, 'desktop.log'), 'a', 0o600);
  console.log(
    'Test home:',
    home,
    '\nResume with:',
    JSON.stringify(home),
    '\nShell log:',
    join(home, 'desktop.log'),
  );
  try {
    const child = spawn(executable, [], { env, stdio: ['ignore', log.fd, log.fd] });
    process.exitCode = await new Promise((done, fail) => {
      child.once('error', fail);
      child.once('exit', (code, signal) => {
        if (signal) {
          fail(new Error('App stopped by ' + signal));
        } else {
          done(code ?? 1);
        }
      });
    });
  } finally {
    await log.close();
  }
}

main(process.argv.slice(2)).catch((error) => {
  // Do not print execFileSync's command line: keychain setup passes a disposable password.
  console.error(
    error.stderr?.toString().trim() ||
      (error.cmd ? 'Disposable keychain setup failed' : error.message),
  );
  process.exitCode = 1;
});
