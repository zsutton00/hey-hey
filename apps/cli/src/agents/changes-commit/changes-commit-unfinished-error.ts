import type { CommitRefusedCommand } from '@hey-hey/contracts/api/models';

import { CommitValidationError } from '../commit/commit-git-error';

/** The commit agent stopped without finishing; carries what the machine refused it, for the failed notice. */
export class ChangesCommitUnfinishedError extends CommitValidationError {
  public constructor(
    message: string,
    public readonly refusedCommands: readonly CommitRefusedCommand[],
  ) {
    super(message);
    this.name = 'ChangesCommitUnfinishedError';
  }
}
