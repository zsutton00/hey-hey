import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import {
  ExternalRecordDto,
  GitHubIssueCurrentSource,
  GitHubIssueLocator,
} from '@hey-hey/contracts/api/models';
import {
  classifyProviderReadFailure,
  ExternalRecordRetrievalFailure,
} from './external-record-retrieval-failure';
import {
  isRfc3339DateTime,
  OWNER_PATTERN,
  REPOSITORY_NAME,
  REPOSITORY_PATTERN,
  STORED_GITHUB_ID,
} from './github-payload';
import type { GitHubReadClientFactory } from './github-read-client';
import { GITHUB_READ_CLIENT_FACTORY } from './github-pull-request-source.service';

const dateTime = z.custom<string>(isRfc3339DateTime);
const login = z.object({ login: z.string().min(1) });
const label = z.union([z.string(), z.object({ name: z.string().optional() })]);

/** The issue fields the mapping needs; GitHub's response is a trust boundary. */
const gitHubIssuePayloadSchema = z.object({
  id: z.number().int().positive().safe(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.enum(['open', 'closed']),
  state_reason: z.string().nullish(),
  // GitHub reports no user for some deleted accounts.
  user: login.nullable(),
  labels: z.array(label),
  assignees: z.array(login).nullish(),
  comments: z.number().int().min(0),
  created_at: dateTime,
  updated_at: dateTime,
  closed_at: dateTime.nullable(),
  html_url: z.string(),
});

/** The name GitHub itself shows for a deleted account. */
const DELETED_ACCOUNT_LOGIN = 'ghost';

const CANONICAL_ISSUE_URL = new RegExp(
  `^https://github\\.com/(?<owner>${OWNER_PATTERN})/(?<repo>${REPOSITORY_PATTERN})/issues/(?<number>[1-9][0-9]*)$`,
);

/** Exactly the GitHub URL of the record's issue; owner and repository may differ in case. */
function isCanonicalIssueUrl(
  value: string,
  locator: GitHubIssueLocator,
): boolean {
  const groups = CANONICAL_ISSUE_URL.exec(value)?.groups;
  if (!groups) {
    return false;
  }

  return (
    `${groups.owner}/${groups.repo}`.toLowerCase() ===
      locator.repositoryName.toLowerCase() &&
    groups.number === String(locator.issueNumber)
  );
}

function labelName(value: z.infer<typeof label>): string | undefined {
  return typeof value === 'string' ? value : value.name;
}

/** Reads one GitHub issue live and maps it to the generated current-source member. */
@Injectable()
export class GitHubIssueSourceService {
  private readonly logger = new Logger(GitHubIssueSourceService.name);

  constructor(
    @Inject(GITHUB_READ_CLIENT_FACTORY)
    private readonly createClient: GitHubReadClientFactory,
  ) {}

  async read(
    record: ExternalRecordDto,
    locator: GitHubIssueLocator,
    token: string,
  ): Promise<GitHubIssueCurrentSource> {
    const { repositoryName, issueNumber } = locator;
    const context = {
      externalRecordId: record.id,
      integrationId: record.integrationId,
      issueNumber,
    };

    const { owner, repo } = REPOSITORY_NAME.exec(repositoryName)?.groups ?? {};
    if (!owner || !repo) {
      this.fail(context, 'malformed_locator');
    }
    if (!STORED_GITHUB_ID.test(record.externalIdentity)) {
      this.fail(context, 'malformed_identity');
    }

    this.logger.log('Reading current GitHub issue', context);

    let data: unknown;
    try {
      const response = await this.createClient(token).rest.issues.get({
        owner,
        repo,
        issue_number: issueNumber,
      });
      data = response.data;
    } catch (error) {
      const failure = classifyProviderReadFailure(error);
      // Only the allowlisted diagnostic is logged; the provider's message, stack and body never are.
      this.logger.error('GitHub issue read failed', {
        ...context,
        ...failure.diagnostic,
      });
      throw failure;
    }

    // The issues endpoint also answers for pull requests, which are not this record's kind.
    if ((data as { pull_request?: unknown } | null)?.pull_request) {
      this.fail(context, 'identity_mismatch');
    }

    const parsed = gitHubIssuePayloadSchema.safeParse(data);
    if (!parsed.success) {
      this.fail(context, 'malformed_response', {
        problems: parsed.error.issues.map(
          (problem) => `${problem.path.join('.')}: ${problem.code}`,
        ),
      });
    }
    const issue = parsed.data;

    if (!isCanonicalIssueUrl(issue.html_url, locator)) {
      this.fail(context, 'malformed_response', {
        problems: ["html_url: not a GitHub issue URL for the record's locator"],
      });
    }
    // Names can be reclaimed by another repository, so the immutable id must match.
    if (String(issue.id) !== record.externalIdentity) {
      this.fail(context, 'identity_mismatch');
    }

    return {
      type: GitHubIssueCurrentSource.TypeEnum.GithubIssue,
      externalRecordId: record.id,
      repositoryName,
      issueNumber,
      title: issue.title,
      body: issue.body || null,
      state:
        issue.state === 'open'
          ? GitHubIssueCurrentSource.StateEnum.Open
          : GitHubIssueCurrentSource.StateEnum.Closed,
      stateReason: issue.state_reason ?? null,
      authorLogin: issue.user?.login ?? DELETED_ACCOUNT_LOGIN,
      labels: issue.labels.flatMap((value) => labelName(value) ?? []),
      assigneeLogins: (issue.assignees ?? []).map((assignee) => assignee.login),
      commentCount: issue.comments,
      createdAt: issue.created_at,
      updatedAt: issue.updated_at,
      closedAt: issue.closed_at,
      htmlUrl: issue.html_url,
    } satisfies GitHubIssueCurrentSource;
  }

  private fail(
    context: Record<string, unknown>,
    category:
      | 'malformed_locator'
      | 'malformed_identity'
      | 'malformed_response'
      | 'identity_mismatch',
    detail: Record<string, unknown> = {},
  ): never {
    const failure = new ExternalRecordRetrievalFailure(category);
    this.logger.error('GitHub issue cannot be returned for this record', {
      ...context,
      ...failure.diagnostic,
      ...detail,
    });
    throw failure;
  }
}
