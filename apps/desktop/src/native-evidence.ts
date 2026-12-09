import { open } from 'node:fs/promises';
import { safeStartupCause, summarizeServiceLog } from '@hey-hey/cli/local-supervisor';
import type { SupervisedChild } from './native-process.ts';
import { NATIVE_SERVICES, type DesktopProfile } from './profile.ts';

/** Enough of each log's end to cover the summary's line window. */
const TAIL_BYTES = 256 * 1024;

async function readTail(path: string): Promise<{ text: string; cut: boolean } | undefined> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return { text: buffer.toString('utf8'), cut: size > length };
  } finally {
    await handle.close();
  }
}

/**
 * Failure evidence for the native backend: each service's exit status and a bounded, safe summary
 * of its own log. Like the container collector, it always returns records, including why
 * something could not be read, and never raw log text.
 */
export async function collectNativeEvidence(
  profile: DesktopProfile,
  children: ReadonlyMap<string, SupervisedChild>,
): Promise<Array<Record<string, unknown>>> {
  const records: Array<Record<string, unknown>> = [];
  for (const service of NATIVE_SERVICES) {
    const child = children.get(service);
    const status = {
      kind: 'local_startup_process',
      service,
      started: child !== undefined,
      running: child?.running ?? false,
      exitCode: child?.exitStatus?.exitCode ?? null,
      signal: child?.exitStatus?.signal ?? null,
    };
    try {
      const tail = await readTail(profile.log(service));
      if (tail === undefined) {
        records.push({ ...status, reasonCode: 'log_absent' });
        continue;
      }

      const summary = summarizeServiceLog(tail.text);
      records.push({
        ...status,
        ...summary,
        potentiallyTruncated: summary.potentiallyTruncated || tail.cut,
      });
    } catch (error) {
      records.push({
        ...status,
        reasonCode: 'log_unreadable',
        error: safeStartupCause(error),
        evidenceIncomplete: true,
      });
    }
  }
  records.push({ kind: 'local_startup_collection', reasonCode: 'collected' });
  return records;
}
