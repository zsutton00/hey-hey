import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdtempSync, realpathSync } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopUpdateUrl } from '../src/desktop-update.ts';
import { WEBAUTHN_ACCESS_GROUP_RESOURCE } from '../src/passkeys.ts';
import { verifyRuntime } from '../../../scripts/desktop-runtime/manifest.mjs';
import { installAppIcon } from './app-icon.mjs';
import { copy, copyWorkers } from './package-workers.mjs';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const repo = resolve(desktop, '../..');
const bundleId = 'dev.heyhey.desktop';
// Neither is secret: both ship inside every signed copy of the app.
const teamId = '7W4BJWSN7R';
const provisioningProfile = join(desktop, 'signing/developer-id.provisionprofile');
const modes = ['dev', 'signed', 'release'];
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

function plistValue(path, key) {
  return readCommand('/usr/libexec/PlistBuddy', ['-c', `Print ${key}`, path]);
}

/**
 * Touch ID passkeys live in the data-protection keychain under the app's own access group.
 * That entitlement is provisioning-profile backed, so a signed release embeds the Developer ID
 * profile that grants it and signs only the main app with it; helpers keep the base entitlements.
 * Returns the main app's entitlements.
 */
async function authorizePasskeys(contents, resources, staging, baseEntitlements) {
  const team = teamId;
  const profile = provisioningProfile;
  const applicationId = `${team}.${bundleId}`;
  const accessGroup = `${applicationId}.webauthn`;

  const decoded = join(staging, 'provisioning-profile.plist');
  await writeFile(decoded, readCommand('/usr/bin/security', ['cms', '-D', '-i', profile]));
  const profileApplicationId = plistValue(
    decoded,
    ':Entitlements:com.apple.application-identifier',
  );
  const profileGroups = plistValue(decoded, ':Entitlements:keychain-access-groups')
    .split('\n')
    .map((line) => line.trim());
  if (profileApplicationId !== applicationId) {
    throw new Error(
      `The provisioning profile is for ${profileApplicationId}, not ${applicationId}.`,
    );
  }
  if (!profileGroups.includes(accessGroup) && !profileGroups.includes(`${team}.*`)) {
    throw new Error(
      `The provisioning profile does not grant keychain access group ${accessGroup}.`,
    );
  }
  await copy(profile, join(contents, 'embedded.provisionprofile'));

  const entitlements = join(staging, 'app-entitlements.plist');
  await copy(baseEntitlements, entitlements);
  for (const command of [
    `Add :com.apple.application-identifier string ${applicationId}`,
    `Add :com.apple.developer.team-identifier string ${team}`,
    'Add :keychain-access-groups array',
    `Add :keychain-access-groups:0 string ${accessGroup}`,
  ]) {
    run('/usr/libexec/PlistBuddy', ['-c', command, entitlements]);
  }
  await writeFile(join(resources, WEBAUTHN_ACCESS_GROUP_RESOURCE), accessGroup);
  return entitlements;
}

function setPlist(path, key, value) {
  run('/usr/bin/plutil', ['-replace', key, '-string', value, path]);
}

