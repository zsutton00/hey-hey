import { Octokit } from '@octokit/rest';

/** The slice of Octokit this service reads from; tests and fixtures supply it without GitHub. */
export interface GitHubReadClient {
  rest: {
    pulls: Pick<Octokit['rest']['pulls'], 'get'>;
    issues: Pick<Octokit['rest']['issues'], 'get'>;
  };
}

export type GitHubReadClientFactory = (token: string) => GitHubReadClient;

const discardLog = (): void => undefined;

/**
 * Octokit writes warnings and errors to `console` by default, and its request-log plugin records
 * the request path, upstream request ID and timing. Every handler is a no-op: failures are logged
 * once, by this service, as allowlisted fields only.
 */
export const defaultGitHubReadClientFactory: GitHubReadClientFactory = (
  token,
) =>
  new Octokit({
    auth: token,
    userAgent: 'HeyHey-External-Records',
    log: {
      debug: discardLog,
      info: discardLog,
      warn: discardLog,
      error: discardLog,
    },
  });
