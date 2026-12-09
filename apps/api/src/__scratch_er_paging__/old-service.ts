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
import { isGitHubPullRequestLocator } from 'src/modules/external-records/github-pull-request.mapper';

export class UnsupportedStoredLocatorException extends ServerStateException {
  constructor(
    /** As stored, so it may be a type this release does not know. */
    readonly recordType: string,
    readonly schemaVersion: number,
    diagnostic = 'Stored locator does not match the GitHub pull request locator schema',
  ) {
    super('EXTERNAL_RECORD_STORED_LOCATOR_UNSUPPORTED', diagnostic);
  }
}

/**
 * A newer release can store a provider or record type that this one does not know.
 * Prisma throws on reading such a row, so Prisma record reads leave those rows out.
 */
const KNOWN_TYPES_ONLY = {
  provider: { in: Object.values(ExternalRecordProvider) },
  recordType: { in: Object.values(ExternalRecordType) },
} satisfies Prisma.ExternalRecordWhereInput;

/**
 * Rows read at a time once a listing's first read has run into unreadable rows, so
 * a long run of them costs few reads.
 */
const LIST_CONTINUATION_BATCH_SIZE = 100;

interface UnknownTypeRow {
  id: string;
  provider: string;
  recordType: string;
  schemaVersion: number;
}

/** A row as stored, so its provider and record type may be unknown to this release. */
type StoredRecordRow = Omit<ExternalRecord, 'provider' | 'recordType'> & {
  provider: string;
  recordType: string;
};

