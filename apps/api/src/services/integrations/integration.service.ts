import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Integration, IntegrationTargetType, Prisma } from '@prisma/client';
import {
  CreateIntegrationDto,
  UpdateIntegrationDto,
  IntegrationResponseDto,
  IntegrationType,
  IntegrationState,
  IntegrationConnectionStatus,
  GitHubIntegrationConfig,
} from '@hey-hey/contracts/api/models';
import { IntegrationId, ProjectId, OrganizationId, UserId } from '../../types';
import { GitHubWebhookService } from './github-webhook.service';
import {
  gitHubAppClientCredentials,
  GitHubOAuthService,
  GitHubOAuthSettingMissingError,
  GitHubTokenRefreshRejectedError,
  GitHubTokenRevocationError,
} from './github-oauth.service';
import { ExecutionContext } from '../../types/execution-context';
import {
  ConfigDecryptionError,
  ConfigEncryptionService,
} from '../config-encryption.service';
import { describeSafeError } from '../../common/errors/safe-error-cause';
import { JobEnqueueingService } from '../job-enqueuing.service';
import {
  IntegrationJobData,
  IntegrationTestJobData,
} from '../interfaces/job-enqueuer.interface';
import { randomBytes } from 'node:crypto';
import {
  IntegrationUnavailableException,
  IntegrationUnavailableReason,
} from './integration-unavailable.exception';
import { isGitHubAppConfig } from './github-credential.service';

/** Same 400 and message as before; typed so the scoped read can name the reason. */
export class GitHubRefreshTokenRequiredException extends BadRequestException {
  constructor() {
    super('GitHub refresh token is required');
  }
}

/** Names why the stored credentials of an integration could not be made usable. */
function toCredentialFailure(error: unknown): IntegrationUnavailableException {
  let reason: IntegrationUnavailableReason = 'token_refresh_failed';
  if (error instanceof ConfigDecryptionError) {
    reason = 'decryption_failed';
  } else if (error instanceof GitHubRefreshTokenRequiredException) {
    reason = 'missing_refresh_token';
  }

  return new IntegrationUnavailableException(reason, {
    ...describeSafeError(error),
    ...(error instanceof GitHubTokenRefreshRejectedError
      ? { providerStatus: error.status, providerError: error.oauthError }
      : {}),
    ...(error instanceof GitHubOAuthSettingMissingError
      ? { missingSetting: error.setting }
      : {}),
  });
}

/**
 * Fields only the verified GitHub App setup may write. Accepting them from a client would let it
 * bind an installation and repositories nobody confirmed it can access.
 */
const SERVER_OWNED_GITHUB_CONFIG = [
  'connectionKind',
  'installationId',
  'installationAccount',
  'repositories',
  'githubUser',
  'pendingReason',
  'pendingKnownInstallationIds',
  'setupUserId',
] satisfies (keyof GitHubIntegrationConfig)[];

function withoutServerOwnedFields(config: object): object {
  const values: GitHubIntegrationConfig = { ...config };
  for (const field of SERVER_OWNED_GITHUB_CONFIG) {
    delete values[field];
  }
  return values;
}

@Injectable()
export class IntegrationService {
  private readonly logger = new Logger(IntegrationService.name);

  constructor(
    private prisma: PrismaService,
    private configEncryptionService: ConfigEncryptionService,
    private jobEnqueringService: JobEnqueueingService,
    private githubWebhookService: GitHubWebhookService,
    private githubOAuthService: GitHubOAuthService,
  ) {}

