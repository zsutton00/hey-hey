import type { CommitLeftUncommittedItem } from '@hey-hey/contracts/api/models';
import { z } from 'zod';

import { readCheckedOutPlace } from '../../git/worktree';
import type { CommitReportTool } from '../submission-tools/create-commit-report-tool';
import {
  SubmissionToolCorrectableError,
  type PassThroughSubmissionToolDeclaration,
  type SubmissionToolExecuteContext,
} from '../submission-tools/types';
import {
  findRecordBlocker,
  readPendingChanges,
  type PendingChanges,
} from './changes-commit-clearing';
import { ChangesCommitGitError, isAncestor, readCommitFacts, readHead } from './changes-commit-git';
import type { ChangesCommitRequestState, ChangesCommitStateStore } from './changes-commit-state';

const recordCommitArgsSchema = z
  .object({
    hash: z.string().trim().min(4).max(64),
    implementReportIds: z.array(z.string().uuid()).max(500).default([]),
    existing: z.boolean().default(false),
  })
  .strict();

const leftUncommittedSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('record'),
      implementReportId: z.string().uuid(),
      reason: z.string().trim().min(1).max(500),
    })
    .strict(),
  z
    .object({
      kind: z.literal('file'),
      path: z.string().trim().min(1),
      reason: z.string().trim().min(1).max(500),
    })
    .strict(),
]);

const finishArgsSchema = z
  .object({ leftUncommitted: z.array(leftUncommittedSchema).max(500) })
  .strict();

const correctable = (field: string, reason: string, correction: string) =>
  new SubmissionToolCorrectableError({ reason, findings: [{ field, reason, correction }] });

const requireState = (
  store: ChangesCommitStateStore,
  ctx: SubmissionToolExecuteContext,
): ChangesCommitRequestState => {
  const state = store.get(ctx.runId);
  if (!state) {
    throw new Error('This tool is only available to a Changes page commit request.');
  }
  return state;
};

const summaryFor = (origin: 'created' | 'existing', hash: string, subject: string) =>
  `${origin === 'existing' ? 'Found existing commit' : 'Committed'} ${hash.slice(0, 12)}: ${subject}`;

/**
 * `record_commit`: called once per commit the agent made, or once per existing
 * commit it links records to. The machine reads the commit from git and checks
 * it against the run before anything is written, then emits one COMMIT report
 * carrying the request id. Record links wait for the git check at finish, so a
 * request that stops early still keeps its commits and leaves records open.
 */
