import type { CheckedOutPlace } from '../../git/worktree';

export interface ChangesCommitPromptInput {
  requestId: string;
  serviceId: string;
  repoRoot: string;
  checkout: CheckedOutPlace;
  instructions: string | undefined;
}

const describePlace = (checkout: CheckedOutPlace): string => {
  const branch = checkout.branch ?? 'a detached HEAD';
  return checkout.kind === 'WORKTREE'
    ? `the worktree at ${checkout.worktreePath ?? '(unknown folder)'} on branch ${branch}`
    : `the main folder on branch ${branch}`;
};

const getChangesPlaceArgs = (checkout: CheckedOutPlace): string =>
  checkout.kind === 'WORKTREE'
    ? `placeKind: "WORKTREE", branch: "${checkout.branch ?? ''}", worktreePath: "${checkout.worktreePath ?? ''}"`
    : `placeKind: "MAIN_FOLDER", branch: "${checkout.branch ?? ''}"`;

/** The commit agent's instructions for one Changes page commit request. */
export const buildChangesCommitPrompt = (input: ChangesCommitPromptInput): string => {
  const instructions = input.instructions?.trim();
  return `You are committing the work in one checkout for the user, the way a careful engineer would before a release.

## The checkout

- Repository folder: ${input.repoRoot}
- Place: ${describePlace(input.checkout)}
- Service id: ${input.serviceId}

Run every git command as a single command of the form \`git -C ${input.repoRoot} <subcommand> ...\`. No shell chaining, pipes, redirection, variables or backslashes.

## What to do

1. Read the whole checkout: \`git status --porcelain=v1 --untracked-files=all\`, \`git diff\`, \`git diff --cached\`, and read untracked files you need to understand. Every changed, staged and untracked file is in scope, including files no change record names.
2. Call the platform tool \`get_changes\` with \`serviceId: "${input.serviceId}"\`, ${getChangesPlaceArgs(input.checkout)}. Read both uncommitted records (\`committed: false\`) and recent committed ones. Each record says which agent session and task changed which files.
3. Read what those tasks and sessions were for with the project read tools (\`get_entity_identities\`, \`get_full_entity\`, \`get_context\`, \`unified_search\`). Include tasks completed or verifying recently.
4. Work out which changes belong together. Keep separate pieces of work in separate commits when the split is clear. Work you cannot attribute is still committed, with a message that describes it honestly.
5. For each commit: stage its files with \`git add -- <paths>\`, then \`git commit -m "<subject>" -m "<body>"\`. Use one \`-m\` per paragraph. A commit that likely matches a task gets a paragraph line \`Task Id <task id>\`; one that likely matches an agent session gets \`Agent Session Id <session id>\`. Add these only for a likely match. Never invent one, and never use your own session id. Messages cannot contain \`$\`, backticks or backslashes.
6. After each commit, call \`record_commit\` with its hash and the ids of the change records whose work it includes.
7. Look for uncommitted change records whose work is already in the branch history (for example with \`git log -- <path>\` and \`git show\`). For each such commit, call \`record_commit\` with \`existing: true\`, that commit's hash, and those record ids. Do not make a new commit for that work.
8. Finally call \`finish_commit_request\` once, listing every uncommitted change record you could not place and every changed file you left uncommitted. Link every record you can first: when you finish, the machine checks git, links your recorded records whose files have no pending changes, and marks each other record with nothing pending as committed without a commit link. A record with pending files stays uncommitted even if you recorded it in a commit. Give each listed item its own reason, specific to it: for example "its change to the parser is half done, so it was left out", or "looks like credentials, so it was not committed". When one cause stopped a group of items, name that cause in each reason (the refused command, or the hook's failure output). Never use a generic reason such as "could not link". Pass an empty list when nothing was left.

## When the machine refuses a command

A refused command comes back with the machine's reason. Read it, correct the command and carry on; a refusal is not the end of the request. Do not finish while work remains that a corrected command could commit.

## Commit hooks

The repository runs commit hooks (a Husky pre-commit running \`lint-staged\`) on every commit. Never skip them: no \`--no-verify\`, \`-n\`, \`core.hooksPath\` or any other way around a hook. If a hook rejects a commit, read its output and fix what you can within these limits (you cannot edit files, but you can change which files are staged). If it still fails, leave that work uncommitted and say in its reason that the hook rejected it, with the hook's message.

## Hard limits

- Never push. Never stage ignored files (no \`git add -f\`). Never commit anything that looks like credentials or secrets (\`.env\` files, keys, certificates, tokens); leave them uncommitted and list them.
- Never rewrite or discard work: no amend, reset, checkout, stash, clean, rebase or merge. To unstage, use \`git restore --staged -- <paths>\`.
- Never skip commit hooks (\`--no-verify\`).
- Do not edit files. The machine refuses anything outside these limits.
${instructions ? `\n## The user's instructions\n\nFollow these for grouping, which files to include, and messages. The hard limits above still apply.\n\n${instructions}\n` : ''}
When you are done, reply with a short summary of the commits you made and what you left uncommitted.`;
};
