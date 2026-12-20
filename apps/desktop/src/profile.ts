import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import type { SafeStartupCause } from '@hey-hey/cli/local-supervisor';

/** The services the native supervisor runs, in start order. */
export const NATIVE_SERVICES = [
  'postgres',
  'valkey',
  'api',
  'graph-search',
  'bridge',
  'ui',
] as const;
export type NativeService = (typeof NATIVE_SERVICES)[number];

/** The last failed update, kept for diagnosis. Holds safe cause fields only. */
export interface UpdateFailureRecord {
  timestamp: string;
  release: string;
  workspaceStopped: boolean;
  cause: SafeStartupCause;
}

/** Ports that must never move: passkeys and sessions are bound to the web origin. */
export interface StablePorts {
  web: number;
  bridge: number;
}

export interface ChildRecord {
  service: NativeService;
  pid: number;
  marker?: string;
  startedAt?: string;
}

/** A saved stable port is held by another program, so the workspace address cannot open. */
export class PortInUseError extends Error {
  readonly code = 'PORT_IN_USE';
  readonly port: number;
  readonly purpose: 'web' | 'bridge';

  constructor(port: number, purpose: 'web' | 'bridge') {
    super(
      purpose === 'web'
        ? `Port ${String(port)} is in use by another program. Hey Hey's workspace address (http://localhost:${String(port)}) is kept on this port because your passkeys and sign-in belong to it. Quit the program using port ${String(port)}, then retry.`
        : `Port ${String(port)} is in use by another program. The Agent Bridge keeps this port so the workspace can find it. Quit the program using port ${String(port)}, then retry.`,
    );
    this.port = port;
    this.purpose = purpose;
  }
}

function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value < 65536;
}

function isStablePorts(value: unknown): value is StablePorts {
  return (
    typeof value === 'object' &&
    value !== null &&
    'web' in value &&
    'bridge' in value &&
    isPort(value.web) &&
    isPort(value.bridge)
  );
}

function isChildRecord(value: unknown): value is ChildRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'service' in value &&
    'pid' in value &&
    NATIVE_SERVICES.some((service) => service === value.service) &&
    typeof value.pid === 'number' &&
    Number.isInteger(value.pid) &&
    value.pid > 0 &&
    (!('marker' in value) || typeof value.marker === 'string') &&
    (!('startedAt' in value) || typeof value.startedAt === 'string')
  );
}

interface UpdatePreferences {
  includePrerelease: boolean;
}

function isUpdatePreferences(value: unknown): value is UpdatePreferences {
  return (
    typeof value === 'object' &&
    value !== null &&
    'includePrerelease' in value &&
    typeof value.includePrerelease === 'boolean'
  );
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/** A fresh loopback port chosen by the operating system. */
export async function freeLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === 'string') {
    throw new Error('The operating system did not assign a loopback port.');
  }
  return address.port;
}

/** Rejects with PortInUseError when something already listens on the port. */
export async function assertLoopbackPortFree(
  port: number,
  purpose: 'web' | 'bridge',
): Promise<void> {
  const server = createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') {
      throw new PortInUseError(port, purpose);
    }
    throw error;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/**
 * The desktop app's writable profile. Everything the app writes lives here, never in the signed
 * bundle. The installation identity, secrets, lifecycle lock and bridges come from the shared core.
 */
export class DesktopProfile {
  readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  get postgresData(): string {
    return join(this.directory, 'postgres');
  }

  get valkeyData(): string {
    return join(this.directory, 'valkey');
  }

  get apiKeys(): string {
    return join(this.directory, 'api-keys');
  }

  get logs(): string {
    return join(this.directory, 'logs');
  }

  get diagnostics(): string {
    return join(this.directory, 'diagnostics');
  }

  get runtimeConfig(): string {
    return join(this.directory, 'ui', 'runtime-config.js');
  }

  /** Chromium's own data for the app's windows. */
  get browserData(): string {
    return join(this.directory, 'browser');
  }

  log(service: NativeService): string {
    return join(this.logs, `${service}.log`);
  }

  private get portsPath(): string {
    return join(this.directory, 'ports.json');
  }

  private get childrenPath(): string {
    return join(this.directory, 'children.json');
  }

  /** The stable web and bridge ports: allocated on first launch and reused on every launch. */
  async stablePorts(): Promise<StablePorts> {
    try {
      const saved: unknown = JSON.parse(await readFile(this.portsPath, 'utf8'));
      if (!isStablePorts(saved)) {
        throw new Error(
          `${this.portsPath} is not a valid port record. Restore it from backup; your passkeys belong to the web port it held.`,
        );
      }
      return saved;
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
    }
    const web = await freeLoopbackPort();
    let bridge = await freeLoopbackPort();
    while (bridge === web) {
      bridge = await freeLoopbackPort();
    }
    const ports = { web, bridge } satisfies StablePorts;
    await this.atomicWrite(this.portsPath, ports);
    return ports;
  }

  /** Children left by an earlier run, so a crash never leaves services the next launch cannot see. */
  async readChildren(): Promise<ChildRecord[]> {
    let saved: unknown;
    try {
      saved = JSON.parse(await readFile(this.childrenPath, 'utf8'));
    } catch (error) {
      if (isMissing(error)) {
        return [];
      }
      throw error;
    }
    if (!Array.isArray(saved) || !saved.every(isChildRecord)) {
      throw new Error('The saved workspace process record is invalid.');
    }
    return saved;
  }

  async recordChildren(children: ChildRecord[]): Promise<void> {
    await this.atomicWrite(this.childrenPath, children);
  }

  async clearChildren(): Promise<void> {
    await unlink(this.childrenPath).catch((error: unknown) => {
      if (!isMissing(error)) {
        throw error;
      }
    });
  }

  async hasPlayedSplash(): Promise<boolean> {
    try {
      return (await readFile(join(this.directory, 'splash-played.json'), 'utf8')) === 'true';
    } catch (error) {
      if (isMissing(error)) {
        return false;
      }
      throw error;
    }
  }

  async recordSplashPlayed(): Promise<void> {
    await this.atomicWrite(join(this.directory, 'splash-played.json'), true);
  }

  private get updatePreferencesPath(): string {
    return join(this.directory, 'update-preferences.json');
  }

  /** Whether this install asked for pre-release updates. Off until the person turns it on. */
  async includesPrereleaseUpdates(): Promise<boolean> {
    let saved: unknown;
    try {
      saved = JSON.parse(await readFile(this.updatePreferencesPath, 'utf8'));
    } catch (error) {
      if (isMissing(error)) {
        return false;
      }
      throw error;
    }
    if (!isUpdatePreferences(saved)) {
      throw Object.assign(new Error('The saved update preferences are invalid.'), {
        code: 'UPDATE_PREFERENCES_INVALID',
      });
    }
    return saved.includePrerelease;
  }

  async setIncludesPrereleaseUpdates(includePrerelease: boolean): Promise<void> {
    await this.atomicWrite(this.updatePreferencesPath, {
      includePrerelease,
    } satisfies UpdatePreferences);
  }

  /** Replaces the previous record, so the file stays small however often updates fail. */
  async recordUpdateFailure(record: UpdateFailureRecord): Promise<void> {
    await mkdir(this.diagnostics, { recursive: true, mode: 0o700 });
    await this.atomicWrite(join(this.diagnostics, 'last-update-failure.json'), record);
  }

  private async atomicWrite(path: string, value: unknown): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = `${path}.${String(process.pid)}.tmp`;
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, path);
  }
}
