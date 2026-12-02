import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const repository = fileURLToPath(new URL('../../../', import.meta.url));
const manifestScript = join(repository, 'scripts/desktop-runtime/manifest.mjs');

/** A thin arm64 Mach-O header: it passes the manifest's architecture check but cannot run. */
const MACH_O_ARM64 = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01, 0, 0, 0, 0]);

const EXECUTABLES = [
  'postgres/bin/initdb',
  'postgres/bin/postgres',
  'postgres/bin/pg_ctl',
  'postgres/bin/pg_isready',
  'postgres/bin/psql',
  'valkey/bin/valkey-server',
  'valkey/bin/valkey-cli',
  'graph-search/bin/hey-hey-graph-search',
];
const LIBRARIES = [
  'postgres/lib/pg_trgm.dylib',
  'postgres/lib/vector.dylib',
  'postgres/lib/libpq.5.dylib',
  'graph-search/lib/libonnxruntime.1.31.0.dylib',
];
const TEXT = [
  'postgres/share/extension/pg_trgm.control',
  'postgres/share/extension/vector.control',
  'licenses/README',
];

const created: string[] = [];
// Removed after every test in the file, so each test's own shutdown hooks run first.
after(() =>
  Promise.all(created.map((directory) => rm(directory, { recursive: true, force: true }))),
);

export async function temporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  created.push(directory);
  return directory;
}

async function place(root: string, relative: string, content: Buffer | string): Promise<void> {
  const path = join(root, relative);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

/**
 * A runtime with a valid version 1 manifest whose native binaries cannot execute. Startup passes
 * bundle validation and fails at the first native step, which is enough to exercise locking,
 * ports, diagnostics and the quit checkpoint without PostgreSQL.
 */
export async function fakeRuntime(release: string | null = null): Promise<string> {
  const root = join(await temporaryDirectory('heyhey-fake-runtime-'), 'runtime');
  for (const file of EXECUTABLES) {
    await place(root, file, MACH_O_ARM64);
    await chmod(join(root, file), 0o755);
  }
  for (const file of LIBRARIES) {
    await place(root, file, MACH_O_ARM64);
  }
  for (const file of TEXT) {
    await place(root, file, 'fixture\n');
  }
  await exec(process.execPath, [manifestScript, 'stage', root, repository]);
  if (release === null) {
    return root;
  }

  const workers: Record<string, { release: string; entrypoint: string }> = {};
  for (const name of ['api', 'ui', 'cli']) {
    const entrypoint = `workers/${name}/index.js`;
    await place(root, entrypoint, '');
    workers[name] = { release, entrypoint };
  }
  const descriptor = join(dirname(root), 'workers.json');
  await writeFile(descriptor, JSON.stringify(workers));
  await exec(process.execPath, [manifestScript, 'finalize', root, release, descriptor]);
  return root;
}
