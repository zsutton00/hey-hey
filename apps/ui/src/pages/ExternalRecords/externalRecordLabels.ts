import type {
  ExternalRecordDto,
  ExternalRecordProvider,
  ExternalRecordType,
} from "@hey-hey/contracts/api";

export const PROVIDER_LABELS: Record<ExternalRecordProvider, string> = {
  GITHUB: "GitHub",
};

export const RECORD_TYPE_LABELS: Record<ExternalRecordType, string> = {
  GITHUB_PULL_REQUEST: "Pull request",
};

export const formatObservedAt = (value: string): string => {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toLocaleString();
};

/** Repository and number, read from the record's typed locator. */
export const formatRecordLocator = (record: ExternalRecordDto): string =>
  `${record.locator.repositoryName} · #${record.locator.pullRequestNumber}`;

/** Observation time: what the list filters and sorts by. */
export const formatLastObserved = (value: string): string =>
  `Last observed ${formatObservedAt(value)}`;

/** The provider's own update time, kept distinct from observation. */
export const formatSourceUpdated = (value: string): string =>
  `Updated at source ${formatObservedAt(value)}`;
