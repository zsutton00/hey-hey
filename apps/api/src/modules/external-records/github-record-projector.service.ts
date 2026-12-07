import { Injectable, Logger } from '@nestjs/common';
import { ExternalRecord } from '@prisma/client';
import { GitHubWebhookAcceptedEvent } from 'src/core/events/types/domain-events';
import { errorToLoggable } from 'src/utils/logging.util';
import { ExternalRecordAssociationService } from './external-record-association.service';
import {
  ExternalRecordService,
  ExternalRecordUpsertInput,
} from './external-record.service';
import {
  mapIssueOpeningToRecordFacts,
  readAcceptedIssueOpening,
} from './github-issue.mapper';
import {
  AcceptedGitHubMerge,
  mapMergeToRecordFacts,
  readAcceptedMerge,
} from './github-pull-request.mapper';

export interface ProjectedGitHubMerge {
  record: ExternalRecord;
  merge: AcceptedGitHubMerge;
}

export type ProjectedGitHubActivity =
  | ({ kind: 'pull_request_merged' } & ProjectedGitHubMerge)
  | { kind: 'issue_opened'; record: ExternalRecord };

/**
 * Owns the projection of accepted GitHub activity (merged pull requests and opened issues)
 * into External Records. Persistence is the source of truth; association enrichment is
 * best-effort, applies to merges only and never blocks it.
 */
@Injectable()
export class GitHubRecordProjector {
  private readonly logger = new Logger(GitHubRecordProjector.name);

  constructor(
    private readonly externalRecords: ExternalRecordService,
    private readonly associations: ExternalRecordAssociationService,
  ) {}

  /** Returns the persisted record, or null when the delivery produces no record. */
  async projectAcceptedActivity(
    event: GitHubWebhookAcceptedEvent,
  ): Promise<ProjectedGitHubActivity | null> {
    const merge = readAcceptedMerge(event);
    if (merge) {
      const record = await this.persist(event, mapMergeToRecordFacts(merge));
      this.enrichInBackground(record, merge, event.id);

      return { kind: 'pull_request_merged', record, merge };
    }

    const opening = readAcceptedIssueOpening(event);
    if (opening) {
      const record = await this.persist(
        event,
        mapIssueOpeningToRecordFacts(opening),
      );

      return { kind: 'issue_opened', record };
    }

    this.logger.debug(
      'Skipping External Record projection; delivery is not a merged pull request or an opened issue',
      {
        eventId: event.id,
        inboxId: event.payload.inboxId,
        eventName: event.payload.eventName,
        action: event.payload.action,
        hasIssueFacts: Boolean(event.payload.issue),
      },
    );
    return null;
  }

  private async persist(
    event: GitHubWebhookAcceptedEvent,
    facts: Omit<
      ExternalRecordUpsertInput,
      'organizationId' | 'projectId' | 'integrationId'
    >,
  ): Promise<ExternalRecord> {
    const { payload } = event;

    try {
      const { record, outcome } = await this.externalRecords.upsert({
        organizationId: payload.organizationId,
        projectId: payload.projectId,
        integrationId: payload.integrationId,
        ...facts,
      });

      this.logger.log('Projected GitHub activity into External Record', {
        eventId: event.id,
        inboxId: payload.inboxId,
        externalRecordId: record.id,
        recordType: record.recordType,
        outcome,
        revision: record.revision,
      });

      return record;
    } catch (error) {
      this.logger.error(
        'Failed to project GitHub activity into External Record',
        {
          eventId: event.id,
          inboxId: payload.inboxId,
          integrationId: payload.integrationId,
          projectId: payload.projectId,
          recordType: facts.recordType,
          error: errorToLoggable(error),
        },
      );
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
