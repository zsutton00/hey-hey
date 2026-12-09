import { Module } from '@nestjs/common';
import { CoreDomainModule } from 'src/domain/core-domain.module';
import { IntegrationModule } from 'src/integration/integration.module';
import { ExternalRecordCurrentSourceService } from 'src/services/external-records/external-record-current-source.service';
import {
  defaultGitHubReadClientFactory,
  GITHUB_READ_CLIENT_FACTORY,
  GitHubPullRequestSourceService,
} from 'src/services/external-records/github-pull-request-source.service';
import { GitHubIssueSourceService } from 'src/services/external-records/github-issue-source.service';
import { ExternalRecordController } from './external-record.controller';
import { ExternalRecordsModule } from './external-records.module';

/** HTTP surface for External Records; the worker loads only {@link ExternalRecordsModule}. */
@Module({
  imports: [CoreDomainModule, ExternalRecordsModule, IntegrationModule],
  controllers: [ExternalRecordController],
  exports: [ExternalRecordCurrentSourceService],
  providers: [
    ExternalRecordCurrentSourceService,
    GitHubPullRequestSourceService,
    GitHubIssueSourceService,
    {
      provide: GITHUB_READ_CLIENT_FACTORY,
      useValue: defaultGitHubReadClientFactory,
    },
  ],
})
export class ExternalRecordsApiModule {}
