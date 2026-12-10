import { readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  autoUpdater,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  session,
  shell,
} from 'electron';
import {
  safeStartupCause,
  StructuredServerLogger,
  type ClipboardWriter,
  type PreparedPrompt,
} from '@hey-hey/cli/local-supervisor';
import { LOCAL_BUNDLED, type ConnectionTarget } from './connection-target.ts';
import {
  DesktopUpdate,
  desktopUpdateUrl,
  downloadDesktopUpdate,
  newestDesktopUpdate,
  stageWindowsInstaller,
  windowsPublisherCheck,
  type OfferedUpdate,
  type PrereleaseRead,
} from './desktop-update.ts';
import { NativeSupervisor, type NativeSupervisorOptions } from './native-supervisor.ts';
import {
  chooseAccount,
  passkeyOutcome,
  touchIdConfiguration,
  WEBAUTHN_ACCESS_GROUP_RESOURCE,
  type PasskeyAccount,
} from './passkeys.ts';
import { desktopPlatform, runPowerShell, windowsStartOutsideJob } from './platform.ts';
import { DesktopProfile } from './profile.ts';
import { SplashGate, SPLASH_TIMEOUT_MS } from './splash-gate.ts';
import {
  QuitCheckpoint,
  type QuitConversation,
  type QuitOutcome,
  type QuitReason,
} from './quit-checkpoint.ts';
import { STARTUP_CHANNELS, type StartupDetails } from './startup-bridge.ts';
import { startupView } from './startup-view.ts';
import {
  DESKTOP_BRIDGE_CHANNEL,
  type DesktopBridgeConnection,
  type DesktopBridgeAction,
} from './workspace-bridge.ts';
import { workspaceNavigation } from './workspace-navigation.ts';

const logger = new StructuredServerLogger({}, { component: 'desktop-shell' });
const here = fileURLToPath(new URL('.', import.meta.url));
const platform = desktopPlatform();
const profileDirectory =
  process.env['HEYHEY_DESKTOP_PROFILE'] || platform.defaultProfileDirectory();
const initialWindowSize = { width: 1280, height: 860 };
/** What an update failure means for the person; the specific cause code is logged. */
const UPDATE_FAILURE_DETAIL: Record<string, string> = {
  ETIMEDOUT: 'The update download timed out.',
  RELEASE_MISMATCH: 'The offered update is no longer available.',
  UPDATE_METADATA_INVALID: 'The update channel published incomplete release details.',
  UPDATE_PLATFORM_MISMATCH: 'The available update is for a different computer.',
  UPDATE_LOCATION_UNTRUSTED: "The update is not served from Hey Hey's update channel.",
  UPDATE_SIZE_MISMATCH: 'The downloaded update was incomplete or changed.',
  UPDATE_DIGEST_MISMATCH: 'The downloaded update was incomplete or changed.',
  UPDATE_PUBLISHER_UNTRUSTED: "The update is not signed by Hey Hey's publisher.",
  UPDATE_PUBLISHER_UNVERIFIED: 'Windows did not confirm who signed the update.',
  UPDATE_INSTALLER_NOT_STARTED: 'Windows could not start the update installer.',
};
/** Holds a verified Windows update installer until it runs; cleared on the next launch. */
const WINDOWS_UPDATE_DIRECTORY = join(profileDirectory, 'updates');

