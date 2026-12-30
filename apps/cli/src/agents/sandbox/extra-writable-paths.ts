import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface ExtraWritablePath {
  readonly path: string;
  readonly reason: string;
}

export const systemTempFolders = (): string[] =>
  process.platform === 'win32' ? [os.tmpdir()] : ['/tmp', os.tmpdir()];

/** Folders outside the Services that ordinary tools write to, listed once for every provider. */
export const toolCacheFolders = (): ExtraWritablePath[] => {
  const home = os.homedir();
  const npm = "npm's package cache and logs";
  const pnpmStore = "pnpm's package store";
  const caches = 'tool caches, including Corepack and pnpm metadata';
  const cypress = 'Cypress browser profiles and project data';

  if (process.platform === 'win32') {
    const local = process.env['LOCALAPPDATA'] ?? path.join(home, 'AppData', 'Local');
    const roaming = process.env['APPDATA'] ?? path.join(home, 'AppData', 'Roaming');
    return [
      { path: path.join(local, 'npm-cache'), reason: npm },
      { path: path.join(local, 'pnpm', 'store'), reason: pnpmStore },
      { path: path.join(local, 'pnpm-cache'), reason: caches },
      { path: path.join(home, '.cache'), reason: caches },
      { path: path.join(roaming, 'Cypress'), reason: cypress },
    ];
  }

  const mac = process.platform === 'darwin';
  const pnpmHome = mac
    ? path.join(home, 'Library', 'pnpm')
    : path.join(process.env['XDG_DATA_HOME'] ?? path.join(home, '.local', 'share'), 'pnpm');
  const applicationData = mac
    ? path.join(home, 'Library', 'Application Support')
    : (process.env['XDG_CONFIG_HOME'] ?? path.join(home, '.config'));
  return [
    { path: path.join(home, '.npm'), reason: npm },
    // Only the store: pnpm keeps globally installed programs beside it.
    { path: path.join(pnpmHome, 'store'), reason: pnpmStore },
    { path: path.join(home, '.cache'), reason: caches },
    { path: path.join(applicationData, 'Cypress'), reason: cypress },
  ];
};

const readTrimmed = async (file: string): Promise<string | null> => {
  try {
    return (await fs.readFile(file, 'utf8')).trim();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'EISDIR' || code === 'ENOTDIR') {
      return null;
    }
    throw error;
  }
};

/**
 * The Git data of the main repository that work in a linked worktree changes. The session can
 * rewrite the worktree's `.git` file, so the main repository is believed only when its own record
 * of this worktree points back here, and is found by its place on disk, never by `commondir`.
 */
export const worktreeGitPaths = async (serviceRoot: string): Promise<ExtraWritablePath[]> => {
  const pointerFile = path.join(serviceRoot, '.git');
  const pointer = await readTrimmed(pointerFile);
  const target = pointer?.startsWith('gitdir:') ? pointer.slice('gitdir:'.length).trim() : null;
  if (!target) {
    return [];
  }

  const gitDirectory = await fs
    .realpath(path.resolve(serviceRoot, target))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return null;
      }
      throw error;
    });
  if (!gitDirectory || path.basename(path.dirname(gitDirectory)) !== 'worktrees') {
    return [];
  }

  const backlink = await readTrimmed(path.join(gitDirectory, 'gitdir'));
  const backlinkFolder = backlink
    ? await fs.realpath(path.dirname(path.resolve(gitDirectory, backlink))).catch(() => null)
    : null;
  if (backlinkFolder !== serviceRoot) {
    return [];
  }

  const mainGit = path.dirname(path.dirname(gitDirectory));
  return [
    { path: path.join(mainGit, 'objects'), reason: 'commits and their files are stored here' },
    { path: path.join(mainGit, 'refs'), reason: 'branches move to new commits here' },
    { path: path.join(mainGit, 'logs'), reason: "Git's history of where branches pointed" },
    { path: gitDirectory, reason: "this worktree's own index, HEAD and commit message" },
    ...['packed-refs', 'packed-refs.lock', 'packed-refs.new'].map((name) => ({
      path: path.join(mainGit, name),
      reason: "Git's list of branches, rewritten by its cleanup and when a branch is deleted",
    })),
  ];
};
