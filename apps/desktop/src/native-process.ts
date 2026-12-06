import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdir, rename, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { safeStartupCause, StructuredServerLogger } from '@hey-hey/cli/local-supervisor';
import { desktopPlatform } from './platform.ts';
import type { ChildRecord, NativeService } from './profile.ts';
import {
  ChildOwnershipError,
  ChildStopError,
  childEnvironment,
  childMarker,
  inspectChild,
  killVerifiedProcess,
  processAlive,
  signalVerifiedChild,
  verifyChild,
  waitForRecordedExit,
} from './process-identity.ts';

/** Each service log is rotated once it passes this size, keeping one previous file. */
const LOG_LIMIT_BYTES = 5 * 1024 * 1024;
const logger = new StructuredServerLogger({}, { component: 'desktop-native' });
const platform = desktopPlatform();

/**
 * How a service is asked to stop by its own means, so its data is never left mid-write. Windows
 * has no POSIX signals, so every long-lived service has one; forced termination is the last resort.
 */
export type GracefulStop =
  /** Node workers: closing the private IPC channel is their stop message. */
  | { kind: 'disconnect' }
  /** graph/search: the end of its standard input, a pipe only the supervisor holds. */
  | { kind: 'close-stdin' }
  /** The service's own shutdown command, such as Valkey's SHUTDOWN through its client. */
  | { kind: 'command'; run: (timeoutMs: number) => Promise<void> };

export interface ProcessOptions {
  cwd: string;
  env: Record<string, string>;
  onMessage?: (message: unknown) => void;
  stop?: GracefulStop;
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
export async function rotateLog(path: string): Promise<void> {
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
}

async function openLog(path: string): Promise<number> {
  await rotateLog(path);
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
          // pg_ctl starts the server through cmd.exe, which inherits this hidden console.
          windowsHide: true,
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

/**
 * How long one service may take to stop. The supervisor owns these numbers; their sum over every
 * service is the shutdown budget that quit and update wait for.
 */
export interface StopDeadline {
  /** Longest the service's own stop request may run, such as a shutdown command. */
  request: number;
  /** Wait for exit after the stop request. */
  graceful: number;
  /** Wait for exit after forced termination, the last resort. */
  forced: number;
}

/** A long-running service the supervisor starts, watches and stops. */
export interface SupervisedChild {
  readonly service: NativeService;
  readonly record: ChildRecord | undefined;
  readonly pid: number | undefined;
  readonly running: boolean;
  readonly exitStatus: { exitCode: number | null; signal: string | null } | undefined;
  start(profile: string): Promise<void>;
  send(message: string): boolean;
  assertRunning(): void;
  assertLive(): Promise<void>;
  waitForExit(timeoutMs: number): Promise<boolean>;
  stop(deadline: StopDeadline): Promise<StopOutcome>;
  expectExit(): void;
}

/** What a detached server's launcher reports: the server it left running, and why it failed. */
export interface DetachedLaunch {
  pid: number | undefined;
  failure?: unknown;
}

/**
 * A server another tool starts detached from the supervisor (PostgreSQL through `pg_ctl start` on
 * Windows). The supervisor adopts it by PID and start time; its exit is found by asking the system.
 */
export class DetachedServer implements SupervisedChild {
  readonly service: NativeService;
  private readonly launcher: (environment: Record<string, string>) => Promise<DetachedLaunch>;
  record: ChildRecord | undefined;
  private ended = false;

  constructor(
    service: NativeService,
    launcher: (environment: Record<string, string>) => Promise<DetachedLaunch>,
  ) {
    this.service = service;
    this.launcher = launcher;
  }

  get pid(): number | undefined {
    return this.record?.pid;
  }

  get running(): boolean {
    if (!this.record || this.ended) {
      return false;
    }
    this.ended = !processAlive(this.record.pid);
    return !this.ended;
  }

  get exitStatus(): { exitCode: number | null; signal: string | null } | undefined {
    return this.record && !this.running ? { exitCode: null, signal: null } : undefined;
  }

  async start(profile: string): Promise<void> {
    const marker = childMarker(profile);
    const { pid, failure } = await this.launcher(childEnvironment(marker));
    if (pid !== undefined) {
      const record = { service: this.service, pid, marker };
      const startedAt = await inspectChild(record);
      if (startedAt !== undefined) {
        this.record = { ...record, startedAt };
      }
    }
    if (failure !== undefined) {
      throw failure;
    }
    if (!this.record) {
      throw new ChildExitedError(this.service, null, null);
    }
    logger.info('local.native.child_started', { service: this.service, detached: true });
  }

  send(): boolean {
    return false;
  }

  assertRunning(): void {
    if (!this.running) {
      throw new ChildExitedError(this.service, null, null);
    }
  }

  async assertLive(): Promise<void> {
    this.assertRunning();
    if (!this.record || !(await verifyChild(this.record))) {
      throw new ChildExitedError(this.service, null, null);
    }
  }

  async waitForExit(timeoutMs: number): Promise<boolean> {
    if (!this.record || !this.running) {
      return true;
    }
    return waitForRecordedExit(this.record, timeoutMs);
  }

  /**
   * Last resort only: ends the verified server process without its own shutdown. Its launcher
   * detached it, so no child handle exists; the identity check and the kill act on one process.
   */
  async stop(deadline: StopDeadline): Promise<StopOutcome> {
    const record = this.record;
    if (!record) {
      return 'not_running';
    }
    try {
      if (!(await killVerifiedProcess(record, 'SIGTERM'))) {
        return 'not_running';
      }
    } catch (error) {
      if (error instanceof ChildOwnershipError) {
        throw error;
      }
      throw new ChildStopError(this.service, { cause: error });
    }
    if (!(await this.waitForExit(deadline.forced))) {
      throw new ChildStopError(this.service);
    }
    return 'escalated';
  }

  expectExit(): void {
    // Nothing to mark: a detached server's exit is always learned by asking the system.
  }
}

/** One long-running native service: started, watched, and stopped by the supervisor alone. */
export class NativeChild implements SupervisedChild {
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
        const stop = this.options.stop?.kind;
        const stdin = stop === 'close-stdin' ? 'pipe' : 'ignore';
        const ipc = this.options.onMessage !== undefined || stop === 'disconnect';
        child = spawn(this.command, this.args, {
          cwd: this.options.cwd,
          env: { ...this.options.env, ...childEnvironment(marker) },
          stdio: ipc ? [stdin, fd, fd, 'ipc'] : [stdin, fd, fd],
          windowsHide: true,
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
            const reason = platform.credentialStorageFailure(
              locked ? 'locked' : denied ? 'denied' : 'unavailable',
            );
            this.storageFailure = Object.assign(
              new Error(status === undefined ? reason : reason + ' (OSStatus ' + status + ')'),
              { code, osStatus: status },
            );
            return;
          }
          this.options.onMessage?.(message);
        });
      }
      // Ending stdin after the service has gone fails with EPIPE; that is not the app's crash.
      child.stdin?.on('error', (error) => {
        logger.warn('local.native.child_stdin_failed', {
          service: this.service,
          cause: safeStartupCause(error),
        });
      });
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
      const startedAt = await inspectChild(record);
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

