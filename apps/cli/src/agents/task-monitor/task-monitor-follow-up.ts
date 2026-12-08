/**
 * Saves a follow-up the coordinator reports and names it in the coordinator's activity. The
 * follow-up's identity comes from its source Task, kind and the coordinator's key, and its activity
 * Message from that identity, so a replay saves and posts each once. An acceptance may rely only on
 * saved follow-ups.
 */

import Ajv from 'ajv';
import { taskMonitorEventToolInputJsonSchema } from '@hey-hey/contracts/agent-bridge/custom/task-monitor-contract.schema';
import {
  LocalPromptType,
  type LocalTaskMonitorCoordinatorDecision,
  type LocalTaskMonitorRecordFollowUpEvent,
} from '@hey-hey/contracts/agent-bridge';
import {
  MessageStatus,
  MessageType,
  ReportType,
  SystemMessageDataTypeEnum,
  TaskMonitorFollowUpKind,
  type ReviewReportCheckLeftForUser,
  type TaskMonitorFollowUp,
  type TaskMonitorSupervisionSystemMessageData,
} from '@hey-hey/contracts/api/models';

import type { MessagePoster } from '../../run/message-poster';
import type { ServerLogger } from '../../server/logger';
import type { TaskMonitorStartRuntime } from '../../server/task-monitor-start';
import { toOpenApiProjectId } from '../../shared/api/identifierAdapters';
import type {
  TaskMonitorCanonicalEvidence,
  TaskMonitorReportEvidence,
} from './task-monitor-evidence';

/** The follow-up half of the tool's generated `event` union; the other half is the decisions. */
export const taskMonitorFollowUpEventJsonSchema =
  taskMonitorEventToolInputJsonSchema.properties.event.oneOf[1];

export const RECORD_FOLLOW_UP = 'RECORD_FOLLOW_UP';

const validateFollowUpEvent = new Ajv({
  allErrors: true,
  strict: false,
}).compile<LocalTaskMonitorRecordFollowUpEvent>(taskMonitorFollowUpEventJsonSchema);

export const isTaskMonitorFollowUpEvent = (
  value: unknown,
): value is LocalTaskMonitorRecordFollowUpEvent => validateFollowUpEvent(value);

export interface TaskMonitorFollowUpOwners {
  readonly monitors: Pick<TaskMonitorStartRuntime, 'recordFollowUp' | 'readMonitor'>;
  readonly messagePoster: Pick<MessagePoster, 'createOutOfBand'>;
  /** Reads a released Review Report by ID, throwing when its payload cannot be used. */
  readonly readReview: (input: {
    organizationId: string;
    projectId: string;
    reportId: string;
  }) => Promise<TaskMonitorReportEvidence>;
}

export interface TaskMonitorFollowUpRecordingInput {
  readonly event: LocalTaskMonitorRecordFollowUpEvent;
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
 * Why an acceptance cannot rely on its follow-ups: it names one the monitor has not saved, or its
 * Review left a check for the user that has none. Null when the decision may proceed.
 */
export const unsavedFollowUpRefusal = (
  decision: LocalTaskMonitorCoordinatorDecision,
  savedIds: ReadonlySet<string>,
  reviewChecks: { sourceTaskId: string; checks: readonly ReviewReportCheckLeftForUser[] } | null,
): string | null => {
  if (decision.action !== 'ACCEPT_TASK') {
    return null;
  }

  const unsavedIds = (decision.followUpIds ?? []).filter((id) => !savedIds.has(id));
  const unrecordedChecks = reviewChecks
    ? reviewChecks.checks.filter(
        ({ key }) =>
          !savedIds.has(
            followUpIdFor(reviewChecks.sourceTaskId, TaskMonitorFollowUpKind.CheckToRun, key),
          ),
      )
    : [];
  if (unsavedIds.length === 0 && unrecordedChecks.length === 0) {
    return null;
  }

  const reasons = [
    ...unrecordedChecks.map(
      ({ key, check }) =>
        `the Review left "${key}" (${check}) for the user: record it with RECORD_FOLLOW_UP as CHECK_TO_RUN under that key`,
    ),
    ...unsavedIds.map((id) => `no follow-up "${id}" is saved on the monitor`),
  ];

  return `ACCEPT_TASK needs every check left unperformed saved first; ${reasons.join('; ')}. Then send ACCEPT_TASK again.`;
};

const postFollowUpActivity = async (
  messagePoster: TaskMonitorFollowUpOwners['messagePoster'],
  target: {
    organizationId: string;
    projectId: string;
    conversationId: string;
    monitorId: string;
    logger: ServerLogger;
  },
  saved: TaskMonitorFollowUp,
): Promise<void> => {
  const { organizationId, projectId, conversationId, monitorId } = target;
  const data: TaskMonitorSupervisionSystemMessageData = {
    type: SystemMessageDataTypeEnum.TaskMonitorSupervision,
    agentIdentity: 'task-monitor-coordinator',
    outcome: 'FOLLOW_UP_RECORDED',
    response: saved.summary,
    followUpId: saved.id,
    followUpKind: saved.kind,
    summary: saved.summary,
    settledBy: saved.settledBy,
  };

  try {
    await messagePoster.createOutOfBand({
      organizationId,
      projectId,
      conversationId,
      dto: {
        projectId: toOpenApiProjectId(projectId),
        type: MessageType.System,
        status: MessageStatus.Completed,
        idempotencyKey: `task-monitor-follow-up:${monitorId}:${saved.id}`,
        data,
      },
      // A repost must carry identical data to be dropped as a repeat, so no provider session.
      stamp: { providerSessionId: null, promptHandler: LocalPromptType.TaskMonitor },
    });
  } catch (error) {
    // The follow-up is saved and the user can read it; its activity entry must not hold the run.
    target.logger.error('task_monitor.follow_up.activity_post_failed', {
      taskMonitorId: monitorId,
      followUpId: saved.id,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
};

/**
 * Posts the activity entry of every saved follow-up, so one lost to a restart appears. The platform
 * drops repeats by idempotency key. It does not wait: activity never holds an assessment.
 */
export const republishFollowUpActivity = (
  messagePoster: TaskMonitorFollowUpOwners['messagePoster'],
  target: Parameters<typeof postFollowUpActivity>[1],
  followUps: readonly TaskMonitorFollowUp[],
): void => {
  for (const followUp of followUps) {
    void postFollowUpActivity(messagePoster, target, followUp);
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
