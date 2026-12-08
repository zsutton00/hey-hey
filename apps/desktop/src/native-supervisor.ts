import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import {
  BundleInstallation,
  cliVersion,
  createLocalHandoff,
  LOCAL_AGENT_PORT_VARIABLE,
  localApiEnvironment,
  LocalLifecycleOwners,
  localWebOrigin,
  localWebSocketUrl,
  ModelDownloader,
  provisioningSql,
  safeStartupCause,
  StaleLifecycleLockError,
  StartupDiagnostics,
  StructuredServerLogger,
  TroubleshootingPrompt,
  waitUntilReady,
  type ClipboardWriter,
  type DownloadDetail,
  type InstallationSecrets,
  type NativeStartupStage,
  type PreparedPrompt,
} from '@hey-hey/cli/local-supervisor';
import { verifyModel, verifyRuntime } from '../../../scripts/desktop-runtime/manifest.mjs';
import { migrateWorkspace } from '../migrations.mjs';
import { collectNativeEvidence } from './native-evidence.ts';
import { NativeChild, runTool, type ProcessOptions, type StopOutcome } from './native-process.ts';
import {
  idleServiceSteps,
  SERVICE_STEPS,
  type ServiceStep,
  type ServiceSteps,
} from './service-steps.ts';
import {
  ChildOwnershipError,
  ChildStopError,
  markerBelongsToProfile,
  verifyChild,
  waitForRecordedExit,
} from './process-identity.ts';
import { WorkspaceIngress } from './workspace-ingress.ts';
import {
  assertLoopbackPortFree,
  DesktopProfile,
  freeLoopbackPort,
  type ChildRecord,
  type NativeService,
  type StablePorts,
} from './profile.ts';

const run = promisify(execFile);
const LOOPBACK = '127.0.0.1';
const POSTGRES_ADMIN = 'postgres';
const WORKER_NAMES = ['api', 'ui', 'cli'] as const;
type WorkerName = (typeof WORKER_NAMES)[number];

/** Where a Node worker's entrypoint lives and which directory it runs from. */
export interface WorkerEntry {
  entrypoint: string;
  cwd: string;
}

export interface NativeSupervisorOptions {
  profileDirectory: string;
  /** The directory holding runtime-manifest.json. */
  runtimeDirectory: string;
  /** The release this bundle was finalized for; null for a staging runtime. */
  release: string | null;
  /** Runs the API, UI and bridge workers: Electron with ELECTRON_RUN_AS_NODE, or Node in tests. */
  nodeExecutable: string;
  clipboard: ClipboardWriter;
  onBridgeMessage?: (message: unknown) => void;
  /** Overrides the manifest's worker slots; a staging runtime has none. */
  workers?: Partial<Record<WorkerName, WorkerEntry>>;
  uiDistDirectory?: string;
  migrationsDirectory?: string;
  /** Test fixtures only. People never choose where the model comes from. */
  modelBaseUrl?: string;
  readinessTimeoutMs?: number;
}

/** What the startup window shows when startup failed. */
export interface StartupFailure {
  code: string;
  message: string;
  attemptId: string;
  sessionId: string;
  /** 1 for the first attempt of this launch, then one more for each retry. */
  attempt: number;
  journalPath: string;
  evidenceSaved: boolean;
  /** True only when a proven-stale lock can be removed safely. */
  canCleanUp: boolean;
}

export type SupervisorState =
  | {
      kind: 'starting';
      stage: NativeStartupStage;
      /** Null until the model on disk has been checked. */
      modelNeeded: boolean | null;
      detail: DownloadDetail | null;
      steps: ServiceSteps;
    }
  | { kind: 'ready'; origin: string; workspaceUrl: string; modelDownloaded: boolean }
  | {
      kind: 'failed';
      stage: NativeStartupStage;
      modelNeeded: boolean | null;
      failure: StartupFailure;
      steps: ServiceSteps;
    }
  | { kind: 'stopping' }
  | { kind: 'stopped' };

/** Quit was confirmed while startup was still running; nothing further is started. */
class StartupCancelledError extends Error {
  readonly code = 'STARTUP_CANCELLED';
}

/** The profile records a later release than this bundle, which must not touch its data. */
export class ProfileReleaseNewerError extends Error {
  readonly code = 'PROFILE_RELEASE_NEWER';
}

interface RuntimeManifest {
  release: string | null;
  workers: Record<WorkerName, { release: string; entrypoint: string } | null>;
  model: {
    repository: string;
    revision: string;
    files: Array<{ name: string; sourcePath: string; sha256: string }>;
  };
}