  async assertLive(): Promise<void> {
    this.assertRunning();
    if (!this.record || !(await verifyChild(this.record))) {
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

  /** The service's own stop message, a bounded wait, then forced termination as a last resort. */
  async stop(deadline: StopDeadline): Promise<StopOutcome> {
    if (!this.running || !this.process) {
      return 'not_running';
    }
    this.stopping = true;
    await this.requestStop(this.process, deadline.request);
    if (await this.waitForExit(deadline.graceful)) {
      return 'stopped';
    }
    logger.warn('local.native.child_stopped', { service: this.service, outcome: 'escalated' });
    await this.signal('SIGKILL');
    if (!(await this.waitForExit(deadline.forced))) {
      throw new ChildStopError(this.service);
    }
    return 'escalated';
  }

  /** A failed request is logged and left to the bounded wait and forced termination. */
  private async requestStop(child: ChildProcess, timeoutMs: number): Promise<void> {
    const stop = this.options.stop;
    if (stop === undefined) {
      await this.signal('SIGTERM');
      return;
    }
    try {
      if (stop.kind === 'disconnect') {
        if (!child.connected) {
          throw Object.assign(new Error('The IPC channel is already closed.'), {
            code: 'IPC_CLOSED',
          });
        }
        child.disconnect();
        return;
      }
      if (stop.kind === 'close-stdin') {
        if (!child.stdin || child.stdin.destroyed) {
          throw Object.assign(new Error('Standard input is already closed.'), {
            code: 'STDIN_CLOSED',
          });
        }
        child.stdin.end();
        return;
      }
      await stop.run(timeoutMs);
    } catch (error) {
      logger.warn('local.native.graceful_stop_failed', {
        service: this.service,
        stop: stop.kind,
        cause: safeStartupCause(error),
      });
    }
  }

  /**
   * Signals through the child's own handle, only after its identity is confirmed: on the Mac in the
   * same synchronous call as the check, on Windows after the time-limited lookup.
   */
  private async signal(signal: NodeJS.Signals): Promise<void> {
    const child = this.process;
    const record = this.record;
    if (!child || !record) {
      return;
    }
    try {
      await signalVerifiedChild(record, () => {
        if (this.running) {
          child.kill(signal);
        }
      });
    } catch (error) {
      throw new ChildStopError(this.service, { cause: error });
    }
  }

  /** Marks a stop requested by another owner (pg_ctl, or the bridge's own lifecycle). */
  expectExit(): void {
    this.stopping = true;
  }
}
