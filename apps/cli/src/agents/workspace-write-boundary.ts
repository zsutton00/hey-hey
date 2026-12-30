import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { debuglog } from 'node:util';
import type { ResolvedRunWorkspace } from './run-scope';
import type { ServerLogger } from '../server/logger';
import { resolvePlatformDataRoot } from '../session/paths';
import { canonicalizePotentialPath, dedupe, isWithinRoot } from './sandbox/canonical-path';
import { writeClaudeShell } from './sandbox/claude-shell';
import { CodexExecutor, type CodexExecutorConnection } from './sandbox/codex-executor';
import { FileToolCheck } from './sandbox/file-tool-check';
import { usesSharedSandbox, type SandboxedProvider } from './sandbox/rollout';
import { SandboxLauncher } from './sandbox/sandbox-launcher';
import { createSandboxWriteRules, protectedProjectFiles } from './sandbox/write-rules';

export { canonicalizePotentialPath } from './sandbox/canonical-path';

/**
 * Claude's process is never wrapped, so it keeps its sessions in the user's real
 * Claude config dir. Its shell commands run either in its own native sandbox or,
 * once Claude has moved on this system, in the shared one.
 */
export interface ClaudeWorkspaceContainment {
  readonly additionalDirectories: readonly string[];
  readonly settings: {
    readonly sandbox: ClaudeSandboxConfiguration;
    readonly permissions: { readonly allow: readonly string[] };
  };
  readonly settingSources: readonly string[];
}

/** What a Claude process is launched with. */
export interface ClaudeLaunchContainment {
  readonly additionalDirectories: readonly string[];
  readonly settings: {
    readonly sandbox: ClaudeSandboxConfiguration | { readonly enabled: false };
    readonly permissions: { readonly allow: readonly string[] };
    readonly disableAllHooks: false;
    readonly env?: Readonly<Record<string, string>>;
  };
  readonly settingSources: readonly string[];
  /** Set in the process too, so a project's settings cannot replace it. */
  readonly environment: Readonly<Record<string, string>>;
  readonly fileToolHook: FileToolCheck['hook'];
  /** For files Claude reads at launch and may read again: no command can write here. */
  readonly launchDirectory: string;
}

type ClaudeSandboxFilesystem = {
  readonly allowWrite: readonly string[];
  readonly denyWrite?: readonly string[];
  readonly allowRead: readonly string[];
};

type ClaudeSandboxConfiguration = {
  readonly enabled: true;
  readonly failIfUnavailable: true;
  readonly allowUnsandboxedCommands: false;
  readonly excludedCommands: readonly string[];
  readonly filesystem: ClaudeSandboxFilesystem;
  readonly network: { readonly allowAllUnixSockets: true; readonly allowLocalBinding: true };
};

// The sandbox bounds writes only. It fails closed (the turn fails if it cannot
// start, Bash never runs unsandboxed), and otherwise behaves like the user's
// terminal: host sockets (Docker, ssh-agent) and local ports stay reachable.
// Write-capable sessions may reach remote hosts over ssh/scp/rsync.
const REMOTE_SHELL_COMMANDS = ['ssh', 'scp', 'rsync'] as const;

// Sessions load the same settings a plain `claude` launch would. The --settings
// sandbox wins over these scopes, so the write roots above still bound writes.
const CLAUDE_SETTING_SOURCES = ['user', 'project', 'local'] as const;

// Agents read anywhere without asking. Without this rule Claude prompts for a
// chained or piped command that reads outside its session folders. A rule, not
// `--add-dir`, which would also widen where the agent may write. The user's deny
// rules still win.
const CLAUDE_ALLOW_RULES = ['Read(//**)'] as const;

const claudeSandboxConfiguration = (
  filesystem: ClaudeSandboxFilesystem,
  excludedCommands: readonly string[] = [],
): ClaudeSandboxConfiguration => ({
  enabled: true,
  failIfUnavailable: true,
  allowUnsandboxedCommands: false,
  excludedCommands,
  filesystem,
  network: { allowAllUnixSockets: true, allowLocalBinding: true },
});

