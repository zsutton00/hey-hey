import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdir, rename, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { StructuredServerLogger } from '@hey-hey/cli/local-supervisor';
import type { ChildRecord, NativeService } from './profile.ts';
import {
  ChildStopError,
  childEnvironment,
  childMarker,
  inspectChild,
  verifyChild,
} from './process-identity.ts';

/** Each service log is rotated once it passes this size, keeping one previous file. */
const LOG_LIMIT_BYTES = 5 * 1024 * 1024;
const logger = new StructuredServerLogger({}, { component: 'desktop-native' });

export interface ProcessOptions {
  cwd: string;
  env: Record<string, string>;
  onMessage?: (message: unknown) => void;
}

/** A child could not be started at all (missing binary, wrong format, no permission). */
export class ChildStartError extends Error {
  readonly code = 'CHILD_START_FAILED';
}

/** A child ended while the supervisor still needed it. */
export class ChildExitedError extends Error {
  readonly code = 'CHILD_EXITED';
  readonly exitCode: number | null;
  readonly signal: string | null;

  constructor(service: NativeService, exitCode: number | null, signal: string | null) {
    super(
      `${service} stopped unexpectedly (${signal ?? `exit code ${String(exitCode)}`}). Its log is in the profile's logs folder.`,
    );
    this.exitCode = exitCode;
    this.signal = signal;
  }
}

/** A one-shot tool (initdb, psql, pg_ctl) ended without success. */
export class ToolFailedError extends Error {
  readonly code: string;
  readonly exitCode: number | null;
  readonly signal: string | null;

  constructor(
    code: string,
    message: string,
    exitCode: number | null,
    signal: string | null,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.code = code;
    this.exitCode = exitCode;
    this.signal = signal;
  }
}

/** Keeps each service log bounded: the current file plus one rotated predecessor. */
async function openLog(path: string): Promise<number> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    if ((await stat(path)).size > LOG_LIMIT_BYTES) {
      await rename(path, `${path}.1`);
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
  }
  return openSync(path, 'a', 0o600);
}

/** Runs a one-shot tool to completion, writing its output to the service log. */
export async function runTool(
  command: string,
  args: string[],
  options: ProcessOptions & { logPath: string; input?: string; timeoutMs: number; failure: string },
): Promise<void> {
  const fd = await openLog(options.logPath);
  try {
    await new Promise<void>((resolve, reject) => {
      const notStarted = (error: unknown) =>
        new ToolFailedError(options.failure, `${command} could not be started.`, null, null, {
          cause: error,
        });
      let child: ChildProcess;
      try {
        child = spawn(command, args, {
          cwd: options.cwd,
          env: options.env,
          stdio: [options.input === undefined ? 'ignore' : 'pipe', fd, fd],
        });
      } catch (error) {
        // An unrunnable binary (wrong format, no permission) throws here instead of emitting.
        reject(notStarted(error));
        return;
      }
      const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(notStarted(error));
      });
      child.once('exit', (exitCode, signal) => {
        clearTimeout(timer);
        if (exitCode === 0) {
          resolve();
          return;
        }
        reject(
          new ToolFailedError(
            options.failure,
            `${command} failed (${signal ?? `exit code ${String(exitCode)}`}). Its output is in ${options.logPath}.`,
            exitCode,
            signal,
          ),
        );
      });
      if (options.input !== undefined) {
        child.stdin?.end(options.input);
      }
    });
  } finally {
    closeSync(fd);
  }
}

export type StopOutcome = 'stopped' | 'escalated' | 'not_running';

/** One long-running native service: started, watched, and stopped by the supervisor alone. */
export class NativeChild {
  readonly service: NativeService;
  private readonly command: string;
  private readonly args: string[];
  private readonly options: ProcessOptions;
  private readonly logPath: string;
  record: ChildRecord | undefined;
  private process: ChildProcess | undefined;
  private storageFailure: Error | undefined;
  private startFailure: Error | undefined;
  private exit: { exitCode: number | null; signal: string | null } | undefined;
  private exited: Promise<void> = Promise.resolve();
  private stopping = false;

  constructor(
    service: NativeService,
    command: string,
    args: string[],
    options: ProcessOptions,
    logPath: string,
  ) {
    this.service = service;
    this.command = command;
    this.args = args;
    this.options = options;
    this.logPath = logPath;
  }

  send(message: string): boolean {
    if (!this.process?.connected) {
      return false;
    }
    this.process.send(message, (error) => {
      if (error) {
        logger.error('local.native.child_ipc_failed', { service: this.service, error });
      }
    });
    return true;
  }

  get pid(): number | undefined {
    return this.process?.pid;
  }

  get exitStatus(): { exitCode: number | null; signal: string | null } | undefined {
    return this.exit;
  }

  get running(): boolean {
    return this.process !== undefined && this.exit === undefined && !this.startFailure;
  }