async function assemble(bundle, runtimeSource, version, build, channels, staging, identity) {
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
  // Hey Hey is English-only; Chromium falls back to English for any other system language.
  for (const localized of [
    resources,
    join(contents, 'Frameworks/Electron Framework.framework/Versions/A/Resources'),
  ]) {
    for (const name of await readdir(localized)) {
      if (name.endsWith('.lproj') && name !== 'en.lproj') {
        await rm(join(localized, name), { recursive: true });
      }
    }
  }
  run('/usr/bin/plutil', ['-remove', 'ElectronAsarIntegrity', plist]);
  for (const [key, value] of Object.entries({
    CFBundleName: 'Hey Hey',
    CFBundleDisplayName: 'Hey Hey',
    CFBundleIdentifier: bundleId,
    CFBundleExecutable: 'Hey Hey',
    CFBundleShortVersionString: version,
    CFBundleVersion: build,
  })) {
    setPlist(plist, key, value);
  }
  await installAppIcon({ contents, staging });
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
      supportsDesktopProfile: true,
    }),
  );
  await writeFile(join(resources, 'desktop-update-url'), channels.release.href);
  await writeFile(join(resources, 'desktop-build'), build);
  if (channels.prerelease) {
    await writeFile(join(resources, 'desktop-prerelease-update-url'), channels.prerelease.href);
  }

  const entitlements = join(desktop, 'scripts/entitlements.mac.plist');
  // An ad-hoc test assembly cannot hold restricted entitlements, so it has no Touch ID passkeys.
  const appEntitlements =
    identity === '-'
      ? entitlements
      : await authorizePasskeys(contents, resources, staging, entitlements);
  let bridgeEntry = 'workers/cli/dist/desktop-bridge.mjs';
  if (identity !== '-') {
    const workerDist = join(runtime, 'workers/cli/dist');
    run('/usr/bin/xcrun', [
      'clang',
      '-arch',
      'arm64',
      '-bundle',
      '-undefined',
      'dynamic_lookup',
      '-fobjc-arc',
      '-Wno-deprecated-declarations',
      '-framework',
      'Foundation',
      '-framework',
      'Security',
      '-I' + resolve(dirname(realpathSync(process.execPath)), '../include/node'),
      join(desktop, 'native/credentials.m'),
      '-o',
      join(workerDist, 'credentials.node'),
    ]);
    bridgeEntry = 'workers/cli/dist/signed-bridge.mjs';
    await writeFile(
      join(runtime, bridgeEntry),
      "process.argv.push('--mac-protected-storage');\nawait import('./desktop-bridge.mjs');\n",
    );
  }
  await signNested(contents, identity, entitlements);
  const descriptor = join(staging, 'workers.json');
  await writeFile(
    descriptor,
    JSON.stringify({
      api: { release: version, entrypoint: 'workers/api/dist/main.js' },
      ui: { release: version, entrypoint: 'workers/ui/server.mjs' },
      cli: { release: version, entrypoint: bridgeEntry },
    }),
  );
  run(process.execPath, [
    'scripts/desktop-runtime/manifest.mjs',
    'finalize',
    runtime,
    version,
    descriptor,
  ]);
  sign(bundle, identity, appEntitlements);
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

async function distribute(
  bundle,
  staging,
  output,
  version,
  build,
  channels,
  identity,
  credentials,
) {
  const name = `Hey-Hey-${version}-arm64`;
  const submission = join(staging, 'submit.zip');
  const archive = join(output, `${name}.zip`);
  const disk = join(output, `${name}.dmg`);
  const zip = (path) =>
    run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, path]);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', bundle]);
  const signedEntitlements = readCommand('/usr/bin/codesign', [
    '--display',
    '--entitlements',
    '-',
    '--xml',
    bundle,
  ]);
  if (!signedEntitlements.includes(`.${bundleId}.webauthn<`)) {
    throw new Error('The signed app is missing its Touch ID passkey keychain access group.');
  }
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
  const target = {
    version,
    build: Number(build),
    name: version,
    pub_date: new Date().toISOString(),
    size: (await stat(archive)).size,
    sha256: hash.digest('hex'),
  };
  await writeFeed(output, channels.release, basename(archive), target);
  if (channels.prerelease) {
    // The same bytes under a build-specific name, so no pre-release file ever changes under a name
    // an installed Mac may already have cached. The publish job uploads the archive under it.
    await writeFeed(
      join(output, 'prerelease'),
      channels.prerelease,
      `Hey-Hey-${version}-${build}-arm64.zip`,
      target,
    );
  }
}

/** A channel's pointer and pinned metadata, naming an archive beside that channel's pointer. */
async function writeFeed(
  directory,
  channel,
  archiveName,
  { version, build, name, pub_date, size, sha256 },
) {
  const url = new URL(archiveName, channel).href;
  const updateTo = { version, build, name, pub_date, url, size, sha256 };
  const feed = JSON.stringify(
    { currentRelease: version, releases: [{ version, updateTo }] },
    null,
    2,
  );
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, basename(channel.pathname)), `${feed}\n`);
  await writeFile(join(directory, `releases-${version}.json`), `${feed}\n`);
}

