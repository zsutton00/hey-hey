/** Git diagnostics safe to publish without the command's commit-message argument. */
export class CommitGitError extends Error {
  constructor(operation: string, reason: string) {
    super(`Commit failed during git ${operation}: ${reason}`);
    this.name = 'CommitGitError';
  }
}

/** User-facing failure for a Git outcome retained for report retry. */
export class CommitReportError extends Error {
  constructor(cause: unknown) {
    super('Could not save the commit report. Retry to report the saved Git outcome.', { cause });
    this.name = 'CommitReportError';
  }
}

/** A commit stopped before any git write, with a reason safe to show the user. */
export class CommitValidationError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'CommitValidationError';
  }
}

/** Nothing was left to commit: the commit is skipped, not failed. */
export class NothingToCommitError extends CommitValidationError {
  constructor() {
    super('Nothing is left to commit for this Service.');
    this.name = 'NothingToCommitError';
  }
}

/** The Service's uncommitted change records are not the ones the user confirmed. */
export class CommitScopeChangedError extends CommitValidationError {
  constructor() {
    super(
      'Changes were made since you confirmed, so nothing was staged. Refresh the Changes list and confirm again.',
    );
    this.name = 'CommitScopeChangedError';
  }
}

export class PartialCommitError extends Error {
  constructor(serviceId: string) {
    super(
      `Git failed for service ${serviceId}. Other changes were committed and are listed in the attached report.`,
    );
    this.name = 'PartialCommitError';
  }
}
