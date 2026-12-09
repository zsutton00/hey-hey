import { restrictedConfiguration } from '../../shared/api/read-restriction';
import type { ReadRestriction } from '@hey-hey/contracts/api/models';
import { isAxiosError } from 'axios';
import { z } from 'zod';
import {
  AgentSessionsApi,
  ConversationsApi,
  DesignDocsApi,
  EntityContextApi,
  IntegrationsApi,
  ProjectsApi,
  TasksApi,
} from '@hey-hey/contracts/api';
import {
  DesignDocTemplate,
  ExternalRecordDto,
  GitHubIssueLocator,
  GitHubPullRequestLocator,
  AgentSessionConfigExternalRecordAgentV1,
  EntityType as CanonicalEntityType,
  ProjectStatus,
  TaskSource,
  type AgentSessionDto,
  type DesignDocResponseDto,
  type FullEntityContextDto,
  type ProjectResponseDto,
  type MessageResponseDto,
  type SystemMessageData,
  type TaskResponseDto,
  type UserMessageData,
} from '@hey-hey/contracts/api/models';
import { Configuration } from '@hey-hey/contracts/api/configuration';
import type { RunEntityReference } from '../../shared/agent-bridge-contract/contract';
import { RunEntityReferenceEntityTypeEnum as RunEntityType } from '@hey-hey/contracts/agent-bridge';
import type { ServerLogger } from '../../server/logger';
import type { SubmissionToolAuth } from '../submission-tools/submission-tool-auth';
import type { EntityContextApiClient } from '../submission-tools/search-messages-proxy';
import { projectAgentSessionTranscript } from './conversation-transcript';
import type { CurrentEntityDto, LoadedEntityPromptContext } from './types';
import {
  describeCause,
  readFailure,
  SessionPreparationError,
  UNSUPPORTED_ITEM_RECOVERY,
  unusableData,
} from '../../run/preparation-failure';

const externalRecordSchema = z.custom<ExternalRecordDto>(
  (value) =>
    z
      .object({
        id: z.string().uuid(),
        organizationId: z.string().uuid(),
        projectId: z.string().uuid(),
        provider: z.nativeEnum(ExternalRecordDto.ProviderEnum),
        recordType: z.nativeEnum(ExternalRecordDto.RecordTypeEnum),
        revision: z.string().regex(/^[1-9][0-9]*$/u),
        displayLabel: z.string(),
        integrationId: z.string().min(1),
        externalIdentity: z.string().min(1),
        sourceUrl: z.string().url(),
        observedAt: z.string().datetime({ offset: true }),
        sourceUpdatedAt: z.string().datetime({ offset: true }).optional(),
        schemaVersion: z.number().int().positive(),
        locator: z.discriminatedUnion('type', [
          z.object({
            type: z.literal(GitHubPullRequestLocator.TypeEnum.GithubPullRequest),
            repositoryName: z.string().min(1),
            pullRequestNumber: z.number().int().positive(),
          }),
          z.object({
            type: z.literal(GitHubIssueLocator.TypeEnum.GithubIssue),
            repositoryName: z.string().min(1),
            issueNumber: z.number().int().positive(),
          }),
        ]),
      })
      .safeParse(value).success,
);

type StartupContextClient = EntityContextApiClient &
  Partial<Pick<IntegrationsApi, 'findOneExternalRecord'>>;

const agentSessionIdentitySchema = z.object({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  projectId: z.string().min(1),
  conversationId: z.string().min(1).nullable(),
});

const messageDataSchema = z.custom<SystemMessageData | UserMessageData>(
  (value) => typeof value === 'object' && value !== null,
);

const conversationShapeSchema = z.object({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  projectId: z.string().min(1),
  workflowAboutId: z.string().min(1).optional(),
  workflowAboutType: z.string().min(1).optional(),
});

const transcriptMessagesSchema = z.array(
  z.object({
    id: z.string().min(1),
    type: z.enum(['SYSTEM', 'USER']),
    conversationId: z.string().min(1),
    createdAt: z.string().min(1),
    data: messageDataSchema,
  }),
);

