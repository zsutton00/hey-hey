/**
 * Saves or updates a follow-up the coordinator reports and names it in the coordinator's activity.
 * A follow-up's identity comes from the Task it was first recorded for, its kind and the
 * coordinator's key, and never changes when later Tasks are added to it. Each update has its own
 * identity, derived from everything it says, which the follow-up keeps once applied and the
 * update's activity Message is keyed by, so a replay saves and posts each once. An acceptance may
 * rely only on saved follow-ups.
 */

import { createHash } from 'node:crypto';
import Ajv from 'ajv';
import { taskMonitorEventToolInputJsonSchema } from '@hey-hey/contracts/agent-bridge/custom/task-monitor-contract.schema';
import {
  LocalPromptType,
  type LocalTaskMonitorCoordinatorDecision,
  type LocalTaskMonitorRecordFollowUpEvent,
  type LocalTaskMonitorUpdateFollowUpEvent,
} from '@hey-hey/contracts/agent-bridge';
import {
  MessageStatus,
  MessageType,
  ReportType,
  SystemMessageDataTypeEnum,
  TaskMonitorFollowUpKind,
  TaskMonitorFollowUpState,
  type ReviewReportCheckLeftForUser,
  type TaskMonitorFollowUp,
  type TaskMonitorFollowUpAddedEvidence,
  type TaskMonitorSupervisionSystemMessageData,
} from '@hey-hey/contracts/api/models';

import type { MessagePoster } from '../../run/message-poster';
import type { ServerLogger } from '../../server/logger';
import type {
  TaskMonitorFollowUpUpdate,
  TaskMonitorStartRuntime,
} from '../../server/task-monitor-start';
import { toOpenApiProjectId } from '../../shared/api/identifierAdapters';
import type {
  TaskMonitorCanonicalEvidence,
  TaskMonitorReportEvidence,
} from './task-monitor-evidence';

const [, recordFollowUpEventJsonSchema, updateFollowUpEventJsonSchema] =
  taskMonitorEventToolInputJsonSchema.properties.event.oneOf;

/** The follow-up events of the tool's generated `event` union; the rest are the decisions. */
export const taskMonitorFollowUpEventJsonSchemas = [
  recordFollowUpEventJsonSchema,
  updateFollowUpEventJsonSchema,
] as const;

export const RECORD_FOLLOW_UP = 'RECORD_FOLLOW_UP';
export const UPDATE_FOLLOW_UP = 'UPDATE_FOLLOW_UP';

const ajv = new Ajv({ allErrors: true, strict: false });
const validateRecordEvent = ajv.compile<LocalTaskMonitorRecordFollowUpEvent>(
  recordFollowUpEventJsonSchema,
);
const validateUpdateEvent = ajv.compile<LocalTaskMonitorUpdateFollowUpEvent>(
  updateFollowUpEventJsonSchema,
);

export const isTaskMonitorRecordFollowUpEvent = (
  value: unknown,
): value is LocalTaskMonitorRecordFollowUpEvent => validateRecordEvent(value);

export const isTaskMonitorUpdateFollowUpEvent = (
  value: unknown,
): value is LocalTaskMonitorUpdateFollowUpEvent => validateUpdateEvent(value);

/** Every Task a follow-up came from: the one it was first recorded for, then each later one. */
export const followUpSourceTaskIds = (
  followUp: Pick<TaskMonitorFollowUp, 'sourceTaskId' | 'addedEvidence'>,
): readonly string[] => [
  ...new Set([
    followUp.sourceTaskId,
    ...(followUp.addedEvidence ?? []).map(({ sourceTaskId }) => sourceTaskId),
  ]),
];

export interface TaskMonitorFollowUpOwners {
  readonly monitors: Pick<
    TaskMonitorStartRuntime,
    'recordFollowUp' | 'updateFollowUp' | 'readMonitor'
  >;
  readonly messagePoster: Pick<MessagePoster, 'createOutOfBand'>;
  /** Reads a released Review Report by ID, throwing when its payload cannot be used. */
  readonly readReview: (input: {
    organizationId: string;
    projectId: string;
    reportId: string;
  }) => Promise<TaskMonitorReportEvidence>;
}

export interface TaskMonitorFollowUpRecordingInput<Event = LocalTaskMonitorRecordFollowUpEvent> {
  readonly event: Event;
  readonly evidence: TaskMonitorCanonicalEvidence;
  readonly organizationId: string;
  readonly projectId: string;
  /** The coordinator's conversation, where the activity is shown. */
  readonly conversationId: string;
  readonly logger: ServerLogger;
}

