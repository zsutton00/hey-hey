import { z } from 'zod';

import { canonicalWorktreePath, type CheckedOutPlace } from '../../git/worktree';
import type { ServerLogger } from '../../server/logger';

const PAGE_SIZE = 100;
const MAX_PAGES_PER_PLACE = 50;

const placesResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    places: z.array(
      z.object({
        key: z.string(),
        kind: z.enum(['MAIN_FOLDER', 'WORKTREE']).optional(),
        branch: z.string().nullable().optional(),
        worktreePath: z.string().optional(),
        notRecorded: z.boolean().optional(),
      }),
    ),
  }),
});

// Records are parsed one at a time, so one bad record never hides the others.
const changesResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({ records: z.array(z.unknown()), hasMore: z.boolean() }),
});

const recordSchema = z.object({
  report: z.object({ id: z.string().uuid(), payload: z.unknown() }),
});

/** Records from before edits were recorded list their files in `filesChanged` only. */
const recordFilesSchema = z.union([
  z
    .object({ edits: z.array(z.object({ path: z.string().min(1) })).nonempty() })
    .transform(({ edits }) => edits.map((edit) => edit.path)),
  z
    .object({ filesChanged: z.array(z.string().min(1)) })
    .transform((payload) => payload.filesChanged),
]);

/** One change record and its files, or why its files could not be read. */
export type UncommittedRecord =
  | { id: string; files: string[] }
  | { id: string; unreadable: string };

export interface ChangeRecordReadInput {
  apiBaseUrl: string;
  fetchImpl: typeof fetch;
  token: string;
  organizationId: string;
  projectId: string;
  agentSessionId: string;
  serviceId: string;
  checkout: CheckedOutPlace;
}

type RecordedPlace = z.infer<typeof placesResponseSchema>['data']['places'][number];

/** Whether a recorded edit place is the checkout git reports, comparing worktree folders resolved. */
const isCheckoutPlace = async (
  place: RecordedPlace,
  checkout: CheckedOutPlace,
): Promise<boolean> => {
  if (place.kind !== checkout.kind || place.branch !== checkout.branch) {
    return false;
  }
  if (checkout.kind === 'MAIN_FOLDER') {
    return true;
  }
  if (!place.worktreePath || !checkout.worktreePath) {
    return false;
  }
  const [recorded, current] = await Promise.all([
    canonicalWorktreePath(place.worktreePath),
    canonicalWorktreePath(checkout.worktreePath),
  ]);
  return recorded === current;
};

/**
 * Reads every change record of one Service that could belong to the checkout:
 * records with an edit recorded in it, plus records with no recorded place,
 * which cannot be shown to be elsewhere. A COMMIT report may link or clear
 * only these.
 */
export class ChangeRecordScopeReader {
  public constructor(private readonly logger: ServerLogger) {}

  public async read(
    input: ChangeRecordReadInput,
    filter: { uncommittedOnly?: boolean } = {},
  ): Promise<UncommittedRecord[]> {
    const scope = new URLSearchParams({
      serviceId: input.serviceId,
      ...(filter.uncommittedOnly ? { committed: 'false' } : {}),
    });
    const places = await this.get(
      input,
      `/reports/changes/places?${scope.toString()}`,
      placesResponseSchema,
    );
    const keys: string[] = [];
    for (const place of places.data.places) {
      if (place.notRecorded || (await isCheckoutPlace(place, input.checkout))) {
        keys.push(place.key);
      }
    }

    const records = new Map<string, UncommittedRecord>();
    for (const key of keys) {
      for (let page = 0; page < MAX_PAGES_PER_PLACE; page += 1) {
        const query = new URLSearchParams({
          ...Object.fromEntries(scope),
          placeKey: key,
          limit: String(PAGE_SIZE),
          offset: String(page * PAGE_SIZE),
        });
        const response = await this.get(
          input,
          `/reports/changes?${query.toString()}`,
          changesResponseSchema,
        );
        for (const item of response.data.records) {
          const record = this.readRecord(input, item);
          if (record) {
            records.set(record.id, record);
          }
        }
        if (!response.data.hasMore) {
          break;
        }
        if (page === MAX_PAGES_PER_PLACE - 1) {
          this.logger.warn('local.changes_commit.records.scope_truncated', {
            agentSessionId: input.agentSessionId,
            serviceId: input.serviceId,
            readPerPlace: MAX_PAGES_PER_PLACE * PAGE_SIZE,
          });
        }
      }
    }

    this.logger.debug('local.changes_commit.records.scope_read', {
      agentSessionId: input.agentSessionId,
      serviceId: input.serviceId,
      placeKeyCount: keys.length,
      recordCount: records.size,
    });
    return [...records.values()];
  }

  private readRecord(input: ChangeRecordReadInput, item: unknown): UncommittedRecord | null {
    const record = recordSchema.safeParse(item);
    if (!record.success) {
      this.logger.warn('local.changes_commit.records.record_unidentified', {
        agentSessionId: input.agentSessionId,
        serviceId: input.serviceId,
        issues: record.error.issues.slice(0, 5).map((issue) => issue.path.join('.')),
      });
      return null;
    }
    const { id, payload } = record.data.report;
    const files = recordFilesSchema.safeParse(payload);
    if (!files.success) {
      this.logger.warn('local.changes_commit.records.files_unreadable', {
        agentSessionId: input.agentSessionId,
        serviceId: input.serviceId,
        implementReportId: id,
        issues: files.error.issues.slice(0, 5).map((issue) => issue.code),
      });
      return { id, unreadable: 'The list of files in this change record could not be read.' };
    }
    return { id, files: files.data };
  }

  private async get<T>(
    input: ChangeRecordReadInput,
    route: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<T> {
    const url =
      input.apiBaseUrl.replace(/\/+$/u, '') +
      `/organizations/${encodeURIComponent(input.organizationId)}` +
      `/projects/${encodeURIComponent(input.projectId)}${route}`;
    const response = await input.fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${input.token}`,
        Accept: 'application/json',
        'X-Organization-ID': input.organizationId,
        'X-Project-ID': input.projectId,
        'X-Agent-Session-ID': input.agentSessionId,
      },
    });
    if (!response.ok) {
      this.logger.warn('local.changes_commit.records.read_failed', {
        agentSessionId: input.agentSessionId,
        serviceId: input.serviceId,
        status: response.status,
      });
      throw new Error(`Change records could not be read: HTTP ${String(response.status)}`);
    }
    const body: unknown = await response.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      this.logger.warn('local.changes_commit.records.response_invalid', {
        agentSessionId: input.agentSessionId,
        serviceId: input.serviceId,
        issues: parsed.error.issues.slice(0, 5).map((issue) => issue.path.join('.')),
      });
      throw new Error('Change records response did not match the Changes list contract');
    }
    return parsed.data;
  }
}
