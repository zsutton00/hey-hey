import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Tool,
  Context,
  MCP_TOOL_METADATA_KEY,
  type ToolOptions,
} from '@rekog/mcp-nest';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Request } from 'express';
import { UnifiedSearchService } from '../../services/unified-search/unified-search.service';
import {
  CanonicalDesignDocMetadata,
  CanonicalTaskMetadata,
  EntityType,
  HelpDemoDsl,
  HelpDemoPreset,
  HelpNodeWithBody,
  HelpSearchResponse,
  UnifiedSearchRequest,
  UnifiedSearchResult,
} from '@hey-hey/contracts/api/models';
import { SearchProjection } from '../../generated/graphs';
import { WorkItemTypeRegistryService } from '../../services/tasks/work-item-type-registry.service';
import { HelpService } from '../../services/help.service';
import { ProjectId } from '../../types';
import {
  AuthContext,
  extractAuthContext,
  isAuthContext,
  isProjectId,
  mcpError,
  paginationFields,
  resolveProjectId,
  truncate,
} from './mcp-tool.utils';
import {
  ENVELOPE_ALLOWANCE,
  SEARCH_RESPONSE_CHARACTER_BUDGET,
} from './response-budget';
import { SearchCacheService } from './search-cache.service';
import {
  SearchReceiptStore,
  type SearchReceiptScope,
} from './search-receipt.store';

const MAX_SNIPPET_LENGTH = 300;
const MAX_HELP_SEARCH_RESULTS = 50;

/**
 * Upper bound on the number of queries a single `unified_search` call may
 * batch. Bounds blast radius: each query fans out to the graph and embeddings
 * services, so the worst-case backend load scales with this cap.
 */
const MAX_UNIFIED_SEARCH_QUERIES = 5;

/** Most results one batched `unified_search` call returns across its queries. */
const BATCH_RESULT_LIMIT_VARIABLE = 'MCP_UNIFIED_SEARCH_BATCH_RESULT_LIMIT';
const DEFAULT_BATCH_RESULT_LIMIT = 25;

/**
 * Read the batch result limit, failing startup on a value that cannot be
 * honored: every query of a full batch keeps at least one result.
 */
function readBatchResultLimit(config: ConfigService): number {
  const configured = config.get<string | number>(
    BATCH_RESULT_LIMIT_VARIABLE,
    DEFAULT_BATCH_RESULT_LIMIT,
  );
  const limit = Number(configured);

  if (!Number.isInteger(limit) || limit < MAX_UNIFIED_SEARCH_QUERIES) {
    throw new Error(
      `${BATCH_RESULT_LIMIT_VARIABLE} must be an integer of at least ` +
        `${MAX_UNIFIED_SEARCH_QUERIES}; received "${configured}".`,
    );
  }

  return limit;
}

export const UNIFIED_SEARCH_ENTITY_TYPES = [
  'TASK',
  'DESIGN_DOC',
  'MESSAGE',
  'EXTERNAL_RECORD',
] as const;

const WORK_ITEM_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
const DESIGN_DOC_TEMPLATES = [
  'ADR',
  'DECISION',
  'BRAINSTORM',
  'PLAN_DOCUMENT',
] as const;
const DESIGN_DOC_STATUSES = ['DRAFTING', 'IN_REVIEW', 'READY'] as const;
const MAX_WORK_ITEM_TYPES = 20;
const MAX_STATUS_NAMES = 20;
const MAX_TYPES_LISTED_IN_STATUS_ERROR = 5;
/**
 * A search that returns items reached only by following links rebuilds its
 * list from the first result on every call, so each item keeps one position
 * across pages. The embeddings request returns at most 100 results, one of
 * which is held back to tell whether more exist.
 */
const MAX_LINKED_LIST_END = 99;

/** Order-independent digest of a resolved exclusion, so cache keys stay small and stable. */
const fingerprintEntityIds = (entityIds: readonly string[]): string =>
  createHash('sha256')
    .update([...new Set(entityIds)].sort().join(','))
    .digest('hex');

