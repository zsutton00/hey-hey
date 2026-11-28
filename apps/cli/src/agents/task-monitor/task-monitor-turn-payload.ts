import type { TaskMonitorPromptPayload } from '@hey-hey/contracts/agent-bridge';
import type { TaskMonitorConversationPromptPayload } from '../../shared/agent-bridge-contract/contract';
import type { TaskMonitorCanonicalEvidence } from './task-monitor-evidence';
import type { TaskMonitorAgentAnswer } from './state-machine/events';

/** A coordination or permission turn's payload after prepare. */
export type TaskMonitorDecisionPromptInput = TaskMonitorPromptPayload & {
  _canonicalEvidence?: TaskMonitorCanonicalEvidence;
};

/** The payload of any turn the Task Monitor coordinator handler runs. */
export type TaskMonitorPromptInput =
  | TaskMonitorDecisionPromptInput
  | TaskMonitorConversationPromptPayload;

export const isConversationInput = (
  input: TaskMonitorPromptInput | undefined,
): input is TaskMonitorConversationPromptPayload =>
  input !== undefined && 'mode' in input && input.mode === 'CONVERSATION';

/** What one coordinator turn may decide, read from its trigger. */
export interface TaskMonitorCoordinatorTurn {
  readonly monitorId: string;
  readonly cause: TaskMonitorPromptPayload['cause'] | null;
  readonly coordinatorAttemptId: string | null;
  /** Null for a conversation turn, which decides nothing. */
  readonly answer: TaskMonitorAgentAnswer | null;
}

export const taskMonitorCoordinatorTurn = (
  payload: TaskMonitorPromptInput,
): TaskMonitorCoordinatorTurn => {
  if (isConversationInput(payload)) {
    return {
      monitorId: payload.taskMonitorId,
      cause: null,
      coordinatorAttemptId: null,
      answer: null,
    };
  }

  const request = payload.monitoredPermissionRequest;
  const answer: TaskMonitorAgentAnswer | null =
    payload.cause === 'PERMISSION_REQUEST'
      ? request
        ? {
            kind: 'PERMISSION',
            interventionId: request.interventionId,
            fingerprint: request.fingerprint,
          }
        : null
      : { kind: 'SUPERVISION', correlationId: payload.correlationId };

  return {
    monitorId: payload.monitorId,
    cause: payload.cause,
    coordinatorAttemptId: payload.coordinatorAttemptId ?? null,
    answer,
  };
};