  async create(
    organizationId: OrganizationId,
    projectId: ProjectId,
    createIntegrationDto: CreateIntegrationDto,
    createdBy?: UserId,
  ): Promise<IntegrationResponseDto> {
    // Verify project exists and belongs to organization
    const project = await this.prisma.project.findFirst({
      where: {
        id: projectId,
        organizationId: organizationId,
        deletedAt: null,
      },
    });

    if (!project) {
      throw new NotFoundException(
        `Project ${projectId} not found or does not belong to organization ${organizationId}`,
      );
    }

    // Check if integration with same name already exists for this project
    const existingIntegration = await this.prisma.integration.findFirst({
      where: {
        projectId: projectId,
        name: createIntegrationDto.name,
        deletedAt: null,
      },
    });

    if (existingIntegration) {
      throw new BadRequestException(
        `Integration with name '${createIntegrationDto.name}' already exists for this project`,
      );
    }

    // Encrypt sensitive fields in config
    const configWithWebhookSecret =
      createIntegrationDto.type === IntegrationType.Github
        ? this.ensureGitHubWebhookSecret(
            withoutServerOwnedFields(createIntegrationDto.config),
          )
        : createIntegrationDto.config;
    const encryptedConfig = await this.configEncryptionService.encryptConfig(
      configWithWebhookSecret,
      createIntegrationDto.type,
      organizationId,
    );

    const integration = await this.prisma.integration.create({
      data: {
        projectId: projectId,
        organizationId: organizationId,
        type: createIntegrationDto.type,
        name: createIntegrationDto.name,
        description: createIntegrationDto.description,
        config: encryptedConfig as Prisma.InputJsonValue,
        state: createIntegrationDto.state || IntegrationState.Active,
        connectionStatus: IntegrationConnectionStatus.Pending,
        targetType: createIntegrationDto.targetType ?? undefined,
        createdBy: createdBy,
      },
      include: {
        project: true,
        organization: true,
      },
    });

    // Automatically register webhook for GitHub integrations
    if (createIntegrationDto.type === IntegrationType.Github) {
      await this.registerWebhookForIntegration(integration);
    }

    return this.mapToDto(integration);
  }

  async findAll(
    organizationId: OrganizationId,
    projectId: ProjectId,
    filters?: {
      type?: IntegrationType;
      state?: IntegrationState;
      connectionStatus?: IntegrationConnectionStatus;
      page?: number;
      limit?: number;
      targetType?: IntegrationTargetType;
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
    },
  ): Promise<IntegrationResponseDto[]> {
    // Verify project exists and belongs to organization
    const project = await this.prisma.project.findFirst({
      where: {
        id: projectId,
        organizationId: organizationId,
        deletedAt: null,
      },
    });

    if (!project) {
      throw new NotFoundException(
        `Project ${projectId} not found or does not belong to organization ${organizationId}`,
      );
    }

    const where: Prisma.IntegrationWhereInput = {
      projectId: projectId,
      organizationId: organizationId,
      deletedAt: null,
    };

    if (filters?.type) {
      where.type = filters.type;
    }
    if (filters?.state) {
      where.state = filters.state;
    }
    if (filters?.connectionStatus) {
      where.connectionStatus = filters.connectionStatus;
    }
    if (filters?.targetType) {
      where.targetType = filters.targetType;
    }

    const orderBy: Prisma.IntegrationOrderByWithRelationInput = {};
    if (filters?.sortBy) {
      orderBy[
        filters.sortBy as keyof Prisma.IntegrationOrderByWithRelationInput
      ] = filters.sortOrder || 'desc';
    } else {
      orderBy.createdAt = 'desc';
    }

    const skip =
      filters?.page && filters?.limit
        ? (filters.page - 1) * filters.limit
        : undefined;
    const take = filters?.limit;

    const integrations = await this.prisma.integration.findMany({
      where,
      orderBy,
      skip,
      take,
      include: {
        project: true,
        organization: true,
      },
    });

    return integrations.map((integration) => this.mapToDto(integration));
  }

  async findOne(
    organizationId: OrganizationId,
    projectId: ProjectId,
    integrationId: IntegrationId,
  ): Promise<IntegrationResponseDto> {
    const integration = await this.prisma.integration.findFirst({
      where: {
        id: integrationId,
        projectId: projectId,
        organizationId: organizationId,
        deletedAt: null,
      },
      include: {
        project: true,
        organization: true,
      },
    });

    if (!integration) {
      throw new NotFoundException(`Integration ${integrationId} not found`);
    }

    return this.mapToDto(integration);
  }

