import { Injectable, Logger } from '@nestjs/common';
import {
  ExternalRecordCurrentSourceDto,
  ExternalRecordDto,
  GitHubIntegrationConfig,
} from '@hey-hey/contracts/api/models';
import { ExternalRecordRetrievalException } from 'src/common/exceptions/external-record-retrieval.exception';
import { describeSafeError } from 'src/common/errors/safe-error-cause';
import { IntegrationService } from 'src/services/integrations/integration.service';
import { GitHubCredentialService } from 'src/services/integrations/github-credential.service';
import {
  ExternalRecordService,
  UnsupportedStoredLocatorException,
} from 'src/modules/external-records/external-record.service';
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
import { GitHubIssueSourceService } from './github-issue-source.service';
import { GitHubPullRequestSourceService } from './github-pull-request-source.service';

/**
 * Dispatches an External Record to its provider source and owns the retrieval lifecycle.
 * Reads are live and never persisted. A missing or out-of-scope record is a 404. A stored
 * record that cannot be read, and every failure after the record is resolved, is the single
 * display-safe 502.
 */
@Injectable()
export class ExternalRecordCurrentSourceService {
  private readonly logger = new Logger(ExternalRecordCurrentSourceService.name);

  constructor(
    private readonly externalRecords: ExternalRecordService,
    private readonly integrations: IntegrationService,
    private readonly gitHubPullRequests: GitHubPullRequestSourceService,
    private readonly gitHubIssues: GitHubIssueSourceService,
    private readonly credentials: GitHubCredentialService,
  ) {}

  /**
   * Loads one record for a reader. Throws NotFoundException for any record outside this
   * organization and project.
   */
  async findRecord(
    organizationId: OrganizationId,
    projectId: ProjectId,
    externalRecordId: ExternalRecordId,
  ): Promise<ExternalRecordDto> {
    try {
      return await this.externalRecords.findOne(
        organizationId,
        projectId,
        externalRecordId,
      );
    } catch (error) {
      if (!(error instanceof UnsupportedStoredLocatorException)) {
        throw error;
      }
      const failure = new ExternalRecordRetrievalFailure('unsupported_record');
      this.logger.error('External Record cannot be read from storage', {
        organizationId,
        projectId,
        externalRecordId,
        recordType: error.recordType,
        schemaVersion: error.schemaVersion,
        storedStateCode: error.errorCode,
        reason: error.diagnostic,
        ...failure.diagnostic,
      });
      throw new ExternalRecordRetrievalException(externalRecordId);
    }
  }

  async getCurrentSource(
    organizationId: OrganizationId,
    projectId: ProjectId,
    externalRecordId: ExternalRecordId,
  ): Promise<ExternalRecordCurrentSourceDto> {
    const record = await this.findRecord(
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
  ): Promise<ExternalRecordCurrentSourceDto> {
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

    const token = await this.credentials
      .readToken(integration.config as GitHubIntegrationConfig | undefined)
      .catch((error: unknown) => {
        throw translateIntegrationLookupFailure(error);
      });
    if (!token) {
      throw new ExternalRecordRetrievalFailure(
        'integration_unconfigured',
        undefined,
        'integration_missing_token',
      );
    }

    switch (record.locator.type) {
      case 'GITHUB_PULL_REQUEST':
        return this.gitHubPullRequests.read(record, record.locator, token);
      case 'GITHUB_ISSUE':
        return this.gitHubIssues.read(record, record.locator, token);
    }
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
      ...describeSafeError(error),
    };
  }
}