  async start(profile: string): Promise<void> {
    const marker = childMarker(profile);
    const fd = await openLog(this.logPath);
    try {
      let child: ChildProcess;
      try {
        child = spawn(this.command, this.args, {
          cwd: this.options.cwd,
          env: { ...this.options.env, ...childEnvironment(marker) },
          stdio: this.options.onMessage ? ['ignore', fd, fd, 'ipc'] : ['ignore', fd, fd],
        });
      } catch (error) {
        logger.error('local.native.child_start_failed', { service: this.service, error });
        throw new ChildStartError(`${this.service} could not be started.`, { cause: error });
      }
      if (this.options.onMessage) {
        child.on('message', (message: unknown) => {
          if (
            this.service === 'bridge' &&
            message &&
            typeof message === 'object' &&
            'kind' in message &&
            message.kind === 'storage-failed'
          ) {
            const status =
              'osStatus' in message &&
              typeof message.osStatus === 'number' &&
              Number.isInteger(message.osStatus)
                ? message.osStatus
                : undefined;
            const denied =
              status === -34018 ||
              status === -25293 ||
              ('code' in message && message.code === 'PERMISSION_DENIED');
            const locked = status === -25308;
            const code = locked
              ? 'STORAGE_LOCKED'
              : denied
                ? 'PERMISSION_DENIED'
                : 'PLATFORM_UNAVAILABLE';
            const reason = locked
              ? 'Mac credential storage is locked.'
              : denied
                ? 'macOS denied Hey Hey access to its protected credentials.'
                : 'Hey Hey could not open or use protected credential storage on this Mac.';
            this.storageFailure = Object.assign(
              new Error(status === undefined ? reason : reason + ' (OSStatus ' + status + ')'),
              { code, osStatus: status },
            );
            return;
          }
          this.options.onMessage?.(message);
        });
      }
      this.process = child;
      this.exited = new Promise((resolve) => {
        child.once('exit', (exitCode, signal) => {
          this.exit = { exitCode, signal };
          logger.info('local.native.child_exited', {
            service: this.service,
            exitCode,
            signal,
            expected: this.stopping,
          });
          resolve();
        });
        child.on('error', (error) => {
          if (child.pid !== undefined) {
            logger.error('local.native.child_process_error', { service: this.service, error });
            return;
          }
          this.startFailure = error;
          logger.error('local.native.child_start_failed', { service: this.service, error });
          resolve();
        });
      });
    } finally {
      closeSync(fd);
    }
    if (this.pid !== undefined) {
      const record = { service: this.service, pid: this.pid, marker };
      const startedAt = inspectChild(record);
      this.record = startedAt === undefined ? record : { ...record, startedAt };
    }
    logger.info('local.native.child_started', { service: this.service });
  }

  /** Throws the specific reason the service is no longer usable. */
  assertRunning(): void {
    if (this.storageFailure) {
      throw this.storageFailure;
    }
    if (this.startFailure) {
      throw new ChildStartError(`${this.service} could not be started.`, {
        cause: this.startFailure,
      });
    }
    if (this.exit) {
      throw new ChildExitedError(this.service, this.exit.exitCode, this.exit.signal);
    }
  }

  assertLive(): void {
    this.assertRunning();
    if (!this.record || !verifyChild(this.record)) {
      throw new ChildExitedError(this.service, null, null);
    }
  }

  /** Resolves once the process has ended, or false after the timeout. */
  async waitForExit(timeoutMs: number): Promise<boolean> {
    if (!this.running) {
      return true;
    }
    const timedOut = Symbol('timeout');
    const winner = await Promise.race([this.exited, delay(timeoutMs, timedOut, { ref: false })]);
    return winner !== timedOut;
  }

  /** SIGTERM, a bounded wait, then SIGKILL as a last resort. */
  async stop(timeoutMs = 15_000): Promise<StopOutcome> {
    if (!this.running || !this.process) {
      return 'not_running';
    }
    this.stopping = true;
    this.signal('SIGTERM');
    if (await this.waitForExit(timeoutMs)) {
      return 'stopped';
    }
    logger.warn('local.native.child_stopped', { service: this.service, outcome: 'escalated' });
    this.signal('SIGKILL');
    if (!(await this.waitForExit(5_000))) {
      throw new ChildStopError(this.service);
    }
    return 'escalated';
  }

  private signal(signal: NodeJS.Signals): void {
    // Node owns this child handle and clears it on exit. Persisted PIDs use OS identity checks.
    try {
      if (this.running && (!this.record?.startedAt || verifyChild(this.record))) {
        this.process?.kill(signal);
      }
    } catch (error) {
      throw new ChildStopError(this.service, { cause: error });
    }
  }

  /** Marks a stop requested by another owner (pg_ctl, or the bridge's own lifecycle). */
  expectExit(): void {
    this.stopping = true;
  }
}