  /**
   * Get integration with decrypted config for internal services
   * WARNING: Only use this for internal services that need actual config values
   */
  async findOneWithDecryptedConfig(
    organizationId: OrganizationId,
    projectId: ProjectId,
    integrationId: IntegrationId,
  ): Promise<IntegrationResponseDto> {
    const integration = await this.prisma.integration.findFirst({
      where: {
        id: integrationId,
        projectId: projectId,
        organizationId: organizationId,
        deletedAt: null,
      },
      include: {
        project: true,
        organization: true,
      },
    });

    if (!integration) {
      throw new NotFoundException(`Integration ${integrationId} not found`);
    }

    const refreshedIntegration =
      await this.refreshGitHubAccessTokenIfNeeded(integration);

    // Decrypt the config for internal use
    const decryptedConfig = await this.configEncryptionService.decryptConfig(
      refreshedIntegration.config as object,
      refreshedIntegration.type as IntegrationType,
      organizationId,
    );

    const dto = this.mapToDto(refreshedIntegration);
    dto.config = decryptedConfig;
    return dto;
  }

  /**
   * Scoped read for live provider reads. Checks type and state on the stored row first,
   * so an inactive integration is rejected before any OAuth token exchange or credential write.
   */
  async findActiveGitHubIntegrationForRead(
    organizationId: OrganizationId,
    projectId: ProjectId,
    integrationId: IntegrationId,
  ): Promise<IntegrationResponseDto> {
    const integration = await this.prisma.integration.findFirst({
      where: {
        id: integrationId,
        projectId,
        organizationId,
        deletedAt: null,
      },
      include: { project: true, organization: true },
    });

    if (!integration) {
      throw new IntegrationUnavailableException('missing');
    }
    if (integration.type !== IntegrationType.Github) {
      throw new IntegrationUnavailableException('wrong_provider_type');
    }
    if (integration.state !== IntegrationState.Active) {
      throw new IntegrationUnavailableException('inactive');
    }

    const refreshed = await this.refreshGitHubAccessTokenIfNeeded(
      integration,
    ).catch((error: unknown) => {
      throw toCredentialFailure(error);
    });
    const decryptedConfig = await this.configEncryptionService
      .decryptConfig(
        refreshed.config as object,
        IntegrationType.Github,
        organizationId,
      )
      .catch((error: unknown) => {
        throw toCredentialFailure(error);
      });
    const dto = this.mapToDto(refreshed);
    dto.config = decryptedConfig;
    return dto;
  }

  async findActiveGitHubIntegrationWithDecryptedConfig(
    integrationId: IntegrationId,
  ): Promise<IntegrationResponseDto> {
    const integration = await this.prisma.integration.findFirst({
      where: {
        id: integrationId,
        type: IntegrationType.Github,
        state: IntegrationState.Active,
        deletedAt: null,
        project: { deletedAt: null },
        organization: { isActive: true },
      },
      include: {
        project: true,
        organization: true,
      },
    });

    if (!integration) {
      throw new NotFoundException('Active GitHub integration not found');
    }

    const decryptedConfig = await this.configEncryptionService.decryptConfig(
      integration.config as object,
      IntegrationType.Github,
      integration.organizationId as OrganizationId,
    );
    const dto = this.mapToDto(integration);
    dto.config = decryptedConfig;
    return dto;
  }

