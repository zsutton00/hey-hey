// Interactive local testing of the packaged desktop app.
// Remembers runtimes, builds and test installs so nobody has to track versions or paths.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const workspace = join(homedir(), 'Library/Caches/dev.heyhey.desktop-local');
const runtimes = join(workspace, 'runtimes');
const builds = join(workspace, 'builds');
const statePath = join(workspace, 'state.json');
const keptBuilds = 5;
const prompt = createInterface({ input: process.stdin, output: process.stdout });

async function loadState() {
  try {
    return JSON.parse(await readFile(statePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { builds: [], homes: {} };
    }
    throw new Error(`Could not read ${statePath}: ${error.message}`);
  }
}

function saveState(state) {
  return writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`);
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: repo, stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(`${command} ${args[0]} failed.`);
  }
}

function age(date) {
  const hours = Math.round((Date.now() - new Date(date).getTime()) / 3_600_000);
  return hours < 1 ? 'just now' : hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

async function choose(question, options) {
  console.log(`\n${question}`);
  options.forEach((option, index) => console.log(`  ${index + 1}) ${option.label}`));
  for (;;) {
    const answer = (await prompt.question(`Choose [1]: `)).trim() || '1';
    const option = options[Number(answer) - 1];
    if (option) {
      return option.value;
    }
  }
}

function compareVersions(a, b) {
  const [x, y] = [a, b].map((version) => version.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

function nextVersion(state) {
  const versions = [...state.builds.map((build) => build.version), ...Object.values(state.homes)];
  const latest = versions.sort(compareVersions).at(-1) ?? '0.0.0';
  const [major, minor, patch] = latest.split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

function hasDeveloperId() {
  const listing = execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], {
    encoding: 'utf8',
  });
  return /"Developer ID Application: .+\(7W4BJWSN7R\)"/.test(listing);
}

async function pickRuntime() {
  await mkdir(runtimes, { recursive: true });
  const existing = (await readdir(runtimes))
    .filter((name) => existsSync(join(runtimes, name, 'runtime/runtime-manifest.json')))
    .sort()
    .reverse();
  const options = existing.map((name) => ({
    label: `Use runtime built ${name.replace('T', ' ')}`,
    value: join(runtimes, name, 'runtime'),
  }));
  options.push({ label: 'Build a new runtime (slow: compiles Postgres and search)', value: null });
  const picked = existing.length
    ? await choose('Which native runtime?', options)
    : (console.log('\nNo runtime yet. Building one; this takes a while.'), null);
  if (picked) {
    return picked;
  }
  const folder = join(runtimes, new Date().toISOString().slice(0, 16).replace(':', ''));
  await mkdir(folder);
  run('bash', ['scripts/desktop-runtime/build.sh', join(folder, 'runtime')]);
  return join(folder, 'runtime');
}

async function newBuild(state) {
  const signed = hasDeveloperId();
  const mode = await choose('Which build?', [
    ...(signed
      ? [{ label: 'signed: real Touch ID passkeys (Developer ID certificate found)', value: 'signed' }]
      : []),
    { label: 'dev: fastest, no Touch ID passkeys', value: 'dev' },
  ]);
  if (!signed) {
    console.log('(No Developer ID certificate for team 7W4BJWSN7R in your keychain, so no signed builds.)');
  }
  const runtime = await pickRuntime();
  const version = nextVersion(state);
  const output = join(builds, `${version}-${mode}`);
  console.log(`\nBuilding ${mode} version ${version}.`);
  await mkdir(builds, { recursive: true });
  run(process.execPath, ['apps/desktop/scripts/release.mjs', mode, version, runtime, output]);
  const build = { version, mode, app: join(output, 'Hey Hey.app'), builtAt: new Date().toISOString() };
  state.builds.push(build);
  const dropped = state.builds.splice(0, Math.max(0, state.builds.length - keptBuilds));
  await Promise.all(dropped.map((old) => rm(dirname(old.app), { recursive: true, force: true })));
  await saveState(state);
  return build;
}

async function pickBuild(state, { newerThan } = {}) {
  const usable = state.builds
    .filter((build) => existsSync(build.app))
    .filter((build) => !newerThan || compareVersions(build.version, newerThan) > 0)
    .reverse();
  const options = [
    { label: 'Build a new version from this checkout', value: null },
    ...usable.slice(0, keptBuilds).map((build) => ({
      label: `Use ${build.version} (${build.mode}, built ${age(build.builtAt)})`,
      value: build,
    })),
  ];
  return (await choose('Which app build?', options)) ?? newBuild(state);
}

async function testHomes(state) {
  const parent = await realpath(tmpdir());
  const names = (await readdir(parent)).filter((name) => name.startsWith('heyhey-test-home-'));
  const homes = await Promise.all(
    names.map(async (name) => {
      const path = join(parent, name);
      return { path, version: state.homes[path], used: (await stat(path)).mtime };
    }),
  );
  return homes.sort((a, b) => b.used - a.used);
}

async function launch(state, build, mode, home) {
  state.lastLaunch = { app: build.app, version: build.version };
  await saveState(state);
  prompt.close();
  console.log(`\nOpening Hey Hey ${build.version} (${build.mode}). Quit the app to finish.`);
  const before = new Set((await testHomes(state)).map((candidate) => candidate.path));
  const args = ['apps/desktop/scripts/test-install.mjs', mode, build.app, ...(home ? [home] : [])];
  const result = spawnSync(process.execPath, args, { cwd: repo, stdio: 'inherit' });
  const created = (await testHomes(state)).find((candidate) => !before.has(candidate.path));
  const opened = home ?? created?.path;
  if (opened) {
    state.homes[opened] = build.version;
    await saveState(state);
  }
  process.exitCode = result.status ?? 1;
}

async function main() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('Run this on an Apple Silicon Mac.');
  }
  await mkdir(workspace, { recursive: true });
  const state = await loadState();
  const homes = await testHomes(state);
  const describe = (home) =>
    `${home.version ? `last opened with ${home.version}` : 'unknown version'}, used ${age(home.used)}`;

  const scenario = await choose('What do you want to test?', [
    { label: 'Fresh install: new profile, onboarding and passkey', value: 'fresh' },
    ...(homes.length
      ? [
          { label: 'Upgrade: open an existing install with a newer build', value: 'upgrade' },
          { label: 'Reopen: an existing install with any build', value: 'reopen' },
        ]
      : []),
  ]);

  if (scenario === 'fresh') {
    return launch(state, await pickBuild(state), 'fresh');
  }
  const home = await choose(
    'Which existing install?',
    homes.map((candidate) => ({ label: `${candidate.path} (${describe(candidate)})`, value: candidate })),
  );
  const build =
    scenario === 'upgrade'
      ? await pickBuild(state, { newerThan: home.version ?? '0.0.0' })
      : await pickBuild(state);
  return launch(state, build, 'resume', home.path);
}

main().catch((error) => {
  prompt.close();
  console.error(error.message);
  process.exitCode = 1;
});
