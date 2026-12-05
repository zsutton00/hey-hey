import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { desktopPlatform, NATIVE_CHILD_MARKER, type DesktopPlatform } from './platform.ts';
import type { ChildRecord } from './profile.ts';

const platform = desktopPlatform();

export class ChildOwnershipError extends Error {
  readonly code = 'CHILD_OWNERSHIP_UNVERIFIED';

  constructor(service: string, options?: ErrorOptions) {
    super(
      `Hey Hey could not verify ownership of ${service}. Its process record was kept. Close the old workspace and retry.`,
      options,
    );
  }
}

export class ChildStopError extends Error {
  readonly code = 'CHILD_STOP_UNCONFIRMED';

  constructor(service: string, options?: ErrorOptions) {
    super(
      `Hey Hey could not confirm that ${service} stopped. The workspace is still locked. Retry shutdown.`,
      options,
    );
  }
}

function profileHash(profile: string): string {
  return createHash('sha256').update(profile).digest('hex');
}

export function childMarker(profile: string): string {
  return `${profileHash(profile)}.${randomUUID()}`;
}

export function markerBelongsToProfile(marker: string | undefined, profile: string): boolean {
  return marker?.startsWith(`${profileHash(profile)}.`) ?? false;
}

export function childEnvironment(marker: string): Record<string, string> {
  return { [NATIVE_CHILD_MARKER]: marker };
}

export function processAlive(pid: number): boolean {
  return !processAbsent(pid);
}

function processAbsent(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') {
      return true;
    }
    throw error;
  }
}

/** How a process's identity is read: the platform's lookup, replaced only in tests. */
export type IdentityReader = Pick<DesktopPlatform, 'processStart' | 'identity'>;

/** The read start time, after checking it against the record's. */
function matchingStart(record: ChildRecord, startedAt: string | undefined): string | undefined {
  if (startedAt !== undefined && record.startedAt !== undefined && record.startedAt !== startedAt) {
    throw new Error('The live process started at a different time.');
  }
  return startedAt;
}

/** A failed read is fine once the process has ended; a live one stays unconfirmed. */
function unconfirmed(record: ChildRecord, error: unknown): undefined {
  if (processAbsent(record.pid)) {
    return undefined;
  }
  throw new ChildOwnershipError(record.service, { cause: error });
}

/** True for the recorded, still-running process; false once it has ended. */
function confirmed(record: ChildRecord, startedAt: string | undefined): boolean {
  if (startedAt === undefined) {
    return false;
  }
  if (record.startedAt === undefined) {
    throw new ChildOwnershipError(record.service);
  }
  return true;
}

/**
 * The recorded child's start time, or undefined once it has ended. A live process whose identity
 * cannot be read or does not match throws ChildOwnershipError: unconfirmed is never the same process.
 */
export async function inspectChild(
  record: ChildRecord,
  reader: IdentityReader = platform,
): Promise<string | undefined> {
  try {
    return matchingStart(record, await reader.processStart(record.pid, record.marker));
  } catch (error) {
    return unconfirmed(record, error);
  }
}

export async function verifyChild(
  record: ChildRecord,
  reader: IdentityReader = platform,
): Promise<boolean> {
  return confirmed(record, await inspectChild(record, reader));
}

/**
 * Signals a running child through its own handle (`signal`), only while the recorded process is
 * confirmed to be that child, and resolves whether it ran (false once the child has ended). On the
 * Mac the check and the signal happen in one synchronous call: no other work can run between
 * them. Windows reads identity asynchronously with a time limit, and signals only after the
 * identity is confirmed; the handle cannot reach another process.
 */
export function signalVerifiedChild(
  record: ChildRecord,
  signal: () => void,
  reader: IdentityReader = platform,
): Promise<boolean> {
  const identity = reader.identity;
  if (identity.kind === 'handle') {
    return verifyChild(record, reader).then((alive) => {
      if (alive) {
        signal();
      }
      return alive;
    });
  }

  try {
    return Promise.resolve(signalNow(record, signal, identity.readNow));
  } catch (error) {
    return Promise.reject(error);
  }
}

/**
 * Ends a process known only by its recorded PID (a leftover from an earlier run, or the PostgreSQL
 * server `pg_ctl` started detached), only while it is confirmed to be the recorded process.
 * Resolves false once it has ended. Any mismatch, error or timeout throws and kills nothing.
 *
 * Windows checks and terminates the same process object in one helper call. On the Mac, which has
 * no handle-based alternative, the `ps` read, the comparison and kill(2) run in one synchronous
 * call; the only remaining window is the microseconds between the read and the signal within it.
 */
export async function killVerifiedProcess(
  record: ChildRecord,
  signal: NodeJS.Signals,
  reader: IdentityReader = platform,
): Promise<boolean> {
  const identity = reader.identity;
  if (identity.kind === 'synchronous') {
    return signalNow(record, () => process.kill(record.pid, signal), identity.readNow);
  }

  if (record.startedAt === undefined) {
    throw new ChildOwnershipError(record.service);
  }
  try {
    return await identity.terminateIfSame(record.pid, record.startedAt);
  } catch (error) {
    return unconfirmed(record, error) ?? false;
  }
}

/** Reads identity, compares it and signals without yielding to other work. */
function signalNow(
  record: ChildRecord,
  signal: () => void,
  readNow: (pid: number, marker: string | undefined) => string | undefined,
): boolean {
  let startedAt: string | undefined;
  try {
    startedAt = matchingStart(record, readNow(record.pid, record.marker));
  } catch (error) {
    startedAt = unconfirmed(record, error);
  }
  if (!confirmed(record, startedAt)) {
    return false;
  }

  signal();
  return true;
}

export async function waitForRecordedExit(
  record: ChildRecord,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  do {
    if (processAbsent(record.pid)) {
      return true;
    }
    await delay(200);
  } while (Date.now() < deadline);
  return false;
}