  async update(
    organizationId: OrganizationId,
    projectId: ProjectId,
    integrationId: IntegrationId,
    updateIntegrationDto: UpdateIntegrationDto,
  ): Promise<IntegrationResponseDto> {
    // Verify integration exists and belongs to organization/project
    const existingIntegration = await this.prisma.integration.findFirst({
      where: {
        id: integrationId,
        projectId: projectId,
        organizationId: organizationId,
        deletedAt: null,
      },
    });

    if (!existingIntegration) {
      throw new NotFoundException(`Integration ${integrationId} not found`);
    }

    // Check if new name conflicts with existing integration
    if (
      updateIntegrationDto.name &&
      updateIntegrationDto.name !== existingIntegration.name
    ) {
      const nameConflict = await this.prisma.integration.findFirst({
        where: {
          projectId: projectId,
          name: updateIntegrationDto.name,
          id: { not: integrationId },
          deletedAt: null,
        },
      });

      if (nameConflict) {
        throw new BadRequestException(
          `Integration with name '${updateIntegrationDto.name}' already exists for this project`,
        );
      }
    }

    const updateData: Prisma.IntegrationUpdateInput = {};

    if (updateIntegrationDto.name !== undefined) {
      updateData.name = updateIntegrationDto.name;
    }
    if (updateIntegrationDto.description !== undefined) {
      updateData.description = updateIntegrationDto.description;
    }
    // A GitHub App connection's config is entirely server-written.
    const isAppConnection = isGitHubAppConfig(existingIntegration.config);
    if (updateIntegrationDto.config !== undefined && !isAppConnection) {
      let updatedConfig = updateIntegrationDto.config;
      if (existingIntegration.type === IntegrationType.Github) {
        const existingConfig = await this.configEncryptionService.decryptConfig(
          existingIntegration.config as object,
          IntegrationType.Github,
          organizationId,
        );
        updatedConfig = this.ensureGitHubWebhookSecret({
          ...existingConfig,
          ...withoutServerOwnedFields(updateIntegrationDto.config),
        });
      }
      const encryptedConfig = await this.configEncryptionService.encryptConfig(
        updatedConfig,
        existingIntegration.type as IntegrationType,
        organizationId,
      );
      updateData.config = encryptedConfig as Prisma.InputJsonValue;
    }
    if (updateIntegrationDto.state !== undefined) {
      updateData.state = updateIntegrationDto.state;
    }

    const integration = await this.prisma.integration.update({
      where: { id: integrationId },
      data: {
        ...updateData,
      },
      include: {
        project: true,
        organization: true,
      },
    });

    if (integration.type === IntegrationType.Github && !isAppConnection) {
      await this.refreshWebhookRegistration(integration);
    }

    return this.mapToDto(integration);
  }

  async remove(
    organizationId: OrganizationId,
    projectId: ProjectId,
    integrationId: IntegrationId,
  ): Promise<IntegrationResponseDto> {
    // Verify integration exists and belongs to organization/project
    const existingIntegration = await this.prisma.integration.findFirst({
      where: {
        id: integrationId,
        projectId: projectId,
        organizationId: organizationId,
        deletedAt: null,
      },
      include: {
        project: true,
        organization: true,
      },
    });

    if (!existingIntegration) {
      throw new NotFoundException(`Integration ${integrationId} not found`);
    }

    // Clean up webhook before soft delete
    await this.cleanupWebhookForIntegration(existingIntegration);
    await this.revokeAppUserToken(existingIntegration);

    // Soft delete
    const integration = await this.prisma.integration.update({
      where: { id: integrationId },
      data: { deletedAt: new Date() },
      include: {
        project: true,
        organization: true,
      },
    });

    return this.mapToDto(integration);
  }

  async sync(
    organizationId: OrganizationId,
    projectId: ProjectId,
    integrationId: IntegrationId,
    context: ExecutionContext,
  ): Promise<{ jobId: string }> {
    // Verify integration exists and belongs to organization/project
    const integration = await this.prisma.integration.findFirst({
      where: {
        id: integrationId,
        projectId: projectId,
        organizationId: organizationId,
        deletedAt: null,
      },
    });

    if (!integration) {
      throw new NotFoundException(`Integration ${integrationId} not found`);
    }

    if (integration.state !== IntegrationState.Active) {
      throw new BadRequestException('Integration must be active to sync');
    }

    const jobData: IntegrationJobData = {
      integrationId,
      integrationType: integration.type,
    };

    const job = await this.jobEnqueringService.queueIntegrationSync(
      jobData,
      context,
    );

    return { jobId: job.id };
  }

