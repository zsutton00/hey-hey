import { execFile } from 'node:child_process';
import path from 'node:path';

import { ChangesCommitGitError } from './changes-commit-git';
import type { UncommittedRecord } from './changes-commit-records';

const MAX_STATUS_BUFFER = 20 * 1024 * 1024;
const UNOPENED_FOLDER_WARNING = /^warning: could not open directory '(.+?)\/?': (.+)$/gmu;

export interface PendingChanges {
  /** Changed, staged and untracked paths, relative to the checkout. */
  paths: string[];
  /** Folders git could not look into, so nothing is known about their files. */
  unopenedFolders: Array<{ folder: string; cause: string }>;
}

/** What `git status` reports as pending; ignored files are not listed. */
export const readPendingChanges = (repoRoot: string): Promise<PendingChanges> =>
  new Promise((resolve, reject) => {
    execFile(
      'git',
      [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--no-renames',
        '--ignore-submodules=none',
      ],
      // The C locale keeps git's warnings in the wording matched above.
      { cwd: repoRoot, maxBuffer: MAX_STATUS_BUFFER, env: { ...process.env, LC_ALL: 'C' } },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            new ChangesCommitGitError('status', stderr.trim() || `exit code ${String(error.code)}`),
          );
          return;
        }
        resolve({
          // Each entry is two status letters, a space, then the path.
          paths: stdout
            .split('\0')
            .filter((entry) => entry !== '')
            .map((entry) => entry.slice(3)),
          unopenedFolders: [...stderr.matchAll(UNOPENED_FOLDER_WARNING)].map((match) => ({
            folder: match[1] ?? '',
            cause: match[2] ?? '',
          })),
        });
      },
    );
  });

const isInside = (file: string, folder: string): boolean =>
  file === folder || file.startsWith(folder.endsWith('/') ? folder : `${folder}/`);

/** Why a record cannot be shown to have nothing pending. */
export interface RecordBlocker {
  reason: string;
  /** True when the files are simply still pending, so the agent's own reason says more. */
  stillPending: boolean;
}

/** Null when none of the record's files has anything pending. */
export const findRecordBlocker = (
  record: UncommittedRecord,
  repoRoot: string,
  pending: PendingChanges,
): RecordBlocker | null => {
  if ('unreadable' in record) {
    return { reason: record.unreadable, stillPending: false };
  }

  let pendingFile: string | undefined;
  for (const file of record.files) {
    const relative = path.relative(repoRoot, path.resolve(repoRoot, file));
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      return { reason: `${file} is outside this checkout.`, stillPending: false };
    }

    const repoPath = relative.split(path.sep).join('/');
    const unopened = pending.unopenedFolders.find(({ folder }) => isInside(repoPath, folder));
    if (unopened) {
      return {
        reason: `Git could not open ${unopened.folder}: ${unopened.cause}`,
        stillPending: false,
      };
    }
    if (pending.paths.some((entry) => isInside(repoPath, entry))) {
      pendingFile ??= repoPath;
    }
  }

  return pendingFile === undefined
    ? null
    : { reason: `${pendingFile} still has pending changes in this checkout.`, stillPending: true };
};
