import { AgentSessionRunnerError } from '../session-runner';

/**
 * Whether Hey Hey may start `agy` at all on this computer.
 *
 * Antigravity is turned off. Google's Antigravity terms treat third-party access as a
 * breach that can suspend the account, and its FAQ says wrapping `agy` inside third-party
 * apps is not supported on consumer plans. Hey Hey cannot yet tell a personal sign-in from
 * an API key or Enterprise sign-in, so it starts no session, model listing, skill listing or
 * quota read. Allowing key-based and Enterprise sign-ins replaces this with a sign-in check.
 */
export const antigravityAllowed = (): boolean => false;

export const ANTIGRAVITY_TURNED_OFF_MESSAGE =
  'Antigravity is turned off in Hey Hey: Google does not permit third-party apps to use Antigravity on a personal Google sign-in. Choose another provider.';

export const antigravityTurnedOffError = (): AgentSessionRunnerError =>
  new AgentSessionRunnerError('ANTIGRAVITY_TURNED_OFF', ANTIGRAVITY_TURNED_OFF_MESSAGE);
