/**
 * The desktop release channel contract, shared by the in-app updater, the channel publisher and
 * anything that offers a download from the channel.
 *
 * A channel is an HTTPS directory. Its pointer, `releases.json`, names the current version. Beside
 * it, `releases-<version>.json` pins that release: its platform, version, immutable installer or
 * archive URL, byte size and SHA-256. Both files have the shape the Mac updater already reads:
 *
 *   { "currentRelease": "1.2.3",
 *     "releases": [{ "version": "1.2.3",
 *                    "updateTo": { "version", "name", "pub_date", "url", "size", "sha256",
 *                                  "platform" } }] }
 *
 * Windows metadata always carries `platform: "win32-x64"`. Mac feeds published before the field
 * existed carry none and are read as `darwin-arm64`. Release files never change once published;
 * only the pointer advances, and never to an older version.
 */

export type ReleasePlatform = 'darwin-arm64' | 'win32-x64';

export const CHANNEL_POINTER = 'releases.json';

export interface ReleaseTarget {
  version: string;
  /** Distinguishes rebuilds of one version; only increases. Absent means build 0. */
  build?: number;
  name: string;
  pub_date: string;
  url: string;
  size: number;
  sha256: string;
  platform?: ReleasePlatform;
}

/** A version and the build of it. A missing build is build 0. */
export interface ReleaseIdentity {
  version: string;
  build?: number;
}

export interface ReleaseFeed {
  currentRelease: string;
  releases: [{ version: string; updateTo: ReleaseTarget }];
}

/** Why a channel document was refused. Each code is safe to log and to show. */
export type ChannelErrorCode =
  | 'UPDATE_METADATA_INVALID'
  | 'UPDATE_PLATFORM_MISMATCH'
  | 'UPDATE_LOCATION_UNTRUSTED'
  | 'RELEASE_MISMATCH';

export class ChannelError extends Error {
  readonly code: ChannelErrorCode;

  constructor(code: ChannelErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const VERSION = /^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export function isReleaseVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION.test(value);
}

/** Negative when `a` is older than `b`, zero when equal, positive when newer. */
export function compareReleaseVersions(a: string, b: string): number {
  if (!isReleaseVersion(a) || !isReleaseVersion(b)) {
    throw new ChannelError(
      'UPDATE_METADATA_INVALID',
      'Expected a desktop release version with three numeric components.',
    );
  }
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  const difference = left.findIndex((part, i) => part !== right[i]);
  return difference === -1 ? 0 : left[difference]! - right[difference]!;
}

/** Negative when `a` is older than `b`: by version first, then by build. */
export function compareReleases(a: ReleaseIdentity, b: ReleaseIdentity): number {
  return compareReleaseVersions(a.version, b.version) || (a.build ?? 0) - (b.build ?? 0);
}

/** A public HTTPS URL with nothing that could carry credentials or vary the resource. */
export function publicHttpsUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new ChannelError('UPDATE_LOCATION_UNTRUSTED', 'Expected a public HTTPS URL.');
  }
  return url;
}

export function channelPointerUrl(value: string): URL {
  const url = publicHttpsUrl(value);
  if (!url.pathname.endsWith(`/${CHANNEL_POINTER}`)) {
    throw new ChannelError(
      'UPDATE_LOCATION_UNTRUSTED',
      `The desktop update channel URL must end in ${CHANNEL_POINTER}.`,
    );
  }
  return url;
}

export function pinnedMetadataName(version: string): string {
  return `releases-${version}.json`;
}

export function pinnedMetadataUrl(channel: URL, version: string): URL {
  return new URL(pinnedMetadataName(version), channel);
}