const authoritativeResponseEnvelopeSchema = z.object({
  success: z.boolean(),
});

const projectEntityFieldsSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    organizationId: z.string().min(1),
    status: z.nativeEnum(ProjectStatus),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .passthrough();

const projectEntitySchema = z.custom<ProjectResponseDto>(
  (value) => projectEntityFieldsSchema.safeParse(value).success,
);

const designDocEntityFieldsSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    template: z.nativeEnum(DesignDocTemplate),
    status: z.string().min(1),
    organizationId: z.string().min(1),
    tags: z.array(z.string()),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .passthrough();

const designDocEntitySchema = z.custom<DesignDocResponseDto>(
  (value) => designDocEntityFieldsSchema.safeParse(value).success,
);

const workItemEntityFieldsSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    type: z.string().min(1),
    organizationId: z.string().min(1),
    projectId: z.string().min(1),
    status: z.string().min(1),
    source: z.nativeEnum(TaskSource),
  })
  .passthrough();

export const workItemEntitySchema = z.custom<TaskResponseDto>(
  (value) => workItemEntityFieldsSchema.safeParse(value).success,
);

const canonicalContextFieldsSchema = z
  .object({
    entityId: z.string().min(1),
    entityType: z.nativeEnum(CanonicalEntityType),
    displayName: z.string().min(1),
    createdAt: z.string().min(1),
  })
  .passthrough();

export const canonicalContextSchema = z.custom<FullEntityContextDto>(
  (value) => canonicalContextFieldsSchema.safeParse(value).success,
);

export interface EntityContextLoaderOptions {
  auth: SubmissionToolAuth;
  apiBaseUrl: string;
  logger: ServerLogger;
  createClient?: (accessToken: string, readRestriction?: ReadRestriction) => StartupContextClient;
}

export interface EntityContextLoaderInput {
  runEntity: RunEntityReference;
  agentSessionId?: string;
  conversationId?: string;
  organizationId: string;
  projectId: string;
  /** The Run's read restriction; every platform read this load makes carries it. */
  readRestriction?: ReadRestriction | undefined;
}

const isAgentSessionEntity = (
  entityType: RunEntityReference['entityType'],
): entityType is typeof RunEntityType.AgentSession => entityType === RunEntityType.AgentSession;

const isWorkItemEntity = (
  entityType: RunEntityReference['entityType'],
): entityType is typeof RunEntityType.Task => entityType === RunEntityType.Task;

const isSupportedFocalEntity = (entityType: RunEntityReference['entityType']): boolean =>
  entityType === RunEntityType.Project ||
  entityType === RunEntityType.DesignDoc ||
  entityType === RunEntityType.ExternalRecord ||
  isWorkItemEntity(entityType);

const canonicalEntityTypeFor = (
  entityType: RunEntityReference['entityType'],
):
  | typeof CanonicalEntityType.Project
  | typeof CanonicalEntityType.DesignDoc
  | typeof CanonicalEntityType.AgentSession
  | typeof CanonicalEntityType.ExternalRecord
  | typeof CanonicalEntityType.Task => {
  if (entityType === RunEntityType.ExternalRecord) return CanonicalEntityType.ExternalRecord;
  if (entityType === RunEntityType.Project) return CanonicalEntityType.Project;
  if (entityType === RunEntityType.DesignDoc) return CanonicalEntityType.DesignDoc;
  if (entityType === RunEntityType.AgentSession) return CanonicalEntityType.AgentSession;
  return CanonicalEntityType.Task;
};

/** Plain names for the reads `parseAuthoritativeResponse` validates. */
const SUBJECTS = {
  project: 'project',
  design_doc: 'design doc',
  work_item: 'task',
  canonical_context: 'context',
  external_record: 'External Record',
  external_record_agent_session: 'Agent Session',
} as const;

export class EntityContextLoader {
  private readonly auth: SubmissionToolAuth;
  private readonly logger: ServerLogger;
  private readonly createClient: (
    accessToken: string,
    readRestriction?: ReadRestriction,
  ) => StartupContextClient;

