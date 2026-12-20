import { createHash } from 'node:crypto';
import { access, constants, mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SafeStartupCause } from '@hey-hey/cli/local-supervisor';
import type { AutoUpdater } from 'electron';
import { powerShellFailureCode, powerShellLiteral, type PowerShellRunner } from './platform.ts';
import type { QuitOutcome } from './quit-checkpoint.ts';
import {
  channelPointerUrl,
  compareReleases,
  pinnedMetadataUrl,
  pinnedReleaseFor,
  pointerBuild,
  pointerVersion,
  windowsInstallerName,
} from './release-channel.ts';

export function desktopUpdateUrl(value: string): URL {
  return channelPointerUrl(value);
}

export interface OfferedUpdate {
  version: string;
  /** Absent when the channel's feed names no build. */
  build?: number;
  /** The version-pinned metadata beside the channel pointer. */
  feed: URL;
}

/** The newer version and build a channel pointer names, or null when the installed app is current. */
export function offeredDesktopUpdate(
  channel: URL,
  current: string,
  pointer: unknown,
  currentBuild = 0,
): OfferedUpdate | null {
  const version = pointerVersion(pointer);
  const build = pointerBuild(pointer);
  if (compareReleases({ version, build }, { version: current, build: currentBuild }) <= 0) {
    return null;
  }
  const feed = pinnedMetadataUrl(channel, version);
  return build > 0 ? { version, build, feed } : { version, feed };
}

/** "1.4.0 (build 213)", so a rebuild of the running version is not shown as "1.4.0" again. */
export function offeredUpdateLabel(update: Pick<OfferedUpdate, 'version' | 'build'>): string {
  return update.build ? `${update.version} (build ${update.build})` : update.version;
}

/** What reading the pre-release channel produced: its pointer, or why it could not be read. */
export type PrereleaseRead = { channel: URL; pointer: unknown } | { error: unknown };

/**
 * The newest version and build either channel offers; the public one when both name the same version. The
 * pre-release channel is optional, so a failure there is reported and the public result stands.
 */
export function newestDesktopUpdate(
  current: string,
  release: { channel: URL; pointer: unknown },
  prerelease: PrereleaseRead | undefined,
  prereleaseUnavailable: (error: unknown) => void,
  currentBuild = 0,
): OfferedUpdate | null {
  const released = offeredDesktopUpdate(release.channel, current, release.pointer, currentBuild);
  if (!prerelease) {
    return released;
  }

  try {
    if ('error' in prerelease) {
      throw prerelease.error;
    }
    const candidate = offeredDesktopUpdate(
      prerelease.channel,
      current,
      prerelease.pointer,
      currentBuild,
    );
    const floor = released ?? { version: current, build: currentBuild };
    if (candidate && compareReleases(candidate, floor) > 0) {
      return candidate;
    }
  } catch (error) {
    prereleaseUnavailable(error);
  }
  return released;
}

function failure(code: string, message: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { code, ...extra });
}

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
  UPDATE_UNAVAILABLE: 'The update could not be downloaded from the update server.',
  UPDATE_APPROVAL_DECLINED:
    "Updating Hey Hey on this Mac needs an administrator's approval, and it was not given.",
  UPDATE_APPROVAL_TIMEOUT:
    "The update did not finish in time. Updating Hey Hey on this Mac needs an administrator's approval, so it may have been waiting for a password.",
  UPDATE_NATIVE_FAILED: 'macOS could not download or prepare the update.',
};

/** The whole message for a failed update, without internal codes. */
export function updateFailureDetail(cause: SafeStartupCause, workspaceStopped: boolean): string {
  const reason = UPDATE_FAILURE_DETAIL[cause.code] ?? 'Something went wrong during the update.';
  const sentences = [reason];
  if (workspaceStopped) {
    sentences.push('Nothing was installed. Hey Hey will reopen your workspace.');
  }
  sentences.push('To try again, choose Check for Updates from the menu.');
  return sentences.join(' ');
}

/** errAuthorizationDenied, errAuthorizationCanceled and errAuthorizationInteractionNotAllowed. */
const APPROVAL_REFUSED_STATUSES = new Set([-60005, -60006, -60007]);

/**
 * Names an error from Electron's macOS updater. Its `code` is a macOS error number, which would
 * otherwise be read as a process exit status.
 */
export function nativeUpdaterFailure(error: Error & { code?: unknown; domain?: unknown }): Error {
  const { code, domain } = error;
  if (typeof code !== 'number') {
    return failure('UPDATE_NATIVE_FAILED', 'The macOS updater failed.');
  }
  const refused =
    APPROVAL_REFUSED_STATUSES.has(code) &&
    (domain === undefined || domain === 'NSOSStatusErrorDomain');
  return failure(
    refused ? 'UPDATE_APPROVAL_DECLINED' : 'UPDATE_NATIVE_FAILED',
    'The macOS updater failed.',
    { nativeError: { domain, code } },
  );
}

/** Which location failed the write check, and the filesystem code it failed with. */
export interface WriteAccessProbe {
  location: 'app' | 'folder';
  fsCode: string;
}