const followUpIdFor = (sourceTaskId: string, kind: TaskMonitorFollowUpKind, key: string): string =>
  `${sourceTaskId}:${kind}:${key}`;

/** The coordinator's key for a saved follow-up; absent for one whose id was not built from a key. */
export const followUpKeyOf = ({
  id,
  sourceTaskId,
  kind,
}: Pick<TaskMonitorFollowUp, 'id' | 'sourceTaskId' | 'kind'>): string | undefined => {
  const prefix = followUpIdFor(sourceTaskId, kind, '');

  return id.startsWith(prefix) ? id.slice(prefix.length) : undefined;
};

/** The Review Reports a released Review Turn produced, by canonical ID. */
export const releasedReviewIds = (evidence: TaskMonitorCanonicalEvidence): readonly string[] => {
  const turn = evidence.releasedTurn;
  if (turn?.promptType !== LocalPromptType.CodeReview) {
    return [];
  }

  return turn.reports
    .filter((report) => report.reportType === ReportType.Review)
    .map((report) => report.reportId);
};

export const checksLeftByReviews = (
  reviews: readonly TaskMonitorReportEvidence[],
): readonly ReviewReportCheckLeftForUser[] =>
  reviews.flatMap(({ payload }) =>
    'checksLeftForUser' in payload ? (payload.checksLeftForUser ?? []) : [],
  );

/**
 * What the completion check needs to know about a saved follow-up: an OPEN one's source Tasks and
 * whether a pending proposal points at it, and only the state of a resolved one.
 */
export type TaskMonitorFollowUpCoverage =
  | {
      readonly id: string;
      readonly state: typeof TaskMonitorFollowUpState.Open;
      readonly sourceTaskIds: readonly string[];
      readonly proposed?: true;
    }
  | {
      readonly id: string;
      readonly state: Exclude<TaskMonitorFollowUpState, typeof TaskMonitorFollowUpState.Open>;
    };

export const followUpCoverage = (followUp: TaskMonitorFollowUp): TaskMonitorFollowUpCoverage =>
  followUp.state === TaskMonitorFollowUpState.Open
    ? {
        id: followUp.id,
        state: followUp.state,
        sourceTaskIds: followUpSourceTaskIds(followUp),
        ...(followUp.proposalId === undefined ? {} : { proposed: true as const }),
      }
    : { id: followUp.id, state: followUp.state };

/**
 * Whether `followUp` records a check the Review left on `sourceTaskId`. One that lists the Task as
 * a source does. So does one the monitor may no longer update: the user resolved it, or a proposal
 * was drafted from it. An OPEN one without a proposal must first be updated to list the Task.
 */
const coversCheckFor = (followUp: TaskMonitorFollowUpCoverage, sourceTaskId: string): boolean =>
  followUp.state !== TaskMonitorFollowUpState.Open ||
  followUp.proposed === true ||
  followUp.sourceTaskIds.includes(sourceTaskId);

/**
 * Why an acceptance cannot rely on its follow-ups: it names one the monitor has not saved, or its
 * Review left a check for the user that no saved follow-up records. A check is recorded by the
 * follow-up saved under its own key for the Task, or by the one the decision's `coveredChecks`
 * names for it. Null when the decision may proceed.
 */
export const unsavedFollowUpRefusal = (
  decision: LocalTaskMonitorCoordinatorDecision,
  saved: readonly TaskMonitorFollowUpCoverage[],
  reviewChecks: { sourceTaskId: string; checks: readonly ReviewReportCheckLeftForUser[] } | null,
): string | null => {
  if (decision.action !== 'ACCEPT_TASK') {
    return null;
  }

  const savedById = new Map(saved.map((followUp) => [followUp.id, followUp]));
  const coveredChecks = decision.coveredChecks ?? [];
  const unsavedIds = [
    ...(decision.followUpIds ?? []),
    ...coveredChecks.map(({ followUpId }) => followUpId),
  ].filter((id, index, ids) => !savedById.has(id) && ids.indexOf(id) === index);

  const reasons: string[] = [];
  const sourceTaskId = reviewChecks?.sourceTaskId ?? '';
  for (const { key, check } of reviewChecks?.checks ?? []) {
    if (savedById.has(followUpIdFor(sourceTaskId, TaskMonitorFollowUpKind.CheckToRun, key))) {
      continue;
    }
    const covering = coveredChecks.find(({ checkKey }) => checkKey === key);
    const followUp = covering ? savedById.get(covering.followUpId) : undefined;
    if (!covering) {
      reasons.push(
        `the Review left "${key}" (${check}) for the user: record it with RECORD_FOLLOW_UP as CHECK_TO_RUN under that key, or name the follow-up that covers it in coveredChecks`,
      );
    } else if (followUp && !coversCheckFor(followUp, sourceTaskId)) {
      reasons.push(
        `follow-up "${followUp.id}" covers "${key}" but does not list this Task: add it with UPDATE_FOLLOW_UP`,
      );
    }
  }
  reasons.push(...unsavedIds.map((id) => `no follow-up "${id}" is saved on the monitor`));
  if (reasons.length === 0) {
    return null;
  }

  return `ACCEPT_TASK needs every check left unperformed saved first; ${reasons.join('; ')}. Then send ACCEPT_TASK again.`;
};