  public constructor(options: EntityContextLoaderOptions) {
    this.auth = options.auth;
    this.logger = options.logger;
    this.createClient =
      options.createClient ??
      ((accessToken: string, readRestriction?: ReadRestriction): StartupContextClient => {
        const configuration = restrictedConfiguration(
          {
            accessToken,
            basePath: options.apiBaseUrl,
          },
          readRestriction,
        );
        const conversationsClient = new ConversationsApi(configuration);
        const agentSessionsClient = new AgentSessionsApi(configuration);
        const designDocsClient = new DesignDocsApi(configuration);
        const entityContextClient = new EntityContextApi(configuration);
        const projectsClient = new ProjectsApi(configuration);
        const tasksClient = new TasksApi(configuration);
        const integrationsClient = new IntegrationsApi(configuration);
        return {
          findOneExternalRecord: (request) => integrationsClient.findOneExternalRecord(request),
          getConversation: (request) => conversationsClient.getConversation(request),
          getMessages: (request) => conversationsClient.getMessages(request),
          findOneProject: (request) => projectsClient.findOneProject(request),
          getAgentSession: (request) => agentSessionsClient.getAgentSession(request),
          organizationsOrganizationIdDesignDocsDesignDocIdGet: (request) =>
            designDocsClient.getDesignDoc(request),
          getEntityContext: (request) => entityContextClient.getEntityContext(request),
          organizationsOrganizationIdProjectsProjectIdTasksTaskIdGet: (request) =>
            tasksClient.organizationsOrganizationIdProjectsProjectIdTasksTaskIdGet(request),
        };
      });
  }

  public async load(input: EntityContextLoaderInput): Promise<LoadedEntityPromptContext> {
    this.logger.debug('entity_context.load.started', {
      entityType: input.runEntity.entityType,
      entityId: input.runEntity.entityId,
      organizationId: input.organizationId,
      projectId: input.projectId,
    });

    if (!isAgentSessionEntity(input.runEntity.entityType)) {
      if (!isSupportedFocalEntity(input.runEntity.entityType)) {
        this.logger.error('entity_context.load.unsupported_focal_entity', {
          entityType: input.runEntity.entityType,
          entityId: input.runEntity.entityId,
        });
        throw new SessionPreparationError(
          'Sessions cannot start from this type of item.',
          UNSUPPORTED_ITEM_RECOVERY,
        );
      }

      this.logger.debug('entity_context.load.generic_entity', {
        entityType: input.runEntity.entityType,
        entityId: input.runEntity.entityId,
      });
      return this.loadAuthoritativeEntityContext(input);
    }

    if (!input.organizationId.trim() || !input.projectId.trim()) {
      this.logger.error('entity_context.load.scope_missing', {
        hasOrganizationId: Boolean(input.organizationId.trim()),
        hasProjectId: Boolean(input.projectId.trim()),
        entityId: input.runEntity.entityId,
      });
      throw new SessionPreparationError('This session is missing its organization or project.');
    }

    let accessToken: string;
    try {
      accessToken = await this.auth.getAccessToken();
    } catch (error) {
      this.logger.error('entity_context.load.auth_failed', {
        entityId: input.runEntity.entityId,
        ...describeCause(error),
      });
      throw error;
    }

    const client = this.createClient(accessToken, input.readRestriction);
    let sessionResponse: Awaited<ReturnType<EntityContextApiClient['getAgentSession']>>;
    try {
      sessionResponse = await client.getAgentSession({
        organizationId: input.organizationId,
        projectId: input.projectId,
        agentSessionId: input.runEntity.entityId,
      });
    } catch (error) {
      this.logger.error('entity_context.load.agent_session_read_failed', {
        entityId: input.runEntity.entityId,
        organizationId: input.organizationId,
        projectId: input.projectId,
        ...describeCause(error),
      });
      throw this.readFailed(error, 'the session');
    }

    const agentSession = sessionResponse.data?.data;
    if (!agentSession || !agentSessionIdentitySchema.safeParse(agentSession).success) {
      this.logger.error('entity_context.load.agent_session_malformed', {
        entityId: input.runEntity.entityId,
        hasData: Boolean(agentSession),
      });
      throw unusableData('session');
    }

    this.assertAgentSessionIdentity(agentSession, input);
    const context = await this.readCanonicalContext(
      client,
      input,
      CanonicalEntityType.AgentSession,
    );
    this.assertCanonicalContextIdentity(context, input, CanonicalEntityType.AgentSession);
    const conversationId = agentSession.conversationId;
    if (!conversationId) {
      this.logger.error('entity_context.load.conversation_missing', {
        entityId: agentSession.id,
      });
      throw new SessionPreparationError(
        'This session has no conversation.',
        UNSUPPORTED_ITEM_RECOVERY,
      );
    }

    let conversationResponse: Awaited<ReturnType<EntityContextApiClient['getConversation']>>;
    try {
      conversationResponse = await client.getConversation({
        organizationId: input.organizationId,
        projectId: input.projectId,
        conversationId,
      });
    } catch (error) {
      this.logger.error('entity_context.load.conversation_read_failed', {
        entityId: agentSession.id,
        conversationId,
        ...describeCause(error),
      });
      throw this.readFailed(error, "the session's conversation");
    }

    const conversation = conversationResponse.data?.data;
    if (!conversation || !conversationShapeSchema.safeParse(conversation).success) {
      this.logger.error('entity_context.load.conversation_malformed', {
        entityId: agentSession.id,
        conversationId,
        hasData: Boolean(conversation),
      });
      throw unusableData('conversation');
    }

    this.assertAttachedConversationIdentity(conversation, input, conversationId);
    this.logger.debug('entity_context.load.conversation_attached', {
      entityId: agentSession.id,
      conversationId,
      workflowAboutId: conversation.workflowAboutId ?? null,
      workflowAboutType: conversation.workflowAboutType ?? null,
    });
    const messages = await this.readTranscriptMessages(client, input, conversationId);
    const transcript = projectAgentSessionTranscript(messages);

    this.logger.info('entity_context.load.succeeded', {
      entityId: agentSession.id,
      conversationId,
      transcriptEntryCount: transcript.length,
    });

    return {
      kind: 'agent_session',
      focalEntity: input.runEntity,
      entity: agentSession,
      context,
      agentSession,
      conversationId,
      transcript,
    };
  }