  async testConnection(
    organizationId: OrganizationId,
    projectId: ProjectId,
    integrationId: IntegrationId,
    context: ExecutionContext,
    config?: object,
  ): Promise<{ jobId: string }> {
    // Verify integration exists and belongs to organization/project
    const integration = await this.prisma.integration.findFirst({
      where: {
        id: integrationId,
        projectId: projectId,
        organizationId: organizationId,
        deletedAt: null,
      },
    });

    if (!integration) {
      throw new NotFoundException(`Integration ${integrationId} not found`);
    }

    // Use provided config or existing integration config
    const configToTest = config || integration.config;

    if (!configToTest || typeof configToTest !== 'object') {
      throw new BadRequestException(
        'Valid configuration is required for connection test',
      );
    }

    const jobData: IntegrationTestJobData = {
      integrationId,
      config: configToTest,
    };

    const job = await this.jobEnqueringService.queueIntegrationConnectionTest(
      jobData,
      context,
    );

    return { jobId: job.id };
  }

  async updateConnectionStatus(
    integrationId: IntegrationId,
    connectionStatus: IntegrationConnectionStatus,
    errorMessage?: string,
  ): Promise<void> {
    const updateData: Prisma.IntegrationUpdateInput = {
      connectionStatus,
      lastConnectionCheck: new Date(),
    };

    if (connectionStatus === IntegrationConnectionStatus.Connected) {
      updateData.lastSuccessfulSync = new Date();
      updateData.errorMessage = null;
    } else if (
      (connectionStatus === IntegrationConnectionStatus.Error ||
        connectionStatus === IntegrationConnectionStatus.Disconnected) &&
      errorMessage
    ) {
      updateData.errorMessage = errorMessage;
    }

    await this.prisma.integration.update({
      where: { id: integrationId },
      data: updateData,
    });
  }

  /** Stores a connection whose config the server built, for example from a verified setup. */
  async writeGitHubConnection(
    integration: Integration,
    config: GitHubIntegrationConfig,
    connectionStatus: IntegrationConnectionStatus,
  ): Promise<IntegrationResponseDto> {
    const updated = await this.prisma.integration.update({
      where: { id: integration.id },
      data: await this.gitHubConnectionData(
        integration,
        config,
        connectionStatus,
      ),
    });

    return this.mapToDto(updated);
  }

  /**
   * Marks a connection as waiting on GitHub, unless its config changed or it was deleted
   * since it was read. Returns whether it was written.
   */
  async writePendingGitHubConnection(
    integration: Integration,
    config: GitHubIntegrationConfig,
  ): Promise<boolean> {
    const { count } = await this.prisma.integration.updateMany({
      where: {
        id: integration.id,
        deletedAt: null,
        config: { equals: integration.config as Prisma.InputJsonValue },
      },
      data: await this.gitHubConnectionData(
        integration,
        config,
        IntegrationConnectionStatus.Pending,
      ),
    });

    return count > 0;
  }

  private async gitHubConnectionData(
    integration: Integration,
    config: GitHubIntegrationConfig,
    connectionStatus: IntegrationConnectionStatus,
  ) {
    const encryptedConfig = await this.configEncryptionService.encryptConfig(
      config,
      IntegrationType.Github,
      integration.organizationId as OrganizationId,
    );

    return {
      config: encryptedConfig as Prisma.InputJsonValue,
      state: IntegrationState.Active,
      connectionStatus,
      lastConnectionCheck: new Date(),
      errorMessage: null,
    };
  }

