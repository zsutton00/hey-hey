import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';

import { CorruptedDataError, SerializationError, StorageFailureError } from './errors';
import { encrypt, isNodeError, readEncryptedFile, secureDelete, secureWrite } from './file-crypto';
import { toBuffer, zeroBuffer } from './utils';
import { resolvePlatformDataRoot } from '../session/paths';

const keyToFilename = (key: string, kind: 'access' | 'refresh' | 'lock'): string => {
  const safe = Buffer.from(key, 'utf8').toString('base64url');
  return kind === 'lock' ? `${safe}.lock` : `${safe}.${kind}.enc`;
};

const LOCK_RETRY_MS = 20;
const LOCK_ATTEMPTS = 250;
/** Only for a lock whose owner crashed before recording itself. */
const UNOWNED_LOCK_STALE_MS = 30_000;

/** A lock is abandoned when its recorded owner process no longer exists. */
const isAbandonedLock = async (lockPath: string): Promise<boolean> => {
  let owner: string;
  let modifiedAtMs: number;
  try {
    owner = (await fs.readFile(lockPath, 'utf8')).trim();
    modifiedAtMs = (await fs.stat(lockPath)).mtimeMs;
  } catch (error) {
    // Released between attempts: the next attempt takes it.
    if (isNodeError(error) && error.code === 'ENOENT') return false;
    throw error;
  }

  const pid = Number(owner);
  if (!Number.isInteger(pid) || pid <= 0) {
    return Date.now() - modifiedAtMs > UNOWNED_LOCK_STALE_MS;
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return isNodeError(error) && error.code === 'ESRCH';
  }
};

export class EncryptedCredentialFileStore {
  constructor(private readonly directory: string = resolvePlatformDataRoot()) {}

  async store(key: string, kind: 'access' | 'refresh', payload: string): Promise<void> {
    try {
      const dir = this.directory;
      const filePath = path.join(dir, keyToFilename(key, kind));
      const buffer = toBuffer(payload);
      const encrypted = await encrypt(buffer);
      await secureWrite(filePath, encrypted);
      zeroBuffer(buffer);
    } catch (error) {
      throw new StorageFailureError(
        'Failed to store credential in encrypted local storage.',
        error,
      );
    }
  }

  /**
   * Runs one change to a key's files while every other CLI process waits, so a check and
   * the write that depends on it cannot interleave with another sign-in, renewal or removal.
   */
  async withLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const lockPath = path.join(this.directory, keyToFilename(key, 'lock'));
    try {
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
      await this.acquireLock(lockPath);
    } catch (error) {
      if (error instanceof StorageFailureError) throw error;
      throw new StorageFailureError('Failed to lock encrypted credential storage.', error);
    }

    try {
      return await operation();
    } finally {
      await fs.rm(lockPath, { force: true });
    }
  }

  private async acquireLock(lockPath: string): Promise<void> {
    for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
      try {
        await fs.writeFile(lockPath, String(process.pid), { flag: 'wx', mode: 0o600 });
        return;
      } catch (error) {
        if (!isNodeError(error) || error.code !== 'EEXIST') throw error;
      }

      if (await isAbandonedLock(lockPath)) {
        await fs.rm(lockPath, { force: true });
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
    throw new StorageFailureError(
      `Encrypted credential storage stayed locked by another process (${lockPath}).`,
    );
  }

  /**
   * Overwrites a key's existing files in place and never creates one, so files removed
   * meanwhile stay removed. False when either file was gone before or during the write.
   */
  async overwriteExisting(
    key: string,
    payloads: { access: string; refresh: string | null },
  ): Promise<boolean> {
    const openExisting = async (kind: 'access' | 'refresh') => {
      try {
        return await fs.open(path.join(this.directory, keyToFilename(key, kind)), 'r+');
      } catch (error) {
        if (isNodeError(error) && error.code === 'ENOENT') return null;
        throw error;
      }
    };
    const overwrite = async (handle: FileHandle, payload: string): Promise<void> => {
      const buffer = toBuffer(payload);
      try {
        const encrypted = await encrypt(buffer);
        await handle.truncate(0);
        await handle.write(encrypted, 0, encrypted.length, 0);
      } finally {
        zeroBuffer(buffer);
      }
    };

    const handles: FileHandle[] = [];
    try {
      const access = await openExisting('access');
      const refresh = await openExisting('refresh');
      for (const handle of [access, refresh]) {
        if (handle) handles.push(handle);
      }
      if (!access || !refresh) return false;

      await overwrite(access, payloads.access);
      if (payloads.refresh !== null) {
        await overwrite(refresh, payloads.refresh);
      }

      // A file unlinked after it was opened took this write with it.
      const links = await Promise.all(handles.map(async (handle) => (await handle.stat()).nlink));
      if (links.some((count) => count === 0)) return false;

      if (payloads.refresh === null) {
        await secureDelete(path.join(this.directory, keyToFilename(key, 'refresh')));
      }
      return true;
    } catch (error) {
      throw new StorageFailureError(
        'Failed to update credential in encrypted local storage.',
        error,
      );
    } finally {
      await Promise.all(handles.map((handle) => handle.close()));
    }
  }

  async retrieve(key: string, kind: 'access' | 'refresh'): Promise<string | null> {
    const dir = this.directory;
    const filePath = path.join(dir, keyToFilename(key, kind));
    try {
      const decrypted = await readEncryptedFile(filePath);
      const value = decrypted.toString('utf8');
      zeroBuffer(decrypted);
      return value;
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') return null;
      if (error instanceof CorruptedDataError) throw error;
      throw new StorageFailureError(
        'Failed to retrieve credential from encrypted local storage.',
        error,
      );
    }
  }

  async deleteKind(key: string, kind: 'access' | 'refresh'): Promise<void> {
    const dir = this.directory;
    const filePath = path.join(dir, keyToFilename(key, kind));
    try {
      await secureDelete(filePath);
    } catch (error) {
      throw new StorageFailureError(
        'Failed to delete credential from encrypted local storage.',
        error,
      );
    }
  }

  /** Presence, size and modification time of a key's two files, without decrypting them. */
  async fingerprint(key: string): Promise<string> {
    const describe = async (kind: 'access' | 'refresh'): Promise<string> => {
      try {
        const stat = await fs.stat(path.join(this.directory, keyToFilename(key, kind)));
        return `${String(stat.size)}:${String(stat.mtimeMs)}`;
      } catch (error) {
        if (isNodeError(error) && error.code === 'ENOENT') return 'absent';
        throw new StorageFailureError('Failed to inspect encrypted credential storage.', error);
      }
    };
    return `${await describe('access')}|${await describe('refresh')}`;
  }

  async delete(key: string): Promise<void> {
    const dir = this.directory;
    const accessPath = path.join(dir, keyToFilename(key, 'access'));
    const refreshPath = path.join(dir, keyToFilename(key, 'refresh'));
    try {
      await secureDelete(accessPath);
      await secureDelete(refreshPath);
    } catch (error) {
      throw new StorageFailureError(
        'Failed to delete credential from encrypted local storage.',
        error,
      );
    }
  }

  async serialize<T>(value: T): Promise<string> {
    try {
      return JSON.stringify(value);
    } catch (error) {
      throw new SerializationError('Failed to serialize credential payload.', error);
    }
  }

  async parse<T>(value: string, parser: (input: unknown) => T): Promise<T> {
    try {
      return parser(JSON.parse(value));
    } catch (error) {
      throw new SerializationError('Failed to parse credential payload.', error);
    }
  }
}
