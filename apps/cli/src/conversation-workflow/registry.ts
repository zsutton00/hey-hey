import type { ServerLogger } from '../server/logger';
import type { ConversationWorkflowDefinition } from './definition';

export class UnknownConversationWorkflowTypeError extends Error {
  public constructor(readonly workflowType: string) {
    super(`No conversation workflow is registered for type "${workflowType}".`);
    this.name = 'UnknownConversationWorkflowTypeError';
  }
}

/** The workflow types this CLI can run. */
export class ConversationWorkflowRegistry {
  private readonly definitions: ReadonlyMap<string, ConversationWorkflowDefinition>;

  public constructor(
    definitions: ReadonlyArray<ConversationWorkflowDefinition>,
    private readonly logger: ServerLogger,
  ) {
    this.definitions = new Map(
      definitions.map((definition) => [definition.workflowType, definition]),
    );
  }

  public get(workflowType: string): ConversationWorkflowDefinition | undefined {
    return this.definitions.get(workflowType);
  }

  public require(workflowType: string): ConversationWorkflowDefinition {
    const definition = this.get(workflowType);
    if (!definition) {
      const error = new UnknownConversationWorkflowTypeError(workflowType);
      this.logger.error('local.conversation_workflow.type_rejected', {
        workflowType,
        registeredTypes: [...this.definitions.keys()],
        error,
      });
      throw error;
    }

    return definition;
  }
}