/** Filesystem codes that mean the account lacks permission, as opposed to a missing path or I/O error. */
const PERMISSION_FS_CODES = new Set(['EACCES', 'EPERM', 'EROFS']);

function fsCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E[A-Z0-9]{1,20}$/u.test(code) ? code : 'UNKNOWN';
}

/**
 * Squirrel.Mac asks for an administrator when the app or the folder holding it is not writable.
 * Resolves with the first location that failed the check, or undefined when both are writable.
 */
export async function macUpdateWriteAccessProbe(
  bundle: string,
): Promise<WriteAccessProbe | undefined> {
  const locations = [
    ['app', bundle],
    ['folder', dirname(bundle)],
  ] as const;
  for (const [location, path] of locations) {
    try {
      await access(path, constants.W_OK);
    } catch (error) {
      return { location, fsCode: fsCodeOf(error) };
    }
  }
  return undefined;
}

const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The metadata Squirrel.Mac is given for one pinned release, without `currentRelease`: Squirrel
 * stops when that equals the running version, whatever the build.
 */
async function nativeUpdateFeed(
  update: OfferedUpdate,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<string> {
  const metadata = await fetchOk(fetcher, update.feed, signal, 'release metadata');
  const { url, name, pub_date } = pinnedReleaseFor(
    await metadata.response.json(),
    update.feed,
    'darwin-arm64',
    update.version,
  );
  const release = JSON.stringify({ url, name, pub_date });
  return `data:application/json,${encodeURIComponent(release)}`;
}

export function downloadDesktopUpdate(
  updater: Pick<AutoUpdater, 'once' | 'removeListener' | 'setFeedURL' | 'checkForUpdates'>,
  update: OfferedUpdate,
  {
    fetch: fetcher = fetch,
    timeoutMs = DOWNLOAD_TIMEOUT_MS,
    writeAccessProbe,
  }: {
    fetch?: typeof fetch;
    timeoutMs?: number;
    writeAccessProbe?: WriteAccessProbe | undefined;
  } = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = new AbortController();
    let settled = false;
    let nativeStarted = false;
    const cleanup = () => {
      settled = true;
      clearTimeout(timeout);
      updater.removeListener('update-downloaded', downloaded);
      updater.removeListener('update-not-available', unavailable);
      updater.removeListener('error', nativeFailed);
    };
    const failed = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const nativeFailed = (error: Error) => failed(nativeUpdaterFailure(error));
    const unavailable = () =>
      failed(failure('RELEASE_MISMATCH', 'The offered update is no longer available.'));
    const downloaded = () => {
      cleanup();
      resolve();
    };
    const timeout = setTimeout(() => {
      abort.abort();
      // The native updater reports nothing while its administrator prompt is open, so a prompt left
      // waiting and a slow download look the same here.
      const approvalLikely =
        nativeStarted &&
        writeAccessProbe !== undefined &&
        PERMISSION_FS_CODES.has(writeAccessProbe.fsCode);
      failed(
        failure(
          approvalLikely ? 'UPDATE_APPROVAL_TIMEOUT' : 'ETIMEDOUT',
          'The desktop update timed out.',
          writeAccessProbe ? { writeAccessProbe } : {},
        ),
      );
    }, timeoutMs);

    updater.once('update-downloaded', downloaded);
    updater.once('update-not-available', unavailable);
    updater.once('error', nativeFailed);
    nativeUpdateFeed(update, fetcher, abort.signal)
      .then((url) => {
        // A download that already timed out must not start the native updater afterwards.
        if (settled) {
          return;
        }
        nativeStarted = true;
        updater.setFeedURL({ url, serverType: 'default' });
        updater.checkForUpdates();
      })
      .catch(failed);
  });
}

export interface WindowsInstallerStaging {
  /** Where the verified installer is kept until it runs; replaced on every attempt. */
  directory: string;
  /** Rejects unless the installer is validly signed by the same publisher as the running app. */
  verifyPublisher(installer: string): Promise<void>;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Writes the download to a new file, hashing it as it goes. Stops before writing a byte beyond the
 * size the metadata promised. Resolves with the byte count and SHA-256.
 */
async function writeMeasured(
  body: ReadableStream<Uint8Array>,
  path: string,
  limit: number,
): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256');
  const file = await open(path, 'wx');
  const reader = body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > limit) {
        throw failure('UPDATE_SIZE_MISMATCH', 'The update is larger than its release metadata.');
      }
      hash.update(value);
      await file.write(value);
    }
  } finally {
    reader.releaseLock();
    await file.close();
  }
  return { size, sha256: hash.digest('hex') };
}