export function windowsInstallerName(version: string): string {
  return `HeyHey-Setup-${version}-win32-x64.exe`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(detail: string): ChannelError {
  return new ChannelError('UPDATE_METADATA_INVALID', `The release metadata ${detail}.`);
}

/** The version a channel pointer names. Other fields are left to the pinned metadata. */
export function pointerVersion(document: unknown): string {
  if (!isRecord(document) || !isReleaseVersion(document['currentRelease'])) {
    throw invalid('is missing its release version');
  }
  return document['currentRelease'];
}

/** The build a channel pointer names; 0 when its feed predates builds. */
export function pointerBuild(document: unknown): number {
  const releases = isRecord(document) ? document['releases'] : undefined;
  const release = Array.isArray(releases) && isRecord(releases[0]) ? releases[0] : undefined;
  const updateTo = release?.['updateTo'];
  const build = isRecord(updateTo) ? updateTo['build'] : undefined;
  if (build === undefined) {
    return 0;
  }
  if (!isBuild(build)) {
    throw invalid('has an invalid build number');
  }
  return build;
}

function isBuild(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * Reads a feed document and its single release. A Mac feed without a platform is a Mac release;
 * any other platform must be stated. The release's file must be HTTPS in the same directory as the
 * channel pointer: the same origin and path, which for GitHub is the same release.
 */
export function parseReleaseFeed(document: unknown, channel: URL): ReleaseFeed {
  const currentRelease = pointerVersion(document);
  const releases = isRecord(document) ? document['releases'] : undefined;
  if (!Array.isArray(releases) || releases.length !== 1 || !isRecord(releases[0])) {
    throw invalid('must list exactly one release');
  }
  const [release] = releases;
  const updateTo = release['updateTo'];
  if (release['version'] !== currentRelease || !isRecord(updateTo)) {
    throw invalid('lists a different release than it names');
  }

  const { version, build, name, pub_date, url, size, sha256, platform } = updateTo;
  if (version !== currentRelease || typeof name !== 'string' || typeof pub_date !== 'string') {
    throw invalid('lists a different release than it names');
  }
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) {
    throw invalid('has no valid byte size');
  }
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) {
    throw invalid('has no valid SHA-256');
  }
  if (build !== undefined && !isBuild(build)) {
    throw invalid('has an invalid build number');
  }
  if (platform !== undefined && platform !== 'darwin-arm64' && platform !== 'win32-x64') {
    throw invalid('names an unknown platform');
  }
  if (typeof url !== 'string') {
    throw invalid('has no download location');
  }
  const location = publicHttpsUrl(url);
  if (new URL('.', location).href !== new URL('.', channel).href) {
    throw new ChannelError(
      'UPDATE_LOCATION_UNTRUSTED',
      'The release file is not in the update channel’s own location.',
    );
  }

  const target: ReleaseTarget = { version, name, pub_date, url: location.href, size, sha256 };
  if (build !== undefined) {
    target.build = build;
  }
  if (platform !== undefined) {
    target.platform = platform;
  }
  return { currentRelease, releases: [{ version, updateTo: target }] };
}

export function releasePlatform(feed: ReleaseFeed): ReleasePlatform {
  return feed.releases[0].updateTo.platform ?? 'darwin-arm64';
}

/** The pinned release for this platform at exactly the offered version, or why it is refused. */
export function pinnedReleaseFor(
  document: unknown,
  channel: URL,
  platform: ReleasePlatform,
  offeredVersion: string,
): ReleaseTarget {
  const feed = parseReleaseFeed(document, channel);
  if (feed.currentRelease !== offeredVersion) {
    throw new ChannelError('RELEASE_MISMATCH', 'The offered update is no longer available.');
  }
  // A feed without a platform is an older Mac feed, so Windows only ever accepts an explicit one.
  if (releasePlatform(feed) !== platform) {
    throw new ChannelError('UPDATE_PLATFORM_MISMATCH', 'The update is for another platform.');
  }
  return feed.releases[0].updateTo;
}

/** A feed for one release, the same document for the pointer and the pinned metadata. */
export function releaseFeed(target: ReleaseTarget): ReleaseFeed {
  return {
    currentRelease: target.version,
    releases: [{ version: target.version, updateTo: target }],
  };
}

export function serializeFeed(feed: ReleaseFeed): string {
  return `${JSON.stringify(feed, null, 2)}\n`;
}