export const createRecordCommitTool = (
  store: ChangesCommitStateStore,
  commitReportTool: CommitReportTool,
): PassThroughSubmissionToolDeclaration => ({
  kind: 'pass_through',
  name: 'record_commit',
  description:
    'Record one commit for this request. Call it once for each commit you made (existing: false), and once for each ' +
    'commit already in the branch history that holds the work of uncommitted change records (existing: true). ' +
    'implementReportIds are the change record ids the commit includes. The machine verifies the commit with git ' +
    'and tells you which ids are not records of this checkout. Records are linked when you finish the request, ' +
    'and only those whose files have no pending changes.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['hash'],
    properties: {
      hash: { type: 'string', minLength: 4, description: 'Commit hash (full or abbreviated).' },
      implementReportIds: {
        type: 'array',
        items: { type: 'string', format: 'uuid' },
        description: 'Change record ids whose work this commit includes.',
      },
      existing: {
        type: 'boolean',
        description:
          'True when the commit was already in the branch history before this request; false (default) for a commit you made.',
      },
    },
  },
  execute: async (ctx) => {
    const state = requireState(store, ctx);
    const run = ctx.run;
    if (!run) {
      throw new Error('record_commit requires its Run.');
    }
    const parsed = recordCommitArgsSchema.safeParse(ctx.args);
    if (!parsed.success) {
      throw correctable(
        parsed.error.issues[0]?.path[0]?.toString() ?? 'hash',
        parsed.error.issues[0]?.message ?? 'Invalid arguments',
        'Pass a commit hash, the change record ids it includes, and whether it already existed.',
      );
    }
    const { hash: revision, implementReportIds, existing } = parsed.data;

    let facts;
    try {
      facts = await readCommitFacts(state.repoRoot, revision);
    } catch (error) {
      if (error instanceof ChangesCommitGitError) {
        throw correctable(
          'hash',
          `${revision} is not a commit in this checkout.`,
          'Pass a commit hash from git log.',
        );
      }
      throw error;
    }

    const head = await readHead(state.repoRoot);
    if (!head || !(await isAncestor(state.repoRoot, facts.hash, head))) {
      throw correctable(
        'hash',
        `${facts.hash} is not on the checked-out branch.`,
        'Record only commits reachable from HEAD.',
      );
    }
    const inBaseline =
      state.baselineHead !== null &&
      (await isAncestor(state.repoRoot, facts.hash, state.baselineHead));
    if (existing !== inBaseline) {
      throw correctable(
        'existing',
        existing
          ? `${facts.hash} was made during this request, so it is not an existing commit.`
          : `${facts.hash} was already in the branch history before this request started.`,
        existing
          ? 'Pass existing: false for a commit you made.'
          : 'Pass existing: true to link records to it.',
      );
    }
    if (state.recordedCommits.has(facts.hash)) {
      throw correctable(
        'hash',
        `${facts.hash} was already recorded for this request.`,
        'Record each commit once.',
      );
    }
    if (existing && implementReportIds.length === 0) {
      throw correctable(
        'implementReportIds',
        'Linking an existing commit needs the change records it holds.',
        'Pass the uncommitted change record ids whose work this commit already contains.',
      );
    }

    const linked = [...new Set(implementReportIds)].filter((id) => state.allowedRecordIds.has(id));
    const dropped = [...new Set(implementReportIds)].filter(
      (id) => !state.allowedRecordIds.has(id),
    );
    const branch =
      (await readCheckedOutPlace(state.repoRoot)).branch ?? state.checkout.branch ?? 'HEAD';
    const origin = existing ? ('existing' as const) : ('created' as const);

    state.logger.info('local.changes_commit.record_commit', {
      runId: ctx.runId,
      requestId: state.requestId,
      hash: facts.hash,
      origin,
      linkedCount: linked.length,
      droppedImplementReportIds: dropped,
    });

    const entry = {
      service: state.serviceId,
      hash: facts.hash,
      branch,
      implementReportIds: linked,
      requestId: state.requestId,
      origin,
      subject: facts.subject,
      taskIds: facts.taskIds,
      agentSessionIds: facts.agentSessionIds,
    };
    await commitReportTool.execute({
      runId: ctx.runId,
      run,
      args: {
        summary: summaryFor(origin, facts.hash, facts.subject),
        files: facts.files,
        hashes: [{ ...entry, implementReportIds: [] }],
      },
    });
    state.recordedCommits.set(facts.hash, { files: facts.files, subject: facts.subject, entry });

    const droppedNote =
      dropped.length > 0
        ? ` These ids are not change records of this checkout and were not linked: ${dropped.join(', ')}.`
        : '';
    return {
      content: [
        {
          type: 'text',
          text: `Recorded ${facts.hash.slice(0, 12)} on ${branch}; ${String(linked.length)} change record(s) will be linked at finish if nothing is pending on them.${droppedNote}`,
        },
      ],
    };
  },
});

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Decides from git which still-uncommitted records have nothing pending: those
 * the agent placed in a commit are linked to it, the rest are marked committed
 * without a link. Returns what is left uncommitted: the agent's list plus every
 * record kept here.
 */
const settleRecords = async (
  state: ChangesCommitRequestState,
  ctx: SubmissionToolExecuteContext,
  run: NonNullable<SubmissionToolExecuteContext['run']>,
  commitReportTool: CommitReportTool,
  reported: CommitLeftUncommittedItem[],
): Promise<CommitLeftUncommittedItem[]> => {
  const uncommitted = await state.readUncommittedRecords();
  const commits = [...state.recordedCommits.values()];
  const candidateIds = new Set(commits.flatMap(({ entry }) => entry.implementReportIds));

  let pending: PendingChanges | undefined;
  let statusFailure = '';
  try {
    pending = await readPendingChanges(state.repoRoot);
  } catch (error) {
    statusFailure = errorMessage(error);
    state.logger.warn('local.changes_commit.clearing.status_failed', {
      runId: ctx.runId,
      requestId: state.requestId,
      error: statusFailure,
    });
  }

  // A retry after a lost response no longer lists what the first attempt did save.
  const stillUncommitted = new Set(uncommitted.map((record) => record.id));
  const cleared = new Set([...state.clearedRecordIds].filter((id) => !stillUncommitted.has(id)));
  const reportedRecordIds = new Set(reported.flatMap((item) => item.implementReportId ?? []));
  const replacedReasons = new Map<string, string>();
  const added: CommitLeftUncommittedItem[] = [];
  const keptRecordIds = new Set<string>();

  for (const record of uncommitted) {
    const blocker = pending
      ? findRecordBlocker(record, state.repoRoot, pending)
      : { reason: statusFailure, stillPending: false };
    if (!blocker) {
      if (!candidateIds.has(record.id)) {
        cleared.add(record.id);
      }
      continue;
    }
    keptRecordIds.add(record.id);
    const reason = blocker.reason.slice(0, 500);
    state.logger.info('local.changes_commit.clearing.record_kept', {
      runId: ctx.runId,
      requestId: state.requestId,
      implementReportId: record.id,
      reason,
    });
    if (!reportedRecordIds.has(record.id)) {
      added.push({ kind: 'record', implementReportId: record.id, reason });
    } else if (!blocker.stillPending) {
      replacedReasons.set(record.id, reason);
    }
  }

  for (const { files, subject, entry } of commits) {
    const eligible = entry.implementReportIds.filter((id) => !keptRecordIds.has(id));
    if (eligible.length === 0) {
      continue;
    }
    await commitReportTool.execute({
      runId: ctx.runId,
      run,
      args: {
        summary: `Linked ${String(eligible.length)} change record(s) to commit ${entry.hash.slice(0, 12)}: ${subject}`,
        files,
        hashes: [{ ...entry, implementReportIds: eligible }],
      },
    });
  }

  state.clearedRecordIds = cleared;
  if (cleared.size > 0) {
    await commitReportTool.execute({
      runId: ctx.runId,
      run,
      args: {
        summary: `Marked ${String(cleared.size)} change record(s) with nothing left to commit as committed without a commit link.`,
        files: [],
        hashes: [],
        unlinked: {
          service: state.serviceId,
          requestId: state.requestId,
          implementReportIds: [...cleared].sort(),
        },
      },
    });
  }

  const left = reported
    .filter((item) => !item.implementReportId || !cleared.has(item.implementReportId))
    .map((item) => {
      const reason = replacedReasons.get(item.implementReportId ?? '');
      return reason ? { ...item, reason } : item;
    });
  return [...left, ...added];
};

