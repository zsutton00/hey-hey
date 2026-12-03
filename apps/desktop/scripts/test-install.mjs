// Start the shipped executable, not Electron in development mode. Never reset a workspace.
import { spawn } from 'node:child_process';
import { lstat, mkdtemp, open, readFile, realpath } from 'node:fs/promises';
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
  const manifest = JSON.parse(
    await readFile(join(bundle, 'Contents/Resources/app/package.json'), 'utf8'),
  );
  if (!manifest.supportsDesktopProfile) {
    throw new Error(
      'This build predates isolated Hey Hey profiles. Choose a new build to keep the installed workspace untouched.',
    );
  }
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
  const env = {
    ...process.env,
    LOG_LEVEL: process.env.LOG_LEVEL || 'debug',
    HEYHEY_DESKTOP_PROFILE: join(home, 'Library', 'Application Support', 'HeyHey Desktop'),
  };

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
  console.error(error.message);
  process.exitCode = 1;
});
