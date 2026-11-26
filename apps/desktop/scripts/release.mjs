import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream, lstatSync, mkdtempSync, realpathSync } from 'node:fs';
import { cp, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopUpdateUrl } from '../src/desktop-update.ts';
import { verifyRuntime } from '../../../scripts/desktop-runtime/manifest.mjs';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const repo = resolve(desktop, '../..');
const bundleId = 'dev.heyhey.desktop';
const api = join(repo, 'apps/api');
const cli = join(repo, 'apps/cli');
const ui = join(repo, 'apps/ui');
const requireDesktop = createRequire(join(desktop, 'package.json'));

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: repo, stdio: 'inherit', ...options });
}

function readCommand(command, args) {
  return run(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

function copy(source, destination, excluded = []) {
  return cp(source, destination, {
    recursive: true,
    dereference: false,
    mode: constants.COPYFILE_FICLONE,
    filter: (path) => {
      const name = basename(path);
      const parent = dirname(path);
      const foreignBcrypt = parent.endsWith('/bcrypt/prebuilds') && name !== 'darwin-arm64';
      const foreignTemporal =
        parent.endsWith('/@temporalio/core-bridge/releases') && name !== 'aarch64-apple-darwin';
      return (
        !excluded.includes(path) &&
        !['.bin', '.DS_Store'].includes(name) &&
        !foreignBcrypt &&
        !foreignTemporal
      );
    },
  });
}

function resolveInstalledPackage(requireFrom, production, name) {
  for (const modules of requireFrom.resolve.paths(`${name}/package.json`) ?? []) {
    if (!modules.startsWith(`${production}/`)) {
      continue;
    }
    const packagePath = join(modules, name);
    if (lstatSync(join(packagePath, 'package.json'), { throwIfNoEntry: false })) {
      return packagePath;
    }
  }
}

async function copyApiPackageTree(production, target) {
  const contractName = '@hey-hey/contracts';
  const queue = [join(production, 'apps/api')];
  const copied = new Set();
  for (const source of queue) {
    const manifest = join(source, 'package.json');
    const requireFrom = createRequire(manifest);
    const {
      dependencies = {},
      optionalDependencies = {},
      peerDependencies = {},
    } = JSON.parse(await readFile(manifest, 'utf8'));
    const names = new Set([
      ...Object.keys(dependencies),
      ...Object.keys(optionalDependencies),
      ...Object.keys(peerDependencies),
    ]);
    for (const name of names) {
      const installed = resolveInstalledPackage(requireFrom, production, name);
      if (!installed) {
        if (Object.hasOwn(dependencies, name) && !Object.hasOwn(optionalDependencies, name)) {
          throw new Error(
            `Missing production dependency ${name} referenced by ${relative(production, source)}.`,
          );
        }
        continue;
      }

      const path = relative(production, installed)
        .replace(/^apps\/api\/node_modules\//, 'dist/node_modules/')
        .replace(
          /^packages\/contracts\/node_modules\//,
          `node_modules/${contractName}/node_modules/`,
        );
      if (copied.has(path)) {
        continue;
      }
      copied.add(path);
      const installedSource = realpathSync(installed);
      queue.push(installedSource);
      const destination = join(target, path);
      if (name === contractName) {
        const contracts = join(repo, 'packages/contracts');
        await copy(join(contracts, 'package.json'), join(destination, 'package.json'));
        await copy(join(contracts, 'dist'), join(destination, 'dist'));
      } else {
        await copy(installedSource, destination, [join(installedSource, 'node_modules')]);
      }
    }
  }
}

async function copyApiDependencies(staging, target) {
  // Use the repo's frozen dependency graph, as the production API image does.
  const production = join(staging, 'api-production');
  const projects = JSON.parse(readCommand('pnpm', ['list', '-r', '--depth', '-1', '--json']));
  const manifests = projects.map(({ path }) => relative(repo, join(path, 'package.json')));
  for (const path of new Set([
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    ...manifests,
  ])) {
    await copy(join(repo, path), join(production, path));
  }
  run(
    'pnpm',
    [
      'install',
      '--frozen-lockfile',
      '--prod',
      '--filter',
      'hey-hey-api',
      '--config.node-linker=hoisted',
      '--store-dir',
      readCommand('pnpm', ['store', 'path']),
    ],
    { cwd: production },
  );

  await copyApiPackageTree(production, target);
}

async function copyWorkers(runtime, staging) {
  const worker = (name, path = '') => join(runtime, 'workers', name, path);
  await copyApiDependencies(staging, worker('api'));

  const requireApi = createRequire(join(api, 'package.json'));
  const requirePrisma = createRequire(requireApi.resolve('@prisma/client/package.json'));
  const generatedPrisma = dirname(requirePrisma.resolve('.prisma/client/default'));
  await copy(generatedPrisma, worker('api', 'node_modules/.prisma/client'));
  for (const name of ['dist', 'prisma', 'config', 'db/flyway', 'content', 'package.json']) {
    await copy(join(api, name), worker('api', name));
  }

  await copy(join(ui, 'dist'), worker('ui', 'dist'));
  await copy(join(ui, 'docker/server.mjs'), worker('ui', 'server.mjs'));

  const requireCli = createRequire(join(cli, 'package.json'));
  const keyring = requireCli.resolve('@napi-rs/keyring/package.json');
  const requireKeyring = createRequire(keyring);
  for (const [name, packageFile] of [
    ['@napi-rs/keyring', keyring],
    [
      '@napi-rs/keyring-darwin-arm64',
      requireKeyring.resolve('@napi-rs/keyring-darwin-arm64/package.json'),
    ],
    ['playwright-core', requireCli.resolve('playwright-core/package.json')],
  ]) {
    await copy(dirname(packageFile), worker('cli', `node_modules/${name}`));
  }
  await copy(join(cli, 'dist'), worker('cli', 'dist'));
}

async function signNested(path, identity, entitlements) {
  for (const item of await readdir(path, { withFileTypes: true })) {
    const child = join(path, item.name);
    if (item.isDirectory()) {
      await signNested(child, identity, entitlements);
      if (item.name.endsWith('.app') || item.name.endsWith('.framework')) {
        sign(child, identity, item.name.endsWith('.app') ? entitlements : undefined);
      }
    } else if (item.isFile()) {
      const handle = await open(child);
      const header = Buffer.alloc(4);
      try {
        await handle.read(header);
      } finally {
        await handle.close();
      }
      if ([0xcffaedfe, 0xfeedfacf, 0xcafebabe, 0xcafebabf].includes(header.readUInt32BE())) {
        // Java classes share FAT_MAGIC. lipo confirms Mach-O before signing.
        const isMachO =
          header.readUInt32LE() === 0xfeedfacf ||
          /Mach-O/.test(readCommand('/usr/bin/file', ['-b', child]));
        if (isMachO) {
          if (header.readUInt32LE() !== 0xfeedfacf && child.includes('/runtime/workers/')) {
            const architectures = readCommand('/usr/bin/lipo', ['-archs', child]).split(/\s+/);
            if (!architectures.includes('arm64')) {
              throw new Error(`Worker binary ${item.name} does not contain an arm64 slice.`);
            }
            if (architectures.length > 1) {
              const thin = `${child}.arm64`;
              run('/usr/bin/lipo', [child, '-thin', 'arm64', '-output', thin]);
              await rename(thin, child);
            }
          }
          sign(child, identity);
        }
      }
    }
  }
}

function sign(path, identity, entitlements) {
  run('/usr/bin/codesign', [
    '--force',
    '--sign',
    identity,
    ...(identity === '-' ? [] : ['--timestamp', '--options', 'runtime']),
    ...(entitlements ? ['--entitlements', entitlements] : []),
    path,
  ]);
}

function setPlist(path, key, value) {
  run('/usr/bin/plutil', ['-replace', key, '-string', value, path]);
}

async function assemble(bundle, runtimeSource, version, channel, staging, identity) {
  const electronPackage = dirname(requireDesktop.resolve('electron/package.json'));
  run(process.execPath, [join(electronPackage, 'install.js')], {
    env: { ...process.env, ELECTRON_INSTALL_PLATFORM: 'darwin', ELECTRON_INSTALL_ARCH: 'arm64' },
  });
  const electron = join(electronPackage, 'dist/Electron.app');
  if (
    readCommand('/usr/bin/lipo', ['-archs', join(electron, 'Contents/MacOS/Electron')]) !== 'arm64'
  ) {
    throw new Error('The installed Electron build must be thin arm64.');
  }
  run('/usr/bin/ditto', [electron, bundle]);
  const contents = join(bundle, 'Contents');
  const resources = join(contents, 'Resources');
  const plist = join(contents, 'Info.plist');
  const runtime = join(resources, 'runtime');
  await verifyRuntime(runtimeSource);
  await copy(runtimeSource, runtime);
  await verifyRuntime(runtime);
  await copyWorkers(runtime, staging);

  await rm(join(resources, 'default_app.asar'));
  run('/usr/bin/plutil', ['-remove', 'ElectronAsarIntegrity', plist]);
  for (const [key, value] of Object.entries({
    CFBundleName: 'Hey Hey',
    CFBundleDisplayName: 'Hey Hey',
    CFBundleIdentifier: bundleId,
    CFBundleExecutable: 'Hey Hey',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
  })) {
    setPlist(plist, key, value);
  }
  await rename(join(contents, 'MacOS/Electron'), join(contents, 'MacOS/Hey Hey'));
  const frameworks = join(contents, 'Frameworks');
  for (const helper of await readdir(frameworks)) {
    if (helper.endsWith('.app')) {
      const helperPlist = join(frameworks, helper, 'Contents/Info.plist');
      const oldId = readCommand('/usr/bin/plutil', [
        '-extract',
        'CFBundleIdentifier',
        'raw',
        helperPlist,
      ]);
      const oldName = basename(helper, '.app');
      const newName = oldName.replace(/^Electron/, 'Hey Hey');
      setPlist(helperPlist, 'CFBundleIdentifier', oldId.replace('com.github.Electron', bundleId));
      setPlist(helperPlist, 'CFBundleExecutable', newName);
      setPlist(helperPlist, 'CFBundleName', newName);
      const helperContents = dirname(helperPlist);
      await rename(join(helperContents, 'MacOS', oldName), join(helperContents, 'MacOS', newName));
      await rename(join(frameworks, helper), join(frameworks, `${newName}.app`));
    }
  }

  const app = join(resources, 'app');
  await mkdir(app, { recursive: true });
  await copy(join(desktop, 'dist'), join(app, 'dist'));
  await writeFile(
    join(app, 'package.json'),
    JSON.stringify({
      name: 'hey-hey',
      productName: 'Hey Hey',
      version,
      type: 'module',
      main: 'dist/main.mjs',
    }),
  );
  await writeFile(join(resources, 'desktop-update-url'), channel.href);

  const entitlements = join(desktop, 'scripts/entitlements.mac.plist');
  await signNested(contents, identity, entitlements);
  const descriptor = join(staging, 'workers.json');
  await writeFile(
    descriptor,
    JSON.stringify({
      api: { release: version, entrypoint: 'workers/api/dist/main.js' },
      ui: { release: version, entrypoint: 'workers/ui/server.mjs' },
      cli: { release: version, entrypoint: 'workers/cli/dist/desktop-bridge.mjs' },
    }),
  );
  run(process.execPath, [
    'scripts/desktop-runtime/manifest.mjs',
    'finalize',
    runtime,
    version,
    descriptor,
  ]);
  sign(bundle, identity, entitlements);
  await verifyRuntime(runtime, version);
}

function notarize(path, credentials) {
  const result = JSON.parse(
    readCommand('/usr/bin/xcrun', [
      'notarytool',
      'submit',
      path,
      ...credentials,
      '--wait',
      '--output-format',
      'json',
    ]),
  );
  if (result.status !== 'Accepted') {
    if (result.id) {
      run('/usr/bin/xcrun', ['notarytool', 'log', result.id, ...credentials]);
    }
    throw new Error(`Notarization of ${basename(path)} returned ${result.status}.`);
  }
}

async function distribute(bundle, staging, output, version, channel, identity, credentials) {
  const name = `Hey-Hey-${version}-arm64`;
  const submission = join(staging, 'submit.zip');
  const archive = join(output, `${name}.zip`);
  const disk = join(output, `${name}.dmg`);
  const zip = (path) =>
    run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, path]);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', bundle]);
  zip(submission);
  notarize(submission, credentials);
  run('/usr/bin/xcrun', ['stapler', 'staple', bundle]);
  run('/usr/bin/xcrun', ['stapler', 'validate', bundle]);
  run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose', bundle]);
  zip(archive);

  const diskContents = join(staging, 'disk');
  await mkdir(diskContents);
  run('/usr/bin/ditto', [bundle, join(diskContents, 'Hey Hey.app')]);
  run('/bin/ln', ['-s', '/Applications', join(diskContents, 'Applications')]);
  run('/usr/bin/hdiutil', [
    'create',
    '-volname',
    'Hey Hey',
    '-srcfolder',
    diskContents,
    '-format',
    'UDZO',
    disk,
  ]);
  run('/usr/bin/codesign', ['--sign', identity, '--timestamp', disk]);
  notarize(disk, credentials);
  run('/usr/bin/xcrun', ['stapler', 'staple', disk]);
  run('/usr/bin/xcrun', ['stapler', 'validate', disk]);
  run('/usr/sbin/spctl', [
    '--assess',
    '--type',
    'open',
    '--context',
    'context:primary-signature',
    '--verbose',
    disk,
  ]);

  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) {
    hash.update(chunk);
  }
  const updateTo = {
    version,
    name: version,
    pub_date: new Date().toISOString(),
    url: new URL(basename(archive), channel).href,
    size: (await stat(archive)).size,
    sha256: hash.digest('hex'),
  };
  const feed = JSON.stringify(
    { currentRelease: version, releases: [{ version, updateTo }] },
    null,
    2,
  );
  await writeFile(join(output, basename(channel.pathname)), `${feed}\n`);
  await writeFile(join(output, `releases-${version}.json`), `${feed}\n`);
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required for a signed desktop release.`);
  }
  return value;
}

async function main([version, runtime, destination, mode]) {
  if (
    process.platform !== 'darwin' ||
    process.arch !== 'arm64' ||
    !/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(version ?? '') ||
    !runtime ||
    !destination ||
    (mode && mode !== '--assemble-only')
  ) {
    throw new Error(
      'On an Apple Silicon Mac, run release.mjs VERSION STAGED_RUNTIME NEW_OUTPUT_DIRECTORY [--assemble-only].',
    );
  }
  const local = mode === '--assemble-only';
  const channel = desktopUpdateUrl(
    local ? 'https://example.invalid/releases.json' : requiredEnv('HEYHEY_DESKTOP_UPDATE_URL'),
  );
  if (basename(channel.pathname) !== 'releases.json') {
    throw new Error('The desktop update URL must end in releases.json.');
  }
  const identity = local ? '-' : requiredEnv('HEYHEY_DESKTOP_SIGNING_IDENTITY');
  const credentials = local
    ? []
    : [
        '--keychain-profile',
        requiredEnv('HEYHEY_DESKTOP_NOTARY_PROFILE'),
        '--keychain',
        requiredEnv('HEYHEY_DESKTOP_SIGNING_KEYCHAIN'),
      ];
  const staging = realpathSync(mkdtempSync(join(tmpdir(), 'heyhey-desktop-release-')));
  const output = resolve(destination);
  try {
    await mkdir(output);
    const bundle = join(local ? output : staging, 'Hey Hey.app');
    await assemble(bundle, realpathSync(runtime), version, channel, staging, identity);
    if (!local) {
      await distribute(bundle, staging, output, version, channel, identity, credentials);
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
