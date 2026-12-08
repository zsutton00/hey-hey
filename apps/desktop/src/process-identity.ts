import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ChildRecord } from './profile.ts';

const markerName = 'HEYHEY_NATIVE_CHILD';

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
  return { [markerName]: marker };
}

/** ps is read synchronously so the ownership check and the signal have no event-loop gap. */
function processStart(pid: number, marker: string | undefined): string | undefined {
  let identity: string;
  try {
    identity = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'state=', '-o', 'lstart='], {
      encoding: 'utf8',
      env: { LC_ALL: 'C' },
      timeout: 2_000,
    }).trim();
  } catch (error) {
    if (processAbsent(pid)) {
      return undefined;
    }
    throw error;
  }

  if (identity.startsWith('Z')) {
    return undefined;
  }

  if (!marker) {
    throw new Error('The saved record has no launch marker.');
  }

  let command: string;
  try {
    command = execFileSync('/bin/ps', ['eww', '-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      timeout: 2_000,
      maxBuffer: 1024 * 1024,
    }).trimEnd();
  } catch (error) {
    // execFileSync's error can include the captured environment.
    const code = error instanceof Error && 'code' in error ? error.code : 'PS_FAILED';
    throw new Error(`Could not read the process launch marker (${String(code)}).`);
  }
  // Read only the marker from the output. The remaining environment can contain secrets.
  const token = ` ${markerName}=${marker}`;
  const offset = command.lastIndexOf(token);
  if (offset < 0 || !/^(?:\s|$)/.test(command.slice(offset + token.length))) {
    throw new Error('The live process does not have the recorded launch marker.');
  }
  return identity.replace(/^\S+\s+/, '');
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

export function inspectChild(record: ChildRecord): string | undefined {
  try {
    const startedAt = processStart(record.pid, record.marker);
    if (
      startedAt !== undefined &&
      record.startedAt !== undefined &&
      record.startedAt !== startedAt
    ) {
      throw new Error('The live process started at a different time.');
    }
    return startedAt;
  } catch (error) {
    if (processAbsent(record.pid)) {
      return undefined;
    }
    throw new ChildOwnershipError(record.service, { cause: error });
  }
}

export function verifyChild(record: ChildRecord): boolean {
  const startedAt = inspectChild(record);
  if (startedAt === undefined) {
    return false;
  }
  if (record.startedAt === undefined) {
    throw new ChildOwnershipError(record.service);
  }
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
