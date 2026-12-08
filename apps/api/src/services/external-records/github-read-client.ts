import { Octokit } from '@octokit/rest';

/** The slice of Octokit this service reads from; tests and fixtures supply it without GitHub. */
export interface GitHubPullRequestReadClient {
  rest: { pulls: Pick<Octokit['rest']['pulls'], 'get'> };
}

export type GitHubPullRequestReadClientFactory = (
  token: string,
) => GitHubPullRequestReadClient;

const discardLog = (): void => undefined;

/**
 * Octokit writes warnings and errors to `console` by default, and its request-log plugin records
 * the request path, upstream request ID and timing. Every handler is a no-op: failures are logged
 * once, by this service, as allowlisted fields only.
 */
export const defaultGitHubPullRequestReadClientFactory: GitHubPullRequestReadClientFactory =
  (token) =>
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
