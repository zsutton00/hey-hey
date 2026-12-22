import { join } from 'node:path';
import { createRequire } from 'node:module';
import { isCredentialError } from '../credentials/errors';
import type { KeyringEntryFactory } from '../credentials/platforms/keyring';
import { createHash } from 'node:crypto';
import { runPairCommand } from '../commands/pair';
import { createDefaultMachineEnrollmentClient } from '../auth/machine-enrollment-client';
import { createDefaultMachineControllerManagementClient } from '../auth/machine-controller-management';
import {
  attachDirectEnrollmentOutput,
  MachineEnrollmentCeremony,
  type MachineEnrollmentCeremonyStep,
} from '../auth/machine-enrollment-ceremony';
import { MachineControllerAuthority } from '../auth/machine-controller-authority';
import { LocalApprovalSecret } from '../auth/local-approval';
import {
  CredentialStore,
  type CredentialUpdateOutcome,
  type OAuthCredential,
} from '../credentials/store';
import { Configuration, MachinesApi } from '../shared/api';
import { LocalAgentServerBootstrap } from '../server/local-agent-server';
import type { LocalAgentServerRuntime } from '../server/local-agent-server-runtime';
import { StartupReadinessError } from '../server/startup-readiness';
import { StructuredServerLogger } from '../server/logger';
import { CodingAgentDetector } from './coding-agent-detection';
import { BundleInstallation } from './installation-store';
import { LocalLifecycleOwners } from './lifecycle-owners';
import { localWebUrl, storeLocalCliCredentials } from './local-access';
import { createLocalHandoff } from './local-browser-handoff';
import { LocalCliState } from './local-cli-state';
import { LocalKeyPairStore } from './local-key-pair-store';
import { LocalPasskeyRepair } from './local-passkey-repair';
import { LOCAL_WEB_RP_ID } from './compose';
import { LOCAL_APPLICATION_VARIABLE } from './local-install';
import { setApplicationDataDirectory } from '../session/paths';

/** The supervisor can mint bridge OAuth credentials on startup. Keep them in this worker. */
class WorkerCredentials extends CredentialStore {
  private credential: OAuthCredential | null = null;

  override async store(_key: string, credential: OAuthCredential): Promise<void> {
    this.credential = credential;
  }

  override async update(
    _key: string,
    credential: OAuthCredential,
    renewedRefreshToken: string,
  ): Promise<CredentialUpdateOutcome> {
    if (!this.credential) return 'removed';
    if (this.credential.refreshToken !== renewedRefreshToken) return 'replaced';
    this.credential = credential;
    return 'saved';
  }

  override async retrieve(): Promise<OAuthCredential | null> {
    return this.credential;
  }

  override async delete(): Promise<void> {
    this.credential = null;
  }
}

// Only the signed release entrypoint requests this binding. Resolve it alongside that
// entrypoint so a missing or unloadable addon fails startup before any keyring access.
function desktopKeyStore(
  directory: string,
  service: string,
): { keys: LocalKeyPairStore; authorityDirectory?: string } {
  if (!process.argv.includes('--mac-protected-storage')) {
    return { keys: new LocalKeyPairStore(undefined, service) };
  }
  const require = createRequire(process.argv[1]!);
  const operate: (
    op: string,
    service: string,
    account: string,
    value?: string,
  ) => string | null = require('./credentials.node');
  const namespace = operate('initialize', service, '');
  if (!namespace) {
    throw new Error('The Mac credential store returned no installation identity.');
  }
  const entry: KeyringEntryFactory = (_, account) => ({
    getPassword: () => operate('get', namespace, account),
    setPassword: (value) => {
      operate('set', namespace, account, value);
    },
    deletePassword: () => {
      operate('delete', namespace, account);
      return true;
    },
  });
  // A new connection cannot authenticate the old controller registry and replay files.
  // Keep those intact and open a separate authority directory for the new integrity keys.
  return {
    keys: new LocalKeyPairStore(entry, service),
    ...(namespace.startsWith(service + '-fresh-')
      ? {
          authorityDirectory: join(
            directory,
            'cli',
            createHash('sha256').update(namespace).digest('hex'),
          ),
        }
      : {}),
  };
}