  private readFailed(error: unknown, subject: string): SessionPreparationError {
    return readFailure(error, subject, this.auth.signInInstruction);
  }

  private async readTranscriptMessages(
    client: EntityContextApiClient,
    input: EntityContextLoaderInput,
    conversationId: string,
  ): Promise<MessageResponseDto[]> {
    this.logger.debug('entity_context.load.messages_read', { conversationId });
    let messageResponse: Awaited<ReturnType<EntityContextApiClient['getMessages']>>;
    try {
      messageResponse = await client.getMessages({
        organizationId: input.organizationId,
        projectId: input.projectId,
        conversationId,
        includeProposals: false,
        includeReports: false,
      });
    } catch (error) {
      this.logger.error('entity_context.load.messages_read_failed', {
        conversationId,
        ...describeCause(error),
      });
      throw this.readFailed(error, "the session's messages");
    }
    const data = messageResponse.data.data;
    const messages = Array.isArray(data) ? data : data?.messages;
    if (
      !messages ||
      !transcriptMessagesSchema.safeParse(messages).success ||
      messages.some((message) => message.conversationId !== conversationId)
    ) {
      this.logger.error('entity_context.load.messages_malformed', { conversationId });
      throw unusableData('message');
    }
    return messages;
  }

  private async loadAuthoritativeEntityContext(
    input: EntityContextLoaderInput,
  ): Promise<LoadedEntityPromptContext> {
    if (!input.runEntity.entityId.trim()) {
      this.logger.error('entity_context.load.focal_entity_id_missing', {
        entityType: input.runEntity.entityType,
      });
      throw new SessionPreparationError('This session is missing the item it started from.');
    }

    if (!input.organizationId.trim() || !input.projectId.trim()) {
      this.logger.error('entity_context.load.scope_missing', {
        hasOrganizationId: Boolean(input.organizationId.trim()),
        hasProjectId: Boolean(input.projectId.trim()),
        entityId: input.runEntity.entityId,
      });
      throw new SessionPreparationError('This session is missing its organization or project.');
    }

    let accessToken: string;
    try {
      accessToken = await this.auth.getAccessToken();
    } catch (error) {
      this.logger.error('entity_context.load.auth_failed', {
        entityType: input.runEntity.entityType,
        entityId: input.runEntity.entityId,
        ...describeCause(error),
      });
      throw error;
    }

    const client = this.createClient(accessToken, input.readRestriction);
    const entity = await this.readCurrentEntity(client, input);
    if (input.runEntity.entityType !== RunEntityType.ExternalRecord) {
      this.assertCurrentEntityIdentity(entity, input);
    }

    const canonicalEntityType = canonicalEntityTypeFor(input.runEntity.entityType);
    const context = await this.readCanonicalContext(client, input, canonicalEntityType);
    this.assertCanonicalContextIdentity(context, input, canonicalEntityType);

    this.logger.info('entity_context.load.succeeded', {
      entityType: input.runEntity.entityType,
      entityId: input.runEntity.entityId,
      canonicalEntityType,
    });

    return {
      kind: 'entity',
      focalEntity: input.runEntity,
      entity,
      context,
    };
  }

