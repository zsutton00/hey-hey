import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ServerLogger } from '../../server/logger';

const execFileAsync = promisify(execFile);
const SHELL_SETUP_TIMEOUT_MS = 10_000;

const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

/** Claude runs commands only in bash or zsh, so anyone using another shell gets the default. */
const userShell = (): string => {
  const shell = process.env['SHELL'] ?? '';
  if (/\/(?:bash|zsh)$/u.test(shell) && existsSync(shell)) {
    return shell;
  }
  return process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
};

const SETUP_START = '# hey-hey-shell-setup';

/** Prints the user's functions, options and aliases as a script that recreates them. */
const readSetup = (shell: string): string =>
  path.basename(shell) === 'zsh'
    ? `[ -f "\${ZDOTDIR:-$HOME}/.zshrc" ] && source "\${ZDOTDIR:-$HOME}/.zshrc" >/dev/null 2>&1
echo; echo ${quote(SETUP_START)}
typeset -f
setopt | sed 's/^/setopt /' | grep -vE ' (interactive|login|monitor|zle|shinstdin|privileged|restricted)$'
echo 'setopt aliases'
alias -L; alias -gL; alias -sL
echo "export PATH=\${(qq)PATH}"`
    : `[ -f "$HOME/.bashrc" ] && source "$HOME/.bashrc" >/dev/null 2>&1
echo; echo ${quote(SETUP_START)}
declare -f
shopt -p | grep -v login_shell
echo 'shopt -s expand_aliases'
alias -p
printf 'export PATH=%q\\n' "$PATH"`;

/**
 * Claude normally saves the user's aliases and functions in `~/.claude`, which commands may not
 * write. They are read once here, before the agent starts, and each command loads that copy.
 */
const saveShellSetup = async (
  shell: string,
  file: string,
  logger: ServerLogger | undefined,
): Promise<void> => {
  let setup = '';
  try {
    const { stdout } = await execFileAsync(shell, ['-l', '-c', readSetup(shell)], {
      cwd: os.homedir(),
      timeout: SHELL_SETUP_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    setup = stdout.slice(Math.max(0, stdout.lastIndexOf(`\n${SETUP_START}\n`)));
  } catch (error) {
    // Commands still run, as they would for a user with no shell setup.
    logger?.warn('sandbox.claude_shell.setup_unavailable', {
      shell,
      cause: error instanceof Error ? error.message.slice(0, 500) : String(error),
    });
  }
  await fs.writeFile(file, setup, 'utf8');
};

/**
 * Writes the program Claude is told to use as its shell. It loads the user's shell setup and
 * replaces itself with the user's shell inside the sandbox. Only absolute paths are used, so no
 * setting can put another program in the way.
 */
export const writeClaudeShell = async (input: {
  sandboxArgv: readonly string[];
  controlDirectory: string;
  name: string;
  logger?: ServerLogger | undefined;
}): Promise<string> => {
  const shell = userShell();
  const folder = path.join(input.controlDirectory, input.name);
  // Claude accepts only a program called bash or zsh.
  const wrapper = path.join(folder, path.basename(shell));
  const setup = path.join(input.controlDirectory, 'shell-setup.sh');
  await fs.mkdir(folder, { recursive: true });
  if (!existsSync(setup)) {
    await saveShellSetup(shell, setup, input.logger);
  }

  const loadSetup = `. ${quote(setup)} >/dev/null 2>&1`;
  await fs.writeFile(
    wrapper,
    `#!/bin/sh
# Puts the setup before the command, which is the first plain argument after -c.
wants_command=
for argument do
  shift
  case "$wants_command:$argument" in
    :-c) wants_command=yes ;;
    yes:-*) ;;
    yes:*)
      argument=${quote(loadSetup)}"
$argument"
      wants_command=done ;;
  esac
  set -- "$@" "$argument"
done
exec ${[...input.sandboxArgv, shell].map(quote).join(' ')} "$@"
`,
    { mode: 0o755 },
  );
  return wrapper;
};