class DesktopBridge {
  private readonly logger = new StructuredServerLogger({}, { component: 'desktop-bridge' });
  private readonly state: LocalCliState;
  private runtime: LocalAgentServerRuntime | undefined;
  private pending: Promise<void> | undefined;
  private reopenPairing: ((browser: boolean) => Promise<void>) | undefined;
  private stopping = false;
  private runtimeStarting: Promise<void> | undefined;
  private confirmReply: ((approved: boolean) => void) | undefined;
  private useSystemBrowser = false;

  readonly presentationSources = {
    sessions: {
      activeRunIds: () => this.runtime?.presentationSources.sessions.activeRunIds() ?? [],
    },
  };

  constructor(
    directory: string,
    private readonly apiOrigin: string,
    private readonly webOrigin: string,
    private readonly secret: string,
  ) {
    const namespace = createHash('sha256').update(directory).digest('hex');
    const storage = desktopKeyStore(directory, `heyhey-desktop-${namespace}`);
    this.state = new LocalCliState(
      directory,
      storage.keys,
      apiOrigin,
      new WorkerCredentials(),
      storage.authorityDirectory,
    );
  }

  async stateStorageReady(): Promise<void> {
    await this.state.keyPairStore.ensureProtectedStorageReady();
  }

  async prepare(): Promise<void> {
    await storeLocalCliCredentials(this.secret, this.state, this.apiOrigin);
  }

  async close(): Promise<void> {
    this.stopping = true;
    this.confirmReply?.(false);
    await this.runtimeStarting?.catch(this.reportFailure);
    await this.runtime?.close();
    // Let the lifecycle listener finish its response and remove its owner record.
    setTimeout(() => process.exit(0), 200).unref();
  }

  async reconnectOnLaunch(): Promise<void> {
    if (await this.state.keyPairStore.loadCurrentMachineId()) {
      this.connect(false);
    }
  }

  connect(pair: boolean, browser = false): void {
    if (this.stopping) {
      return;
    }

    if (pair && this.reopenPairing) {
      void this.reopenPairing(browser).catch(this.reportFailure);
      return;
    }

    if (this.pending || this.runtime) {
      return;
    }

    this.useSystemBrowser = browser;
    this.pending = this.start(pair)
      .catch(this.reportFailure)
      .finally(() => {
        this.pending = undefined;
      });
  }

  decide(approved: boolean): void {
    this.confirmReply?.(approved);
  }

  private send(message: object): void {
    if (!this.stopping && process.connected) {
      process.send?.(message);
    }
  }

  private readonly reportFailure = (error: unknown): void => {
    this.logger.error('local.desktop.bridge.failed', { error });
    this.send({ kind: 'bridge-failed' });
  };

  private readonly prompter = {
    confirm: async (message: string): Promise<boolean> => {
      if (this.stopping || !process.connected || this.confirmReply) {
        return false;
      }

      return new Promise((resolve) => {
        this.confirmReply = (approved) => {
          this.confirmReply = undefined;
          resolve(approved);
        };
        this.send({ kind: 'confirm', message });
      });
    },
  };

  private async start(pair: boolean): Promise<void> {
    const savedEnrollment = await this.state.keyPairStore.loadPendingEnrollmentId();
    if (savedEnrollment) {
      if (pair) {
        if ((await this.enroll(true)) && !this.stopping) {
          await this.startRuntimeOnce();
        } else {
          this.send({ kind: 'bridge-failed' });
        }
      }
      return;
    }

    try {
      await this.startRuntimeOnce();
      return;
    } catch (error) {
      if (!(error instanceof StartupReadinessError)) {
        throw error;
      }
      this.logger.info('local.desktop.bridge.enrollment_required', {
        state: error.outcome.snapshot.state,
      });
      if (!pair || this.stopping) {
        return;
      }

      const state = error.outcome.snapshot.state;
      if (
        error.outcome.kind !== 'pairing-required' &&
        state !== 'no-controller' &&
        state !== 'legacy-controller-enrollment-required'
      ) {
        throw error;
      }
    }

    if ((await this.enroll(false)) && !this.stopping) {
      await this.startRuntimeOnce();
    } else {
      this.send({ kind: 'bridge-failed' });
    }
  }