// NOTE: do not wrap this schema in `.refine()`/`.superRefine()`. Those produce
// a ZodEffects, which breaks MCP tool schema generation. The exactly-one-of
// `query`/`queries` constraint is enforced at runtime in the handler instead.
export const unifiedSearchParameters = z.object({
  query: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Natural language search query for a single search. Provide exactly ' +
        'one of `query` or `queries`.',
    ),
  queries: z
    .array(z.string().min(1))
    .min(1)
    .max(MAX_UNIFIED_SEARCH_QUERIES)
    .optional()
    .describe(
      'Batch of natural language search queries (max ' +
        `${MAX_UNIFIED_SEARCH_QUERIES}) run in a single call. Returns one ` +
        'result group per query, ordered to match this array, so callers can ' +
        'correlate results back to the originating query. Use to fan out ' +
        'related orientation searches without multiple round-trips. Provide ' +
        'exactly one of `query` or `queries`.',
    ),
  entityTypes: z
    .array(z.enum(UNIFIED_SEARCH_ENTITY_TYPES))
    .optional()
    .describe(
      'Optional list of entity types to scope the search to. When omitted, ' +
        'returns hits across work items (TASK), design docs and messages. ' +
        'Provide a subset (e.g. ["MESSAGE"]) to scope results. To narrow ' +
        'work items by type use workItemTypes instead. Applies to every ' +
        'query in a batch.',
    ),
  downrankUnreviewed: z
    .boolean()
    .optional()
    .describe(
      'When true, deprioritizes system-generated entities that have not been ' +
        'reviewed by a human (e.g. tasks still in a refining state). Use this ' +
        'when searching for evidence or background context where human-reviewed ' +
        'content should be preferred. Do NOT set this when looking up a specific ' +
        'entity by name. Applies to every query in a batch.',
    ),
  createdAfter: z
    .string()
    .datetime()
    .optional()
    .describe(
      'Optional ISO-8601 date-time lower bound. When set, only entities ' +
        'created at or after this instant are returned. Use to scope results ' +
        'to recent work (e.g. "2026-05-01T00:00:00Z"). Applies to every query ' +
        'in a batch.',
    ),
  createdBefore: z
    .string()
    .datetime()
    .optional()
    .describe(
      'Optional ISO-8601 date-time upper bound. When set, only entities ' +
        'created at or before this instant are returned. Combine with ' +
        'createdAfter to scope results to a creation-time window. Applies to ' +
        'every query in a batch.',
    ),
  updatedAfter: z
    .string()
    .datetime()
    .optional()
    .describe(
      'Optional ISO-8601 date-time lower bound. When set, only entities ' +
        'updated at or after this instant are returned. Applies to every ' +
        'query in a batch.',
    ),
  updatedBefore: z
    .string()
    .datetime()
    .optional()
    .describe(
      'Optional ISO-8601 date-time upper bound. When set, only entities ' +
        'updated at or before this instant are returned. Combine with ' +
        'updatedAfter to scope results to an update-time window. Applies to ' +
        'every query in a batch.',
    ),
  excludeConnected: z
    .object({
      entityIds: z.array(z.string().uuid()).min(1).max(100),
      depth: z.number().int().min(1).max(2).optional(),
    })
    .optional()
    .describe(
      'Internal; not for general use. The platform sets this during ' +
        'evaluation runs to hide results connected to the given entities. ' +
        'Applies to every query in a batch.',
    ),
  workItemTypes: z
    .array(z.string().min(1))
    .min(1)
    .max(MAX_WORK_ITEM_TYPES)
    .optional()
    .describe(
      'Work item type keys to search, exactly as the project defines them: ' +
        'FEATURE, GOAL, PLAN, STANDARD (a task), BUG, CONTRACT, DIAGRAM, ' +
        'DIAGRAM_ELEMENT, or a project-defined key such as "MODE" or ' +
        '"decision". Limits the search to work items of these types; no ' +
        'entityTypes needed. Applies to every query in a batch.',
    ),
  status: z
    .array(z.string().min(1))
    .min(1)
    .max(MAX_STATUS_NAMES)
    .optional()
    .describe(
      'Work item status names, matched exactly as the types define them, ' +
        'e.g. ["IN_PROGRESS", "IN_REVIEW"]. Types can name their statuses ' +
        'differently, so list the name each type you search uses. Limits ' +
        'the search to work items. Applies to every query in a batch.',
    ),
  priority: z
    .enum(WORK_ITEM_PRIORITIES)
    .optional()
    .describe(
      'Work item priority. Limits the search to work items. Applies to ' +
        'every query in a batch.',
    ),
  initiativeId: z
    .string()
    .uuid()
    .optional()
    .describe(
      'Only work items in this initiative. Limits the search to work items. ' +
        'Applies to every query in a batch.',
    ),
  designDoc: z
    .object({
      template: z
        .enum(DESIGN_DOC_TEMPLATES)
        .optional()
        .describe(
          'ADR = Architecture Decision Record, DECISION = standalone ' +
            'decision, BRAINSTORM = brainstorming session, PLAN_DOCUMENT = ' +
            'plan-linked document.',
        ),
      status: z
        .enum(DESIGN_DOC_STATUSES)
        .optional()
        .describe('Document lifecycle status.'),
      tags: z
        .array(z.string().min(1))
        .min(1)
        .optional()
        .describe('Documents carrying any of these tags.'),
    })
    .optional()
    .describe(
      'Design doc filters. Setting this (even to {}) limits the search to ' +
        'design docs. Cannot be combined with work item filters. Applies to ' +
        'every query in a batch.',
    ),
  match: z
    .enum(['semantic', 'exact'])
    .optional()
    .describe(
      'Match mode, default "semantic" (finds items sharing words with ' +
        'the query, ranked by meaning). Use "exact" to ' +
        'find a literal string: only entities whose title or body contains ' +
        'the query as a contiguous, case-insensitive phrase are returned ' +
        '(no stemming, no near matches), title matches first. An empty ' +
        'result means no entity contains the phrase. Queries must be at ' +
        'least 3 characters. Applies to every query in a batch.',
    ),
  ...paginationFields,
});

export const helpSearchParameters = z.object({
  query: z.string().min(1).describe('Search query for the global Help corpus'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_HELP_SEARCH_RESULTS)
    .default(10)
    .describe('Maximum number of Help results to return'),
});

export const getHelpNodeParameters = z.object({
  idOrSlugPath: z
    .string()
    .min(1)
    .describe('Canonical Help node UUID or full slash-delimited slug path'),
});

const helpSearchResult = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  snippet: z.string(),
  rank: z.number(),
});

export const helpSearchOutput = z.object({
  results: z.array(helpSearchResult),
});

const helpDemoBase = {
  id: z.string(),
  ordering: z.number().int(),
  caption: z.string(),
};

const helpDemo = z.discriminatedUnion('kind', [
  z.object({
    ...helpDemoBase,
    kind: z.literal(HelpDemoPreset.KindEnum.Preset),
    presetKey: z.string(),
  }),
  z.object({
    ...helpDemoBase,
    kind: z.literal(HelpDemoDsl.KindEnum.Dsl),
    definition: z.object({}).passthrough(),
  }),
]);

export const getHelpNodeOutput = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  slug: z.string(),
  title: z.string(),
  ordering: z.number().int(),
  body: z.string(),
  demos: z.array(helpDemo),
});

