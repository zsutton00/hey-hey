import {
  EntityType,
  LocalPromptType,
  SessionRole,
  type RunCreatePayloadExternalRecordAgent,
} from '@hey-hey/contracts/agent-bridge';
import type { AgenticSession } from '../../session/types';
import {
  assertConversationSubjectMatchesRun,
  type EntityConversationHandler,
} from '../entity-conversation/entity-conversation.handler';
import {
  defaultAddUserMessage,
  type PromptTypeHandlerContext,
  type PromptTypeHandlerDeps,
  type UserLaunchablePromptTypeHandler,
} from '../prompt-type-handler';
import {
  buildExternalRecordAgentPrompt,
  readLoadedExternalRecord,
} from '../prompts/external-record-agent';
import { reportChangedFilesTool } from '../submission-tools/report-changed-files-tool';
import { requestAgentSessionServiceScopeTool } from '../service-scope-request/service-scope-tool';
import { requestAgentSessionWorktreeAttachTool } from '../worktree-attach-request/worktree-attach-tool';
import type { WorkflowAboutReader } from '../submission-tools/search-messages-proxy';

export class ExternalRecordAgentHandler implements UserLaunchablePromptTypeHandler<RunCreatePayloadExternalRecordAgent> {
  public readonly id = LocalPromptType.ExternalRecordAgent;
  public readonly promptType = LocalPromptType.ExternalRecordAgent;
  public readonly sessionRole = SessionRole.Research;
  public readonly service = 'optional';
  public readonly launchEntity = 'required';
  public readonly implementationReadiness = 'none';
  public readonly runnerKind = 'provider_session';
  public readonly providerSessionCountsForContext = true;
  public readonly reports = [];
  public readonly mcpToolUseCase = 'general';
  public readonly additionalAllowedTools = ['get_external_record_current_source'];
  public readonly addUserMessage = defaultAddUserMessage;
  public readonly submissionTools: EntityConversationHandler['submissionTools'];

  public constructor(
    private readonly workflowAboutReader: WorkflowAboutReader,
    conversationTools: EntityConversationHandler['submissionTools'],
  ) {
    // Discussion only: no repository access, and so no changed files to report.
    const repositoryWorkTools: EntityConversationHandler['submissionTools'] = [
      reportChangedFilesTool,
      requestAgentSessionServiceScopeTool,
      requestAgentSessionWorktreeAttachTool,
    ];
    this.submissionTools = conversationTools.filter((tool) => !repositoryWorkTools.includes(tool));
  }

  public async prepare(
    run: AgenticSession,
    payload: RunCreatePayloadExternalRecordAgent,
    deps: PromptTypeHandlerDeps,
    context?: PromptTypeHandlerContext,
  ) {
    const record = readLoadedExternalRecord(context?.loadedEntityContext);
    const entity = run.entity;
    if (
      entity?.entityType !== EntityType.ExternalRecord ||
      payload.entity.entityType !== entity.entityType ||
      payload.entity.entityId !== entity.entityId ||
      record?.id !== entity.entityId
    ) {
      deps.logger.error('external_record_agent.prepare.scope_conflict', {
        runId: run.agentic_session_id,
        runEntity: entity,
        payloadEntity: payload.entity,
        loadedRecordId: record?.id,
      });
      throw new Error(
        'External Record payload or loaded context conflicts with the persisted Run.',
      );
    }

    await assertConversationSubjectMatchesRun(run, this.workflowAboutReader, deps, entity);
    return { payload };
  }

  public async validateProviderSessionResume(
    run: AgenticSession,
    deps: PromptTypeHandlerDeps,
  ): Promise<void> {
    const entity = run.entity;
    const { organizationId, projectId, agentSessionId } = run.contextMetadata ?? {};
    const conversationId = run.conversationId;
    if (
      entity?.entityType !== EntityType.ExternalRecord ||
      !organizationId ||
      !projectId ||
      !agentSessionId ||
      !conversationId
    ) {
      throw new Error(
        'External Record resume requires a persisted Run, Agent Session and conversation binding.',
      );
    }

    await assertConversationSubjectMatchesRun(run, this.workflowAboutReader, deps, entity);
    await deps.startupPromptInput.validateExternalRecordSessionBinding({
      runEntity: entity,
      organizationId,
      projectId,
      agentSessionId,
      conversationId,
      readRestriction: deps.readRestriction,
    });
  }

  public buildPrompt(
    _payload: RunCreatePayloadExternalRecordAgent,
    context?: PromptTypeHandlerContext,
  ): string {
    return buildExternalRecordAgentPrompt(readLoadedExternalRecord(context?.loadedEntityContext));
  }
}
