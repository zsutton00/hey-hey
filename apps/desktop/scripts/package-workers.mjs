import { execFileSync } from 'node:child_process';
import { constants, existsSync, lstatSync, realpathSync } from 'node:fs';
import { cp, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shortenModuleNames } from './short-module-names.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const api = join(repo, 'apps/api');
const cli = join(repo, 'apps/cli');
const ui = join(repo, 'apps/ui');
const platform = `${process.platform}-${process.arch}`;

export function runPnpm(args, options = {}) {
  if (process.platform === 'win32') {
    // pnpm run supplies the JS entry point. execFileSync cannot start a .cmd shim.
    if (!process.env.npm_execpath) {
      throw new Error('Run Windows packaging through the desktop package pnpm script.');
    }
    return execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
      cwd: repo,
      stdio: 'inherit',
      ...options,
    });
  }
  return execFileSync('pnpm', args, { cwd: repo, stdio: 'inherit', ...options });
}

function readPnpm(args) {
  return runPnpm(args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

/**
 * Files a worker never reads while running: source maps, type declarations, build caches, tests
 * and test mocks. Nothing collects stack traces from installed apps, so maps would go unused.
 */
function isDevelopmentFile(name) {
  return (
    /\.(map|d\.[cm]?ts|tsbuildinfo)$/.test(name) ||
    /\.(test|spec)\.[cm]?js$/.test(name) ||
    ['__mocks__', '__tests__'].includes(name)
  );
}

/**
 * The API loads Prisma's native query engine. Its WebAssembly engines for every database
 * serve only Prisma's edge and wasm clients.
 */
function isUnusedPrismaEngine(parent, name) {
  return parent.endsWith('/@prisma/client/runtime') && /^query_(engine|compiler)_bg\./.test(name);
}

export function copy(source, destination, { excluded = [], runtimeOnly = false } = {}) {
  return cp(source, destination, {
    recursive: true,
    dereference: false,
    mode: constants.COPYFILE_FICLONE,
    filter: (path) => {
      const name = basename(path);
      const parent = dirname(path).replaceAll(sep, '/');
      const foreignBcrypt = parent.endsWith('/bcrypt/prebuilds') && name !== platform;
      const developmentOnly =
        runtimeOnly && (isDevelopmentFile(name) || isUnusedPrismaEngine(parent, name));
      return (
        !excluded.includes(path) &&
        !['.bin', '.DS_Store'].includes(name) &&
        !foreignBcrypt &&
        !developmentOnly
      );
    },
  });
}

function resolveInstalledPackage(requireFrom, production, name) {
  for (const modules of requireFrom.resolve.paths(`${name}/package.json`) ?? []) {
    if (!modules.startsWith(`${production}${sep}`)) {
      continue;
    }
    const packagePath = join(modules, name);
    if (lstatSync(join(packagePath, 'package.json'), { throwIfNoEntry: false })) {
      return packagePath;
    }
  }
}

/**
 * Installed packages the desktop API never loads, left out with everything only they pull in.
 * - @temporalio/worker: only the hosted worker entry (src/worker.ts) runs it; leaving it out
 *   also drops its native core bridge, SWC and webpack. The API keeps Temporal's client.
 * - prisma, typescript: optional peers of @prisma/client used to generate the client at build
 *   time. The generated client and its native engine are copied separately.
 * - swagger-ui-dist: @nestjs/swagger loads it only to serve a docs page, which the API never does.
 * - @types/*: type declarations only.
 */
function isExcludedFromDesktop(name) {
  return (
    ['@temporalio/worker', 'prisma', 'typescript', 'swagger-ui-dist'].includes(name) ||
    name.startsWith('@types/')
  );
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
      if (isExcludedFromDesktop(name)) {
        continue;
      }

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
        .replaceAll(sep, '/')
        .replace(/^apps\/api\/node_modules\//, 'dist/node_modules/')
        .replace(
          /^packages\/contracts\/node_modules\//,
          `node_modules/${contractName}/node_modules/`,
        );
      if (copied.has(path)) {
        continue;
      }
      copied.add(path);
      const installedSource = realpathSync.native(installed);
      queue.push(installedSource);
      const destination = join(target, path);
      if (name === contractName) {
        const contracts = join(repo, 'packages/contracts');
        await copy(join(contracts, 'package.json'), join(destination, 'package.json'));
        // The API is CommonJS and only requires the contracts, so their ES module build stays out.
        await copy(join(contracts, 'dist/cjs'), join(destination, 'dist/cjs'), {
          runtimeOnly: true,
        });
        if (process.platform === 'win32') {
          await shortenModuleNames(join(destination, 'dist/cjs'));
        }
      } else {
        await copy(installedSource, destination, {
          excluded: [join(installedSource, 'node_modules')],
          runtimeOnly: true,
        });
      }
    }
  }
}

async function copyApiDependencies(staging, target) {
  // Use the repo's frozen dependency graph, as the production API image does.
  const production = join(staging, 'api-production');
  const projects = JSON.parse(readPnpm(['list', '-r', '--depth', '-1', '--json']));
  const manifests = projects.map(({ path }) => relative(repo, join(path, 'package.json')));
  for (const path of new Set([
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    ...manifests,
  ])) {
    await copy(join(repo, path), join(production, path));
  }
  runPnpm(
    [
      'install',
      '--frozen-lockfile',
      '--prod',
      '--filter',
      'hey-hey-api',
      '--config.node-linker=hoisted',
      '--store-dir',
      readPnpm(['store', 'path']),
    ],
    { cwd: production },
  );

  // Package paths are compared as text. The native form expands Windows short names such as
  // RUNNER~1, which a temporary directory can carry and a resolved link does not.
  await copyApiPackageTree(realpathSync.native(production), target);
}

export async function copyWorkers(runtime, staging) {
  const worker = (name, path = '') => join(runtime, 'workers', name, path);
  await copyApiDependencies(staging, worker('api'));

  const requireApi = createRequire(join(api, 'package.json'));
  const requirePrisma = createRequire(requireApi.resolve('@prisma/client/package.json'));
  const generatedPrisma = dirname(requirePrisma.resolve('.prisma/client/default'));
  // pnpm install leaves a placeholder client with no schema; it fails only when the API starts.
  if (!existsSync(join(generatedPrisma, 'schema.prisma'))) {
    throw new Error(`The Prisma client at ${generatedPrisma} was never generated.`);
  }
  await copy(generatedPrisma, worker('api', 'node_modules/.prisma/client'), { runtimeOnly: true });
  for (const name of ['dist', 'prisma', 'config', 'db/flyway', 'content', 'package.json']) {
    await copy(join(api, name), worker('api', name), { runtimeOnly: true });
  }

  await copy(join(ui, 'dist'), worker('ui', 'dist'), { runtimeOnly: true });
  await copy(join(ui, 'docker/server.mjs'), worker('ui', 'server.mjs'));

  const requireCli = createRequire(join(cli, 'package.json'));
  const keyring = requireCli.resolve('@napi-rs/keyring/package.json');
  const requireKeyring = createRequire(keyring);
  const keyringBinding = `@napi-rs/keyring-${platform}${process.platform === 'win32' ? '-msvc' : ''}`;
  for (const [name, packageFile] of [
    ['@napi-rs/keyring', keyring],
    [keyringBinding, requireKeyring.resolve(`${keyringBinding}/package.json`)],
    ['playwright-core', requireCli.resolve('playwright-core/package.json')],
  ]) {
    await copy(dirname(packageFile), worker('cli', `node_modules/${name}`), { runtimeOnly: true });
  }
  await copy(join(cli, 'dist'), worker('cli', 'dist'), { runtimeOnly: true });
}
