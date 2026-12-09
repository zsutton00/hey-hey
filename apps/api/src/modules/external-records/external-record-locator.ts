import { isDeepStrictEqual } from 'node:util';
import { ExternalRecordLocator } from '@hey-hey/contracts/api/models';
import { isGitHubIssueLocator } from './github-issue.mapper';
import { isGitHubPullRequestLocator } from './github-pull-request.mapper';

/** Narrows a stored locator JSON value at the storage boundary. */
export function isExternalRecordLocator(
  value: unknown,
): value is ExternalRecordLocator {
  return isGitHubPullRequestLocator(value) || isGitHubIssueLocator(value);
}

export function sameExternalRecordLocator(
  stored: unknown,
  incoming: ExternalRecordLocator,
): boolean {
  return isDeepStrictEqual(stored, incoming);
}
