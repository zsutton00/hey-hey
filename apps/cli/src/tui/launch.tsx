import { join } from 'node:path';
/**
 * Interactive launch: the default `heyhey` in a terminal. Terminal ownership
 * is taken before the server starts so startup output reaches Debug, then the
 * existing foreground server command runs with the menu as its presentation.
 * Shutdown stays with that command; this module only presents and restores.
 */

import open from 'open';
import { pairMachine, resolvePairDependencies } from '../commands/pair';
import { resolvePairingUrl, resolvePairingWebOrigin } from '../commands/pairing-web-url';
import {
  ServerCommand,
  type ServerCommandOptions,
  type ServerCommandPresentation,
} from '../commands/server';
import { DiagnosticFeed } from '../server/diagnostic-feed';
import { createSaveFilePicker } from '../server/directory-picker';
import type { LocalAgentServerRuntime } from '../server/local-agent-server-runtime';
import { StructuredServerLogger, type ServerLogger } from '../server/logger';
import type { PlatformUnavailableStartupError } from '../server/startup-readiness';
import { resolveActiveProfile, resolveEnvironmentHost } from '../session/paths';
import { unsupportedNodeWarning } from '../shared/node-requirement';
import { MachineOptionsStore } from '../options/machine-options-store';
import { SharedBrowserSource } from './browser-source';
import { fork, spawnSync } from 'node:child_process';
import { isatty } from 'node:tty';
import type { RendererEvent } from './renderer';
import { readJevApiKey } from '../jev/client';
import { OptionsSource } from './options-source';
import { PresentationOwner } from './presentation-owner';
import type { RuntimeTarget } from './presentation-state';

import { installTerminalCapture } from './terminal-capture';

export const shouldUseColor = (env: NodeJS.ProcessEnv = process.env): boolean => {
  if (typeof env['NO_COLOR'] === 'string') return false;
  if (env['FORCE_COLOR'] === '0') return false;
  return env['TERM'] !== 'dumb';
};

/** Adapts the presentation owner to the server command's presentation seam. */
export class InteractiveServerPresentation implements ServerCommandPresentation {
  public constructor(
    private readonly owner: PresentationOwner,
    private readonly startupLogger: ServerLogger,
    private readonly terminationSignal: Promise<void>,
    private readonly machineOptions = new MachineOptionsStore(),
  ) {}

  public recoverPairing(): Promise<boolean> {
    const dependencies = resolvePairDependencies({
      logger: this.startupLogger.child({ component: 'pair-command' }),
      log: (message) => this.startupLogger.info('pair.progress', { message }),
      logError: (message) => this.startupLogger.warn('pair.progress', { message }),
    });
    return this.owner.recoverPairing((ports) => pairMachine(dependencies, ports));
  }

  public async presentPlatformUnavailable(error: PlatformUnavailableStartupError): Promise<void> {
    this.owner.presentStartupFailure(error.scenario.heading, error.scenario.body);
    await this.waitForExit();
  }

  public async presentStartupFailure(message: string): Promise<void> {
    this.owner.presentStartupFailure('Hey Hey could not start', message);
    await this.waitForExit();
  }

  public serverStarted(server: LocalAgentServerRuntime): void {
    this.owner.attach({
      ...server.presentationSources,
      sharedBrowser: new SharedBrowserSource(
        server.projectBrowsers,
        server.presentationSources.readProjectName,
        (event, details) => this.startupLogger.warn(event, details),
      ),
      options: new OptionsSource(
        this.machineOptions,
        readJevApiKey(process.env) !== undefined,
        (event, details) => this.startupLogger.warn(event, details),
      ),
    });
  }

  /** The user's quit (confirmed when work is active) or SIGTERM, whichever comes first. */
  public waitForExit(): Promise<void> {
    return Promise.race([this.owner.exitRequested, this.terminationSignal]);
  }
}

interface MountedPresentation {
  unmount(): void;
}

