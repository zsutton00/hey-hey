import { execFile } from 'node:child_process';
import path from 'node:path';

const MAX_GIT_BUFFER = 20 * 1024 * 1024;

/** A git command the commit runtime itself ran failed; `stderr` is git's own reason. */
export class ChangesCommitGitError extends Error {
  public constructor(
    public readonly operation: string,
    reason: string,
  ) {
    super(`git ${operation} failed: ${reason}`);
    this.name = 'ChangesCommitGitError';
  }
}

/** Runs one git command in `repoRoot`; never through a shell. */
export const runGit = (
  repoRoot: string,
  args: readonly string[],
  input?: string,
): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      [...args],
      { cwd: repoRoot, maxBuffer: MAX_GIT_BUFFER },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            new ChangesCommitGitError(
              args[0] ?? 'unknown',
              stderr.trim() || `exit code ${String(error.code)}`,
            ),
          );
          return;
        }
        resolve(stdout);
      },
    );
    if (input !== undefined) {
      child.stdin?.end(input);
    }
  });

const splitNul = (output: string): string[] => output.split('\0').filter((entry) => entry !== '');

/** The full hash of HEAD, or null on a branch with no commits yet. */
export const readHead = async (repoRoot: string): Promise<string | null> => {
  try {
    return (await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).trim();
  } catch (error) {
    if (error instanceof ChangesCommitGitError) {
      return null;
    }
    throw error;
  }
};

const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /^\.env(?:\..+)?$/u,
  /\.pem$/u,
  /\.key$/u,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\..+)?$/u,
  /\.p12$/u,
  /\.pfx$/u,
  /^credentials.*\.json$/u,
  /^\.npmrc$/u,
  /^\.netrc$/u,
  /^\.pypirc$/u,
];

const CREDENTIAL_EXCEPTIONS: ReadonlySet<string> = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
]);

/** Whether a repository path looks like it holds credentials, judged by its file name. */
export const looksLikeCredentials = (repoPath: string): boolean => {
  const name = path.posix.basename(repoPath.replaceAll('\\', '/'));
  if (CREDENTIAL_EXCEPTIONS.has(name)) {
    return false;
  }
  return CREDENTIAL_PATTERNS.some((pattern) => pattern.test(name));
};

export interface StagedFileProblem {
  path: string;
  problem: 'credentials' | 'ignored';
}

/**
 * Staged files that must never be committed: anything that looks like
 * credentials, and newly added files the repository ignores (only reachable
 * with a forced add). Tracked files that already match an ignore pattern stay
 * committable, as git itself treats them.
 */
export const readStagedFileProblems = async (repoRoot: string): Promise<StagedFileProblem[]> => {
  const staged = splitNul(
    await runGit(repoRoot, ['diff', '--cached', '--name-only', '--no-renames', '-z']),
  );
  const added = splitNul(
    await runGit(repoRoot, [
      'diff',
      '--cached',
      '--name-only',
      '--no-renames',
      '--diff-filter=A',
      '-z',
    ]),
  );

  let ignored: string[] = [];
  if (added.length > 0) {
    try {
      ignored = splitNul(
        await runGit(
          repoRoot,
          ['check-ignore', '--no-index', '-z', '--stdin'],
          `${added.join('\0')}\0`,
        ),
      );
    } catch (error) {
      // check-ignore exits 1 when no path is ignored.
      if (!(error instanceof ChangesCommitGitError)) {
        throw error;
      }
    }
  }

  const ignoredSet = new Set(ignored);
  return staged.flatMap((file): StagedFileProblem[] => {
    if (looksLikeCredentials(file)) {
      return [{ path: file, problem: 'credentials' }];
    }
    return ignoredSet.has(file) ? [{ path: file, problem: 'ignored' }] : [];
  });
};

export interface CommitFacts {
  hash: string;
  subject: string;
  files: string[];
  taskIds: string[];
  agentSessionIds: string[];
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const TASK_ID_LINE = new RegExp(`^Task Id:?\\s+(${UUID})\\s*$`, 'gimu');
const SESSION_ID_LINE = new RegExp(`^Agent Session Id:?\\s+(${UUID})\\s*$`, 'gimu');

const matchAll = (message: string, pattern: RegExp): string[] => [
  ...new Set(
    [...message.matchAll(pattern)].flatMap((match) => (match[1] ? [match[1].toLowerCase()] : [])),
  ),
];

/** Resolves `revision` to one commit and reads its subject, files and attribution lines. */
export const readCommitFacts = async (repoRoot: string, revision: string): Promise<CommitFacts> => {
  const hash = (
    await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`])
  ).trim();
  const message = await runGit(repoRoot, ['log', '-1', '--format=%B', hash]);
  const files = splitNul(
    await runGit(repoRoot, ['show', '--name-only', '--no-renames', '--format=', '-z', hash]),
  );
  return {
    hash,
    subject: message.split('\n', 1)[0]?.trim() ?? '',
    files,
    taskIds: matchAll(message, TASK_ID_LINE),
    agentSessionIds: matchAll(message, SESSION_ID_LINE),
  };
};

/** Whether `ancestor` is reachable from `descendant`. */
export const isAncestor = async (
  repoRoot: string,
  ancestor: string,
  descendant: string,
): Promise<boolean> => {
  try {
    await runGit(repoRoot, ['merge-base', '--is-ancestor', ancestor, descendant]);
    return true;
  } catch (error) {
    if (error instanceof ChangesCommitGitError) {
      return false;
    }
    throw error;
  }
};