type ActivityTarget = {
  organizationId: string;
  projectId: string;
  conversationId: string;
  monitorId: string;
  logger: ServerLogger;
};

const postActivity = async (
  messagePoster: TaskMonitorFollowUpOwners['messagePoster'],
  target: ActivityTarget,
  followUpId: string,
  idempotencyKey: string,
  data: TaskMonitorSupervisionSystemMessageData,
): Promise<void> => {
  const { organizationId, projectId, conversationId, monitorId } = target;

  try {
    await messagePoster.createOutOfBand({
      organizationId,
      projectId,
      conversationId,
      dto: {
        projectId: toOpenApiProjectId(projectId),
        type: MessageType.System,
        status: MessageStatus.Completed,
        idempotencyKey,
        data,
      },
      // A repost must carry identical data to be dropped as a repeat, so no provider session.
      stamp: { providerSessionId: null, promptHandler: LocalPromptType.TaskMonitor },
    });
  } catch (error) {
    // The follow-up is saved and the user can read it; its activity entry must not hold the run.
    target.logger.error('task_monitor.follow_up.activity_post_failed', {
      taskMonitorId: monitorId,
      followUpId,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
};

const postFollowUpActivity = (
  messagePoster: TaskMonitorFollowUpOwners['messagePoster'],
  target: ActivityTarget,
  saved: TaskMonitorFollowUp,
): Promise<void> =>
  postActivity(
    messagePoster,
    target,
    saved.id,
    `task-monitor-follow-up:${target.monitorId}:${saved.id}`,
    {
      type: SystemMessageDataTypeEnum.TaskMonitorSupervision,
      agentIdentity: 'task-monitor-coordinator',
      outcome: 'FOLLOW_UP_RECORDED',
      response: saved.summary,
      followUpId: saved.id,
      followUpKind: saved.kind,
      summary: saved.summary,
      settledBy: saved.settledBy,
    },
  );

/**
 * Keyed by the update's identity, so each update posts once however often it is replayed. The entry
 * names the wording the update left, so it is posted only while no later update has changed it.
 */
const postFollowUpUpdateActivity = (
  messagePoster: TaskMonitorFollowUpOwners['messagePoster'],
  target: ActivityTarget,
  updated: TaskMonitorFollowUp,
  updateId: string,
  evidence: TaskMonitorFollowUpAddedEvidence,
): Promise<void> =>
  postActivity(
    messagePoster,
    target,
    updated.id,
    `task-monitor-follow-up-update:${target.monitorId}:${updated.id}:${updateId}`,
    {
      type: SystemMessageDataTypeEnum.TaskMonitorSupervision,
      agentIdentity: 'task-monitor-coordinator',
      outcome: 'FOLLOW_UP_UPDATED',
      response: updated.summary,
      followUpId: updated.id,
      followUpKind: updated.kind,
      summary: updated.summary,
      settledBy: updated.settledBy,
      sourceTaskId: evidence.sourceTaskId,
    },
  );

/**
 * One update's identity: the follow-up, the evidence with its Task, session and message, and the
 * wording it sets. Two updates differing in any of them are distinct; a replay is the same update.
 */
export const followUpUpdateId = (
  followUpId: string,
  update: Omit<TaskMonitorFollowUpUpdate, 'updateId'>,
): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        followUpId,
        update.evidence.sourceTaskId,
        update.evidence.agentSessionId ?? null,
        update.evidence.messageId ?? null,
        update.evidence.summary,
        update.summary ?? null,
        update.whyNotBlocking ?? null,
        update.settledBy ?? null,
      ]),
    )
    .digest('hex');