const searchResultItem = z.object({
  id: z.string().describe('Entity ID'),
  type: z.string().describe('Entity type'),
  title: z.string().describe('Entity title or summary'),
  snippet: z
    .string()
    .optional()
    .describe(
      'Opening text of the hit. Omitted when matchParagraphs is present, since those carry the relevant text.',
    ),
  matchParagraphs: z
    .array(
      z.object({
        text: z.string(),
        matchSpans: z.array(
          z.object({
            start: z.number(),
            end: z.number(),
            strength: z.number(),
          }),
        ),
      }),
    )
    .optional()
    .describe(
      'Up to 3 excerpts of paragraphs containing the strongest matches, in document order; a long paragraph is cut to a window around its strongest match. Each matchSpans offset is an end-exclusive UTF-16 code-unit offset into that excerpt text. Omitted when the hit reports no spans.',
    ),
  score: z.number().describe('Relevance score'),
  taskType: z
    .string()
    .optional()
    .describe(
      'Task subtype for TASK-type hits (e.g. STANDARD, BUG, FEATURE, GOAL, or ' +
        'a project-defined custom type), sourced from the search response. ' +
        'Omitted when the search data does not provide a subtype.',
    ),
  metadata: z.record(z.unknown()).optional(),
});

export const searchResultOutput = z.object({
  results: z.array(searchResultItem),
  total: z.number().int().describe('Number of results returned in this page'),
  hasMore: z
    .boolean()
    .describe('Whether more results may exist beyond this page'),
  searchReceiptId: z
    .string()
    .uuid()
    .optional()
    .describe(
      'Fresh short-lived receipt proving this project graph search ran in the current agent session. Pass it to create_work_item in this project; it can be reused for several creations until it expires.',
    ),
});

type SearchResultOutput = z.infer<typeof searchResultOutput>;

// `unified_search` returns the flat shape above for a single-query call and
// the grouped shape below for a multi-query (`queries`) call. The output
// schema is the union of both so a single tool can serve either shape; the
// runtime value carries exactly one of `results`/`total`/`hasMore` (single)
// or `groups` (multi).
const unifiedSearchGroup = z.object({
  query: z.string().describe('The query this result group was produced from'),
  results: z.array(searchResultItem),
  total: z.number().int().describe('Number of results returned in this group'),
  hasMore: z
    .boolean()
    .describe('Whether more results may exist beyond this group'),
  omittedForSize: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Number of ranked results cut from the end of this page to stay within ' +
        'the response size budget. Present only when results were cut; ' +
        'hasMore is then true. Read the cut results by repeating the query ' +
        'with limit no larger than total and offset a multiple of that limit.',
    ),
  omittedForCount: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Number of ranked results cut from the end of this group to keep the ' +
        'batch within its total result limit. Present only when results were ' +
        'cut; hasMore is then true. Read them by repeating this query alone ' +
        '(`query`) with the same limit and offset.',
    ),
});

export const unifiedSearchResultOutput = z.object({
  searchReceiptId: z
    .string()
    .uuid()
    .optional()
    .describe(
      'Fresh short-lived receipt proving this project graph search ran in the current agent session. Pass it to create_work_item in this project; it can be reused for several creations until it expires.',
    ),
  results: z
    .array(searchResultItem)
    .optional()
    .describe(
      'Flat result list. Present only for a single-query (`query`) call.',
    ),
  total: z
    .number()
    .int()
    .optional()
    .describe(
      'Number of results returned. Present only for a single-query call.',
    ),
  hasMore: z
    .boolean()
    .optional()
    .describe(
      'Whether more results may exist. Present only for a single-query call.',
    ),
  omittedForSize: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Number of ranked results cut from the end of this page to stay within ' +
        'the response size budget. Present only when results were cut; ' +
        'hasMore is then true. Read the cut results by repeating the query ' +
        'with limit no larger than total and offset a multiple of that limit.',
    ),
  groups: z
    .array(unifiedSearchGroup)
    .optional()
    .describe(
      'Per-query result groups, ordered to match the input `queries` array. ' +
        'Present only for a multi-query (`queries`) call.',
    ),
});

type UnifiedSearchResultOutput = z.infer<typeof unifiedSearchResultOutput>;

function isSearchReceiptError(
  value: SearchReceiptScope | CallToolResult,
): value is CallToolResult {
  return 'content' in value && 'isError' in value;
}

type SearchPage = {
  results: z.infer<typeof searchResultItem>[];
  total: number;
  hasMore: boolean;
  omittedForSize?: number;
  omittedForCount?: number;
};

/**
 * Cut ranked results from the end of the largest page, one at a time, while the
 * pages hold more than `maxTotalResults` together or the response exceeds the
 * size budget. Every page keeps its first result. A cut page is marked as having
 * more and reports how many results each limit cut. The count limit is met
 * first, so what it cuts does not depend on result sizes. Each result is
 * measured once.
 */
function fitSearchPages<T extends SearchPage>(
  pages: T[],
  { maxTotalResults = Infinity }: { maxTotalResults?: number } = {},
): T[] {
  const sizes = pages.map((page) =>
    page.results.map((result) => JSON.stringify(result).length + 1),
  );
  const kept = sizes.map((pageSizes) => pageSizes.length);
  const cutForCount = pages.map(() => 0);
  let count = kept.reduce((sum, pageCount) => sum + pageCount, 0);
  let size =
    ENVELOPE_ALLOWANCE +
    pages.reduce((sum, page, index) => {
      // Reserve room for the cut counts a shortened page reports.
      const emptyPage = {
        ...page,
        results: [],
        omittedForSize: page.results.length,
        omittedForCount: page.results.length,
      };
      return (
        sum +
        JSON.stringify(emptyPage).length +
        sizes[index]!.reduce((pageSum, entry) => pageSum + entry, 0)
      );
    }, 0);

  while (count > maxTotalResults || size > SEARCH_RESPONSE_CHARACTER_BUDGET) {
    const largest = Math.max(...kept);
    if (largest <= 1) {
      break;
    }

    const index = kept.lastIndexOf(largest);
    if (count > maxTotalResults) {
      cutForCount[index]!++;
    }
    kept[index]!--;
    count--;
    size -= sizes[index]![kept[index]!]!;
  }

  return pages.map((page, index): T => {
    const omitted = page.results.length - kept[index]!;
    if (omitted === 0) {
      return page;
    }

    const omittedForCount = cutForCount[index]!;
    const omittedForSize = omitted - omittedForCount;

    return {
      ...page,
      results: page.results.slice(0, kept[index]),
      total: kept[index]!,
      hasMore: true,
      ...(omittedForSize > 0 ? { omittedForSize } : {}),
      ...(omittedForCount > 0 ? { omittedForCount } : {}),
    };
  });
}