const mount = (
  owner: PresentationOwner,
  onFailure: (error: Error) => void,
): MountedPresentation => {
  // A killed child cannot run Ink's raw-mode cleanup. Capture the original
  // terminal flags before handing stdin to it.
  const savedTerminal =
    process.platform !== 'win32' && isatty(0)
      ? spawnSync('stty', ['-g'], { stdio: [0, 'pipe', 'ignore'], encoding: 'utf8' })
      : undefined;
  const terminalFlags = savedTerminal?.status === 0 ? savedTerminal.stdout.trim() : undefined;
  const child = fork(process.argv[1] ?? __filename, ['--terminal-renderer'], {
    serialization: 'advanced',
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  });
  let inFlight = true;
  let pending = true;
  let closed = false;
  const fail = (error: Error): void => {
    if (!closed) {
      closed = true;
      onFailure(error);
    }
  };
  const publish = (): void => {
    if (closed) {
      return;
    }
    if (inFlight) {
      pending = true;
      return;
    }
    pending = false;
    inFlight = true;
    child.send(owner.getSnapshot(), (error) => {
      if (error) {
        fail(error);
      }
    });
  };
  child.on('error', fail);
  child.on('exit', (code, signal) => {
    if (!closed && terminalFlags) {
      const restoration = spawnSync('stty', [terminalFlags], { stdio: [0, 'ignore', 'ignore'] });
      if (restoration.status !== 0) {
        fail(
          new Error(
            `renderer exited (${signal ?? String(code)}), terminal restoration failed (${restoration.error?.message ?? String(restoration.status)})`,
          ),
        );
        return;
      }
    }
    fail(new Error(`renderer exited (${signal ?? String(code)})`));
  });
  child.on('message', (event: RendererEvent) => {
    if (closed) {
      return;
    }
    if (event.kind === 'command') {
      owner.dispatch(event.command);
      return;
    }
    if (event.kind === 'failure') {
      fail(new Error(event.message));
      return;
    }
    inFlight = false;
    if (pending) {
      publish();
    }
  });
  const unsubscribe = owner.subscribe(publish);
  return {
    unmount() {
      closed = true;
      unsubscribe();
      if (child.connected) {
        child.disconnect();
      }
    },
  };
};

/** Read from the same values that choose the data folder, so the label always matches it. */
const resolveRuntimeTarget = (): RuntimeTarget => ({
  profile: resolveActiveProfile(),
  environment: resolveEnvironmentHost(),
});

export const runInteractiveServer = async (options: ServerCommandOptions): Promise<boolean> => {
  const diagnosticFeed = new DiagnosticFeed();
  const capture = installTerminalCapture(diagnosticFeed);
  // Startup logs before the server's own logger exists go to the same feed.
  const startupLogger = new StructuredServerLogger({
    sink: diagnosticFeed,
    writeLine: () => undefined,
  }).child({ component: 'terminal' });

  // The menu redraws over earlier output, so the startup warning is repeated inside it.
  const nodeWarning = unsupportedNodeWarning();
  const owner = new PresentationOwner({
    ...(nodeWarning ? { nodeWarning } : {}),
    diagnostics: diagnosticFeed,
    webOrigin: resolvePairingWebOrigin(),
    ...(options.localApplicationNavigation
      ? { localApplication: options.localApplicationNavigation }
      : {}),
    target: resolveRuntimeTarget(),
    pairingUrl: (userCode, route) => resolvePairingUrl(userCode, process.env, route),
    openUrl: async (url) => {
      await open(url);
    },
    chooseSaveFile: createSaveFilePicker(),
    report: (event, details) => startupLogger.warn(event, details),
    color: shouldUseColor(),
    viewport: { columns: process.stdout.columns, rows: process.stdout.rows },
  });

  let resolveTermination!: () => void;
  const terminationSignal = new Promise<void>((resolve) => {
    resolveTermination = resolve;
  });
  const onSigint = (): void => owner.interrupt();
  const onSigterm = (): void => resolveTermination();
  const onResize = (): void =>
    owner.resize({ columns: process.stdout.columns, rows: process.stdout.rows });
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  process.stdout.on('resize', onResize);

  let mounted: MountedPresentation | null = null;
  let restored = false;
  const restoreTerminal = (): void => {
    if (restored) return;
    restored = true;
    mounted?.unmount();
    capture.restore();
  };

  try {
    mounted = mount(owner, (error) => {
      startupLogger.error('terminal.render_failed', { error });
      owner.detachInteractive();
      // Unmount after React finishes the failed commit; Runs and the server keep going.
      setImmediate(() => {
        restoreTerminal();
        if (process.stdout.isTTY) {
          process.stdout.write('\x1b[?25h');
        }
        process.stderr.write(
          `The Hey Hey terminal view stopped after an error (${error.message}). ` +
            'Hey Hey is still running; press Ctrl+C to stop it.\n',
        );
      });
    });
    return await new ServerCommand(
      console,
      new InteractiveServerPresentation(
        owner,
        startupLogger,
        terminationSignal,
        options.state?.directory
          ? new MachineOptionsStore({ filePath: join(options.state.directory, 'options.json') })
          : undefined,
      ),
    ).run({
      ...options,
      terminal: { diagnosticFeed, writeLogLine: () => undefined },
    });
  } finally {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    process.stdout.off('resize', onResize);
    owner.dispose();
    restoreTerminal();
  }
};
