import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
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
import {
  DetachedServer,
  NativeChild,
  rotateLog,
  runTool,
  type DetachedLaunch,
  type ProcessOptions,
  type StopDeadline,
  type StopOutcome,
  type SupervisedChild,
} from './native-process.ts';
import { ContainmentError, desktopPlatform, type DesktopPlatform } from './platform.ts';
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
  processAlive,
  killVerifiedProcess,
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
const platform = desktopPlatform();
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
  /** Test fixtures only. Defaults to the platform's child containment. */
  containChildren?: () => Promise<void>;
  /** Test fixtures only. Defaults to real native processes. */
  processes?: NativeProcesses;
}

/**
 * The supervisor's process boundary: the tools and services it runs, the workspace migration, and
 * the identity checks on processes it recorded. Replaced only by test fixtures.
 */
export interface NativeProcesses {
  /** How PostgreSQL is launched: as a child here, or detached through `pg_ctl start`. */
  postgresLaunch: DesktopPlatform['postgresLaunch'];
  /** Resolves after `ms`; never keeps the app alive on its own. */
  wait(ms: number): Promise<void>;
  runTool: typeof runTool;
  exec(
    command: string,
    args: string[],
    options: { env: Record<string, string>; timeout: number },
  ): Promise<{ stdout: string }>;
  child(
    service: NativeService,
    command: string,
    args: string[],
    options: ProcessOptions,
    logPath: string,
  ): SupervisedChild;
  migrate: typeof migrateWorkspace;
  verify(record: ChildRecord): Promise<boolean>;
  waitForExit(record: ChildRecord, timeoutMs: number): Promise<boolean>;
  kill(record: ChildRecord, signal: NodeJS.Signals): Promise<boolean>;
}

const NATIVE_PROCESSES: NativeProcesses = {
  postgresLaunch: platform.postgresLaunch,
  wait: (ms) => delay(ms, undefined, { ref: false }),
  runTool,
  exec: (command, args, options) => run(command, args, options),
  child: (service, command, args, options, logPath) =>
    new NativeChild(service, command, args, options, logPath),
  migrate: migrateWorkspace,
  verify: (record) => verifyChild(record),
  waitForExit: waitForRecordedExit,
  kill: (record, signal) => killVerifiedProcess(record, signal),
};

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

/**
 * Shutdown runs in reverse dependency order, each stop confirmed before the next begins. The
 * browser-facing listener has already closed; the bridge stops first so no agent work outlives
 * the services it uses.
 */
export const SHUTDOWN_ORDER: readonly NativeService[] = [
  'bridge',
  'ui',
  'graph-search',
  'api',
  'valkey',
  'postgres',
];

/** PostgreSQL's own wait inside `pg_ctl stop -m fast`; the tool itself gets ten seconds more. */
const PG_CTL_STOP_WAIT_S = 60;

/**
 * Each stop phase's deadlines. Every stop path reads its waits from here, so the shutdown budget
 * below is the real longest stop.
 */
export const STOP_DEADLINES: Readonly<Record<NativeService | 'startup', StopDeadline>> = {
  // Quit during startup: the model download and readiness waits stop at once, and a migration
  // already running finishes its current transaction within this wait. Past it the services stop
  // anyway; `pg_ctl stop -m fast` rolls the open transaction back and the migration retries.
  startup: { request: 0, graceful: 120_000, forced: 0 },
  // Exits by itself once its lifecycle owner has stopped agent work, or on its stop message.
  bridge: { request: 0, graceful: 15_000, forced: 5_000 },
  // Node workers: closing the private IPC channel. graph/search: the end of its stdin.
  ui: { request: 0, graceful: 15_000, forced: 5_000 },
  'graph-search': { request: 0, graceful: 15_000, forced: 5_000 },
  api: { request: 0, graceful: 15_000, forced: 5_000 },
  // SHUTDOWN through valkey-cli flushes the append-only file before Valkey exits.
  valkey: { request: 10_000, graceful: 15_000, forced: 5_000 },
  // pg_ctl stop -m fast, then the confirmed exit of the server process.
  postgres: { request: (PG_CTL_STOP_WAIT_S + 10) * 1_000, graceful: 5_000, forced: 5_000 },
};