function mapResult(item: UnifiedSearchResult) {
  const matchParagraphs = item.embeddings?.matchParagraphs;
  const hasMatchParagraphs =
    matchParagraphs !== undefined && matchParagraphs.length > 0;
  const snippet = hasMatchParagraphs
    ? undefined
    : truncate(item.content, MAX_SNIPPET_LENGTH) ||
      truncate(item.topologySummary, MAX_SNIPPET_LENGTH);

  const isTask = item.entityType === EntityType.Task;
  const isDesignDoc = item.entityType === EntityType.DesignDoc;
  const meta = item.embeddings?.metadata as CanonicalTaskMetadata | undefined;
  // A hit reached only by following links has no embeddings metadata; its
  // graph node still carries the work item's type and priority.
  const graphProperties = item.graph?.node?.['properties'] as
    | { type?: string; priority?: string }
    | undefined;
  const taskType = isTask
    ? (meta?.taskType ?? graphProperties?.type)
    : undefined;
  const isFeature = taskType === 'FEATURE';
  const designDocMeta = item.embeddings?.metadata as
    | CanonicalDesignDocMetadata
    | undefined;
  const externalRecord =
    item.embeddings?.metadata?.type === 'external_record'
      ? item.embeddings.metadata
      : undefined;

  return {
    id: item.entityId ?? '',
    type: item.entityType ?? '',
    title: item.title ?? '',
    ...(snippet === undefined ? {} : { snippet }),
    score: item.score ?? 0,
    ...(matchParagraphs === undefined ? {} : { matchParagraphs }),
    // Surface the task subtype straight from the search metadata so callers
    // can tell a feature/bug/goal hit from a standard one without a follow-up
    // lookup; omit it entirely when the search data carries no subtype.
    ...(taskType ? { taskType } : {}),
    metadata: {
      // Features have no meaningful work status; omit it so search results
      // mirror the get_context invariant (FEATURE entries never carry status).
      ...(isFeature ? {} : { status: item.status ?? null }),
      ...(externalRecord && {
        provider: externalRecord.provider,
        recordType: externalRecord.recordType,
      }),
      sources: item.sources ?? [],
      graphScore: item.graphScore ?? null,
      semanticScore: item.semanticScore ?? null,
      ...(isTask
        ? {
            priority: meta?.priority ?? graphProperties?.priority ?? null,
            initiativeId: meta?.initiativeId ?? null,
          }
        : {}),
      ...(isDesignDoc
        ? {
            template: designDocMeta?.template ?? null,
            tags: designDocMeta?.tags ?? null,
          }
        : {}),
    },
  };
}

const DEFAULT_TYPES: EntityType[] = [
  EntityType.Task,
  EntityType.DesignDoc,
  EntityType.Message,
  EntityType.ExternalRecord,
];

// Simplified MCP-facing status → internal design doc workflow statuses.
// ADR statuses come from src/types/design-doc.types.ts (runtime domain);
// non-ADR statuses from src/generated/model/brainstormStatus.ts and
// decisionStatus.ts. Note: archiving uses archivedAt, not a status value.
const MCP_TO_DESIGN_DOC_STATUSES: Record<string, string[]> = {
  DRAFTING: [
    'ADR_CONTEXT',
    'ADR_REFINING_CONTEXT',
    'ADR_GENERATING_DECISION',
    'ADR_REFINING_DECISION',
    'ADR_DECISION',
    'ADR_GENERATING_CONSEQUENCES',
    'ADR_REFINING_CONSEQUENCES',
    'ADR_CONSEQUENCES',
    'REFINING_CONTENT',
  ],
  IN_REVIEW: ['ADR_REVIEW', 'IN_REVIEW'],
  READY: ['READY'],
};

type UnifiedSearchParams = z.infer<typeof unifiedSearchParameters>;

/**
 * What a call's type and per-type filters resolve to. Every field is applied
 * inside the search request, before results are paged.
 */
type TypedSearchScope = {
  entityTypes?: (typeof UNIFIED_SEARCH_ENTITY_TYPES)[number][];
  taskTypes?: string[];
  /** Concrete status names; an empty list means nothing can match. */
  statuses?: string[];
  textFilters?: {
    priority?: string;
    initiativeId?: string;
    tags?: string[];
    templates?: (typeof DESIGN_DOC_TEMPLATES)[number][];
  };
  /**
   * Whether items reached only by following links may be returned. Only when
   * the link-following search can apply every filter of the call itself.
   */
  includeLinkedOnly: boolean;
};

function isToolError(
  value: TypedSearchScope | CallToolResult,
): value is CallToolResult {
  return 'content' in value;
}

/** Whether the text search found this hit, as opposed to link-following alone. */
function isTextHit(item: UnifiedSearchResult): boolean {
  return item.sources?.includes('embeddings') ?? false;
}

type PageCut = {
  paged: UnifiedSearchResult[];
  linkedOnlyCount: number;
  hasMore: boolean;
};

/** A page of text hits, which the text search already offset. */
function pageTextHits(items: UnifiedSearchResult[], limit: number): PageCut {
  const textHits = items.filter(isTextHit);

  return {
    paged: textHits.slice(0, limit),
    linkedOnlyCount: 0,
    // The one extra text hit requested says whether another page exists.
    hasMore: textHits.length > limit,
  };
}

/**
 * A page cut from one list: every text hit in rank order, then the items
 * reached only through links. Both were fetched from the first result, so
 * an item keeps its position across calls: linked-only items fill the room
 * text hits leave, and no text hit is pushed off a page and skipped by the
 * next offset. The page itself is shown in score order.
 */
