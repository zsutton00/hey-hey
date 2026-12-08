import { Inject, Injectable, Logger } from '@nestjs/common';
import type { GitHubPullRequestReadClientFactory } from './github-read-client';
import {
  ExternalRecordDto,
  GitHubPullRequestCurrentSource,
  GitHubPullRequestLocator,
} from '@hey-hey/contracts/api/models';
import {
  classifyProviderReadFailure,
  ExternalRecordRetrievalFailure,
} from './external-record-retrieval-failure';

export {
  defaultGitHubPullRequestReadClientFactory,
  GitHubPullRequestReadClient,
  GitHubPullRequestReadClientFactory,
} from './github-read-client';

export const GITHUB_PULL_REQUEST_READ_CLIENT_FACTORY = Symbol(
  'GITHUB_PULL_REQUEST_READ_CLIENT_FACTORY',
);

/** The pull-request fields the mapping needs; GitHub's response is a trust boundary. */
interface GitHubPullRequestPayload {
  /** GitHub's numeric pull-request id; unlike owner and repository names, it never changes. */
  id: number;
  title: string;
  body: string | null;
  state: string;
  merged: boolean;
  draft?: boolean;
  user: { login: string };
  merged_by: { login: string } | null;
  head: { ref: string; sha: string };
  base: { ref: string };
  merge_commit_sha: string | null;
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  closed_at: string | null;
  html_url: string;
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

const RFC3339_DATE_TIME =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.\d+)?(?:Z|[+-](?<offsetHour>\d{2}):(?<offsetMinute>\d{2}))$/;

/** A real calendar date-time: the parsed fields must survive a round trip through Date. */
export function isRfc3339DateTime(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }

  const groups = RFC3339_DATE_TIME.exec(value)?.groups;
  if (!groups) {
    return false;
  }

  const year = Number(groups.year);
  const month = Number(groups.month);
  const day = Number(groups.day);
  const hour = Number(groups.hour);
  const minute = Number(groups.minute);
  const second = Number(groups.second);
  if (Number(groups.offsetHour ?? 0) > 23) {
    return false;
  }
  if (Number(groups.offsetMinute ?? 0) > 59) {
    return false;
  }

  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  );
}

/**
 * GitHub account names: alphanumeric segments joined by single hyphens (no leading, trailing or
 * consecutive hyphen), optionally followed by one `_` and a short alphanumeric suffix, which is
 * the form of an enterprise managed-user name.
 */
const OWNER_PATTERN = '[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:_[A-Za-z0-9]{1,8})?';
const REPOSITORY_PATTERN = '(?!\\.{1,2}(?![A-Za-z0-9._-]))[A-Za-z0-9._-]+';

const REPOSITORY_NAME = new RegExp(
  `^(?<owner>${OWNER_PATTERN})/(?<repo>${REPOSITORY_PATTERN})$`,
);

const STORED_PULL_REQUEST_ID = /^[1-9][0-9]{0,15}$/;

const CANONICAL_PULL_REQUEST_URL = new RegExp(
  `^https://github\\.com/(?<owner>${OWNER_PATTERN})/(?<repo>${REPOSITORY_PATTERN})/pull/(?<number>[1-9][0-9]*)$`,
);

/**
 * Exactly `https://github.com/<owner>/<repo>/pull/<number>`, checked on the original string so no
 * default port, empty query or fragment, trailing slash, or encoded or extra segment is normalized
 * away. Owner and repository may differ in case from the record's locator; nothing else may.
 */
export function isCanonicalPullRequestUrl(
  value: unknown,
  locator: GitHubPullRequestLocator,
): value is string {
  if (typeof value !== 'string') {
    return false;
  }

  const groups = CANONICAL_PULL_REQUEST_URL.exec(value)?.groups;
  if (!groups) {
    return false;
  }

  return (
    `${groups.owner}/${groups.repo}`.toLowerCase() ===
      locator.repositoryName.toLowerCase() &&
    groups.number === String(locator.pullRequestNumber)
  );
}

function hasLogin(value: unknown): value is { login: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    isString((value as { login?: unknown }).login)
  );
}

/**
 * Names every field of GitHub's response that cannot be mapped, with the reason and never
 * the received value, so a malformed response is diagnosable from the log line alone.
 */
export function findPayloadProblems(
  value: unknown,
  locator: GitHubPullRequestLocator,
): string[] {
  if (typeof value !== 'object' || value === null) {
    return ['(response): not an object'];
  }

  const pr = value as Record<string, unknown>;
  const head = pr.head as Record<string, unknown> | null | undefined;
  const base = pr.base as Record<string, unknown> | null | undefined;
  const problems: string[] = [];
  const check = (ok: boolean, field: string, reason: string) => {
    if (!ok) {
      problems.push(`${field}: ${reason}`);
    }
  };

  check(
    typeof pr.id === 'number' && Number.isSafeInteger(pr.id) && pr.id > 0,
    'id',
    'not a positive integer',
  );
  check(isString(pr.title), 'title', 'not a non-empty string');
  check(isNullableString(pr.body), 'body', 'not a string or null');
  check(
    pr.state === 'open' || pr.state === 'closed',
    'state',
    'not open or closed',
  );
  check(typeof pr.merged === 'boolean', 'merged', 'not a boolean');
  check(
    pr.draft === undefined || typeof pr.draft === 'boolean',
    'draft',
    'not a boolean',
  );
  check(hasLogin(pr.user), 'user.login', 'not a non-empty string');
  check(
    pr.merged_by === null || hasLogin(pr.merged_by),
    'merged_by.login',
    'not null or a non-empty string',
  );
  check(isString(head?.ref), 'head.ref', 'not a non-empty string');
  check(isString(head?.sha), 'head.sha', 'not a non-empty string');
  check(isString(base?.ref), 'base.ref', 'not a non-empty string');
  check(
    isNullableString(pr.merge_commit_sha),
    'merge_commit_sha',
    'not a string or null',
  );
  check(
    isRfc3339DateTime(pr.created_at),
    'created_at',
    'not a valid date-time',
  );
  check(
    isRfc3339DateTime(pr.updated_at),
    'updated_at',
    'not a valid date-time',
  );
  check(
    pr.merged_at === null || isRfc3339DateTime(pr.merged_at),
    'merged_at',
    'not null or a valid date-time',
  );
  check(
    pr.closed_at === null || isRfc3339DateTime(pr.closed_at),
    'closed_at',
    'not null or a valid date-time',
  );
  check(
    isCanonicalPullRequestUrl(pr.html_url, locator),
    'html_url',
    "not a GitHub pull-request URL for the record's locator",
  );

  return problems;
}

