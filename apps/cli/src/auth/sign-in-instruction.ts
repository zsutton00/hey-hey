import { HOSTED_PLATFORM_ENVIRONMENTS } from '@hey-hey/contracts/platform-environments';

/** The profile and platform API host a CLI targets; null is the default. */
export interface SignInTarget {
  readonly profile: string | null;
  readonly environment: string | null;
}

const loginCommand = ({ profile, environment }: SignInTarget): string => {
  const command = ['heyhey login'];
  let prefix = '';
  if (environment !== null) {
    const hosted = Object.entries(HOSTED_PLATFORM_ENVIRONMENTS).find(
      ([, candidate]) => candidate.host === environment,
    );
    const localPort = /^localhost:(\d+)$/u.exec(environment)?.[1];
    if (hosted) {
      command.push(`--${hosted[0]}`);
    } else if (localPort) {
      command.push('--local', ...(localPort === '3000' ? [] : ['--api-port', localPort]));
    } else {
      const scheme = /\.localhost(:\d+)?$|^127\.0\.0\.1(:\d+)?$/u.test(environment)
        ? 'http'
        : 'https';
      prefix = `HEYHEY_API_URL=${scheme}://${environment} `;
    }
  }
  if (profile !== null) command.push(`--profile ${profile}`);
  return `${prefix}${command.join(' ')}`;
};

/** How to sign in again with the same profile and environment. */
export const signInInstruction = (target: SignInTarget): string =>
  `Run \`${loginCommand(target)}\` in another terminal to sign in again.`;

/** The local application writes its own login at startup, so `heyhey login` cannot restore it. */
export const localApplicationSignInInstruction = (
  stopCommand: string,
  startCommand: string,
): string => `Run \`${stopCommand}\`, then \`${startCommand}\` to sign in again.`;

export const signedOutNotice = (instruction: string): string =>
  `You are signed out of your account. ${instruction}`;
