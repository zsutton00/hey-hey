import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { IntegrationController } from '../controllers/integration.controller';
import { CoreDomainModule } from '../domain/core-domain.module';
import { DomainEventModule } from '../core/events/domain-event.module';
import { QueueModule } from '../core/queue/queue.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ConnectionTestService } from '../services/connection-test.service';
import { ConfigEncryptionService } from '../services/config-encryption.service';
import { KeyProviderFactory } from '../services/encryption/key-provider.factory';
import { UserSuggestionService } from '../services/user-suggestion.service';

// Integration handlers
import { GitHubIntegrationHandler } from './handlers/github.integration.handler';
import { JiraIntegrationHandler } from './handlers/jira.integration.handler';

// Job processors
import { SyncIntegrationProcessor } from './jobs/sync-integration.job';
import { GitHubAppWebhookService } from 'src/services/integrations/github-app-webhook.service';
import { IntegrationService } from 'src/services/integrations/integration.service';
import { GitHubOAuthService } from 'src/services/integrations/github-oauth.service';
import { GitHubRepositoryService } from 'src/services/integrations/github-repository.service';
import { GitHubAppClient } from 'src/services/integrations/github-app.client';
import { GitHubCredentialService } from 'src/services/integrations/github-credential.service';
import { GitHubAppSetupService } from 'src/services/integrations/github-app-setup.service';
import { GitHubAppCallbackController } from '../controllers/github-app-callback.controller';

@Module({
  imports: [
    PrismaModule,
    QueueModule,
    DomainEventModule,
    CoreDomainModule,
    HttpModule,
  ],
  controllers: [IntegrationController, GitHubAppCallbackController],
  providers: [
    // Existing services
    IntegrationService,
    ConnectionTestService,
    ConfigEncryptionService,
    GitHubAppWebhookService,
    GitHubOAuthService,
    GitHubRepositoryService,
    GitHubAppClient,
    GitHubCredentialService,
    GitHubAppSetupService,
    KeyProviderFactory,
    UserSuggestionService,

    // New integration handlers
    GitHubIntegrationHandler,
    JiraIntegrationHandler,

    // Job processors
    SyncIntegrationProcessor,
  ],
  exports: [
    GitHubCredentialService,
    IntegrationService,
    ConnectionTestService,
    ConfigEncryptionService,
    GitHubAppWebhookService,
    GitHubOAuthService,
    GitHubRepositoryService,
    GitHubIntegrationHandler,
    JiraIntegrationHandler,
    SyncIntegrationProcessor,
  ],
})
export class IntegrationModule {}
