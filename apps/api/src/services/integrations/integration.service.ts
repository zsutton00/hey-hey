import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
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
import {
  gitHubAppClientCredentials,
  GitHubOAuthService,
  GitHubOAuthSettingMissingError,
  GitHubTokenRefreshRejectedError,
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

@Injectable()
export class IntegrationService {
  private readonly logger = new Logger(IntegrationService.name);

  constructor(
    private prisma: PrismaService,
    private configEncryptionService: ConfigEncryptionService,
    private jobEnqueringService: JobEnqueueingService,
    private githubOAuthService: GitHubOAuthService,
  ) {}

  async create(
    organizationId: OrganizationId,
    projectId: ProjectId,
    createIntegrationDto: CreateIntegrationDto,
    createdBy?: UserId,
  ): Promise<IntegrationResponseDto> {
    if (createIntegrationDto.type === IntegrationType.Github) {
      this.logger.warn('github_integration_create_requires_app_setup', {
        organizationId,
        projectId,
      });
      throw new BadRequestException('Use GitHub App Connect to set up GitHub');
    }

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
    const encryptedConfig = await this.configEncryptionService.encryptConfig(
      createIntegrationDto.config,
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

    const decryptedConfig = await this.configEncryptionService
      .decryptConfig(
        integration.config as object,
        IntegrationType.Github,
        organizationId,
      )
      .catch((error: unknown) => {
        throw toCredentialFailure(error);
      });
    const dto = this.mapToDto(integration);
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
      existingIntegration.type === IntegrationType.Github &&
      updateIntegrationDto.config !== undefined
    ) {
      this.logger.warn('github_integration_config_requires_app_setup', {
        integrationId,
      });
      throw new BadRequestException(
        'Use GitHub App Connect to change GitHub configuration',
      );
    }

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
    if (updateIntegrationDto.config !== undefined) {
      const encryptedConfig = await this.configEncryptionService.encryptConfig(
        updateIntegrationDto.config,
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
    if (
      integration.type !== IntegrationType.Github ||
      !isGitHubAppConfig(config)
    ) {
      throw new BadRequestException('Use GitHub App Connect to set up GitHub');
    }

    const repository = config.repositories?.find(
      (candidate) => candidate.fullName === fullName,
    );
    if (!repository) {
      throw new BadRequestException(
        'Repository is not connected to this project',
      );
    }

    const encryptedConfig = await this.configEncryptionService.encryptConfig(
      {
        ...config,
        repositoryUrl: repository.url,
        primaryRepository: {
          fullName: repository.fullName,
          owner: repository.owner,
          defaultBranch: repository.defaultBranch,
        },
      } satisfies GitHubIntegrationConfig,
      IntegrationType.Github,
      organizationId,
    );

    const { count } = await this.prisma.integration.updateMany({
      where: {
        id: integrationId,
        deletedAt: null,
        config: { equals: integration.config as Prisma.InputJsonValue },
      },
      data: { config: encryptedConfig as Prisma.InputJsonValue },
    });
    if (!count) {
      this.logger.warn('github_primary_repository_connection_changed', {
        integrationId,
      });
      throw new ConflictException(
        'The GitHub connection changed. Reload its repositories and try again.',
      );
    }

    return this.findOne(organizationId, projectId, integrationId);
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
        integration.type === IntegrationType.Github &&
        !isGitHubAppConfig(integration.config)
          ? IntegrationConnectionStatus.Disconnected
          : (integration.connectionStatus as IntegrationConnectionStatus),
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
    if (
      integration.type !== IntegrationType.Github ||
      !isGitHubAppConfig(integration.config)
    ) {
      return integration;
    }

    const decryptedConfig = (await this.configEncryptionService.decryptConfig(
      integration.config as object,
      IntegrationType.Github,
      integration.organizationId as OrganizationId,
    )) as Record<string, unknown>;

    // A connected GitHub App reads with installation tokens, so a lapsed user authorization
    // must not stop reads. Only a connection awaiting approval still needs the user token.
    if (!decryptedConfig.pendingReason) {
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
      const refreshed = await this.githubOAuthService.refreshAccessToken(
        refreshToken,
        gitHubAppClientCredentials(),
      );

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

      await this.prisma.integration.updateMany({
        where: {
          id: integration.id,
          deletedAt: null,
          config: { equals: integration.config as Prisma.InputJsonValue },
        },
        data: {
          config: encryptedConfig as Prisma.InputJsonValue,
          connectionStatus: IntegrationConnectionStatus.Pending,
          lastConnectionCheck: new Date(),
          errorMessage: null,
        },
      });

      // Approval or another refresh may have updated this connection in the meantime.
      const current = await this.prisma.integration.findFirst({
        where: { id: integration.id, deletedAt: null },
      });
      if (!current) {
        throw new NotFoundException('GitHub connection no longer exists');
      }

      return current;
    } catch (error) {
      const failure = toCredentialFailure(error);
      const message =
        'GitHub authorization could not be refreshed. Reconnect through the GitHub App.';
      this.logger.warn('github_app_user_token_refresh_failed', {
        integrationId: integration.id,
        reason: failure.reason,
        ...failure.failureCause,
      });
      // The refresh failure is the cause to report, even if recording it also fails.
      await this.prisma.integration
        .updateMany({
          where: {
            id: integration.id,
            deletedAt: null,
            config: { equals: integration.config as Prisma.InputJsonValue },
          },
          data: {
            connectionStatus: IntegrationConnectionStatus.Error,
            errorMessage: message,
            lastConnectionCheck: new Date(),
          },
        })
        .catch((statusError: unknown) => {
          this.logger.error('Could not record a GitHub token refresh failure', {
            integrationId: integration.id,
            ...describeSafeError(statusError),
          });
        });
      throw failure;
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

  private buildExpiryDate(expiresIn?: number): string | undefined {
    if (!expiresIn || expiresIn <= 0) {
      return undefined;
    }
    return new Date(Date.now() + expiresIn * 1000).toISOString();
  }
}
