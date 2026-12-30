/** The sandboxes under test. Each limits writes to a list of folders and files. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

// Codex keeps these read-only inside a writable folder unless they are named themselves.
const CODEX_PROTECTED_NAMES = ['.git', '.agents', '.codex', '.aws'];
const PROFILE = 'hey-hey-check';

/** Claude runs the hooks in these files outside the sandbox, so commands may not change them. */
const HOOK_SETTINGS = ['settings.json', 'settings.local.json'];

const which = (command) => {
  try {
    return execFileSync('/bin/sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).trim();
  } catch {
    return undefined;
  }
};

/**
 * The Codex program itself, not its Node launcher: a project setting such as NODE_OPTIONS
 * could run code in the launcher before the sandbox starts.
 */
const findCodex = () => {
  const launcher = which('codex');
  if (!launcher) {
    return undefined;
  }

  const packageRoot = path.resolve(path.dirname(fs.realpathSync(launcher)), '..');
  const vendor = path.join(
    packageRoot,
    'node_modules/@openai',
    `codex-${process.platform}-${process.arch}`,
    'vendor',
  );
  if (!fs.existsSync(vendor)) {
    return fs.realpathSync(launcher);
  }

  const [target] = fs.readdirSync(vendor);
  return path.join(vendor, target, 'bin', 'codex');
};

const codexConfig = ({ workspaces, extraWrites }) => {
  const protectedPaths = workspaces.flatMap((root) =>
    CODEX_PROTECTED_NAMES.map((name) => path.join(root, name)),
  );
  const writes = [':tmpdir', ':slash_tmp', ...workspaces, ...protectedPaths, ...extraWrites];

  return [
    `default_permissions = "${PROFILE}"`,
    `[permissions.${PROFILE}.filesystem]`,
    '":root" = "read"',
    ...[...new Set(writes)].map((entry) => `${JSON.stringify(entry)} = "write"`),
    ...workspaces.flatMap((root) =>
      HOOK_SETTINGS.map((name) => `${JSON.stringify(path.join(root, '.claude', name))} = "read"`),
    ),
    `[permissions.${PROFILE}.network]`,
    'enabled = true',
    '',
  ].join('\n');
};

/** A pattern for exactly this path, in any letter case: macOS treats those as the same file. */
const anyCase = (file) =>
  [...file]
    .map((char) => {
      if (/[sS]/u.test(char)) {
        return '(s|S|\u017f)';
      }
      return /[a-zA-Z]/u.test(char)
        ? `[${char.toLowerCase()}${char.toUpperCase()}]`
        : char.replace(/[^\w/-]/u, '[$&]');
    })
    .join('');

/**
 * Keeps the hook settings as they are. The folders holding them cannot be moved either, or a
 * prepared copy could take their place. `.claude` must exist before the sandbox starts.
 */
const seatbeltHookRules = (root) => {
  const folder = path.join(root, '.claude');
  return [
    `(deny file-write-unlink (literal ${JSON.stringify(root)}))`,
    `(deny file-write* (regex #"^${anyCase(folder)}$"))`,
    ...HOOK_SETTINGS.map(
      (name) => `(deny file-write* (regex #"^${anyCase(path.join(folder, name))}$"))`,
    ),
  ];
};

const seatbeltProfile = ({ workspaces, extraWrites }) => {
  const temps = ['/tmp', os.tmpdir()].map((folder) => fs.realpathSync(folder));
  const allowed = [...temps, ...workspaces, ...extraWrites];

  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${allowed.map((entry) => `(subpath ${JSON.stringify(entry)})`).join(' ')})`,
    ...workspaces.flatMap(seatbeltHookRules),
    '(allow file-write* (literal "/dev/null") (literal "/dev/ptmx")',
    '  (regex #"^/dev/(tty|fd/|stdout|stderr|dtracehelper)"))',
    '; ps runs as root, which macOS refuses inside a sandbox. It only reads.',
    '(allow process-exec* (with no-sandbox) (literal "/bin/ps"))',
    '; These would have a program outside the sandbox do the writing.',
    '(deny job-creation)',
    '(deny lsopen)',
    '(deny appleevent-send)',
    '; These change a file through a read-only handle (Codex denies the same two).',
    '(deny system-fcntl (fcntl-command 80 110))',
    '',
  ].join('\n');
};

/** Writes the sandbox's configuration into `configDir` and returns how to run a command in it. */
const codexSandbox = (binary) => ({
  id: 'codex',
  title: "Codex's sandbox",
  prepare(configDir, writable) {
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'config.toml'), codexConfig(writable));

    const argv = (cwd, command) => [
      '/usr/bin/env',
      `CODEX_HOME=${configDir}`,
      binary,
      'sandbox',
      '-P',
      PROFILE,
      '-C',
      cwd,
      '--',
      '/usr/bin/env',
      '-u',
      'CODEX_HOME',
      ...command,
    ];
    return { argv, breakConfig: () => fs.rmSync(path.join(configDir, 'config.toml')) };
  },
});

const seatbeltSandbox = {
  id: 'minimal',
  title: 'Minimal macOS profile',
  prepare(configDir, writable) {
    fs.mkdirSync(configDir, { recursive: true });
    const profile = path.join(configDir, 'profile.sb');
    fs.writeFileSync(profile, seatbeltProfile(writable));

    const argv = (_cwd, command) => ['/usr/bin/sandbox-exec', '-f', profile, ...command];
    return { argv, breakConfig: () => fs.rmSync(profile) };
  },
};

const here = path.dirname(fileURLToPath(import.meta.url));

/** The CLI's own rules and launcher. Bundled inside the CLI, so its packages are found. */
const loadShipped = async () => {
  const { build } = await import('esbuild');
  const outfile = path.resolve(here, '../../node_modules/.cache/hey-hey-sandbox-check/shipped.cjs');
  await build({
    entryPoints: [path.join(here, 'shipped-entry.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    logLevel: 'error',
    // The check runs the shared sandbox on systems that have not switched to it yet.
    plugins: [
      {
        name: 'shared-sandbox-everywhere',
        setup({ onLoad }) {
          onLoad({ filter: /[\\/]sandbox[\\/]rollout\.ts$/ }, () => ({
            contents: 'export const usesSharedSandbox = () => true;',
          }));
        },
      },
    ],
  });
  return createRequire(import.meta.url)(outfile);
};

/** Makes a prepared sandbox unable to start: its profile goes, or bubblewrap gets a bad option. */
const breakFiles = (folder) => {
  for (const name of fs.readdirSync(folder, { recursive: true })) {
    const file = path.join(folder, name);
    if (name.endsWith('.sb')) {
      fs.rmSync(file);
    } else if (/\/(bash|zsh)$/u.test(file)) {
      const wrapper = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file, wrapper.replaceAll('--die-with-parent', '--no-such-option'));
    }
  }
};

/** What Hey Hey itself runs providers in. It decides the extra writable places, not the check. */
const shippedSandbox = ({
  RunWorkspaceWriteBoundary,
  SandboxLauncher,
  createSandboxWriteRules,
}) => ({
  id: 'shipped',
  title: "Hey Hey's sandbox",
  async prepare(configDir, { workspaces }, provider = 'claude') {
    fs.mkdirSync(configDir, { recursive: true });
    const rules = await createSandboxWriteRules({
      provider,
      serviceRoots: workspaces,
      readOnly: false,
      evaluationWorkspace: false,
      providerFolders: [],
      readOnlyDirectories: [],
      controlDirectory: configDir,
    });
    let { argv: prefix } = await SandboxLauncher.create(rules, configDir);
    return {
      argv: (_cwd, command) => [...prefix, ...command],
      breakConfig: () => {
        breakFiles(configDir);
        prefix = prefix.map((part) => (part === '--die-with-parent' ? '--no-such-option' : part));
      },
    };
  },
  /** Everything Hey Hey starts Claude with, for one checkout. */
  async prepareClaude(configDir, cwd) {
    const boundary = await RunWorkspaceWriteBoundary.create(
      {
        ok: true,
        runMode: 'default',
        repositoryPathForRunStarted: cwd,
        cwd,
        allowedRepositoryRoots: [cwd],
        bindingRepositoryPath: cwd,
        workspaceRoot: null,
      },
      { runScopeId: 'sandbox-check', providerStateRoot: configDir },
    );
    return {
      launch: await boundary.claudeLaunch(),
      breakConfig: () => breakFiles(configDir),
      dispose: () => boundary.dispose(),
    };
  },
});

/** `compare` adds the two sandboxes the shipped one was chosen from. */
export const availableSandboxes = async (compare) => {
  const shipped = shippedSandbox(await loadShipped());
  if (!compare) {
    return [shipped];
  }

  const codex = findCodex();
  return [
    shipped,
    ...(codex ? [codexSandbox(codex)] : []),
    ...(process.platform === 'darwin' ? [seatbeltSandbox] : []),
  ];
};
