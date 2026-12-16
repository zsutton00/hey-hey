import { z } from 'zod';

import { readCheckedOutPlace } from '../../git/worktree';
import type { CommitReportTool } from '../submission-tools/create-commit-report-tool';
import {
  SubmissionToolCorrectableError,
  type PassThroughSubmissionToolDeclaration,
  type SubmissionToolExecuteContext,
} from '../submission-tools/types';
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

const summaryFor = (
  origin: 'created' | 'existing',
  hash: string,
  subject: string,
  count: number,
) =>
  origin === 'existing'
    ? `Linked ${String(count)} change record${count === 1 ? '' : 's'} to existing commit ${hash.slice(0, 12)}: ${subject}`
    : `Committed ${hash.slice(0, 12)}: ${subject}`;

/**
 * `record_commit`: called once per commit the agent made, or once per existing
 * commit it links records to. The machine reads the commit from git and checks
 * it against the run before anything is written, then emits one COMMIT report
 * carrying the request id.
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
    'and links only records of this checkout; it tells you which ids it dropped.',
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
    if (state.recordedHashes.has(facts.hash)) {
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

    await commitReportTool.execute({
      runId: ctx.runId,
      run,
      args: {
        summary: summaryFor(origin, facts.hash, facts.subject, linked.length),
        files: facts.files,
        hashes: [
          {
            service: state.serviceId,
            hash: facts.hash,
            branch,
            implementReportIds: linked,
            requestId: state.requestId,
            origin,
            subject: facts.subject,
            taskIds: facts.taskIds,
            agentSessionIds: facts.agentSessionIds,
          },
        ],
      },
    });
    state.recordedHashes.add(facts.hash);

    const droppedNote =
      dropped.length > 0
        ? ` These ids are not change records of this checkout and were not linked: ${dropped.join(', ')}.`
        : '';
    return {
      content: [
        {
          type: 'text',
          text: `Recorded ${facts.hash.slice(0, 12)} on ${branch}; linked ${String(linked.length)} change record(s).${droppedNote}`,
        },
      ],
    };
  },
});

/** `finish_commit_request`: the one required closing call, listing what was left uncommitted. */
export const createFinishCommitRequestTool = (
  store: ChangesCommitStateStore,
): PassThroughSubmissionToolDeclaration => ({
  kind: 'pass_through',
  name: 'finish_commit_request',
  description:
    'Finish this commit request. Call it exactly once, after every record_commit call, listing each change record ' +
    'you could not place and each changed file you left uncommitted, with a short reason. Pass an empty list when ' +
    'nothing was left.',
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
  execute: (ctx) => {
    const state = requireState(store, ctx);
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
    state.leftUncommitted = parsed.data.leftUncommitted;
    state.logger.info('local.changes_commit.finished', {
      runId: ctx.runId,
      requestId: state.requestId,
      recordedCommitCount: state.recordedHashes.size,
      leftUncommittedCount: state.leftUncommitted.length,
    });
    return { content: [{ type: 'text', text: 'Commit request finished.' }] };
  },
});