function isKnownTypeRow(row: StoredRecordRow): row is ExternalRecord {
  return (
    Object.values<string>(ExternalRecordProvider).includes(row.provider) &&
    Object.values<string>(ExternalRecordType).includes(row.recordType)
  );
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
      where: {
        id: externalRecordId,
        organizationId,
        projectId,
        ...KNOWN_TYPES_ONLY,
      },
    });

    if (record) {
      return this.toDto(record);
    }

    const unknown = await this.findUnknownTypeRow(
      organizationId,
      projectId,
      externalRecordId,
    );
    if (unknown) {
      throw this.unknownTypeException(unknown);
    }

    throw new NotFoundException(
      `External Record ${externalRecordId} not found in this project`,
    );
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
    const cursor = filters.cursor
      ? this.decodeCursor(filters.cursor)
      : undefined;
    const listing: Prisma.ExternalRecordWhereInput = {
      organizationId,
      projectId,
      AND: and,
    };
    const { readable, stoppedAt } = await this.oldRows(
      { AND: [listing, KNOWN_TYPES_ONLY] },
      cursor,
      limit + 1,
    );
    await this.oldLog(organizationId, projectId, {
      AND: [
        listing,
        ...(cursor ? [this.olderThan(cursor)] : []),
        ...(stoppedAt ? [{ NOT: this.olderThan(stoppedAt) }] : []),
      ],
    });
    const page = readable.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      readable.length > limit && last
        ? this.encodeCursor(this.positionOf(last.row))
        : null;
    return { records: page.map(({ dto }) => dto), nextCursor };
  }

  private async oldRows(
    where: Prisma.ExternalRecordWhereInput,
    cursor: ListCursor | undefined,
    count: number,
  ) {
    const readable: Array<{ row: ExternalRecord; dto: ExternalRecordDto }> = [];
    let after = cursor;
    while (readable.length < count) {
      const batch = await this.prisma.db.externalRecord.findMany({
        where: after ? { AND: [where, this.olderThan(after)] } : where,
        orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
        take: count,
      });
      for (const row of batch) {
        const dto = this.toListedDto(row);
        if (dto) {
          readable.push({ row, dto });
        }
      }
      const oldest = batch[batch.length - 1];
      if (batch.length < count || !oldest) {
        return { readable, stoppedAt: undefined };
      }
      after = this.positionOf(oldest);
    }
    return { readable, stoppedAt: after };
  }

  private olderThan(cursor: ListCursor): Prisma.ExternalRecordWhereInput {
    const observedAt = new Date(cursor.observedAt);
    return {
      OR: [
        { observedAt: { lt: observedAt } },
        { observedAt, id: { lt: cursor.id } },
      ],
    };
  }

  private async oldLog(
    organizationId: OrganizationId,
    projectId: ProjectId,
    where: Prisma.ExternalRecordWhereInput,
  ) {
    let afterId: string | undefined;
    do {
      const matches = await this.prisma.db.externalRecord.findMany({
        where: {
          AND: [
            where,
            {
              OR: [
                { provider: { notIn: Object.values(ExternalRecordProvider) } },
                { recordType: { notIn: Object.values(ExternalRecordType) } },
              ],
            },
            ...(afterId ? [{ id: { gt: afterId } }] : []),
          ],
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: 100,
      });
      if (matches.length === 0) {
        return;
      }
      const rows = await this.prisma.db.$queryRaw<UnknownTypeRow[]>`
        SELECT id, provider::text AS "provider", record_type::text AS "recordType", schema_version AS "schemaVersion"
        FROM external_records
        WHERE organization_id = ${organizationId} AND project_id = ${projectId} AND id IN (${Prisma.join(matches.map(({ id }) => id))})
          AND (provider::text NOT IN (${Prisma.join(Object.values(ExternalRecordProvider))}) OR record_type::text NOT IN (${Prisma.join(Object.values(ExternalRecordType))}))`;
      for (const row of rows) {
        this.logOmittedRow(
          organizationId,
          projectId,
          row.id,
          this.unknownTypeException(row),
        );
      }
      afterId =
        matches.length === 100 ? matches[matches.length - 1]?.id : undefined;
    } while (afterId);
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

  /**
   * Reads older rows in order until the page is full and one more readable row shows
   * that another page exists, so unreadable rows never shorten or empty a page. The
   * continuation cursor sits just before that row, so the next page does not read
   * the unreadable rows in between again.
   */
  private async readListPage(
    conditions: Prisma.Sql[],
    cursor: ListCursor | undefined,
    limit: number,
  ): Promise<ExternalRecordListResponseDto> {
    const records: ExternalRecordDto[] = [];
    let after = cursor;
    let batchSize = limit + 1;

    while (true) {
      const batch = await this.readListRows(conditions, after, batchSize);

      for (const row of batch) {
        const dto = this.toListedDto(row);
        if (dto && after && records.length === limit) {
          return { records, nextCursor: this.encodeCursor(after) };
        }
        if (dto) {
          records.push(dto);
        }
        after = this.positionOf(row);
      }

      if (batch.length < batchSize) {
        return { records, nextCursor: null };
      }
      batchSize = LIST_CONTINUATION_BATCH_SIZE;
    }
  }

  /** Raw SQL so that one read also returns the rows Prisma cannot decode. */
  private async readListRows(
    conditions: Prisma.Sql[],
    after: ListCursor | undefined,
    count: number,
  ): Promise<StoredRecordRow[]> {
    const where = after
      ? [
          ...conditions,
          Prisma.sql`(observed_at, id) < (${new Date(after.observedAt)}, ${after.id})`,
        ]
      : conditions;

    return this.prisma.db.$queryRaw<StoredRecordRow[]>`
      SELECT id,
             organization_id AS "organizationId",
             project_id AS "projectId",
             integration_id AS "integrationId",
             provider::text AS "provider",
             record_type::text AS "recordType",
             provider_external_id AS "providerExternalId",
             source_url AS "sourceUrl",
             display_label AS "displayLabel",
             observed_at AS "observedAt",
             source_updated_at AS "sourceUpdatedAt",
             revision,
             schema_version AS "schemaVersion",
             locator,
             created_at AS "createdAt",
             updated_at AS "updatedAt"
      FROM external_records
      WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY observed_at DESC, id DESC
      LIMIT ${count}
    `;
  }

  /** The row's DTO, or undefined after logging why the row cannot be read. */
  private toListedDto(row: StoredRecordRow): ExternalRecordDto | undefined {
    try {
      if (!isKnownTypeRow(row)) {
        throw this.unknownTypeException(row);
      }
      return this.toDto(row);
    } catch (error) {
      if (!(error instanceof UnsupportedStoredLocatorException)) {
        throw error;
      }
      this.logOmittedRow(row.organizationId, row.projectId, row.id, error);
      return undefined;
    }
  }

  private logOmittedRow(
    organizationId: string,
    projectId: string,
    externalRecordId: string,
    cause: UnsupportedStoredLocatorException,
  ): void {
    this.logger.warn('External Record left out of the list: unreadable', {
      organizationId,
      projectId,
      externalRecordId,
      code: cause.errorCode,
      recordType: cause.recordType,
      schemaVersion: cause.schemaVersion,
      reason: cause.diagnostic,
    });
  }

  /** Raw SQL because Prisma cannot decode the values being looked for. */
  private async findUnknownTypeRow(
    organizationId: OrganizationId,
    projectId: ProjectId,
    externalRecordId: ExternalRecordId,
  ): Promise<UnknownTypeRow | undefined> {
    const [row] = await this.prisma.db.$queryRaw<UnknownTypeRow[]>`
      SELECT id,
             provider::text AS "provider",
             record_type::text AS "recordType",
             schema_version AS "schemaVersion"
      FROM external_records
      WHERE organization_id = ${organizationId}
        AND project_id = ${projectId}
        AND id = ${externalRecordId}
        AND (
          provider::text NOT IN (${Prisma.join(Object.values(ExternalRecordProvider))})
          OR record_type::text NOT IN (${Prisma.join(Object.values(ExternalRecordType))})
        )
    `;

    return row;
  }

  private unknownTypeException(
    row: UnknownTypeRow,
  ): UnsupportedStoredLocatorException {
    return new UnsupportedStoredLocatorException(
      row.recordType,
      row.schemaVersion,
      `This release does not know provider ${row.provider} with record type ${row.recordType}`,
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

  private positionOf(record: StoredRecordRow): ListCursor {
    return { observedAt: record.observedAt.toISOString(), id: record.id };
  }

  private encodeCursor(cursor: ListCursor): string {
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