  async setPrimaryConnectedRepository(
    organizationId: OrganizationId,
    projectId: ProjectId,
    integrationId: IntegrationId,
    fullName: string,
  ): Promise<IntegrationResponseDto> {
    const integration = await this.prisma.integration.findFirst({
      where: { id: integrationId, projectId, organizationId, deletedAt: null },
    });
    if (!integration) {
      throw new NotFoundException(`Integration ${integrationId} not found`);
    }

    const config = (await this.configEncryptionService.decryptConfig(
      integration.config as object,
      IntegrationType.Github,
      organizationId,
    )) as GitHubIntegrationConfig;
    const repository = config.repositories?.find(
      (candidate) => candidate.fullName === fullName,
    );
    if (!repository) {
      throw new BadRequestException(
        'Repository is not connected to this project',
      );
    }

    return this.writeGitHubConnection(
      integration,
      {
        ...config,
        repositoryUrl: repository.url,
        primaryRepository: {
          fullName: repository.fullName,
          owner: repository.owner,
          defaultBranch: repository.defaultBranch,
        },
      },
      integration.connectionStatus as IntegrationConnectionStatus,
    );
  }

  /** Only this connection's token; the installation may serve other projects. */
  private async revokeAppUserToken(integration: Integration): Promise<void> {
    if (!isGitHubAppConfig(integration.config)) {
      return;
    }

    try {
      const { token } = (await this.configEncryptionService.decryptConfig(
        integration.config as object,
        IntegrationType.Github,
        integration.organizationId as OrganizationId,
      )) as GitHubIntegrationConfig;
      if (token) {
        await this.githubOAuthService.revokeUserToken(
          token,
          gitHubAppClientCredentials(),
        );
      }
    } catch (error) {
      this.logger.warn('Could not revoke a disconnected GitHub user token', {
        integrationId: integration.id,
        ...describeSafeError(error),
        ...(error instanceof GitHubTokenRevocationError
          ? { providerStatus: error.status }
          : {}),
      });
    }
  }

  async storeGitHubOAuthTokens(
    organizationId: OrganizationId,
    projectId: ProjectId,
    integrationId: IntegrationId,
    tokenResponse: {
      accessToken: string;
      refreshToken?: string;
      expiresIn?: number;
      refreshTokenExpiresIn?: number;
      scope?: string;
      tokenType?: string;
    },
  ): Promise<IntegrationResponseDto> {
    const integration = await this.prisma.integration.findFirst({
      where: {
        id: integrationId,
        projectId,
        organizationId,
        deletedAt: null,
      },
      include: {
        project: true,
        organization: true,
      },
    });

    if (!integration) {
      throw new NotFoundException(`Integration ${integrationId} not found`);
    }

    if (integration.type !== IntegrationType.Github) {
      throw new BadRequestException(
        'OAuth token storage is only supported for GitHub integrations',
      );
    }

    if (isGitHubAppConfig(integration.config)) {
      throw new BadRequestException(
        'This connection uses the GitHub App. Reconnect it from the project.',
      );
    }

    const decryptedConfig = (await this.configEncryptionService.decryptConfig(
      integration.config as object,
      IntegrationType.Github,
      organizationId,
    )) as Record<string, unknown>;

    const updatedConfig = this.ensureGitHubWebhookSecret({
      ...decryptedConfig,
      token: tokenResponse.accessToken,
      refreshToken: tokenResponse.refreshToken ?? decryptedConfig.refreshToken,
      tokenExpiresAt:
        this.buildExpiryDate(tokenResponse.expiresIn) ??
        decryptedConfig.tokenExpiresAt,
      refreshTokenExpiresAt:
        this.buildExpiryDate(tokenResponse.refreshTokenExpiresIn) ??
        decryptedConfig.refreshTokenExpiresAt,
      scope: tokenResponse.scope ?? decryptedConfig.scope,
      tokenType: tokenResponse.tokenType ?? decryptedConfig.tokenType,
    });

    const encryptedConfig = await this.configEncryptionService.encryptConfig(
      updatedConfig,
      IntegrationType.Github,
      organizationId,
    );

    const updatedIntegration = await this.prisma.integration.update({
      where: { id: integrationId },
      data: {
        config: encryptedConfig as Prisma.InputJsonValue,
        state: IntegrationState.Active,
        connectionStatus: IntegrationConnectionStatus.Connected,
        lastConnectionCheck: new Date(),
        errorMessage: null,
      },
      include: {
        project: true,
        organization: true,
      },
    });

    await this.refreshWebhookRegistration(updatedIntegration);

    return this.mapToDto(updatedIntegration);
  }

