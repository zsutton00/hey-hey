import { GitHubPullRequestReadClient } from '../github-pull-request-source.service';

/** A realistic GitHub `pulls.get` payload for a merged pull request. */
export const mergedPullRequestPayload = {
  id: 1934567890,
  title: 'Add retrieval',
  body: 'Reads the current pull request.',
  state: 'closed',
  merged: true,
  draft: false,
  user: { login: 'octocat' },
  merged_by: { login: 'hubot' },
  head: { ref: 'feature/retrieval', sha: 'abc123' },
  base: { ref: 'main' },
  merge_commit_sha: 'def456',
  created_at: '2026-11-20T10:00:00Z',
  updated_at: '2026-11-21T10:00:00Z',
  merged_at: '2026-11-21T09:00:00Z',
  closed_at: '2026-11-21T09:00:00Z',
  html_url: 'https://github.com/acme/widgets/pull/7',
};

export type GitHubReadOutcome =
  | { kind: 'success'; data: unknown }
  | {
      kind: 'failure';
      status: number;
      message: string;
      /** Replaces the thrown error's stack, to prove it is never logged. */
      stack?: string;
      /** Octokit attaches the provider's response body here. */
      responseBody?: unknown;
      /** Octokit attaches the provider's response headers here, as received. */
      headers?: Record<string, string>;
    }
  | {
      /** A request that never got a response, shaped as Octokit's fetch wrapper throws it. */
      kind: 'transport';
      cause: Error;
    };

/** Deterministic stand-in for Octokit: records calls, never touches the network. */
export function stubGitHubClient(outcome: GitHubReadOutcome) {
  const get = jest.fn(async () => {
    if (outcome.kind === 'transport') {
      if (outcome.cause.name === 'AbortError') {
        throw Object.assign(outcome.cause, { status: 500 });
      }
      throw Object.assign(new Error(outcome.cause.message), {
        name: 'HttpError',
        status: 500,
        cause: outcome.cause,
      });
    }
    if (outcome.kind === 'failure') {
      const error = Object.assign(new Error(outcome.message), {
        status: outcome.status,
        response: {
          status: outcome.status,
          data: outcome.responseBody,
          headers: outcome.headers ?? {},
        },
      });
      if (outcome.stack !== undefined) {
        error.stack = outcome.stack;
      }
      throw error;
    }
    return { data: outcome.data };
  });
  const client = {
    rest: { pulls: { get } },
  } as unknown as GitHubPullRequestReadClient;
  const factory = jest.fn((_token: string) => client);

  return { get, factory };
}