export interface ProviderProcessContainment {
  readonly command: string;
  readonly argsPrefix: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

export interface RunWorkspaceWriteBoundaryOptions {
  /** Stable identity used to preserve provider session state across Run re-materialization. */
  /** Names provider history that outlives this boundary. Without it, history is temporary. */
  readonly runScopeId?: string | undefined;
  /** Test seam for the durable provider-state parent directory. */
  readonly providerStateRoot?: string;
  /** Existing directories providers may read but must never write or track. */
  readonly readOnlyDirectories?: readonly string[];
  /** A coding evaluation's bound workspace is its only repository write root. */
  readonly evaluationWorkspace?: boolean;
  readonly logger?: ServerLogger;
  /** Test seam: real temp folders contain every test fixture. */
  readonly tempFolders?: readonly string[];
}

export class WorkspaceWriteOutsideRunError extends Error {
  public constructor(
    public readonly requestedPath: string,
    public readonly canonicalPath: string,
    public readonly allowedRepositoryRoots: readonly string[],
  ) {
    super(`Write target ${canonicalPath} is outside the Run workspace.`);
    this.name = 'WorkspaceWriteOutsideRunError';
  }
}

const debug = debuglog('heyhey:workspace-write-boundary');
const MAX_UNIX_SOCKET_PATH_BYTES = 103;
// Reserve a signed 32-bit PID and every base-36 digit of the largest safely
// incrementable JavaScript integer used by sandbox-runtime's socket counter.
const MAX_MUX_SOCKET_NAME = `srt-mux-2147483647-${Number.MAX_SAFE_INTEGER.toString(36)}.sock`;

const defaultProviderStateRoot = (): string =>
  path.join(resolvePlatformDataRoot(), 'provider-state');

const providerStateDirectoryName = (runScopeId: string): string =>
  createHash('sha256').update(runScopeId).digest('hex');

const seedIfPresent = async (source: string, destination: string): Promise<void> => {
  try {
    await fs.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'EEXIST') {
      throw error;
    }
  }
};

const resolveSandboxRuntimeModuleUrl = (): string => {
  const requireFromHere = createRequire(__filename);
  return pathToFileURL(requireFromHere.resolve('@anthropic-ai/sandbox-runtime')).href;
};

const buildSandboxLauncherSource = (): string => `
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { SandboxManager } from ${JSON.stringify(resolveSandboxRuntimeModuleUrl())};

const [settingsPath, command, ...args] = process.argv.slice(2);
if (!settingsPath || !command) throw new Error('Sandbox launcher requires settings and a command.');
const config = JSON.parse(await readFile(settingsPath, 'utf8'));
if (command === 'agy' && process.platform === 'darwin') {
  // run_command opens a pseudo-terminal, even for noninteractive commands.
  config.allowPty = true;
  // Go's TLS verifier consults the user's trust service on macOS.
  config.network.allowMachLookup = ['com.apple.trustd.agent'];
}
await SandboxManager.initialize(config, async () => true);
const quote = (value) => "'" + value.replaceAll("'", "'\\"'\\"'") + "'";
const wrapped = await SandboxManager.wrapWithSandboxArgv(
  [command, ...args].map(quote).join(' '),
  undefined,
  undefined,
  undefined,
  process.cwd(),
);
const child = spawn(wrapped.argv[0], wrapped.argv.slice(1), {
  cwd: process.cwd(),
  env: { ...process.env, ...wrapped.env },
  stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
const exitCode = await new Promise((resolve, reject) => {
  child.once('error', reject);
  child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
});
await SandboxManager.reset();
process.exit(exitCode);
`;