function pageTextThenLinked(
  items: UnifiedSearchResult[],
  offset: number,
  limit: number,
): PageCut {
  const textHits = items.filter(isTextHit);
  const linkedOnly = items.filter((item) => !isTextHit(item));
  const list = [...textHits, ...linkedOnly];
  const page = list.slice(offset, offset + limit);

  return {
    paged: [...page].sort(
      (left, right) => (right.score ?? 0) - (left.score ?? 0),
    ),
    linkedOnlyCount: page.filter((item) => !isTextHit(item)).length,
    hasMore: list.length > offset + limit,
  };
}

const EMPTY_PAGE: SearchResultOutput = {
  results: [],
  total: 0,
  hasMore: false,
};

@Injectable()
export class SearchToolsProvider {
  private readonly logger = new Logger(SearchToolsProvider.name);
  private readonly batchResultLimit: number;

  constructor(
    private readonly unifiedSearchService: UnifiedSearchService,
    private readonly searchCache: SearchCacheService,
    private readonly helpService: HelpService,
    private readonly workItemTypeRegistry: WorkItemTypeRegistryService,
    config: ConfigService,
    @Optional() private readonly searchReceipts?: SearchReceiptStore,
  ) {
    this.batchResultLimit = readBatchResultLimit(config);
    this.describeBatchResultLimit();
  }

  /**
   * `@Tool` descriptions are fixed before configuration is injected, so state
   * the configured batch limit in the registered `unified_search` description.
   */
  private describeBatchResultLimit(): void {
    const tool = Reflect.getMetadata(
      MCP_TOOL_METADATA_KEY,
      // Only the method's decorator metadata is read; it is never called.
      // eslint-disable-next-line @typescript-eslint/unbound-method
      SearchToolsProvider.prototype.unifiedSearch,
    ) as ToolOptions;
    tool.description = tool.description?.replace(
      /at most \d+ results in total/,
      `at most ${this.batchResultLimit} results in total`,
    );
  }

  private async addSearchReceipt<T extends object>(
    result: T,
    scope: SearchReceiptScope,
    tool: string,
    input: unknown,
  ): Promise<(T & { searchReceiptId: string }) | CallToolResult> {
    if (!this.searchReceipts) {
      return mcpError('Search receipt storage is unavailable.');
    }
    try {
      const searchReceiptId = await this.searchReceipts.issue(
        scope,
        tool,
        input,
      );
      return { ...result, searchReceiptId };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return mcpError(
        `Unable to issue project-graph search receipt: ${message}`,
      );
    }
  }

  private resolveSearchReceiptScope(
    request: Request,
    projectId: string,
  ): SearchReceiptScope | CallToolResult {
    const scope = this.searchReceipts?.resolveScope(request, projectId);
    return (
      scope ??
      this.searchReceipts?.missingSessionError() ??
      mcpError('Search receipt storage is unavailable.')
    );
  }

  /**
   * Resolve a call's work item and design doc filters into filters the search
   * applies before paging, or an error naming what the caller must change.
   */
  private resolveTypedScope(
    params: UnifiedSearchParams,
    projectId: ProjectId,
  ): TypedSearchScope | CallToolResult {
    const {
      entityTypes,
      workItemTypes,
      status,
      priority,
      initiativeId,
      designDoc,
    } = params;
    const hasWorkItemFilters = !!(
      workItemTypes?.length ||
      status ||
      priority ||
      initiativeId
    );

    if (hasWorkItemFilters && designDoc) {
      return mcpError(
        'Work item filters (workItemTypes, status, priority, initiativeId) ' +
          'and designDoc filters cannot be combined in one call. Run two ' +
          'searches: one with the work item filters, one with designDoc.',
      );
    }

    if (hasWorkItemFilters) {
      return this.resolveWorkItemScope(params, projectId);
    }

    if (designDoc) {
      if (entityTypes?.some((type) => type !== 'DESIGN_DOC')) {
        return mcpError(
          'designDoc filters search design docs only. Drop entityTypes, or ' +
            'search the other entity types in a separate call.',
        );
      }

      const textFilters = {
        ...(designDoc.tags ? { tags: designDoc.tags } : {}),
        ...(designDoc.template ? { templates: [designDoc.template] } : {}),
      };
      const hasTextFilters = Object.keys(textFilters).length > 0;

      return {
        entityTypes: ['DESIGN_DOC'],
        ...(designDoc.status
          ? { statuses: MCP_TO_DESIGN_DOC_STATUSES[designDoc.status] }
          : {}),
        ...(hasTextFilters ? { textFilters } : {}),
        // Link-following can apply the design doc type and status, not tags
        // or templates.
        includeLinkedOnly: !hasTextFilters,
      };
    }

    return { includeLinkedOnly: false };
  }

  private resolveWorkItemScope(
    params: UnifiedSearchParams,
    projectId: ProjectId,
  ): TypedSearchScope | CallToolResult {
    const { entityTypes, workItemTypes, status, priority, initiativeId } =
      params;

    if (entityTypes?.some((type) => type !== 'TASK')) {
      return mcpError(
        'workItemTypes, status, priority and initiativeId search work items ' +
          'only. Drop entityTypes, or search the other entity types in a ' +
          'separate call.',
      );
    }

    const taskTypes = workItemTypes ? [...new Set(workItemTypes)] : undefined;
    const unknownTypes = (taskTypes ?? []).filter(
      (typeKey) =>
        !this.workItemTypeRegistry.getRulesForProject(typeKey, projectId),
    );
    if (unknownTypes.length > 0) {
      this.logger.warn('unified_search rejected unknown work item types', {
        unknownTypes,
        projectId,
      });
      const known = this.workItemTypeRegistry.getActiveTypeKeys(projectId);
      return mcpError(
        `Unknown work item type ${unknownTypes.map((key) => `"${key}"`).join(', ')} ` +
          `for this project. Use one of: ${known.join(', ')}.`,
      );
    }

    const searchedTypes =
      taskTypes ?? this.workItemTypeRegistry.getActiveTypeKeys(projectId);
    const statuses = status ? [...new Set(status)] : undefined;
    if (statuses) {
      const unknownStatusError = this.checkStatusNames(
        statuses,
        searchedTypes,
        projectId,
      );
      if (unknownStatusError) {
        return unknownStatusError;
      }
    }

    const textFilters = {
      ...(priority ? { priority } : {}),
      ...(initiativeId ? { initiativeId } : {}),
    };
    const hasTextFilters = Object.keys(textFilters).length > 0;

    return {
      entityTypes: ['TASK'],
      ...(taskTypes ? { taskTypes } : {}),
      ...(statuses ? { statuses } : {}),
      ...(hasTextFilters ? { textFilters } : {}),
      // Link-following applies work item types, statuses and dates itself,
      // but not priority or initiative.
      includeLinkedOnly: !hasTextFilters,
    };
  }