/** Covers the event-loop and logging work between stops. */
const SHUTDOWN_MARGIN_MS = 5_000;

/**
 * The longest the service stops take once startup has settled: every service's deadlines in
 * SHUTDOWN_ORDER, up to two identity lookups per service (before forced termination, and after a
 * failed stop command), the leftover check's lookup per recorded service and the PostgreSQL
 * pidfile, plus a margin.
 */
export const SERVICE_STOP_BUDGET_MS =
  SHUTDOWN_ORDER.reduce((total, service) => {
    const { request, graceful, forced } = STOP_DEADLINES[service];
    return total + request + graceful + forced + 2 * platform.identityLookupMs;
  }, 0) +
  (SHUTDOWN_ORDER.length + 1) * platform.identityLookupMs +
  SHUTDOWN_MARGIN_MS;

/**
 * The longest an orderly shutdown takes: startup settling, then every service stop. Quit and
 * update wait this long for confirmed exit, and no longer.
 */
export const SHUTDOWN_BUDGET_MS = STOP_DEADLINES.startup.graceful + SERVICE_STOP_BUDGET_MS;

/** Stops each present service in SHUTDOWN_ORDER, waiting for each stop before the next. */
export async function stopInShutdownOrder<T>(
  present: ReadonlyMap<NativeService, T>,
  stop: (service: NativeService, item: T) => Promise<void>,
): Promise<void> {
  for (const service of SHUTDOWN_ORDER) {
    const item = present.get(service);
    if (item !== undefined) {
      await stop(service, item);
    }
  }
}

/**
 * Only when every lifecycle owner confirmed it stopped agent work does the bridge get just a short
 * wait to exit by itself, then forced termination. Otherwise (the owner stop failed or timed out,
 * or was never asked) its runs may still be finishing, so it gets its full stop: the stop message,
 * the graceful wait, and forced termination only after that.
 */
export async function stopBridge(
  bridge: SupervisedChild,
  ownersStopped: boolean,
): Promise<StopOutcome> {
  const deadline = STOP_DEADLINES.bridge;
  if (!ownersStopped) {
    return bridge.stop(deadline);
  }
  if (await bridge.waitForExit(deadline.graceful)) {
    return 'stopped';
  }
  return bridge.stop({ ...deadline, graceful: 0 });
}