interface RunningEndpoints {
  ports: StablePorts;
  postgres: number;
  valkey: number;
  api: number;
  graphSearch: number;
  ui: number;
}

/** Shutdown runs in reverse dependency order; the browser-facing listener closes first. */
const SHUTDOWN_ORDER: readonly NativeService[] = [
  'ui',
  'bridge',
  'api',
  'graph-search',
  'valkey',
  'postgres',
];

function compareReleases(left: string, right: string): number {
  return left.localeCompare(right, undefined, { numeric: true });
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Startup fails only inside the step that was running, so that step is the one that failed. */
function failRunningStep(steps: ServiceSteps): ServiceSteps {
  const running = SERVICE_STEPS.find((step) => steps[step].phase === 'started');
  if (running === undefined) {
    return steps;
  }
  return { ...steps, [running]: { ...steps[running], phase: 'failed' } };
}

/**
 * Runs Hey Hey's services as native processes from the app bundle, entirely under the profile's
 * lifecycle lock. Starts them in dependency order and opens the browser-facing origin last, so
 * nothing in a browser can reach a half-started workspace.
 */
export class NativeSupervisor extends EventEmitter<{ change: [SupervisorState] }> {
  state: SupervisorState = {
    kind: 'starting',
    stage: 'Locking the workspace data',
    modelNeeded: null,
    detail: null,
    steps: idleServiceSteps(),
  };

  readonly profile: DesktopProfile;
  readonly installation: BundleInstallation;
  readonly owners: LocalLifecycleOwners<BundleInstallation>;
  private readonly options: NativeSupervisorOptions;
  private readonly logger = new StructuredServerLogger({}, { component: 'desktop-supervisor' });
  private readonly troubleshooting: TroubleshootingPrompt;
  private readonly children = new Map<NativeService, NativeChild>();
  private diagnostics: StartupDiagnostics | undefined;
  private attempt = 0;
  private releaseLock: (() => Promise<void>) | undefined;
  private modelNeeded: boolean | null = null;
  private steps: ServiceSteps = idleServiceSteps();
  private starting: Promise<boolean> | undefined;
  private cancelled = false;
  private browserHandoff: (() => Promise<string>) | undefined;
  private ingress: WorkspaceIngress | undefined;

  constructor(options: NativeSupervisorOptions) {
    super();
    this.options = options;
    this.profile = new DesktopProfile(options.profileDirectory);
    this.installation = new BundleInstallation(options.profileDirectory);
    this.owners = new LocalLifecycleOwners(this.installation);
    this.troubleshooting = new TroubleshootingPrompt(
      options.clipboard,
      cliVersion,
      (text) => process.stdout.write(`${text}\n`),
      async () => join(this.workerRoot('cli'), 'docs'),
      {
        fallback: 'open View startup details again',
        again: 'It is also under View startup details in the Hey Hey startup window.',
      },
      {
        name: 'the Hey Hey desktop app',
        retry: 'choosing Retry in the Hey Hey startup window',
      },
    );
  }

  get holdsLock(): boolean {
    return this.releaseLock !== undefined;
  }

  private show(state: SupervisorState): void {
    this.state = state;
    this.emit('change', state);
  }

  /** Starts every service and opens the workspace origin. Resolves false when startup failed. */
  start(): Promise<boolean> {
    if (this.state.kind === 'stopping') {
      return Promise.resolve(false);
    }
    if (this.state.kind === 'ready') {
      return Promise.resolve(true);
    }
    this.starting ??= this.startOnce().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async startOnce(): Promise<boolean> {
    this.cancelled = false;
    this.beginAttempt();
    this.steps = idleServiceSteps();
    let stage: NativeStartupStage = 'Locking the workspace data';
    let modelDownloaded = false;
    const enter = (next: NativeStartupStage) => {
      if (this.cancelled) {
        throw new StartupCancelledError('Startup was stopped because Hey Hey is quitting.');
      }
      stage = next;
      this.logger.info('local.application.state', { state: 'progress', action: next });
      this.show({
        kind: 'starting',
        stage,
        modelNeeded: this.modelNeeded,
        detail: null,
        steps: this.steps,
      });
    };

    try {
      enter('Locking the workspace data');
      this.releaseLock ??= await this.owners.acquire();
      this.modelNeeded = await this.modelMissing();

      enter('Cleaning up after an earlier run');
      await this.stopChildren(false);
      await this.stopLeftovers();
      this.children.clear();

      enter('Validating the app bundle');
      const manifest: RuntimeManifest = await verifyRuntime(
        this.options.runtimeDirectory,
        this.options.release,
      );

      enter('Preparing installation identity');
      const { secrets, recorded } = await this.prepareIdentity();
      const ports = await this.profile.stablePorts();
      await assertLoopbackPortFree(ports.web, 'web');
      await assertLoopbackPortFree(ports.bridge, 'bridge');
      const endpoints: RunningEndpoints = {
        ports,
        postgres: await freeLoopbackPort(),
        valkey: await freeLoopbackPort(),
        api: await freeLoopbackPort(),
        graphSearch: await freeLoopbackPort(),
        ui: await freeLoopbackPort(),
      };

      enter('Initializing the database');
      await this.initializeDatabase(secrets);

      enter('Starting PostgreSQL');
      await this.startPostgres(endpoints);

      enter('Starting Valkey');
      await this.startValkey(endpoints);

      enter('Provisioning the application databases');
      await this.provision(secrets, endpoints);

      enter('Migrating the workspace database');
      await migrateWorkspace({
        connectionString: `postgresql://heyhey:${secrets.api}@${LOOPBACK}:${String(endpoints.postgres)}/heyhey`,
        migrationsDirectory: this.migrationsDirectory,
      });

      if (this.modelNeeded) {
        enter('Downloading the search model');
        await this.downloadModel(manifest);
        modelDownloaded = true;
      }

      enter('Starting the private API');
      await this.runStep('api', () => this.startApi(manifest, secrets, endpoints));

      enter('Starting graph and search');
      await this.runStep('graph-search', () => this.startGraphSearch(secrets, endpoints));

      enter('Starting the Agent Bridge');
      await this.runStep('bridge', () => this.startBridge(manifest, endpoints));

      enter('Opening the workspace');
      this.reportStep('workspace', 'started');
      await this.startUi(manifest, endpoints);

      if (recorded !== this.options.release) {
        const current = await this.installation.read();
        if (current) {
          await this.installation.recordRelease(current, this.options.release);
        }
      }
      const origin = localWebOrigin(ports.web);
      const browserHandoff = async () => {
        const handoff = await createLocalHandoff(
          `http://${LOOPBACK}:${endpoints.api}`,
          secrets.admin,
        );
        const url = new URL('/local', origin);
        if (!handoff.accountHasPasskey) {
          url.hash = new URLSearchParams({ handoff: handoff.handoffToken }).toString();
        }
        return url.toString();
      };
      const workspaceUrl = await browserHandoff();
      this.ingress = new WorkspaceIngress(endpoints.ui);
      await this.ingress.listen(ports.web);
      this.assertStartupRunning();
      for (const child of this.children.values()) {
        child.assertLive();
      }
      const diagnostics = this.diagnostics;
      this.diagnostics = undefined;
      this.browserHandoff = browserHandoff;
      this.ingress.admit();
      this.children.get('bridge')?.send('workspace-ready');
      // Reported before the ready state, so the last row shows complete before the workspace opens.
      this.reportStep('workspace', 'ready');
      this.logger.info('local.native.ready', { webPort: ports.web, modelDownloaded });
      this.show({
        kind: 'ready',
        origin,
        workspaceUrl,
        modelDownloaded,
      });
      await diagnostics?.finish('success');
      return true;
    } catch (error) {
      if (this.cancelled) {
        this.logger.info('local.native.startup_cancelled', { action: stage });
        return false;
      }
      await this.fail(stage, error);
      return false;
    }
  }

  async reopenWorkspace(): Promise<string | undefined> {
    if (this.state.kind !== 'ready' || !this.browserHandoff) {
      return undefined;
    }
    const url = await this.browserHandoff();
    return this.state.kind === 'ready' ? url : undefined;
  }

  retry(): Promise<boolean> {
    return this.start();
  }

  /** Offered only when the lock's recorded process is proven to have ended. Data is untouched. */
  async cleanUpAndRetry(): Promise<boolean> {
    if (this.state.kind !== 'failed' || !this.state.failure.canCleanUp) {
      return false;
    }
    await this.owners.reclaimStaleLock();
    return this.start();
  }

  /** The shared troubleshooting prompt for the current failed attempt, saved to the profile. */
  async troubleshootingPrompt(): Promise<PreparedPrompt | null> {
    if (!this.diagnostics) {
      return null;
    }
    await this.diagnostics.settled();
    return this.troubleshooting.forCurrentAttempt(this.diagnostics);
  }

  copyPrompt(prepared: PreparedPrompt): Promise<string> {
    return this.troubleshooting.copy(prepared);
  }

  /**
   * Stops every service in reverse dependency order and releases the lifecycle lock last. Agent
   * work must already have been stopped through its owners (see QuitCheckpoint). Data is kept.
   */
  async shutdown(): Promise<void> {
    // A startup still in progress stops at its next step; nothing new starts after this point.
    this.cancelled = true;
    await this.starting;
    this.show({ kind: 'stopping' });
    await this.closeIngress();
    await this.stopChildren(true);
    if (this.holdsLock) {
      await this.stopLeftovers();
    }
    if (this.diagnostics) {
      await this.diagnostics.finish('cancelled');
      this.diagnostics = undefined;
    }
    const release = this.releaseLock;
    await release?.();
    this.releaseLock = undefined;
    this.show({ kind: 'stopped' });
  }

  private beginAttempt(): void {
    this.attempt += 1;
    if (this.diagnostics) {
      this.diagnostics.retry();
      return;
    }
    this.diagnostics = new StartupDiagnostics(
      this.profile.diagnostics,
      undefined,
      (text) => process.stderr.write(`${text}\n`),
      () => collectNativeEvidence(this.profile, this.children),
    );
  }

  private async fail(stage: NativeStartupStage, error: unknown): Promise<void> {
    this.logger.error('local.application.failure', { operation: 'startup', action: stage, error });
    const diagnostics = this.diagnostics;
    // Evidence is taken before services stop, so exit statuses and logs describe the failure.
    diagnostics?.failure();
    await diagnostics?.settled();
    await this.closeIngress();
    let cleanupMessage = '';
    try {
      await this.stopChildren(false);
    } catch (cause) {
      this.logger.error('local.native.startup_cleanup_failed', { error: cause });
      cleanupMessage = cause instanceof Error ? ` ${cause.message}` : '';
    }
    const status = diagnostics?.status();
    const cause = safeStartupCause(error);
    const message =
      error instanceof Error ? error.message : 'Startup failed for an unknown reason.';
    this.steps = failRunningStep(this.steps);
    this.show({
      kind: 'failed',
      stage,
      modelNeeded: this.modelNeeded,
      steps: this.steps,
      failure: {
        code: cause.code,
        message: `${stage}: ${message}${cleanupMessage}`,
        attemptId: diagnostics?.attemptId ?? '',
        sessionId: diagnostics?.sessionId ?? '',
        attempt: this.attempt,
        journalPath: diagnostics?.path ?? this.profile.diagnostics,
        evidenceSaved: status !== undefined && status.storageFailure === undefined,
        canCleanUp: error instanceof StaleLifecycleLockError,
      },
    });
  }

  private async modelMissing(): Promise<boolean> {
    try {
      await verifyModel(this.installation.modelDirectory);
      return false;
    } catch (error) {
      this.logger.info('local.native.model_check', { error });
      return true;
    }
  }

  private async prepareIdentity(): Promise<{
    secrets: InstallationSecrets;
    recorded: string | null;
  }> {
    const existing = await this.installation.read();
    const bundle = this.options.release;
    if (existing?.release && bundle && compareReleases(existing.release, bundle) > 0) {
      throw new ProfileReleaseNewerError(
        `This workspace was last opened by Hey Hey ${existing.release}, which is newer than this app (${bundle}). Install Hey Hey ${existing.release} or later to open it. Your data is unchanged.`,
      );
    }
    const installation = existing ?? (await this.installation.prepare(bundle));
    return { secrets: await this.installation.secrets(), recorded: installation.release };
  }

  private get migrationsDirectory(): string {
    return this.options.migrationsDirectory ?? join(this.workerRoot('api'), 'db', 'flyway');
  }

  private workerRoot(name: WorkerName): string {
    return (
      this.options.workers?.[name]?.cwd ?? join(this.options.runtimeDirectory, 'workers', name)
    );
  }

  private worker(manifest: RuntimeManifest, name: WorkerName): WorkerEntry {
    const override = this.options.workers?.[name];
    if (override) {
      return override;
    }
    const slot = manifest.workers[name];
    if (!slot) {
      throw Object.assign(
        new Error(
          `The app bundle has no ${name} worker. Reinstall Hey Hey; your data is unchanged.`,
        ),
        { code: 'MISSING_ARTIFACT' },
      );
    }
    return {
      entrypoint: join(this.options.runtimeDirectory, slot.entrypoint),
      cwd: this.workerRoot(name),
    };
  }

  private binary(relative: string): string {
    return join(this.options.runtimeDirectory, relative);
  }

  private baseEnvironment(): Record<string, string> {
    return { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: homedir(), TMPDIR: tmpdir(), LANG: 'C' };
  }

  private toolOptions(
    service: NativeService,
    extra: Record<string, string> = {},
  ): ProcessOptions & {
    logPath: string;
  } {
    return {
      cwd: this.profile.directory,
      env: { ...this.baseEnvironment(), ...extra },
      logPath: this.profile.log(service),
    };
  }

  private readinessTimeout(): number {
    return this.options.readinessTimeoutMs ?? 120_000;
  }

  private async closeIngress(): Promise<void> {
    this.browserHandoff = undefined;
    await this.ingress?.close();
    this.ingress = undefined;
  }

  private assertStartupRunning(): void {
    if (this.cancelled) {
      throw new StartupCancelledError('Startup was stopped because Hey Hey is quitting.');
    }
    for (const child of this.children.values()) {
      child.assertRunning();
    }
  }

  private async launch(child: NativeChild): Promise<void> {
    this.assertStartupRunning();
    this.children.set(child.service, child);
    await child.start(this.profile.directory);
    await this.profile.recordChildren(
      [...this.children.values()].flatMap((item) => (item.record ? [item.record] : [])),
    );
  }

  private async ready(child: NativeChild, check: () => Promise<boolean>): Promise<void> {
    try {
      await waitUntilReady({
        service: child.service,
        check,
        timeoutMs: this.readinessTimeout(),
        abortIf: () => this.assertStartupRunning(),
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'READINESS_TIMEOUT') {
        this.logger.error('local.native.readiness_timeout', { service: child.service });
      }
      throw error;
    }
  }

  /** Runs one service start, reporting it started and then ready. A throw leaves it started. */
  private async runStep(step: ServiceStep, start: () => Promise<void>): Promise<void> {
    this.reportStep(step, 'started');
    await start();
    this.reportStep(step, 'ready');
  }

  /** Records a step's progress and, while startup runs, tells the state's listeners. */
  private reportStep(step: ServiceStep, phase: 'started' | 'ready'): void {
    const startedAt = phase === 'started' ? Date.now() : this.steps[step].startedAt;
    this.steps = { ...this.steps, [step]: { phase, startedAt } };
    if (this.state.kind === 'starting') {
      this.show({ ...this.state, steps: this.steps });
    }
  }

  /**
   * First launch only. The cluster is created beside its final place and moved there once
   * complete, so an interrupted first launch never leaves a partial cluster where data belongs.
   */
  private async initializeDatabase(secrets: InstallationSecrets): Promise<void> {
    const data = this.profile.postgresData;
    if (await exists(join(data, 'PG_VERSION'))) {
      return;
    }
    if (await exists(data)) {
      throw Object.assign(
        new Error(
          `${data} exists but is not a PostgreSQL data directory. Hey Hey will not overwrite it. Move it aside or restore it from backup, then retry.`,
        ),
        { code: 'CORRUPTED_DATA' },
      );
    }
    await mkdir(this.profile.directory, { recursive: true, mode: 0o700 });
    const staging = `${data}.initializing`;
    // Only an earlier interrupted first launch leaves this folder; it never holds workspace data.
    await rm(staging, { recursive: true, force: true });
    const passwordFile = join(this.profile.directory, '.initdb-password');
    await writeFile(passwordFile, secrets.admin, { mode: 0o600 });
    try {
      await runTool(
        this.binary('postgres/bin/initdb'),
        [
          '-D',
          staging,
          '-U',
          POSTGRES_ADMIN,
          `--pwfile=${passwordFile}`,
          '--auth=scram-sha-256',
          '--locale=C',
          '--encoding=UTF8',
        ],
        { ...this.toolOptions('postgres'), timeoutMs: 120_000, failure: 'INITDB_FAILED' },
      );
    } finally {
      await rm(passwordFile, { force: true });
    }
    await rename(staging, data);
  }

  private async startPostgres(endpoints: RunningEndpoints): Promise<void> {
    const child = new NativeChild(
      'postgres',
      this.binary('postgres/bin/postgres'),
      // TCP on loopback only; Unix sockets are off (the profile path is too long for them).
      [
        '-D',
        this.profile.postgresData,
        '-h',
        LOOPBACK,
        '-p',
        String(endpoints.postgres),
        '-k',
        '',
        '-c',
        'update_process_title=off',
      ],
      { cwd: this.profile.directory, env: this.baseEnvironment() },
      this.profile.log('postgres'),
    );
    await this.launch(child);
    await this.ready(child, async () => {
      await run(
        this.binary('postgres/bin/pg_isready'),
        ['-h', LOOPBACK, '-p', String(endpoints.postgres), '-U', POSTGRES_ADMIN, '-d', 'postgres'],
        { env: this.baseEnvironment(), timeout: 5_000 },
      );
      return true;
    });
  }

  private async startValkey(endpoints: RunningEndpoints): Promise<void> {
    await mkdir(this.profile.valkeyData, { recursive: true, mode: 0o700 });
    const child = new NativeChild(
      'valkey',
      this.binary('valkey/bin/valkey-server'),
      [
        '--bind',
        LOOPBACK,
        '--port',
        String(endpoints.valkey),
        '--protected-mode',
        'yes',
        '--dir',
        this.profile.valkeyData,
        '--set-proc-title',
        'no',
        '--appendonly',
        'yes',
      ],
      { cwd: this.profile.valkeyData, env: this.baseEnvironment() },
      this.profile.log('valkey'),
    );
    await this.launch(child);
    await this.ready(child, async () => {
      const { stdout } = await run(
        this.binary('valkey/bin/valkey-cli'),
        ['-h', LOOPBACK, '-p', String(endpoints.valkey), 'PING'],
        { env: this.baseEnvironment(), timeout: 5_000 },
      );
      return stdout.trim() === 'PONG';
    });
  }

  private async provision(
    secrets: InstallationSecrets,
    endpoints: RunningEndpoints,
  ): Promise<void> {
    await runTool(
      this.binary('postgres/bin/psql'),
      [
        '-XAtq',
        '-v',
        'ON_ERROR_STOP=1',
        '-h',
        LOOPBACK,
        '-p',
        String(endpoints.postgres),
        '-U',
        POSTGRES_ADMIN,
        '-d',
        'postgres',
        '-f',
        '-',
      ],
      {
        ...this.toolOptions('postgres', { PGPASSWORD: secrets.admin }),
        input: provisioningSql(secrets.api, secrets.graph),
        timeoutMs: 60_000,
        failure: 'PROVISIONING_FAILED',
      },
    );
  }

  private async downloadModel(manifest: RuntimeManifest): Promise<void> {
    const { model } = manifest;
    const downloader = new ModelDownloader(
      model.files.map((file) => ({ name: file.name, path: file.sourcePath, sha256: file.sha256 })),
      this.options.modelBaseUrl ??
        `https://huggingface.co/${model.repository}/resolve/${model.revision}`,
    );
    await downloader.ensure(
      this.installation.modelDirectory,
      () => undefined,
      (detail) => {
        if (this.state.kind === 'starting') {
          this.show({ ...this.state, detail: detail ?? null });
        }
      },
    );
    await verifyModel(this.installation.modelDirectory);
  }

  private nodeEnvironment(extra: Record<string, string>): Record<string, string> {
    const logLevel = process.env['LOG_LEVEL'];
    return {
      ...this.baseEnvironment(),
      ELECTRON_RUN_AS_NODE: '1',
      ...(logLevel ? { LOG_LEVEL: logLevel } : {}),
      ...extra,
    };
  }

  private async startApi(
    manifest: RuntimeManifest,
    secrets: InstallationSecrets,
    endpoints: RunningEndpoints,
  ): Promise<void> {
    const worker = this.worker(manifest, 'api');
    await mkdir(this.profile.apiKeys, { recursive: true, mode: 0o700 });
    const environment = localApiEnvironment(
      secrets,
      {
        postgres: { host: LOOPBACK, port: endpoints.postgres },
        redis: { host: LOOPBACK, port: endpoints.valkey },
        graphSearchUrl: `http://${LOOPBACK}:${String(endpoints.graphSearch)}`,
      },
      endpoints.ports.web,
    );
    const child = new NativeChild(
      'api',
      this.options.nodeExecutable,
      [worker.entrypoint],
      {
        cwd: this.profile.directory,
        env: this.nodeEnvironment({
          ...environment,
          PORT: String(endpoints.api),
          LISTEN_HOST: LOOPBACK,
          JWT_KEYS_DIRECTORY: this.profile.apiKeys,
          HELP_CONTENT_DIRECTORY: join(worker.cwd, 'content', 'help'),
          ERROR_FILES_DIR: join(this.profile.logs, 'api-errors'),
        }),
      },
      this.profile.log('api'),
    );
    await this.launch(child);
    await this.ready(child, async () => {
      const response = await fetch(`http://${LOOPBACK}:${String(endpoints.api)}/api/v1/auth/jwks`, {
        signal: AbortSignal.timeout(5_000),
      });
      return response.ok;
    });
  }

  private async startGraphSearch(
    secrets: InstallationSecrets,
    endpoints: RunningEndpoints,
  ): Promise<void> {
    const child = new NativeChild(
      'graph-search',
      this.binary('graph-search/bin/hey-hey-graph-search'),
      [],
      {
        cwd: this.profile.directory,
        env: {
          ...this.baseEnvironment(),
          // Disable the bundled ONNX collector before the native library is loaded.
          ORT_DISABLE_TELEMETRY: '1',
          GRAPH_SEARCH_DATABASE_URL: `postgres://graph_search:${secrets.graph}@${LOOPBACK}:${String(endpoints.postgres)}/heyhey_graph_search`,
          GRAPH_SEARCH_BIND: `${LOOPBACK}:${String(endpoints.graphSearch)}`,
          GRAPH_SEARCH_JWKS_URL: `http://${LOOPBACK}:${String(endpoints.api)}/api/v1/auth/jwks`,
          GRAPH_SEARCH_GRAPH_AUDIENCE: 'graph-service',
          GRAPH_SEARCH_SEARCH_AUDIENCE: 'embeddings-service',
          REDIS_URL: `redis://${LOOPBACK}:${String(endpoints.valkey)}`,
          GRAPH_ENABLED: 'true',
          SEARCH_ENABLED: 'true',
          SEARCH_EMBEDDING_MODEL_DIR: this.installation.modelDirectory,
        },
      },
      this.profile.log('graph-search'),
    );
    await this.launch(child);
    // Graph/search runs its search migrations before it listens, so healthy means migrated.
    await this.ready(child, async () => {
      const response = await fetch(`http://${LOOPBACK}:${String(endpoints.graphSearch)}/healthz`, {
        signal: AbortSignal.timeout(5_000),
      });
      return response.ok;
    });
  }

  /**
   * The bridge worker slot. "Ready for setup" means the worker registered as a lifecycle owner in
   * this profile and answers its work inspection. It registers without taking the lifecycle lock,
   * which the supervisor holds on its behalf. Account, machine connection and execution authority
   * are settled later, through Get Started.
   */
  sendBridgeCommand(command: string): boolean {
    return this.state.kind === 'ready' && this.children.get('bridge')?.send(command) === true;
  }

  private async startBridge(manifest: RuntimeManifest, endpoints: RunningEndpoints): Promise<void> {
    const worker = this.worker(manifest, 'cli');
    // Finder's PATH omits common provider install locations. Only the bridge runs user tools.
    const inheritedPath = (process.env['PATH'] ?? '').split(delimiter).filter(isAbsolute);
    const bridgePath = [
      ...new Set([
        ...inheritedPath,
        join(homedir(), '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
        '/usr/sbin',
        '/sbin',
      ]),
    ].join(delimiter);
    const child = new NativeChild(
      'bridge',
      this.options.nodeExecutable,
      [worker.entrypoint],
      {
        cwd: worker.cwd,
        ...(this.options.onBridgeMessage ? { onMessage: this.options.onBridgeMessage } : {}),
        env: this.nodeEnvironment({
          // Provider CLIs use the Mac account name when looking up their credentials.
          USER: userInfo().username,
          PATH: bridgePath,
          HEYHEY_LOCAL_PROFILE: this.profile.directory,
          HEYHEY_SERVER_PORT: String(endpoints.ports.bridge),
          HEYHEY_API_URL: `http://${LOOPBACK}:${String(endpoints.api)}`,
          HEYHEY_WEB_ORIGIN: localWebOrigin(endpoints.ports.web),
        }),
      },
      this.profile.log('bridge'),
    );
    await this.launch(child);
    await this.ready(child, async () => {
      const owners = await this.owners.inspect();
      return owners.some((item) => item.owner.pid === child.pid);
    });
  }

  private async startUi(manifest: RuntimeManifest, endpoints: RunningEndpoints): Promise<void> {
    const worker = this.worker(manifest, 'ui');
    const { web, bridge } = endpoints.ports;
    const child = new NativeChild(
      'ui',
      this.options.nodeExecutable,
      [worker.entrypoint],
      {
        cwd: worker.cwd,
        env: this.nodeEnvironment({
          HOST: LOOPBACK,
          PORT: String(endpoints.ui),
          DIST_DIR: this.options.uiDistDirectory ?? join(worker.cwd, 'dist'),
          RUNTIME_CONFIG_PATH: this.profile.runtimeConfig,
          API_PROXY_TARGET: `http://${LOOPBACK}:${String(endpoints.api)}`,
          VITE_DEPLOYMENT: 'local',
          VITE_API_URL: '/api/v1',
          VITE_WS_URL: localWebSocketUrl(web),
          [LOCAL_AGENT_PORT_VARIABLE]: String(bridge),
        }),
      },
      this.profile.log('ui'),
    );
    await mkdir(dirname(this.profile.runtimeConfig), { recursive: true, mode: 0o700 });
    await this.launch(child);
    await this.ready(child, async () => {
      const response = await fetch(`http://${LOOPBACK}:${String(endpoints.ui)}/health`, {
        signal: AbortSignal.timeout(5_000),
      });
      return response.ok;
    });
  }

  /** `ownersStopped`: agent work was stopped through its owners, so the bridge exits by itself. */
  private async stopChildren(ownersStopped: boolean): Promise<void> {
    for (const service of SHUTDOWN_ORDER) {
      const child = this.children.get(service);
      if (!child) {
        continue;
      }
      const outcome = await this.stopChild(child, ownersStopped);
      this.logger.info('local.native.child_stopped', { service, outcome });
    }
  }

  private async stopChild(child: NativeChild, ownersStopped: boolean): Promise<StopOutcome> {
    if (child.service === 'bridge' && ownersStopped && (await child.waitForExit(15_000))) {
      // The bridge was stopped through its lifecycle owner and has exited by itself.
      return 'stopped';
    }
    if (child.service === 'postgres' && child.running && child.record?.startedAt) {
      child.expectExit();
      if (!(await this.stopPostgres(child.record, true))) {
        return child.stop();
      }
      if (!(await child.waitForExit(5_000))) {
        throw new ChildStopError(child.service);
      }
      return 'stopped';
    }
    return child.stop();
  }

  private async postmasterPid(): Promise<number | undefined> {
    try {
      const contents = await readFile(join(this.profile.postgresData, 'postmaster.pid'), 'utf8');
      const pid = Number(contents.split('\n')[0]);
      if (!Number.isSafeInteger(pid) || pid <= 0) {
        throw new ChildOwnershipError('PostgreSQL');
      }
      return pid;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return undefined;
      }
      throw error;
    }
  }

  private async stopPostgres(record: ChildRecord, startingChild = false): Promise<boolean> {
    const pid = await this.postmasterPid();
    if (!verifyChild(record)) {
      return true;
    }
    if (pid === undefined && startingChild) {
      return false;
    }
    if (pid !== record.pid) {
      throw new ChildOwnershipError('PostgreSQL');
    }

    try {
      await runTool(
        this.binary('postgres/bin/pg_ctl'),
        ['stop', '-D', this.profile.postgresData, '-m', 'fast', '-w', '-t', '60'],
        { ...this.toolOptions('postgres'), timeoutMs: 70_000, failure: 'CHILD_STOP_UNCONFIRMED' },
      );
    } catch (error) {
      if (!verifyChild(record)) {
        return true;
      }
      throw new ChildStopError('PostgreSQL', { cause: error });
    }
    if (!(await waitForRecordedExit(record, 5_000))) {
      throw new ChildStopError('PostgreSQL');
    }
    return true;
  }

  /** After a crash, stop only verified processes and retain ambiguous records for retry. */
  private async stopLeftovers(): Promise<void> {
    const leftovers = await this.profile.readChildren();
    const postmaster = await this.postmasterPid();
    if (
      postmaster !== undefined &&
      !leftovers.some(({ service, pid }) => service === 'postgres' && pid === postmaster)
    ) {
      // A stale pidfile is normal after an interrupted database start. Never signal its PID.
      verifyChild({ service: 'postgres', pid: postmaster });
    }

    for (const service of SHUTDOWN_ORDER) {
      for (const record of leftovers.filter((item) => item.service === service)) {
        if (!verifyChild(record)) {
          continue;
        }
        if (!markerBelongsToProfile(record.marker, this.profile.directory)) {
          throw new ChildOwnershipError(service);
        }
        if (service === 'postgres') {
          await this.stopPostgres(record);
        } else {
          await this.stopLeftover(record);
        }
        this.logger.info('local.native.leftover_stopped', { service });
      }
    }
    await this.profile.clearChildren();
  }

  private async stopLeftover(record: ChildRecord): Promise<void> {
    for (const [signal, timeout] of [
      ['SIGTERM', 10_000],
      ['SIGKILL', 5_000],
    ] as const) {
      try {
        if (!verifyChild(record)) {
          return;
        }
        process.kill(record.pid, signal);
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) {
          throw error;
        }
        return;
      }
      if (await waitForRecordedExit(record, timeout)) {
        return;
      }
    }
    throw new ChildStopError(record.service);
  }
}