export class RunWorkspaceWriteBoundary {
  public readonly cwd: string;
  public readonly allowedRepositoryRoots: readonly string[];
  public readonly readOnlyDirectories: readonly string[];
  private readonly launchers = new Map<string, Promise<SandboxLauncher>>();
  private readonly fileToolChecks = new Map<boolean, Promise<FileToolCheck>>();
  private codexExecutor: { readOnly: boolean; executor: CodexExecutor } | null = null;

  private constructor(
    cwd: string,
    allowedRepositoryRoots: readonly string[],
    readOnlyDirectories: readonly string[],
    private readonly resolvedWorkspaceCwd: string,
    private readonly resolvedWorkspaceRoots: readonly string[],
    private readonly runtimeDirectory: string,
    private readonly sandboxSettingsPath: string,
    private readonly readOnlySandboxSettingsPath: string,
    private readonly sandboxLauncherPath: string,
    private readonly providerRuntimeDirectory: string,
    private readonly providerTempDirectory: string,
    private readonly xdgDataDirectory: string,
    private readonly homeDirectory: string,
    private readonly controlDirectory: string,
    private readonly options: RunWorkspaceWriteBoundaryOptions | undefined,
  ) {
    this.cwd = cwd;
    this.allowedRepositoryRoots = allowedRepositoryRoots;
    this.readOnlyDirectories = readOnlyDirectories;
  }