/**
 * Posts the recorded activity entry of every saved follow-up the monitor has not updated, so one
 * lost to a restart appears. An updated follow-up no longer holds what was recorded, so its entry
 * cannot be rebuilt identically. The platform drops repeats by idempotency key. It does not wait:
 * activity never holds an assessment.
 */
export const republishFollowUpActivity = (
  messagePoster: TaskMonitorFollowUpOwners['messagePoster'],
  target: ActivityTarget,
  followUps: readonly TaskMonitorFollowUp[],
): void => {
  for (const followUp of followUps) {
    if (followUp.updatedAt === undefined) {
      void postFollowUpActivity(messagePoster, target, followUp);
    }
  }
};

export const recordTaskMonitorFollowUp = async (
  owners: TaskMonitorFollowUpOwners,
  input: TaskMonitorFollowUpRecordingInput,
): Promise<string> => {
  const { event, evidence, organizationId, projectId } = input;
  const monitorId = evidence.monitor.id;
  const sourceTaskId = evidence.selectedTask.id;
  const agentSessionId = evidence.selectedSession?.id;
  const messageId = evidence.releasedTurn?.completedAssistantMessage?.messageId;

  const saved = await owners.monitors.recordFollowUp(
    { id: monitorId, organizationId, projectId },
    {
      id: followUpIdFor(sourceTaskId, event.kind, event.key),
      kind: event.kind,
      summary: event.summary,
      whyNotBlocking: event.whyNotBlocking,
      settledBy: event.settledBy,
      sourceTaskId,
      evidence: {
        summary: event.evidence,
        ...(agentSessionId ? { agentSessionId } : {}),
        ...(messageId ? { messageId } : {}),
      },
    },
  );

  await postFollowUpActivity(
    owners.messagePoster,
    {
      organizationId,
      projectId,
      conversationId: input.conversationId,
      monitorId,
      logger: input.logger,
    },
    saved,
  );

  return saved.id;
};

/** What the coordinator's update did: the follow-up it changed, or why it was refused. */
export type TaskMonitorFollowUpUpdateOutcome =
  | { status: 'updated' | 'unchanged'; followUpId: string }
  | { status: 'refused'; followUpId: string; reason: string };

/**
 * Updates the follow-up the coordinator names with what the selected Task showed, adding that Task
 * as a source. A refusal (the user resolved it, or a proposal points at it) is returned for the
 * coordinator to act on; it does not stop the run.
 */
export const updateTaskMonitorFollowUp = async (
  owners: TaskMonitorFollowUpOwners,
  input: TaskMonitorFollowUpRecordingInput<LocalTaskMonitorUpdateFollowUpEvent>,
): Promise<TaskMonitorFollowUpUpdateOutcome> => {
  const { event, evidence, organizationId, projectId } = input;
  const monitorId = evidence.monitor.id;
  const agentSessionId = evidence.selectedSession?.id;
  const messageId = evidence.releasedTurn?.completedAssistantMessage?.messageId;
  const added: TaskMonitorFollowUpAddedEvidence = {
    sourceTaskId: evidence.selectedTask.id,
    summary: event.evidence,
    ...(agentSessionId ? { agentSessionId } : {}),
    ...(messageId ? { messageId } : {}),
  };

  const content = {
    ...(event.summary ? { summary: event.summary } : {}),
    ...(event.whyNotBlocking ? { whyNotBlocking: event.whyNotBlocking } : {}),
    ...(event.settledBy ? { settledBy: event.settledBy } : {}),
    evidence: added,
  };
  const updateId = followUpUpdateId(event.followUpId, content);

  const result = await owners.monitors.updateFollowUp(
    { id: monitorId, organizationId, projectId },
    event.followUpId,
    { ...content, updateId },
  );
  if (result.status === 'refused') {
    return { status: 'refused', followUpId: event.followUpId, reason: result.reason };
  }

  // A replay of the latest update posts again, so an entry lost to a restart appears and a repeat
  // is dropped. A replay of an earlier one does not: the follow-up no longer holds its wording.
  if (result.followUp.updateIds?.at(-1) !== updateId) {
    return { status: result.status, followUpId: result.followUp.id };
  }
  await postFollowUpUpdateActivity(
    owners.messagePoster,
    {
      organizationId,
      projectId,
      conversationId: input.conversationId,
      monitorId,
      logger: input.logger,
    },
    result.followUp,
    updateId,
    added,
  );

  return { status: result.status, followUpId: result.followUp.id };
};