function requiredEnv(name, mode) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required for a ${mode} desktop build.`);
  }
  return value;
}

/**
 * Finds the team's Developer ID Application certificate in the keychain search list and
 * returns its SHA-1, which stays unambiguous if an older certificate with the same name remains.
 */
function developerIdIdentity() {
  const listing = readCommand('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning']);
  const identities = listing
    .split('\n')
    .map((line) => line.match(/^\s*\d+\)\s+([0-9A-F]{40})\s+"(Developer ID Application: .+)"$/))
    .filter((match) => match?.[2].endsWith(`(${teamId})`));
  if (identities.length === 0) {
    throw new Error(
      `No "Developer ID Application: … (${teamId})" certificate with its private key is in the keychain. ` +
        'Install it from the Apple Developer portal or Xcode, then check with: security find-identity -v -p codesigning',
    );
  }
  const [, hash, name] = identities[0];
  console.log(`Signing with ${name} (${hash}).`);
  return hash;
}

function usage() {
  return [
    'On an Apple Silicon Mac, run release.mjs MODE VERSION STAGED_RUNTIME NEW_OUTPUT_DIRECTORY [BUILD].',
    '  dev      ad-hoc signed app for everyday testing; no Touch ID passkeys',
    '  signed   Developer ID signed app with Touch ID passkeys, for testing on this Mac',
    '  release  signed, notarized app, DMG and update feed; needs HEYHEY_DESKTOP_NOTARY_PROFILE',
    '           BUILD (a positive whole number that only increases for a version, such as the',
    '           workflow run number) and HEYHEY_DESKTOP_UPDATE_URL (HEYHEY_DESKTOP_SIGNING_KEYCHAIN and',
    '           HEYHEY_DESKTOP_PRERELEASE_UPDATE_URL are optional)',
  ].join('\n');
}

async function main([mode, version, runtime, destination, buildArgument]) {
  if (
    process.platform !== 'darwin' ||
    process.arch !== 'arm64' ||
    !modes.includes(mode) ||
    !/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(version ?? '') ||
    !runtime ||
    !destination ||
    (buildArgument !== undefined && !/^[1-9]\d{0,9}$/.test(buildArgument)) ||
    (mode === 'release' && buildArgument === undefined)
  ) {
    throw new Error(usage());
  }
  const local = mode !== 'release';
  // A local build has no feed to compare against, so its build number is only a label.
  const build = buildArgument ?? '1';
  const channel = desktopUpdateUrl(
    local
      ? 'https://example.invalid/releases.json'
      : requiredEnv('HEYHEY_DESKTOP_UPDATE_URL', mode),
  );
  const prereleaseUrl = local ? undefined : process.env.HEYHEY_DESKTOP_PRERELEASE_UPDATE_URL;
  const channels = {
    release: channel,
    prerelease: prereleaseUrl ? desktopUpdateUrl(prereleaseUrl) : undefined,
  };
  const credentials = local
    ? []
    : [
        '--keychain-profile',
        requiredEnv('HEYHEY_DESKTOP_NOTARY_PROFILE', mode),
        ...(process.env.HEYHEY_DESKTOP_SIGNING_KEYCHAIN
          ? ['--keychain', process.env.HEYHEY_DESKTOP_SIGNING_KEYCHAIN]
          : []),
      ];
  const identity = mode === 'dev' ? '-' : developerIdIdentity();
  const staging = realpathSync(mkdtempSync(join(tmpdir(), 'heyhey-desktop-release-')));
  const output = resolve(destination);
  try {
    await mkdir(output);
    const bundle = join(local ? output : staging, 'Hey Hey.app');
    // Build every packaged worker from this checkout, including the API and its generated
    // Prisma client, so a local build never ships stale or ungenerated output.
    run('pnpm', ['--dir', api, 'run', 'build:unlocked']);
    run('pnpm', ['--dir', cli, 'run', 'build:unlocked']);
    run('pnpm', ['--dir', ui, 'run', 'build:unlocked']);
    run('pnpm', ['--dir', desktop, 'run', 'build']);
    await assemble(bundle, realpathSync(runtime), version, build, channels, staging, identity);
    if (!local) {
      await distribute(bundle, staging, output, version, build, channels, identity, credentials);
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
