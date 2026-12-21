import type {
  CommitLeftUncommittedItem,
  CommitRefusedCommand,
} from '@hey-hey/contracts/api/models';

import type { CheckedOutPlace } from '../../git/worktree';
import type { ServerLogger } from '../../server/logger';

/** What one Changes page commit request knows on the machine while its agent runs. */
export interface ChangesCommitRequestState {
  requestId: string;
  serviceId: string;
  /** Top-level folder of the checkout being committed. */
  repoRoot: string;
  /** Where git reported the checkout at the start of the run. */
  checkout: CheckedOutPlace;
  /** HEAD when the run started; null on a branch with no commits yet. */
  baselineHead: string | null;
  /** Change records of this Service that may belong to the checkout. */
  allowedRecordIds: ReadonlySet<string>;
  /** Full hashes already recorded by this run, so one commit is reported once. */
  recordedHashes: Set<string>;
  /** Set by finish_commit_request. */
  leftUncommitted: CommitLeftUncommittedItem[] | null;
  /** Commands the machine refused during the run, in order. */
  refusedCommands: CommitRefusedCommand[];
  logger: ServerLogger;
  /** Whether the completed notice reached the conversation. */
  completedNoticePosted: boolean;
}

/** Per-run request state, keyed by the Run id; held only while the commit agent runs. */
export class ChangesCommitStateStore {
  private readonly states = new Map<string, ChangesCommitRequestState>();

  public set(runId: string, state: ChangesCommitRequestState): void {
    this.states.set(runId, state);
  }

  public get(runId: string): ChangesCommitRequestState | undefined {
    return this.states.get(runId);
  }

  public delete(runId: string): void {
    this.states.delete(runId);
  }
}