/** The response satisfies every check in {@link findPayloadProblems}. */
export function isGitHubPullRequestPayload(
  value: unknown,
  locator: GitHubPullRequestLocator,
): value is GitHubPullRequestPayload {
  return findPayloadProblems(value, locator).length === 0;
}

/** Reads one GitHub pull request live and maps it to the generated current-source member. */
@Injectable()
export class GitHubPullRequestSourceService {
  private readonly logger = new Logger(GitHubPullRequestSourceService.name);

  constructor(
    @Inject(GITHUB_PULL_REQUEST_READ_CLIENT_FACTORY)
    private readonly createClient: GitHubPullRequestReadClientFactory,
  ) {}

  async read(
    record: ExternalRecordDto,
    locator: GitHubPullRequestLocator,
    token: string,
  ): Promise<GitHubPullRequestCurrentSource> {
    const { repositoryName, pullRequestNumber } = locator;
    const { owner, repo } = REPOSITORY_NAME.exec(repositoryName)?.groups ?? {};
    if (!owner || !repo) {
      // The name is deliberately not logged: it is derived from a provider event.
      this.logger.error('External Record locator is malformed', {
        externalRecordId: record.id,
        integrationId: record.integrationId,
        code: 'EXTERNAL_RECORD_MALFORMED_LOCATOR',
      });
      throw new ExternalRecordRetrievalFailure('malformed_locator');
    }

    // Names can be renamed and then reclaimed by another repository, so the read is only trusted
    // when GitHub's immutable pull-request id matches the one stored when the record was created.
    if (!STORED_PULL_REQUEST_ID.test(record.externalIdentity)) {
      this.logger.error('External Record stored identity is malformed', {
        externalRecordId: record.id,
        integrationId: record.integrationId,
        code: 'EXTERNAL_RECORD_MALFORMED_IDENTITY',
      });
      throw new ExternalRecordRetrievalFailure('malformed_identity');
    }

    this.logger.log('Reading current GitHub pull request', {
      externalRecordId: record.id,
      integrationId: record.integrationId,
      pullRequestNumber,
    });

    let data: unknown;
    try {
      const response = await this.createClient(token).rest.pulls.get({
        owner,
        repo,
        pull_number: pullRequestNumber,
      });
      data = response.data;
    } catch (error) {
      const failure = classifyProviderReadFailure(error);
      // Only the allowlisted diagnostic is logged; the provider's message, stack and body never are.
      this.logger.error('GitHub pull-request read failed', {
        externalRecordId: record.id,
        integrationId: record.integrationId,
        pullRequestNumber,
        ...failure.diagnostic,
      });
      throw failure;
    }

    if (!isGitHubPullRequestPayload(data, locator)) {
      const problems = findPayloadProblems(data, locator);
      this.logger.error('GitHub pull-request response is malformed', {
        externalRecordId: record.id,
        integrationId: record.integrationId,
        pullRequestNumber,
        code: 'EXTERNAL_RECORD_MALFORMED_RESPONSE',
        problems,
      });
      throw new ExternalRecordRetrievalFailure('malformed_response');
    }

    if (String(data.id) !== record.externalIdentity) {
      this.logger.error(
        'GitHub returned a different pull request than the record',
        {
          externalRecordId: record.id,
          integrationId: record.integrationId,
          pullRequestNumber,
          storedPullRequestId: record.externalIdentity,
          receivedPullRequestId: data.id,
          code: 'EXTERNAL_RECORD_IDENTITY_MISMATCH',
        },
      );
      throw new ExternalRecordRetrievalFailure('identity_mismatch');
    }

    return {
      type: GitHubPullRequestCurrentSource.TypeEnum.GithubPullRequest,
      externalRecordId: record.id,
      repositoryName,
      pullRequestNumber,
      title: data.title,
      body: data.body === '' ? null : data.body,
      state:
        data.state === 'open'
          ? GitHubPullRequestCurrentSource.StateEnum.Open
          : GitHubPullRequestCurrentSource.StateEnum.Closed,
      merged: data.merged,
      ...(data.draft === undefined ? {} : { draft: data.draft }),
      authorLogin: data.user.login,
      mergedByLogin: data.merged_by?.login ?? null,
      headBranch: data.head.ref,
      baseBranch: data.base.ref,
      headSha: data.head.sha,
      mergeCommitSha: data.merge_commit_sha,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
      mergedAt: data.merged_at,
      closedAt: data.closed_at,
      htmlUrl: data.html_url,
    } satisfies GitHubPullRequestCurrentSource;
  }
}