  public async validateExternalRecordSessionBinding(
    input: EntityContextLoaderInput,
  ): Promise<void> {
    const token = await this.auth.getAccessToken();
    const client = this.createClient(token, input.readRestriction);
    await this.readExternalRecordSessionBinding(client, input);
  }

  private async readExternalRecordSessionBinding(
    client: StartupContextClient,
    input: EntityContextLoaderInput,
  ): Promise<AgentSessionConfigExternalRecordAgentV1> {
    const { agentSessionId, organizationId, projectId, runEntity } = input;
    const scope = { organizationId, projectId };
    if (!agentSessionId) {
      throw new Error('External Record binding requires a persisted Agent Session.');
    }

    const sessionResponse = await client.getAgentSession({ ...scope, agentSessionId });
    const session = this.parseAuthoritativeResponse(
      sessionResponse,
      z.custom<AgentSessionDto>((value) => agentSessionIdentitySchema.safeParse(value).success),
      'external_record_agent_session',
    );
    const config =
      session.config?.type === AgentSessionConfigExternalRecordAgentV1.TypeEnum.ExternalRecordAgent
        ? session.config
        : undefined;
    const mismatches = {
      id: session.id !== agentSessionId,
      organizationId: session.organizationId !== organizationId,
      projectId: session.projectId !== projectId,
      conversationId:
        input.conversationId !== undefined && session.conversationId !== input.conversationId,
      entityType: session.entityType !== CanonicalEntityType.ExternalRecord,
      entityId: session.entityId !== runEntity.entityId,
      ...(config
        ? {
            'config.version':
              config.version !== AgentSessionConfigExternalRecordAgentV1.VersionEnum.V1,
            'config.externalRecordId': config.externalRecordId !== runEntity.entityId,
            'config.launchRevision':
              !Number.isSafeInteger(config.launchRevision) || config.launchRevision <= 0,
          }
        : { 'config.type': true }),
    };
    const mismatchedFields = Object.entries(mismatches)
      .filter(([, mismatched]) => mismatched)
      .map(([field]) => field);

    if (!config || mismatchedFields.length > 0) {
      throw new Error(
        `External Record Agent Session binding mismatch (${mismatchedFields.join(', ')}).`,
      );
    }

    return config;
  }

