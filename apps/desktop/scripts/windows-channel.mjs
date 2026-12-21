/**
 * Generates and publishes the Windows release channel (src/release-channel.ts).
 *
 *   node windows-channel.mjs metadata CANDIDATE_DIRECTORY CHANNEL_URL NEW_RELEASE_DIRECTORY
 *     From a signed installer and its build.json, writes the installer and its version-pinned
 *     metadata for CHANNEL_URL. The installer bytes are copied, never rebuilt, so one candidate
 *     can be described for staging and later for production.
 *
 *   node windows-channel.mjs publish RELEASE_DIRECTORY CHANNEL_DIRECTORY CHANNEL_URL
 *     Run where CHANNEL_DIRECTORY is served at CHANNEL_URL. Adds the immutable installer and
 *     metadata, confirms both are retrievable at their public URLs, then atomically advances the
 *     pointer. A retry with identical files succeeds; different bytes under a published name, or
 *     a version older than the channel serves, are refused and the pointer is left alone.
 *
 *   node windows-channel.mjs publish-github CANDIDATE_DIRECTORY OWNER/REPO
 *     Publishes the production channel on GitHub: windows-v<version> holds the release, then the
 *     windows-latest release gets the installer and pinned metadata, the fixed-name installer
 *     and, last, the pointer. Never creates a tag of the product or marks any release latest.
 *
 *   node windows-channel.mjs check-github VERSION OWNER/REPO
 *     Refuses a version that a new candidate could not be promoted as. Changes nothing.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  constants,
  createReadStream,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CHANNEL_POINTER,
  channelPointerUrl,
  compareReleaseVersions,
  isReleaseVersion,
  parseReleaseFeed,
  pinnedMetadataName,
  pointerVersion,
  releaseFeed,
  serializeFeed,
  windowsInstallerName,
} from '../src/release-channel.ts';

function refusal(code, message) {
  return Object.assign(new Error(message), { code });
}

async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function readIfPresent(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

/** Writes the metadata for a signed candidate on the given channel. Returns the release target. */
export async function writeReleaseMetadata(candidate, channelUrl, destination, now = new Date()) {
  const channel = channelPointerUrl(channelUrl);
  const build = JSON.parse(await readFile(join(candidate, 'build.json'), 'utf8'));
  if (build.platform !== 'win32-x64' || build.installer !== windowsInstallerName(build.version)) {
    throw refusal(
      'UPDATE_METADATA_INVALID',
      'build.json does not describe a Windows x64 installer.',
    );
  }
  const installer = join(candidate, build.installer);
  const sha256 = await sha256File(installer);
  if (sha256 !== build.sha256) {
    throw refusal('UPDATE_DIGEST_MISMATCH', `${build.installer} does not match build.json.`);
  }

  const target = {
    version: build.version,
    name: build.version,
    pub_date: now.toISOString(),
    url: new URL(build.installer, channel).href,
    size: (await stat(installer)).size,
    sha256,
    platform: 'win32-x64',
  };
  // Round-trip through the shared reader so nothing is written the updater would refuse.
  const feed = parseReleaseFeed(releaseFeed(target), channel);
  await mkdir(destination);
  await copyFile(installer, join(destination, build.installer));
  await writeFileSynced(join(destination, pinnedMetadataName(target.version)), serializeFeed(feed));
  return target;
}

async function writeFileSynced(path, contents, flag = 'wx') {
  const file = await open(path, flag, 0o644);
  try {
    await file.writeFile(contents);
    await file.sync();
  } finally {
    await file.close();
  }
}

/** Reads a release directory: one pinned metadata file and its installer, checked against it. */
async function readRelease(directory, channel) {
  const names = (await readdir(directory)).filter((name) => /^releases-.+\.json$/.test(name));
  if (names.length !== 1) {
    throw refusal(
      'UPDATE_METADATA_INVALID',
      'The release directory must hold one releases-<version>.json.',
    );
  }
  const metadataBytes = await readFile(join(directory, names[0]));
  const feed = parseReleaseFeed(JSON.parse(metadataBytes.toString('utf8')), channel);
  const target = feed.releases[0].updateTo;
  const installerName = windowsInstallerName(target.version);
  if (
    target.platform !== 'win32-x64' ||
    names[0] !== pinnedMetadataName(target.version) ||
    target.url !== new URL(installerName, channel).href
  ) {
    throw refusal(
      'UPDATE_METADATA_INVALID',
      'The metadata does not describe this channel’s Windows installer.',
    );
  }
  const installer = join(directory, installerName);
  if (
    (await stat(installer)).size !== target.size ||
    (await sha256File(installer)) !== target.sha256
  ) {
    throw refusal('UPDATE_DIGEST_MISMATCH', `${installerName} does not match its metadata.`);
  }
  return { target, metadataBytes, installer, installerName };
}

