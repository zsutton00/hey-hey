import { Injectable, Logger } from '@nestjs/common';
import {
  GitHubPullRequestCurrentSource,
  ExternalRecordDto,
  GitHubIntegrationConfig,
} from '@hey-hey/contracts/api/models';
import { ExternalRecordRetrievalException } from 'src/common/exceptions/external-record-retrieval.exception';
import { IntegrationService } from 'src/services/integrations/integration.service';
import { ExternalRecordService } from 'src/modules/external-records/external-record.service';
import { isGitHubPullRequestLocator } from 'src/modules/external-records/github-pull-request.mapper';
import {
  ExternalRecordId,
  IntegrationId,
  OrganizationId,
  ProjectId,
} from 'src/types';
import {
  ExternalRecordRetrievalFailure,
  translateIntegrationLookupFailure,
} from './external-record-retrieval-failure';
import { GitHubPullRequestSourceService } from './github-pull-request-source.service';

/**
 * Dispatches an External Record to its provider source and owns the retrieval lifecycle.
 * Reads are live and never persisted. A missing or out-of-scope record is a 404; every
 * failure after the record is resolved is the single display-safe 502.
 */
@Injectable()
export class ExternalRecordCurrentSourceService {
  private readonly logger = new Logger(ExternalRecordCurrentSourceService.name);

  constructor(
    private readonly externalRecords: ExternalRecordService,
    private readonly integrations: IntegrationService,
    private readonly gitHubPullRequests: GitHubPullRequestSourceService,
  ) {}

  async getCurrentSource(
    organizationId: OrganizationId,
    projectId: ProjectId,
    externalRecordId: ExternalRecordId,
  ): Promise<GitHubPullRequestCurrentSource> {
    // Throws NotFoundException for any record outside this organization and project.
    const record = await this.externalRecords.findOne(
      organizationId,
      projectId,
      externalRecordId,
    );
    this.logger.log('Resolved External Record for current-source read', {
      organizationId,
      projectId,
      externalRecordId,
      recordType: record.recordType,
      integrationId: record.integrationId,
    });

    try {
      return await this.read(organizationId, projectId, record);
    } catch (error) {
      this.logger.error('External Record current-source retrieval failed', {
        organizationId,
        projectId,
        externalRecordId,
        recordType: record.recordType,
        integrationId: record.integrationId,
        ...this.safeDiagnostic(error),
      });
      throw new ExternalRecordRetrievalException(externalRecordId);
    }
  }

  private async read(
    organizationId: OrganizationId,
    projectId: ProjectId,
    record: ExternalRecordDto,
  ): Promise<GitHubPullRequestCurrentSource> {
    if (!isGitHubPullRequestLocator(record.locator)) {
      this.logger.error('External Record locator is not supported', {
        externalRecordId: record.id,
        recordType: record.recordType,
        schemaVersion: record.schemaVersion,
      });
      throw new ExternalRecordRetrievalFailure('unsupported_record');
    }

    // Rejects a missing, non-GitHub or inactive integration before any token refresh.
    const integration = await this.integrations
      .findActiveGitHubIntegrationForRead(
        organizationId,
        projectId,
        record.integrationId as IntegrationId,
      )
      .catch((error: unknown) => {
        throw translateIntegrationLookupFailure(error);
      });

    const token = (integration.config as GitHubIntegrationConfig | undefined)
      ?.token;
    if (!token) {
      throw new ExternalRecordRetrievalFailure(
        'integration_unconfigured',
        undefined,
        'integration_missing_token',
      );
    }

    return this.gitHubPullRequests.read(record, record.locator, token);
  }

  /**
   * Only the allowlisted diagnostic is serialized. An error that is not already a typed failure
   * may wrap a provider response, so it is reduced to its class name.
   */
  private safeDiagnostic(error: unknown): Record<string, unknown> {
    if (error instanceof ExternalRecordRetrievalFailure) {
      return { ...error.diagnostic };
    }

    return {
      category: 'internal',
      code: 'EXTERNAL_RECORD_INTERNAL',
      errorName: error instanceof Error ? error.constructor.name : typeof error,
    };
  }
}
