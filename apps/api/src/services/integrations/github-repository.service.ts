import { BadRequestException, Injectable } from '@nestjs/common';
import {
  GitHubIntegrationConfig,
  IntegrationResponseDto,
  IntegrationType,
  PaginatedGitHubRepositoryResponse,
  UpdateGitHubPrimaryRepositoryDto,
} from '@hey-hey/contracts/api/models';
import { IntegrationId, OrganizationId, ProjectId } from '../../types';
import { IntegrationService } from './integration.service';
import { isGitHubAppConfig } from './github-credential.service';

@Injectable()
export class GitHubRepositoryService {
  constructor(private readonly integrationService: IntegrationService) {}

  async listRepositories(params: {
    organizationId: OrganizationId;
    projectId: ProjectId;
    integrationId: IntegrationId;
    page?: number;
    limit?: number;
  }): Promise<PaginatedGitHubRepositoryResponse> {
    const integration = await this.integrationService.findOne(
      params.organizationId,
      params.projectId,
      params.integrationId,
    );
    const config = integration.config as GitHubIntegrationConfig | undefined;
    if (
      integration.type !== IntegrationType.Github ||
      !isGitHubAppConfig(config)
    ) {
      throw new BadRequestException('Use GitHub App Connect to set up GitHub');
    }

    const page = params.page ?? 1;
    const limit = params.limit ?? 20;
    if (
      !Number.isFinite(page) ||
      !Number.isFinite(limit) ||
      page < 1 ||
      limit < 1 ||
      limit > 100
    ) {
      throw new BadRequestException('Invalid pagination parameters');
    }

    const repositories = config.repositories ?? [];
    const total = repositories.length;
    const start = (page - 1) * limit;
    const data = repositories.slice(start, start + limit).map((repository) => ({
      name: repository.fullName.slice(repository.owner.length + 1),
      fullName: repository.fullName,
      description: null,
      url: repository.url,
      defaultBranch: repository.defaultBranch,
      owner: repository.owner,
    }));

    return {
      data,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async updatePrimaryRepository(params: {
    organizationId: OrganizationId;
    projectId: ProjectId;
    integrationId: IntegrationId;
    payload: UpdateGitHubPrimaryRepositoryDto;
  }): Promise<IntegrationResponseDto> {
    const fullName = params.payload.fullName?.trim();
    if (!fullName) {
      throw new BadRequestException('Repository fullName is required');
    }

    return this.integrationService.setPrimaryConnectedRepository(
      params.organizationId,
      params.projectId,
      params.integrationId,
      fullName,
    );
  }
}
