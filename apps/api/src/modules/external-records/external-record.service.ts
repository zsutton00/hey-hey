import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  EntityType,
  ExternalRecord,
  ExternalRecordProvider,
  ExternalRecordType,
  Prisma,
} from '@prisma/client';
import {
  ExternalRecordDto,
  ExternalRecordListResponseDto,
  GitHubPullRequestLocator,
} from '@hey-hey/contracts/api/models';
import { ServerStateException } from 'src/common/exceptions/server-state.exceptions';
import { runWithWorkflowContext } from 'src/core/events/context-utils';
import { EVENT_TYPES } from 'src/core/events/types/event.types';
import { OutboxStore } from 'src/services/outbox-store.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { EntityRegistryService } from 'src/services/entity-registry/entity-registry.service';
import {
  ExternalRecordId,
  IntegrationId,
  OrganizationId,
  ProjectId,
} from 'src/types';
import { isGitHubPullRequestLocator } from './github-pull-request.mapper';

export class UnsupportedStoredLocatorException extends ServerStateException {
  constructor(
    readonly recordType: ExternalRecordType,
    readonly schemaVersion: number,
  ) {
    super(
      'EXTERNAL_RECORD_STORED_LOCATOR_UNSUPPORTED',
      'Stored locator does not match the GitHub pull request locator schema',
    );
  }
}

export interface ExternalRecordUpsertInput {
  organizationId: OrganizationId;
  projectId: ProjectId;
  integrationId: IntegrationId | string;
  provider: ExternalRecordProvider;
  recordType: ExternalRecordType;
  providerExternalId: string;
  sourceUrl: string;
  displayLabel: string;
  observedAt: Date;
  sourceUpdatedAt: Date | null;
  schemaVersion: number;
  locator: GitHubPullRequestLocator;
}

export type ExternalRecordUpsertOutcome = 'created' | 'revised' | 'unchanged';

export interface ExternalRecordUpsertResult {
  record: ExternalRecord;
  outcome: ExternalRecordUpsertOutcome;
}

export interface ExternalRecordListFilters {
  provider?: ExternalRecordProvider;
  recordType?: ExternalRecordType;
  startDate?: string;
  endDate?: string;
  query?: string;
  cursor?: string;
  limit?: number;
}

export const EXTERNAL_RECORD_DEFAULT_LIMIT = 25;
export const EXTERNAL_RECORD_MAX_LIMIT = 100;

interface ListCursor {
  observedAt: string;
  id: string;
}

@Injectable()
export class ExternalRecordService {
  private readonly logger = new Logger(ExternalRecordService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly entityRegistry: EntityRegistryService,
    private readonly outbox: OutboxStore,
  ) {}

  /**
   * Upserts by (integrationId, recordType, providerExternalId). The Hey Hey identity
   * is stable across calls; revision moves only when the pointer or a searchable
   * discovery fact changes.
   */
  async upsert(
    input: ExternalRecordUpsertInput,
  ): Promise<ExternalRecordUpsertResult> {
    try {
      return await this.upsertOnce(input);
    } catch (error) {
      if (!this.isUniqueViolation(error)) {
        throw error;
      }

      // A concurrent writer created the row between our read and insert; converge on it.
      this.logger.warn(
        'External Record upsert raced with a concurrent create',
        {
          integrationId: input.integrationId,
          recordType: input.recordType,
          providerExternalId: input.providerExternalId,
        },
      );
      return this.upsertOnce(input);
    }
  }

  async findOne(
    organizationId: OrganizationId,
    projectId: ProjectId,
    externalRecordId: ExternalRecordId,
  ): Promise<ExternalRecordDto> {
    const record = await this.prisma.db.externalRecord.findFirst({
      where: { id: externalRecordId, organizationId, projectId },
    });

    if (!record) {
      throw new NotFoundException(
        `External Record ${externalRecordId} not found in this project`,
      );
    }

    return this.toDto(record);
  }

  async list(
    organizationId: OrganizationId,
    projectId: ProjectId,
    filters: ExternalRecordListFilters,
  ): Promise<ExternalRecordListResponseDto> {
    const limit = filters.limit ?? EXTERNAL_RECORD_DEFAULT_LIMIT;
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > EXTERNAL_RECORD_MAX_LIMIT
    ) {
      throw new BadRequestException(
        `limit must be an integer between 1 and ${EXTERNAL_RECORD_MAX_LIMIT}`,
      );
    }

    const and: Prisma.ExternalRecordWhereInput[] = [];
    const startDate = this.parseDate('startDate', filters.startDate);
    const endDate = this.parseDate('endDate', filters.endDate);
    const query = filters.query?.trim();

    if (query) {
      and.push({
        OR: [
          { displayLabel: { contains: query, mode: 'insensitive' } },
          { providerExternalId: { contains: query, mode: 'insensitive' } },
        ],
      });
    }

