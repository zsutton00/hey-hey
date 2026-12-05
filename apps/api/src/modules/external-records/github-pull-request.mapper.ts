import { z } from 'zod';
import { GitHubPullRequestLocator } from '@hey-hey/contracts/api/models';
import { GitHubWebhookAcceptedEvent } from 'src/core/events/types/domain-events';
import { ExternalRecordProvider, ExternalRecordType } from '@prisma/client';

export const GITHUB_PULL_REQUEST_LOCATOR_SCHEMA_VERSION = 1;

/** Normalized facts of an accepted, merged pull-request delivery. */
export interface AcceptedGitHubMerge {
  repositoryName: string;
  pullRequestId: number;
  pullRequestNumber: number;
  pullRequestTitle: string;
  pullRequestUrl: string;
  mergedAt: string;
  actorLogin: string;
  acceptedAt: string;
}

/** Everything an External Record stores about a pull request: a pointer plus discovery facts. */
export interface GitHubPullRequestRecordFacts {
  provider: ExternalRecordProvider;
  recordType: ExternalRecordType;
  providerExternalId: string;
  sourceUrl: string;
  displayLabel: string;
  observedAt: Date;
  sourceUpdatedAt: Date;
  schemaVersion: number;
  locator: GitHubPullRequestLocator;
}

/** Returns the merge facts for a merged pull-request delivery, or null for any other delivery. */
export function readAcceptedMerge(
  event: GitHubWebhookAcceptedEvent,
): AcceptedGitHubMerge | null {
  const { payload } = event;
  const pullRequest = payload.pullRequest;

  if (
    payload.eventName !== 'pull_request' ||
    payload.action !== 'closed' ||
    !pullRequest?.merged ||
    !pullRequest.mergedAt ||
    !pullRequest.mergedByLogin
  ) {
    return null;
  }

  return {
    repositoryName: payload.repository.fullName.trim(),
    pullRequestId: pullRequest.id,
    pullRequestNumber: pullRequest.number,
    pullRequestTitle: pullRequest.title,
    pullRequestUrl: pullRequest.htmlUrl,
    mergedAt: pullRequest.mergedAt,
    actorLogin: pullRequest.mergedByLogin,
    acceptedAt: payload.acceptedAt,
  };
}

export function mapMergeToRecordFacts(
  merge: AcceptedGitHubMerge,
): GitHubPullRequestRecordFacts {
  return {
    provider: ExternalRecordProvider.GITHUB,
    recordType: ExternalRecordType.GITHUB_PULL_REQUEST,
    providerExternalId: String(merge.pullRequestId),
    sourceUrl: merge.pullRequestUrl,
    displayLabel: `${merge.repositoryName} #${merge.pullRequestNumber}: ${merge.pullRequestTitle}`,
    observedAt: new Date(merge.acceptedAt),
    sourceUpdatedAt: new Date(merge.mergedAt),
    schemaVersion: GITHUB_PULL_REQUEST_LOCATOR_SCHEMA_VERSION,
    locator: {
      type: GitHubPullRequestLocator.TypeEnum.GithubPullRequest,
      repositoryName: merge.repositoryName,
      pullRequestNumber: merge.pullRequestNumber,
    },
  };
}

// Mirrors GitHubPullRequestLocator in openapi/specs/schemas/external-records.yaml.
const gitHubPullRequestLocatorSchema = z
  .object({
    type: z.literal(GitHubPullRequestLocator.TypeEnum.GithubPullRequest),
    repositoryName: z.string(),
    pullRequestNumber: z.number().int().min(1),
  })
  .strict() satisfies z.ZodType<GitHubPullRequestLocator>;

/** Narrows a stored locator JSON value at the storage boundary. */
export function isGitHubPullRequestLocator(
  value: unknown,
): value is GitHubPullRequestLocator {
  return gitHubPullRequestLocatorSchema.safeParse(value).success;
}
