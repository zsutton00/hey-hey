import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdtempSync } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyRuntime } from '../../../scripts/desktop-runtime/manifest.mjs';
import { channelPointerUrl } from '../src/release-channel.ts';
import { brandExecutable, windowsIcon } from './app-icon.mjs';
import { copy, copyWorkers, runPnpm } from './package-workers.mjs';
import { signWindows } from './windows-sign.mjs';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const repo = resolve(desktop, '../..');
const requireDesktop = createRequire(join(desktop, 'package.json'));
const manifestScript = join(repo, 'scripts/desktop-runtime/manifest.mjs');

async function signPayload(root) {
  const binaries = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && /\.(exe|dll|node)$/i.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  // Keep each invocation below the Windows command-line length limit.
  for (let i = 0; i < binaries.length; i += 10) {
    await signWindows(binaries.slice(i, i + 10));
  }
}

async function assemble(appDirectory, runtimeSource, release, channel, staging) {
  const electron = dirname(requireDesktop.resolve('electron/package.json'));
  execFileSync(process.execPath, [join(electron, 'install.js')], {
    env: { ...process.env, ELECTRON_INSTALL_PLATFORM: 'win32', ELECTRON_INSTALL_ARCH: 'x64' },
    stdio: 'inherit',
  });
  await copy(join(electron, 'dist'), appDirectory);
  const executable = join(appDirectory, 'Hey Hey.exe');
  await rename(join(appDirectory, 'electron.exe'), executable);
  await brandExecutable(executable, release);

  const resources = join(appDirectory, 'resources');
  await rm(join(resources, 'default_app.asar'));
  // The release channel this build checks for updates; see src/release-channel.ts.
  await writeFile(join(resources, 'desktop-update-url'), channel.href);
  const app = join(resources, 'app');
  await copy(join(desktop, 'dist'), join(app, 'dist'));
  await writeFile(
    join(app, 'package.json'),
    JSON.stringify({
      name: 'hey-hey',
      productName: 'Hey Hey',
      version: release,
      type: 'module',
      main: 'dist/main.mjs',
      supportsDesktopProfile: true,
    }),
  );

  await verifyRuntime(runtimeSource);
  const runtime = join(resources, 'runtime');
  await copy(runtimeSource, runtime);
  await verifyRuntime(runtime);
  // The shell loads native Node addons in-process. Give it the same app-local CRT as Postgres.
  for (const file of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
    await copyFile(join(runtime, 'postgres', 'bin', file), join(appDirectory, file));
  }
  await copyWorkers(runtime, staging);
  // Node resolves an addon's imports from the addon's own directory, not the executable's, and a
  // clean Windows has no system-wide Visual C++ runtime.
  await copyFile(
    join(runtime, 'postgres', 'bin', 'vcruntime140.dll'),
    join(runtime, 'workers/cli/node_modules/@napi-rs/keyring-win32-x64-msvc/vcruntime140.dll'),
  );
  await signPayload(appDirectory);

  const descriptor = join(staging, 'workers.json');
  await writeFile(
    descriptor,
    JSON.stringify({
      api: { release, entrypoint: 'workers/api/dist/main.js' },
      ui: { release, entrypoint: 'workers/ui/server.mjs' },
      cli: { release, entrypoint: 'workers/cli/dist/desktop-bridge.mjs' },
    }),
  );
  execFileSync(process.execPath, [manifestScript, 'finalize', runtime, release, descriptor], {
    stdio: 'inherit',
  });
  await verifyRuntime(runtime, release);
}

// Windows limits a path to 259 characters. Setup writes below
// C:\Users\<up to 20>\AppData\Local\Programs\Hey Hey\, which takes up to 61.
const MAX_PAYLOAD_PATH = 198;

async function assertInstallablePaths(payload) {
  const paths = await readdir(payload, { recursive: true });
  const tooLong = paths.filter((path) => path.length > MAX_PAYLOAD_PATH);
  if (tooLong.length > 0) {
    const longest = tooLong.reduce((a, b) => (b.length > a.length ? b : a));
    throw new Error(
      `PATH_TOO_LONG: ${tooLong.length} packaged paths exceed ${MAX_PAYLOAD_PATH} characters; longest ${longest.length}: ${longest}`,
    );
  }
}

async function main([version, runtime, destination]) {
  if (
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    !/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(version ?? '') ||
    version.split('.').some((component) => Number(component) > 65535) ||
    !runtime ||
    !destination
  ) {
    throw new Error(
      'Usage on Windows x64, with HEYHEY_DESKTOP_UPDATE_URL set to the channel releases.json\n' +
        '  pnpm package:windows VERSION RUNTIME OUTPUT',
    );
  }
  if (!process.env.HEYHEY_DESKTOP_UPDATE_URL) {
    throw new Error('HEYHEY_DESKTOP_UPDATE_URL is required: the channel this build updates from.');
  }
  const channel = channelPointerUrl(process.env.HEYHEY_DESKTOP_UPDATE_URL);

  const output = resolve(destination);
  const staging = mkdtempSync(join(tmpdir(), 'heyhey-'));
  try {
    // CI restores generated sources from the same revision. Build UI Common's
    // distributable directly so its wrapper does not invoke the generator again.
    runPnpm(['--dir', 'packages/contracts', 'run', 'build:unlocked']);
    runPnpm(['--dir', 'packages/ui-common', 'exec', 'tsup'], {
      env: {
        ...process.env,
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=6144`.trim(),
      },
    });
    for (const directory of ['apps/api', 'apps/cli', 'apps/ui']) {
      runPnpm(['--dir', directory, 'run', 'build:unlocked']);
    }
    runPnpm(['--dir', 'apps/desktop', 'run', 'build']);

    const appDirectory = join(staging, 'payload');
    await assemble(appDirectory, resolve(runtime), version, channel, staging);
    await assertInstallablePaths(appDirectory);

    await mkdir(output);
    const installer = join(output, `HeyHey-Setup-${version}-win32-x64.exe`);
    execFileSync(
      process.env.HEYHEY_WINDOWS_MAKENSIS || 'makensis.exe',
      [
        '/V2',
        `/DVERSION=${version}`,
        `/DPAYLOAD=${appDirectory}`,
        `/DINSTALLER=${installer}`,
        `/DICON=${windowsIcon}`,
        `/DNODE=${process.execPath}`,
        `/DSIGN_SCRIPT=${join(desktop, 'scripts/windows-sign.mjs')}`,
        join(desktop, 'scripts/installer.nsi'),
      ],
      { stdio: 'inherit' },
    );
    await signWindows([installer]);

    const hash = createHash('sha256');
    for await (const chunk of createReadStream(installer)) {
      hash.update(chunk);
    }
    await writeFile(
      join(output, 'build.json'),
      JSON.stringify(
        {
          version,
          platform: 'win32-x64',
          updateChannel: channel.href,
          revision: execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: repo,
            encoding: 'utf8',
          }).trim(),
          installer: basename(installer),
          sha256: hash.digest('hex'),
        },
        null,
        2,
      ) + '\n',
    );
    await copyFile(
      join(appDirectory, 'resources/runtime/runtime-manifest.json'),
      join(output, 'runtime-manifest.json'),
    );
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3 });
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