/** The pre-release channel built into this app, or undefined when the build has none. */
async function prereleaseChannelAddress(): Promise<string | undefined> {
  try {
    const path = join(process.resourcesPath, 'desktop-prerelease-update-url');
    return (await readFile(path, 'utf8')).trim();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

/** A channel's pointer, revalidated on every check so a newly published release is seen at once. */
async function fetchChannelPointer(channel: URL): Promise<unknown> {
  const response = await fetch(channel, {
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw Object.assign(new Error('The desktop update feed could not be fetched.'), {
      code: 'UPDATE_UNAVAILABLE',
      status: response.status,
    });
  }
  return response.json();
}

/** Electron's own clipboard; success is confirmed by reading the text back. */
const electronClipboard: ClipboardWriter = {
  async copy(text) {
    try {
      await clipboard.writeText(text);
      return (await clipboard.readText()) === text
        ? { copied: true, tool: 'electron' }
        : { copied: false, cause: 'the clipboard did not keep the text' };
    } catch (error) {
      logger.warn('local.native.clipboard_failed', { error });
      return { copied: false, cause: 'Electron could not access the clipboard' };
    }
  },
};

/** Where the bundle's runtime and workers are: inside the app, or a staged runtime in development. */
function supervisorOptions(): NativeSupervisorOptions {
  const base = { profileDirectory, nodeExecutable: process.execPath, clipboard: electronClipboard };
  if (app.isPackaged) {
    return {
      ...base,
      runtimeDirectory: join(process.resourcesPath, 'runtime'),
      release: app.getVersion(),
    };
  }

  const runtimeDirectory = process.env['HEYHEY_DESKTOP_RUNTIME'];
  if (!runtimeDirectory) {
    throw new Error(
      'Set HEYHEY_DESKTOP_RUNTIME to a staged runtime (scripts/desktop-runtime/build.sh).',
    );
  }
  const repository = resolve(app.getAppPath(), '../..');
  return {
    ...base,
    runtimeDirectory,
    release: null,
    workers: {
      api: {
        entrypoint: join(repository, 'apps/api/dist/main.js'),
        cwd: join(repository, 'apps/api'),
      },
      ui: {
        entrypoint: join(repository, 'apps/ui/docker/server.mjs'),
        cwd: join(repository, 'apps/ui'),
      },
      cli: {
        entrypoint:
          process.env['HEYHEY_DESKTOP_BRIDGE_ENTRY'] ??
          join(repository, 'apps/cli/dist/desktop-bridge.mjs'),
        cwd: join(repository, 'apps/cli'),
      },
    },
    uiDistDirectory: join(repository, 'apps/ui/dist'),
    migrationsDirectory: join(repository, 'apps/api/db/flyway'),
  };
}

/** Native dialogs for the quit checkpoint. Keep running is always the default answer. */
class DialogConversation implements QuitConversation {
  private readonly window: () => BrowserWindow | undefined;

  constructor(window: () => BrowserWindow | undefined) {
    this.window = window;
  }

  async confirmInterrupt(activeCount: number, reason: QuitReason): Promise<boolean> {
    const runs = activeCount === 1 ? '1 agent run' : `${String(activeCount)} agent runs`;
    const options = {
      type: 'warning' as const,
      buttons: [
        'Keep running',
        reason === 'update' ? 'Interrupt and update' : 'Quit and interrupt',
      ],
      defaultId: 0,
      cancelId: 0,
      message:
        reason === 'update'
          ? `Updating Hey Hey will interrupt ${runs}.`
          : `Quitting Hey Hey will interrupt ${runs}.`,
      detail:
        'This includes runs started from a heyhey terminal connected to this workspace. Keep running changes nothing. Your data is kept either way.',
    };
    const parent = this.window();
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    return response === 1;
  }

  leaving(reason: QuitReason): void {
    if (reason !== 'quit') {
      return;
    }
    // The person asked to quit: the app is gone from their screen now; services stop out of sight.
    for (const window of BrowserWindow.getAllWindows()) {
      window.destroy();
    }
    app.dock?.hide();
  }
}

/** The thin shell: shows supervisor progress, opens the workspace, and asks before quitting. */
class DesktopShell {
  private readonly target: ConnectionTarget;
  private supervisor: NativeSupervisor | undefined;
  private checkpoint: QuitCheckpoint | undefined;
  private readonly profile = new DesktopProfile(profileDirectory);
  private splash: SplashGate | undefined;
  private splashTimeout: ReturnType<typeof setTimeout> | undefined;
  private startupWindow: BrowserWindow | undefined;
  private workspaceWindow: BrowserWindow | undefined;
  private prompt: PreparedPrompt | null = null;
  private quitComplete = false;
  private quitPending = false;
  private installRequested = false;
  private bridgeConnection: DesktopBridgeConnection | null = null;
  private readonly updater: Pick<DesktopUpdate, 'inProgress' | 'run'> = this.createUpdater();

  constructor(target: ConnectionTarget) {
    this.target = target;
  }

  async launch(): Promise<void> {
    if (this.target.kind !== 'local-bundled') {
      throw new Error('Only the bundled local workspace is available in this release.');
    }
    this.registerIpc();
    await this.configurePasskeys();
    const played = await this.profile.hasPlayedSplash().catch((error: unknown) => {
      logger.warn('local.native.splash_marker_read_failed', { cause: safeStartupCause(error) });
      return false;
    });
    this.splash = new SplashGate(!played);
    if (!played) {
      await this.profile.recordSplashPlayed().catch((error: unknown) => {
        logger.warn('local.native.splash_marker_write_failed', { cause: safeStartupCause(error) });
      });
    }
    this.showStartupWindow(true);
    let supervisor: NativeSupervisor;
    try {
      supervisor = new NativeSupervisor({
        ...supervisorOptions(),
        onBridgeMessage: (message) =>
          void this.handleBridgeMessage(message).catch((error: unknown) => {
            logger.error('local.native.bridge_message_failed', { cause: safeStartupCause(error) });
            this.workspaceWindow?.webContents.send(DESKTOP_BRIDGE_CHANNEL.failure);
            this.supervisor?.sendBridgeCommand('decline');
          }),
      });
    } catch (error) {
      dialog.showErrorBox(
        'Hey Hey cannot start',
        error instanceof Error ? error.message : String(error),
      );
      this.quitComplete = true;
      app.exit(1);
      return;
    }
    this.supervisor = supervisor;
    this.checkpoint = new QuitCheckpoint(
      supervisor,
      new DialogConversation(() => this.focusedWindow()),
    );
    if (app.isPackaged) {
      await this.installApplicationMenu();
    }
    if (platform.updater === 'windows-installer') {
      // A previous update's installer has run by now; its copy is no longer needed.
      void rm(WINDOWS_UPDATE_DIRECTORY, { recursive: true, force: true }).catch(
        (error: unknown) => {
          logger.warn('local.native.update_cleanup_failed', { cause: safeStartupCause(error) });
        },
      );
    }
    supervisor.on('change', (state) => {
      this.startupWindow?.webContents.send(STARTUP_CHANNELS.view, startupView(state));
      if (state.kind !== 'ready' && state.kind !== 'starting') {
        this.setBridgeConnection({
          connected: false,
          machineId: this.bridgeConnection?.machineId ?? null,
        });
      }
      if (state.kind === 'failed') {
        this.releaseSplash();
      }
      if (state.kind === 'ready') {
        this.openWorkspace(state.origin, state.workspaceUrl);
      }
    });
    await supervisor.start();
  }

  /**
   * Turns on the Touch ID platform authenticator before the workspace opens. Without it the
   * page's passkey request has nothing to answer it, so a build that cannot hold passkeys logs
   * why and the page reports approval as unavailable instead of waiting.
   */
  private async configurePasskeys(): Promise<void> {
    if (platform.passkeys === 'windows-hello') {
      // Chromium answers WebAuthn through Windows Hello itself, including choosing the account.
      logger.info('local.desktop.passkey', { stage: 'configure', outcome: 'windows_hello' });
      return;
    }
    let accessGroup: string | null = null;
    if (app.isPackaged) {
      try {
        accessGroup = (
          await readFile(join(process.resourcesPath, WEBAUTHN_ACCESS_GROUP_RESOURCE), 'utf8')
        ).trim();
      } catch (error) {
        logger.warn('local.desktop.passkey', {
          stage: 'configure',
          outcome: 'unavailable',
          cause: safeStartupCause(error),
        });
        return;
      }
    }

    const configuration = touchIdConfiguration(accessGroup);
    if (configuration.kind === 'unavailable') {
      logger.warn('local.desktop.passkey', {
        stage: 'configure',
        outcome: 'unavailable',
        cause: configuration.cause,
      });
      return;
    }
    try {
      app.configureWebAuthn(configuration.options);
    } catch (error) {
      logger.error('local.desktop.passkey', {
        stage: 'configure',
        outcome: 'unavailable',
        cause: safeStartupCause(error),
      });
      return;
    }

    session.defaultSession.on('select-webauthn-account', (_event, details, callback) => {
      void this.selectPasskeyAccount(details)
        .then(callback)
        .catch((error: unknown) => {
          logger.error('local.desktop.passkey', {
            stage: 'get',
            outcome: 'failed',
            cause: safeStartupCause(error),
          });
          callback();
        });
    });
    logger.info('local.desktop.passkey', { stage: 'configure', outcome: 'succeeded' });
  }

  /** Answers a discoverable sign-in for the workspace page only. */
  private async selectPasskeyAccount(
    details: Electron.SelectWebauthnAccountDetails,
  ): Promise<string | undefined> {
    const state = this.supervisor?.state;
    const workspaceFrame = this.workspaceWindow?.webContents.mainFrame;
    const frameOrigin =
      workspaceFrame && details.frame === workspaceFrame
        ? (URL.parse(workspaceFrame.url)?.origin ?? null)
        : null;
    const choice = chooseAccount(
      { relyingPartyId: details.relyingPartyId, accounts: details.accounts, frameOrigin },
      state?.kind === 'ready' ? state.origin : null,
    );
    if (choice.kind === 'refuse') {
      logger.warn('local.desktop.passkey', {
        stage: 'get',
        outcome: 'failed',
        cause: choice.cause,
      });
      return undefined;
    }
    if (choice.kind === 'select') {
      return choice.credentialId;
    }
    return this.askForAccount(choice.accounts);
  }

  private async askForAccount(accounts: PasskeyAccount[]): Promise<string | undefined> {
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      message: 'Choose the passkey to sign in with.',
      buttons: [
        ...accounts.map((account) => account.displayName || account.name || 'Passkey'),
        'Cancel',
      ],
      defaultId: 0,
      cancelId: accounts.length,
    };
    const parent = this.workspaceWindow;
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    return accounts[response]?.credentialId;
  }

  /** The shared update sequence with this platform's download and install steps. */
  private createUpdater(): Pick<DesktopUpdate, 'inProgress' | 'run'> {
    const shared = {
      check: () => this.checkForUpdate(),
      offer: (label: string) => this.offerUpdate(label),
      checkpoint: () => this.quitCheckpoint('update'),
      failed: (error: unknown, workspaceStopped: boolean) =>
        this.updateFailed(error, workspaceStopped),
    };
    if (platform.updater === 'windows-installer') {
      return new DesktopUpdate<string>({
        ...shared,
        download: (update) =>
          stageWindowsInstaller(update, {
            directory: WINDOWS_UPDATE_DIRECTORY,
            verifyPublisher: windowsPublisherCheck(runPowerShell, process.execPath),
          }),
        install: (installer) => this.runWindowsInstaller(installer),
      });
    }
    return new DesktopUpdate({
      ...shared,
      download: (update) => downloadDesktopUpdate(autoUpdater, update.feed),
      install: () => {
        this.quitComplete = true;
        this.installRequested = true;
        autoUpdater.quitAndInstall();
      },
    });
  }

  private async checkForUpdate(): Promise<OfferedUpdate | null> {
    const channel = desktopUpdateUrl(
      (await readFile(join(process.resourcesPath, 'desktop-update-url'), 'utf8')).trim(),
    );
    const [pointer, prerelease] = await Promise.all([
      fetchChannelPointer(channel),
      this.readPrereleaseChannel(),
    ]);
    const update = newestDesktopUpdate(
      app.getVersion(),
      { channel, pointer },
      prerelease,
      (error) => {
        logger.warn('local.native.prerelease_feed_unavailable', { cause: safeStartupCause(error) });
      },
      await this.installedBuild(),
    );
    if (!update) {
      await dialog.showMessageBox({ message: 'Hey Hey is up to date.' });
    }
    return update;
  }

  /** The build packaged with this app; 0 for installs and platforms that have none. */
  private async installedBuild(): Promise<number> {
    try {
      const build = Number(
        (await readFile(join(process.resourcesPath, 'desktop-build'), 'utf8')).trim(),
      );
      return Number.isSafeInteger(build) && build > 0 ? build : 0;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.warn('local.native.build_read_failed', { cause: safeStartupCause(error) });
      }
      return 0;
    }
  }

  /** Undefined unless this install opted in and its build has a pre-release channel. */
  private async readPrereleaseChannel(): Promise<PrereleaseRead | undefined> {
    if (!(await this.includesPrereleaseUpdates())) {
      return undefined;
    }
    try {
      const address = await prereleaseChannelAddress();
      if (!address) {
        return undefined;
      }
      const channel = desktopUpdateUrl(address);
      return { channel, pointer: await fetchChannelPointer(channel) };
    } catch (error) {
      return { error };
    }
  }

  private async includesPrereleaseUpdates(): Promise<boolean> {
    try {
      return await this.profile.includesPrereleaseUpdates();
    } catch (error) {
      logger.warn('local.native.update_preferences_read_failed', {
        cause: safeStartupCause(error),
      });
      return false;
    }
  }

  /** The opt-in checkbox, present only in builds that have a pre-release channel. */
  private async prereleaseMenuItems(): Promise<Electron.MenuItemConstructorOptions[]> {
    try {
      if (!(await prereleaseChannelAddress())) {
        return [];
      }
    } catch (error) {
      logger.warn('local.native.prerelease_channel_read_failed', {
        cause: safeStartupCause(error),
      });
      return [];
    }
    return [
      {
        label: 'Include Pre-release Updates',
        type: 'checkbox',
        checked: await this.includesPrereleaseUpdates(),
        click: (item) => {
          void this.profile.setIncludesPrereleaseUpdates(item.checked).catch((error: unknown) => {
            logger.warn('local.native.update_preferences_write_failed', {
              cause: safeStartupCause(error),
            });
            // Show what is actually saved.
            item.checked = !item.checked;
          });
        },
      },
    ];
  }

  private async offerUpdate(label: string): Promise<boolean> {
    const { response } = await dialog.showMessageBox({
      type: 'info',
      message: `Install Hey Hey ${label}?`,
      detail:
        'Hey Hey will close the workspace before downloading the update and reopen it after installation.',
      buttons: ['Keep Working', 'Install and Restart'],
      defaultId: 0,
      cancelId: 0,
    });
    return response === 1;
  }

  /**
   * Starts the verified installer in update mode, outside the app's job so it outlives the app,
   * then exits. The installer waits for this app's files to be free, replaces the whole install
   * and reopens Hey Hey against the same data, where startup applies pending migrations.
   */
  private async runWindowsInstaller(installer: string): Promise<void> {
    const pid = await windowsStartOutsideJob()(installer, ['/S', '/UPDATE']);
    logger.info('local.native.update_installer_started', { pid });
    this.quitComplete = true;
    app.exit(0);
  }

  /** The explicit-quit checkpoint, reused by updates before the bundle is replaced. */
  async quitCheckpoint(reason: QuitReason): Promise<QuitOutcome> {
    if (!this.checkpoint) {
      return 'stopped';
    }
    return this.checkpoint.run(reason);
  }

  handleBeforeQuit(event: Electron.Event): void {
    if (this.quitComplete) {
      return;
    }
    event.preventDefault();
    if (this.updater.inProgress || this.quitPending) {
      return;
    }
    this.quitPending = true;
    // Exits once shutdown is confirmed, or after its deadline: an unconfirmed stop is logged by
    // the checkpoint and the next launch recovers leftovers.
    const exit = () => {
      this.quitComplete = true;
      app.exit(0);
    };
    const quitting = this.checkpoint ? this.checkpoint.quit(exit) : Promise.resolve(exit());
    void quitting.finally(() => {
      this.quitPending = false;
    });
  }

  private updateFailed(error: unknown, workspaceStopped: boolean): void {
    this.installRequested = false;
    const cause = safeStartupCause(error);
    logger.error('local.native.update_failed', { cause, workspaceStopped });
    let detail = UPDATE_FAILURE_DETAIL[cause.code] ?? `The update failed (${cause.code}).`;
    if (cause.status) {
      detail = `The update server returned HTTP ${cause.status}.`;
    }
    if (workspaceStopped) {
      detail += ' Nothing was installed. Hey Hey will reopen your workspace.';
    }
    dialog.showErrorBox('Hey Hey could not install the update', detail);
    if (workspaceStopped) {
      this.quitComplete = true;
      app.relaunch();
      // Exit directly so a late native download cannot install during normal quit.
      app.exit(0);
    }
  }

  private async installApplicationMenu(): Promise<void> {
    const checkForUpdates: Electron.MenuItemConstructorOptions = {
      label: 'Check for Updates…',
      click: () => {
        if (!this.quitPending && !this.quitComplete) {
          void this.updater.run();
        }
      },
    };
    if (platform.updater === 'windows-installer') {
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          { role: 'fileMenu' },
          { role: 'editMenu' },
          { role: 'viewMenu' },
          { role: 'windowMenu' },
          { role: 'help', submenu: [checkForUpdates] },
        ]),
      );
      return;
    }
    autoUpdater.on('error', (error) => {
      if (this.installRequested) {
        this.updateFailed(error, true);
        return;
      }
      logger.warn('local.native.updater_error', { cause: safeStartupCause(error) });
    });
    const prereleaseItems = await this.prereleaseMenuItems();
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          role: 'appMenu',
          submenu: [
            { role: 'about' },
            checkForUpdates,
            ...prereleaseItems,
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
        { role: 'editMenu' },
        { role: 'viewMenu' },
        { role: 'windowMenu' },
      ]),
    );
  }

  /** Clicking the Dock icon after the last window closed brings the right window back. */
  reopen(): void {
    if (!this.supervisor && !this.startupWindow) {
      return;
    }
    if (this.supervisor?.state.kind === 'ready') {
      if (this.workspaceWindow) {
        this.workspaceWindow.focus();
        return;
      }
      const { origin } = this.supervisor.state;
      void this.supervisor
        .reopenWorkspace()
        .then((url) => {
          if (url) {
            this.openWorkspace(origin, url);
          }
        })
        .catch((error: unknown) => {
          logger.error('local.native.workspace_reopen_failed', { error });
          dialog.showErrorBox(
            'Hey Hey could not reopen the workspace',
            `Try opening Hey Hey from ${platform.reopenFrom} again.`,
          );
        });
      return;
    }
    this.showStartupWindow();
  }

  focusExisting(): void {
    const window = this.focusedWindow();
    if (!window) {
      this.reopen();
      return;
    }
    if (window.isMinimized()) {
      window.restore();
    }
    window.focus();
  }

  private focusedWindow(): BrowserWindow | undefined {
    return this.workspaceWindow ?? this.startupWindow;
  }

  private showStartupWindow(playSplash = false): void {
    if (this.quitPending || this.quitComplete) {
      return;
    }
    if (this.startupWindow) {
      this.startupWindow.focus();
      return;
    }
    const window = new BrowserWindow({
      ...initialWindowSize,
      title: 'Hey Hey',
      resizable: false,
      backgroundColor: '#333',
      ...(platform.hiddenTitleBar ? { titleBarStyle: 'hidden' as const } : {}),
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(here, 'preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.once('did-finish-load', () => {
      if (playSplash && this.splash?.playing) {
        this.splashTimeout = setTimeout(() => this.skipSplash('finish_timeout'), SPLASH_TIMEOUT_MS);
      }
      if (this.supervisor) {
        window.webContents.send(STARTUP_CHANNELS.view, startupView(this.supervisor.state));
      }
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      if (playSplash) {
        this.skipSplash('renderer_gone', details);
      }
    });
    window.on('closed', () => {
      this.startupWindow = undefined;
      if (playSplash) {
        this.skipSplash('window_closed');
      }
    });
    this.startupWindow = window;
    void window
      .loadFile(join(here, 'startup.html'), { query: playSplash ? { splash: '1' } : {} })
      .catch((error: unknown) => {
        const cause = safeStartupCause(error);
        logger.warn('local.native.startup_page_load_failed', { cause });
        if (playSplash) {
          this.skipSplash('page_load_failed', cause);
        }
      });
  }

  private skipSplash(reason: string, detail?: unknown): void {
    if (!this.splash?.playing) {
      return;
    }
    logger.warn('local.native.splash_interrupted', { reason, detail });
    this.releaseSplash();
  }

  private releaseSplash(): void {
    clearTimeout(this.splashTimeout);
    const address = this.splash?.release();
    if (address) {
      this.openWorkspace(address.origin, address.url);
    }
  }

  private openWorkspace(origin: string, url: string): void {
    if (
      this.quitPending ||
      this.quitComplete ||
      this.supervisor?.state.kind !== 'ready' ||
      this.supervisor.state.origin !== origin
    ) {
      return;
    }
    if (this.splash?.hold({ origin, url })) {
      return;
    }
    if (this.workspaceWindow) {
      this.workspaceWindow.focus();
      return;
    }
    const window = new BrowserWindow({
      ...initialWindowSize,
      title: 'Hey Hey',
      show: false,
      backgroundColor: '#333',
      webPreferences: {
        preload: join(here, 'workspace-preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    window.webContents.on('console-message', (details) => {
      // Never persist arbitrary renderer text or a URL containing a handoff secret.
      const match =
        /^\[desktop-pairing\] (passkey_registration_(?:started|succeeded|failed)) (none|[A-Za-z]{1,35}Error)$/.exec(
          details.message,
        );
      if (match) logger.info('local.desktop.pairing', { stage: match[1], errorName: match[2] });
      const passkey = passkeyOutcome(details.message);
      if (passkey) {
        if (passkey.outcome === 'succeeded') {
          logger.info('local.desktop.passkey', { ...passkey });
        } else {
          logger.warn('local.desktop.passkey', { ...passkey });
        }
      }
    });
    this.configureWorkspaceNavigation(window, origin);
    window.on('closed', () => {
      this.workspaceWindow = undefined;
    });
    window.once('ready-to-show', () => {
      window.show();
      this.startupWindow?.close();
    });
    this.workspaceWindow = window;
    this.releaseSplash();
    void window.loadURL(url).catch((error: unknown) => {
      if (window.isDestroyed()) {
        return;
      }
      // A newer workspace navigation can supersede the initial load.
      const networkCode =
        error instanceof Error && 'code' in error && typeof error.code === 'string'
          ? /^ERR_[A-Z0-9_]{1,64}$/.exec(error.code)?.[0]
          : undefined;
      if (networkCode === 'ERR_ABORTED') {
        return;
      }
      logger.error('local.native.workspace_load_failed', {
        cause: networkCode ?? safeStartupCause(error).code,
      });
      window.destroy();
      dialog.showErrorBox(
        'Hey Hey could not open the workspace',
        `Try opening Hey Hey from ${platform.reopenFrom} again.`,
      );
    });
  }

  private configureWorkspaceNavigation(window: BrowserWindow, origin: string): void {
    const navigate = (target: string) => {
      const disposition = workspaceNavigation(target, origin);
      if (disposition === 'external') {
        void shell.openExternal(target).catch((error: unknown) => {
          logger.warn('local.native.external_link_failed', { error });
        });
      }
      return disposition === 'workspace';
    };
    window.webContents.on('will-navigate', (event) => {
      if (!navigate(event.url)) {
        event.preventDefault();
      }
    });
    window.webContents.on('will-redirect', (event) => {
      if (event.isMainFrame && !navigate(event.url)) {
        event.preventDefault();
      }
    });
    window.webContents.setWindowOpenHandler(({ url }) => ({
      action: navigate(url) ? 'allow' : 'deny',
    }));
    window.webContents.on('did-create-window', (child) => {
      this.configureWorkspaceNavigation(child, origin);
    });
  }

  private setBridgeConnection(connection: DesktopBridgeConnection): void {
    this.bridgeConnection = connection;
    this.workspaceWindow?.webContents.send(DESKTOP_BRIDGE_CHANNEL.connection, connection);
  }

  private async handleBridgeMessage(message: unknown): Promise<void> {
    if (!message || typeof message !== 'object' || !('kind' in message)) {
      return;
    }

    if (
      message.kind === 'connection' &&
      'connected' in message &&
      typeof message.connected === 'boolean' &&
      'machineId' in message &&
      (message.machineId === null || typeof message.machineId === 'string')
    ) {
      this.setBridgeConnection({ connected: message.connected, machineId: message.machineId });
      return;
    }

    if (message.kind === 'bridge-failed') {
      this.workspaceWindow?.webContents.send(DESKTOP_BRIDGE_CHANNEL.failure);
      return;
    }

    if (message.kind === 'confirm' && 'message' in message && typeof message.message === 'string') {
      const parent = this.workspaceWindow;
      const options: Electron.MessageBoxOptions = {
        type: 'warning',
        message: message.message,
        buttons: ['Cancel', 'Confirm'],
        defaultId: 0,
        cancelId: 0,
      };
      const result = parent
        ? await dialog.showMessageBox(parent, options)
        : await dialog.showMessageBox(options);
      this.supervisor?.sendBridgeCommand(result.response === 1 ? 'approve' : 'decline');
      return;
    }

    if (
      message.kind !== 'open-enrollment' ||
      !('url' in message) ||
      typeof message.url !== 'string'
    ) {
      return;
    }

    const url = URL.parse(message.url);
    const state = this.supervisor?.state;
    if (
      !url ||
      state?.kind !== 'ready' ||
      url.origin !== state.origin ||
      url.pathname !== '/local' ||
      url.username ||
      url.password
    ) {
      logger.warn('local.native.bridge_invalid_enrollment_url');
      return;
    }

    if ('browser' in message && message.browser === true) {
      await shell.openExternal(url.href);
    } else if (this.workspaceWindow) {
      await this.workspaceWindow.loadURL(url.href);
    } else {
      this.openWorkspace(url.origin, url.href);
    }
  }

  private registerIpc(): void {
    const workspaceFrame = (event: Electron.IpcMainInvokeEvent) => {
      const state = this.supervisor?.state;
      const frame = event.senderFrame;
      return state?.kind === 'ready' &&
        event.sender === this.workspaceWindow?.webContents &&
        frame &&
        frame === event.sender.mainFrame &&
        URL.parse(frame.url)?.origin === state.origin
        ? frame
        : null;
    };
    ipcMain.handle(DESKTOP_BRIDGE_CHANNEL.state, (event) =>
      workspaceFrame(event) ? this.bridgeConnection : null,
    );
    ipcMain.handle(DESKTOP_BRIDGE_CHANNEL.action, async (event, action: DesktopBridgeAction) => {
      const frame = workspaceFrame(event);
      if (!frame) {
        logger.warn('local.native.bridge_action_wrong_sender');
        return false;
      }

      if (action === 'open-browser') {
        const url = new URL(frame.url);
        url.hash = '';
        url.searchParams.set('desktopBrowser', '1');
        await shell.openExternal(url.href);
        return true;
      }
      if (action === 'connect' || action === 'connect-in-browser') {
        return this.supervisor?.sendBridgeCommand(action) ?? false;
      }
      logger.warn('local.native.bridge_action_unknown');
      return false;
    });

    const fromStartup = (event: Electron.IpcMainInvokeEvent) =>
      event.sender === this.startupWindow?.webContents;
    const fromStartupMainFrame = (event: Electron.IpcMainInvokeEvent) =>
      fromStartup(event) && event.senderFrame === event.sender.mainFrame;
    ipcMain.handle(STARTUP_CHANNELS.splashFinished, (event) => {
      if (
        !fromStartupMainFrame(event) ||
        !this.splash?.playing ||
        this.quitPending ||
        this.quitComplete
      ) {
        return;
      }
      this.releaseSplash();
    });
    ipcMain.handle(STARTUP_CHANNELS.splashUnavailable, (event) => {
      if (fromStartupMainFrame(event)) {
        this.skipSplash('image_load_failed');
      }
    });
    ipcMain.handle(STARTUP_CHANNELS.retry, async (event) => {
      if (fromStartup(event)) {
        this.prompt = null;
        await this.supervisor?.retry();
      }
    });
    ipcMain.handle(STARTUP_CHANNELS.cleanUpAndRetry, async (event) => {
      if (fromStartup(event)) {
        this.prompt = null;
        await this.supervisor?.cleanUpAndRetry();
      }
    });
    ipcMain.handle(STARTUP_CHANNELS.details, async (event): Promise<StartupDetails | null> => {
      if (!fromStartup(event) || !this.supervisor) {
        return null;
      }
      const view = startupView(this.supervisor.state);
      if (view.failure?.promptOffered) {
        this.prompt ??= await this.supervisor.troubleshootingPrompt();
      }
      const prompt = view.failure?.promptOffered && this.prompt ? this.prompt : null;
      return {
        view,
        prompt: prompt && {
          text: prompt.text,
          headline: prompt.headline,
          savedPath: prompt.savedPath,
          saveFailure: prompt.saveFailure,
        },
      };
    });
    ipcMain.handle(STARTUP_CHANNELS.copyPrompt, async (event) => {
      if (!fromStartup(event) || !this.supervisor || !this.prompt) {
        return 'There is no troubleshooting prompt to copy.';
      }
      return this.supervisor.copyPrompt(this.prompt);
    });
  }
}

/**
 * Windows groups taskbar windows and pins by this ID. Without it Electron picks one of its own that
 * the installer's Start menu shortcut does not carry, so a pinned Hey Hey opens a second button.
 */
function claimTaskbarIdentity(): void {
  const appUserModelId = 'dev.heyhey.desktop';
  app.setAppUserModelId(appUserModelId);

  const shortcut = join(
    app.getPath('appData'),
    'Microsoft/Windows/Start Menu/Programs/Hey Hey.lnk',
  );
  const options = { target: process.execPath, appUserModelId };
  try {
    if (!shell.writeShortcutLink(shortcut, 'update', options)) {
      logger.warn('local.native.shortcut_identity_failed', { cause: 'SHORTCUT_NOT_WRITTEN' });
    }
  } catch (error) {
    logger.warn('local.native.shortcut_identity_failed', { cause: safeStartupCause(error) });
  }
}

// Chromium's own data stays in the profile, beside the workspace data it serves.
app.setPath('userData', join(profileDirectory, 'browser'));

if (!app.requestSingleInstanceLock()) {
  // A second copy only brings the running one to the front.
  app.quit();
} else {
  if (platform.id === 'win32-x64' && app.isPackaged) {
    claimTaskbarIdentity();
  }
  const desktop = new DesktopShell(LOCAL_BUNDLED);
  app.on('second-instance', () => desktop.focusExisting());
  app.on('before-quit', (event) => desktop.handleBeforeQuit(event));
  // Closing the last window leaves the app, the workspace and every run untouched; the app stays
  // in the Dock on Mac and is reopened from the Start menu on Windows. What closing should
  // eventually do is still an open product decision.
  app.on('window-all-closed', () => undefined);
  app.on('activate', () => desktop.reopen());
  void app.whenReady().then(() => desktop.launch());
}
