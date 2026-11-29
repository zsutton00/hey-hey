import { LocalPromptType } from '@hey-hey/contracts/agent-bridge/models';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ConversationWorkflowOwner,
  WorkflowName,
} from '@hey-hey/contracts/api/models';

// CLI-owned workflow names and their ordinary follow-up prompts.
const CLI_WORKFLOW_FOLLOW_UP_PROMPTS: ReadonlyMap<string, LocalPromptType> =
  new Map([[WorkflowName.FeatureSync, LocalPromptType.coding_freeform]]);

export function getCliWorkflowFollowUpPrompt(
  workflowName: string | null | undefined,
): LocalPromptType | undefined {
  return workflowName == null
    ? undefined
    : CLI_WORKFLOW_FOLLOW_UP_PROMPTS.get(workflowName);
}

export function isCliSequencedWorkflow(
  workflowName: string | null | undefined,
): boolean {
  return getCliWorkflowFollowUpPrompt(workflowName) !== undefined;
}

/** Overrides the CLI workflow names for tests of the admission path. */
export const CLI_SEQUENCED_WORKFLOW_NAMES = Symbol(
  'CLI_SEQUENCED_WORKFLOW_NAMES',
);

/** Decides from the workflow name alone who sequences a conversation's workflow. */
@Injectable()
export class ConversationWorkflowOwnership {
  constructor(
    @Optional()
    @Inject(CLI_SEQUENCED_WORKFLOW_NAMES)
    private readonly cliSequenced: ReadonlySet<string> = new Set(
      CLI_WORKFLOW_FOLLOW_UP_PROMPTS.keys(),
    ),
  ) {}

  /** `CLI` when the CLI sequences it; undefined when the workflow service does. */
  ownerOf(
    workflowName: string | null | undefined,
  ): ConversationWorkflowOwner | undefined {
    if (workflowName == null || !this.cliSequenced.has(workflowName)) {
      return undefined;
    }

    return ConversationWorkflowOwner.Cli;
  }
}
