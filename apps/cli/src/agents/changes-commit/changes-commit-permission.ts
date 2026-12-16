import path from 'node:path';

import type { SubagentPermissionContext, SubagentPermissionResult } from '../prompt-type-handler';
import { readStagedFileProblems } from './changes-commit-git';

export const CHANGES_COMMIT_SUBMISSION_TOOLS = ['record_commit', 'finish_commit_request'] as const;

const SUBMISSION_TOOL_PREFIX = 'mcp__heyhey-submission-tools__';
const PLATFORM_TOOL_PREFIX = 'mcp__heyhey-platform__';

/** Inspection and the two writes the commit agent needs; everything else is refused. */
const ALLOWED_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'ls-files',
  'check-ignore',
  'add',
  'restore',
  'commit',
]);

/** Options that write files or run external helpers on an otherwise read-only command. */
const GIT_WRITE_OR_EXECUTION_OPTIONS: ReadonlySet<string> = new Set([
  '--output',
  '--ext-diff',
  '--textconv',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const deny = (message: string): SubagentPermissionResult => ({ behavior: 'deny', message });

const ALLOW: SubagentPermissionResult = { behavior: 'allow' };

/** Splits one simple command into words; null for anything a shell would chain, redirect or expand. */
const tokenizeSimpleCommand = (command: string): readonly string[] | null => {
  const trimmed = command.trim();
  if (!trimmed || trimmed.includes('\n') || /[|&;<>`$\\]/u.test(trimmed)) {
    return null;
  }
  const tokens = trimmed.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/gu);
  return tokens?.map((token) => token.replace(/^(?:"(.*)"|'(.*)')$/su, '$1$2')) ?? null;
};

const isInside = (root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/** Only `restore --staged`, which unstages without touching working files. */
const decideRestore = (args: readonly string[]): SubagentPermissionResult => {
  const options = args.slice(0, args.includes('--') ? args.indexOf('--') : args.length);
  const staged = options.includes('--staged') || options.includes('-S');
  const touchesWorkTree = options.some(
    (arg) =>
      arg === '--worktree' ||
      arg === '-W' ||
      arg.startsWith('--source') ||
      arg === '-s' ||
      arg === '--overlay' ||
      arg === '--ignore-unmerged',
  );
  if (!staged || touchesWorkTree) {
    return deny(
      'Only git restore --staged -- <paths> is allowed; working files are never discarded.',
    );
  }
  return ALLOW;
};

const decideAdd = (args: readonly string[]): SubagentPermissionResult => {
  for (const arg of args) {
    if (arg === '--') {
      break;
    }
    const forces =
      arg === '--force' || (arg.startsWith('-') && !arg.startsWith('--') && arg.includes('f'));
    if (forces) {
      return deny('git add --force is refused: ignored files are never committed.');
    }
  }
  return ALLOW;
};

/**
 * A commit only records what is already staged, with messages given as `-m`
 * paragraphs. Options that stage at commit time, rewrite history, skip hooks
 * or read a message from a file are refused, so the staged check is the whole
 * truth about what the commit contains.
 */
const decideCommitOptions = (args: readonly string[]): SubagentPermissionResult => {
  let expectsMessage = false;
  for (const arg of args) {
    if (expectsMessage) {
      expectsMessage = false;
      continue;
    }
    if (arg === '-m') {
      expectsMessage = true;
      continue;
    }
    if (arg.startsWith('--message=') || arg === '-q' || arg === '--quiet') {
      continue;
    }
    return deny(
      `git commit ${arg} is not allowed. Stage files with git add, then run git commit with -m paragraphs only (no --amend, -a, pathspecs or other options).`,
    );
  }
  if (expectsMessage) {
    return deny('git commit -m needs a message.');
  }
  return ALLOW;
};

const describeProblems = (problems: Awaited<ReturnType<typeof readStagedFileProblems>>): string =>
  problems
    .map(
      ({ path: file, problem }) =>
        `${file} (${problem === 'credentials' ? 'looks like credentials' : 'ignored by the repository'})`,
    )
    .join(', ');

const decideGit = async (
  ctx: SubagentPermissionContext,
  tokens: readonly string[],
): Promise<SubagentPermissionResult> => {
  const roots = [...ctx.allowedRepoRoots];
  let index = 1;
  let repoRoot: string | null = roots.length === 1 ? (roots[0] ?? null) : null;

  if (tokens[index] === '-C') {
    const requested = tokens[index + 1];
    const resolved = requested ? path.resolve(requested) : null;
    const root = resolved ? roots.find((candidate) => isInside(candidate, resolved)) : undefined;
    if (!root) {
      return deny('git -C must target the checkout being committed.');
    }
    repoRoot = root;
    index += 2;
  }

  const subcommand = tokens[index];
  if (subcommand === 'push') {
    return deny('git push is refused: the commit agent never pushes.');
  }
  if (!subcommand || !ALLOWED_GIT_SUBCOMMANDS.has(subcommand)) {
    return deny(
      `git ${subcommand ?? ''} is not allowed. Allowed: ${[...ALLOWED_GIT_SUBCOMMANDS].join(', ')}. Options before the subcommand other than -C are refused.`.trim(),
    );
  }
  if (!repoRoot) {
    return deny('Run git with -C <checkout> so the command targets the checkout being committed.');
  }

  const args = tokens.slice(index + 1);
  const writesOrExecutes = args.some((arg) =>
    GIT_WRITE_OR_EXECUTION_OPTIONS.has(arg.split('=', 1)[0] ?? ''),
  );
  if (writesOrExecutes) {
    return deny('Git options that write files or run external diff helpers are not allowed.');
  }

  if (subcommand === 'add') {
    return decideAdd(args);
  }
  if (subcommand === 'restore') {
    return decideRestore(args);
  }
  if (subcommand !== 'commit') {
    return ALLOW;
  }

  const options = decideCommitOptions(args);
  if (options.behavior === 'deny') {
    return options;
  }
  const problems = await readStagedFileProblems(repoRoot);
  if (problems.length > 0) {
    ctx.logger.warn('local.changes_commit.permission.commit_refused', {
      runId: ctx.runId,
      repositoryRoot: repoRoot,
      problems,
    });
    return deny(
      `Commit refused: these staged files are never committed: ${describeProblems(problems)}. Unstage them with git restore --staged -- <path>, commit the rest, and list them as left uncommitted in finish_commit_request.`,
    );
  }
  return ALLOW;
};

/**
 * Permission policy for the Changes page commit agent. Reads stay inside the
 * checkout, git is limited to inspection plus add and commit, push and every
 * history-rewriting or work-discarding command are refused, and a commit is
 * refused while anything that looks like credentials or an ignored file is
 * staged.
 */
export const decideChangesCommitPermission = async (
  ctx: SubagentPermissionContext,
  platformTools: ReadonlySet<string>,
): Promise<SubagentPermissionResult> => {
  if (ctx.toolName === 'ToolSearch') {
    return ALLOW;
  }
  if (ctx.toolName.startsWith(SUBMISSION_TOOL_PREFIX)) {
    const name = ctx.toolName.slice(SUBMISSION_TOOL_PREFIX.length);
    return (CHANGES_COMMIT_SUBMISSION_TOOLS as readonly string[]).includes(name)
      ? ALLOW
      : deny('Submission tool is not available to the commit agent.');
  }
  if (ctx.toolName.startsWith(PLATFORM_TOOL_PREFIX)) {
    return platformTools.has(ctx.toolName.slice(PLATFORM_TOOL_PREFIX.length))
      ? ALLOW
      : deny('Platform tool is not available to the commit agent.');
  }
  if (ctx.toolName === 'Read') {
    if (!isRecord(ctx.input) || typeof ctx.input['file_path'] !== 'string') {
      return deny('Read requires a string file_path.');
    }
    const requested = path.resolve(ctx.input['file_path']);
    return [...ctx.allowedRepoRoots].some((root) => isInside(root, requested))
      ? ALLOW
      : deny('Read is limited to the checkout being committed.');
  }
  if (ctx.toolName === 'Bash') {
    if (!isRecord(ctx.input) || typeof ctx.input['command'] !== 'string') {
      return deny('Bash requires a string command.');
    }
    const tokens = tokenizeSimpleCommand(ctx.input['command']);
    if (tokens?.[0] !== 'git') {
      return deny(
        'Only a single git command is allowed, with no shell chaining, redirection, variables or escapes.',
      );
    }
    return decideGit(ctx, tokens);
  }
  return deny('Tool is not available to the commit agent.');
};
