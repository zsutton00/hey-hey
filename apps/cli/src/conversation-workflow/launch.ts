import {
  ConversationWorkflowOwner,
  type AgentTriggerStartRun,
} from '@hey-hey/contracts/api/models';

import type { StartRunTriggerPayload } from '../server/conversation-dispatch/trigger-payload-schemas';
import type { ConversationWorkflowLaunchEntity } from './events';

/** What a verified start asks of a CLI workflow: which one, any text the person sent, and its focus. */
export interface CliWorkflowLaunch {
  readonly workflowType: string;
  readonly kickoffText?: string;
  readonly entity?: ConversationWorkflowLaunchEntity;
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

  const kickoff = payload.payload?.promptType === 'workflow_kickoff' ? payload.payload : undefined;
  const kickoffText = kickoff && kickoff.userMessage.length > 0 ? kickoff.userMessage : undefined;

  return {
    workflowType: payload.workflowName,
    ...(kickoffText !== undefined ? { kickoffText } : {}),
    ...(kickoff?.entity ? { entity: kickoff.entity } : {}),
  };
};