  private async readExternalRecord(
    client: StartupContextClient,
    input: EntityContextLoaderInput,
  ): Promise<ExternalRecordDto> {
    const { agentSessionId, organizationId, projectId, runEntity } = input;
    const scope = { organizationId, projectId };
    if (!client.findOneExternalRecord) {
      throw new Error('External Record context requires a record client.');
    }

    const config = await this.readExternalRecordSessionBinding(client, input);
    const response = await client.findOneExternalRecord({
      ...scope,
      externalRecordId: runEntity.entityId,
    });
    const record = this.parseAuthoritativeResponse(
      response,
      externalRecordSchema,
      'external_record',
    );
    if (
      record.id !== runEntity.entityId ||
      record.organizationId !== organizationId ||
      record.projectId !== projectId ||
      record.recordType !== config.recordType
    ) {
      throw new Error(
        'External Record envelope conflicts with the persisted launch identity, scope or type.',
      );
    }
    if (BigInt(record.revision) < BigInt(config.launchRevision)) {
      throw new Error('External Record revision precedes the persisted launch revision.');
    }

    this.logger.debug('entity_context.load.external_record_validated', {
      agentSessionId,
      externalRecordId: record.id,
      launchRevision: config.launchRevision,
      currentRevision: record.revision,
    });
    return record;
  }

  private async readCurrentEntity(
    client: StartupContextClient,
    input: EntityContextLoaderInput,
  ): Promise<CurrentEntityDto> {
    this.logger.debug('entity_context.load.entity_dispatch', {
      entityType: input.runEntity.entityType,
      entityId: input.runEntity.entityId,
    });

    if (input.runEntity.entityType === RunEntityType.ExternalRecord) {
      try {
        return await this.readExternalRecord(client, input);
      } catch (error) {
        if (isAxiosError(error)) {
          throw new Error(
            `External Record startup platform read failed (${error.response?.status ?? error.code ?? error.name}).`,
          );
        }
        throw error;
      }
    }

    if (input.runEntity.entityType === RunEntityType.Project) {
      this.logger.debug('entity_context.load.project_read_started', {
        entityId: input.runEntity.entityId,
        organizationId: input.organizationId,
        projectId: input.projectId,
      });
      let response: Awaited<ReturnType<EntityContextApiClient['findOneProject']>>;
      try {
        response = await client.findOneProject({
          organizationId: input.organizationId,
          projectId: input.runEntity.entityId,
        });
      } catch (error) {
        this.logger.error('entity_context.load.project_read_failed', {
          entityId: input.runEntity.entityId,
          organizationId: input.organizationId,
          ...describeCause(error),
        });
        throw this.readFailed(error, 'the project');
      }
      const entity = this.parseAuthoritativeResponse(response, projectEntitySchema, 'project');
      this.logger.debug('entity_context.load.project_read_succeeded', {
        entityId: entity.id,
      });
      return entity;
    }

    if (input.runEntity.entityType === RunEntityType.DesignDoc) {
      this.logger.debug('entity_context.load.design_doc_read_started', {
        entityId: input.runEntity.entityId,
        organizationId: input.organizationId,
        projectId: input.projectId,
      });
      let response: Awaited<
        ReturnType<EntityContextApiClient['organizationsOrganizationIdDesignDocsDesignDocIdGet']>
      >;
      try {
        response = await client.organizationsOrganizationIdDesignDocsDesignDocIdGet({
          organizationId: input.organizationId,
          designDocId: input.runEntity.entityId,
        });
      } catch (error) {
        this.logger.error('entity_context.load.design_doc_read_failed', {
          entityId: input.runEntity.entityId,
          organizationId: input.organizationId,
          projectId: input.projectId,
          ...describeCause(error),
        });
        throw this.readFailed(error, 'the design doc');
      }
      const entity = this.parseAuthoritativeResponse(response, designDocEntitySchema, 'design_doc');
      this.logger.debug('entity_context.load.design_doc_read_succeeded', {
        entityId: entity.id,
      });
      return entity;
    }

    if (isWorkItemEntity(input.runEntity.entityType)) {
      this.logger.debug('entity_context.load.work_item_read_started', {
        entityType: input.runEntity.entityType,
        entityId: input.runEntity.entityId,
        organizationId: input.organizationId,
        projectId: input.projectId,
      });
      let response: Awaited<
        ReturnType<
          EntityContextApiClient['organizationsOrganizationIdProjectsProjectIdTasksTaskIdGet']
        >
      >;
      try {
        response = await client.organizationsOrganizationIdProjectsProjectIdTasksTaskIdGet({
          organizationId: input.organizationId,
          projectId: input.projectId,
          taskId: input.runEntity.entityId,
        });
      } catch (error) {
        this.logger.error('entity_context.load.work_item_read_failed', {
          entityType: input.runEntity.entityType,
          entityId: input.runEntity.entityId,
          organizationId: input.organizationId,
          projectId: input.projectId,
          ...describeCause(error),
        });
        throw this.readFailed(error, 'the task');
      }
      const entity = this.parseAuthoritativeResponse(response, workItemEntitySchema, 'work_item');
      this.logger.debug('entity_context.load.work_item_read_succeeded', {
        entityType: entity.type,
        entityId: entity.id,
      });
      return entity;
    }

    this.logger.error('entity_context.load.entity_dispatch_unsupported', {
      entityType: input.runEntity.entityType,
      entityId: input.runEntity.entityId,
    });
    throw new SessionPreparationError(
      'Sessions cannot start from this type of item.',
      UNSUPPORTED_ITEM_RECOVERY,
    );
  }

