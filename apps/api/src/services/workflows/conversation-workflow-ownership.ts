import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ConversationWorkflowOwner,
  WorkflowName,
} from '@hey-hey/contracts/api/models';

/**
 * Workflows the CLI sequences. Every other workflow runs on the workflow
 * service. A workflow joins this set in the same change that gives the CLI its
 * definition, so the launch and every later answer agree on who owns it.
 */
export const CLI_SEQUENCED_WORKFLOWS: ReadonlySet<WorkflowName> =
  new Set<WorkflowName>([WorkflowName.FeatureSync]);

/** Whether the CLI sequences this workflow, so no workflow-service run backs it. */
export function isCliSequencedWorkflow(
  workflowName: string | null | undefined,
): boolean {
  return [...CLI_SEQUENCED_WORKFLOWS].some((name) => name === workflowName);
}

/** Overrides {@link CLI_SEQUENCED_WORKFLOWS}; tests use it to run the CLI path. */
export const CLI_SEQUENCED_WORKFLOW_NAMES = Symbol(
  'CLI_SEQUENCED_WORKFLOW_NAMES',
);

/** Decides from the workflow name alone who sequences a conversation's workflow. */
@Injectable()
export class ConversationWorkflowOwnership {
  constructor(
    @Optional()
    @Inject(CLI_SEQUENCED_WORKFLOW_NAMES)
    private readonly cliSequenced: ReadonlySet<string> = CLI_SEQUENCED_WORKFLOWS,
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
