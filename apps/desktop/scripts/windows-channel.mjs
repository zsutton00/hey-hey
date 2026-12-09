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
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  constants,
  createReadStream,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { copyFile, link, mkdir, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CHANNEL_POINTER,
  channelPointerUrl,
  compareReleaseVersions,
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
async function confirmRetrievable(fetcher, url, size, sha256) {
  const response = await fetcher(url, { cache: 'no-store', redirect: 'error' });
  if (!response.ok) {
    throw refusal('RELEASE_NOT_RETRIEVABLE', `${url} returned HTTP ${response.status}.`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== size || sha256Bytes(bytes) !== sha256) {
    throw refusal('RELEASE_NOT_RETRIEVABLE', `${url} does not serve the published bytes.`);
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
  throw new Error(
    [
      'Usage:',
      `  node ${basename(import.meta.filename)} metadata CANDIDATE_DIRECTORY CHANNEL_URL NEW_RELEASE_DIRECTORY`,
      `  node ${basename(import.meta.filename)} publish RELEASE_DIRECTORY CHANNEL_DIRECTORY CHANNEL_URL`,
    ].join('\n'),
  );
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.code ? `${error.code}: ${error.message}` : error.message);
    process.exitCode = 1;
  });
}