  public static async create(
    workspace: ResolvedRunWorkspace,
    options?: RunWorkspaceWriteBoundaryOptions,
  ): Promise<RunWorkspaceWriteBoundary> {
    const resolvedWorkspaceCwd = path.resolve(workspace.cwd);
    const resolvedWorkspaceRoots = dedupe(
      workspace.allowedRepositoryRoots.map((root) => path.resolve(root)),
    );
    const canonicalRoots = dedupe(
      await Promise.all(resolvedWorkspaceRoots.map((root) => canonicalizePotentialPath(root))),
    );
    const canonicalCwd = await canonicalizePotentialPath(resolvedWorkspaceCwd);
    if (!canonicalRoots.some((root) => isWithinRoot(canonicalCwd, root))) {
      throw new Error(`Run workspace cwd ${canonicalCwd} is outside its allowed repository roots.`);
    }
    const requestedReadOnlyDirectories = dedupe(
      (options?.readOnlyDirectories ?? []).map((directory) => path.resolve(directory)),
    );
    const canonicalReadOnlyDirectories = dedupe(
      await Promise.all(requestedReadOnlyDirectories.map((directory) => fs.realpath(directory))),
    );
    for (const readOnlyDirectory of canonicalReadOnlyDirectories) {
      if (canonicalRoots.some((root) => isWithinRoot(readOnlyDirectory, root))) {
        throw new Error(
          `Read-only directory ${readOnlyDirectory} must be outside writable repository roots.`,
        );
      }
    }

    const runtimeDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'hh-'));
    // Temp folders are writable in the shared sandbox, so what limits a session lives elsewhere.
    // Without options the shared sandbox refuses this folder, rather than run with it writable.
    const controlRoot = options
      ? path.join(options.providerStateRoot ?? defaultProviderStateRoot(), 'sandbox')
      : path.join(runtimeDirectory, 'sandbox');
    let controlDirectory: string | null = null;
    try {
      const providerTempDirectory = path.join(runtimeDirectory, 't');
      const socketPathBytes = Buffer.byteLength(
        path.join(providerTempDirectory, MAX_MUX_SOCKET_NAME),
      );
      debug(
        'Validating sandbox socket path: bytes=%d limit=%d',
        socketPathBytes,
        MAX_UNIX_SOCKET_PATH_BYTES,
      );
      if (process.platform !== 'win32' && socketPathBytes > MAX_UNIX_SOCKET_PATH_BYTES) {
        debug('Rejecting sandbox temporary directory: socket path exceeds limit');
        throw new Error(
          `Sandbox temporary directory ${providerTempDirectory} is too long: mux socket paths may require ${socketPathBytes} bytes (limit ${MAX_UNIX_SOCKET_PATH_BYTES}). Set TMPDIR to a shorter directory before starting the CLI.`,
        );
      }
      await fs.mkdir(controlRoot, { recursive: true, mode: 0o700 });
      controlDirectory = await fs.realpath(await fs.mkdtemp(path.join(controlRoot, 'run-')));
      const sandboxSettingsPath = path.join(controlDirectory, 'srt-settings.json');
      const readOnlySandboxSettingsPath = path.join(
        controlDirectory,
        'srt-read-only-settings.json',
      );
      const sandboxLauncherPath = path.join(controlDirectory, 'sandbox-launcher.mjs');
      const providerRuntimeDirectory = path.join(runtimeDirectory, 'provider-state');
      const xdgDataDirectory = options?.runScopeId
        ? path.join(
            options.providerStateRoot ?? defaultProviderStateRoot(),
            providerStateDirectoryName(options.runScopeId),
            'data',
          )
        : path.join(providerRuntimeDirectory, 'data');
      // Antigravity gets a private data directory that outlives the Run's re-materialization,
      // so a resumed session finds its own history but nothing else of the user's.
      // Nothing is copied into it: agy's sign-in stays in agy's own storage.
      const homeDirectory = options?.runScopeId
        ? path.join(
            options.providerStateRoot ?? defaultProviderStateRoot(),
            providerStateDirectoryName(options.runScopeId),
            'home',
          )
        : path.join(providerRuntimeDirectory, 'home');
      await fs.mkdir(path.join(xdgDataDirectory, 'opencode'), { recursive: true });
      await fs.mkdir(homeDirectory, { recursive: true });
      await fs.mkdir(providerTempDirectory);
      await Promise.all(
        ['cache', 'state'].map((directory) =>
          fs.mkdir(path.join(providerRuntimeDirectory, directory), { recursive: true }),
        ),
      );
      const sourceXdgDataDirectory =
        process.env['XDG_DATA_HOME'] ?? path.join(os.homedir(), '.local', 'share');
      await seedIfPresent(
        path.join(sourceXdgDataDirectory, 'opencode', 'auth.json'),
        path.join(xdgDataDirectory, 'opencode', 'auth.json'),
      );
      const sandboxSettings = {
        filesystem: {
          allowWrite: dedupe([
            ...canonicalRoots,
            providerRuntimeDirectory,
            providerTempDirectory,
            xdgDataDirectory,
            homeDirectory,
          ]),
          denyWrite: [],
          denyRead: [],
          allowRead: canonicalReadOnlyDirectories,
        },
        network: {
          allowedDomains: [],
          deniedDomains: [],
          allowLocalBinding: true,
          allowAllUnixSockets: true,
        },
      };
      await fs.writeFile(sandboxSettingsPath, JSON.stringify(sandboxSettings), 'utf8');
      await fs.writeFile(
        readOnlySandboxSettingsPath,
        JSON.stringify({
          ...sandboxSettings,
          filesystem: {
            ...sandboxSettings.filesystem,
            allowWrite: dedupe([
              providerRuntimeDirectory,
              providerTempDirectory,
              xdgDataDirectory,
              homeDirectory,
            ]),
          },
        }),
        'utf8',
      );
      await fs.writeFile(sandboxLauncherPath, buildSandboxLauncherSource(), 'utf8');

      debug('Created sandbox runtime directory %s', runtimeDirectory);
      return new RunWorkspaceWriteBoundary(
        canonicalCwd,
        Object.freeze(canonicalRoots),
        Object.freeze(canonicalReadOnlyDirectories),
        resolvedWorkspaceCwd,
        Object.freeze(resolvedWorkspaceRoots),
        runtimeDirectory,
        sandboxSettingsPath,
        readOnlySandboxSettingsPath,
        sandboxLauncherPath,
        providerRuntimeDirectory,
        providerTempDirectory,
        xdgDataDirectory,
        homeDirectory,
        controlDirectory,
        options,
      );
    } catch (error) {
      await fs.rm(runtimeDirectory, { recursive: true, force: true }).catch(() => undefined);
      if (controlDirectory) {
        await fs.rm(controlDirectory, { recursive: true, force: true }).catch(() => undefined);
      }
      throw error;
    }
  }

  public matchesWorkspace(
    workspace: ResolvedRunWorkspace,
    readOnlyDirectories: readonly string[] = [],
  ): boolean {
    const roots = dedupe(workspace.allowedRepositoryRoots.map((root) => path.resolve(root)));
    const readRoots = dedupe(readOnlyDirectories.map((root) => path.resolve(root)));
    return (
      path.resolve(workspace.cwd) === this.resolvedWorkspaceCwd &&
      roots.length === this.resolvedWorkspaceRoots.length &&
      roots.every((root, index) => root === this.resolvedWorkspaceRoots[index]) &&
      readRoots.length === this.readOnlyDirectories.length &&
      readRoots.every((root, index) => root === this.readOnlyDirectories[index])
    );
  }

  public async resolveWriteTarget(requestedPath: string): Promise<string> {
    const absoluteTarget = path.isAbsolute(requestedPath)
      ? path.normalize(requestedPath)
      : path.resolve(this.cwd, requestedPath);
    const canonicalTarget = await canonicalizePotentialPath(absoluteTarget);
    if (!this.allowedRepositoryRoots.some((root) => isWithinRoot(canonicalTarget, root))) {
      throw new WorkspaceWriteOutsideRunError(
        requestedPath,
        canonicalTarget,
        this.allowedRepositoryRoots,
      );
    }
    return canonicalTarget;
  }

  public async assertWriteTargets(requestedPaths: readonly string[]): Promise<readonly string[]> {
    return Promise.all(
      requestedPaths.map((requestedPath) => this.resolveWriteTarget(requestedPath)),
    );
  }

  /**
   * Where one of Claude's own file tools may write: the Services, except the project settings
   * whose hooks run outside the sandbox. Read-only sessions may write nowhere.
   */
  public async resolveClaudeWriteTarget(requestedPath: string, readOnly = false): Promise<string> {
    const target = await this.resolveWriteTarget(requestedPath);
    if (readOnly) {
      throw new Error(`This session is read-only, so ${target} was not changed.`);
    }

    const settings = protectedProjectFiles('claude', this.allowedRepositoryRoots);
    if (await namesOneOf(target, settings)) {
      throw new Error(
        `${target} was not changed: hooks set there run outside the sandbox, so only the user may edit it.`,
      );
    }
    return target;
  }

  /** The launcher for one provider's rules, started once and reused for the Run. */
  private launcher(provider: SandboxedProvider, readOnly: boolean): Promise<SandboxLauncher> {
    const key = `${provider}-${readOnly ? 'read-only' : 'session'}`;
    const existing = this.launchers.get(key);
    if (existing) {
      return existing;
    }

    const wholeProcess = provider === 'opencode' || provider === 'antigravity';
    const created = (async () => {
      const directory = path.join(this.controlDirectory, key);
      await fs.mkdir(directory, { recursive: true });
      const rules = await createSandboxWriteRules({
        provider,
        serviceRoots: this.allowedRepositoryRoots,
        readOnly,
        evaluationWorkspace: this.options?.evaluationWorkspace === true,
        providerFolders: wholeProcess
          ? [this.providerRuntimeDirectory, this.xdgDataDirectory, this.homeDirectory]
          : [],
        readOnlyDirectories: this.readOnlyDirectories,
        controlDirectory: this.controlDirectory,
        tempFolders: this.options?.tempFolders,
      });
      const launcher = await SandboxLauncher.create(rules, directory);
      this.options?.logger?.info('sandbox.launcher.ready', { provider, readOnly, rules });
      return launcher;
    })();
    this.launchers.set(key, created);
    created.catch((error: unknown) => {
      // A later turn may try again, for example once bubblewrap is installed.
      this.launchers.delete(key);
      this.options?.logger?.error('sandbox.launcher.unavailable', { provider, readOnly, error });
    });
    return created;
  }

  /** Limits for one Claude process. Fails when its shell sandbox cannot start. */
  public async claudeLaunch(readOnly = false): Promise<ClaudeLaunchContainment> {
    const native = readOnly ? this.claudeReadOnlyContainment() : this.claudeContainment();
    const launchDirectory = path.join(this.controlDirectory, 'claude-launch');
    await fs.mkdir(launchDirectory, { recursive: true });
    const common = {
      ...native,
      fileToolHook: (await this.fileToolCheck(readOnly)).hook,
      launchDirectory,
    };
    if (!usesSharedSandbox('claude')) {
      return {
        ...common,
        settings: { ...native.settings, disableAllHooks: false },
        environment: {},
      };
    }

    const { argv } = await this.launcher('claude', readOnly);
    const environment = {
      CLAUDE_CODE_SHELL: await writeClaudeShell({
        sandboxArgv: argv,
        controlDirectory: this.controlDirectory,
        name: readOnly ? 'claude-shell-read-only' : 'claude-shell',
        logger: this.options?.logger,
      }),
      // PowerShell commands would not go through that shell.
      CLAUDE_CODE_USE_POWERSHELL_TOOL: '0',
    };
    return {
      ...common,
      settings: {
        sandbox: { enabled: false },
        permissions: native.settings.permissions,
        disableAllHooks: false,
        env: environment,
      },
      environment,
    };
  }

  private fileToolCheck(readOnly: boolean): Promise<FileToolCheck> {
    let check = this.fileToolChecks.get(readOnly);
    if (!check) {
      check = FileToolCheck.start(
        (target) => this.resolveClaudeWriteTarget(target, readOnly),
        this.controlDirectory,
        this.options?.logger,
      );
      this.fileToolChecks.set(readOnly, check);
    }
    return check;
  }

  /** Limits for a provider whose whole process runs in the sandbox. */
  public async processLaunch(
    provider: 'opencode' | 'antigravity',
    readOnly = false,
  ): Promise<ProviderProcessContainment> {
    const previous = readOnly ? this.readOnlyProcessContainment() : this.processContainment();
    if (!usesSharedSandbox(provider)) {
      return previous;
    }

    const [command, ...argsPrefix] = (await this.launcher(provider, readOnly)).argv;
    // The system temp folder is writable, so the provider uses it like any other program.
    const { TMPDIR: _privateTemp, ...env } = previous.env;
    return { command, argsPrefix, env };
  }

  public async antigravityLaunch(readOnly = false) {
    return {
      ...(await this.processLaunch('antigravity', readOnly)),
      geminiDirectory: path.relative(os.homedir(), this.homeDirectory),
    };
  }

  /** A folder outside every repository that no session can write. */
  public get neutralDirectory(): string {
    return this.controlDirectory;
  }

  /** Codex's command executor in the shared sandbox, started again if it has stopped. */
  public async codexExecutorConnection(
    env: NodeJS.ProcessEnv,
    readOnly = false,
  ): Promise<CodexExecutorConnection> {
    const current = this.codexExecutor;
    if (current?.readOnly === readOnly && current.executor.running) {
      return current.executor.connection;
    }

    current?.executor.stop();
    this.codexExecutor = null;
    const { argv } = await this.launcher('codex', readOnly);
    const executor = await CodexExecutor.start({
      sandboxArgv: argv,
      cwd: this.cwd,
      env,
      logger: this.options?.logger,
    });
    this.codexExecutor = { readOnly, executor };
    return executor.connection;
  }

  public claudeContainment(): ClaudeWorkspaceContainment {
    return {
      additionalDirectories: [
        ...this.allowedRepositoryRoots.filter((root) => root !== this.cwd),
        ...this.readOnlyDirectories,
      ],
      settings: {
        sandbox: claudeSandboxConfiguration(
          {
            allowWrite: this.allowedRepositoryRoots,
            allowRead: this.readOnlyDirectories,
          },
          REMOTE_SHELL_COMMANDS,
        ),
        permissions: { allow: CLAUDE_ALLOW_RULES },
      },
      settingSources: CLAUDE_SETTING_SOURCES,
    };
  }

  public claudeReadOnlyContainment(): ClaudeWorkspaceContainment {
    return {
      ...this.claudeContainment(),
      settings: {
        sandbox: claudeSandboxConfiguration({
          allowWrite: [],
          // Claude implicitly allows cwd; explicitly deny the selected repositories.
          denyWrite: this.allowedRepositoryRoots,
          allowRead: this.readOnlyDirectories,
        }),
        permissions: { allow: CLAUDE_ALLOW_RULES },
      },
    };
  }

  /** Outer sandbox-runtime launcher for OpenCode; Claude uses its native sandbox. */
  public processContainment(): ProviderProcessContainment {
    return {
      command: process.execPath,
      argsPrefix: [this.sandboxLauncherPath, this.sandboxSettingsPath],
      env: {
        XDG_DATA_HOME: this.xdgDataDirectory,
        XDG_CACHE_HOME: path.join(this.providerRuntimeDirectory, 'cache'),
        XDG_STATE_HOME: path.join(this.providerRuntimeDirectory, 'state'),
        TMPDIR: this.providerTempDirectory,
      },
    };
  }

  /**
   * Outer sandbox for `agy`. Its private data directory holds the Run's history.
   * The signed-in home remains readable for provider-owned credential lookup.
   *
   * `/tmp` is writable only once Antigravity has moved to the shared sandbox.
   */
  public antigravityContainment(readOnlyFilesystem = false) {
    const base = readOnlyFilesystem ? this.readOnlyProcessContainment() : this.processContainment();
    return { ...base, geminiDirectory: path.relative(os.homedir(), this.homeDirectory) };
  }

  public readOnlyProcessContainment(): ProviderProcessContainment {
    return {
      ...this.processContainment(),
      argsPrefix: [this.sandboxLauncherPath, this.readOnlySandboxSettingsPath],
    };
  }

  public async dispose(): Promise<void> {
    this.codexExecutor?.executor.stop();
    this.codexExecutor = null;
    const checks = await Promise.allSettled(this.fileToolChecks.values());
    const launchers = await Promise.allSettled(this.launchers.values());
    await Promise.allSettled([
      ...checks.map((check) => (check.status === 'fulfilled' ? check.value.close() : undefined)),
      ...launchers.map((entry) =>
        entry.status === 'fulfilled' ? entry.value.dispose() : undefined,
      ),
    ]);
    await fs.rm(this.runtimeDirectory, { recursive: true, force: true });
    await fs.rm(this.controlDirectory, { recursive: true, force: true });
  }
}

/** Whether a path is one of these files, under another spelling or through a hard link. */
const namesOneOf = async (target: string, files: readonly string[]): Promise<boolean> => {
  const fold = (file: string): string => file.normalize('NFKC').toLowerCase();
  if (files.some((file) => fold(file) === fold(target))) {
    return true;
  }

  const identity = async (file: string): Promise<string | null> => {
    const stat = await fs.stat(file).catch(() => null);
    return stat ? `${String(stat.dev)}:${String(stat.ino)}` : null;
  };
  const targetIdentity = await identity(target);
  return (
    targetIdentity !== null && (await Promise.all(files.map(identity))).includes(targetIdentity)
  );
};