  private async readCanonicalContext(
    client: EntityContextApiClient,
    input: EntityContextLoaderInput,
    entityType:
      | typeof CanonicalEntityType.Project
      | typeof CanonicalEntityType.DesignDoc
      | typeof CanonicalEntityType.AgentSession
      | typeof CanonicalEntityType.ExternalRecord
      | typeof CanonicalEntityType.Task,
  ): Promise<FullEntityContextDto> {
    this.logger.debug('entity_context.load.canonical_context_read_started', {
      entityType,
      entityId: input.runEntity.entityId,
      organizationId: input.organizationId,
      projectId: input.projectId,
    });

    let response: Awaited<ReturnType<EntityContextApiClient['getEntityContext']>>;
    try {
      response = await client.getEntityContext({
        organizationId: input.organizationId,
        projectId: input.projectId,
        entityType,
        entityId: input.runEntity.entityId,
        groupRelationships: true,
        ...(entityType === CanonicalEntityType.ExternalRecord
          ? {
              includeRelatedEntities: true,
              relatedEntityDepth: 1,
              includeFeatureHierarchy: false,
              includePlan: false,
              includeProposals: false,
              includeAvailableMcpTools: false,
            }
          : {}),
      });
    } catch (error) {
      this.logger.error('entity_context.load.canonical_context_read_failed', {
        entityType,
        entityId: input.runEntity.entityId,
        organizationId: input.organizationId,
        projectId: input.projectId,
        ...describeCause(error),
      });
      throw this.readFailed(error, "the item's context");
    }

    const context = this.parseAuthoritativeResponse(
      response,
      canonicalContextSchema,
      'canonical_context',
    );
    this.logger.debug('entity_context.load.canonical_context_read_succeeded', {
      entityType: context.entityType,
      entityId: context.entityId,
    });
    return context;
  }

  private parseAuthoritativeResponse<T>(
    response: { data?: { success?: boolean; data?: T } } | null | undefined,
    schema: z.ZodType<T>,
    operation: keyof typeof SUBJECTS,
  ): T {
    const envelope = authoritativeResponseEnvelopeSchema.safeParse(response?.data);
    if (!envelope.success) {
      this.logger.error('entity_context.load.authoritative_response_malformed', {
        operation,
        issues: envelope.error.issues,
      });
      throw unusableData(SUBJECTS[operation]);
    }
    if (!envelope.data.success) {
      this.logger.error('entity_context.load.authoritative_response_failed', {
        operation,
      });
      throw new SessionPreparationError(`Reading the ${SUBJECTS[operation]} failed.`);
    }

    const parsed = schema.safeParse(response?.data?.data);
    if (!parsed.success) {
      this.logger.error('entity_context.load.authoritative_payload_malformed', {
        operation,
        issues: parsed.error.issues,
      });
      throw unusableData(SUBJECTS[operation]);
    }
    return parsed.data;
  }