  /**
   * Status names are matched exactly. A name no searched type defines can
   * never match, so reject it with the names those types do define.
   */
  private checkStatusNames(
    statuses: readonly string[],
    typeKeys: readonly string[],
    projectId: ProjectId,
  ): CallToolResult | undefined {
    const namesByType = typeKeys.map((typeKey) => ({
      typeKey,
      names:
        this.workItemTypeRegistry
          .getRulesForProject(typeKey, projectId)
          ?.statuses.map((definedStatus) => definedStatus.name) ?? [],
    }));
    const definedNames = new Set(namesByType.flatMap(({ names }) => names));
    const unknownStatuses = statuses.filter((name) => !definedNames.has(name));
    if (unknownStatuses.length === 0) {
      return undefined;
    }

    this.logger.warn('unified_search rejected unknown status names', {
      unknownStatuses,
      typeKeys,
      projectId,
    });
    const defined =
      namesByType.length <= MAX_TYPES_LISTED_IN_STATUS_ERROR
        ? namesByType
            .map(({ typeKey, names }) => `${typeKey}: ${names.join(', ')}`)
            .join('; ')
        : [...definedNames].join(', ');
    return mcpError(
      `No searched work item type has status ` +
        `${unknownStatuses.map((name) => `"${name}"`).join(', ')}. Status ` +
        `names are matched exactly. Defined statuses: ${defined}.`,
    );
  }