/**
 * Adds one immutable file. An existing file with the same digest is a retry and is kept; any other
 * existing content is a conflict. The file appears complete or not at all.
 */
async function placeImmutable(source, channelDirectory, name) {
  const destination = join(channelDirectory, name);
  const digest = await sha256File(source);
  const temporary = join(channelDirectory, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await copyFile(source, temporary, constants.COPYFILE_EXCL);
    const file = await open(temporary, 'r+');
    try {
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary, destination);
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw error;
    }
    if ((await sha256File(destination)) !== digest) {
      throw refusal('RELEASE_CONFLICT', `${name} is already published with different content.`);
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Fetches a published file and confirms the channel serves exactly the expected bytes. */
async function confirmRetrievable(fetcher, url, size, sha256, redirect = 'error') {
  const response = await fetcher(url, { cache: 'no-store', redirect });
  if (!response.ok) {
    throw refusal('RELEASE_NOT_RETRIEVABLE', `${url} returned HTTP ${response.status}.`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== size || sha256Bytes(bytes) !== sha256) {
    throw refusal('RELEASE_NOT_RETRIEVABLE', `${url} does not serve the published bytes.`);
  }
}

/**
 * GitHub can answer 404 for a few seconds after an asset upload while its download address
 * spreads, so confirm on the GitHub channel keeps checking before it gives up.
 */
async function confirmPublished(fetcher, url, size, sha256, options) {
  const attempts = options.attempts ?? 24;
  const delayMs = options.delayMs ?? 5000;
  for (let attempt = 1; ; attempt++) {
    try {
      await confirmRetrievable(fetcher, url, size, sha256, 'follow');
      return;
    } catch (error) {
      if (error.code !== 'RELEASE_NOT_RETRIEVABLE' || attempt >= attempts) {
        throw error;
      }
      await new Promise((done) => setTimeout(done, delayMs));
    }
  }
}

/**
 * Replaces the pointer unless it already serves a newer version. An exclusive SQLite transaction
 * serializes publishers of one channel and is released by the OS if a publisher dies. Everything
 * under it is synchronous, so publishers sharing a process cannot interleave either.
 */
function replacePointer(channelDirectory, version, metadataBytes) {
  const pointerPath = join(channelDirectory, CHANNEL_POINTER);
  const temporary = join(
    channelDirectory,
    `.${CHANNEL_POINTER}.${randomBytes(6).toString('hex')}.tmp`,
  );
  const lock = new DatabaseSync(join(channelDirectory, `.${CHANNEL_POINTER}.lock`), {
    timeout: 30_000,
  });
  try {
    lock.exec('BEGIN EXCLUSIVE');
    let latest;
    try {
      latest = pointerVersion(JSON.parse(readFileSync(pointerPath, 'utf8')));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
    if (latest && compareReleaseVersions(version, latest) < 0) {
      throw refusal('RELEASE_DOWNGRADE', `${latest} was published meanwhile; ${version} is older.`);
    }
    writeFileSync(temporary, metadataBytes, { flag: 'wx', mode: 0o644, flush: true });
    renameSync(temporary, pointerPath);
  } finally {
    rmSync(temporary, { force: true });
    // Closing ends the transaction and releases the lock.
    lock.close();
  }
}

/** Publishes a release and advances the pointer. Resolves with what happened to the pointer. */
export async function publishRelease(releaseDirectory, channelDirectory, channelUrl, options = {}) {
  const fetcher = options.fetch ?? fetch;
  const channel = channelPointerUrl(channelUrl);
  const { target, metadataBytes, installer, installerName } = await readRelease(
    releaseDirectory,
    channel,
  );
  const metadataName = pinnedMetadataName(target.version);
  const pointerPath = join(channelDirectory, CHANNEL_POINTER);

  const currentPointer = await readIfPresent(pointerPath);
  if (currentPointer) {
    const current = pointerVersion(JSON.parse(currentPointer.toString('utf8')));
    if (compareReleaseVersions(target.version, current) < 0) {
      throw refusal(
        'RELEASE_DOWNGRADE',
        `The channel serves ${current}; ${target.version} is older.`,
      );
    }
  }

  await placeImmutable(installer, channelDirectory, installerName);
  await placeImmutable(join(releaseDirectory, metadataName), channelDirectory, metadataName);
  await confirmRetrievable(fetcher, new URL(installerName, channel), target.size, target.sha256);
  await confirmRetrievable(
    fetcher,
    new URL(metadataName, channel),
    metadataBytes.length,
    sha256Bytes(metadataBytes),
  );

  if (currentPointer?.equals(metadataBytes)) {
    return 'unchanged';
  }
  replacePointer(channelDirectory, target.version, metadataBytes);
  await confirmRetrievable(fetcher, channel, metadataBytes.length, sha256Bytes(metadataBytes));
  return 'advanced';
}

const LATEST_TAG = 'windows-latest';
const LATEST_INSTALLER = 'HeyHey-Setup-win32-x64.exe';

function runGh(args) {
  return new Promise((done, fail) => {
    execFile('gh', args, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        fail(Object.assign(new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${stderr.trim()}`), error));
        return;
      }
      done(stdout);
    });
  });
}

/** The asset names of a release, or null when the release does not exist. */
async function releaseAssets(gh, repository, tag) {
  try {
    const out = await gh(['release', 'view', tag, '--repo', repository, '--json', 'assets', '--jq', '[.assets[].name]']);
    return JSON.parse(out);
  } catch (error) {
    if (/release not found/i.test(error.message)) {
      return null;
    }
    throw error;
  }
}

/**
 * The bytes GitHub serves publicly at a name, or undefined when there is none. Only ask for a name
 * its release lists: GitHub caches a 404 for a download address, so asking before an upload can
 * keep the new file looking missing for minutes afterwards.
 */
async function publicBytes(fetcher, url) {
  const response = await fetcher(url, { cache: 'no-store', redirect: 'follow' });
  if (response.status === 404) {
    return undefined;
  }
  if (!response.ok) {
    throw refusal('RELEASE_NOT_RETRIEVABLE', `${url} returned HTTP ${response.status}.`);
  }
  return Buffer.from(await response.arrayBuffer());
}

/** The highest version with a `windows-v<version>` release. Those releases are never replaced. */
async function versionFloor(gh, repository) {
  const out = await gh(['release', 'list', '--repo', repository, '--limit', '1000', '--json', 'tagName', '--jq', '[.[].tagName]']);
  let floor;
  for (const tag of JSON.parse(out)) {
    const version = /^windows-v(.+)$/.exec(tag)?.[1];
    if (!version) {
      continue;
    }
    try {
      if (floor === undefined || compareReleaseVersions(version, floor) > 0) {
        floor = version;
      }
    } catch {
      // A tag that is not a release version cannot raise the floor.
    }
  }
  return floor;
}

/**
 * What the channel has served: the pointer's bytes, the newest `windows-v<version>` release, and
 * the higher of the two versions, so a lost pointer cannot be mistaken for a first publish.
 */
async function channelHistory({ fetcher, gh, repository, channel, latestAssets }) {
  const bytes = latestAssets?.includes(CHANNEL_POINTER) ? await publicBytes(fetcher, channel) : undefined;
  const floor = await versionFloor(gh, repository);
  const served = bytes ? pointerVersion(JSON.parse(bytes.toString('utf8'))) : undefined;
  const highest = [served, floor].reduce((a, b) =>
    a === undefined || (b !== undefined && compareReleaseVersions(b, a) > 0) ? b : a,
  );
  return { bytes, floor, highest };
}

/**
 * Refuses a version below what the channel has served. A missing pointer under a higher floor is
 * restored from that release's pinned metadata first.
 */
async function refuseDowngrade(context, version) {
  const { fetcher, gh, repository, base, work } = context;
  const { bytes, floor, highest } = await channelHistory(context);
  if (highest === undefined || compareReleaseVersions(version, highest) >= 0) {
    return;
  }
  if (!bytes) {
    const previous = await publicBytes(fetcher, `${base}/windows-v${floor}/${pinnedMetadataName(floor)}`);
    if (previous) {
      const restored = join(work, CHANNEL_POINTER);
      await writeFile(restored, previous);
      await gh(['release', 'upload', LATEST_TAG, restored, '--repo', repository]);
    }
  }
  throw refusal('RELEASE_DOWNGRADE', `${LATEST_TAG} has served ${highest}; ${version} is older.`);
}

/**
 * Refuses a version that a new candidate could not be promoted as, before anything is built. A
 * rebuild never has the published bytes, so any published file or release of the version conflicts,
 * including one whose promotion stopped before the pointer moved. Promotion checks again.
 */
export async function requireUnusedGitHubVersion(version, repository, options = {}) {
  const fetcher = options.fetch ?? fetch;
  const gh = options.gh ?? runGh;
  if (!isReleaseVersion(version)) {
    throw refusal(
      'RELEASE_VERSION_INVALID',
      `"${version}" is not a three-part version like 1.8.0.`,
    );
  }

  const channel = `https://github.com/${repository}/releases/download/${LATEST_TAG}/${CHANNEL_POINTER}`;
  const versionTag = `windows-v${version}`;
  const versionAssets = await releaseAssets(gh, repository, versionTag);
  const latestAssets = await releaseAssets(gh, repository, LATEST_TAG);
  const { highest } = await channelHistory({ fetcher, gh, repository, channel, latestAssets });

  const versionedNames = [windowsInstallerName(version), pinnedMetadataName(version)];
  const inLatest =
    version === highest || versionedNames.some((name) => latestAssets?.includes(name));
  if (versionAssets !== null || inLatest) {
    const release = versionAssets !== null ? versionTag : LATEST_TAG;
    throw refusal(
      'RELEASE_CONFLICT',
      `Windows ${version} is already published in ${release}. Choose an unused version newer than ${highest ?? version}.`,
    );
  }
  if (highest !== undefined && compareReleaseVersions(version, highest) < 0) {
    throw refusal(
      'RELEASE_DOWNGRADE',
      `Windows ${version} is older than ${highest}, the newest published Windows version. Choose an unused version newer than ${highest}.`,
    );
  }
}

/** Replaces a live asset only when its public bytes differ: replacement deletes before it uploads. */
async function replaceLive(context, path, name) {
  const { fetcher, gh, repository, base, latestAssets } = context;
  const local = await readFile(path);
  const live = latestAssets?.includes(name)
    ? await publicBytes(fetcher, `${base}/${LATEST_TAG}/${name}`)
    : undefined;
  if (live && live.equals(local)) {
    return;
  }
  await gh(['release', 'upload', LATEST_TAG, path, '--repo', repository, '--clobber']);
}

/**
 * Publishes a signed candidate to the GitHub channel. Every versioned file is checked against what
 * is already public before anything is uploaded, files go up one at a time, and the pointer goes
 * last, so installed apps are never offered a release whose files cannot be downloaded.
 */
export async function publishGitHubRelease(candidateDirectory, repository, options = {}) {
  const fetcher = options.fetch ?? fetch;
  const gh = options.gh ?? runGh;
  const base = `https://github.com/${repository}/releases/download`;
  const channelUrl = `${base}/${LATEST_TAG}/${CHANNEL_POINTER}`;
  const channel = channelPointerUrl(channelUrl);

  const build = JSON.parse(await readFile(join(candidateDirectory, 'build.json'), 'utf8'));
  if (typeof build.revision !== 'string' || !build.revision) {
    throw refusal('UPDATE_METADATA_INVALID', 'build.json names no source revision.');
  }
  const work = await mkdtemp(join(tmpdir(), 'heyhey-windows-github-'));
  try {
    const files = join(work, 'release');
    const target = await writeReleaseMetadata(candidateDirectory, channelUrl, files);
    const { version } = target;
    const installerName = windowsInstallerName(version);
    const metadataName = pinnedMetadataName(version);
    const versionTag = `windows-v${version}`;

    const versionAssets = await releaseAssets(gh, repository, versionTag);
    const latestAssets = await releaseAssets(gh, repository, LATEST_TAG);
    const context = { fetcher, gh, repository, base, channel, work, latestAssets };
    await refuseDowngrade(context, version);

    // A retry reuses the published metadata, whose publication date is the first attempt's.
    const publishedMetadata = latestAssets?.includes(metadataName)
      ? await publicBytes(fetcher, `${base}/${LATEST_TAG}/${metadataName}`)
      : versionAssets?.includes(metadataName)
        ? await publicBytes(fetcher, `${base}/${versionTag}/${metadataName}`)
        : undefined;
    if (publishedMetadata) {
      const published = parseReleaseFeed(JSON.parse(publishedMetadata.toString('utf8')), channel)
        .releases[0].updateTo;
      if (published.size !== target.size || published.sha256 !== target.sha256) {
        throw refusal('RELEASE_CONFLICT', `${metadataName} is already published for different bytes.`);
      }
      await writeFile(join(files, metadataName), publishedMetadata);
    }

    const installerPath = join(files, installerName);
    const metadataPath = join(files, metadataName);
    const genericPath = join(files, LATEST_INSTALLER);
    await copyFile(installerPath, genericPath);

    // Different bytes under a published name stop everything, before the first upload.
    const versioned = [
      [installerPath, installerName],
      [metadataPath, metadataName],
    ];
    for (const [path, name] of versioned) {
      const local = sha256Bytes(await readFile(path));
      for (const [tag, assets] of [[versionTag, versionAssets], [LATEST_TAG, latestAssets]]) {
        if (assets?.includes(name)) {
          const bytes = await publicBytes(fetcher, `${base}/${tag}/${name}`);
          if (!bytes) {
            throw refusal('RELEASE_NOT_RETRIEVABLE', `${name} is listed in ${tag} but its download returned 404; try again shortly.`);
          }
          if (sha256Bytes(bytes) !== local) {
            throw refusal('RELEASE_CONFLICT', `${name} in ${tag} is already published with different content.`);
          }
        }
      }
    }

    const notes = `Windows x64 build of commit ${build.revision}.`;
    if (versionAssets === null) {
      await gh(['release', 'create', versionTag, '--repo', repository, '--target', build.revision, '--latest=false', '--title', `Hey Hey for Windows ${version}`, '--notes', notes, installerPath, metadataPath]);
    } else {
      for (const [path, name] of versioned) {
        if (!versionAssets.includes(name)) {
          await gh(['release', 'upload', versionTag, path, '--repo', repository]);
        }
      }
    }

    if (latestAssets === null) {
      await gh(['release', 'create', LATEST_TAG, '--repo', repository, '--target', build.revision, '--latest=false', '--title', 'Hey Hey for Windows (current)', '--notes', 'Download and update files for the current Windows app.']);
    }
    for (const [path, name] of versioned) {
      if (!latestAssets?.includes(name)) {
        await gh(['release', 'upload', LATEST_TAG, path, '--repo', repository]);
      }
    }
    await confirmPublished(fetcher, new URL(installerName, channel), target.size, target.sha256, options);
    const metadataBytes = await readFile(metadataPath);
    await confirmPublished(fetcher, new URL(metadataName, channel), metadataBytes.length, sha256Bytes(metadataBytes), options);

    // The fixed-name installer is the website's download; it always holds the newest release.
    await replaceLive(context, genericPath, LATEST_INSTALLER);
    await confirmPublished(fetcher, new URL(LATEST_INSTALLER, channel), target.size, target.sha256, options);

    await refuseDowngrade(context, version);
    const pointerPath = join(work, CHANNEL_POINTER);
    await copyFile(metadataPath, pointerPath);
    await replaceLive(context, pointerPath, CHANNEL_POINTER);
    await confirmPublished(fetcher, channel, metadataBytes.length, sha256Bytes(metadataBytes), options);
    return version;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function main([command, ...args]) {
  if (command === 'metadata' && args.length === 3) {
    const target = await writeReleaseMetadata(resolve(args[0]), args[1], resolve(args[2]));
    console.log(
      `Wrote ${pinnedMetadataName(target.version)} for ${target.url} (SHA-256 ${target.sha256}).`,
    );
    return;
  }
  if (command === 'publish' && args.length === 3) {
    const outcome = await publishRelease(resolve(args[0]), resolve(args[1]), args[2]);
    console.log(`Channel ${args[2]}: pointer ${outcome}.`);
    return;
  }
  if (command === 'publish-github' && args.length === 2 && /^[\w.-]+\/[\w.-]+$/.test(args[1])) {
    const version = await publishGitHubRelease(resolve(args[0]), args[1]);
    console.log(`${LATEST_TAG} now serves ${version}.`);
    return;
  }
  if (command === 'check-github' && args.length === 2 && /^[\w.-]+\/[\w.-]+$/.test(args[1])) {
    await requireUnusedGitHubVersion(args[0], args[1]);
    console.log(`Windows ${args[0]} is unused and newer than every published Windows release.`);
    return;
  }
  throw new Error(
    [
      'Usage:',
      `  node ${basename(import.meta.filename)} metadata CANDIDATE_DIRECTORY CHANNEL_URL NEW_RELEASE_DIRECTORY`,
      `  node ${basename(import.meta.filename)} publish RELEASE_DIRECTORY CHANNEL_DIRECTORY CHANNEL_URL`,
      `  node ${basename(import.meta.filename)} publish-github CANDIDATE_DIRECTORY OWNER/REPO`,
      `  node ${basename(import.meta.filename)} check-github VERSION OWNER/REPO`,
    ].join('\n'),
  );
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.code ? `${error.code}: ${error.message}` : error.message);
    process.exitCode = 1;
  });
}