  public dtoToIntegration(integration: IntegrationResponseDto): Integration {
    const maskedConfig = this.configEncryptionService.maskConfigForResponse(
      integration.config as object,
      integration.type,
    );

    return {
      id: integration.id,
      projectId: integration.projectId,
      organizationId: integration.organizationId,
      type: integration.type,
      name: integration.name,
      description: integration.description ?? null,
      targetType: integration.targetType,
      config: maskedConfig,
      state: integration.state,
      connectionStatus: integration.connectionStatus,
      lastConnectionCheck: integration.lastConnectionCheck
        ? new Date(integration.lastConnectionCheck)
        : null,
      lastSuccessfulSync: integration.lastSuccessfulSync
        ? new Date(integration.lastSuccessfulSync)
        : null,
      errorMessage: integration.errorMessage ?? null,
      createdBy: integration.createdBy ?? null,
      createdAt: new Date(integration.createdAt),
      updatedAt: new Date(integration.updatedAt),
      deletedAt: integration.deletedAt ? new Date(integration.deletedAt) : null,
    };
  }

  public mapToDto(integration: Integration): IntegrationResponseDto {
    const maskedConfig = this.configEncryptionService.maskConfigForResponse(
      integration.config as object,
      integration.type as IntegrationType,
    );

    return {
      id: integration.id as IntegrationId,
      projectId: integration.projectId as ProjectId,
      organizationId: integration.organizationId as OrganizationId,
      type: integration.type as IntegrationType,
      name: integration.name,
      description: integration.description,
      targetType: integration.targetType,
      config: maskedConfig,
      state: integration.state as IntegrationState,
      connectionStatus:
        integration.connectionStatus as IntegrationConnectionStatus,
      lastConnectionCheck:
        integration.lastConnectionCheck?.toISOString() || null,
      lastSuccessfulSync: integration.lastSuccessfulSync?.toISOString() || null,
      errorMessage: integration.errorMessage,
      createdBy: integration.createdBy,
      createdAt: integration.createdAt.toISOString(),
      updatedAt: integration.updatedAt.toISOString(),
      deletedAt: integration.deletedAt?.toISOString() || null,
    };
  }