  private assertCurrentEntityIdentity(
    entity: CurrentEntityDto,
    input: EntityContextLoaderInput,
  ): void {
    const requestedEntityType = input.runEntity.entityType;
    let identityMatches = false;
    let scopeMatches = false;
    let receivedEntityType: string | null = null;

    if (requestedEntityType === RunEntityType.Project && 'organizationId' in entity) {
      identityMatches = entity.id === input.runEntity.entityId;
      scopeMatches =
        entity.organizationId === input.organizationId && entity.id === input.projectId;
    } else if (
      requestedEntityType === RunEntityType.DesignDoc &&
      'organizationId' in entity &&
      'projectId' in entity
    ) {
      identityMatches = entity.id === input.runEntity.entityId;
      scopeMatches =
        entity.organizationId === input.organizationId && entity.projectId === input.projectId;
    } else if (
      isWorkItemEntity(requestedEntityType) &&
      'projectId' in entity &&
      'type' in entity &&
      typeof entity.type === 'string'
    ) {
      identityMatches = entity.id === input.runEntity.entityId;
      scopeMatches =
        entity.organizationId === input.organizationId && entity.projectId === input.projectId;
      receivedEntityType = entity.type;
    }

    if (!identityMatches || !scopeMatches) {
      this.logger.error('entity_context.load.entity_identity_or_scope_conflict', {
        requested: {
          entityType: requestedEntityType,
          entityId: input.runEntity.entityId,
          organizationId: input.organizationId,
          projectId: input.projectId,
        },
        received: {
          entityId: entity.id,
          organizationId: 'organizationId' in entity ? entity.organizationId : null,
          projectId:
            'projectId' in entity
              ? entity.projectId
              : 'originatingProjectId' in entity
                ? entity.originatingProjectId
                : null,
          entityType: receivedEntityType,
        },
      });
      throw unusableData('item');
    }
  }

  private assertCanonicalContextIdentity(
    context: FullEntityContextDto,
    input: EntityContextLoaderInput,
    expectedEntityType:
      | typeof CanonicalEntityType.Project
      | typeof CanonicalEntityType.DesignDoc
      | typeof CanonicalEntityType.AgentSession
      | typeof CanonicalEntityType.ExternalRecord
      | typeof CanonicalEntityType.Task,
  ): void {
    if (
      context.entityId !== input.runEntity.entityId ||
      context.entityType !== expectedEntityType
    ) {
      this.logger.error('entity_context.load.canonical_context_identity_conflict', {
        requested: {
          entityType: expectedEntityType,
          focalEntityType: input.runEntity.entityType,
          entityId: input.runEntity.entityId,
          organizationId: input.organizationId,
          projectId: input.projectId,
        },
        received: {
          entityType: context.entityType,
          entityId: context.entityId,
        },
      });
      throw unusableData('context');
    }
  }

  private assertAgentSessionIdentity(
    agentSession: AgentSessionDto,
    input: EntityContextLoaderInput,
  ): void {
    if (
      agentSession.id !== input.runEntity.entityId ||
      agentSession.organizationId !== input.organizationId ||
      agentSession.projectId !== input.projectId
    ) {
      this.logger.error('entity_context.load.agent_session_identity_conflict', {
        requested: {
          entityId: input.runEntity.entityId,
          organizationId: input.organizationId,
          projectId: input.projectId,
        },
        received: {
          entityId: agentSession.id,
          organizationId: agentSession.organizationId,
          projectId: agentSession.projectId,
        },
      });
      throw unusableData('session');
    }
  }

  private assertAttachedConversationIdentity(
    conversation: {
      id: string;
      organizationId: string;
      projectId: string;
      workflowAboutId?: string;
      workflowAboutType?: string;
    },
    input: EntityContextLoaderInput,
    conversationId: string,
  ): void {
    if (
      conversation.id !== conversationId ||
      conversation.organizationId !== input.organizationId ||
      conversation.projectId !== input.projectId
    ) {
      this.logger.error('entity_context.load.conversation_identity_conflict', {
        requested: {
          conversationId,
          organizationId: input.organizationId,
          projectId: input.projectId,
        },
        received: {
          conversationId: conversation.id,
          organizationId: conversation.organizationId,
          projectId: conversation.projectId,
          workflowAboutId: conversation.workflowAboutId ?? null,
          workflowAboutType: conversation.workflowAboutType ?? null,
        },
      });
      throw unusableData('conversation');
    }
  }
}
