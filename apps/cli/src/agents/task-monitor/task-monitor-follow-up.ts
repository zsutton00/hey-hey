/**
 * Saves a follow-up the coordinator reports and names it in the coordinator's activity. The
 * follow-up's identity comes from its source Task, kind and wording, and its activity Message
 * from that identity, so a replay saves and posts each once.
 */

import { createHash } from 'node:crypto';
import Ajv from 'ajv';
import { taskMonitorEventToolInputJsonSchema } from '@hey-hey/contracts/agent-bridge/custom/task-monitor-contract.schema';
import {
  LocalPromptType,
  type LocalTaskMonitorRecordFollowUpEvent,
} from '@hey-hey/contracts/agent-bridge';
import {
  MessageStatus,
  MessageType,
  SystemMessageDataTypeEnum,
  type TaskMonitorFollowUp,
  type TaskMonitorSupervisionSystemMessageData,
} from '@hey-hey/contracts/api/models';

import type { MessagePoster } from '../../run/message-poster';
import type { ServerLogger } from '../../server/logger';
import type { TaskMonitorStartRuntime } from '../../server/task-monitor-start';
import { toOpenApiProjectId } from '../../shared/api/identifierAdapters';
import type { TaskMonitorCanonicalEvidence } from './task-monitor-evidence';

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
  readonly monitors: Pick<TaskMonitorStartRuntime, 'recordFollowUp'>;
  readonly messagePoster: Pick<MessagePoster, 'createOutOfBand'>;
}

export interface TaskMonitorFollowUpRecordingInput {
  readonly event: LocalTaskMonitorRecordFollowUpEvent;
  readonly evidence: TaskMonitorCanonicalEvidence;
  readonly organizationId: string;
  readonly projectId: string;
  /** The coordinator's conversation, where the activity is shown. */
  readonly conversationId: string;
  readonly providerSessionId: string | null;
  readonly logger: ServerLogger;
}

const followUpIdFor = (
  sourceTaskId: string,
  { kind, summary }: LocalTaskMonitorRecordFollowUpEvent,
): string => {
  const wording = summary.trim().replace(/\s+/gu, ' ').toLowerCase();

  return createHash('sha256')
    .update(JSON.stringify([sourceTaskId, kind, wording]))
    .digest('hex');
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

  const saved: TaskMonitorFollowUp = await owners.monitors.recordFollowUp(
    { id: monitorId, organizationId, projectId },
    {
      id: followUpIdFor(sourceTaskId, event),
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
    await owners.messagePoster.createOutOfBand({
      organizationId,
      projectId,
      conversationId: input.conversationId,
      dto: {
        projectId: toOpenApiProjectId(projectId),
        type: MessageType.System,
        status: MessageStatus.Completed,
        idempotencyKey: `task-monitor-follow-up:${monitorId}:${saved.id}`,
        data,
      },
      stamp: {
        providerSessionId: input.providerSessionId,
        promptHandler: LocalPromptType.TaskMonitor,
      },
    });
  } catch (error) {
    // The follow-up is saved and the user can read it; its activity entry must not hold the run.
    input.logger.error('task_monitor.follow_up.activity_post_failed', {
      taskMonitorId: monitorId,
      followUpId: saved.id,
      reason: error instanceof Error ? error.message : String(error),
    });
  }

  return saved.id;
};
