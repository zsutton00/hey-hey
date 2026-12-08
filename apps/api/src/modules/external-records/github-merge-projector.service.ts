import { Injectable, Logger } from '@nestjs/common';
import { ExternalRecord } from '@prisma/client';
import { GitHubWebhookAcceptedEvent } from 'src/core/events/types/domain-events';
import { errorToLoggable } from 'src/utils/logging.util';
import { ExternalRecordAssociationService } from './external-record-association.service';
import { ExternalRecordService } from './external-record.service';
import {
  AcceptedGitHubMerge,
  mapMergeToRecordFacts,
  readAcceptedMerge,
} from './github-pull-request.mapper';

export interface ProjectedGitHubMerge {
  record: ExternalRecord;
  merge: AcceptedGitHubMerge;
}

/**
 * Owns the projection of an accepted GitHub merge into an External Record. Persistence is
 * the source of truth; association enrichment is best-effort and never blocks it.
 */
@Injectable()
export class GitHubMergeProjector {
  private readonly logger = new Logger(GitHubMergeProjector.name);

  constructor(
    private readonly externalRecords: ExternalRecordService,
    private readonly associations: ExternalRecordAssociationService,
  ) {}

  /** Returns the persisted record, or null when the delivery is not an accepted merge. */
  async projectAcceptedMerge(
    event: GitHubWebhookAcceptedEvent,
  ): Promise<ProjectedGitHubMerge | null> {
    const { payload } = event;
    const merge = readAcceptedMerge(event);

    if (!merge) {
      this.logger.debug(
        'Skipping External Record projection; delivery is not a merged pull request',
        {
          eventId: event.id,
          inboxId: payload.inboxId,
          eventName: payload.eventName,
          action: payload.action,
        },
      );
      return null;
    }

    try {
      const { record, outcome } = await this.externalRecords.upsert({
        organizationId: payload.organizationId,
        projectId: payload.projectId,
        integrationId: payload.integrationId,
        ...mapMergeToRecordFacts(merge),
      });

      this.logger.log('Projected GitHub merge into External Record', {
        eventId: event.id,
        inboxId: payload.inboxId,
        externalRecordId: record.id,
        outcome,
        revision: record.revision,
      });

      this.enrichInBackground(record, merge, event.id);

      return { record, merge };
    } catch (error) {
      this.logger.error('Failed to project GitHub merge into External Record', {
        eventId: event.id,
        inboxId: payload.inboxId,
        integrationId: payload.integrationId,
        projectId: payload.projectId,
        error: errorToLoggable(error),
      });
      throw error;
    }
  }

  /**
   * Enrichment is optional and must not delay the record or its notification, so it runs
   * detached. It logs its own missing/ambiguous/invalid/failed outcomes.
   */
  private enrichInBackground(
    record: ExternalRecord,
    merge: AcceptedGitHubMerge,
    eventId: string,
  ): void {
    this.associations.enrichMerge(record, merge, eventId).catch((error) => {
      this.logger.error('External Record association enrichment rejected', {
        eventId,
        externalRecordId: record.id,
        error: errorToLoggable(error),
      });
    });
  }
}
