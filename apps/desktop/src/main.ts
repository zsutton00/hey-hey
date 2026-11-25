import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import {
  StructuredServerLogger,
  type ClipboardWriter,
  type PreparedPrompt,
} from '@hey-hey/cli/local-supervisor';
import { LOCAL_BUNDLED, type ConnectionTarget } from './connection-target.ts';
import { NativeSupervisor, type NativeSupervisorOptions } from './native-supervisor.ts';
import {
  QuitCheckpoint,
  type QuitConversation,
  type QuitOutcome,
  type QuitReason,
} from './quit-checkpoint.ts';
import { STARTUP_CHANNELS, type StartupDetails } from './startup-bridge.ts';
import { startupView } from './startup-view.ts';
import { workspaceNavigation } from './workspace-navigation.ts';

const logger = new StructuredServerLogger({}, { component: 'desktop-shell' });
const here = fileURLToPath(new URL('.', import.meta.url));
const profileDirectory = join(app.getPath('appData'), 'HeyHey');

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
      // The production bridge worker comes with Get Started enrollment; development uses a stand-in.
      cli: {
        entrypoint:
          process.env['HEYHEY_DESKTOP_BRIDGE_ENTRY'] ??
          join(repository, 'apps/desktop/test/fixtures/test-bridge.mjs'),
        cwd: join(repository, 'apps/desktop'),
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

  async retryAfterInspectionFailure(message: string): Promise<boolean> {
    const options = {
      type: 'error' as const,
      buttons: ['Keep Hey Hey running', 'Retry'],
      defaultId: 0,
      cancelId: 0,
      message: 'Hey Hey could not check for active agent runs, so it is still running.',
      detail: message,
    };
    const parent = this.window();
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    return response === 1;
  }
  async retryAfterShutdownFailure(message: string): Promise<boolean> {
    const options = {
      type: 'error' as const,
      buttons: ['Close', 'Retry shutdown'],
      defaultId: 0,
      cancelId: 0,
      message: 'Hey Hey could not finish shutting down.',
      detail: message,
    };
    const parent = this.window();
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    return response === 1;
  }
}

/** The thin shell: shows supervisor progress, opens the workspace, and asks before quitting. */
class DesktopShell {
  private readonly target: ConnectionTarget;
  private supervisor: NativeSupervisor | undefined;
  private checkpoint: QuitCheckpoint | undefined;
  private startupWindow: BrowserWindow | undefined;
  private workspaceWindow: BrowserWindow | undefined;
  private prompt: PreparedPrompt | null = null;
  private quitComplete = false;

  constructor(target: ConnectionTarget) {
    this.target = target;
  }

  async launch(): Promise<void> {
    if (this.target.kind !== 'local-bundled') {
      throw new Error('Only the bundled local workspace is available in this release.');
    }
    this.registerIpc();
    this.showStartupWindow();
    let supervisor: NativeSupervisor;
    try {
      supervisor = new NativeSupervisor(supervisorOptions());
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
    supervisor.on('change', (state) => {
      this.startupWindow?.webContents.send(STARTUP_CHANNELS.view, startupView(state));
      if (state.kind === 'ready') {
        this.openWorkspace(state.origin, state.workspaceUrl);
      }
    });
    await supervisor.start();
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
    void this.quitCheckpoint('quit').then((outcome) => {
      if (outcome === 'stopped') {
        this.quitComplete = true;
        app.exit(0);
      }
    });
  }

  /** Clicking the Dock icon after the last window closed brings the right window back. */
  reopen(): void {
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
            'Try opening Hey Hey from the Dock again.',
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

  private showStartupWindow(): void {
    if (this.startupWindow) {
      this.startupWindow.focus();
      return;
    }
    const window = new BrowserWindow({
      width: 520,
      height: 600,
      title: 'Hey Hey',
      resizable: false,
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
      if (this.supervisor) {
        window.webContents.send(STARTUP_CHANNELS.view, startupView(this.supervisor.state));
      }
    });
    window.on('closed', () => {
      this.startupWindow = undefined;
    });
    void window.loadFile(join(here, 'startup.html'));
    this.startupWindow = window;
  }

  private openWorkspace(origin: string, url: string): void {
    if (this.workspaceWindow) {
      this.workspaceWindow.focus();
      return;
    }
    const window = new BrowserWindow({
      width: 1280,
      height: 860,
      title: 'Hey Hey',
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    this.configureWorkspaceNavigation(window, origin);
    window.on('closed', () => {
      this.workspaceWindow = undefined;
    });
    void window.loadURL(url);
    this.workspaceWindow = window;
    this.startupWindow?.close();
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

  private registerIpc(): void {
    const fromStartup = (event: Electron.IpcMainInvokeEvent) =>
      event.sender === this.startupWindow?.webContents;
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

// Chromium's own data stays in the profile, beside the workspace data it serves.
app.setPath('userData', join(profileDirectory, 'browser'));

if (!app.requestSingleInstanceLock()) {
  // A second copy only brings the running one to the front.
  app.quit();
} else {
  const desktop = new DesktopShell(LOCAL_BUNDLED);
  app.on('second-instance', () => desktop.focusExisting());
  app.on('before-quit', (event) => desktop.handleBeforeQuit(event));
  // Closing the last window leaves the app, the workspace and every run untouched; the app stays
  // in the Dock. What closing should eventually do is still an open product decision.
  app.on('window-all-closed', () => undefined);
  app.on('activate', () => desktop.reopen());
  void app.whenReady().then(() => desktop.launch());
}
