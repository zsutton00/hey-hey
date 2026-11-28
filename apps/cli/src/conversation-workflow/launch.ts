import {
  ConversationWorkflowOwner,
  type AgentTriggerStartRun,
} from '@hey-hey/contracts/api/models';

import type { StartRunTriggerPayload } from '../server/conversation-dispatch/trigger-payload-schemas';

/** What a verified start asks of a CLI workflow: which one, and any text the person sent. */
export interface CliWorkflowLaunch {
  readonly workflowType: string;
  readonly kickoffText?: string;
}

/**
 * The CLI workflow a verified start names, or null for an ordinary or
 * workflow-service launch. The API stamps the owner on the signed envelope.
 * Empty kickoff text counts as none: a workflow whose first step needs no
 * prompt starts without it.
 */
export const readCliWorkflowLaunch = (
  workflowOwner: AgentTriggerStartRun['workflowOwner'],
  payload: StartRunTriggerPayload,
): CliWorkflowLaunch | null => {
  if (workflowOwner !== ConversationWorkflowOwner.Cli || payload.workflowName === undefined) {
    return null;
  }

  const kickoff = payload.payload;
  const kickoffText =
    kickoff?.promptType === 'workflow_kickoff' && kickoff.userMessage.length > 0
      ? kickoff.userMessage
      : undefined;

  return {
    workflowType: payload.workflowName,
    ...(kickoffText !== undefined ? { kickoffText } : {}),
  };
};