  private async startRuntimeOnce(): Promise<void> {
    const starting = this.startRuntime();
    this.runtimeStarting = starting;
    try {
      await starting;
    } finally {
      this.runtimeStarting = undefined;
    }
  }

  private async startRuntime(): Promise<void> {
    const runtime = await new LocalAgentServerBootstrap({
      state: this.state,
      host: 'localhost',
    }).start();
    if (this.stopping) {
      await runtime.close();
      return;
    }
    this.runtime = runtime;
    const publish = (connection: string) =>
      void this.publishConnection(connection === 'connected').catch(this.reportFailure);
    const unsubscribe = runtime.platformConnection.onConnectionStateChanged(publish);
    publish(runtime.platformConnection.getConnectionState());
    void runtime.whenClosed.then(() => {
      unsubscribe();
      this.runtime = undefined;
      publish('disconnected');
    });
  }

  /** The workspace needs this Mac's machine identity to tell its own outage from another machine's. */
  async publishConnection(connected: boolean): Promise<void> {
    const machineId = await this.state.keyPairStore.loadCurrentMachineId();
    this.send({ kind: 'connection', connected, machineId });
  }

  private async enroll(resume: boolean): Promise<boolean> {
    const { keyPairStore, controllerRegistryStore, executionGrantStore, oauthClient } = this.state;
    const access = await oauthClient.getAccessToken();
    if (!access.success) {
      throw new Error(`Local bridge OAuth unavailable: ${access.error}`);
    }

    const managementClient = createDefaultMachineControllerManagementClient(
      keyPairStore,
      oauthClient,
    );
    const authority = new MachineControllerAuthority({
      keyPairStore,
      controllerRegistryStore,
      executionGrantStore,
      managementClient,
      enrollmentConfirmationClient: createDefaultMachineEnrollmentClient(access.data),
      machineDirectory: new MachinesApi(
        new Configuration({
          basePath: new URL('/api/v1', this.apiOrigin).toString(),
          accessToken: access.data,
        }),
      ),
    });
    const readiness = await authority.readReadiness();
    const agents = await new CodingAgentDetector().detect();
    const repair = new LocalPasskeyRepair(
      this.secret,
      this.prompter,
      { pause() {}, resume() {} },
      console.log,
      console.error,
      this.apiOrigin,
    );
    const initial = await createLocalHandoff(this.apiOrigin, this.secret);
    if (initial.accountHasPasskey) {
      await repair.watch();
    }

    // Only a genuine first passkey may approve itself, as in `heyhey local`. A resumed
    // enrollment lost its in-memory secret, so it keeps the explicit native confirmation.
    const localApproval =
      resume || initial.accountHasPasskey ? undefined : new LocalApprovalSecret();
    this.logger.info('local.desktop.bridge.enrollment_approval', {
      resume,
      accountHasPasskey: initial.accountHasPasskey,
      approval: localApproval ? 'first-passkey' : 'native-confirmation',
    });

    let handoffInFlight = false;
    const showEnrollment = async (userCode: string, browser: boolean) => {
      if (handoffInFlight || this.stopping) {
        return;
      }
      handoffInFlight = true;
      try {
        const { handoffToken } = await createLocalHandoff(this.apiOrigin, this.secret);
        const pairing = { userCode, agents, ...(localApproval ? { localApproval } : {}) };
        const url = new URL(localWebUrl(this.webOrigin, handoffToken, pairing));
        if (browser) {
          url.searchParams.set('desktopBrowser', '1');
        }
        this.send({ kind: 'open-enrollment', url: url.href, browser });
      } finally {
        handoffInFlight = false;
      }
    };
    const onBrowserHandoff = (userCode: string) => {
      this.reopenPairing = (browser) => showEnrollment(userCode, browser);
      void this.reopenPairing(this.useSystemBrowser).catch(this.reportFailure);
    };
    const onCeremonyStep = (step: MachineEnrollmentCeremonyStep) => {
      if (step.kind === 'finished' || step.kind === 'local-review') {
        this.reopenPairing = undefined;
      }
    };
    const logError = (message: string) =>
      this.logger.error('local.desktop.enrollment.failed', { message });
    try {
      if (resume) {
        const ceremony = new MachineEnrollmentCeremony();
        attachDirectEnrollmentOutput(ceremony, {
          prompter: this.prompter,
          log: () => undefined,
          logError,
          onBrowserHandoff,
        });
        ceremony.observe(onCeremonyStep);
        const result = await ceremony.run(
          (ports) => authority.resumePendingEnrollment({ ports }),
          () => ({ outcome: 'failed' }),
        );
        return result.outcome === 'confirmed';
      }

      return await runPairCommand({
        keyPairStore,
        controllerRegistryStore,
        executionGrantStore,
        machinesApi: createDefaultMachineEnrollmentClient(access.data),
        existingMachineClient: managementClient,
        ...(readiness.state === 'machine-unrecognized' && readiness.machineId
          ? { replaceUnrecognizedMachineId: readiness.machineId }
          : {}),
        ...(localApproval ? { localApproval } : {}),
        prompter: this.prompter,
        log: () => undefined,
        logError,
        onBrowserHandoff,
        onCeremonyStep,
      });
    } finally {
      this.reopenPairing = undefined;
      repair.stop();
    }
  }
}