function timedOut(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

async function fetchOk(
  fetcher: typeof fetch,
  url: URL,
  signal: AbortSignal,
  what: string,
): Promise<{ response: Response; body: ReadableStream<Uint8Array> }> {
  // GitHub answers release downloads with a redirect to its file host. Integrity comes from the
  // metadata's size and SHA-256 and the signer check, so only a downgrade to HTTP is refused.
  const response = await fetcher(url, { cache: 'no-store', redirect: 'follow', signal });
  if (response.url && new URL(response.url).protocol !== 'https:') {
    throw failure('UPDATE_LOCATION_UNTRUSTED', `The ${what} was served over an insecure link.`, {
      status: response.status,
    });
  }
  const body = response.body;
  if (!response.ok || !body) {
    throw failure('UPDATE_UNAVAILABLE', `The ${what} could not be downloaded.`, {
      status: response.status,
    });
  }
  return { response, body };
}

/**
 * The Windows adapter's download step. Reads the version-pinned metadata, refuses anything but
 * the offered Windows x64 release on the channel's origin, then downloads the installer and keeps
 * it only when its size, SHA-256 and publisher all match. Resolves with the installer's path.
 */
export async function stageWindowsInstaller(
  update: OfferedUpdate,
  options: WindowsInstallerStaging,
): Promise<string> {
  const fetcher = options.fetch ?? fetch;
  const signal = AbortSignal.timeout(options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS);
  try {
    const metadata = await fetchOk(fetcher, update.feed, signal, 'release metadata');
    const target = pinnedReleaseFor(
      await metadata.response.json(),
      update.feed,
      'win32-x64',
      update.version,
    );

    await rm(options.directory, { recursive: true, force: true });
    await mkdir(options.directory, { recursive: true });
    const installer = join(options.directory, windowsInstallerName(target.version));
    const partial = `${installer}.partial`;

    const download = await fetchOk(fetcher, new URL(target.url), signal, 'installer');
    const written = await writeMeasured(download.body, partial, target.size);
    if (written.size !== target.size) {
      throw failure('UPDATE_SIZE_MISMATCH', 'The update is smaller than its release metadata.');
    }
    if (written.sha256 !== target.sha256) {
      throw failure('UPDATE_DIGEST_MISMATCH', 'The update does not match its release metadata.');
    }
    await rename(partial, installer);
    await options.verifyPublisher(installer);
    return installer;
  } catch (error) {
    await rm(options.directory, { recursive: true, force: true }).catch(() => undefined);
    if (timedOut(error)) {
      throw failure('ETIMEDOUT', 'The desktop update download timed out.');
    }
    throw error;
  }
}

/**
 * Accepts an installer only when Windows reports both its Authenticode signature and the running
 * app's as valid and from the same signer. Signing certificates are short-lived, so the publisher
 * is matched by subject rather than by a pinned thumbprint.
 */
export function windowsPublisherCheck(
  run: PowerShellRunner,
  appExecutable: string,
): (installer: string) => Promise<void> {
  return async (installer) => {
    const script = [
      `$i = Get-AuthenticodeSignature -LiteralPath ${powerShellLiteral(installer)}`,
      `$a = Get-AuthenticodeSignature -LiteralPath ${powerShellLiteral(appExecutable)}`,
      '$same = $i.SignerCertificate -and $a.SignerCertificate -and ($i.SignerCertificate.Subject -ceq $a.SignerCertificate.Subject)',
      '"$($i.Status)|$($a.Status)|$same"',
    ].join('; ');
    let output: string;
    try {
      output = (
        await run(['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], 60_000)
      ).trim();
    } catch (error) {
      throw failure('UPDATE_PUBLISHER_UNVERIFIED', 'Windows did not report the update signature.', {
        cause: powerShellFailureCode(error),
      });
    }
    const [installerStatus, appStatus, samePublisher] = output.split('|');
    if (installerStatus !== 'Valid' || appStatus !== 'Valid' || samePublisher !== 'True') {
      throw failure(
        'UPDATE_PUBLISHER_UNTRUSTED',
        'The update is not signed by the publisher of this app.',
        { installerStatus, appStatus, samePublisher },
      );
    }
  };
}

interface DesktopUpdateActions<Staged> {
  check(): Promise<OfferedUpdate | null>;
  offer(version: string): Promise<boolean>;
  checkpoint(): Promise<QuitOutcome>;
  download(update: OfferedUpdate): Promise<Staged>;
  install(staged: Staged): Promise<void> | void;
  failed(error: unknown, workspaceStopped: boolean): Promise<void> | void;
}

export class DesktopUpdate<Staged = void> {
  private readonly actions: DesktopUpdateActions<Staged>;
  private running: Promise<void> | undefined;

  constructor(actions: DesktopUpdateActions<Staged>) {
    this.actions = actions;
  }

  get inProgress(): boolean {
    return this.running !== undefined;
  }

  run(): Promise<void> {
    this.running ??= this.apply().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async apply(): Promise<void> {
    let workspaceStopped = false;
    try {
      const update = await this.actions.check();
      if (!update || !(await this.actions.offer(offeredUpdateLabel(update)))) {
        return;
      }
      if ((await this.actions.checkpoint()) !== 'stopped') {
        return;
      }

      workspaceStopped = true;
      // Nothing is downloaded or staged before consent and confirmed shutdown, and only this
      // sequence installs, so a late download event cannot start an installation.
      const staged = await this.actions.download(update);
      await this.actions.install(staged);
    } catch (error) {
      await this.actions.failed(error, workspaceStopped);
    }
  }
}