    if (filters.cursor) {
      const cursor = this.decodeCursor(filters.cursor);
      const cursorDate = new Date(cursor.observedAt);
      and.push({
        OR: [
          { observedAt: { lt: cursorDate } },
          { observedAt: cursorDate, id: { lt: cursor.id } },
        ],
      });
    }

    const rows = await this.prisma.db.externalRecord.findMany({
      where: {
        organizationId,
        projectId,
        ...(filters.provider ? { provider: filters.provider } : {}),
        ...(filters.recordType ? { recordType: filters.recordType } : {}),
        ...(startDate || endDate
          ? {
              observedAt: {
                ...(startDate ? { gte: startDate } : {}),
                ...(endDate ? { lte: endDate } : {}),
              },
            }
          : {}),
        ...(and.length > 0 ? { AND: and } : {}),
      },
      orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last ? this.encodeCursor(last) : null;

    return {
      records: page.map((row) => this.toDto(row)),
      nextCursor,
    };
  }

  /** Finds the record projected for a GitHub pull request, by the locator the record stores. */
  async findGitHubPullRequest(
    organizationId: OrganizationId,
    projectId: ProjectId,
    repositoryName: string,
    pullRequestNumber: number,
  ): Promise<ExternalRecord[]> {
    return this.prisma.db.externalRecord.findMany({
      where: {
        organizationId,
        projectId,
        provider: ExternalRecordProvider.GITHUB,
        recordType: ExternalRecordType.GITHUB_PULL_REQUEST,
        AND: [
          { locator: { path: ['repositoryName'], equals: repositoryName } },
          {
            locator: { path: ['pullRequestNumber'], equals: pullRequestNumber },
          },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: 2,
    });
  }

  toDto(record: ExternalRecord): ExternalRecordDto {
    if (!isGitHubPullRequestLocator(record.locator)) {
      throw new UnsupportedStoredLocatorException(
        record.recordType,
        record.schemaVersion,
      );
    }

    return {
      id: record.id as ExternalRecordId,
      organizationId: record.organizationId as OrganizationId,
      projectId: record.projectId as ProjectId,
      integrationId: record.integrationId,
      provider: record.provider,
      recordType: record.recordType,
      externalIdentity: record.providerExternalId,
      sourceUrl: record.sourceUrl,
      displayLabel: record.displayLabel,
      observedAt: record.observedAt.toISOString(),
      ...(record.sourceUpdatedAt
        ? { sourceUpdatedAt: record.sourceUpdatedAt.toISOString() }
        : {}),
      revision: String(record.revision),
      schemaVersion: record.schemaVersion,
      locator: record.locator,
    } satisfies ExternalRecordDto;
  }

  private async upsertOnce(
    input: ExternalRecordUpsertInput,
  ): Promise<ExternalRecordUpsertResult> {
    return this.prisma.db.$transaction(async (tx) => {
      const existing = await this.readLockedByIdentity(
        tx as unknown as Prisma.TransactionClient,
        input,
      );

      const result = existing
        ? await this.updateExisting(
            tx as unknown as Prisma.TransactionClient,
            existing,
            input,
          )
        : {
            record: await tx.externalRecord.create({
              data: {
                organizationId: input.organizationId,
                projectId: input.projectId,
                integrationId: input.integrationId,
                provider: input.provider,
                recordType: input.recordType,
                providerExternalId: input.providerExternalId,
                sourceUrl: input.sourceUrl,
                displayLabel: input.displayLabel,
                observedAt: input.observedAt,
                sourceUpdatedAt: input.sourceUpdatedAt,
                schemaVersion: input.schemaVersion,
                locator: input.locator as unknown as Prisma.InputJsonValue,
              },
            }),
            outcome: 'created' as const,
          };

      await this.entityRegistry.registerEntity(
        {
          organizationId: input.organizationId,
          entityId: result.record.id,
          entityType: EntityType.EXTERNAL_RECORD,
          name: result.record.displayLabel,
        },
        tx as unknown as Prisma.TransactionClient,
      );

      if (result.outcome !== 'unchanged' || result.record !== existing) {
        const snapshot = {
          organizationId: input.organizationId,
          projectId: input.projectId,
          externalRecord: this.toDto(result.record),
        };
        const aggregate = {
          aggregateType: 'external_record' as const,
          aggregateId: snapshot.externalRecord.id,
        };
        await runWithWorkflowContext(
          {
            sourceService: ExternalRecordService.name,
            sourceMethod: 'upsert',
            context: snapshot,
          },
          () =>
            existing
              ? this.outbox.storeEventInTransaction(tx, {
                  ...aggregate,
                  eventType: EVENT_TYPES.EXTERNAL_RECORD.UPDATED,
                  payload: {
                    ...snapshot,
                    payloadType: EVENT_TYPES.EXTERNAL_RECORD.UPDATED,
                  },
                })
              : this.outbox.storeEventInTransaction(tx, {
                  ...aggregate,
                  eventType: EVENT_TYPES.EXTERNAL_RECORD.CREATED,
                  payload: {
                    ...snapshot,
                    payloadType: EVENT_TYPES.EXTERNAL_RECORD.CREATED,
                  },
                }),
        );
      }

      return result;
    });
  }

  /**
   * Reads the record for an identity while holding its row lock, so concurrent writers
   * for one identity compare and update one after another. The row is re-read after the
   * lock is granted: under READ COMMITTED the re-read sees the previous writer's commit.
   */
  private async readLockedByIdentity(
    tx: Prisma.TransactionClient,
    input: ExternalRecordUpsertInput,
  ): Promise<ExternalRecord | null> {
    const unlocked = await tx.externalRecord.findUnique({
      where: {
        integrationId_recordType_providerExternalId: {
          integrationId: input.integrationId,
          recordType: input.recordType,
          providerExternalId: input.providerExternalId,
        },
      },
      select: { id: true },
    });

    if (!unlocked) {
      return null;
    }

    await tx.$queryRaw`SELECT id FROM external_records WHERE id = ${unlocked.id} FOR UPDATE`;

    return tx.externalRecord.findUnique({ where: { id: unlocked.id } });
  }

  private async updateExisting(
    tx: Prisma.TransactionClient,
    existing: ExternalRecord,
    input: ExternalRecordUpsertInput,
  ): Promise<ExternalRecordUpsertResult> {
    // Ordering rule: a delivery replaces the pointer only if it was observed strictly
    // after the stored one. An older delivery must not restore an older URL, label or
    // locator, and a tie is not newer, so the stored facts win. Replaying A, B, A with
    // equal observation times therefore stays on A and never increments the revision.
    const isNotNewer = input.observedAt <= existing.observedAt;
    const pointerChanged =
      !isNotNewer &&
      (existing.sourceUrl !== input.sourceUrl ||
        existing.displayLabel !== input.displayLabel ||
        existing.schemaVersion !== input.schemaVersion ||
        !this.sameLocator(existing.locator, input.locator));

    // Timestamps move forward only, so replaying an older delivery cannot regress them.
    const observedAt =
      input.observedAt > existing.observedAt
        ? input.observedAt
        : existing.observedAt;
    const sourceUpdatedAt =
      input.sourceUpdatedAt &&
      (!existing.sourceUpdatedAt ||
        input.sourceUpdatedAt > existing.sourceUpdatedAt)
        ? input.sourceUpdatedAt
        : existing.sourceUpdatedAt;
    const timestampsChanged =
      observedAt.getTime() !== existing.observedAt.getTime() ||
      sourceUpdatedAt?.getTime() !== existing.sourceUpdatedAt?.getTime();

    if (!pointerChanged && !timestampsChanged) {
      return { record: existing, outcome: 'unchanged' };
    }

    const record = await tx.externalRecord.update({
      where: { id: existing.id },
      data: {
        observedAt,
        sourceUpdatedAt,
        ...(pointerChanged
          ? {
              sourceUrl: input.sourceUrl,
              displayLabel: input.displayLabel,
              schemaVersion: input.schemaVersion,
              locator: input.locator as unknown as Prisma.InputJsonValue,
              revision: { increment: 1 },
            }
          : {}),
      },
    });

    return { record, outcome: pointerChanged ? 'revised' : 'unchanged' };
  }

  private sameLocator(
    stored: Prisma.JsonValue,
    incoming: GitHubPullRequestLocator,
  ): boolean {
    return (
      isGitHubPullRequestLocator(stored) &&
      stored.repositoryName === incoming.repositoryName &&
      stored.pullRequestNumber === incoming.pullRequestNumber
    );
  }

  private parseDate(name: string, value: string | undefined): Date | undefined {
    if (value === undefined) {
      return undefined;
    }

    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${name} must be an ISO date-time`);
    }

    return parsed;
  }

  private encodeCursor(record: ExternalRecord): string {
    const cursor: ListCursor = {
      observedAt: record.observedAt.toISOString(),
      id: record.id,
    };
    return Buffer.from(JSON.stringify(cursor)).toString('base64url');
  }

  private decodeCursor(raw: string): ListCursor {
    try {
      const parsed = JSON.parse(
        Buffer.from(raw, 'base64url').toString('utf8'),
      ) as Partial<ListCursor>;
      if (
        typeof parsed.id === 'string' &&
        typeof parsed.observedAt === 'string' &&
        !Number.isNaN(new Date(parsed.observedAt).getTime())
      ) {
        return { id: parsed.id, observedAt: parsed.observedAt };
      }
    } catch {
      // fall through to the rejection below
    }

    throw new BadRequestException(
      'cursor is not a valid External Record cursor',
    );
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    );
  }
}