  async refreshGitHubAccessTokenIfNeeded(
    integration: Integration,
  ): Promise<Integration> {
    if (integration.type !== IntegrationType.Github) {
      return integration;
    }

    const decryptedConfig = (await this.configEncryptionService.decryptConfig(
      integration.config as object,
      IntegrationType.Github,
      integration.organizationId as OrganizationId,
    )) as Record<string, unknown>;

    // A connected GitHub App reads with installation tokens, so a lapsed user authorization
    // must not stop reads. Only a connection awaiting approval still needs the user token.
    const isAppConnection = isGitHubAppConfig(decryptedConfig);
    if (isAppConnection && !decryptedConfig.pendingReason) {
      return integration;
    }

    const tokenExpiresAt =
      typeof decryptedConfig.tokenExpiresAt === 'string'
        ? decryptedConfig.tokenExpiresAt
        : undefined;
    if (!tokenExpiresAt) {
      return integration;
    }

    const expiresAtMs = Date.parse(tokenExpiresAt);
    if (Number.isNaN(expiresAtMs)) {
      return integration;
    }

    const refreshToken =
      typeof decryptedConfig.refreshToken === 'string'
        ? decryptedConfig.refreshToken
        : undefined;
    if (!refreshToken) {
      throw new GitHubRefreshTokenRequiredException();
    }

    const refreshBufferMs = 60 * 1000;
    if (Date.now() + refreshBufferMs < expiresAtMs) {
      return integration;
    }

    try {
      const refreshed = isAppConnection
        ? await this.githubOAuthService.refreshAccessToken(
            refreshToken,
            gitHubAppClientCredentials(),
          )
        : await this.githubOAuthService.refreshAccessToken(refreshToken);

      const updatedConfig = {
        ...decryptedConfig,
        token: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? refreshToken,
        tokenExpiresAt:
          this.buildExpiryDate(refreshed.expiresIn) ??
          decryptedConfig.tokenExpiresAt,
        refreshTokenExpiresAt:
          this.buildExpiryDate(refreshed.refreshTokenExpiresIn) ??
          decryptedConfig.refreshTokenExpiresAt,
        scope: refreshed.scope ?? decryptedConfig.scope,
        tokenType: refreshed.tokenType ?? decryptedConfig.tokenType,
      };

      const encryptedConfig = await this.configEncryptionService.encryptConfig(
        updatedConfig,
        IntegrationType.Github,
        integration.organizationId as OrganizationId,
      );

      const updatedIntegration = await this.prisma.integration.update({
        where: { id: integration.id },
        data: {
          config: encryptedConfig as Prisma.InputJsonValue,
          connectionStatus: isAppConnection
            ? IntegrationConnectionStatus.Pending
            : IntegrationConnectionStatus.Connected,
          lastConnectionCheck: new Date(),
          errorMessage: null,
        },
        include: {
          project: true,
          organization: true,
        },
      });

      return updatedIntegration;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'GitHub token refresh failed';
      // The refresh failure is the cause to report, even if recording it also fails.
      await this.updateConnectionStatus(
        integration.id as IntegrationId,
        IntegrationConnectionStatus.Error,
        message,
      ).catch((statusError: unknown) => {
        this.logger.error('Could not record a GitHub token refresh failure', {
          integrationId: integration.id,
          ...describeSafeError(statusError),
        });
      });
      throw error;
    }
  }

  /**
   * Find all active integrations across all organizations (for webhook routing)
   */
  async findAllActiveIntegrations(): Promise<IntegrationResponseDto[]> {
    const integrations = await this.prisma.integration.findMany({
      where: {
        state: IntegrationState.Active,
        deletedAt: null,
      },
      include: {
        project: true,
        organization: true,
      },
    });

    return integrations.map((integration) => this.mapToDto(integration));
  }

  /**
   * Register webhook for a GitHub integration
   * This method handles webhook registration gracefully - if it fails, it logs a warning
   * but doesn't fail the integration creation process
   */
  private async registerWebhookForIntegration(
    integration: Integration,
  ): Promise<void> {
    try {
      await this.githubWebhookService.registerWebhook(integration);
      // Webhook registration handled gracefully by the service
    } catch (error) {
      // Don't throw error - webhook registration is optional for integration creation
    }
  }

  private async refreshWebhookRegistration(
    integration: Integration,
  ): Promise<void> {
    const webhooks = await this.githubWebhookService.listWebhooks(integration);
    if (webhooks.length === 0) {
      await this.githubWebhookService.registerWebhook(integration);
      return;
    }
    await Promise.all(
      webhooks.map((webhook) =>
        this.githubWebhookService.updateWebhook(integration, webhook.id),
      ),
    );
  }

  private ensureGitHubWebhookSecret(config: object): object {
    const values = config as Record<string, unknown>;
    if (
      typeof values.webhookSecret === 'string' &&
      values.webhookSecret.length > 0
    ) {
      return config;
    }
    return {
      ...values,
      webhookSecret: randomBytes(32).toString('hex'),
    };
  }

  /**
   * Clean up webhook when integration is deleted
   */
  private async cleanupWebhookForIntegration(
    integration: Integration,
  ): Promise<void> {
    try {
      await this.githubWebhookService.cleanupAllWebhooks(integration);
      // Webhook cleanup handled gracefully by the service
    } catch (error) {
      // Don't throw the error - webhook cleanup should not prevent integration deletion
    }
  }

  private buildExpiryDate(expiresIn?: number): string | undefined {
    if (!expiresIn || expiresIn <= 0) {
      return undefined;
    }
    return new Date(Date.now() + expiresIn * 1000).toISOString();
  }
}
