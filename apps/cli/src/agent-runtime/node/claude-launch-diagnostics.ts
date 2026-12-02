import { spawnSync } from 'node:child_process';
import { delimiter, isAbsolute, join } from 'node:path';
import { StructuredServerLogger } from '../../server/logger';

export function logClaudeLaunch(
  operation: 'model_discovery' | 'session',
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): void {
  const level = process.env['LOG_LEVEL']?.trim().toLowerCase();
  if (level !== 'debug' && level !== 'trace') {
    return;
  }

  // Look up the command with the child's PATH and cwd. This is diagnostic only.
  const lookup = isAbsolute(command)
    ? undefined
    : spawnSync(process.platform === 'win32' ? 'where.exe' : '/usr/bin/which', [command], {
        cwd,
        env,
        encoding: 'utf8',
        timeout: 1000,
      });
  const executable = isAbsolute(command) ? command : lookup?.stdout?.trim().split(/\r?\n/)[0];
  const home = env['HOME'] || env['USERPROFILE'];
  new StructuredServerLogger().debug('local.claude.process.launch', {
    operation,
    command,
    executable: executable || null,
    lookupError: lookup?.error?.message,
    lookupExitCode: lookup?.status,
    cwd,
    home: home ?? null,
    fixedUserHome: env['CFFIXED_USER_HOME'] ?? null,
    configDirectory: env['CLAUDE_CONFIG_DIR'] || (home ? join(home, '.claude') : null),
    searchPath: env['PATH']?.split(delimiter),
    hasOAuthToken: Boolean(env['CLAUDE_CODE_OAUTH_TOKEN']),
    hasApiKey: Boolean(env['ANTHROPIC_API_KEY']),
    hasAuthToken: Boolean(env['ANTHROPIC_AUTH_TOKEN']),
  });
}