/** `finish_commit_request`: the one required closing call, listing what was left uncommitted. */
export const createFinishCommitRequestTool = (
  store: ChangesCommitStateStore,
  commitReportTool: CommitReportTool,
): PassThroughSubmissionToolDeclaration => ({
  kind: 'pass_through',
  name: 'finish_commit_request',
  description:
    'Finish this commit request. Call it exactly once, after every record_commit call, listing each change record ' +
    'you could not place and each changed file you left uncommitted, with a short reason. Pass an empty list when ' +
    'nothing was left. The machine then checks git: records whose files have no pending changes are linked to the ' +
    'commit you recorded them in, or marked committed without a commit link, so link each record you can first.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['leftUncommitted'],
    properties: {
      leftUncommitted: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'reason'],
          properties: {
            kind: { type: 'string', enum: ['record', 'file'] },
            implementReportId: { type: 'string', format: 'uuid' },
            path: { type: 'string', description: 'Path relative to the checkout.' },
            reason: { type: 'string', minLength: 1, maxLength: 500 },
          },
        },
      },
    },
  },
  execute: async (ctx) => {
    const state = requireState(store, ctx);
    const run = ctx.run;
    if (!run) {
      throw new Error('finish_commit_request requires its Run.');
    }
    if (state.leftUncommitted !== null) {
      throw correctable(
        'leftUncommitted',
        'This request was already finished.',
        'Call finish_commit_request once.',
      );
    }
    const parsed = finishArgsSchema.safeParse(ctx.args);
    if (!parsed.success) {
      throw correctable(
        parsed.error.issues[0]?.path[0]?.toString() ?? 'leftUncommitted',
        parsed.error.issues[0]?.message ?? 'Invalid arguments',
        'Give each item a kind; a record needs implementReportId and a file needs path; every item needs a reason.',
      );
    }
    try {
      state.leftUncommitted = await settleRecords(
        state,
        ctx,
        run,
        commitReportTool,
        parsed.data.leftUncommitted,
      );
    } catch (error) {
      const cause = errorMessage(error);
      state.logger.error('local.changes_commit.clearing.failed', {
        runId: ctx.runId,
        requestId: state.requestId,
        error: cause,
      });
      throw correctable(
        'leftUncommitted',
        `The uncommitted change records could not be updated: ${cause}`,
        'Call finish_commit_request again.',
      );
    }
    state.logger.info('local.changes_commit.finished', {
      runId: ctx.runId,
      requestId: state.requestId,
      recordedCommitCount: state.recordedCommits.size,
      leftUncommittedCount: state.leftUncommitted.length,
      clearedRecordCount: state.clearedRecordIds.size,
    });
    const clearedNote =
      state.clearedRecordIds.size > 0
        ? ` ${String(state.clearedRecordIds.size)} change record(s) had no pending changes and were marked committed without a commit link.`
        : '';
    return { content: [{ type: 'text', text: `Commit request finished.${clearedNote}` }] };
  },
});
