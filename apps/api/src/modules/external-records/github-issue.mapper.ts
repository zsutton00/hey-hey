import { z } from 'zod';
import { GitHubIssueLocator } from '@hey-hey/contracts/api/models';
import { GitHubWebhookAcceptedEvent } from 'src/core/events/types/domain-events';
import { ExternalRecordProvider, ExternalRecordType } from '@prisma/client';
import type { ExternalRecordUpsertInput } from './external-record.service';

export const GITHUB_ISSUE_LOCATOR_SCHEMA_VERSION = 1;

/** Normalized facts of an accepted issue-opened delivery. */
export interface AcceptedGitHubIssueOpening {
  repositoryName: string;
  issueId: number;
  issueNumber: number;
  issueTitle: string;
  issueUrl: string;
  createdAt: string;
  acceptedAt: string;
}

/** Returns the issue facts for an opened-issue delivery, or null for any other delivery. */
export function readAcceptedIssueOpening(
  event: GitHubWebhookAcceptedEvent,
): AcceptedGitHubIssueOpening | null {
  const { payload } = event;
  const issue = payload.issue;

  if (payload.eventName !== 'issues' || payload.action !== 'opened' || !issue) {
    return null;
  }

  return {
    repositoryName: payload.repository.fullName.trim(),
    issueId: issue.id,
    issueNumber: issue.number,
    issueTitle: issue.title,
    issueUrl: issue.htmlUrl,
    createdAt: issue.createdAt,
    acceptedAt: payload.acceptedAt,
  };
}

export function mapIssueOpeningToRecordFacts(
  opening: AcceptedGitHubIssueOpening,
): Omit<
  ExternalRecordUpsertInput,
  'organizationId' | 'projectId' | 'integrationId'
> {
  return {
    provider: ExternalRecordProvider.GITHUB,
    recordType: ExternalRecordType.GITHUB_ISSUE,
    providerExternalId: String(opening.issueId),
    sourceUrl: opening.issueUrl,
    displayLabel: `${opening.repositoryName} #${opening.issueNumber}: ${opening.issueTitle}`,
    observedAt: new Date(opening.acceptedAt),
    sourceUpdatedAt: new Date(opening.createdAt),
    schemaVersion: GITHUB_ISSUE_LOCATOR_SCHEMA_VERSION,
    locator: {
      type: GitHubIssueLocator.TypeEnum.GithubIssue,
      repositoryName: opening.repositoryName,
      issueNumber: opening.issueNumber,
    },
  };
}

// Mirrors GitHubIssueLocator in openapi/specs/schemas/external-records.yaml.
const gitHubIssueLocatorSchema = z
  .object({
    type: z.literal(GitHubIssueLocator.TypeEnum.GithubIssue),
    repositoryName: z.string(),
    issueNumber: z.number().int().min(1),
  })
  .strict() satisfies z.ZodType<GitHubIssueLocator>;

export function isGitHubIssueLocator(
  value: unknown,
): value is GitHubIssueLocator {
  return gitHubIssueLocatorSchema.safeParse(value).success;
}
