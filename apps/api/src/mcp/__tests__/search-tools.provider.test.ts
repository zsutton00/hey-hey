import { ok } from 'node:assert/strict';
import { WorkItemTypeRegistryService } from '../../services/tasks/work-item-type-registry.service';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import {
  SearchToolsProvider,
  unifiedSearchParameters,
  getHelpNodeOutput,
  helpSearchOutput,
  searchResultOutput,
  unifiedSearchResultOutput,
} from '../tools/search-tools.provider';
import { UnifiedSearchService } from '../../services/unified-search/unified-search.service';
import { HelpService } from '../../services/help.service';
import { SearchCacheService } from '../tools/search-cache.service';
import {
  UnifiedSearchRequest,
  UnifiedSearchResult,
} from '@hey-hey/contracts/api/models';
import { buildMatchParagraphs } from '../../services/unified-search/match-paragraphs';

type SearchResult = z.infer<typeof searchResultOutput>;

const mockSearchService = {
  search: jest.fn(),
  resolveExcludedEntityIds: jest.fn(),
} as unknown as jest.Mocked<UnifiedSearchService>;

const mockCacheService = {
  generateKey: jest.fn().mockReturnValue('mock-cache-key'),
  get: jest.fn().mockReturnValue(undefined),
  set: jest.fn(),
} as unknown as jest.Mocked<SearchCacheService>;

const mockHelpService = {
  searchHelpNodes: jest.fn(),
  findByIdOrSlugPath: jest.fn(),
} as unknown as jest.Mocked<HelpService>;

const mockSearchReceipts = {
  resolveScope: jest.fn(),
  issue: jest.fn(),
  missingSessionError: jest
    .fn()
    .mockReturnValue({ isError: true, content: [] }),
};

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const PROJECT_ID = '00000000-0000-4000-8000-000000000002';
const ENTITY_ID = '00000000-0000-4000-8000-000000000003';
const OWNER_ID = '00000000-0000-4000-8000-000000000004';

function makeRequest(
  opts: { orgId?: string; token?: string; projectId?: string } = {},
) {
  return {
    headers: {
      authorization: opts.token ? `Bearer ${opts.token}` : undefined,
      'x-project-id': opts.projectId ?? PROJECT_ID,
    },
    cookies: {},
    user: opts.orgId
      ? {
          currentOrgId: opts.orgId,
          userId: 'u1',
          email: 't@t.com',
          name: 'T',
          orgMemberships: [],
          isDevAdmin: false,
          devAdminMode: false,
        }
      : undefined,
  };
}

const dummyContext = {
  reportProgress: jest.fn(),
  log: {
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  },
  mcpServer: {} as any,
  mcpRequest: {} as any,
};

function makeResult(
  overrides: Partial<UnifiedSearchResult> = {},
): UnifiedSearchResult {
  return {
    entityId: ENTITY_ID,
    entityType: 'TASK',
    score: 0.85,
    graphScore: 0.7,
    semanticScore: 0.9,
    title: 'Fix auth flow',
    content: 'The authentication flow needs to handle token refresh.',
    topologySummary: 'Task under Auth initiative',
    status: 'IN_PROGRESS',
    sources: ['graph', 'embeddings'],
    ...overrides,
  };
}

function makeSearchResponse(
  results: UnifiedSearchResult[],
  overrides: Record<string, any> = {},
) {
  return {
    intent: 'hybrid',
    query: 'q',
    organizationId: ORG_ID,
    projectId: PROJECT_ID,
    results,
    execution: { totalMs: 10 },
    ...overrides,
  };
}

const mockRegistry = {
  getRulesForProject: jest.fn(),
  getActiveTypeKeys: jest.fn(),
};

const BATCH_LIMIT_VARIABLE = 'MCP_UNIFIED_SEARCH_BATCH_RESULT_LIMIT';

function makeProvider(cache: SearchCacheService) {
  return new SearchToolsProvider(
    mockSearchService as unknown as UnifiedSearchService,
    cache,
    mockHelpService as unknown as HelpService,
    mockRegistry as unknown as WorkItemTypeRegistryService,
    new ConfigService(),
    mockSearchReceipts as any,
  );
}