  @Tool({
    name: 'search_help',
    description:
      'Search the global published Help corpus. Returns canonical Help node ' +
      'identifiers and slugs with titles, snippets, and lexical ranking metadata.',
    parameters: helpSearchParameters,
    outputSchema: helpSearchOutput,
  })
  async searchHelp(
    params: z.infer<typeof helpSearchParameters>,
  ): Promise<HelpSearchResponse | CallToolResult> {
    const query = params.query.trim();
    if (!query) {
      return mcpError('Help search query must not be blank.');
    }

    const limit = Math.min(params.limit, MAX_HELP_SEARCH_RESULTS);

    try {
      const response = await this.helpService.searchHelpNodes(query, limit);
      return {
        results: response.results.map((result) => ({
          id: result.id,
          slug: result.slug,
          title: result.title,
          snippet: result.snippet,
          rank: result.rank,
        })),
      } satisfies HelpSearchResponse;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`search_help failed: ${message}`);
      return mcpError(`Help search failed: ${message}`);
    }
  }

  @Tool({
    name: 'get_help_node',
    description:
      'Open one canonical published Help node by UUID or full slug path. ' +
      'Returns its Markdown body and ordered preset or DSL demo attachments.',
    parameters: getHelpNodeParameters,
    outputSchema: getHelpNodeOutput,
  })
  async getHelpNode(
    params: z.infer<typeof getHelpNodeParameters>,
  ): Promise<HelpNodeWithBody | CallToolResult> {
    const idOrSlugPath = params.idOrSlugPath.trim();
    if (!idOrSlugPath) {
      return mcpError('Help node identifier must not be blank.');
    }

    try {
      const node = await this.helpService.findByIdOrSlugPath(idOrSlugPath);
      if (!node) {
        return mcpError('Help node not found.');
      }
      return node;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`get_help_node failed: ${message}`);
      return mcpError(`Help node retrieval failed: ${message}`);
    }
  }

  @Tool({
    name: 'unified_search',
    description:
      'Search the project: work items (features, goals, plans, tasks, bugs, ' +
      'contracts, diagrams and project-defined types), design docs and ' +
      'messages. Returns ranked results with relevance scores and matched ' +
      'text excerpts (a snippet only for hits without them). By default, ' +
      'search finds items that share words with the query and ranks them ' +
      'by meaning. Each search ' +
      'finds text matches and follows links from them, so a related item ' +
      'can rank or appear even when its own text does not match. Provide ' +
      'EITHER `query` (a single search, returning a flat { results, total, ' +
      'hasMore }) OR `queries` (a batch of up to 5 searches run in one call, ' +
      'returning { groups } — one ordered group per input query so you can ' +
      'correlate results back to the query that produced them). Exactly one ' +
      'of `query`/`queries` is required. Every filter and `limit` apply to ' +
      'every query of a batch, and every filter is applied before results ' +
      'are paged.\n\n' +
      'Narrow by type: pass `workItemTypes` to search only those work item ' +
      'types, e.g. { query, workItemTypes: ["DIAGRAM"] } or a ' +
      'project-defined key such as ["MODE"]; no entityTypes is needed. ' +
      'Narrow work items further with `status` (status names matched ' +
      'exactly, e.g. ["IN_PROGRESS"]; types can name statuses differently, ' +
      'so list the name each searched type uses), `priority` and ' +
      '`initiativeId`; each of these alone also ' +
      'limits the search to work items. Pass `designDoc` to search design ' +
      'docs, optionally by `template`, `status` and `tags`, e.g. { query, ' +
      'designDoc: { status: "READY" } }. Work item filters and designDoc ' +
      'cannot be combined in one call; run two searches. Pass `entityTypes` ' +
      'to scope an unfiltered search (e.g. ["MESSAGE"] for conversation ' +
      'history only). Work item hits carry taskType, status (omitted for ' +
      'features), priority and initiativeId; design doc hits carry template ' +
      'and tags.\n\n' +
      'Pass `createdAfter` and/or `createdBefore` (ISO-8601 date-times) to ' +
      'scope results to an entity creation-time window, and `updatedAfter` ' +
      "and/or `updatedBefore` for each entity's own update-time window. Set " +
      '`match: "exact"` to look up identifiers, symbol names, error strings, ' +
      'file paths, or to check whether a phrase exists: results are only ' +
      'entities containing the literal query (no near matches, no linked ' +
      'items), and an empty result means none does; matched positions are ' +
      'returned in the result spans. The response stays within a ' +
      '12,000-token estimated budget shared across the batch: when it would ' +
      'not fit, ranked results are cut from the end, hasMore is true, and ' +
      'omittedForSize says how many were cut — repeat the query with limit ' +
      'no larger than total and page through it with offset in steps of ' +
      `that limit. A \`queries\` batch also returns at most ${DEFAULT_BATCH_RESULT_LIMIT} results in total ` +
      'across its queries, and every query that matched keeps at least one: ' +
      'a group cut for this has hasMore true and omittedForCount, and ' +
      'repeating that query alone (`query`) with the same limit and offset ' +
      'returns the cut results.',
    parameters: unifiedSearchParameters,
    outputSchema: unifiedSearchResultOutput,
  })
  async unifiedSearch(
    params: z.infer<typeof unifiedSearchParameters>,
    _context: Context,
    request: Request,
  ): Promise<UnifiedSearchResultOutput | CallToolResult> {
    this.logger.debug('unified_search called', { params });

    const auth = extractAuthContext({}, request);
    if (!isAuthContext(auth)) return auth;

    const resolved = resolveProjectId({}, request);
    if (!isProjectId(resolved)) return resolved;
    const projectId = resolved;
    const receiptScope = this.resolveSearchReceiptScope(request, projectId);
    if (isSearchReceiptError(receiptScope)) return receiptScope;

    const {
      query,
      queries,
      entityTypes,
      downrankUnreviewed,
      createdAfter,
      createdBefore,
      updatedAfter,
      updatedBefore,
      excludeConnected,
      match,
      limit,
      offset,
    } = params;

    const typedScope = this.resolveTypedScope(params, projectId);
    if (isToolError(typedScope)) return typedScope;

    const listEnd = offset + limit;
    if (
      typedScope.includeLinkedOnly &&
      match !== 'exact' &&
      listEnd > MAX_LINKED_LIST_END
    ) {
      this.logger.warn('unified_search rejected a page past the typed limit', {
        offset,
        limit,
        maxListEnd: MAX_LINKED_LIST_END,
      });
      return mcpError(
        `This search pages through its first ${MAX_LINKED_LIST_END} ` +
          `results only, and offset ${offset} with limit ${limit} goes past ` +
          'them. Narrow the query or filters instead of paging further.',
      );
    }

    const hasSingle = typeof query === 'string' && query.length > 0;
    const hasMulti = Array.isArray(queries) && queries.length > 0;
    if (hasSingle === hasMulti) {
      return mcpError(
        'Provide exactly one of `query` (single search) or `queries` ' +
          '(batch of searches).',
      );
    }
    if (hasMulti && queries.length > MAX_UNIFIED_SEARCH_QUERIES) {
      return mcpError(
        `Too many queries: ${queries.length} provided, but at most ` +
          `${MAX_UNIFIED_SEARCH_QUERIES} are allowed per call.`,
      );
    }

    try {
      // Worked out once per call and shared by every query of a batch. A failure is a search
      // error: results are never returned without the exclusion that was asked for.
      const excludeEntityIds = excludeConnected
        ? await this.unifiedSearchService.resolveExcludedEntityIds(
            auth.organizationId,
            projectId,
            excludeConnected,
            auth.token,
          )
        : undefined;

      const shared = {
        entityTypes: typedScope.entityTypes ?? entityTypes,
        typedScope,
        downrankUnreviewed,
        createdAfter,
        createdBefore,
        updatedAfter,
        updatedBefore,
        excludeEntityIds,
        match,
        limit,
        offset,
      };

      if (hasMulti) {
        // Run each query through the same single-query pipeline (cache
        // included) and return one ordered group per query. Promise.all
        // preserves input order so callers can correlate groups back to the
        // query that produced them.
        const groups = await Promise.all(
          queries.map(async (singleQuery) => ({
            query: singleQuery,
            ...(await this.runUnifiedQuery(
              singleQuery,
              shared,
              auth,
              projectId,
            )),
          })),
        );
        this.logger.debug('unified_search (multi-query) completed', {
          queryCount: groups.length,
          totalsByQuery: groups.map((group) => group.total),
        });
        return this.addSearchReceipt(
          {
            groups: fitSearchPages(groups, {
              maxTotalResults: this.batchResultLimit,
            }),
          },
          receiptScope,
          'unified_search',
          params,
        );
      }

      // `hasSingle` (mutually exclusive with `hasMulti`, checked above)
      // guarantees `query` is a non-empty string here.
      const [page] = fitSearchPages([
        await this.runUnifiedQuery(query as string, shared, auth, projectId),
      ]);
      return this.addSearchReceipt(
        page!,
        receiptScope,
        'unified_search',
        params,
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      const stack = error instanceof Error ? error.stack : undefined;
      this.logger.warn(`unified_search failed: ${message}`, stack);
      return mcpError(`Search failed: ${message}`);
    }
  }

  /**
   * Execute one unified-search query through the hybrid pipeline (graph +
   * embeddings) with caching. Shared filters and pagination apply identically
   * whether the query arrived via `query` or as one entry of a `queries`
   * batch. Throws on service failure so the caller's single try/catch can map
   * it to an MCP error.
   */
  private async runUnifiedQuery(
    query: string,
    shared: {
      entityTypes?: (typeof UNIFIED_SEARCH_ENTITY_TYPES)[number][];
      typedScope: TypedSearchScope;
      downrankUnreviewed?: boolean;
      createdAfter?: string;
      createdBefore?: string;
      updatedAfter?: string;
      updatedBefore?: string;
      excludeEntityIds?: string[];
      match?: 'semantic' | 'exact';
      limit: number;
      offset: number;
    },
    auth: AuthContext,
    projectId: ProjectId,
  ): Promise<SearchResultOutput> {
    const {
      entityTypes,
      typedScope,
      downrankUnreviewed,
      createdAfter,
      createdBefore,
      updatedAfter,
      updatedBefore,
      excludeEntityIds,
      match,
      limit,
      offset,
    } = shared;
    const isExact = match === 'exact';
    const { taskTypes, statuses, textFilters } = typedScope;
    if (statuses?.length === 0) {
      return EMPTY_PAGE;
    }
    const includeLinkedOnly = typedScope.includeLinkedOnly && !isExact;

    const resolvedTypes: EntityType[] = entityTypes?.length
      ? (entityTypes as EntityType[])
      : DEFAULT_TYPES;

    const cacheParams = {
      tool: 'unified_search',
      query,
      projectId,
      organizationId: auth.organizationId,
      entityTypes: resolvedTypes,
      downrankUnreviewed,
      createdAfter,
      createdBefore,
      updatedAfter,
      updatedBefore,
      // The resolved set, not the seeds it came from: the closure changes as items are linked, and a
      // cached page must never answer a call whose exclusion differs. Present only when asked for,
      // so ordinary searches keep their exact cache keys.
      ...(excludeEntityIds
        ? { excludedEntities: fingerprintEntityIds(excludeEntityIds) }
        : {}),
      match,
      // The shared key lowercases and trims `query`, but an exact phrase is
      // literal (surrounding whitespace included), so key it untouched.
      ...(isExact ? { exactPhrase: query } : {}),
      // Present only when set, so untyped searches keep their exact cache keys.
      ...(taskTypes ? { taskTypes } : {}),
      ...(statuses ? { statuses } : {}),
      ...(textFilters ? { textFilters } : {}),
      ...(includeLinkedOnly ? { includeLinkedOnly } : {}),
      limit,
      offset,
    };
    const cacheKey = this.searchCache.generateKey(cacheParams);

    const cached = this.searchCache.get<SearchResultOutput>(cacheKey);
    if (cached) {
      this.logger.debug('unified_search cache hit', {
        query,
        total: cached.total,
      });
      return cached;
    }

    // Only attach a range when at least one bound is supplied so an
    // unfiltered call produces exactly the same request as before. Routing
    // through common filters reaches both retrieval services.
    const dateRange =
      createdAfter || createdBefore
        ? { from: createdAfter, to: createdBefore }
        : undefined;
    const updatedAtRange =
      updatedAfter || updatedBefore
        ? { from: updatedAfter, to: updatedBefore }
        : undefined;

    const common = {
      types: resolvedTypes,
      ...(taskTypes ? { taskTypes } : {}),
      ...(statuses ? { statuses } : {}),
      ...(dateRange ? { dateRange } : {}),
      ...(updatedAtRange ? { updatedAtRange } : {}),
      ...(excludeEntityIds ? { excludeEntityIds } : {}),
    };
    const embeddingsFilters = textFilters ? { filters: textFilters } : {};

    // With linked-only items the page is cut from a list built from the first
    // result, so the same items hold the same positions on every call.
    // Otherwise the text search pages itself.
    const textWindow = includeLinkedOnly
      ? { maxResults: offset + limit + 1, offset: 0 }
      : { maxResults: limit + 1, offset };
    const linkWindow = includeLinkedOnly
      ? { page: 0, size: offset + limit + 1 }
      : { page: Math.floor(offset / limit), size: limit };

    // Exact mode is embeddings-only: graph traversal would add entities that
    // do not contain the phrase, and a score cutoff would drop literal hits.
    const searchRequest: UnifiedSearchRequest = isExact
      ? {
          intent: 'semantic',
          query,
          excludeContentless: true,
          downrankUnreviewed: downrankUnreviewed ?? false,
          common,
          embeddings: {
            queryMode: 'exact',
            similarityThreshold: 0,
            // One extra verified hit tells us whether another page exists.
            maxResults: limit + 1,
            offset,
            ...embeddingsFilters,
          },
        }
      : {
          intent: 'hybrid',
          query,
          excludeContentless: !includeLinkedOnly,
          downrankUnreviewed: downrankUnreviewed ?? false,
          common,
          embeddings: {
            queryMode: 'default',
            // One extra text hit tells us whether another page exists.
            ...textWindow,
            ...embeddingsFilters,
          },
          graph: linkWindow,
        };

    const response = await this.unifiedSearchService.search(
      auth.organizationId,
      projectId as ProjectId,
      searchRequest,
      auth.token,
      SearchProjection.CompactRanked,
    );

    const items = response.results ?? [];
    const { paged, linkedOnlyCount, hasMore } = includeLinkedOnly
      ? pageTextThenLinked(items, offset, limit)
      : pageTextHits(items, limit);
    const mapped = paged.map(mapResult);

    const result: SearchResultOutput = {
      results: mapped,
      total: mapped.length,
      hasMore,
    };

    this.logger.debug('unified_search completed', {
      query,
      entityTypes: resolvedTypes,
      entityTypesExplicit: !!entityTypes?.length,
      limit,
      offset,
      rawCount: items.length,
      linkedOnlyCount,
      returnedCount: mapped.length,
      hasMore,
    });

    this.searchCache.set(cacheKey, result);
    return result;
  }
}