async function run(): Promise<void> {
  const directory = process.env['HEYHEY_LOCAL_PROFILE'];
  const apiOrigin = process.env['HEYHEY_API_URL'];
  const webOrigin = process.env['HEYHEY_WEB_ORIGIN'];
  if (!directory || !apiOrigin || !webOrigin || !process.send) {
    throw new Error(
      'The desktop supervisor must supply the bridge profile, local origins and IPC.',
    );
  }

  // Before any store is built: their default paths are the CLI's.
  setApplicationDataDirectory(join(directory, 'cli'));
  process.env[LOCAL_APPLICATION_VARIABLE] = 'true';
  process.env['HEYHEY_CONTROLLER_ORIGIN'] = webOrigin;
  process.env['HEYHEY_CONTROLLER_RP_ID'] = LOCAL_WEB_RP_ID;
  const installation = new BundleInstallation(directory);
  const { admin } = await installation.secrets();
  let bridge: DesktopBridge;
  try {
    bridge = new DesktopBridge(directory, apiOrigin, webOrigin, admin);
    await bridge.stateStorageReady();
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = /\(OSStatus (-?\d+)\)/.exec(message)?.[1];
    const code = isCredentialError(error) ? error.code : 'PLATFORM_UNAVAILABLE';
    await new Promise<void>((resolve) =>
      process.send?.(
        {
          kind: 'storage-failed',
          code,
          ...(status ? { osStatus: Number(status) } : {}),
        },
        () => resolve(),
      ),
    );
    throw error;
  }
  await bridge.prepare();
  const owners = new LocalLifecycleOwners(installation);
  const owner = await owners.register(bridge);
  // Until this first report the workspace treats the bridge's state as unknown, not offline.
  await bridge.publishConnection(false);
  process.on('message', (message: unknown) => {
    if (message === 'workspace-ready') {
      void bridge.reconnectOnLaunch().catch((error: unknown) => {
        new StructuredServerLogger().error('local.desktop.bridge.reconnect_failed', { error });
      });
    }
    if (message === 'connect') {
      bridge.connect(true);
    }
    if (message === 'connect-in-browser') {
      bridge.connect(true, true);
    }
    if (message === 'approve' || message === 'decline') {
      bridge.decide(message === 'approve');
    }
  });
  const shutdown = () => {
    void owner
      .stop()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        new StructuredServerLogger().error('local.desktop.bridge.shutdown_failed', { error });
        process.exit(1);
      });
  };
  process.once('SIGTERM', shutdown);
  process.once('disconnect', shutdown);
}

void run().catch((error: unknown) => {
  new StructuredServerLogger().error('local.desktop.bridge.start_failed', { error });
  process.exit(1);
});