describe('SearchToolsProvider', () => {
  let provider: SearchToolsProvider;
  const ambientBatchLimit = process.env[BATCH_LIMIT_VARIABLE];

  afterAll(() => {
    if (ambientBatchLimit !== undefined) {
      process.env[BATCH_LIMIT_VARIABLE] = ambientBatchLimit;
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env[BATCH_LIMIT_VARIABLE];
    mockSearchReceipts.resolveScope.mockReturnValue({
      agentSessionId: '00000000-0000-4000-8000-000000000005',
      projectId: PROJECT_ID,
    });
    mockSearchReceipts.issue.mockResolvedValue(
      '00000000-0000-4000-8000-000000000006',
    );
    mockRegistry.getRulesForProject.mockReturnValue({
      statuses: [
        { name: 'ACTIVE', meaning: { kind: 'IN_PROGRESS' as const } },
        {
          name: 'COMPLETED',
          meaning: { kind: 'COMPLETED' as const },
        },
      ],
    });
    mockRegistry.getActiveTypeKeys.mockReturnValue(['FEATURE', 'STANDARD']);
    provider = makeProvider(mockCacheService as unknown as SearchCacheService);
  });

  describe('global Help handlers', () => {
    it('trims and bounds global Help searches while preserving stable result fields', async () => {
      (mockHelpService.searchHelpNodes as jest.Mock).mockResolvedValue({
        results: [
          {
            id: ENTITY_ID,
            slug: 'projects/features',
            title: 'Features',
            snippet: 'Shape a project with features.',
            rank: 0.875,
            unrelated: 'must not leak',
          },
        ],
      });

      const result = await provider.searchHelp({
        query: '  features  ',
        limit: 500,
      } as any);

      expect(mockHelpService.searchHelpNodes).toHaveBeenCalledWith(
        'features',
        50,
      );
      expect(result).toEqual({
        results: [
          {
            id: ENTITY_ID,
            slug: 'projects/features',
            title: 'Features',
            snippet: 'Shape a project with features.',
            rank: 0.875,
          },
        ],
      });
      expect(helpSearchOutput.safeParse(result).success).toBe(true);
      expect(mockSearchService.search).not.toHaveBeenCalled();
    });

    it('rejects whitespace-only Help searches without calling a provider', async () => {
      const result = await provider.searchHelp({ query: ' \n\t ', limit: 10 });

      expect((result as any).isError).toBe(true);
      expect((result as any).content[0].text).toBe(
        'Help search query must not be blank.',
      );
      expect(mockHelpService.searchHelpNodes).not.toHaveBeenCalled();
      expect(mockSearchService.search).not.toHaveBeenCalled();
    });

    it('returns deterministic MCP errors when Help search fails', async () => {
      (mockHelpService.searchHelpNodes as jest.Mock).mockRejectedValue(
        new Error('database unavailable'),
      );

      const result = await provider.searchHelp({
        query: 'features',
        limit: 10,
      });

      expect((result as any).isError).toBe(true);
      expect((result as any).content[0].text).toBe(
        'Help search failed: database unavailable',
      );
    });

    it('returns canonical full nodes with provider-ordered preset and DSL demos', async () => {
      const node = {
        id: ENTITY_ID,
        parentId: null,
        slug: 'projects/features',
        title: 'Features',
        ordering: 4,
        body: '# Features\n\nShape the work.',
        demos: [
          {
            id: '00000000-0000-4000-8000-000000000010',
            ordering: 1,
            caption: 'Open features',
            kind: 'preset' as const,
            presetKey: 'open-features',
          },
          {
            id: '00000000-0000-4000-8000-000000000011',
            ordering: 2,
            caption: 'Create a feature',
            kind: 'dsl' as const,
            definition: { scenes: [{ action: 'create-feature' }] },
          },
        ],
      };
      (mockHelpService.findByIdOrSlugPath as jest.Mock).mockResolvedValue(node);

      const result = await provider.getHelpNode({
        idOrSlugPath: '  projects/features  ',
      });

      expect(mockHelpService.findByIdOrSlugPath).toHaveBeenCalledWith(
        'projects/features',
      );
      expect(result).toEqual(node);
      expect((result as typeof node).demos.map((demo) => demo.kind)).toEqual([
        'preset',
        'dsl',
      ]);
      expect(getHelpNodeOutput.safeParse(result).success).toBe(true);
      expect(mockSearchService.search).not.toHaveBeenCalled();
    });

    it('rejects whitespace-only Help node identifiers', async () => {
      const result = await provider.getHelpNode({ idOrSlugPath: '   ' });

      expect((result as any).isError).toBe(true);
      expect((result as any).content[0].text).toBe(
        'Help node identifier must not be blank.',
      );
      expect(mockHelpService.findByIdOrSlugPath).not.toHaveBeenCalled();
    });

    it('maps unresolved Help nodes to a not-found MCP error', async () => {
      (mockHelpService.findByIdOrSlugPath as jest.Mock).mockResolvedValue(null);

      const result = await provider.getHelpNode({
        idOrSlugPath: 'missing/article',
      });

      expect((result as any).isError).toBe(true);
      expect((result as any).content[0].text).toBe('Help node not found.');
    });

    it('returns deterministic MCP errors when Help node retrieval fails', async () => {
      (mockHelpService.findByIdOrSlugPath as jest.Mock).mockRejectedValue(
        new Error('database unavailable'),
      );

      const result = await provider.getHelpNode({
        idOrSlugPath: ENTITY_ID,
      });

      expect((result as any).isError).toBe(true);
      expect((result as any).content[0].text).toBe(
        'Help node retrieval failed: database unavailable',
      );
    });
  });

  describe('unifiedSearch handler', () => {
    it('maps results from UnifiedSearchService to output schema', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([makeResult()], { query: 'auth' }),
      );

      const result = (await provider.unifiedSearch(
        {
          query: 'auth',

          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok123' }) as any,
      )) as SearchResult;

      expect(result.results).toHaveLength(1);
      expect(result.results[0]).toEqual({
        id: ENTITY_ID,
        type: 'TASK',
        title: 'Fix auth flow',
        snippet: 'The authentication flow needs to handle token refresh.',
        score: 0.85,
        metadata: {
          status: 'IN_PROGRESS',
          sources: ['graph', 'embeddings'],
          graphScore: 0.7,
          semanticScore: 0.9,
          priority: null,
          initiativeId: null,
        },
      });
      expect(result.hasMore).toBe(false);
      expect(result.total).toBe(1);

      const validation = searchResultOutput.safeParse(result);
      expect(validation.success).toBe(true);
    });

    it('filters for External Records and returns their discovery identity', async () => {
      const hit = makeResult({
        entityType: 'EXTERNAL_RECORD',
        title: 'Update background job retries',
        status: undefined,
        embeddings: {
          metadata: {
            id: ENTITY_ID,
            organizationId: ORG_ID,
            projectId: PROJECT_ID,
            title: 'Update background job retries',
            type: 'external_record',
            provider: 'GITHUB',
            recordType: 'GITHUB_PULL_REQUEST',
          },
        },
      });
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([hit], { query: 'example/worker #42' }),
      );

      const input = unifiedSearchParameters.parse({
        query: 'example/worker #42',
        entityTypes: ['EXTERNAL_RECORD'],
      });
      const result = (await provider.unifiedSearch(
        input,
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok123' }) as any,
      )) as SearchResult;

      expect(mockSearchService.search).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({
          common: expect.objectContaining({ types: ['EXTERNAL_RECORD'] }),
        }),
        expect.anything(),
        expect.anything(),
      );
      expect(result.results).toEqual([
        expect.objectContaining({
          id: ENTITY_ID,
          type: 'EXTERNAL_RECORD',
          title: 'Update background job retries',
          metadata: expect.objectContaining({
            provider: 'GITHUB',
            recordType: 'GITHUB_PULL_REQUEST',
          }),
        }),
      ]);
    });

    it('omits status for FEATURE-typed results while retaining it for others', async () => {
      const featureHit = makeResult({
        entityId: 'feature-1',
        entityType: 'TASK',
        status: 'ACTIVE',
        embeddings: { metadata: { taskType: 'FEATURE' } as any },
      });
      const taskHit = makeResult({
        entityId: 'task-1',
        status: 'IN_PROGRESS',
        embeddings: { metadata: { taskType: 'STANDARD' } as any },
      });

      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([featureHit, taskHit]),
      );

      const result = (await provider.unifiedSearch(
        {
          query: 'features and tasks',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      )) as SearchResult;

      const feature = result.results.find((r) => r.id === 'feature-1')!;
      const task = result.results.find((r) => r.id === 'task-1')!;

      // Feature metadata carries no status key at all; the other fields remain.
      expect(feature.metadata).not.toHaveProperty('status');
      expect(feature.metadata).toMatchObject({
        sources: ['graph', 'embeddings'],
        graphScore: 0.7,
        semanticScore: 0.9,
      });
      // Non-feature results are unchanged.
      expect(task.metadata!.status).toBe('IN_PROGRESS');
    });

    it('surfaces taskType from embeddings metadata and omits it when absent', async () => {
      const subtypedHit = makeResult({
        entityId: 'feature-1',
        entityType: 'TASK',
        embeddings: { metadata: { taskType: 'FEATURE' } as any },
      });
      const noMetaHit = makeResult({
        entityId: 'task-1',
        embeddings: undefined,
      });

      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([subtypedHit, noMetaHit]),
      );

      const result = (await provider.unifiedSearch(
        {
          query: 'features and tasks',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      )) as SearchResult;

      const subtyped = result.results.find((r) => r.id === 'feature-1')!;
      const noMeta = result.results.find((r) => r.id === 'task-1')!;

      // Subtype is surfaced straight from the search metadata...
      expect(subtyped.taskType).toBe('FEATURE');
      // ...and omitted entirely (no placeholder) when the data carries none.
      expect(noMeta).not.toHaveProperty('taskType');

      const validation = searchResultOutput.safeParse(result);
      expect(validation.success).toBe(true);
    });

    it('derives organizationId from auth context when omitted', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([], { query: 'test' }),
      );

      await provider.unifiedSearch(
        {
          query: 'test',

          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      expect(mockSearchService.search).toHaveBeenCalledWith(
        ORG_ID,
        PROJECT_ID,
        expect.objectContaining({ intent: 'hybrid', query: 'test' }),
        'tok',
        'COMPACT_RANKED',
      );
    });

    it('returns error when no user is authenticated', async () => {
      const result = await provider.unifiedSearch(
        {
          query: 'test',

          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest() as any,
      );

      expect((result as any).isError).toBe(true);
      expect((result as any).content[0].text).toContain(
        'Authentication required',
      );
      expect(mockSearchService.search).not.toHaveBeenCalled();
    });

    it('computes hasMore=true when results exceed the limit', async () => {
      const items = Array.from({ length: 6 }, (_, i) =>
        makeResult({ entityId: `id-${i}`, score: 0.9 - i * 0.1 }),
      );

      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse(items),
      );

      const result = (await provider.unifiedSearch(
        {
          query: 'q',

          limit: 5,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      )) as SearchResult;

      expect(result.hasMore).toBe(true);
      expect(result.total).toBe(5);
    });

    it('truncates long content to snippet', async () => {
      const longContent = 'A'.repeat(500);
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([makeResult({ content: longContent })]),
      );

      const result = (await provider.unifiedSearch(
        {
          query: 'q',

          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      )) as SearchResult;

      const { snippet } = result.results[0]!;
      expect(snippet!.length).toBeLessThanOrEqual(300);
      expect(snippet!.endsWith('…')).toBe(true);
    });

    it('falls back to topologySummary when content is absent', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([makeResult({ content: undefined })]),
      );

      const result = (await provider.unifiedSearch(
        {
          query: 'q',

          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      )) as SearchResult;

      expect(result.results[0]!.snippet).toBe('Task under Auth initiative');
    });

    it('returns MCP error on service failure', async () => {
      (mockSearchService.search as jest.Mock).mockRejectedValue(
        new Error('Service unavailable'),
      );

      const result = await provider.unifiedSearch(
        {
          query: 'q',

          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      expect((result as any).isError).toBe(true);
      expect((result as any).content[0].text).toContain('Service unavailable');
    });

    it.each([
      { offset: 0, expectedPage: 0 },
      { offset: 25, expectedPage: 1 },
      { offset: 37, expectedPage: 1 },
    ])(
      'uses zero-based Graph page $expectedPage for offset $offset',
      async ({ offset, expectedPage }) => {
        const rankedPages = [
          [
            makeResult({ entityId: 'rank-1', title: 'First page top hit' }),
            makeResult({ entityId: 'rank-2', title: 'First page next hit' }),
          ],
          [
            makeResult({ entityId: 'rank-26', title: 'Second page top hit' }),
            makeResult({ entityId: 'rank-27', title: 'Second page next hit' }),
          ],
        ];
        (mockSearchService.search as jest.Mock).mockImplementation(
          async (_organizationId, _projectId, request) =>
            makeSearchResponse(rankedPages[request.graph.page] ?? []),
        );

        const result = (await provider.unifiedSearch(
          { query: 'q', limit: 25, offset },
          dummyContext as any,
          makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
        )) as SearchResult;

        const searchRequest = (mockSearchService.search as jest.Mock).mock
          .calls[0][2];
        expect(searchRequest.graph.page).toBe(expectedPage);
        expect(searchRequest.embeddings.offset).toBe(offset);
        expect(result.results.map((item) => item.id)).toEqual(
          rankedPages[expectedPage]?.map((item) => item.entityId),
        );
      },
    );

    it('applies default search parameters', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          query: 'q',

          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      const searchRequest = (mockSearchService.search as jest.Mock).mock
        .calls[0][2];
      expect(searchRequest.excludeContentless).toBe(true);
      expect(searchRequest.common.types).toEqual([
        'TASK',
        'DESIGN_DOC',
        'MESSAGE',
        'EXTERNAL_RECORD',
      ]);
      expect(searchRequest.embeddings.queryMode).toBe('default');
    });

    it.each([true, false])(
      'returns match paragraphs in place of the snippet, keeping the snippet only without them (spans: %s)',
      async (withSpans) => {
        const matchParagraphs = [
          {
            text: 'A 😀 matching passage',
            matchSpans: [{ start: 2, end: 4, strength: 0.9 }],
          },
        ];
        (mockSearchService.search as jest.Mock).mockResolvedValue(
          makeSearchResponse([
            makeResult({
              content: 'Different display text '.repeat(30),
              embeddings: withSpans ? { matchParagraphs } : {},
            }),
          ]),
        );
        const result = (await provider.unifiedSearch(
          { query: 'passage', limit: 10, offset: 0 },
          dummyContext as any,
          makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
        )) as SearchResult;
        const hit = searchResultOutput.parse(result).results[0]!;
        if (withSpans) {
          expect(hit.matchParagraphs).toEqual(matchParagraphs);
          expect(hit).not.toHaveProperty('matchText');
          expect(hit).not.toHaveProperty('snippet');
        } else {
          expect(hit).not.toHaveProperty('matchParagraphs');
          expect(hit.snippet).toContain('Different display text');
        }
      },
    );

    it('passes MESSAGE results through mapResult unchanged', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([
          makeResult({
            entityId: 'msg-1',
            entityType: 'MESSAGE',
            title: 'Standup update',
            content: 'Shipped the migration this morning.',
            status: undefined,
            sources: ['embeddings'],
            graphScore: undefined,
            semanticScore: 0.82,
            score: 0.82,
          }),
        ]),
      );

      const result = (await provider.unifiedSearch(
        {
          query: 'standup',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      )) as SearchResult;

      expect(result.results).toHaveLength(1);
      expect(result.results[0]).toEqual({
        id: 'msg-1',
        type: 'MESSAGE',
        title: 'Standup update',
        snippet: 'Shipped the migration this morning.',
        score: 0.82,
        metadata: {
          status: null,
          sources: ['embeddings'],
          graphScore: null,
          semanticScore: 0.82,
        },
      });
    });

    it('forwards explicit entityTypes filter to common.types', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          query: 'chat',
          entityTypes: ['MESSAGE'],
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      const searchRequest = (mockSearchService.search as jest.Mock).mock
        .calls[0][2];
      expect(searchRequest.common.types).toEqual(['MESSAGE']);
    });

    it('falls back to the default type set including MESSAGE when entityTypes is omitted', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          query: 'fallback',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      const searchRequest = (mockSearchService.search as jest.Mock).mock
        .calls[0][2];
      expect(searchRequest.common.types).toEqual([
        'TASK',
        'DESIGN_DOC',
        'MESSAGE',
        'EXTERNAL_RECORD',
      ]);
    });

    it('includes entityTypes in the cache key params', async () => {
      (mockCacheService.get as jest.Mock).mockReturnValueOnce(undefined);
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          query: 'scoped',
          entityTypes: ['MESSAGE', 'TASK'],
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      expect(mockCacheService.generateKey).toHaveBeenCalledWith(
        expect.objectContaining({
          tool: 'unified_search',
          entityTypes: ['MESSAGE', 'TASK'],
        }),
      );
    });

    it('always uses hybrid intent internally', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          query: 'q',

          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      const searchRequest = (mockSearchService.search as jest.Mock).mock
        .calls[0][2];
      expect(searchRequest.intent).toBe('hybrid');
    });

    it('extracts token from Authorization header', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          query: 'q',

          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'my-jwt-token' }) as any,
      );

      expect(mockSearchService.search).toHaveBeenCalledWith(
        ORG_ID,
        PROJECT_ID,
        expect.anything(),
        'my-jwt-token',
        'COMPACT_RANKED',
      );
    });
  });

  describe('unifiedSearch multi-query', () => {
    it.each([
      { offset: 0, expectedPage: 0 },
      { offset: 25, expectedPage: 1 },
      { offset: 37, expectedPage: 1 },
    ])(
      'uses Graph page $expectedPage for each query at offset $offset and preserves group order',
      async ({ offset, expectedPage }) => {
        const rankedPages = new Map([
          [
            'auth',
            [
              [makeResult({ entityId: 'auth-first-page' })],
              [makeResult({ entityId: 'auth-second-page' })],
            ],
          ],
          [
            'billing',
            [
              [makeResult({ entityId: 'billing-first-page' })],
              [makeResult({ entityId: 'billing-second-page' })],
            ],
          ],
        ]);
        (mockSearchService.search as jest.Mock).mockImplementation(
          async (_organizationId, _projectId, request) =>
            makeSearchResponse(
              rankedPages.get(request.query)?.[request.graph.page] ?? [],
              { query: request.query },
            ),
        );

        const result = unifiedSearchResultOutput.parse(
          await provider.unifiedSearch(
            {
              queries: ['auth', 'billing'],
              limit: 25,
              offset,
            },
            dummyContext as any,
            makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
          ),
        );

        expect(mockSearchService.search).toHaveBeenCalledTimes(2);
        expect(result.searchReceiptId).toMatch(/^[0-9a-f-]{36}$/i);
        ok(result.groups);
        expect(mockSearchReceipts.issue).toHaveBeenCalledWith(
          expect.objectContaining({ projectId: PROJECT_ID }),
          'unified_search',
          expect.objectContaining({ queries: ['auth', 'billing'] }),
        );
        expect(result.groups).toHaveLength(2);
        expect(
          (mockSearchService.search as jest.Mock).mock.calls.map(
            ([, , searchRequest]) => searchRequest.graph.page,
          ),
        ).toEqual([expectedPage, expectedPage]);
        expect(result.groups[0]?.query).toBe('auth');
        expect(result.groups[0]?.results.map((item) => item.id)).toEqual([
          expectedPage === 0 ? 'auth-first-page' : 'auth-second-page',
        ]);
        expect(result.groups[1]?.query).toBe('billing');
        expect(result.groups[1]?.results.map((item) => item.id)).toEqual([
          expectedPage === 0 ? 'billing-first-page' : 'billing-second-page',
        ]);
        const validation = unifiedSearchResultOutput.safeParse(result);
        expect(validation.success).toBe(true);
      },
    );

    describe('excludeConnected (internal, set by the platform for eval attempts)', () => {
      const EXCLUDE = {
        entityIds: [ENTITY_ID, OWNER_ID],
        depth: 1,
      };
      const RESOLVED = [ENTITY_ID, OWNER_ID, PROJECT_ID];

      it('resolves the exclusion once for a batch and every query carries the same entities', async () => {
        (
          mockSearchService.resolveExcludedEntityIds as jest.Mock
        ).mockResolvedValue(RESOLVED);
        (mockSearchService.search as jest.Mock).mockResolvedValue(
          makeSearchResponse([]),
        );

        await provider.unifiedSearch(
          {
            queries: ['one', 'two', 'three'],
            excludeConnected: EXCLUDE,
            limit: 5,
            offset: 0,
          },
          dummyContext as any,
          makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
        );

        expect(
          mockSearchService.resolveExcludedEntityIds,
        ).toHaveBeenCalledTimes(1);
        expect(mockSearchService.resolveExcludedEntityIds).toHaveBeenCalledWith(
          ORG_ID,
          PROJECT_ID,
          EXCLUDE,
          'tok',
        );
        const calls = (mockSearchService.search as jest.Mock).mock.calls;
        expect(calls).toHaveLength(3);
        for (const call of calls) {
          expect(call[2].common.excludeEntityIds).toEqual(RESOLVED);
        }
      });

      describe('with the real result cache', () => {
        const A = [ENTITY_ID, OWNER_ID];
        const B = [ENTITY_ID, OWNER_ID, PROJECT_ID];
        const C = [ENTITY_ID];
        let cached: SearchToolsProvider;

        const run = (
          query: string,
          excludeConnected: typeof EXCLUDE | null = EXCLUDE,
        ) =>
          cached.unifiedSearch(
            {
              query,
              ...(excludeConnected ? { excludeConnected } : {}),
              limit: 5,
              offset: 0,
            },
            dummyContext as any,
            makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
          );

        beforeEach(() => {
          cached = makeProvider(new SearchCacheService());
          (mockSearchService.resolveExcludedEntityIds as jest.Mock).mockReset();
          (mockSearchService.search as jest.Mock)
            .mockReset()
            .mockResolvedValue(makeSearchResponse([]));
        });

        it('searches again when the same seeds now resolve to a different set, for identical and similar queries', async () => {
          (mockSearchService.resolveExcludedEntityIds as jest.Mock)
            .mockResolvedValueOnce(A)
            .mockResolvedValueOnce(B)
            .mockResolvedValueOnce(C);

          await run('retry failed attempts');
          await run('retry failed attempts');
          await run('retry failed attempt');

          const sent = (mockSearchService.search as jest.Mock).mock.calls.map(
            ([, , request]) => request.common.excludeEntityIds,
          );
          expect(sent).toEqual([A, B, C]);
        });

        it('still reuses a cached page when the resolved set is the same, in any order', async () => {
          (mockSearchService.resolveExcludedEntityIds as jest.Mock)
            .mockResolvedValueOnce(B)
            .mockResolvedValueOnce([...B].reverse());

          await run('retry failed attempts');
          await run('retry failed attempts');

          expect(mockSearchService.search).toHaveBeenCalledTimes(1);
        });

        it('never serves an excluded page to a search without the exclusion, or the reverse', async () => {
          (
            mockSearchService.resolveExcludedEntityIds as jest.Mock
          ).mockResolvedValue(B);

          await run('retry failed attempts');
          await run('retry failed attempts', null);
          await run('retry failed attempts');

          expect(mockSearchService.search).toHaveBeenCalledTimes(2);
        });
      });

      it('makes no exclusion call and adds nothing to the request when the option is absent', async () => {
        (mockSearchService.search as jest.Mock).mockResolvedValue(
          makeSearchResponse([]),
        );

        await provider.unifiedSearch(
          { queries: ['one', 'two'], limit: 5, offset: 0 },
          dummyContext as any,
          makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
        );

        expect(
          mockSearchService.resolveExcludedEntityIds,
        ).not.toHaveBeenCalled();
        for (const call of (mockSearchService.search as jest.Mock).mock.calls) {
          expect(call[2].common).not.toHaveProperty('excludeEntityIds');
          expect(call[2]).not.toHaveProperty('excludeConnected');
        }
      });

      it('returns a search error, never unexcluded results, when the exclusion cannot be resolved', async () => {
        (
          mockSearchService.resolveExcludedEntityIds as jest.Mock
        ).mockRejectedValue(new Error('graph unavailable'));

        const result = (await provider.unifiedSearch(
          {
            queries: ['one', 'two'],
            excludeConnected: EXCLUDE,
            limit: 5,
            offset: 0,
          },
          dummyContext as any,
          makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
        )) as { isError?: boolean; content: Array<{ text: string }> };

        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toContain('graph unavailable');
        expect(mockSearchService.search).not.toHaveBeenCalled();
      });
    });

    it('forwards shared filters and limit to every query in the batch', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          queries: ['one', 'two'],
          entityTypes: ['MESSAGE'],
          createdAfter: '2026-05-01T00:00:00Z',
          updatedAfter: '2026-06-01T00:00:00Z',
          limit: 5,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      const calls = (mockSearchService.search as jest.Mock).mock.calls;
      expect(calls).toHaveLength(2);
      for (const call of calls) {
        const searchRequest = call[2];
        expect(searchRequest.common.types).toEqual(['MESSAGE']);
        expect(searchRequest.common.dateRange).toEqual({
          from: '2026-05-01T00:00:00Z',
          to: undefined,
        });
        expect(searchRequest.common.updatedAtRange).toEqual({
          from: '2026-06-01T00:00:00Z',
          to: undefined,
        });
        expect(searchRequest.embeddings.maxResults).toBe(6);
      }
    });

    describe('response size budget', () => {
      const bigResults = (count: number, prefix: string, titleLength = 1000) =>
        Array.from({ length: count }, (_, i) =>
          makeResult({
            entityId: `${prefix}-${i}`,
            title: 't'.repeat(titleLength),
            content: 'x'.repeat(1000),
          }),
        );

      async function run(params: Record<string, unknown>) {
        const result = (await provider.unifiedSearch(
          { limit: 50, offset: 0, ...params } as any,
          dummyContext as any,
          makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
        )) as any;
        return { result, length: JSON.stringify(result).length };
      }

      it('cuts ranked results from the end, says how many, and marks the page as having more', async () => {
        (mockSearchService.search as jest.Mock).mockResolvedValue(
          makeSearchResponse(bigResults(50, 'hit')),
        );

        const { result, length } = await run({ query: 'wide' });

        expect(length).toBeLessThanOrEqual(48_000);
        expect(result.results.length).toBeLessThan(50);
        expect(result.total).toBe(result.results.length);
        expect(result.hasMore).toBe(true);
        expect(result.omittedForSize).toBe(50 - result.results.length);
        expect(result.results.map((hit: any) => hit.id)).toEqual(
          bigResults(result.results.length, 'hit').map((hit) => hit.entityId),
        );
        expect(unifiedSearchResultOutput.safeParse(result).success).toBe(true);
      });

      it('leaves an under-budget response untouched', async () => {
        (mockSearchService.search as jest.Mock).mockResolvedValue(
          makeSearchResponse(bigResults(3, 'hit')),
        );

        const { result } = await run({ query: 'narrow', limit: 10 });

        expect(result.results).toHaveLength(3);
        expect(result).not.toHaveProperty('omittedForSize');
      });

      it('cuts for count first, then for size, and keeps each batched group non-empty', async () => {
        // Large enough that the 25 results left by the count limit still
        // exceed the size budget.
        (mockSearchService.search as jest.Mock).mockImplementation(
          async (_organizationId, _projectId, request) =>
            makeSearchResponse(bigResults(50, request.query, 3000)),
        );

        const { result, length } = await run({
          queries: ['a', 'b', 'c', 'd', 'e'],
        });

        expect(length).toBeLessThanOrEqual(48_000);
        expect(result.groups.map((group: any) => group.query)).toEqual([
          'a',
          'b',
          'c',
          'd',
          'e',
        ]);
        for (const group of result.groups) {
          expect(group.results.length).toBeGreaterThan(0);
          expect(group.total).toBe(group.results.length);
          expect(group.hasMore).toBe(true);
          // 25 results shared by five queries leaves each five before size cuts.
          expect(group.omittedForCount).toBe(45);
          expect(group.omittedForSize).toBe(5 - group.results.length);
        }
        expect(unifiedSearchResultOutput.safeParse(result).success).toBe(true);
      });
    });

    describe('compact hits through the real paragraph builder', () => {
      const words = ['token', 'refresh', 'retry', 'monitor', 'failed'];
      const paragraph = (length: number, seed: number) =>
        Array.from(
          { length: Math.ceil(length / 6) },
          (_, i) => words[(i + seed) % 5],
        )
          .join(' ')
          .slice(0, length);
      const realisticHit = (id: string, lengths: number[]) => {
        const text = lengths.map(paragraph).join('\n\n');
        const spans = [...text.matchAll(/retry/g)].slice(0, 6).map((m, k) => ({
          start: m.index,
          end: m.index + 5,
          strength: 0.9 - k * 0.1,
        }));
        return makeResult({
          entityId: id,
          title: `Retry failed attempts in task monitor ${id}`,
          content: text,
          embeddings: { matchParagraphs: buildMatchParagraphs(text, spans) },
        });
      };
      const shapes = [
        [400, 700, 900, 500],
        [300, 1200, 600],
        [800, 350, 1500, 400],
        [500, 500, 500],
        [400, 6000, 900],
      ];
      const batch = async (queryCount: number, perQuery: number) => {
        (mockSearchService.search as jest.Mock).mockImplementation(
          async (_org, _project, request) =>
            makeSearchResponse(
              Array.from({ length: perQuery }, (_, i) =>
                realisticHit(
                  `${request.query}-${i}`,
                  shapes[i % shapes.length]!,
                ),
              ),
            ),
        );
        const result = (await provider.unifiedSearch(
          {
            queries: Array.from({ length: queryCount }, (_, i) => `q${i}`),
            limit: perQuery,
            offset: 0,
          } as any,
          dummyContext as any,
          makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
        )) as any;
        return result;
      };

      it('fits four typical batched queries within the size budget, cutting only for count', async () => {
        const result = await batch(4, 8);

        expect(result.groups.map((g: any) => g.results.length)).toEqual([
          7, 6, 6, 6,
        ]);
        for (const group of result.groups) {
          expect(group.omittedForCount).toBe(8 - group.results.length);
          expect(group).not.toHaveProperty('omittedForSize');
          for (const hit of group.results) {
            expect(hit).not.toHaveProperty('snippet');
            for (const p of hit.matchParagraphs) {
              expect(p.text.length).toBeLessThanOrEqual(300);
              for (const span of p.matchSpans) {
                expect(p.text.slice(span.start, span.end)).toBe('retry');
              }
            }
          }
        }
        expect(unifiedSearchResultOutput.safeParse(result).success).toBe(true);
      });

      it('cuts a large batch for count alone once the rest fits the size budget', async () => {
        const result = await batch(5, 50);

        expect(JSON.stringify(result).length).toBeLessThanOrEqual(48_000);
        for (const group of result.groups) {
          expect(group.results).toHaveLength(5);
          expect(group.hasMore).toBe(true);
          expect(group.omittedForCount).toBe(45);
          expect(group).not.toHaveProperty('omittedForSize');
        }
      });

      it('admits responses between the former 32,000 and new 48,000 character limits', async () => {
        const result = await batch(4, 8);
        const length = JSON.stringify(result).length;

        // Typical compact batches are well under the former limit; a larger
        // body of plain hits must still pass until 48,000.
        expect(length).toBeLessThanOrEqual(48_000);
        (mockSearchService.search as jest.Mock).mockResolvedValue(
          makeSearchResponse(
            Array.from({ length: 30 }, (_, i) =>
              makeResult({
                entityId: `plain-${i}`,
                title: 't'.repeat(1000),
                content: 'x'.repeat(1000),
              }),
            ),
          ),
        );
        const plain = (await provider.unifiedSearch(
          { query: 'plain', limit: 30, offset: 0 } as any,
          dummyContext as any,
          makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
        )) as any;
        const plainLength = JSON.stringify(plain).length;
        expect(plainLength).toBeGreaterThan(32_000 - 1);
        expect(plainLength).toBeLessThanOrEqual(48_000);
        expect(plain.results).toHaveLength(30);
        expect(plain).not.toHaveProperty('omittedForSize');
      });
    });

    it('rejects when neither query nor queries is provided', async () => {
      const result = await provider.unifiedSearch(
        { limit: 10, offset: 0 } as any,
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      expect((result as any).isError).toBe(true);
      expect((result as any).content[0].text).toMatch(/exactly one/i);
      expect(mockSearchService.search).not.toHaveBeenCalled();
    });

    it('rejects when both query and queries are provided', async () => {
      const result = await provider.unifiedSearch(
        {
          query: 'solo',
          queries: ['batch'],
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      expect((result as any).isError).toBe(true);
      expect((result as any).content[0].text).toMatch(/exactly one/i);
      expect(mockSearchService.search).not.toHaveBeenCalled();
    });

    it('rejects a batch exceeding the 5-query cap with a clear error', async () => {
      const result = await provider.unifiedSearch(
        {
          queries: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'],
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      expect((result as any).isError).toBe(true);
      expect((result as any).content[0].text).toMatch(/at most 5/i);
      expect(mockSearchService.search).not.toHaveBeenCalled();
    });

    it('allows a batch exactly at the 5-query cap', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      const result = (await provider.unifiedSearch(
        {
          queries: ['q1', 'q2', 'q3', 'q4', 'q5'],
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      )) as { groups: unknown[] };

      expect(result.groups).toHaveLength(5);
      expect(mockSearchService.search).toHaveBeenCalledTimes(5);
    });
  });

  describe('unifiedSearch batch result limit', () => {
    const hitsFor = (query: string, count: number) =>
      Array.from({ length: count }, (_, i) =>
        makeResult({ entityId: `${query}-${i}` }),
      );
    const idsOf = (hits: Array<{ id: string }>) => hits.map((hit) => hit.id);
    const expectedIds = (query: string, count: number) =>
      hitsFor(query, count).map((hit) => hit.entityId);

    /** The search service returns `available[query]` ranked hits, else the limit. */
    function serveHits(available: Record<string, number> = {}) {
      (mockSearchService.search as jest.Mock).mockImplementation(
        async (_organizationId, _projectId, request) =>
          makeSearchResponse(
            hitsFor(
              request.query,
              available[request.query] ?? request.embeddings.maxResults,
            ),
          ),
      );
    }

    async function search(
      target: SearchToolsProvider,
      params: Record<string, unknown>,
    ) {
      return (await target.unifiedSearch(
        { limit: 10, offset: 0, ...params } as any,
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      )) as any;
    }

    const QUERIES = [
      'authentication',
      'billing',
      'notifications',
      'search',
      'goals',
    ];

    it('returns 25 results in total, cut from the lowest-ranked end of the largest groups', async () => {
      serveHits();

      const result = await search(provider, { queries: QUERIES });

      expect(result.groups).toHaveLength(5);
      for (const group of result.groups) {
        expect(idsOf(group.results)).toEqual(expectedIds(group.query, 5));
        expect(group.total).toBe(5);
        expect(group.hasMore).toBe(true);
        expect(group.omittedForCount).toBe(5);
        expect(group).not.toHaveProperty('omittedForSize');
      }
      expect(unifiedSearchResultOutput.safeParse(result).success).toBe(true);
    });

    it('leaves small groups whole, keeps empty groups empty and does not count them', async () => {
      serveHits({ authentication: 2, billing: 0, notifications: 40 });

      const result = await search(provider, {
        queries: ['authentication', 'billing', 'notifications', 'search'],
        limit: 40,
      });

      const [small, empty, ...large] = result.groups;
      expect(small.results).toHaveLength(2);
      expect(small).not.toHaveProperty('omittedForCount');
      expect(empty.results).toHaveLength(0);
      expect(empty).not.toHaveProperty('omittedForCount');
      expect(large.map((group: any) => group.results.length)).toEqual([12, 11]);
      expect(large.map((group: any) => group.omittedForCount)).toEqual([
        28, 29,
      ]);
    });

    it('does not mark a batch already within the limit', async () => {
      serveHits(Object.fromEntries(QUERIES.map((query) => [query, 5])));

      const result = await search(provider, {
        queries: QUERIES,
        limit: 5,
      });

      for (const group of result.groups) {
        expect(group.results).toHaveLength(5);
        expect(group.hasMore).toBe(false);
        expect(group).not.toHaveProperty('omittedForCount');
      }
    });

    it.each([
      ['a cached page', () => new SearchCacheService()],
      [
        'a fresh search',
        () => mockCacheService as unknown as SearchCacheService,
      ],
    ])(
      'returns the cut results when a shortened query is repeated alone, from %s',
      async (_source, makeCache) => {
        serveHits();
        const target = makeProvider(makeCache());
        const offset = 10;

        const batched = await search(target, { queries: QUERIES, offset });
        const searchesForBatch = (mockSearchService.search as jest.Mock).mock
          .calls.length;
        const shortened = batched.groups[1];
        const alone = await search(target, {
          query: shortened.query,
          offset,
        });

        expect(alone.results).toHaveLength(
          shortened.results.length + shortened.omittedForCount,
        );
        expect(idsOf(alone.results)).toEqual(expectedIds(shortened.query, 10));
        expect(alone).not.toHaveProperty('omittedForCount');
        const searchedAgain =
          (mockSearchService.search as jest.Mock).mock.calls.length -
          searchesForBatch;
        expect(searchedAgain).toBe(_source === 'a cached page' ? 0 : 1);
      },
    );

    it('answers a query only with its own results, never with a similar wording cached just before', async () => {
      serveHits();
      const target = makeProvider(new SearchCacheService());

      await search(target, { query: 'authentication flow issues' });
      const similar = await search(target, {
        query: 'authentication flow problems',
      });

      expect(idsOf(similar.results)).toEqual(
        expectedIds('authentication flow problems', 10),
      );
      expect(mockSearchService.search).toHaveBeenCalledTimes(2);
    });

    it('gives a single query the limit it asked for', async () => {
      serveHits();

      const result = await search(provider, { query: 'auth', limit: 50 });

      expect(result.results).toHaveLength(50);
      expect(result).not.toHaveProperty('omittedForCount');
      expect(result).not.toHaveProperty('omittedForSize');
    });

    it('applies a configured limit and states it in the tool description', async () => {
      serveHits();
      const description = () =>
        Reflect.getMetadata(
          'mcp:tool',
          SearchToolsProvider.prototype.unifiedSearch,
        ).description as string;
      expect(description()).toContain('at most 25 results in total');

      process.env[BATCH_LIMIT_VARIABLE] = '20';
      const configured = makeProvider(new SearchCacheService());
      const result = await search(configured, { queries: QUERIES });

      expect(result.groups.map((group: any) => group.results.length)).toEqual([
        4, 4, 4, 4, 4,
      ]);
      expect(description()).toContain('at most 20 results in total');
    });

    it('accepts the smallest limit that keeps one result for each of five queries', async () => {
      serveHits();
      process.env[BATCH_LIMIT_VARIABLE] = '5';

      const result = await search(makeProvider(new SearchCacheService()), {
        queries: QUERIES,
      });

      expect(result.groups.map((group: any) => group.results.length)).toEqual([
        1, 1, 1, 1, 1,
      ]);
    });

    it.each(['4', '0', '-25', '25.5', 'twenty', ''])(
      'refuses to start with the limit set to "%s"',
      (value) => {
        process.env[BATCH_LIMIT_VARIABLE] = value;

        expect(() => makeProvider(new SearchCacheService())).toThrow(
          `${BATCH_LIMIT_VARIABLE} must be an integer of at least 5; received "${value}".`,
        );
      },
    );
  });

  describe('unifiedSearch created-date filtering', () => {
    it('forwards createdAfter/createdBefore as common.dateRange to the search service', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          query: 'recent work',
          createdAfter: '2026-05-01T00:00:00Z',
          createdBefore: '2026-05-20T00:00:00Z',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      const searchRequest = (mockSearchService.search as jest.Mock).mock
        .calls[0][2];
      expect(searchRequest.common.dateRange).toEqual({
        from: '2026-05-01T00:00:00Z',
        to: '2026-05-20T00:00:00Z',
      });
    });

    it('forwards a single date bound as a partial common.dateRange', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          query: 'recent work',
          createdAfter: '2026-05-01T00:00:00Z',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      const searchRequest = (mockSearchService.search as jest.Mock).mock
        .calls[0][2];
      expect(searchRequest.common.dateRange).toEqual({
        from: '2026-05-01T00:00:00Z',
        to: undefined,
      });
    });

    it('omits common.dateRange entirely when no date bounds are supplied', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          query: 'anything',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      const searchRequest = (mockSearchService.search as jest.Mock).mock
        .calls[0][2];
      expect(searchRequest.common).not.toHaveProperty('dateRange');
    });

    it('includes createdAfter/createdBefore in the cache key params', async () => {
      (mockCacheService.get as jest.Mock).mockReturnValueOnce(undefined);
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          query: 'scoped',
          createdAfter: '2026-05-01T00:00:00Z',
          createdBefore: '2026-05-20T00:00:00Z',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      expect(mockCacheService.generateKey).toHaveBeenCalledWith(
        expect.objectContaining({
          tool: 'unified_search',
          createdAfter: '2026-05-01T00:00:00Z',
          createdBefore: '2026-05-20T00:00:00Z',
        }),
      );
    });

    it('does not serve an unfiltered cached result to a date-filtered query', async () => {
      // Use a real cache so the key/fingerprint are genuinely computed.
      const realCache = new SearchCacheService();
      const realProvider = makeProvider(realCache);

      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([makeResult()]),
      );

      // Unfiltered call populates the cache.
      await realProvider.unifiedSearch(
        { query: 'auth', limit: 10, offset: 0 },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );
      expect(mockSearchService.search).toHaveBeenCalledTimes(1);

      // Same query, now date-bounded: distinct cache key AND filter
      // fingerprint, so neither the exact nor the fuzzy lookup matches.
      await realProvider.unifiedSearch(
        {
          query: 'auth',
          createdAfter: '2026-05-01T00:00:00Z',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );
      expect(mockSearchService.search).toHaveBeenCalledTimes(2);

      // The unfiltered query still hits its own cache entry — the
      // date-filtered call did not displace or get served from it.
      await realProvider.unifiedSearch(
        { query: 'auth', limit: 10, offset: 0 },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );
      expect(mockSearchService.search).toHaveBeenCalledTimes(2);
    });
  });

  describe('unifiedSearch exact match mode', () => {
    const callTool = (provider_: SearchToolsProvider, params: object) =>
      provider_.unifiedSearch(
        { limit: 10, offset: 0, ...params } as any,
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

    it('sends every query as an embeddings-only exact request with the shared filters', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await callTool(provider, {
        queries: ['buildTurnInputs', 'ERR_INVALID_ARG'],
        match: 'exact',
        entityTypes: ['TASK'],
        updatedAfter: '2026-06-01T00:00:00Z',
        limit: 7,
        offset: 14,
      });

      const calls = (mockSearchService.search as jest.Mock).mock.calls;
      expect(calls).toHaveLength(2);
      for (const call of calls) {
        const searchRequest = call[2];
        expect(searchRequest.intent).toBe('semantic');
        expect(searchRequest).not.toHaveProperty('graph');
        expect(searchRequest.embeddings).toEqual({
          queryMode: 'exact',
          similarityThreshold: 0,
          maxResults: 8,
          offset: 14,
        });
        expect(searchRequest.common.types).toEqual(['TASK']);
        expect(searchRequest.common.updatedAtRange).toEqual({
          from: '2026-06-01T00:00:00Z',
          to: undefined,
        });
      }
    });

    it('reports more results when the verified set exceeds the page', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([
          makeResult({ entityId: 'a' }),
          makeResult({ entityId: 'b' }),
          makeResult({ entityId: 'c' }),
        ]),
      );

      const result = (await callTool(provider, {
        query: 'needle',
        match: 'exact',
        limit: 2,
      })) as any;

      expect(result.results.map((item: any) => item.id)).toHaveLength(2);
      expect(result.hasMore).toBe(true);
    });

    it('does not share a cache entry between phrases that differ only by surrounding whitespace', async () => {
      const realProvider = makeProvider(new SearchCacheService());
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([makeResult()]),
      );

      await callTool(realProvider, { query: 'foo', match: 'exact' });
      await callTool(realProvider, { query: ' foo ', match: 'exact' });

      expect(mockSearchService.search).toHaveBeenCalledTimes(2);
    });

    it('keeps the hybrid request when match is omitted or semantic', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await callTool(provider, { query: 'auth' });
      await callTool(provider, { query: 'billing', match: 'semantic' });

      for (const call of (mockSearchService.search as jest.Mock).mock.calls) {
        expect(call[2].intent).toBe('hybrid');
        expect(call[2].embeddings.queryMode).toBe('default');
        expect(call[2].graph).toBeDefined();
      }
    });

    it('never shares cache entries between exact and semantic, nor reuses a similar query for exact', async () => {
      const realProvider = makeProvider(new SearchCacheService());
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([makeResult()]),
      );

      await callTool(realProvider, { query: 'buildTurnInputs' });
      await callTool(realProvider, {
        query: 'buildTurnInputs',
        match: 'exact',
      });
      expect(mockSearchService.search).toHaveBeenCalledTimes(2);

      // A near-identical exact query is a different literal, so it is searched.
      await callTool(realProvider, { query: 'buildTurnInput', match: 'exact' });
      expect(mockSearchService.search).toHaveBeenCalledTimes(3);

      // The identical exact query is served from its own cache entry.
      await callTool(realProvider, {
        query: 'buildTurnInputs',
        match: 'exact',
      });
      expect(mockSearchService.search).toHaveBeenCalledTimes(3);
    });
  });

  describe('unifiedSearch updated-date filtering', () => {
    it('forwards update bounds separately from creation bounds', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          query: 'recent changes',
          createdAfter: '2026-05-01T00:00:00Z',
          createdBefore: '2026-05-31T23:59:59Z',
          updatedAfter: '2026-06-01T00:00:00Z',
          updatedBefore: '2026-06-15T23:59:59Z',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      const searchRequest = (mockSearchService.search as jest.Mock).mock
        .calls[0][2];
      expect(searchRequest.common.dateRange).toEqual({
        from: '2026-05-01T00:00:00Z',
        to: '2026-05-31T23:59:59Z',
      });
      expect(searchRequest.common.updatedAtRange).toEqual({
        from: '2026-06-01T00:00:00Z',
        to: '2026-06-15T23:59:59Z',
      });
    });

    it('forwards one update bound and omits the range when no update bounds are supplied', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );

      await provider.unifiedSearch(
        {
          query: 'recent changes',
          updatedBefore: '2026-06-15T23:59:59Z',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      const filteredRequest = (mockSearchService.search as jest.Mock).mock
        .calls[0][2];
      expect(filteredRequest.common.updatedAtRange).toEqual({
        from: undefined,
        to: '2026-06-15T23:59:59Z',
      });

      await provider.unifiedSearch(
        { query: 'all changes', limit: 10, offset: 0 },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );
      const unfilteredRequest = (mockSearchService.search as jest.Mock).mock
        .calls[1][2];
      expect(unfilteredRequest.common).not.toHaveProperty('updatedAtRange');
    });

    it('separates update-date cache entries from creation-date entries', async () => {
      const realCache = new SearchCacheService();
      const realProvider = makeProvider(realCache);
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([makeResult()]),
      );

      await realProvider.unifiedSearch(
        {
          query: 'recent work',
          createdAfter: '2026-06-01T00:00:00Z',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );
      await realProvider.unifiedSearch(
        {
          query: 'recent work',
          updatedAfter: '2026-06-01T00:00:00Z',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      expect(mockSearchService.search).toHaveBeenCalledTimes(2);
    });
  });

  describe('unifiedSearch typed search', () => {
    const request = () => makeRequest({ orgId: ORG_ID, token: 'tok' }) as any;

    const sentRequests = () =>
      (mockSearchService.search as jest.Mock).mock.calls.map(
        (call) => call[2] as UnifiedSearchRequest,
      );

    const typeRules: Record<string, unknown> = {
      FEATURE: {
        statuses: [
          { name: 'PLANNED', meaning: { kind: 'CUSTOM', text: 'Planned' } },
          { name: 'DELIVERED', meaning: { kind: 'COMPLETED' } },
        ],
      },
      GOAL: {
        statuses: [
          { name: 'ACTIVE', meaning: { kind: 'IN_PROGRESS' } },
          { name: 'COMPLETED', meaning: { kind: 'COMPLETED' } },
        ],
      },
      STANDARD: {
        statuses: [
          { name: 'ACTIVE', meaning: { kind: 'IN_PROGRESS' } },
          { name: 'COMPLETED', meaning: { kind: 'COMPLETED' } },
          { name: 'CANCELLED', meaning: { kind: 'CANCELLED' } },
        ],
      },
      decision: {
        statuses: [{ name: 'Adopted', meaning: { kind: 'COMPLETED' } }],
      },
    };

    const textHits = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        makeResult({
          entityId: `text-${index}`,
          score: 1 - index / 100,
          sources: ['embeddings'],
        }),
      );

    beforeEach(() => {
      mockRegistry.getRulesForProject.mockImplementation(
        (typeKey: string) => typeRules[typeKey],
      );
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([]),
      );
    });

    it('searches only the requested work item types, in a single or batched call, without entityTypes', async () => {
      await provider.unifiedSearch(
        {
          query: 'onboarding',
          workItemTypes: ['FEATURE', 'GOAL'],
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        request(),
      );
      await provider.unifiedSearch(
        {
          queries: ['onboarding', 'billing'],
          workItemTypes: ['FEATURE', 'GOAL'],
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        request(),
      );

      const sent = sentRequests();
      expect(sent).toHaveLength(3);
      for (const searchRequest of sent) {
        expect(searchRequest.common).toMatchObject({
          types: ['TASK'],
          taskTypes: ['FEATURE', 'GOAL'],
        });
      }
    });

    it('passes a project-defined key through exactly as the project defines it', async () => {
      await provider.unifiedSearch(
        { query: 'pricing', workItemTypes: ['decision'], limit: 10, offset: 0 },
        dummyContext as any,
        request(),
      );

      expect(sentRequests()[0]!.common?.taskTypes).toEqual(['decision']);
    });

    it('rejects a work item type the project does not define, naming it', async () => {
      const result = (await provider.unifiedSearch(
        {
          query: 'x',
          workItemTypes: ['FEATURE', 'NOPE'],
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        request(),
      )) as any;

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('"NOPE"');
      expect(mockSearchService.search).not.toHaveBeenCalled();
    });

    it('sends status names exactly as given, for any searched type', async () => {
      await provider.unifiedSearch(
        {
          query: 'q',
          workItemTypes: ['FEATURE', 'STANDARD', 'decision'],
          status: ['DELIVERED', 'COMPLETED', 'Adopted', 'COMPLETED'],
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        request(),
      );

      const sent = sentRequests()[0]!;
      expect(sent.common?.statuses).toEqual([
        'DELIVERED',
        'COMPLETED',
        'Adopted',
      ]);
      expect(sent.common?.taskTypes).toEqual([
        'FEATURE',
        'STANDARD',
        'decision',
      ]);
    });

    it('rejects a status no searched type defines, listing the ones they do', async () => {
      const result = (await provider.unifiedSearch(
        {
          query: 'q',
          workItemTypes: ['FEATURE'],
          status: ['COMPLETED'],
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        request(),
      )) as any;

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('"COMPLETED"');
      expect(result.content[0].text).toContain('FEATURE: PLANNED, DELIVERED');
      expect(mockSearchService.search).not.toHaveBeenCalled();
    });

    it('sends design doc status, template and tags into the search request', async () => {
      await provider.unifiedSearch(
        {
          query: 'auth',
          designDoc: { status: 'IN_REVIEW', template: 'ADR', tags: ['auth'] },
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        request(),
      );

      const sent = sentRequests()[0]!;
      expect(sent.common).toMatchObject({
        types: ['DESIGN_DOC'],
        statuses: ['ADR_REVIEW', 'IN_REVIEW'],
      });
      expect(sent.embeddings?.filters).toEqual({
        tags: ['auth'],
        templates: ['ADR'],
      });
    });

    it('sends priority and initiative into the text search filters', async () => {
      await provider.unifiedSearch(
        {
          query: 'auth',
          workItemTypes: ['STANDARD'],
          priority: 'HIGH',
          initiativeId: OWNER_ID,
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        request(),
      );

      expect(sentRequests()[0]!.embeddings?.filters).toEqual({
        priority: 'HIGH',
        initiativeId: OWNER_ID,
      });
    });

    it.each([
      [{ workItemTypes: ['FEATURE'], designDoc: {} }],
      [{ status: ['COMPLETED'], designDoc: { status: 'READY' as const } }],
      [{ workItemTypes: ['FEATURE'], entityTypes: ['DESIGN_DOC' as const] }],
      [{ designDoc: {}, entityTypes: ['TASK' as const] }],
    ])(
      'rejects filters for different entity types in one call: %j',
      async (filters) => {
        const result = (await provider.unifiedSearch(
          { query: 'q', ...filters, limit: 10, offset: 0 },
          dummyContext as any,
          request(),
        )) as any;

        expect(result.isError).toBe(true);
        expect(mockSearchService.search).not.toHaveBeenCalled();
      },
    );

    it('returns full pages and reads hasMore from the extra text hit, never filtering afterwards', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValueOnce(
        makeSearchResponse(textHits(4)),
      );
      const full = (await provider.unifiedSearch(
        {
          query: 'q',
          workItemTypes: ['STANDARD'],
          priority: 'HIGH',
          limit: 3,
          offset: 0,
        },
        dummyContext as any,
        request(),
      )) as SearchResult;

      expect(sentRequests()[0]!.embeddings).toMatchObject({
        maxResults: 4,
        offset: 0,
      });
      expect(full.results.map((hit) => hit.id)).toEqual([
        'text-0',
        'text-1',
        'text-2',
      ]);
      expect(full.hasMore).toBe(true);

      (mockSearchService.search as jest.Mock).mockResolvedValueOnce(
        makeSearchResponse(textHits(3)),
      );
      const last = (await provider.unifiedSearch(
        {
          query: 'q',
          workItemTypes: ['STANDARD'],
          priority: 'HIGH',
          limit: 3,
          offset: 3,
        },
        dummyContext as any,
        request(),
      )) as SearchResult;

      expect(sentRequests()[1]!.embeddings).toMatchObject({
        maxResults: 4,
        offset: 3,
      });
      expect(last.total).toBe(3);
      expect(last.hasMore).toBe(false);
    });

    it('pages text hits and linked-only items so each appears exactly once', async () => {
      // A backend holding 4 text hits and 4 items reached only by links,
      // answering each request with the window it asks for.
      const allText = textHits(4);
      const allLinked = Array.from({ length: 4 }, (_, index) =>
        makeResult({
          entityId: `linked-${index}`,
          score: 0.5 - index / 100,
          sources: ['graph'],
        }),
      );
      (mockSearchService.search as jest.Mock).mockImplementation(
        async (_org, _project, searchRequest: UnifiedSearchRequest) => {
          const textStart = searchRequest.embeddings?.offset ?? 0;
          const textEnd =
            textStart + (searchRequest.embeddings?.maxResults ?? 0);
          const linkSize = searchRequest.graph?.size ?? 0;
          const linkStart = (searchRequest.graph?.page ?? 0) * linkSize;
          return makeSearchResponse([
            ...allText.slice(textStart, textEnd),
            ...allLinked.slice(linkStart, linkStart + linkSize),
          ]);
        },
      );

      const seen: string[] = [];
      let hasMore = true;
      for (let offset = 0; hasMore; offset += 3) {
        const page = (await provider.unifiedSearch(
          { query: 'q', workItemTypes: ['FEATURE'], limit: 3, offset },
          dummyContext as any,
          request(),
        )) as SearchResult;
        expect(page.results.length).toBeGreaterThan(0);
        seen.push(...page.results.map((hit) => hit.id));
        hasMore = page.hasMore;
      }

      expect(seen.sort()).toEqual(
        [...allText, ...allLinked].map((hit) => hit.entityId).sort(),
      );
    });

    it('rejects a page past the first results a linked search can rebuild', async () => {
      const result = (await provider.unifiedSearch(
        { query: 'q', workItemTypes: ['FEATURE'], limit: 10, offset: 90 },
        dummyContext as any,
        request(),
      )) as any;

      expect(result.isError).toBe(true);
      expect(mockSearchService.search).not.toHaveBeenCalled();
    });

    it('keys the cache by every new filter', async () => {
      const cache = new SearchCacheService();
      const keys = jest.spyOn(cache, 'generateKey');
      const cachedProvider = makeProvider(cache);
      const variants = [
        {},
        { workItemTypes: ['FEATURE'] },
        { workItemTypes: ['GOAL'] },
        { workItemTypes: ['FEATURE'], status: ['DELIVERED'] },
        { workItemTypes: ['FEATURE'], priority: 'HIGH' as const },
        { workItemTypes: ['FEATURE'], initiativeId: OWNER_ID },
        { designDoc: {} },
        { designDoc: { status: 'READY' as const } },
        { designDoc: { template: 'ADR' as const } },
        { designDoc: { tags: ['auth'] } },
      ];

      for (const variant of variants) {
        await cachedProvider.unifiedSearch(
          { query: 'same query', ...variant, limit: 10, offset: 0 },
          dummyContext as any,
          request(),
        );
      }

      const cacheKeys = keys.mock.results
        .map((result) => result.value as string)
        .filter(
          (key) =>
            key.includes('"tool":"unified_search"') && key.includes('"query"'),
        );
      expect(new Set(cacheKeys).size).toBe(variants.length);
      expect(mockSearchService.search).toHaveBeenCalledTimes(variants.length);
    });

    it('carries type-specific metadata and a receipt on typed results', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([
          makeResult({
            entityId: 'task-1',
            sources: ['embeddings'],
            embeddings: {
              metadata: {
                taskType: 'STANDARD',
                priority: 'HIGH',
                initiativeId: OWNER_ID,
              } as any,
            },
          }),
          makeResult({
            entityId: 'doc-1',
            entityType: 'DESIGN_DOC',
            status: 'READY',
            sources: ['embeddings'],
            embeddings: {
              metadata: { template: 'ADR', tags: ['auth'] } as any,
            },
          }),
        ]),
      );

      const result = (await provider.unifiedSearch(
        { query: 'auth', limit: 10, offset: 0 },
        dummyContext as any,
        request(),
      )) as any;

      const [task, doc] = result.results;
      expect(task).toMatchObject({
        taskType: 'STANDARD',
        metadata: {
          status: 'IN_PROGRESS',
          priority: 'HIGH',
          initiativeId: OWNER_ID,
        },
      });
      expect(doc.metadata).toMatchObject({ template: 'ADR', tags: ['auth'] });
      expect(doc.metadata).not.toHaveProperty('priority');
      expect(result.searchReceiptId).toBeDefined();
      expect(unifiedSearchResultOutput.safeParse(result).success).toBe(true);
    });

    it('returns an item reached only by following links when the link search can apply every filter', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([
          ...textHits(1),
          makeResult({
            entityId: 'linked-feature',
            score: 0.99,
            sources: ['graph'],
            content: undefined,
            graph: {
              node: { properties: { type: 'FEATURE', priority: 'LOW' } },
            },
          }),
        ]),
      );

      const result = (await provider.unifiedSearch(
        {
          query: 'q',
          workItemTypes: ['FEATURE'],
          status: ['DELIVERED'],
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        request(),
      )) as SearchResult;

      expect(sentRequests()[0]!).toMatchObject({
        intent: 'hybrid',
        excludeContentless: false,
      });
      expect(result.results.map((hit) => hit.id)).toEqual([
        'text-0',
        'linked-feature',
      ]);
      expect(result.results[1]).toMatchObject({
        taskType: 'FEATURE',
        snippet: 'Task under Auth initiative',
      });
    });

    it('never returns a linked-only item when a filter the link search cannot apply is set', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([
          ...textHits(1),
          makeResult({ entityId: 'linked', sources: ['graph'] }),
        ]),
      );

      const result = (await provider.unifiedSearch(
        {
          query: 'q',
          workItemTypes: ['FEATURE'],
          priority: 'HIGH',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        request(),
      )) as SearchResult;

      expect(sentRequests()[0]!.excludeContentless).toBe(true);
      expect(result.results.map((hit) => hit.id)).toEqual(['text-0']);
    });

    it('fills only the room text hits leave, so no text hit is pushed off a page', async () => {
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([
          ...textHits(3),
          makeResult({ entityId: 'linked', score: 2, sources: ['graph'] }),
        ]),
      );

      const result = (await provider.unifiedSearch(
        { query: 'q', workItemTypes: ['FEATURE'], limit: 2, offset: 0 },
        dummyContext as any,
        request(),
      )) as SearchResult;

      expect(result.results.map((hit) => hit.id)).toEqual(['text-0', 'text-1']);
      expect(result.hasMore).toBe(true);
    });

    it('keeps exact mode literal and text-only with work item types', async () => {
      await provider.unifiedSearch(
        {
          query: 'SearchToolsProvider',
          workItemTypes: ['STANDARD'],
          match: 'exact',
          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        request(),
      );

      const sent = sentRequests()[0]!;
      expect(sent).toMatchObject({
        intent: 'semantic',
        excludeContentless: true,
        common: { types: ['TASK'], taskTypes: ['STANDARD'] },
        embeddings: { queryMode: 'exact', similarityThreshold: 0 },
      });
      expect(sent.graph).toBeUndefined();
    });

    it('sends an unfiltered search without any type filter', async () => {
      await provider.unifiedSearch(
        { query: 'q', limit: 10, offset: 0 },
        dummyContext as any,
        request(),
      );

      const sent = sentRequests()[0]!;
      expect(sent.excludeContentless).toBe(true);
      expect(sent.common).toEqual({ types: ['TASK', 'DESIGN_DOC', 'MESSAGE'] });
      expect(sent.embeddings).toEqual({
        queryMode: 'default',
        maxResults: 11,
        offset: 0,
      });
    });
  });

  describe('parameter schemas', () => {
    it('validates unified_search parameters', () => {
      const valid = unifiedSearchParameters.safeParse({
        query: 'search term',
      });
      expect(valid.success).toBe(true);

      const invalid = unifiedSearchParameters.safeParse({
        query: '',
      });
      expect(invalid.success).toBe(false);
    });

    it('unified_search has no intent parameter', () => {
      const result = unifiedSearchParameters.parse({
        query: 'test',
      });
      expect(result).not.toHaveProperty('intent');
    });

    it('applies default values for limit and offset', () => {
      const result = unifiedSearchParameters.parse({
        query: 'test',
      });
      expect(result.limit).toBe(10);
      expect(result.offset).toBe(0);
    });

    it('rejects limit outside valid range', () => {
      const tooHigh = unifiedSearchParameters.safeParse({
        query: 'test',
        limit: 200,
      });
      expect(tooHigh.success).toBe(false);

      const tooLow = unifiedSearchParameters.safeParse({
        query: 'test',
        limit: 0,
      });
      expect(tooLow.success).toBe(false);
    });

    it('rejects malformed createdAfter / createdBefore date-time values', () => {
      const badAfter = unifiedSearchParameters.safeParse({
        query: 'test',
        createdAfter: 'not-a-date',
      });
      expect(badAfter.success).toBe(false);

      const badBefore = unifiedSearchParameters.safeParse({
        query: 'test',
        createdBefore: '2026-05-20',
      });
      expect(badBefore.success).toBe(false);
    });

    it('accepts valid ISO-8601 createdAfter / createdBefore values', () => {
      const valid = unifiedSearchParameters.safeParse({
        query: 'test',
        createdAfter: '2026-05-01T00:00:00Z',
        createdBefore: '2026-05-20T12:30:00Z',
      });
      expect(valid.success).toBe(true);
    });

    it('validates updatedAfter / updatedBefore as ISO-8601 date-time values', () => {
      expect(
        unifiedSearchParameters.safeParse({
          query: 'test',
          updatedAfter: '2026-06-01T00:00:00Z',
          updatedBefore: '2026-06-20T12:30:00Z',
        }).success,
      ).toBe(true);

      expect(
        unifiedSearchParameters.safeParse({
          query: 'test',
          updatedAfter: '2026-06-01',
        }).success,
      ).toBe(false);
    });
  });

  describe('output schema', () => {
    it('validates well-formed search results', () => {
      const result = searchResultOutput.safeParse({
        results: [
          {
            id: '123',
            type: 'task',
            title: 'Fix auth',
            snippet: 'Authentication token...',
            score: 0.95,
            metadata: { status: 'active' },
          },
        ],
        total: 1,
        hasMore: false,
      });
      expect(result.success).toBe(true);
    });

    it('rejects results missing required fields', () => {
      const result = searchResultOutput.safeParse({
        results: [{ id: '123' }],
        total: 1,
        hasMore: false,
      });
      expect(result.success).toBe(false);
    });
  });

  describe('search caching', () => {
    it('returns cached result on exact-match hit', async () => {
      const cachedResult: SearchResult = {
        results: [
          {
            id: 'cached-1',
            type: 'TASK',
            title: 'Cached',
            snippet: 'From cache',
            score: 0.9,
          },
        ],
        total: 1,
        hasMore: false,
      };
      (mockCacheService.get as jest.Mock).mockReturnValueOnce(cachedResult);

      const result = await provider.unifiedSearch(
        {
          query: 'auth',

          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      expect(result).toMatchObject({
        ...cachedResult,
        searchReceiptId: expect.any(String),
      });
      expect(mockSearchService.search).not.toHaveBeenCalled();
    });

    it('stores result in cache on miss', async () => {
      (mockCacheService.get as jest.Mock).mockReturnValueOnce(undefined);
      (mockSearchService.search as jest.Mock).mockResolvedValue(
        makeSearchResponse([makeResult()]),
      );

      await provider.unifiedSearch(
        {
          query: 'auth',

          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      expect(mockCacheService.set).toHaveBeenCalledWith(
        'mock-cache-key',
        expect.objectContaining({ results: expect.any(Array) }),
      );
    });

    it('does not cache errors', async () => {
      (mockCacheService.get as jest.Mock).mockReturnValueOnce(undefined);
      (mockSearchService.search as jest.Mock).mockRejectedValue(
        new Error('fail'),
      );

      await provider.unifiedSearch(
        {
          query: 'auth',

          limit: 10,
          offset: 0,
        },
        dummyContext as any,
        makeRequest({ orgId: ORG_ID, token: 'tok' }) as any,
      );

      expect(mockCacheService.set).not.toHaveBeenCalled();
    });
  });

  describe('dependency injection', () => {
    it('is constructed by Nest with the globally provided type registry', async () => {
      const moduleRef = await Test.createTestingModule({
        providers: [
          SearchToolsProvider,
          { provide: UnifiedSearchService, useValue: mockSearchService },
          { provide: SearchCacheService, useValue: mockCacheService },
          { provide: HelpService, useValue: mockHelpService },
          { provide: WorkItemTypeRegistryService, useValue: mockRegistry },
          { provide: ConfigService, useValue: new ConfigService() },
        ],
      }).compile();

      expect(moduleRef.get(SearchToolsProvider)).toBeInstanceOf(
        SearchToolsProvider,
      );
    });
  });
});