/** Containment is tried once more before startup gives up, in case the first try was transient. */
const CONTAINMENT_ATTEMPTS = 2;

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
  private readonly children = new Map<NativeService, SupervisedChild>();
  private diagnostics: StartupDiagnostics | undefined;
  private attempt = 0;
  private releaseLock: (() => Promise<void>) | undefined;
  private modelNeeded: boolean | null = null;
  private steps: ServiceSteps = idleServiceSteps();
  private starting: Promise<boolean> | undefined;
  private cancelled = false;
  /** Fired by quit: cancels the model download and readiness waits of a startup in progress. */
  private startupAbort = new AbortController();
  /** The one startup wait of the shutdown in progress, shared by every caller. */
  private settling: Promise<void> | undefined;
  private readonly processes: NativeProcesses;
  private browserHandoff: (() => Promise<string>) | undefined;
  private ingress: WorkspaceIngress | undefined;
  private contained = false;
  private stoppingService: NativeService | undefined;

  constructor(options: NativeSupervisorOptions) {
    super();
    this.options = options;
    this.processes = options.processes ?? NATIVE_PROCESSES;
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

  /** The service whose stop is in progress, if any; named when a shutdown runs out of time. */
  get stopping(): NativeService | undefined {
    return this.stoppingService;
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
    this.startupAbort = new AbortController();
    this.settling = undefined;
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
      await this.containChildren();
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
      await this.processes.migrate({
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
      await Promise.all([...this.children.values()].map((child) => child.assertLive()));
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
   * Cancels a startup in progress and waits, within STOP_DEADLINES.startup, for it to settle:
   * cancellable steps stop at once, and a running migration finishes its current transaction.
   * Nothing new starts after this point. Past the wait, the stop goes ahead anyway.
   */
  settleStartup(): Promise<void> {
    // One wait per shutdown: quit and shutdown share this result, so the allowance is spent once.
    this.settling ??= this.settleOnce();
    return this.settling;
  }

  private async settleOnce(): Promise<void> {
    this.cancelled = true;
    this.startupAbort.abort();
    const starting = this.starting;
    if (!starting) {
      return;
    }
    const settled = await Promise.race([
      starting.then(() => true),
      this.processes.wait(STOP_DEADLINES.startup.graceful).then(() => false),
    ]);
    if (!settled) {
      this.logger.warn('local.native.startup_unsettled', {
        stage: this.state.kind === 'starting' ? this.state.stage : undefined,
        deadlineMs: STOP_DEADLINES.startup.graceful,
      });
    }
  }

  /**
   * Stops every service in reverse dependency order and releases the lifecycle lock last. Data is
   * kept. `ownersStopped` is true only when every lifecycle owner confirmed it stopped its agent
   * work (see QuitCheckpoint); otherwise the bridge gets its full stop.
   */
  async shutdown(ownersStopped = false): Promise<void> {
    await this.settleStartup();
    this.show({ kind: 'stopping' });
    await this.closeIngress();
    await this.stopChildren(ownersStopped);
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
    return join(this.options.runtimeDirectory, platform.executable(relative));
  }

  private baseEnvironment(): Record<string, string> {
    return platform.serviceEnvironment();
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
      // Not the server's own log: on Windows the running server holds that file against writers.
      logPath: join(this.profile.logs, `${service}-tools.log`),
    };
  }

  private readinessTimeout(): number {
    return this.options.readinessTimeoutMs ?? 120_000;
  }

  /**
   * Runs before anything else is started, so every service is contained from creation. Startup
   * cannot continue without it: a failure is retried once, then fails startup with its cause. Only
   * success is remembered, so Retry and the next launch try again from the start.
   */
  private async containChildren(): Promise<void> {
    if (this.contained) {
      return;
    }
    const contain = this.options.containChildren ?? (() => platform.containChildren());
    for (let attempt = 1; ; attempt += 1) {
      try {
        await contain();
        this.contained = true;
        this.logger.info('local.native.containment', { outcome: 'contained', attempt });
        return;
      } catch (error) {
        this.logger.error('local.native.containment', {
          outcome: 'failed',
          attempt,
          ...(error instanceof ContainmentError
            ? { step: error.step, windowsError: error.windowsError }
            : {}),
          error,
        });
        if (attempt === CONTAINMENT_ATTEMPTS) {
          throw error;
        }
      }
    }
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

  private async launch(child: SupervisedChild): Promise<void> {
    this.assertStartupRunning();
    this.children.set(child.service, child);
    await child.start(this.profile.directory);
    await this.profile.recordChildren(
      [...this.children.values()].flatMap((item) => (item.record ? [item.record] : [])),
    );
  }

  private async ready(child: SupervisedChild, check: () => Promise<boolean>): Promise<void> {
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
      await this.processes.runTool(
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
    const child =
      this.processes.postgresLaunch === 'pg_ctl'
        ? new DetachedServer('postgres', (marker) => this.startPostgresDetached(endpoints, marker))
        : this.processes.child(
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
      await this.processes.exec(
        this.binary('postgres/bin/pg_isready'),
        ['-h', LOOPBACK, '-p', String(endpoints.postgres), '-U', POSTGRES_ADMIN, '-d', 'postgres'],
        { env: this.baseEnvironment(), timeout: 5_000 },
      );
      return true;
    });
  }

  /**
   * Windows: postgres.exe refuses to run with administrator rights, so `pg_ctl` drops them and
   * starts the server detached. A failed start can still leave a server running; it is adopted
   * when `pg_ctl status` confirms it, so the failure cleanup stops it.
   */
  private async startPostgresDetached(
    endpoints: RunningEndpoints,
    marker: Record<string, string>,
  ): Promise<DetachedLaunch> {
    const serverLog = this.profile.log('postgres');
    const toolOptions = this.toolOptions('postgres', marker);
    const pgCtl = this.binary('postgres/bin/pg_ctl');
    const timeoutSeconds = Math.ceil(this.readinessTimeout() / 1_000);
    await rotateLog(serverLog);
    let failure: unknown;
    try {
      await this.processes.runTool(
        pgCtl,
        [
          'start',
          '-w',
          '-t',
          String(timeoutSeconds),
          '-D',
          this.profile.postgresData,
          '-l',
          serverLog,
          '-o',
          `-h ${LOOPBACK} -p ${String(endpoints.postgres)} -c update_process_title=off`,
        ],
        {
          ...toolOptions,
          logPath: join(this.profile.logs, 'pg_ctl.log'),
          timeoutMs: (timeoutSeconds + 10) * 1_000,
          failure: 'POSTGRES_START_FAILED',
        },
      );
    } catch (error) {
      failure = error;
      if (!(await this.postgresRunning())) {
        return { pid: undefined, failure };
      }
    }
    const pid = await this.postmasterPid();
    return pid !== undefined && processAlive(pid)
      ? { pid, failure }
      : { pid: undefined, failure: failure ?? new ChildOwnershipError('PostgreSQL') };
  }

  /** `pg_ctl status` exits 3 only when no server is running; any other failure is unproven. */
  private async postgresRunning(): Promise<boolean> {
    try {
      await this.processes.runTool(
        this.binary('postgres/bin/pg_ctl'),
        ['status', '-D', this.profile.postgresData],
        {
          ...this.toolOptions('postgres'),
          logPath: join(this.profile.logs, 'pg_ctl.log'),
          timeoutMs: 30_000,
          failure: 'POSTGRES_STATUS_FAILED',
        },
      );
      return true;
    } catch (error) {
      if (error instanceof Error && 'exitCode' in error && error.exitCode === 3) {
        return false;
      }
      this.logger.warn('local.native.postgres_status_unknown', { cause: safeStartupCause(error) });
      return true;
    }
  }

  private async startValkey(endpoints: RunningEndpoints): Promise<void> {
    await mkdir(this.profile.valkeyData, { recursive: true, mode: 0o700 });
    const child = this.processes.child(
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
      {
        cwd: this.profile.valkeyData,
        env: this.baseEnvironment(),
        // Persistence is on, so SHUTDOWN flushes the append-only file before Valkey exits.
        stop: {
          kind: 'command',
          run: async (timeoutMs) => {
            await this.processes.exec(
              this.binary('valkey/bin/valkey-cli'),
              ['-h', LOOPBACK, '-p', String(endpoints.valkey), 'SHUTDOWN'],
              { env: this.baseEnvironment(), timeout: timeoutMs },
            );
          },
        },
      },
      this.profile.log('valkey'),
    );
    await this.launch(child);
    await this.ready(child, async () => {
      const { stdout } = await this.processes.exec(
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
    await this.processes.runTool(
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
      this.startupAbort.signal,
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
    const child = this.processes.child(
      'api',
      this.options.nodeExecutable,
      [worker.entrypoint],
      {
        cwd: this.profile.directory,
        stop: { kind: 'disconnect' },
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
    const child = this.processes.child(
      'graph-search',
      this.binary('graph-search/bin/hey-hey-graph-search'),
      [],
      {
        cwd: this.profile.directory,
        stop: { kind: 'close-stdin' },
        env: {
          ...this.baseEnvironment(),
          GRAPH_SEARCH_STOP_ON_STDIN_CLOSE: '1',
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
    const child = this.processes.child(
      'bridge',
      this.options.nodeExecutable,
      [worker.entrypoint],
      {
        cwd: worker.cwd,
        // Disconnecting stops the bridge through its lifecycle owner.
        stop: { kind: 'disconnect' },
        ...(this.options.onBridgeMessage ? { onMessage: this.options.onBridgeMessage } : {}),
        env: this.nodeEnvironment({
          // Only the bridge runs people's own tools, so only it sees their usual install folders.
          ...platform.bridgeEnvironment(),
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
    const child = this.processes.child(
      'ui',
      this.options.nodeExecutable,
      [worker.entrypoint],
      {
        cwd: worker.cwd,
        stop: { kind: 'disconnect' },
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
    await stopInShutdownOrder(this.children, async (service, child) => {
      this.stoppingService = service;
      const outcome = await this.stopChild(child, ownersStopped);
      this.stoppingService = undefined;
      this.logger.info('local.native.child_stopped', { service, outcome });
    });
  }

  private async stopChild(child: SupervisedChild, ownersStopped: boolean): Promise<StopOutcome> {
    const deadline = STOP_DEADLINES[child.service];
    if (child.service === 'bridge') {
      return stopBridge(child, ownersStopped);
    }
    if (child.service === 'postgres' && child.running && child.record?.startedAt) {
      child.expectExit();
      if (!(await this.stopPostgres(child.record, true))) {
        // Still starting, so pg_ctl did not run: its request time is the wait for exit.
        return child.stop({ ...deadline, graceful: deadline.request });
      }
      if (!(await child.waitForExit(deadline.forced))) {
        throw new ChildStopError(child.service);
      }
      return 'stopped';
    }
    return child.stop(deadline);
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
    if (!(await this.processes.verify(record))) {
      return true;
    }
    if (pid === undefined && startingChild) {
      return false;
    }
    if (pid !== record.pid) {
      throw new ChildOwnershipError('PostgreSQL');
    }

    try {
      await this.processes.runTool(
        this.binary('postgres/bin/pg_ctl'),
        [
          'stop',
          '-D',
          this.profile.postgresData,
          '-m',
          'fast',
          '-w',
          '-t',
          String(PG_CTL_STOP_WAIT_S),
        ],
        {
          ...this.toolOptions('postgres'),
          timeoutMs: STOP_DEADLINES.postgres.request,
          failure: 'CHILD_STOP_UNCONFIRMED',
        },
      );
    } catch (error) {
      if (!(await this.processes.verify(record))) {
        return true;
      }
      throw new ChildStopError('PostgreSQL', { cause: error });
    }
    if (!(await this.processes.waitForExit(record, STOP_DEADLINES.postgres.graceful))) {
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
      await this.processes.verify({ service: 'postgres', pid: postmaster });
    }

    for (const service of SHUTDOWN_ORDER) {
      this.stoppingService = service;
      for (const record of leftovers.filter((item) => item.service === service)) {
        if (!(await this.processes.verify(record))) {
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
    this.stoppingService = undefined;
    await this.profile.clearChildren();
  }

  private async stopLeftover(record: ChildRecord): Promise<void> {
    const { graceful, forced } = STOP_DEADLINES[record.service];
    for (const [signal, timeout] of [
      ['SIGTERM', graceful],
      ['SIGKILL', forced],
    ] as const) {
      try {
        // No child handle survives a crash: the check and the kill act on one process.
        if (!(await this.processes.kill(record, signal))) {
          return;
        }
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) {
          throw error;
        }
        return;
      }
      if (await this.processes.waitForExit(record, timeout)) {
        return;
      }
    }
    throw new ChildStopError(record.service);
  }
}
