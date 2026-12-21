import { ReadRestriction } from '@hey-hey/contracts/api/models';
import {
  ReadPolicyContext,
  readPolicyFor,
} from 'src/read-restriction/read-policy';
import {
  Logger,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CreateReportDto,
  UpdateReportDto,
  type ImplementReportPayload,
  PlanReportPayload,
  FileTouchServiceHistorySortBy,
  FileTouchServiceHistorySortOrder,
  ReportAudience,
  ReportEntityRelation,
  ReportRelatedEntityType,
  ReportSortBy,
  ReportSortOrder,
  ReportType,
  ReportUsageCacheAvailability,
  ReportUsageCoverage,
  type ReportUsageMeasurement,
} from '@hey-hey/contracts/api/models';
import {
  createMockDomainEventPublisher,
  createMockPrismaService,
} from 'src/utils/testUtils';
import { NodeType } from 'src/types/flow-internal.types';
import { OrganizationId, ProjectId } from 'src/types';
import { ReportService } from '../report.service';
import { projectReportPayload } from './project-report.fixture';
import {
  REVIEW_REPORT_V2,
  VALID_PAYLOAD_BY_TYPE,
} from './report-payload.fixtures';

const createMockEntityRegistryService = () => ({
  getEntitiesByIds: jest.fn().mockResolvedValue([]),
});

const validPlanPrimaryImplementation = {
  title: 'Primary implementation',
  content: 'Concrete implementation body.',
  rationale: 'Defines the delivered behavior.',
};

const validPlanStep = {
  stepId: 'step-1',
  title: 'Implement the change',
  description: 'Apply the approved implementation.',
  phase: 1,
  references: [],
};

describe('ReportService', () => {
  const usage = {
    schemaVersion: 1,
    runId: 'run',
    agentSessionId: 'session',
    turnId: 'turn',
    executionId: 'native-session',
    providerSessionId: 'native-session',
    provider: 'claude',
    model: 'model',
    effort: 'high',
    capturedAt: '2026-11-01T00:00:00.000Z',
    inputTokens: 33,
    freshInputTokens: 10,
    cacheReadInputTokens: 20,
    cacheCreationInputTokens: 3,
    outputTokens: 5,
    toolCalls: 2,
    coverage: ReportUsageCoverage.Complete,
    cacheAvailability: ReportUsageCacheAvailability.Reported,
    breakdown: [],
  } satisfies ReportUsageMeasurement;

  it('round-trips ordered walkthroughs through create, retrieval and update', async () => {
    const organizationId =
      '11111111-1111-4111-8111-111111111111' as OrganizationId;
    const payload = {
      reportType: 'CHANGE_WALKTHROUGH' as const,
      summary: 'Behavior first',
      targetRunId: '22222222-2222-4222-8222-222222222222',
      groups: [
        {
          title: 'Consequential policy',
          changes: [
            {
              title: 'Deny',
              context: 'Policy',
              walkthrough: [],
              behavioralConsequence: 'Denied by default',
            },
          ],
        },
        { title: 'Supporting changes', changes: [] },
      ],
    };
    const stored = {
      id: '33333333-3333-4333-8333-333333333333',
      organizationId,
      reportType: ReportType.ChangeWalkthrough,
      audience: ReportAudience.ProjectVisible,
      payload,
      usage,
      version: 1,
      schemaVersion: 1,
      sourceExecutionId: null,
      parentReportId: null,
      createdAt: new Date(),
      expiresAt: new Date('2026-11-15T00:00:00Z'),
      reportEntities: [],
      projectId: null,
    };
    let savedUsage: unknown = null;
    prisma.db.report.create.mockImplementation(async ({ data }) => {
      savedUsage = data.usage === Prisma.DbNull ? null : data.usage;
      return { ...stored, usage: savedUsage };
    });
    await service.create(organizationId, {
      reportType: ReportType.ChangeWalkthrough,
      audience: ReportAudience.ProjectVisible,
      payload,
      usage,
    });
    expect(prisma.db.report.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ payload, usage }),
      }),
    );
    prisma.db.report.findFirst.mockImplementation(async () => ({
      ...stored,
      usage: savedUsage,
    }));
    expect((await service.findOne(organizationId, stored.id)).payload).toEqual(
      payload,
    );
    expect((await service.findOne(organizationId, stored.id)).usage).toEqual(
      usage,
    );
    const updatedPayload = { ...payload, summary: 'Updated explanation' };
    prisma.db.report.update.mockImplementation(async ({ data }) => {
      if ('usage' in data) {
        savedUsage = data.usage;
      }
      return { ...stored, payload: updatedPayload, usage: savedUsage };
    });
    expect(
      (
        await service.update(organizationId, stored.id, {
          payload: updatedPayload,
        })
      ).payload,
    ).toEqual(updatedPayload);
    expect(prisma.db.report.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.not.objectContaining({ usage: expect.anything() }),
      }),
    );
    expect((await service.findOne(organizationId, stored.id)).usage).toEqual(
      usage,
    );
    prisma.db.report.create.mockResolvedValue({ ...stored, usage: null });
    await service.create(organizationId, {
      reportType: ReportType.ChangeWalkthrough,
      audience: ReportAudience.ProjectVisible,
      payload,
      usage: JSON.parse('{"schemaVersion":2}'),
    });
    expect(prisma.db.report.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ usage: Prisma.DbNull }),
      }),
    );
    prisma.db.report.findFirst.mockResolvedValue({
      ...stored,
      usage: { schemaVersion: 2 },
    });
    expect((await service.findOne(organizationId, stored.id)).usage).toBeNull();
    await expect(
      service.update(organizationId, stored.id, {
        payload: {
          reportType: 'CHANGE_WALKTHROUGH',
          summary: 'Missing target',
        } as any,
      }),
    ).rejects.toThrow(/CHANGE_WALKTHROUGH report .*"targetRunId"/);
    await expect(
      service.create(organizationId, {
        reportType: ReportType.ChangeWalkthrough,
        audience: ReportAudience.ProjectVisible,
        payload: { reportType: 'REVIEW', summary: 'Wrong variant' } as any,
      }),
    ).rejects.toThrow('must match the envelope reportType');
  });

  it.each([
    ['a version 2 Review result', REVIEW_REPORT_V2, 2],
    [
      'a historical Review result that omits the version',
      VALID_PAYLOAD_BY_TYPE.REVIEW,
      undefined,
    ],
  ])('saves and reads back %s', async (_name, payload, schemaVersion) => {
    const organizationId =
      '11111111-1111-4111-8111-111111111111' as OrganizationId;
    let row: Record<string, unknown> = {};
    prisma.db.report.create.mockImplementation(async ({ data }) => {
      row = {
        id: '33333333-3333-4333-8333-333333333333',
        organizationId,
        reportType: data.reportType,
        audience: data.audience,
        payload: data.payload,
        schemaVersion: data.schemaVersion,
        usage: null,
        version: 1,
        sourceExecutionId: null,
        parentReportId: null,
        createdAt: new Date(),
        expiresAt: new Date('2026-12-30T00:00:00Z'),
        reportEntities: [],
        projectId: null,
      };
      return row;
    });
    prisma.db.report.findFirst.mockImplementation(async () => row);

    await service.create(organizationId, {
      reportType: ReportType.Review,
      audience: ReportAudience.ProjectVisible,
      payload,
      ...(schemaVersion ? { schemaVersion } : {}),
    } as CreateReportDto);
    const read = await service.findOne(organizationId, String(row['id']));

    expect(read.schemaVersion).toBe(schemaVersion ?? 1);
    expect(read.payload).toEqual(payload);
  });

  let prisma: ReturnType<typeof createMockPrismaService>;
  let eventPublisher: ReturnType<typeof createMockDomainEventPublisher>;
  let entityRegistryService: ReturnType<typeof createMockEntityRegistryService>;
  let flowExecutionService: { findActiveByConversation: jest.Mock };
  let nodeExecutionService: { getNode: jest.Mock };
  let service: ReportService;

  it('omits empty optional evidence connections when publishing a stored PLAN', async () => {
    const organizationId =
      '11111111-1111-4111-8111-111111111111' as OrganizationId;
    const projectId = '22222222-2222-4222-8222-222222222222' as ProjectId;
    const payload: PlanReportPayload = {
      reportType: 'PLAN',
      summary: 'Repair event compatibility.',
      sessionTitle: 'Event compatibility',
      requiredServiceIds: ['33333333-3333-4333-8333-333333333333'],
      primaryImplementations: [validPlanPrimaryImplementation],
      executionPlan: [validPlanStep],
      discrepancies: [],
      clarificationQuestions: [],
    };
    const storedPayload: PlanReportPayload = {
      ...payload,
      primaryImplementations: [
        { ...validPlanPrimaryImplementation, connections: [] },
      ],
    };
    prisma.db.service.findMany.mockResolvedValue(
      Array.from(payload.requiredServiceIds, (id) => ({ id })),
    );
    prisma.db.report.create.mockResolvedValue({
      id: '44444444-4444-4444-8444-444444444444',
      organizationId,
      projectId,
      reportType: ReportType.Plan,
      audience: ReportAudience.ProjectVisible,
      payload: storedPayload,
      version: 1,
      schemaVersion: 1,
      sourceExecutionId: null,
      parentReportId: null,
      createdAt: new Date('2026-10-12T00:00:00Z'),
      expiresAt: new Date('2026-11-12T00:00:00Z'),
      reportEntities: [],
    });
    const dto: CreateReportDto = {
      projectId,
      reportType: ReportType.Plan,
      audience: ReportAudience.ProjectVisible,
      payload,
    };
    await service.create(organizationId, dto);
    expect(eventPublisher.publishInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        payload: expect.objectContaining({
          report: expect.objectContaining({
            payload: {
              ...payload,
              primaryImplementations: [validPlanPrimaryImplementation],
            },
          }),
        }),
      }),
    );
    expect(storedPayload.primaryImplementations[0]?.connections).toEqual([]);
  });

  beforeEach(() => {
    prisma = createMockPrismaService();
    eventPublisher = createMockDomainEventPublisher();
    entityRegistryService = createMockEntityRegistryService();
    flowExecutionService = {
      findActiveByConversation: jest.fn().mockResolvedValue(null),
    };
    nodeExecutionService = { getNode: jest.fn().mockReturnValue(undefined) };
    service = new ReportService(
      prisma as any,
      eventPublisher as any,
      entityRegistryService as any,
      flowExecutionService as any,
      nodeExecutionService as any,
    );
  });

  const syncSource = {
    entityType: 'feature' as const,
    entityId: 'feature-1',
    title: 'Reports',
  };

  const syncPayload = {
    reportType: 'FEATURE_SYNC' as const,
    summary: 'Reconcile the reviewed feature with delivered behavior.',
    discrepancies: [
      {
        sourceType: 'feature' as const,
        source: syncSource,
        description: 'The report creation boundary accepts malformed findings.',
      },
    ],
    reconciliationOptions: [
      {
        description: 'Validate reports before persistence.',
        discrepancyIndices: [0],
      },
    ],
  };

  it.each(['discrepancies', 'reconciliationOptions', 'summary', 'reportType'])(
    'rejects FEATURE_SYNC missing %s before persistence and logs the cause',
    async (field) => {
      const payload: Record<string, unknown> = { ...syncPayload };
      delete payload[field];
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        await expect(
          service.create(
            'org-1' as OrganizationId,
            {
              reportType: ReportType.FeatureSync,
              audience: ReportAudience.ProjectVisible,
              payload,
            } as unknown as CreateReportDto,
          ),
        ).rejects.toThrow(field);
        expect(prisma.db.report.create).not.toHaveBeenCalled();
        expect(eventPublisher.publishInTransaction).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            reportType: 'FEATURE_SYNC',
            issues: expect.arrayContaining([
              expect.objectContaining({
                keyword: 'required',
                missingProperty: field,
              }),
            ]),
          }),
        );
      } finally {
        warn.mockRestore();
      }
    },
  );

  it('rejects malformed nested FEATURE_SYNC fields', async () => {
    await expect(
      service.create(
        'org-1' as OrganizationId,
        {
          reportType: ReportType.FeatureSync,
          audience: ReportAudience.ProjectVisible,
          payload: {
            ...syncPayload,
            reconciliationOptions: [{ description: 'Repair' }],
          },
        } as unknown as CreateReportDto,
      ),
    ).rejects.toThrow('discrepancyIndices');
    expect(prisma.db.report.create).not.toHaveBeenCalled();
  });

  it.each([
    syncPayload,
    { ...syncPayload, discrepancies: [], reconciliationOptions: [] },
  ])('persists valid FEATURE_SYNC payloads unchanged', async (payload) => {
    prisma.db.report.create.mockImplementation(async ({ data }) => ({
      ...data,
      id: 'report-sync',
      version: 1,
      createdAt: new Date(),
      reportEntities: [],
    }));
    const result = await service.create('org-1' as OrganizationId, {
      reportType: ReportType.FeatureSync,
      audience: ReportAudience.ProjectVisible,
      payload,
    });
    expect(result.payload).toEqual(payload);
    expect(prisma.db.report.create).toHaveBeenCalled();
  });

  it.each([1, 2] as const)(
    'preserves valid decision version %s',
    async (schemaVersion) => {
      const dto: CreateReportDto =
        schemaVersion === 1
          ? {
              reportType: 'FEATURE_SYNC_DECISION',
              schemaVersion: 1,
              audience: ReportAudience.ProjectVisible,
              payload: { ...syncPayload, reportType: 'FEATURE_SYNC_DECISION' },
            }
          : {
              reportType: 'FEATURE_SYNC_DECISION',
              schemaVersion: 2,
              audience: ReportAudience.ProjectVisible,
              payload: {
                reportType: 'FEATURE_SYNC_DECISION',
                summary: syncPayload.summary,
                decisionGroups: [
                  {
                    id: 'repair',
                    affectedEntities: [syncSource],
                    title: 'Validate findings',
                    summary: 'Choose whether to repair the boundary.',
                    choices: [
                      {
                        id: 'fix',
                        label: 'Validate reports',
                        isNoChange: false,
                      },
                      {
                        id: 'keep',
                        label: 'Keep current behavior',
                        isNoChange: true,
                      },
                    ],
                  },
                ],
              },
            };
      prisma.db.report.create.mockImplementation(async ({ data }) => ({
        ...data,
        id: 'report-decision',
        version: 1,
        createdAt: new Date(),
        reportEntities: [],
      }));
      expect(
        (await service.create('org-1' as OrganizationId, dto)).payload,
      ).toEqual(dto.payload);
    },
  );

  it.each([1, 2] as const)(
    'rejects malformed decision version %s before persistence',
    async (schemaVersion) => {
      await expect(
        service.create(
          'org-1' as OrganizationId,
          {
            reportType: 'FEATURE_SYNC_DECISION',
            schemaVersion,
            audience: ReportAudience.ProjectVisible,
            payload: {
              reportType: 'FEATURE_SYNC_DECISION',
              summary: 'Malformed decision',
            },
          } as unknown as CreateReportDto,
        ),
      ).rejects.toThrow(
        schemaVersion === 1 ? 'discrepancies' : 'decisionGroups',
      );
      expect(prisma.db.report.create).not.toHaveBeenCalled();
    },
  );

  it('rejects invalid findings through transactional creation too', async () => {
    const tx = { report: { create: jest.fn() } };
    await expect(
      service.createWithIdInTransaction(
        tx as unknown as Prisma.TransactionClient,
        'org-1' as OrganizationId,
        'report-sync',
        {
          reportType: ReportType.FeatureSync,
          audience: ReportAudience.ProjectVisible,
          payload: { ...syncPayload, discrepancies: null },
        } as unknown as CreateReportDto,
      ),
    ).rejects.toThrow('must be array');
    expect(tx.report.create).not.toHaveBeenCalled();
    expect(eventPublisher.publishInTransaction).not.toHaveBeenCalled();
  });

  it('rejects unsupported decision schema versions before persistence', async () => {
    await expect(
      service.create(
        'org-1' as OrganizationId,
        {
          reportType: 'FEATURE_SYNC_DECISION',
          schemaVersion: 3,
          audience: ReportAudience.ProjectVisible,
          payload: { ...syncPayload, reportType: 'FEATURE_SYNC_DECISION' },
        } as unknown as CreateReportDto,
      ),
    ).rejects.toMatchObject({
      failure: {
        issues: [
          expect.objectContaining({
            path: '/schemaVersion',
            allowedValues: [1, 2],
          }),
        ],
      },
    });
    expect(prisma.db.report.create).not.toHaveBeenCalled();
  });

  it('returns a stable code, report type, version and field details to the caller', async () => {
    const rejected = await service
      .create(
        'org-1' as OrganizationId,
        {
          reportType: ReportType.Snapshot,
          audience: ReportAudience.ProjectVisible,
          payload: { reportType: 'SNAPSHOT' },
        } as unknown as CreateReportDto,
      )
      .catch((error: unknown) => error);

    expect((rejected as BadRequestException).getResponse()).toMatchObject({
      code: 'REPORT_PAYLOAD_INVALID',
      data: {
        reportType: 'SNAPSHOT',
        schemaVersion: 1,
        issues: [
          expect.objectContaining({
            path: '/summary',
            missingProperty: 'summary',
          }),
        ],
      },
    });
    expect(prisma.db.report.create).not.toHaveBeenCalled();
  });

  describe('inline visuals', () => {
    const visual = {
      reportType: 'INLINE_VISUAL',
      fidelity: 'accurate',
      html: '<svg><circle r="4" /></svg>',
      css: '',
    };

    const captureWrite = (method: 'create' | 'update') => {
      const write = jest.fn().mockRejectedValue(new Error('captured'));
      prisma.db.$transaction.mockImplementation(async (run: any) =>
        run({ report: { [method]: write } }),
      );
      return write;
    };

    it.each(['PROJECT_VISIBLE', 'ORGANIZATION_VISIBLE', 'WORKFLOW_ONLY'])(
      'is never stored as project knowledge, even when asked (%s)',
      async (audience) => {
        const write = captureWrite('create');

        await expect(
          service.create(
            'org-1' as OrganizationId,
            {
              reportType: 'INLINE_VISUAL',
              audience,
              payload: visual,
              ragEnabled: true,
            } as unknown as CreateReportDto,
          ),
        ).rejects.toThrow('captured');

        expect(write.mock.calls[0][0].data.ragEnabled).toBe(false);
      },
    );

    it('stays excluded when an update asks for reuse', async () => {
      prisma.db.report.findFirst.mockResolvedValue({
        id: 'report-1',
        payload: visual,
        reportType: 'INLINE_VISUAL',
        schemaVersion: 1,
      });
      const write = captureWrite('update');

      await expect(
        service.update('org-1' as OrganizationId, 'report-1', {
          ragEnabled: true,
        } as UpdateReportDto),
      ).rejects.toThrow('captured');

      expect(write.mock.calls[0][0].data.ragEnabled).toBe(false);
    });

    it.each([
      ['fidelity', { ...visual, fidelity: 'photo' }],
      ['html', { ...visual, html: '' }],
      ['css', { ...visual, css: undefined }],
    ])(
      'rejects an invalid %s before saving and names it',
      async (field, payload) => {
        await expect(
          service.create(
            'org-1' as OrganizationId,
            {
              reportType: 'INLINE_VISUAL',
              audience: 'PROJECT_VISIBLE',
              payload,
            } as unknown as CreateReportDto,
          ),
        ).rejects.toThrow(field);
        expect(prisma.db.$transaction).not.toHaveBeenCalled();
      },
    );
  });

  describe('payload-changing updates', () => {
    const stored = (overrides: Record<string, unknown> = {}) => ({
      id: 'report-1',
      payload: { reportType: 'SNAPSHOT', summary: 'stored' },
      reportType: 'SNAPSHOT',
      schemaVersion: 1,
      ...overrides,
    });

    it('rejects a schema-invalid replacement payload before the transaction', async () => {
      prisma.db.report.findFirst.mockResolvedValue(stored());

      await expect(
        service.update('org-1' as OrganizationId, 'report-1', {
          payload: { reportType: 'SNAPSHOT' },
        } as unknown as UpdateReportDto),
      ).rejects.toMatchObject({
        failure: { reportType: 'SNAPSHOT', schemaVersion: 1 },
      });
      expect(prisma.db.$transaction).not.toHaveBeenCalled();
    });

    it('rejects a replacement payload that names another report type', async () => {
      prisma.db.report.findFirst.mockResolvedValue(stored());

      await expect(
        service.update('org-1' as OrganizationId, 'report-1', {
          payload: { reportType: 'COMMIT', summary: 'x', files: [] },
        } as unknown as UpdateReportDto),
      ).rejects.toMatchObject({
        failure: {
          issues: [expect.objectContaining({ keyword: 'reportTypeMismatch' })],
        },
      });
      expect(prisma.db.$transaction).not.toHaveBeenCalled();
    });

    it('validates a version change against the stored payload', async () => {
      prisma.db.report.findFirst.mockResolvedValue(
        stored({
          reportType: 'FEATURE_SYNC_DECISION',
          payload: { ...syncPayload, reportType: 'FEATURE_SYNC_DECISION' },
        }),
      );

      await expect(
        service.update('org-1' as OrganizationId, 'report-1', {
          schemaVersion: 2,
        } as UpdateReportDto),
      ).rejects.toMatchObject({
        failure: {
          schemaVersion: 2,
          issues: expect.arrayContaining([
            expect.objectContaining({ missingProperty: 'decisionGroups' }),
          ]),
        },
      });
      expect(prisma.db.$transaction).not.toHaveBeenCalled();
    });

    it('validates a replacement payload against the stored schema version', async () => {
      prisma.db.report.findFirst.mockResolvedValue(
        stored({
          reportType: 'FEATURE_SYNC_DECISION',
          schemaVersion: 2,
          payload: { reportType: 'FEATURE_SYNC_DECISION', summary: 'stored' },
        }),
      );

      await expect(
        service.update('org-1' as OrganizationId, 'report-1', {
          payload: { ...syncPayload, reportType: 'FEATURE_SYNC_DECISION' },
        } as unknown as UpdateReportDto),
      ).rejects.toMatchObject({ failure: { schemaVersion: 2 } });
      expect(prisma.db.$transaction).not.toHaveBeenCalled();
    });

    it('does not re-validate stored content for metadata-only updates', async () => {
      prisma.db.report.findFirst.mockResolvedValue(
        stored({ payload: { malformed: true } }),
      );
      prisma.db.$transaction.mockRejectedValue(new Error('reached write'));

      await expect(
        service.update('org-1' as OrganizationId, 'report-1', {
          ragEnabled: false,
        } as UpdateReportDto),
      ).rejects.toThrow('reached write');
    });
  });

  it('pages project changes with all filters and resolves commit provenance on returned records', async () => {
    const report = buildImplementReport({
      id: 'change-1',
      createdAt: new Date('2026-11-13T12:00:00Z'),
      expiresAt: null,
      reportEntities: [],
    });
    prisma.db.$queryRaw
      .mockResolvedValueOnce([{ id: 'change-1' }, { id: 'next-page' }])
      .mockResolvedValueOnce([
        {
          reportId: 'commit-1',
          service: 'service-a',
          hash: 'abc123',
          branch: 'main',
          implementReportId: 'change-1',
        },
      ]);
    prisma.db.report.findMany.mockResolvedValue([report]);
    const page = await service.listProjectChanges(
      'org-1' as OrganizationId,
      'project-1',
      {
        agentSessionId: 'session-1',
        serviceId: 'service-a',
        taskId: 'task-1',
        featureId: 'feature-1',
        committed: true,
        limit: 1,
        offset: 2,
      },
    );
    expect(page.hasMore).toBe(true);
    expect(page.records).toMatchObject([
      {
        report: { id: 'change-1', reportType: 'IMPLEMENT' },
        commits: [{ hash: 'abc123' }],
      },
    ]);
    const query = prisma.db.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(query.values).toEqual(
      expect.arrayContaining([
        'org-1',
        'project-1',
        'session-1',
        'service-a',
        'task-1',
        'feature-1',
        2,
      ]),
    );
    expect(query.sql).toContain('WITH RECURSIVE subtree');
    expect(query.sql).toContain(
      'ORDER BY reports.created_at DESC, reports.id DESC',
    );
    expect(prisma.db.report.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org-1',
          projectId: 'project-1',
          id: { in: ['change-1'] },
        }),
      }),
    );
  });

  it('filters project changes by an opaque place key, binding it as a value', async () => {
    prisma.db.$queryRaw.mockResolvedValueOnce([]);
    prisma.db.report.findMany.mockResolvedValue([]);

    await service.listProjectChanges('org-1' as OrganizationId, 'project-1', {
      placeKey: '["WORKTREE","feature/x","/w"]',
      limit: 10,
      offset: 0,
    });

    const query = prisma.db.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(query.values).toContain('["WORKTREE","feature/x","/w"]');
    expect(query.sql).toContain('jsonb_array_elements');
  });

  it('says which places the filter matched on a record with edits on two branches', async () => {
    const branchA = '["MAIN_FOLDER", "branch-a", null]';
    const report = buildImplementReport({
      id: 'change-1',
      createdAt: new Date('2026-11-13T12:00:00Z'),
      expiresAt: null,
      reportEntities: [],
      payload: {
        reportType: 'IMPLEMENT',
        summary: 'Edits on two branches',
        filesChanged: ['a.ts', 'b.ts'],
        edits: ['branch-a', 'branch-b'].map((branch, index) => ({
          path: index === 0 ? 'a.ts' : 'b.ts',
          place: { kind: 'MAIN_FOLDER', branch },
        })),
      },
    });
    prisma.db.$queryRaw
      .mockResolvedValueOnce([{ id: 'change-1', matchedPlaceKeys: [branchA] }])
      .mockResolvedValueOnce([]);
    prisma.db.report.findMany.mockResolvedValue([report]);

    const page = await service.listProjectChanges(
      'org-1' as OrganizationId,
      'project-1',
      { placeKey: branchA, limit: 10, offset: 0 },
    );

    expect(page.records[0]?.matchedPlaceKeys).toEqual([branchA]);
    expect(page.records[0]?.report.payload).toEqual(report.payload);
    const query = prisma.db.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(query.sql).toContain('AS "matchedPlaceKeys"');
  });

  it('matches only the not-recorded key when filtered to not recorded', async () => {
    const report = buildImplementReport({
      id: 'change-1',
      createdAt: new Date('2026-11-13T12:00:00Z'),
      expiresAt: null,
      reportEntities: [],
    });
    prisma.db.$queryRaw
      .mockResolvedValueOnce([
        { id: 'change-1', matchedPlaceKeys: ['NOT_RECORDED'] },
      ])
      .mockResolvedValueOnce([]);
    prisma.db.report.findMany.mockResolvedValue([report]);

    const page = await service.listProjectChanges(
      'org-1' as OrganizationId,
      'project-1',
      { placeKey: 'NOT_RECORDED', limit: 10, offset: 0 },
    );

    expect(page.records[0]?.matchedPlaceKeys).toEqual(['NOT_RECORDED']);
    const query = prisma.db.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(query.values).toContain('NOT_RECORDED');
  });

  it('omits matched places when no place filter is set', async () => {
    const report = buildImplementReport({
      id: 'change-1',
      createdAt: new Date('2026-11-13T12:00:00Z'),
      expiresAt: null,
      reportEntities: [],
    });
    prisma.db.$queryRaw
      .mockResolvedValueOnce([{ id: 'change-1' }])
      .mockResolvedValueOnce([]);
    prisma.db.report.findMany.mockResolvedValue([report]);

    const page = await service.listProjectChanges(
      'org-1' as OrganizationId,
      'project-1',
      { limit: 10, offset: 0 },
    );

    expect(page.records[0]).not.toHaveProperty('matchedPlaceKeys');
    const query = prisma.db.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(query.sql).not.toContain('matchedPlaceKeys');
  });

  it('lists distinct places with record counts and a not-recorded entry', async () => {
    prisma.db.$queryRaw
      .mockResolvedValueOnce([
        {
          key: '["MAIN_FOLDER","main",null]',
          kind: 'MAIN_FOLDER',
          branch: 'main',
          worktreePath: null,
          recordCount: 3n,
        },
        {
          key: '["WORKTREE",null,"/w/change-place"]',
          kind: 'WORKTREE',
          branch: null,
          worktreePath: '/w/change-place',
          recordCount: 1n,
        },
      ])
      .mockResolvedValueOnce([{ recordCount: 2n }]);

    const result = await service.listProjectChangePlaces(
      'org-1' as OrganizationId,
      'project-1',
      { serviceId: 'service-a' },
    );

    expect(result.places).toEqual([
      {
        key: '["MAIN_FOLDER","main",null]',
        kind: 'MAIN_FOLDER',
        branch: 'main',
        recordCount: 3,
      },
      {
        key: '["WORKTREE",null,"/w/change-place"]',
        kind: 'WORKTREE',
        branch: null,
        worktreePath: '/w/change-place',
        recordCount: 1,
      },
      { key: 'NOT_RECORDED', notRecorded: true, recordCount: 2 },
    ]);
    const query = prisma.db.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(query.values).toContain('service-a');
  });

  const buildImplementReport = (overrides: Partial<any> = {}) => ({
    id: 'report-implement-1',
    organizationId: 'org-1',
    projectId: 'project-1',
    reportType: ReportType.Implement,
    audience: ReportAudience.WorkflowOnly,
    title: 'Implement',
    payload: {
      reportType: 'IMPLEMENT',
      summary: 'Implemented the change.',
      filesChanged: [
        ' src/services/reports/report.service.ts ',
        './src/services/reports/report.service.ts',
        `${process.cwd()}/src/controllers/report.controller.ts`,
      ],
    },
    version: 1,
    schemaVersion: 1,
    sourceExecutionId: 'agent-session-1',
    parentReportId: null,
    createdAt: new Date('2026-07-09T00:00:00.000Z').toISOString(),
    expiresAt: new Date('2026-08-09T00:00:00.000Z').toISOString(),
    entities: [
      {
        entityType: ReportRelatedEntityType.Task,
        entityId: 'task-1',
        relation: ReportEntityRelation.Primary,
        createdAt: new Date('2026-07-09T00:00:00.000Z').toISOString(),
      },
      {
        entityType: ReportRelatedEntityType.Service,
        entityId: 'service-1',
        relation: ReportEntityRelation.Context,
        createdAt: new Date('2026-07-09T00:00:00.000Z').toISOString(),
      },
      {
        entityType: ReportRelatedEntityType.AgentSession,
        entityId: 'agent-session-1',
        relation: ReportEntityRelation.Context,
        createdAt: new Date('2026-07-09T00:00:00.000Z').toISOString(),
      },
    ],
    ...overrides,
  });

  const buildFileTouchRow = (overrides: Partial<any> = {}) => ({
    id: 'touch-1',
    organizationId: 'org-1',
    projectId: 'project-1',
    serviceId: 'service-1',
    featureId: 'feature-1',
    attachedEntityType: 'TASK',
    attachedEntityId: 'task-1',
    reportId: 'report-1',
    agentSessionId: 'agent-session-1',
    normalizedPath: 'src/index.ts',
    createdAt: new Date('2026-07-09T00:00:00.000Z'),
    ...overrides,
  });

  it.each([
    [ReportType.CodingResearch, 'Coding Research'],
    [ReportType.Snapshot, 'Snapshot'],
    [ReportType.Review, 'Review'],
  ])('maps report type %s to title %s', (type, expectedTitle) => {
    expect(service.getReportTitle(type)).toBe(expectedTitle);
  });

  it.each(['entities', 'linkedEntities'])(
    'rejects removed PLAN entity identities in %s before Prisma persistence',
    async (field) => {
      const dto = JSON.parse(
        JSON.stringify({
          projectId: 'project-1',
          reportType: ReportType.Snapshot,
          audience: ReportAudience.ProjectVisible,
          payload: { reportType: 'SNAPSHOT', summary: 'Plan work-item report' },
          [field]: [
            { entityType: 'PLAN', entityId: 'plan-1', relation: 'PRIMARY' },
          ],
        }),
      );
      await expect(service.create('org-1' as any, dto)).rejects.toThrow(
        'Unsupported report entityType: PLAN',
      );
      expect(prisma.db.report.create).not.toHaveBeenCalled();
    },
  );

  it('rejects a PLAN payload with an unknown execution step field before persistence', async () => {
    const dto = {
      projectId: 'project-1',
      reportType: ReportType.Plan,
      audience: ReportAudience.ProjectVisible,
      payload: {
        reportType: 'PLAN',
        summary: 'Revise the implementation plan.',
        sessionTitle: 'Plan revision',
        requiredServiceIds: ['service-launch'],
        primaryImplementations: [validPlanPrimaryImplementation],
        executionPlan: [
          validPlanStep,
          { ...validPlanStep, stepId: 'step-2', step: null },
        ],
        discrepancies: [],
        clarificationQuestions: [],
      },
    } as unknown as CreateReportDto;

    await expect(service.create('org-1' as any, dto)).rejects.toThrow(
      '/executionPlan/1/step: is not an allowed property',
    );
    expect(prisma.db.service.findMany).not.toHaveBeenCalled();
    expect(prisma.db.report.create).not.toHaveBeenCalled();
  });

  it.each([
    'standalone-repository-file',
    '6d80be06-f141-4bbf-9d33-53fdd26ea0c7',
  ])(
    'rejects unavailable PLAN required Service %s before persistence',
    async (requiredServiceId) => {
      prisma.db.service.findMany.mockResolvedValue([]);
      const dto = {
        projectId: 'project-1',
        reportType: ReportType.Plan,
        audience: ReportAudience.ProjectVisible,
        payload: {
          reportType: 'PLAN',
          summary: 'Revise the implementation plan.',
          sessionTitle: 'Plan revision',
          requiredServiceIds: [requiredServiceId],
          primaryImplementations: [validPlanPrimaryImplementation],
          executionPlan: [validPlanStep],
          discrepancies: [],
          clarificationQuestions: [],
        },
      } as unknown as CreateReportDto;

      await expect(service.create('org-1' as any, dto)).rejects.toThrow(
        `Unavailable Service IDs: ${requiredServiceId}`,
      );
      expect(prisma.db.service.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: [requiredServiceId] },
          organizationId: 'org-1',
          projectId: 'project-1',
          status: { not: 'ARCHIVED' },
          archivedAt: null,
        },
        select: { id: true },
      });
      expect(prisma.db.report.create).not.toHaveBeenCalled();
    },
  );

  it('accepts additional project Services in a PLAN declaration without granting authority', async () => {
    const requiredServiceIds = ['service-launch', 'service-additional'];
    prisma.db.service.findMany.mockResolvedValue(
      requiredServiceIds.map((id) => ({ id })),
    );
    const createdAt = new Date('2026-09-22T19:46:00-07:00');
    prisma.db.report.create.mockResolvedValue({
      id: 'report-plan-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: ReportType.Plan,
      audience: ReportAudience.ProjectVisible,
      payload: {
        reportType: 'PLAN',
        summary: 'Revise the implementation plan.',
        sessionTitle: 'Plan revision',
        requiredServiceIds,
        primaryImplementations: [],
        executionPlan: [],
        discrepancies: [],
        clarificationQuestions: [],
      },
      version: 1,
      schemaVersion: 1,
      sourceExecutionId: null,
      parentReportId: null,
      createdAt,
      expiresAt: new Date('2026-10-22T19:46:00-07:00'),
      reportEntities: [],
    });
    const dto = {
      projectId: 'project-1',
      reportType: ReportType.Plan,
      audience: ReportAudience.ProjectVisible,
      payload: {
        reportType: 'PLAN',
        summary: 'Revise the implementation plan.',
        sessionTitle: 'Plan revision',
        requiredServiceIds,
        primaryImplementations: [validPlanPrimaryImplementation],
        executionPlan: [validPlanStep],
        discrepancies: [],
        clarificationQuestions: [],
      },
    } as unknown as CreateReportDto;

    await expect(service.create('org-1' as any, dto)).resolves.toEqual(
      expect.objectContaining({ id: 'report-plan-1' }),
    );
    expect(prisma.db.report.create).toHaveBeenCalledTimes(1);
  });

  it('reuses a COMMIT report after a lost response without publishing it twice', async () => {
    const payload = {
      reportType: 'COMMIT' as const,
      summary: 'Committed canonical changes',
      files: ['a.ts'],
      hashes: [{ service: 'service-1', hash: 'abc1234', branch: 'main' }],
    };
    const stored = {
      id: 'commit-report',
      organizationId: 'org-1',
      projectId: 'project-1',
      sourceExecutionId: 'run-1',
      reportType: 'COMMIT',
      audience: 'PROJECT_VISIBLE',
      payload,
      version: 1,
      schemaVersion: 1,
      ragEnabled: true,
      parentReportId: null,
      usage: null,
      expiresAt: null,
      createdAt: new Date(),
      reportEntities: [],
    };
    prisma.db.report.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(stored);
    prisma.db.report.create.mockResolvedValue(stored);
    prisma.db.reportEntity.findMany.mockResolvedValue([]);
    const dto = {
      reportType: ReportType.Commit,
      audience: ReportAudience.ProjectVisible,
      projectId: 'project-1',
      sourceExecutionId: 'run-1',
      payload,
    } satisfies CreateReportDto;
    const first = await service.create('org-1' as OrganizationId, dto);
    const retry = await service.create('org-1' as OrganizationId, dto);
    expect(retry.id).toBe(first.id);
    expect(prisma.db.report.create).toHaveBeenCalledTimes(1);
    expect(prisma.db.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('creates a report with entities and returns mapped dto', async () => {
    const createdAt = new Date('2026-02-16T22:30:00.000Z');
    const expiresAt = new Date('2026-03-18T22:30:00.000Z');
    (prisma.db.report.create as jest.Mock).mockResolvedValue({
      id: 'report-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'CODING_RESEARCH',
      audience: 'WORKFLOW_ONLY',
      payload: {
        summary: 'ok',
        __reportEnvelope: { agent: 'provider-session-1' },
      },
      version: 1,
      schemaVersion: 1,
      sourceExecutionId: 'exec-1',
      ragEnabled: true,
      createdAt,
      expiresAt,
      reportEntities: [
        {
          id: 'entity-1',
          reportId: 'report-1',
          entityType: 'TASK',
          entityId: 'task-1',
          relation: 'PRIMARY',
          createdAt,
        },
      ],
    });

    const result = await service.create('org-1' as any, {
      projectId: 'project-1',
      reportType: ReportType.CodingResearch,
      audience: ReportAudience.WorkflowOnly,
      payload: {
        reportType: 'CODING_RESEARCH',
        format: 'SELF_RESEARCH',
        summary: 'ok',
        analysis: 'analysis',
        frame: {},
        provenance: { discoveryCalls: [], edgesTraversed: [] },
        updates: [],
        uncertainties: [],
      },
      agent: ' provider-session-1 ',
      sourceExecutionId: 'exec-1',
      entities: [
        {
          entityType: ReportRelatedEntityType.Task,
          entityId: 'task-1',
          relation: ReportEntityRelation.Primary,
        },
      ],
    });

    expect(prisma.db.report.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: 'org-1',
          projectId: 'project-1',
          reportType: 'CODING_RESEARCH',
          audience: 'WORKFLOW_ONLY',
          payload: expect.objectContaining({
            __reportEnvelope: { agent: 'provider-session-1' },
          }),
          sourceExecutionId: 'exec-1',
        }),
      }),
    );
    expect(eventPublisher.publishInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: 'report.created',
        aggregateId: 'report-1',
        payload: expect.objectContaining({
          payloadType: 'report.created',
          organizationId: 'org-1',
          projectId: 'project-1',
          report: expect.objectContaining({
            id: 'report-1',
            agent: 'provider-session-1',
            payload: { summary: 'ok' },
          }),
        }),
      }),
    );
    expect(result).toEqual({
      id: 'report-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: ReportType.CodingResearch,
      audience: ReportAudience.WorkflowOnly,
      title: 'Coding Research',
      payload: { summary: 'ok' },
      version: 1,
      schemaVersion: 1,
      agent: 'provider-session-1',
      sourceExecutionId: 'exec-1',
      parentReportId: null,
      ragEnabled: true,
      createdAt: createdAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      entities: [
        {
          entityType: ReportRelatedEntityType.Task,
          entityId: 'task-1',
          relation: ReportEntityRelation.Primary,
          createdAt: createdAt.toISOString(),
        },
      ],
      reportGuidance: { actions: [] },
    });
  });

  it('round-trips a written research report through create and retrieval unchanged', async () => {
    const createdAt = new Date('2026-11-03T00:00:00.000Z');
    const expiresAt = new Date('2026-12-03T00:00:00.000Z');
    const payload = {
      reportType: 'CODING_RESEARCH',
      format: 'SUBAGENT_PARENT',
      summary: 'The parent-authored findings reach the next handler.',
      analysis:
        'Parent synthesis.\n\n## Uncertainties\n\n- **conflict · medium** — Sources disagree. — References: none',
    } as const;
    const persistedReport = {
      id: 'written-research-report',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'CODING_RESEARCH',
      audience: 'PROJECT_VISIBLE',
      payload,
      version: 1,
      schemaVersion: 1,
      sourceExecutionId: null,
      parentReportId: null,
      createdAt,
      expiresAt,
      reportEntities: [],
    };
    prisma.db.report.create.mockResolvedValue(persistedReport);
    prisma.db.report.findFirst.mockResolvedValue(persistedReport);

    const created = await service.create('org-1' as any, {
      projectId: 'project-1',
      reportType: ReportType.CodingResearch,
      audience: ReportAudience.ProjectVisible,
      payload,
    });
    const fetched = await service.findOne('org-1' as any, created.id);

    expect(prisma.db.report.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ payload }),
      }),
    );
    expect(created.payload).toEqual(payload);
    expect(fetched.payload).toEqual(payload);
  });

  it('stores and returns IMPLEMENT edits unchanged', async () => {
    const payload = {
      reportType: 'IMPLEMENT',
      summary: 'Recorded the turn edits for the next phase.',
      filesChanged: ['src/a.ts'],
      edits: [
        {
          path: 'src/a.ts',
          occurredAt: '2026-11-09T00:00:00.000Z',
          turnId: 'turn-1',
          beforeObjectId: 'a'.repeat(40),
          afterObjectId: 'b'.repeat(40),
          beforeRanges: [{ startLine: 2, endLine: 2 }],
          afterRanges: [{ startLine: 2, endLine: 3 }],
          approximate: false,
          place: {
            kind: 'WORKTREE',
            branch: 'feature/change-place',
            worktreePath: '/work/change-place',
          },
          versionsRecorded: true,
        },
      ],
      decisions: [
        {
          topic: 'Storage',
          choice: 'Git objects',
          location: { file: 'src/a.ts', startLine: 2 },
        },
      ],
    } satisfies ImplementReportPayload;
    const persistedReport = {
      id: 'implement-edits-report',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'IMPLEMENT',
      audience: 'PROJECT_VISIBLE',
      payload,
      version: 1,
      schemaVersion: 1,
      sourceExecutionId: null,
      parentReportId: null,
      createdAt: new Date('2026-11-09T00:00:00.000Z'),
      expiresAt: new Date('2026-12-09T00:00:00.000Z'),
      reportEntities: [],
    };
    prisma.db.report.create.mockResolvedValue(persistedReport);
    prisma.db.report.findFirst.mockResolvedValue(persistedReport);

    const created = await service.create('org-1' as any, {
      projectId: 'project-1',
      reportType: ReportType.Implement,
      audience: ReportAudience.ProjectVisible,
      payload,
    });
    const fetched = await service.findOne('org-1' as any, created.id);

    expect(prisma.db.report.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ payload }) }),
    );
    expect(created.payload).toEqual(payload);
    expect(fetched.payload).toEqual(payload);
  });

  it('indexes one file-touch row per normalized IMPLEMENT report path idempotently', async () => {
    prisma.db.task.findFirst
      .mockResolvedValueOnce({
        id: 'task-1',
        type: 'STANDARD',
        parentTaskId: 'task-parent-1',
      })
      .mockResolvedValueOnce({
        id: 'task-parent-1',
        type: 'STANDARD',
        parentTaskId: 'feature-1',
      })
      .mockResolvedValueOnce({
        id: 'feature-1',
        type: 'FEATURE',
        parentTaskId: null,
      });
    prisma.db.fileTouchIndex.updateMany.mockResolvedValue({ count: 0 });
    prisma.db.fileTouchIndex.createMany.mockResolvedValue({ count: 2 });

    const result = await service.handleReportCreatedFileTouchIndex({
      payload: { report: buildImplementReport() },
    } as any);

    expect(result).toEqual({
      reportId: 'report-implement-1',
      status: 'indexed',
      indexedCount: 2,
    });
    expect(prisma.db.fileTouchIndex.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          organizationId: 'org-1',
          projectId: 'project-1',
          serviceId: 'service-1',
          featureId: 'feature-1',
          attachedEntityType: 'TASK',
          attachedEntityId: 'task-1',
          reportId: 'report-implement-1',
          agentSessionId: 'agent-session-1',
          normalizedPath: 'src/services/reports/report.service.ts',
        }),
        expect.objectContaining({
          normalizedPath: 'src/controllers/report.controller.ts',
        }),
      ],
      skipDuplicates: true,
    });
    expect(prisma.db.fileTouchIndex.updateMany).toHaveBeenCalledWith({
      where: {
        reportId: 'report-implement-1',
        normalizedPath: {
          in: [
            'src/services/reports/report.service.ts',
            'src/controllers/report.controller.ts',
          ],
        },
        featureId: null,
      },
      data: { featureId: 'feature-1' },
    });
    expect(prisma.db.task.findFirst).toHaveBeenCalledTimes(3);
  });

  it('ignores non-IMPLEMENT reports for file-touch indexing', async () => {
    const result = await service.handleReportCreatedFileTouchIndex({
      payload: {
        report: buildImplementReport({
          reportType: ReportType.Plan,
          payload: { reportType: 'PLAN', summary: 'Plan report.' },
        }),
      },
    } as any);

    expect(result).toEqual({
      reportId: 'report-implement-1',
      status: 'skipped',
      indexedCount: 0,
      reason: 'not an IMPLEMENT report',
    });
    expect(prisma.db.fileTouchIndex.createMany).not.toHaveBeenCalled();
  });

  it('visibly skips IMPLEMENT reports missing service context', async () => {
    prisma.db.agentSession.findFirst.mockResolvedValue({ serviceId: null });

    const result = await service.handleReportCreatedFileTouchIndex({
      payload: {
        report: buildImplementReport({
          entities: [
            {
              entityType: ReportRelatedEntityType.Task,
              entityId: 'task-1',
              relation: ReportEntityRelation.Primary,
              createdAt: new Date('2026-07-09T00:00:00.000Z').toISOString(),
            },
            {
              entityType: ReportRelatedEntityType.AgentSession,
              entityId: 'agent-session-1',
              relation: ReportEntityRelation.Context,
              createdAt: new Date('2026-07-09T00:00:00.000Z').toISOString(),
            },
          ],
        }),
      },
    } as any);

    expect(result).toEqual({
      reportId: 'report-implement-1',
      status: 'skipped',
      indexedCount: 0,
      reason: 'missing service context',
    });
    expect(prisma.db.fileTouchIndex.createMany).not.toHaveBeenCalled();
  });

  it('indexes task-owned reports with no feature ancestor using null feature attribution', async () => {
    prisma.db.task.findFirst.mockResolvedValue({
      id: 'task-1',
      type: 'STANDARD',
      parentTaskId: null,
    });
    prisma.db.fileTouchIndex.createMany.mockResolvedValue({ count: 2 });

    const result = await service.handleReportCreatedFileTouchIndex({
      payload: { report: buildImplementReport() },
    } as any);

    expect(result).toEqual({
      reportId: 'report-implement-1',
      status: 'indexed',
      indexedCount: 2,
    });
    expect(prisma.db.fileTouchIndex.updateMany).not.toHaveBeenCalled();
    expect(prisma.db.fileTouchIndex.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          featureId: null,
          attachedEntityType: 'TASK',
          attachedEntityId: 'task-1',
        }),
        expect.objectContaining({ featureId: null }),
      ],
      skipDuplicates: true,
    });
  });

  it('populates missing feature attribution without duplicating existing facts', async () => {
    prisma.db.task.findFirst.mockResolvedValue({
      id: 'feature-1',
      type: 'FEATURE',
      parentTaskId: null,
    });
    prisma.db.fileTouchIndex.updateMany.mockResolvedValue({ count: 2 });
    prisma.db.fileTouchIndex.createMany.mockResolvedValue({ count: 0 });

    const result = await service.handleReportCreatedFileTouchIndex({
      payload: { report: buildImplementReport() },
    } as any);

    expect(result).toEqual({
      reportId: 'report-implement-1',
      status: 'indexed',
      indexedCount: 2,
    });
    expect(prisma.db.fileTouchIndex.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
  });

  it('backfills standalone-task IMPLEMENT reports through the same indexing path', async () => {
    const createdAt = new Date('2026-07-09T00:00:00.000Z');
    prisma.db.report.findMany.mockResolvedValue([
      {
        ...buildImplementReport({
          createdAt,
          expiresAt: new Date('2026-08-09T00:00:00.000Z'),
        }),
        createdAt,
        expiresAt: new Date('2026-08-09T00:00:00.000Z'),
        reportEntities: buildImplementReport().entities.map((entity) => ({
          ...entity,
          createdAt,
        })),
      },
    ]);
    prisma.db.task.findFirst.mockResolvedValue({
      id: 'task-1',
      type: 'STANDARD',
      parentTaskId: null,
    });
    prisma.db.fileTouchIndex.createMany.mockResolvedValue({ count: 2 });

    const result = await service.backfillFileTouchIndex({
      organizationId: 'org-1',
      projectId: 'project-1',
      limit: 10,
    });

    expect(prisma.db.report.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ reportType: 'IMPLEMENT' }),
        take: 10,
      }),
    );
    expect(result.processed).toBe(1);
    expect(result.indexed).toBe(1);
    expect(prisma.db.fileTouchIndex.updateMany).not.toHaveBeenCalled();
    expect(prisma.db.fileTouchIndex.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({
            featureId: null,
            attachedEntityType: 'TASK',
            attachedEntityId: 'task-1',
          }),
        ]),
      }),
    );
  });

  it('answers file-to-work lookups from the persisted index', async () => {
    const createdAt = new Date('2026-07-09T00:00:00.000Z');
    prisma.db.fileTouchIndex.findMany.mockResolvedValue([
      {
        id: 'touch-1',
        organizationId: 'org-1',
        projectId: 'project-1',
        serviceId: 'service-1',
        featureId: 'feature-1',
        attachedEntityType: 'TASK',
        attachedEntityId: 'task-1',
        reportId: 'report-1',
        agentSessionId: 'agent-session-1',
        normalizedPath: 'src/index.ts',
        createdAt,
      },
    ]);

    const result = await service.listFileTouchesByFile({
      organizationId: 'org-1' as any,
      projectId: 'project-1',
      serviceId: 'service-1',
      path: './src/index.ts',
    });

    expect(prisma.db.fileTouchIndex.findMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        projectId: 'project-1',
        serviceId: 'service-1',
        normalizedPath: 'src/index.ts',
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(result.entries).toEqual([
      expect.objectContaining({
        id: 'touch-1',
        attachedEntityType: ReportRelatedEntityType.Task,
        normalizedPath: 'src/index.ts',
      }),
    ]);
  });

  it('answers work-to-file lookups from the persisted index', async () => {
    prisma.db.fileTouchIndex.findMany.mockResolvedValue([
      {
        serviceId: 'service-1',
        normalizedPath: 'src/index.ts',
      },
    ]);
    prisma.db.service.findMany.mockResolvedValue([
      { id: 'service-1', name: 'API Service' },
    ]);

    const result = await service.listFileTouchesByWork({
      organizationId: 'org-1' as any,
      projectId: 'project-1',
      entityType: ReportRelatedEntityType.Task,
      entityId: 'task-1',
      serviceId: 'service-1',
    });

    expect(prisma.db.fileTouchIndex.findMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        projectId: 'project-1',
        attachedEntityType: 'TASK',
        attachedEntityId: 'task-1',
        serviceId: 'service-1',
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(prisma.db.service.findMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        id: { in: ['service-1'] },
      },
      select: { id: true, name: true },
    });
    expect(result).toEqual({
      candidates: [
        {
          serviceId: 'service-1',
          serviceName: 'API Service',
          normalizedPath: 'src/index.ts',
        },
      ],
    });
  });

  it('rejects a non-task direct lookup entity type', async () => {
    await expect(
      service.listFileTouchesByWork({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        entityType: ReportRelatedEntityType.DesignDoc,
        entityId: 'doc-1',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.db.fileTouchIndex.findMany).not.toHaveBeenCalled();
  });

  it('surfaces an unresolved service identity instead of using the service ID as a label', async () => {
    prisma.db.fileTouchIndex.findMany.mockResolvedValue([
      {
        serviceId: 'service-missing',
        normalizedPath: 'src/index.ts',
      },
    ]);
    prisma.db.service.findMany.mockResolvedValue([]);

    await expect(
      service.listFileTouchesByWork({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        entityType: ReportRelatedEntityType.Task,
        entityId: 'task-1',
      }),
    ).rejects.toThrow('Unable to resolve service identity');
  });

  it('preserves the indexed normalized path in task candidates', async () => {
    prisma.db.fileTouchIndex.findMany.mockResolvedValue([
      {
        serviceId: 'service-1',
        normalizedPath: 'src/services/reports/report.service.ts',
      },
    ]);
    prisma.db.service.findMany.mockResolvedValue([
      { id: 'service-1', name: 'API Service' },
    ]);

    await expect(
      service.listFileTouchesByWork({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        entityType: ReportRelatedEntityType.Task,
        entityId: 'task-1',
      }),
    ).resolves.toEqual({
      candidates: [
        {
          serviceId: 'service-1',
          serviceName: 'API Service',
          normalizedPath: 'src/services/reports/report.service.ts',
        },
      ],
    });
  });

  it('answers feature lookups from direct persisted feature attribution', async () => {
    const createdAt = new Date('2026-07-09T00:00:00.000Z');
    prisma.db.fileTouchIndex.findMany.mockResolvedValue([
      {
        id: 'touch-1',
        organizationId: 'org-1',
        projectId: 'project-1',
        serviceId: 'service-1',
        featureId: 'feature-1',
        attachedEntityType: 'TASK',
        attachedEntityId: 'task-1',
        reportId: 'report-1',
        agentSessionId: 'agent-session-1',
        normalizedPath: 'src/index.ts',
        createdAt,
      },
      {
        id: 'touch-2',
        organizationId: 'org-1',
        projectId: 'project-1',
        serviceId: 'service-1',
        featureId: 'feature-1',
        attachedEntityType: 'TASK',
        attachedEntityId: 'task-2',
        reportId: 'report-2',
        agentSessionId: 'agent-session-2',
        normalizedPath: 'src/index.ts',
        createdAt: new Date('2026-07-08T00:00:00.000Z'),
      },
      {
        id: 'touch-3',
        organizationId: 'org-1',
        projectId: 'project-1',
        serviceId: 'service-2',
        featureId: 'feature-1',
        attachedEntityType: 'TASK',
        attachedEntityId: 'task-3',
        reportId: 'report-3',
        agentSessionId: 'agent-session-3',
        normalizedPath: 'src/index.ts',
        createdAt: new Date('2026-07-07T00:00:00.000Z'),
      },
      {
        id: 'touch-4',
        organizationId: 'org-1',
        projectId: 'project-1',
        serviceId: 'service-1',
        featureId: 'feature-1',
        attachedEntityType: 'TASK',
        attachedEntityId: 'task-4',
        reportId: 'report-4',
        agentSessionId: 'agent-session-4',
        normalizedPath: 'src/normalized.ts',
        createdAt: new Date('2026-07-06T00:00:00.000Z'),
      },
    ]);
    prisma.db.service.findMany.mockResolvedValue([
      { id: 'service-1', name: 'API Service' },
      { id: 'service-2', name: 'Worker Service' },
    ]);

    const result = await service.listFileTouchesByWork({
      organizationId: 'org-1' as any,
      projectId: 'project-1',
      featureId: 'feature-1',
    });

    expect(prisma.db.fileTouchIndex.findMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        projectId: 'project-1',
        featureId: 'feature-1',
        attachedEntityType: 'TASK',
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(prisma.db.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.db.service.findMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        id: { in: ['service-1', 'service-2'] },
      },
      select: { id: true, name: true },
    });
    expect(result).toEqual({
      candidates: [
        {
          serviceId: 'service-1',
          serviceName: 'API Service',
          normalizedPath: 'src/index.ts',
        },
        {
          serviceId: 'service-2',
          serviceName: 'Worker Service',
          normalizedPath: 'src/index.ts',
        },
        {
          serviceId: 'service-1',
          serviceName: 'API Service',
          normalizedPath: 'src/normalized.ts',
        },
      ],
    });
  });

  it('rejects ambiguous or incomplete file-touch lookup modes', async () => {
    await expect(
      service.listFileTouchesByWork({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.listFileTouchesByWork({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        entityType: ReportRelatedEntityType.Task,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.listFileTouchesByWork({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        entityType: ReportRelatedEntityType.Task,
        entityId: 'task-1',
        featureId: 'feature-1',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.db.fileTouchIndex.findMany).not.toHaveBeenCalled();
  });

  it.each(['STANDARD', 'BUG'])(
    'returns flat, deduplicated production history for a focal %s',
    async (taskType) => {
      prisma.db.task.findFirst.mockResolvedValue({
        id: 'task-1',
        type: taskType,
      });
      prisma.db.fileTouchIndex.findMany.mockResolvedValue([
        buildFileTouchRow(),
        buildFileTouchRow({
          id: 'touch-2',
          reportId: 'report-2',
          agentSessionId: 'agent-session-2',
          createdAt: new Date('2026-07-08T00:00:00.000Z'),
        }),
      ]);
      prisma.db.service.findMany.mockResolvedValue([
        { id: 'service-1', name: 'API Service' },
      ]);

      const result = await service.listFileHistoryByWork({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        entityType: ReportRelatedEntityType.Task,
        entityId: 'task-1',
      });

      expect(prisma.db.task.findFirst).toHaveBeenCalledWith({
        where: {
          id: 'task-1',
          organizationId: 'org-1',
          projectId: 'project-1',
          archivedAt: null,
          type: { in: ['STANDARD', 'BUG'] },
        },
        select: { id: true, type: true },
      });
      expect(result).toEqual({
        kind: 'task',
        files: [
          {
            serviceId: 'service-1',
            serviceName: 'API Service',
            normalizedPath: 'src/index.ts',
          },
        ],
      });
    },
  );

  it('expands production Feature history recursively and deduplicates only within each direct-owner section', async () => {
    prisma.db.$queryRaw.mockResolvedValue([
      { id: 'feature-1' },
      { id: 'feature-2' },
      { id: 'feature-3' },
    ]);
    prisma.db.fileTouchIndex.findMany.mockResolvedValue([
      buildFileTouchRow(),
      buildFileTouchRow({
        id: 'touch-2',
        reportId: 'report-2',
        featureId: 'feature-1',
      }),
      buildFileTouchRow({
        id: 'touch-3',
        reportId: 'report-3',
        featureId: 'feature-2',
        attachedEntityId: 'task-2',
      }),
      buildFileTouchRow({
        id: 'touch-4',
        reportId: 'report-4',
        featureId: 'feature-3',
        attachedEntityId: 'task-3',
        normalizedPath: 'src/child.ts',
      }),
    ]);
    prisma.db.task.findMany.mockResolvedValue([
      { id: 'feature-root', name: 'Features', parentTaskId: null },
      {
        id: 'feature-1',
        name: 'Work Item Page',
        parentTaskId: 'feature-root',
      },
      {
        id: 'feature-2',
        name: 'Child feature',
        parentTaskId: 'feature-1',
      },
      {
        id: 'feature-3',
        name: 'Grandchild feature',
        parentTaskId: 'feature-2',
      },
    ]);
    prisma.db.service.findMany.mockResolvedValue([
      { id: 'service-1', name: 'API Service' },
    ]);

    const result = await service.listFileHistoryByWork({
      organizationId: 'org-1' as any,
      projectId: 'project-1',
      featureId: 'feature-1',
    });

    expect(prisma.db.fileTouchIndex.findMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        projectId: 'project-1',
        attachedEntityType: 'TASK',
        featureId: { in: ['feature-1', 'feature-2', 'feature-3'] },
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(result).toEqual({
      kind: 'feature',
      sections: [
        {
          featureId: 'feature-1',
          featureName: 'Work Item Page',
          featurePath: 'Features / Work Item Page',
          files: [
            {
              serviceId: 'service-1',
              serviceName: 'API Service',
              normalizedPath: 'src/index.ts',
            },
          ],
        },
        {
          featureId: 'feature-2',
          featureName: 'Child feature',
          featurePath: 'Features / Work Item Page / Child feature',
          files: [
            {
              serviceId: 'service-1',
              serviceName: 'API Service',
              normalizedPath: 'src/index.ts',
            },
          ],
        },
        {
          featureId: 'feature-3',
          featureName: 'Grandchild feature',
          featurePath:
            'Features / Work Item Page / Child feature / Grandchild feature',
          files: [
            {
              serviceId: 'service-1',
              serviceName: 'API Service',
              normalizedPath: 'src/child.ts',
            },
          ],
        },
      ],
    });
  });

  it('rejects ambiguous production work-history modes before loading evidence', async () => {
    await expect(
      service.listFileHistoryByWork({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.listFileHistoryByWork({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        entityType: ReportRelatedEntityType.Task,
        entityId: 'task-1',
        featureId: 'feature-1',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.db.fileTouchIndex.findMany).not.toHaveBeenCalled();
  });

  it('fails production work history when a required service identity cannot be resolved', async () => {
    prisma.db.task.findFirst.mockResolvedValue({
      id: 'task-1',
      type: 'STANDARD',
    });
    prisma.db.fileTouchIndex.findMany.mockResolvedValue([
      buildFileTouchRow({ serviceId: 'service-missing' }),
    ]);
    prisma.db.service.findMany.mockResolvedValue([]);

    await expect(
      service.listFileHistoryByWork({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        entityType: ReportRelatedEntityType.Task,
        entityId: 'task-1',
      }),
    ).rejects.toThrow('Unable to resolve service identity');
  });

  it('groups normalized reverse history once per task with nullable standalone attribution and ordered evidence', async () => {
    prisma.db.fileTouchIndex.findMany.mockResolvedValue([
      buildFileTouchRow({
        id: 'touch-3',
        attachedEntityId: 'task-2',
        featureId: null,
        reportId: 'report-3',
        agentSessionId: 'agent-session-3',
        createdAt: new Date('2026-07-10T00:00:00.000Z'),
      }),
      buildFileTouchRow({
        id: 'touch-2',
        reportId: 'report-2',
        agentSessionId: 'agent-session-2',
        createdAt: new Date('2026-07-09T00:00:00.000Z'),
      }),
      buildFileTouchRow({
        id: 'touch-1',
        reportId: 'report-1',
        agentSessionId: 'agent-session-1',
        featureId: 'feature-old',
        createdAt: new Date('2026-07-08T00:00:00.000Z'),
      }),
    ]);
    prisma.db.task.findMany
      .mockResolvedValueOnce([
        { id: 'task-1', name: 'Standard task', type: 'STANDARD' },
        { id: 'task-2', name: 'Standalone bug', type: 'BUG' },
      ])
      .mockResolvedValueOnce([{ id: 'feature-1', name: 'Work Item Page' }]);
    prisma.db.agentSession.findMany.mockResolvedValue([
      { id: 'agent-session-1', title: 'Initial implementation' },
      { id: 'agent-session-2', title: 'Follow-up implementation' },
      { id: 'agent-session-3', title: 'Standalone bug fix' },
    ]);

    const result = await service.listFileHistoryByFile({
      organizationId: 'org-1' as any,
      projectId: 'project-1',
      serviceId: 'service-1',
      path: './src\\index.ts',
    });

    expect(prisma.db.fileTouchIndex.findMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        projectId: 'project-1',
        serviceId: 'service-1',
        normalizedPath: 'src/index.ts',
        attachedEntityType: 'TASK',
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(prisma.db.task.findMany).toHaveBeenNthCalledWith(2, {
      where: {
        id: { in: ['feature-1'] },
        organizationId: 'org-1',
        projectId: 'project-1',
        type: 'FEATURE',
        archivedAt: null,
      },
      select: { id: true, name: true },
    });
    expect(result).toEqual({
      tasks: [
        {
          taskId: 'task-2',
          taskName: 'Standalone bug',
          taskType: 'BUG',
          directFeatureId: null,
          directFeatureName: null,
          touchCount: 1,
          firstTouchedAt: '2026-07-10T00:00:00.000Z',
          lastTouchedAt: '2026-07-10T00:00:00.000Z',
          evidence: [
            {
              reportId: 'report-3',
              agentSessionId: 'agent-session-3',
              agentSessionTitle: 'Standalone bug fix',
              createdAt: '2026-07-10T00:00:00.000Z',
            },
          ],
        },
        {
          taskId: 'task-1',
          taskName: 'Standard task',
          taskType: 'STANDARD',
          directFeatureId: 'feature-1',
          directFeatureName: 'Work Item Page',
          touchCount: 2,
          firstTouchedAt: '2026-07-08T00:00:00.000Z',
          lastTouchedAt: '2026-07-09T00:00:00.000Z',
          evidence: [
            {
              reportId: 'report-1',
              agentSessionId: 'agent-session-1',
              agentSessionTitle: 'Initial implementation',
              createdAt: '2026-07-08T00:00:00.000Z',
            },
            {
              reportId: 'report-2',
              agentSessionId: 'agent-session-2',
              agentSessionTitle: 'Follow-up implementation',
              createdAt: '2026-07-09T00:00:00.000Z',
            },
          ],
        },
      ],
    });
  });

  it('fails reverse history when indexed evidence cannot resolve an active task', async () => {
    prisma.db.fileTouchIndex.findMany.mockResolvedValue([buildFileTouchRow()]);
    prisma.db.task.findMany.mockResolvedValue([]);

    await expect(
      service.listFileHistoryByFile({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        serviceId: 'service-1',
        path: 'src/index.ts',
      }),
    ).rejects.toThrow('Unable to resolve active task identity');
  });

  it('fails reverse history when evidence cannot resolve its agent session title', async () => {
    prisma.db.fileTouchIndex.findMany.mockResolvedValue([buildFileTouchRow()]);
    prisma.db.task.findMany
      .mockResolvedValueOnce([
        { id: 'task-1', name: 'Standard task', type: 'STANDARD' },
      ])
      .mockResolvedValueOnce([{ id: 'feature-1', name: 'Work Item Page' }]);
    prisma.db.agentSession.findMany.mockResolvedValue([]);

    await expect(
      service.listFileHistoryByFile({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        serviceId: 'service-1',
        path: 'src/index.ts',
      }),
    ).rejects.toThrow('Unable to resolve agent session identity');
  });

  it.each([
    [
      FileTouchServiceHistorySortBy.NormalizedPath,
      FileTouchServiceHistorySortOrder.Asc,
      ['src/a.ts', 'src/b.ts', 'src/c.ts'],
    ],
    [
      FileTouchServiceHistorySortBy.LastTouchedAt,
      FileTouchServiceHistorySortOrder.Desc,
      ['src/c.ts', 'src/a.ts', 'src/b.ts'],
    ],
    [
      FileTouchServiceHistorySortBy.TouchCount,
      FileTouchServiceHistorySortOrder.Desc,
      ['src/a.ts', 'src/b.ts', 'src/c.ts'],
    ],
  ])(
    'deduplicates, filters, and sorts service history by %s %s before cursoring',
    async (sortBy, sortOrder, expectedPaths) => {
      prisma.db.service.findFirst.mockResolvedValue({
        id: 'service-1',
        name: 'API Service',
      });
      prisma.db.fileTouchIndex.findMany.mockResolvedValue([
        buildFileTouchRow({
          id: 'touch-c',
          normalizedPath: 'src/c.ts',
          attachedEntityId: 'task-2',
          agentSessionId: 'session-2',
          reportId: 'report-c',
          createdAt: new Date('2026-08-03T00:00:00.000Z'),
        }),
        buildFileTouchRow({
          id: 'touch-a-new',
          normalizedPath: 'src/a.ts',
          agentSessionId: 'session-1',
          reportId: 'report-a-new',
          createdAt: new Date('2026-08-02T00:00:00.000Z'),
        }),
        buildFileTouchRow({
          id: 'touch-a-old',
          normalizedPath: 'src/a.ts',
          agentSessionId: 'session-3',
          reportId: 'report-a-old',
          createdAt: new Date('2026-08-01T00:00:00.000Z'),
        }),
        buildFileTouchRow({
          id: 'touch-b',
          normalizedPath: 'src/b.ts',
          agentSessionId: 'session-1',
          reportId: 'report-b',
          createdAt: new Date('2026-08-01T00:00:00.000Z'),
        }),
        buildFileTouchRow({
          id: 'touch-archived',
          normalizedPath: 'src/archived.ts',
          attachedEntityId: 'task-archived',
        }),
      ]);
      prisma.db.task.findMany.mockResolvedValue([
        { id: 'task-1', name: 'First task', type: 'STANDARD' },
        { id: 'task-2', name: 'Second task', type: 'BUG' },
      ]);
      prisma.db.agentSession.findMany.mockResolvedValue([
        { id: 'session-1', title: 'Implementation session' },
        { id: 'session-2', title: 'Bug fix session' },
      ]);

      const result = await service.listFileHistoryByService({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        serviceId: 'service-1',
        pathFilter: 'SRC/',
        sortBy,
        sortOrder,
        limit: 10,
      });

      expect(result.files.map((file) => file.normalizedPath)).toEqual(
        expectedPaths,
      );
      expect(
        result.files.find((file) => file.normalizedPath === 'src/a.ts'),
      ).toEqual(
        expect.objectContaining({
          touchCount: 2,
          firstTouchedAt: '2026-08-01T00:00:00.000Z',
          lastTouchedAt: '2026-08-02T00:00:00.000Z',
          latestTaskName: 'First task',
          latestAgentSessionTitle: 'Implementation session',
          latestReportId: 'report-a-new',
        }),
      );
      expect(result.nextCursor).toBeNull();
    },
  );

  it('returns a stable opaque next cursor and rejects malformed or mismatched cursors', async () => {
    prisma.db.service.findFirst.mockResolvedValue({
      id: 'service-1',
      name: 'API Service',
    });
    prisma.db.fileTouchIndex.findMany.mockResolvedValue([
      buildFileTouchRow({ normalizedPath: 'src/a.ts' }),
      buildFileTouchRow({
        id: 'touch-2',
        normalizedPath: 'src/b.ts',
        reportId: 'report-2',
      }),
    ]);
    prisma.db.task.findMany.mockResolvedValue([
      { id: 'task-1', name: 'First task', type: 'STANDARD' },
    ]);
    prisma.db.agentSession.findMany.mockResolvedValue([
      { id: 'agent-session-1', title: 'Implementation session' },
    ]);

    const first = await service.listFileHistoryByService({
      organizationId: 'org-1' as any,
      projectId: 'project-1',
      serviceId: 'service-1',
      sortBy: FileTouchServiceHistorySortBy.NormalizedPath,
      sortOrder: FileTouchServiceHistorySortOrder.Asc,
      limit: 1,
    });
    expect(first.files.map((file) => file.normalizedPath)).toEqual([
      'src/a.ts',
    ]);
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = await service.listFileHistoryByService({
      organizationId: 'org-1' as any,
      projectId: 'project-1',
      serviceId: 'service-1',
      sortBy: FileTouchServiceHistorySortBy.NormalizedPath,
      sortOrder: FileTouchServiceHistorySortOrder.Asc,
      cursor: first.nextCursor ?? undefined,
      limit: 1,
    });
    expect(second.files.map((file) => file.normalizedPath)).toEqual([
      'src/b.ts',
    ]);
    expect(second.nextCursor).toBeNull();

    await expect(
      service.listFileHistoryByService({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        serviceId: 'service-1',
        cursor: 'not-a-cursor',
      }),
    ).rejects.toThrow('cursor is invalid');
    await expect(
      service.listFileHistoryByService({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        serviceId: 'service-1',
        sortBy: FileTouchServiceHistorySortBy.TouchCount,
        cursor: first.nextCursor ?? undefined,
      }),
    ).rejects.toThrow('cursor does not match');
  });

  it('returns an empty service-history page without loading task or session identities', async () => {
    prisma.db.service.findFirst.mockResolvedValue({
      id: 'service-1',
      name: 'API Service',
    });
    prisma.db.fileTouchIndex.findMany.mockResolvedValue([]);

    await expect(
      service.listFileHistoryByService({
        organizationId: 'org-1' as any,
        projectId: 'project-1',
        serviceId: 'service-1',
      }),
    ).resolves.toEqual({ files: [], nextCursor: null });
    expect(prisma.db.task.findMany).not.toHaveBeenCalled();
    expect(prisma.db.agentSession.findMany).not.toHaveBeenCalled();
  });

  it('returns reportGuidance from the active EXTERNAL_AGENT node for create responses', async () => {
    const createdAt = new Date('2026-02-16T22:30:00.000Z');
    const expiresAt = new Date('2026-03-18T22:30:00.000Z');
    (prisma.db.report.create as jest.Mock).mockResolvedValue({
      id: 'report-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'CODING_RESEARCH',
      audience: 'WORKFLOW_ONLY',
      payload: { summary: 'ok' },
      version: 1,
      schemaVersion: 1,
      sourceExecutionId: 'exec-1',
      parentReportId: null,
      createdAt,
      expiresAt,
      reportEntities: [],
    });
    flowExecutionService.findActiveByConversation.mockResolvedValue({
      id: 'flow-exec-1',
      flowId: 'plan-shaping',
      currentNode: 'shape-plan',
    });
    nodeExecutionService.getNode.mockReturnValue({
      node: {
        type: NodeType.EXTERNAL_AGENT,
        actions: { continue: {}, revise: {} },
      },
      routing: {},
    });

    const result = await service.create(
      'org-1' as any,
      {
        projectId: 'project-1',
        reportType: ReportType.CodingResearch,
        audience: ReportAudience.WorkflowOnly,
        payload: {
          reportType: 'CODING_RESEARCH',
          format: 'SELF_RESEARCH',
          summary: 'ok',
          analysis: 'analysis',
          frame: {},
          provenance: { discoveryCalls: [], edgesTraversed: [] },
          updates: [],
          uncertainties: [],
        },
        sourceExecutionId: 'exec-1',
      },
      'conversation-1',
    );

    expect(result.reportGuidance).toEqual({
      actions: ['continue', 'revise'],
    });
    expect(flowExecutionService.findActiveByConversation).toHaveBeenCalledWith(
      'conversation-1',
      'org-1',
    );
    expect(nodeExecutionService.getNode).toHaveBeenCalledWith(
      'plan-shaping',
      'shape-plan',
    );
  });

  it('does not derive reportGuidance.actions from report payload options', async () => {
    const createdAt = new Date('2026-02-16T22:30:00.000Z');
    const expiresAt = new Date('2026-03-18T22:30:00.000Z');
    (prisma.db.report.create as jest.Mock).mockResolvedValue({
      id: 'report-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'DECISION_NEEDED',
      audience: 'WORKFLOW_ONLY',
      payload: {
        reportType: 'DECISION_NEEDED',
        summary: 'Need a decision.',
        question: 'Which path?',
        options: [{ description: 'Fast path' }],
      },
      version: 1,
      schemaVersion: 1,
      sourceExecutionId: 'exec-1',
      parentReportId: null,
      createdAt,
      expiresAt,
      reportEntities: [],
    });
    flowExecutionService.findActiveByConversation.mockResolvedValue({
      id: 'flow-exec-1',
      flowId: 'plan-shaping',
      currentNode: 'generate-summary',
    });
    nodeExecutionService.getNode.mockReturnValue({
      node: { type: NodeType.GENERATE, actions: {} },
      routing: {},
    });

    const result = await service.create(
      'org-1' as any,
      {
        projectId: 'project-1',
        reportType: ReportType.DecisionNeeded,
        audience: ReportAudience.WorkflowOnly,
        payload: {
          reportType: 'DECISION_NEEDED',
          summary: 'Need a decision.',
          question: 'Which path?',
          options: [{ description: 'Fast path' }],
        },
        sourceExecutionId: 'exec-1',
      },
      'conversation-1',
    );

    expect(result.reportGuidance).toEqual({
      actions: [],
    });
  });

  it('returns the canonical report without creating a message', async () => {
    const createdAt = new Date('2026-02-16T22:30:00.000Z');
    const expiresAt = new Date('2026-03-18T22:30:00.000Z');
    (prisma.db.report.create as jest.Mock).mockResolvedValue({
      id: 'report-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'CODING_RESEARCH',
      audience: 'WORKFLOW_ONLY',
      payload: { summary: 'ok' },
      version: 1,
      schemaVersion: 1,
      sourceExecutionId: 'exec-1',
      parentReportId: null,
      createdAt,
      expiresAt,
      reportEntities: [],
    });

    const result = await service.create(
      'org-1' as any,
      {
        projectId: 'project-1',
        reportType: ReportType.CodingResearch,
        audience: ReportAudience.WorkflowOnly,
        payload: {
          reportType: 'CODING_RESEARCH',
          format: 'SELF_RESEARCH',
          summary: 'ok',
          analysis: 'analysis',
          frame: {},
          provenance: { discoveryCalls: [], edgesTraversed: [] },
          updates: [],
          uncertainties: [],
        },
        sourceExecutionId: 'exec-1',
      },
      'conversation-1',
    );

    expect(prisma.db.message.create).not.toHaveBeenCalled();
    expect(result.id).toBe('report-1');
    expect(result).not.toHaveProperty('messageId');
  });

  it.each([ReportType.CodingResearch, ReportType.Snapshot])(
    'persists reportType %s and skips report.created publish when project is missing',
    async (type) => {
      const createdAt = new Date('2026-02-16T22:30:00.000Z');
      const expiresAt = new Date('2026-03-18T22:30:00.000Z');
      (prisma.db.report.create as jest.Mock).mockResolvedValue({
        id: 'report-1',
        organizationId: 'org-1',
        projectId: null,
        reportType: type,
        audience: 'WORKFLOW_ONLY',
        payload: { summary: 'ok' },
        version: 1,
        schemaVersion: 1,
        sourceExecutionId: null,
        createdAt,
        expiresAt,
        reportEntities: [],
      });

      const result = await service.create(
        'org-1' as any,
        {
          reportType: type,
          audience: ReportAudience.WorkflowOnly,
          payload:
            type === ReportType.CodingResearch
              ? {
                  reportType: 'CODING_RESEARCH',
                  format: 'SELF_RESEARCH',
                  summary: 'ok',
                  analysis: 'analysis',
                  frame: {},
                  provenance: { discoveryCalls: [], edgesTraversed: [] },
                  updates: [],
                  uncertainties: [],
                }
              : { reportType: 'SNAPSHOT', summary: 'ok' },
        } as CreateReportDto,
      );

      expect(prisma.db.report.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationId: 'org-1',
            reportType: type,
            audience: 'WORKFLOW_ONLY',
          }),
        }),
      );
      expect(eventPublisher.publishInTransaction).not.toHaveBeenCalled();
      expect(result.reportType).toBe(type);
    },
  );

  it('round-trips a synthetic PHASE_GROUNDING payload through create + findOne unchanged', async () => {
    const createdAt = new Date('2026-05-26T22:30:00.000Z');
    const expiresAt = new Date('2026-06-25T22:30:00.000Z');
    const payload = {
      reportType: 'PHASE_GROUNDING' as const,
      summary:
        'Phase-grounding pre-flight committed to three touch points before execution began.',
      touchPoints: [
        {
          file: 'src/services/reports/report.service.ts',
          expectedOutcome:
            'Register PHASE_GROUNDING in reportTitleByType so getReportTitle resolves it.',
        },
        {
          file: 'src/services/reports/__tests__/report.service.test.ts',
          expectedOutcome:
            'Add round-trip coverage that a PHASE_GROUNDING payload survives create + findOne unchanged.',
          divergenceFromInitialPlan:
            'Plan called for a standalone test file; collapsed it into the existing suite instead.',
        },
      ],
      planAdjustment:
        'Pulled the migration ahead of the service edit to keep the parity test green during the change.',
    };

    const persistedRow = {
      id: 'report-pg-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'PHASE_GROUNDING',
      audience: 'WORKFLOW_ONLY',
      payload,
      version: 1,
      schemaVersion: 1,
      sourceExecutionId: 'exec-pg-1',
      parentReportId: null,
      createdAt,
      expiresAt,
      reportEntities: [],
    };

    (prisma.db.report.create as jest.Mock).mockResolvedValue(persistedRow);
    (prisma.db.report.findFirst as jest.Mock).mockResolvedValue(persistedRow);

    const created = await service.create('org-1' as any, {
      projectId: 'project-1',
      reportType: ReportType.PhaseGrounding,
      audience: ReportAudience.ProjectVisible,
      payload,
      sourceExecutionId: 'exec-pg-1',
    });

    expect(prisma.db.report.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reportType: 'PHASE_GROUNDING',
          audience: 'WORKFLOW_ONLY',
        }),
      }),
    );

    const fetched = await service.findOne('org-1' as any, created.id);

    expect(created.payload).toEqual(payload);
    expect(fetched.payload).toEqual(payload);
    expect(fetched.payload).toEqual(created.payload);
    expect(fetched.reportType).toBe(ReportType.PhaseGrounding);
    expect(fetched.title).toBe('Phase Grounding');
  });

  it('rejects invalid report type', async () => {
    await expect(
      service.create(
        'org-1' as any,
        {
          reportType: 'INVALID_REPORT_TYPE',
          audience: ReportAudience.WorkflowOnly,
          payload: {
            reportType: 'CODING_RESEARCH',
            format: 'SELF_RESEARCH',
            summary: 'ok',
            analysis: 'analysis',
            frame: {},
            provenance: { discoveryCalls: [], edgesTraversed: [] },
            updates: [],
            uncertainties: [],
          },
        } as unknown as CreateReportDto,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.db.report.create).not.toHaveBeenCalled();
  });

  it('rejects inconsistent entity filters in list', async () => {
    await expect(
      service.findAll('org-1' as any, {
        entityType: ReportRelatedEntityType.Task,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('findAll sort + limit', () => {
    it('defaults to createdAt desc and the default list limit', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      await service.findAll('org-1' as any);

      expect(prisma.db.report.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 50,
        }),
      );
    });

    it('honors explicit sortOrder=ASC with an explicit limit', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      await service.findAll('org-1' as any, {
        sortBy: ReportSortBy.CreatedAt,
        sortOrder: ReportSortOrder.Asc,
        limit: 3,
      });

      expect(prisma.db.report.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 3,
        }),
      );
    });

    it('rejects an unsupported sortBy value', async () => {
      await expect(
        service.findAll('org-1' as any, {
          sortBy: 'updatedAt' as ReportSortBy,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.db.report.findMany).not.toHaveBeenCalled();
    });

    it('rejects an unsupported sortOrder value', async () => {
      await expect(
        service.findAll('org-1' as any, {
          sortOrder: 'sideways' as ReportSortOrder,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.db.report.findMany).not.toHaveBeenCalled();
    });
  });

  describe('under a read restriction', () => {
    const asEvaluatedAttempt = <T>(read: () => T): T =>
      ReadPolicyContext.run(readPolicyFor(ReadRestriction.EvalTarget), read);
    const hiddenReports = {
      reportType: { notIn: ['EVAL_RUN', 'EVAL_ATTEMPT', 'EVAL_HUMAN_REVIEW'] },
    };

    it('answers a direct read of a grading report like a report that does not exist', async () => {
      (prisma.db.report.findFirst as jest.Mock).mockResolvedValue(null);

      await expect(
        asEvaluatedAttempt(() =>
          service.findOne('org-1' as any, 'attempt-report'),
        ),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(prisma.db.report.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              { id: 'attempt-report', organizationId: 'org-1' },
              hiddenReports,
            ],
          },
        }),
      );
    });

    it('lists reports without the grading types, whatever types the caller asked for', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      await asEvaluatedAttempt(() =>
        service.findAll('org-1' as any, {
          reportTypes: [ReportType.EvalAttempt],
        }),
      );

      const { where } = (prisma.db.report.findMany as jest.Mock).mock
        .calls[0]![0];
      expect(where.AND[0].reportType).toEqual({ in: [ReportType.EvalAttempt] });
      expect(where.AND[1]).toEqual(hiddenReports);
    });

    it('lists the judge’s reports without live grading reports, and ordinary callers all reports', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      await ReadPolicyContext.run(
        readPolicyFor(ReadRestriction.EvalJudge),
        () => service.findAll('org-1' as any),
      );
      await service.findAll('org-1' as any);

      const [judge, ordinary] = (
        prisma.db.report.findMany as jest.Mock
      ).mock.calls.map(([args]) => args.where);
      expect(judge.AND[1]).toEqual(hiddenReports);
      expect(ordinary.AND).toBeUndefined();
    });
  });

  describe('findAll reportTypes + offset', () => {
    it('translates reportTypes to a Prisma `in:` clause', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      await service.findAll('org-1' as any, {
        reportTypes: [ReportType.Implement, ReportType.Plan],
      });

      const findManyArg = (prisma.db.report.findMany as jest.Mock).mock
        .calls[0]![0];
      expect(findManyArg.where.reportType).toEqual({
        in: [ReportType.Implement, ReportType.Plan],
      });
    });

    it('falls back to a single reportType clause when reportTypes is omitted', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      await service.findAll('org-1' as any, {
        reportType: ReportType.Implement,
      });

      const findManyArg = (prisma.db.report.findMany as jest.Mock).mock
        .calls[0]![0];
      expect(findManyArg.where.reportType).toBe(ReportType.Implement);
    });

    it('forwards offset to findMany.skip', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      await service.findAll('org-1' as any, { offset: 25 });

      expect(prisma.db.report.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 25 }),
      );
    });

    it('defaults offset to 0 when not supplied', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      await service.findAll('org-1' as any);

      expect(prisma.db.report.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0 }),
      );
    });

    it('rejects a negative offset', async () => {
      await expect(
        service.findAll('org-1' as any, { offset: -1 }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.db.report.findMany).not.toHaveBeenCalled();
    });

    it('rejects a non-integer offset', async () => {
      await expect(
        service.findAll('org-1' as any, { offset: 1.5 }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.db.report.findMany).not.toHaveBeenCalled();
    });

    it('rejects an invalid value inside reportTypes', async () => {
      await expect(
        service.findAll('org-1' as any, {
          reportTypes: ['NOT_A_REPORT_TYPE' as ReportType],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.db.report.findMany).not.toHaveBeenCalled();
    });

    it('populates linkedEntities on the read dto for reports with CONTEXT entities', async () => {
      const createdAt = new Date('2026-02-16T22:30:00.000Z');
      const expiresAt = new Date('2026-03-18T22:30:00.000Z');
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'report-1',
          organizationId: 'org-1',
          projectId: 'project-1',
          reportType: 'IMPLEMENT',
          audience: 'PROJECT_VISIBLE',
          payload: { summary: 'ok' },
          version: 1,
          schemaVersion: 1,
          sourceExecutionId: null,
          parentReportId: null,
          createdAt,
          expiresAt,
          reportEntities: [
            {
              id: 'ent-1',
              entityType: 'TASK',
              entityId: 'task-1',
              relation: 'PRIMARY',
              createdAt,
            },
            {
              id: 'ent-2',
              entityType: 'TASK',
              entityId: 'task-2',
              relation: 'CONTEXT',
              createdAt,
            },
          ],
        },
        {
          id: 'report-2',
          organizationId: 'org-1',
          projectId: 'project-1',
          reportType: 'IMPLEMENT',
          audience: 'PROJECT_VISIBLE',
          payload: { summary: 'ok' },
          version: 1,
          schemaVersion: 1,
          sourceExecutionId: null,
          parentReportId: null,
          createdAt,
          expiresAt,
          reportEntities: [
            {
              id: 'ent-3',
              entityType: 'TASK',
              entityId: 'task-only-primary',
              relation: 'PRIMARY',
              createdAt,
            },
          ],
        },
      ]);

      const results = await service.findAll('org-1' as any, {
        projectId: 'project-1',
        reportTypes: [ReportType.Implement],
      });

      expect(results[0]!.linkedEntities).toEqual([
        { entityType: ReportRelatedEntityType.Task, entityId: 'task-2' },
      ]);
      expect(results[1]!.linkedEntities).toBeUndefined();
    });
  });

  it('builds coding research entities with optional plan context', async () => {
    const createSpy = jest.spyOn(service, 'create').mockResolvedValue({
      id: 'report-1',
      organizationId: 'org-1',
      reportType: ReportType.CodingResearch,
      audience: ReportAudience.WorkflowOnly,
      title: 'Coding Research',
      payload: {
        reportType: 'CODING_RESEARCH',
        format: 'SELF_RESEARCH',
        summary: 'Research stub.',
        analysis: 'analysis',
        frame: {},
        provenance: { discoveryCalls: [], edgesTraversed: [] },
        updates: [],
        uncertainties: [],
      },
      version: 1,
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      expiresAt: new Date().toISOString(),
      entities: [],
      reportGuidance: { actions: [] },
    });

    await service.createCodingResearchReport({
      organizationId: 'org-1' as any,
      projectId: 'project-1',
      sourceExecutionId: 'exec-1',
      audience: ReportAudience.WorkflowOnly,
      payload: { summary: 'research complete' },
      taskId: 'task-1',
      planId: 'plan-1',
    });

    expect(createSpy).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({
        reportType: ReportType.CodingResearch,
        audience: ReportAudience.WorkflowOnly,
        sourceExecutionId: 'exec-1',
        entities: [
          {
            entityType: ReportRelatedEntityType.Task,
            entityId: 'task-1',
            relation: ReportEntityRelation.Primary,
          },
          {
            entityType: ReportRelatedEntityType.Task,
            entityId: 'plan-1',
            relation: ReportEntityRelation.Context,
          },
        ],
      }),
    );
  });

  it('deletes expired reports in batches', async () => {
    (prisma.db.report.findMany as jest.Mock)
      .mockResolvedValueOnce([{ id: 'report-1' }, { id: 'report-2' }])
      .mockResolvedValueOnce([]);
    (prisma.db.report.deleteMany as jest.Mock).mockResolvedValue({
      count: 2,
    });

    const deletedCount = await service.deleteExpiredReports(100);

    expect(prisma.db.report.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['report-1', 'report-2'] } },
    });
    expect(deletedCount).toBe(2);
  });

  it('updates a report and increments version automatically', async () => {
    const createdAt = new Date('2026-02-16T22:30:00.000Z');
    const expiresAt = new Date('2026-03-18T22:30:00.000Z');
    (prisma.db.report.findFirst as jest.Mock).mockResolvedValue({
      id: 'report-1',
      reportType: 'CODING_RESEARCH',
    });
    (prisma.db.report.update as jest.Mock).mockResolvedValue({
      id: 'report-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'CODING_RESEARCH',
      audience: 'WORKFLOW_ONLY',
      payload: { summary: 'updated' },
      version: 2,
      schemaVersion: 1,
      sourceExecutionId: 'exec-1',
      createdAt,
      expiresAt,
      reportEntities: [],
    });

    const result = await service.update('org-1' as any, 'report-1', {
      payload: {
        reportType: 'CODING_RESEARCH',
        format: 'SELF_RESEARCH',
        summary: 'updated',
        analysis: 'analysis',
        frame: {},
        provenance: { discoveryCalls: [], edgesTraversed: [] },
        updates: [],
        uncertainties: [],
      },
    });

    expect(prisma.db.report.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'report-1' },
        data: expect.objectContaining({
          payload: {
            reportType: 'CODING_RESEARCH',
            format: 'SELF_RESEARCH',
            summary: 'updated',
            analysis: 'analysis',
            frame: {},
            provenance: { discoveryCalls: [], edgesTraversed: [] },
            updates: [],
            uncertainties: [],
          },
          version: { increment: 1 },
        }),
      }),
    );
    expect(result.version).toBe(2);
  });

  it('writes only against the version the caller read and reports a conflict otherwise', async () => {
    (prisma.db.report.findFirst as jest.Mock).mockResolvedValue({
      id: 'report-1',
      reportType: 'CODING_RESEARCH',
    });
    const dto = {
      expectedVersion: 3,
      payload: {
        reportType: 'CODING_RESEARCH',
        format: 'SELF_RESEARCH',
        summary: 'updated',
        analysis: 'analysis',
        frame: {},
        provenance: { discoveryCalls: [], edgesTraversed: [] },
        updates: [],
        uncertainties: [],
      },
    } as any;
    (prisma.db.report.update as jest.Mock).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('not found', {
        code: 'P2025',
        clientVersion: 'test',
      }),
    );

    await expect(
      service.update('org-1' as any, 'report-1', dto),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.db.report.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'report-1', version: 3 } }),
    );
  });

  it('saves new FEATURE_SYNC reports workflow-only even when submitted as visible', async () => {
    const payload = VALID_PAYLOAD_BY_TYPE.FEATURE_SYNC as any;
    (prisma.db.report.create as jest.Mock).mockResolvedValue({
      id: 'report-fs-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'FEATURE_SYNC',
      audience: 'WORKFLOW_ONLY',
      payload,
      version: 1,
      schemaVersion: 1,
      createdAt: new Date('2026-02-16T22:30:00.000Z'),
      expiresAt: null,
      reportEntities: [],
    });

    await service.create('org-1' as any, {
      projectId: 'project-1',
      reportType: ReportType.FeatureSync,
      audience: ReportAudience.ProjectVisible,
      payload,
    });

    expect(prisma.db.report.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reportType: 'FEATURE_SYNC',
          audience: 'WORKFLOW_ONLY',
        }),
      }),
    );
  });

  it('does not hide a FEATURE_SYNC report saved visible earlier when it is updated', async () => {
    (prisma.db.report.findFirst as jest.Mock).mockResolvedValue({
      id: 'report-fs-old',
      reportType: 'FEATURE_SYNC',
      schemaVersion: 1,
      payload: VALID_PAYLOAD_BY_TYPE.FEATURE_SYNC,
    });
    (prisma.db.report.update as jest.Mock).mockResolvedValue({
      id: 'report-fs-old',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'FEATURE_SYNC',
      audience: 'PROJECT_VISIBLE',
      payload: VALID_PAYLOAD_BY_TYPE.FEATURE_SYNC,
      version: 2,
      schemaVersion: 1,
      createdAt: new Date('2026-02-16T22:30:00.000Z'),
      expiresAt: null,
      reportEntities: [],
    });

    await service.update('org-1' as any, 'report-fs-old', {
      audience: ReportAudience.ProjectVisible,
      payload: VALID_PAYLOAD_BY_TYPE.FEATURE_SYNC as any,
    });

    expect(prisma.db.report.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ audience: 'PROJECT_VISIBLE' }),
      }),
    );
  });

  it('lists a task report chain oldest first with workflow-only reports and summaries', async () => {
    (prisma.db.report.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'r3',
        reportType: 'FEATURE_SYNC_HANDOFF',
        audience: 'WORKFLOW_ONLY',
        createdAt: new Date('2026-02-03T00:00:00.000Z'),
        payload: { summary: 'handoff' },
      },
      {
        id: 'r2',
        reportType: 'FEATURE_SYNC',
        audience: 'WORKFLOW_ONLY',
        createdAt: new Date('2026-02-02T00:00:00.000Z'),
        payload: { summary: 'final' },
      },
      {
        id: 'r1',
        reportType: 'CODING_RESEARCH',
        audience: 'PROJECT_VISIBLE',
        createdAt: new Date('2026-02-01T00:00:00.000Z'),
        payload: {},
      },
    ]);

    const chain = await service.listTaskReportChain(
      'org-1' as any,
      'project-1',
      'task-1',
    );

    expect(
      chain.map((entry) => [entry.id, entry.audience, entry.summary]),
    ).toEqual([
      ['r1', 'PROJECT_VISIBLE', ''],
      ['r2', 'WORKFLOW_ONLY', 'final'],
      ['r3', 'WORKFLOW_ONLY', 'handoff'],
    ]);
    const where = (prisma.db.report.findMany as jest.Mock).mock.calls[0][0]
      .where;
    expect(JSON.stringify(where)).not.toContain('"audience"');
  });

  it('keeps PHASE_GROUNDING reports workflow-only across updates', async () => {
    const createdAt = new Date('2026-02-16T22:30:00.000Z');
    const expiresAt = new Date('2026-03-18T22:30:00.000Z');
    const groundingTouchPoints = [
      { file: 'src/index.ts', expectedOutcome: 'Export the new entry point.' },
    ];
    (prisma.db.report.findFirst as jest.Mock).mockResolvedValue({
      id: 'report-phase-grounding-1',
      reportType: 'PHASE_GROUNDING',
      schemaVersion: 1,
      payload: {
        reportType: 'PHASE_GROUNDING',
        summary: 'old grounding',
      },
    });
    (prisma.db.report.update as jest.Mock).mockResolvedValue({
      id: 'report-phase-grounding-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'PHASE_GROUNDING',
      audience: 'WORKFLOW_ONLY',
      payload: {
        reportType: 'PHASE_GROUNDING',
        summary: 'updated grounding',
        touchPoints: groundingTouchPoints,
      },
      version: 2,
      schemaVersion: 1,
      sourceExecutionId: 'exec-pg-1',
      createdAt,
      expiresAt,
      reportEntities: [],
    });

    await service.update('org-1' as any, 'report-phase-grounding-1', {
      audience: ReportAudience.ProjectVisible,
      payload: {
        reportType: 'PHASE_GROUNDING',
        summary: 'updated grounding',
        touchPoints: groundingTouchPoints,
      },
    });

    expect(prisma.db.report.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ audience: 'WORKFLOW_ONLY' }),
      }),
    );
  });

  it('preserves stored report agent metadata across payload-only updates', async () => {
    const createdAt = new Date('2026-02-16T22:30:00.000Z');
    const expiresAt = new Date('2026-03-18T22:30:00.000Z');
    (prisma.db.report.findFirst as jest.Mock).mockResolvedValue({
      reportType: 'CODING_RESEARCH',
      id: 'report-1',
      payload: {
        reportType: 'CODING_RESEARCH',
        format: 'SELF_RESEARCH',
        summary: 'old',
        __reportEnvelope: { agent: 'provider-session-1' },
      },
    });
    (prisma.db.report.update as jest.Mock).mockResolvedValue({
      id: 'report-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'CODING_RESEARCH',
      audience: 'WORKFLOW_ONLY',
      payload: {
        reportType: 'CODING_RESEARCH',
        format: 'SELF_RESEARCH',
        summary: 'updated',
        __reportEnvelope: { agent: 'provider-session-1' },
      },
      version: 2,
      schemaVersion: 1,
      sourceExecutionId: 'exec-1',
      parentReportId: null,
      createdAt,
      expiresAt,
      reportEntities: [],
    });

    const result = await service.update('org-1' as any, 'report-1', {
      payload: {
        reportType: 'CODING_RESEARCH',
        format: 'SELF_RESEARCH',
        summary: 'updated',
        analysis: 'analysis',
        frame: {},
        provenance: { discoveryCalls: [], edgesTraversed: [] },
        updates: [],
        uncertainties: [],
      },
    });

    expect(prisma.db.report.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({
            summary: 'updated',
            __reportEnvelope: { agent: 'provider-session-1' },
          }),
        }),
      }),
    );
    expect(result.agent).toBe('provider-session-1');
    expect(result.payload).toEqual({
      reportType: 'CODING_RESEARCH',
      format: 'SELF_RESEARCH',
      summary: 'updated',
    });
  });

  it('throws not found on remove when report does not exist', async () => {
    (prisma.db.report.findFirst as jest.Mock).mockResolvedValue(null);

    await expect(
      service.remove('org-1' as any, 'report-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('goalAnchor invariant', () => {
    const GOAL_ID = '5f0b7a52-6a1c-4d7c-9a47-2f5d0c3b9e11';
    const createdAt = new Date('2026-02-16T22:30:00.000Z');
    const expiresAt = new Date('2026-03-18T22:30:00.000Z');

    const goalProgressDto = (
      projectId: string | undefined,
      anchorEntityType: string = 'GOAL',
    ) => ({
      ...(projectId ? { projectId } : {}),
      reportType: ReportType.GoalProgress,
      audience: ReportAudience.WorkflowOnly,
      payload: {
        reportType: 'GOAL_PROGRESS',
        summary: 'Goal progressing.',
        text: 'Trending up.',
        goalAnchor: { entityType: anchorEntityType, entityId: GOAL_ID },
      } as any,
    });

    const stubReportCreate = () => {
      (prisma.db.report.create as jest.Mock).mockResolvedValue({
        id: 'report-1',
        organizationId: 'org-1',
        projectId: 'project-1',
        reportType: 'GOAL_PROGRESS',
        audience: 'WORKFLOW_ONLY',
        payload: {},
        version: 1,
        schemaVersion: 1,
        sourceExecutionId: null,
        parentReportId: null,
        createdAt,
        expiresAt,
        reportEntities: [],
      });
    };

    it('accepts a goalAnchor when the goal is in the same project', async () => {
      (prisma.db.task.findFirst as jest.Mock).mockResolvedValue({
        id: GOAL_ID,
        type: 'GOAL',
        projectId: 'project-1',
      });
      stubReportCreate();

      await expect(
        service.create('org-1' as any, goalProgressDto('project-1')),
      ).resolves.toMatchObject({ id: 'report-1' });

      expect(prisma.db.task.findFirst).toHaveBeenCalledWith({
        where: { id: GOAL_ID, organizationId: 'org-1', archivedAt: null },
        select: { id: true, type: true, projectId: true },
      });
      expect(prisma.db.report.create).toHaveBeenCalled();
    });

    it('rejects a goalAnchor when the goal belongs to a different project', async () => {
      (prisma.db.task.findFirst as jest.Mock).mockResolvedValue({
        id: GOAL_ID,
        type: 'GOAL',
        projectId: 'project-2',
      });

      await expect(
        service.create('org-1' as any, goalProgressDto('project-1')),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.db.report.create).not.toHaveBeenCalled();
    });

    it('rejects a goalAnchor whose task is not GOAL-typed', async () => {
      (prisma.db.task.findFirst as jest.Mock).mockResolvedValue({
        id: GOAL_ID,
        type: 'STANDARD',
        projectId: 'project-1',
      });

      await expect(
        service.create('org-1' as any, goalProgressDto('project-1')),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.db.report.create).not.toHaveBeenCalled();
    });

    it('accepts a GOAL_PROGRESS report when no goalAnchor is supplied', async () => {
      stubReportCreate();

      await expect(
        service.create('org-1' as any, {
          projectId: 'project-1',
          reportType: ReportType.GoalProgress,
          audience: ReportAudience.WorkflowOnly,
          payload: {
            reportType: 'GOAL_PROGRESS',
            summary: 'Goal progressing.',
            text: 'Trending up.',
          } as any,
        }),
      ).resolves.toMatchObject({ id: 'report-1' });

      expect(prisma.db.task.findFirst).not.toHaveBeenCalled();
      expect(prisma.db.report.create).toHaveBeenCalled();
    });
  });

  describe('parentReportId', () => {
    const createdAt = new Date('2026-02-16T22:30:00.000Z');
    const expiresAt = new Date('2026-03-18T22:30:00.000Z');

    it('creates a report with a valid parentReportId', async () => {
      (prisma.db.report.findFirst as jest.Mock).mockResolvedValue({
        id: 'parent-1',
      });
      (prisma.db.report.create as jest.Mock).mockResolvedValue({
        id: 'child-1',
        organizationId: 'org-1',
        projectId: 'project-1',
        reportType: 'CODING_RESEARCH',
        audience: 'WORKFLOW_ONLY',
        payload: { summary: 'ok' },
        version: 1,
        schemaVersion: 1,
        sourceExecutionId: null,
        parentReportId: 'parent-1',
        createdAt,
        expiresAt,
        reportEntities: [],
      });

      const result = await service.create('org-1' as any, {
        reportType: ReportType.CodingResearch,
        audience: ReportAudience.WorkflowOnly,
        payload: {
          reportType: 'CODING_RESEARCH',
          format: 'SELF_RESEARCH',
          summary: 'ok',
          analysis: 'analysis',
          frame: {},
          provenance: { discoveryCalls: [], edgesTraversed: [] },
          updates: [],
          uncertainties: [],
        },
        parentReportId: 'parent-1',
      });

      expect(prisma.db.report.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'parent-1', organizationId: 'org-1' },
        }),
      );
      expect(prisma.db.report.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            parentReportId: 'parent-1',
          }),
        }),
      );
      expect(result.parentReportId).toBe('parent-1');
    });

    it('throws 404 when creating with nonexistent parentReportId', async () => {
      (prisma.db.report.findFirst as jest.Mock).mockResolvedValue(null);

      await expect(
        service.create('org-1' as any, {
          reportType: ReportType.CodingResearch,
          audience: ReportAudience.WorkflowOnly,
          payload: {
            reportType: 'CODING_RESEARCH',
            format: 'SELF_RESEARCH',
            summary: 'ok',
            analysis: 'analysis',
            frame: {},
            provenance: { discoveryCalls: [], edgesTraversed: [] },
            updates: [],
            uncertainties: [],
          },
          parentReportId: 'nonexistent',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(prisma.db.report.create).not.toHaveBeenCalled();
    });

    it('filters reports by parentReportId', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      await service.findAll('org-1' as any, {
        parentReportId: 'parent-1',
      });

      expect(prisma.db.report.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            parentReportId: 'parent-1',
          }),
        }),
      );
    });

    it('validates parentReportId on update', async () => {
      (prisma.db.report.findFirst as jest.Mock)
        .mockResolvedValueOnce({
          id: 'report-1',
          reportType: 'CODING_RESEARCH',
        })
        .mockResolvedValueOnce({ id: 'parent-1' });
      (prisma.db.report.update as jest.Mock).mockResolvedValue({
        id: 'report-1',
        organizationId: 'org-1',
        projectId: null,
        reportType: 'CODING_RESEARCH',
        audience: 'WORKFLOW_ONLY',
        payload: { summary: 'ok' },
        version: 2,
        schemaVersion: 1,
        sourceExecutionId: null,
        parentReportId: 'parent-1',
        createdAt,
        expiresAt,
        reportEntities: [],
      });

      const result = await service.update('org-1' as any, 'report-1', {
        payload: {
          reportType: 'CODING_RESEARCH',
          format: 'SELF_RESEARCH',
          summary: 'ok',
          analysis: 'analysis',
          frame: {},
          provenance: { discoveryCalls: [], edgesTraversed: [] },
          updates: [],
          uncertainties: [],
        },
        parentReportId: 'parent-1',
      });

      expect(result.parentReportId).toBe('parent-1');
    });

    it('throws 404 when updating with nonexistent parentReportId', async () => {
      (prisma.db.report.findFirst as jest.Mock)
        .mockResolvedValueOnce({
          id: 'report-1',
          reportType: 'CODING_RESEARCH',
          format: 'SELF_RESEARCH',
        })
        .mockResolvedValueOnce(null);

      await expect(
        service.update('org-1' as any, 'report-1', {
          payload: {
            reportType: 'CODING_RESEARCH',
            format: 'SELF_RESEARCH',
            summary: 'ok',
            analysis: 'analysis',
            frame: {},
            provenance: { discoveryCalls: [], edgesTraversed: [] },
            updates: [],
            uncertainties: [],
          },
          parentReportId: 'nonexistent',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(prisma.db.report.update).not.toHaveBeenCalled();
    });

    it('rejects self-referential parentReportId on update', async () => {
      (prisma.db.report.findFirst as jest.Mock).mockResolvedValue({
        id: 'report-1',
        reportType: 'FEATURE_TREE_ANALYSIS',
        schemaVersion: 1,
      });

      await expect(
        service.update('org-1' as any, 'report-1', {
          payload: {
            reportType: 'CODING_RESEARCH',
            format: 'SELF_RESEARCH',
            summary: 'ok',
            analysis: 'analysis',
            frame: {},
            provenance: { discoveryCalls: [], edgesTraversed: [] },
            updates: [],
            uncertainties: [],
          },
          parentReportId: 'report-1',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.db.report.update).not.toHaveBeenCalled();
    });
  });

  describe('entity name resolution', () => {
    const createdAt = new Date('2026-02-16T22:30:00.000Z');
    const expiresAt = new Date('2026-03-18T22:30:00.000Z');

    const mockReport = {
      id: 'report-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'CODING_RESEARCH',
      audience: 'WORKFLOW_ONLY',
      payload: { summary: 'ok' },
      version: 1,
      schemaVersion: 1,
      sourceExecutionId: null,
      parentReportId: null,
      createdAt,
      expiresAt,
      reportEntities: [
        {
          id: 'ent-1',
          entityType: 'TASK',
          entityId: 'task-1',
          relation: 'PRIMARY',
          createdAt,
        },
        {
          id: 'ent-2',
          entityType: 'DESIGN_DOC',
          entityId: 'dd-1',
          relation: 'CONTEXT',
          createdAt,
        },
      ],
    };

    it('populates displayName on entities from the registry', async () => {
      (prisma.db.report.findFirst as jest.Mock).mockResolvedValue(mockReport);
      entityRegistryService.getEntitiesByIds.mockResolvedValue([
        {
          entityId: 'task-1',
          entityType: 'TASK',
          entityName: 'Implement auth',
        },
        {
          entityId: 'dd-1',
          entityType: 'DESIGN_DOC',
          entityName: 'Auth Design',
        },
      ]);

      const result = await service.findOne('org-1' as any, 'report-1');

      expect(entityRegistryService.getEntitiesByIds).toHaveBeenCalledWith({
        organizationId: 'org-1',
        entities: [
          { entityId: 'task-1', entityType: 'TASK' },
          { entityId: 'dd-1', entityType: 'DESIGN_DOC' },
        ],
      });
      expect(result.entities[0]!.displayName).toBe('Implement auth');
      expect(result.entities[1]!.displayName).toBe('Auth Design');
    });

    it('returns undefined displayName when registry has no name', async () => {
      (prisma.db.report.findFirst as jest.Mock).mockResolvedValue(mockReport);
      entityRegistryService.getEntitiesByIds.mockResolvedValue([
        { entityId: 'task-1', entityType: 'TASK', entityName: undefined },
      ]);

      const result = await service.findOne('org-1' as any, 'report-1');

      expect(result.entities[0]!.displayName).toBeUndefined();
      expect(result.entities[1]!.displayName).toBeUndefined();
    });

    it('gracefully handles registry failure without blocking report retrieval', async () => {
      (prisma.db.report.findFirst as jest.Mock).mockResolvedValue(mockReport);
      entityRegistryService.getEntitiesByIds.mockRejectedValue(
        new Error('connection refused'),
      );

      const result = await service.findOne('org-1' as any, 'report-1');

      expect(result.id).toBe('report-1');
      expect(result.entities[0]!.displayName).toBeUndefined();
      expect(result.entities[1]!.displayName).toBeUndefined();
    });

    it('resolves names across multiple reports in findAll', async () => {
      const report2 = {
        ...mockReport,
        id: 'report-2',
        reportEntities: [
          {
            id: 'ent-3',
            entityType: 'TASK',
            entityId: 'task-1',
            relation: 'CONTEXT',
            createdAt,
          },
        ],
      };
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([
        mockReport,
        report2,
      ]);
      entityRegistryService.getEntitiesByIds.mockResolvedValue([
        {
          entityId: 'task-1',
          entityType: 'TASK',
          entityName: 'Implement auth',
        },
        {
          entityId: 'dd-1',
          entityType: 'DESIGN_DOC',
          entityName: 'Auth Design',
        },
      ]);

      const results = await service.findAll('org-1' as any);

      expect(entityRegistryService.getEntitiesByIds).toHaveBeenCalledTimes(1);
      expect(results[0]!.entities[0]!.displayName).toBe('Implement auth');
      expect(results[0]!.entities[1]!.displayName).toBe('Auth Design');
      expect(results[1]!.entities[0]!.displayName).toBe('Implement auth');
    });
  });

  describe('loadReportsForMessageIds', () => {
    const createdAt = new Date('2026-02-16T22:30:00.000Z');
    const expiresAt = new Date('2026-03-18T22:30:00.000Z');

    const baseReport = {
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType: 'CODING_RESEARCH',
      audience: 'WORKFLOW_ONLY',
      payload: { summary: 'ok' },
      version: 1,
      schemaVersion: 1,
      sourceExecutionId: null,
      parentReportId: null,
      createdAt,
      expiresAt,
    };

    it('returns an empty map when no message ids are supplied (no DB hit)', async () => {
      const result = await service.loadReportsForMessageIds('org-1' as any, []);

      expect(result.size).toBe(0);
      expect(prisma.db.report.findMany).not.toHaveBeenCalled();
    });

    it('groups reports by any linked message relation, scoped to the org', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([
        {
          ...baseReport,
          id: 'report-A',
          reportEntities: [
            {
              id: 'ent-A1',
              entityType: 'MESSAGE',
              entityId: 'msg-1',
              relation: 'CONTEXT',
              createdAt,
            },
          ],
        },
        {
          ...baseReport,
          id: 'report-B',
          reportEntities: [
            {
              id: 'ent-B1',
              entityType: 'MESSAGE',
              entityId: 'msg-2',
              relation: 'CONTEXT',
              createdAt,
            },
            {
              id: 'ent-B2',
              entityType: 'TASK',
              entityId: 'task-99',
              relation: 'PRIMARY',
              createdAt,
            },
          ],
        },
        {
          ...baseReport,
          id: 'report-C',
          reportEntities: [
            {
              id: 'ent-C1',
              entityType: 'MESSAGE',
              entityId: 'msg-3',
              relation: 'PRIMARY',
              createdAt,
            },
          ],
        },
      ]);

      const result = await service.loadReportsForMessageIds('org-1' as any, [
        'msg-1',
        'msg-2',
        'msg-3',
      ]);

      expect(prisma.db.report.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            organizationId: 'org-1',
            reportEntities: {
              some: {
                entityType: 'MESSAGE',
                entityId: { in: ['msg-1', 'msg-2', 'msg-3'] },
              },
            },
          }),
        }),
      );
      expect(result.get('msg-1')?.map((r) => r.id)).toEqual(['report-A']);
      expect(result.get('msg-2')?.map((r) => r.id)).toEqual(['report-B']);
      expect(result.get('msg-3')?.map((r) => r.id)).toEqual(['report-C']);
    });

    it('places a single report in every requested message bucket it links to', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([
        {
          ...baseReport,
          id: 'report-X',
          reportEntities: [
            {
              id: 'ent-X1',
              entityType: 'MESSAGE',
              entityId: 'msg-1',
              relation: 'CONTEXT',
              createdAt,
            },
            {
              id: 'ent-X2',
              entityType: 'MESSAGE',
              entityId: 'msg-2',
              relation: 'CONTEXT',
              createdAt,
            },
            {
              id: 'ent-X3',
              entityType: 'MESSAGE',
              entityId: 'msg-not-requested',
              relation: 'CONTEXT',
              createdAt,
            },
          ],
        },
      ]);

      const result = await service.loadReportsForMessageIds('org-1' as any, [
        'msg-1',
        'msg-2',
      ]);

      expect(result.get('msg-1')?.map((r) => r.id)).toEqual(['report-X']);
      expect(result.get('msg-2')?.map((r) => r.id)).toEqual(['report-X']);
      expect(result.has('msg-not-requested')).toBe(false);
    });

    it('dedupes input messageIds when querying', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      await service.loadReportsForMessageIds('org-1' as any, [
        'msg-1',
        'msg-1',
        'msg-2',
      ]);

      const findManyArg = (prisma.db.report.findMany as jest.Mock).mock
        .calls[0]![0];
      expect(findManyArg.where.reportEntities.some.entityId.in).toEqual([
        'msg-1',
        'msg-2',
      ]);
    });

    it('restricts the query to user-facing audiences (allow-list)', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      await service.loadReportsForMessageIds('org-1' as any, ['msg-1']);

      const findManyArg = (prisma.db.report.findMany as jest.Mock).mock
        .calls[0]![0];
      expect(findManyArg.where.audience).toEqual({
        in: ['PROJECT_VISIBLE', 'ORGANIZATION_VISIBLE'],
      });
    });

    it('returns only user-facing reports in the per-message buckets when audiences are mixed', async () => {
      (prisma.db.report.findMany as jest.Mock).mockImplementation(
        ({ where }) => {
          const seeded = [
            {
              ...baseReport,
              id: 'report-internal',
              audience: 'WORKFLOW_ONLY',
              reportEntities: [
                {
                  id: 'ent-internal',
                  entityType: 'MESSAGE',
                  entityId: 'msg-1',
                  relation: 'CONTEXT',
                  createdAt,
                },
              ],
            },
            {
              ...baseReport,
              id: 'report-project',
              audience: 'PROJECT_VISIBLE',
              reportEntities: [
                {
                  id: 'ent-project',
                  entityType: 'MESSAGE',
                  entityId: 'msg-1',
                  relation: 'CONTEXT',
                  createdAt,
                },
              ],
            },
            {
              ...baseReport,
              id: 'report-org',
              audience: 'ORGANIZATION_VISIBLE',
              reportEntities: [
                {
                  id: 'ent-org',
                  entityType: 'MESSAGE',
                  entityId: 'msg-1',
                  relation: 'CONTEXT',
                  createdAt,
                },
              ],
            },
          ];
          return Promise.resolve(
            seeded.filter((r) => where.audience.in.includes(r.audience)),
          );
        },
      );

      const result = await service.loadReportsForMessageIds('org-1' as any, [
        'msg-1',
      ]);

      expect(result.get('msg-1')?.map((r) => r.id)).toEqual([
        'report-project',
        'report-org',
      ]);
    });

    it('produces no bucket for a message whose only linked report is WORKFLOW_ONLY', async () => {
      (prisma.db.report.findMany as jest.Mock).mockImplementation(
        ({ where }) => {
          const seeded = [
            {
              ...baseReport,
              id: 'report-internal',
              audience: 'WORKFLOW_ONLY',
              reportEntities: [
                {
                  id: 'ent-internal',
                  entityType: 'MESSAGE',
                  entityId: 'msg-1',
                  relation: 'CONTEXT',
                  createdAt,
                },
              ],
            },
          ];
          return Promise.resolve(
            seeded.filter((r) => where.audience.in.includes(r.audience)),
          );
        },
      );

      const result = await service.loadReportsForMessageIds('org-1' as any, [
        'msg-1',
      ]);

      expect(result.has('msg-1')).toBe(false);
      expect(result.size).toBe(0);
    });
  });

  describe('listSummariesByEntity', () => {
    const createdAt = new Date('2026-04-26T12:00:00.000Z');

    it('filters project-knowledge reports by entityId and maps to ReportSummaryDto', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'report-1',
          reportType: 'IMPLEMENT',
          sourceExecutionId: 'exec-1',
          createdAt,
        },
        {
          id: 'report-2',
          reportType: 'PLAN',
          sourceExecutionId: null,
          createdAt,
        },
      ]);

      const result = await service.listSummariesByEntity(
        'org-1' as any,
        'entity-1',
      );

      expect(prisma.db.report.findMany).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          ragEnabled: true,
          reportEntities: { some: { entityId: 'entity-1' } },
        },
        select: {
          id: true,
          reportType: true,
          sourceExecutionId: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      });
      expect(result).toEqual([
        {
          id: 'report-1',
          reportType: ReportType.Implement,
          sourceExecution: 'exec-1',
          createdAt: createdAt.toISOString(),
        },
        {
          id: 'report-2',
          reportType: ReportType.Plan,
          sourceExecution: null,
          createdAt: createdAt.toISOString(),
        },
      ]);
    });

    it('applies the reportType filter when supplied', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      await service.listSummariesByEntity(
        'org-1' as any,
        'entity-1',
        ReportType.Implement,
      );

      const findManyArg = (prisma.db.report.findMany as jest.Mock).mock
        .calls[0]![0];
      expect(findManyArg.where.reportType).toBe('IMPLEMENT');
      expect(findManyArg.where.reportEntities.some).toEqual({
        entityId: 'entity-1',
      });
    });

    it('returns an empty array when no reports match', async () => {
      (prisma.db.report.findMany as jest.Mock).mockResolvedValue([]);

      const result = await service.listSummariesByEntity(
        'org-1' as any,
        'entity-1',
      );

      expect(result).toEqual([]);
    });

    it('rejects an invalid reportType', async () => {
      await expect(
        service.listSummariesByEntity(
          'org-1' as any,
          'entity-1',
          'NOT_A_REPORT_TYPE',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.db.report.findMany).not.toHaveBeenCalled();
    });
  });

  describe('PROJECT_REPORT submission', () => {
    const projectId = projectReportPayload.scope.projectId;
    const buildService = () => {
      const projectReportRequests = {
        assertReportSubmissionInTransaction: jest.fn(),
        completeInTransaction: jest.fn(),
        fail: jest.fn(),
      };
      return {
        projectReportRequests,
        service: new ReportService(
          prisma as any,
          eventPublisher as any,
          entityRegistryService as any,
          flowExecutionService as any,
          nodeExecutionService as any,
          projectReportRequests as any,
        ),
      };
    };
    const submit = (reportService: ReportService) =>
      reportService.create(
        'org-1' as any,
        {
          projectId,
          reportType: ReportType.ProjectReport,
          audience: ReportAudience.ProjectVisible,
          sourceExecutionId: 'agent-session-1',
          payload: projectReportPayload as any,
        },
        'conversation-1',
        'user-1' as any,
      );

    it('leaves the attempt running after a rejected submission so the agent can resubmit', async () => {
      const { service: reportService, projectReportRequests } = buildService();
      const createdAt = new Date('2026-09-28T02:00:00.000Z');
      (prisma.db.report.create as jest.Mock)
        .mockRejectedValueOnce(
          new BadRequestException('linkedEntities references a missing task'),
        )
        .mockResolvedValueOnce({
          id: 'report-1',
          organizationId: 'org-1',
          projectId,
          reportType: 'PROJECT_REPORT',
          audience: 'PROJECT_VISIBLE',
          payload: projectReportPayload,
          version: 1,
          schemaVersion: 1,
          sourceExecutionId: 'agent-session-1',
          parentReportId: null,
          createdAt,
          expiresAt: new Date('2026-10-28T02:00:00.000Z'),
          reportEntities: [],
        });

      await expect(submit(reportService)).rejects.toThrow(BadRequestException);
      expect(
        projectReportRequests.completeInTransaction,
      ).not.toHaveBeenCalled();
      expect(projectReportRequests.fail).not.toHaveBeenCalled();

      await submit(reportService);
      expect(projectReportRequests.completeInTransaction).toHaveBeenCalledWith(
        prisma.db,
        'report-1',
        'org-1',
        projectId,
        'agent-session-1',
        projectReportPayload,
      );
      expect(projectReportRequests.fail).not.toHaveBeenCalled();
    });
  });

  describe('linkedEntities', () => {
    const createdAt = new Date('2026-02-16T22:30:00.000Z');
    const expiresAt = new Date('2026-03-18T22:30:00.000Z');

    it('materializes one PRIMARY row plus one CONTEXT row per typed linked entity', async () => {
      (prisma.db.report.create as jest.Mock).mockResolvedValue({
        id: 'report-1',
        organizationId: 'org-1',
        projectId: 'project-1',
        reportType: 'FEATURE_TREE_ANALYSIS',
        audience: 'PROJECT_VISIBLE',
        payload: { summary: 'ok' },
        version: 1,
        schemaVersion: 1,
        sourceExecutionId: null,
        parentReportId: null,
        createdAt,
        expiresAt,
        reportEntities: [
          {
            id: 'ent-1',
            entityType: 'TASK',
            entityId: 'task-1',
            relation: 'PRIMARY',
            createdAt,
          },
          {
            id: 'ent-2',
            entityType: 'TASK',
            entityId: 'task-2',
            relation: 'CONTEXT',
            createdAt,
          },
        ],
      });

      const result = await service.create('org-1' as any, {
        projectId: 'project-1',
        reportType: ReportType.FeatureTreeAnalysis,
        audience: ReportAudience.ProjectVisible,
        payload: {
          reportType: 'FEATURE_TREE_ANALYSIS',
          summary: 'ok',
          text: 'body',
        } as any,
        entities: [
          {
            entityType: ReportRelatedEntityType.Task,
            entityId: 'task-1',
            relation: ReportEntityRelation.Primary,
          },
        ],
        linkedEntities: [
          { entityType: ReportRelatedEntityType.Task, entityId: 'task-2' },
        ],
      });

      expect(entityRegistryService.getEntitiesByIds).not.toHaveBeenCalled();
      const createArg = (prisma.db.report.create as jest.Mock).mock
        .calls[0]![0];
      expect(createArg.data.reportEntities.create).toEqual([
        {
          entityType: 'TASK',
          entityId: 'task-1',
          relation: 'PRIMARY',
        },
        {
          entityType: 'TASK',
          entityId: 'task-2',
          relation: 'CONTEXT',
        },
      ]);
      expect(result.linkedEntities).toEqual([
        { entityType: ReportRelatedEntityType.Task, entityId: 'task-2' },
      ]);
    });

    it('dedupes a linked entity against a caller-supplied CONTEXT entity with the same (entityType, entityId, relation)', async () => {
      (prisma.db.report.create as jest.Mock).mockResolvedValue({
        id: 'report-1',
        organizationId: 'org-1',
        projectId: 'project-1',
        reportType: 'FEATURE_TREE_ANALYSIS',
        audience: 'PROJECT_VISIBLE',
        payload: { summary: 'ok' },
        version: 1,
        schemaVersion: 1,
        sourceExecutionId: null,
        parentReportId: null,
        createdAt,
        expiresAt,
        reportEntities: [
          {
            id: 'ent-1',
            entityType: 'TASK',
            entityId: 'task-2',
            relation: 'CONTEXT',
            createdAt,
          },
        ],
      });

      await service.create('org-1' as any, {
        projectId: 'project-1',
        reportType: ReportType.FeatureTreeAnalysis,
        audience: ReportAudience.ProjectVisible,
        payload: {
          reportType: 'FEATURE_TREE_ANALYSIS',
          summary: 'ok',
          text: 'body',
        } as any,
        entities: [
          {
            entityType: ReportRelatedEntityType.Task,
            entityId: 'task-2',
            relation: ReportEntityRelation.Context,
          },
        ],
        linkedEntities: [
          { entityType: ReportRelatedEntityType.Task, entityId: 'task-2' },
        ],
      });

      const createArg = (prisma.db.report.create as jest.Mock).mock
        .calls[0]![0];
      expect(createArg.data.reportEntities.create).toEqual([
        { entityType: 'TASK', entityId: 'task-2', relation: 'CONTEXT' },
      ]);
    });

    it('does not call the registry when linkedEntities is omitted; preserves PRIMARY-only behavior', async () => {
      (prisma.db.report.create as jest.Mock).mockResolvedValue({
        id: 'report-1',
        organizationId: 'org-1',
        projectId: 'project-1',
        reportType: 'CODING_RESEARCH',
        audience: 'WORKFLOW_ONLY',
        payload: { summary: 'ok' },
        version: 1,
        schemaVersion: 1,
        sourceExecutionId: null,
        parentReportId: null,
        createdAt,
        expiresAt,
        reportEntities: [
          {
            id: 'ent-1',
            entityType: 'TASK',
            entityId: 'task-1',
            relation: 'PRIMARY',
            createdAt,
          },
        ],
      });

      const result = await service.create('org-1' as any, {
        projectId: 'project-1',
        reportType: ReportType.CodingResearch,
        audience: ReportAudience.WorkflowOnly,
        payload: {
          reportType: 'CODING_RESEARCH',
          format: 'SELF_RESEARCH',
          summary: 'ok',
          analysis: 'analysis',
          frame: {},
          provenance: { discoveryCalls: [], edgesTraversed: [] },
          updates: [],
          uncertainties: [],
        },
        entities: [
          {
            entityType: ReportRelatedEntityType.Task,
            entityId: 'task-1',
            relation: ReportEntityRelation.Primary,
          },
        ],
      });

      expect(entityRegistryService.getEntitiesByIds).not.toHaveBeenCalled();
      expect(result.linkedEntities).toBeUndefined();
    });

    it('populates linkedEntities on the read dto from existing CONTEXT rows and omits the field when there are none', async () => {
      const reportWithContext = {
        id: 'report-1',
        organizationId: 'org-1',
        projectId: 'project-1',
        reportType: 'FEATURE_TREE_ANALYSIS',
        audience: 'PROJECT_VISIBLE',
        payload: { summary: 'ok' },
        version: 1,
        schemaVersion: 1,
        sourceExecutionId: null,
        parentReportId: null,
        createdAt,
        expiresAt,
        reportEntities: [
          {
            id: 'ent-1',
            entityType: 'TASK',
            entityId: 'task-1',
            relation: 'PRIMARY',
            createdAt,
          },
          {
            id: 'ent-2',
            entityType: 'TASK',
            entityId: 'task-2',
            relation: 'CONTEXT',
            createdAt,
          },
          {
            id: 'ent-3',
            entityType: 'DESIGN_DOC',
            entityId: 'doc-3',
            relation: 'CONTEXT',
            createdAt,
          },
        ],
      };
      (prisma.db.report.findFirst as jest.Mock).mockResolvedValueOnce(
        reportWithContext,
      );

      const withContext = await service.findOne('org-1' as any, 'report-1');
      expect(withContext.linkedEntities).toEqual([
        { entityType: ReportRelatedEntityType.Task, entityId: 'task-2' },
        { entityType: ReportRelatedEntityType.DesignDoc, entityId: 'doc-3' },
      ]);

      (prisma.db.report.findFirst as jest.Mock).mockResolvedValueOnce({
        ...reportWithContext,
        reportEntities: [
          {
            id: 'ent-1',
            entityType: 'TASK',
            entityId: 'task-1',
            relation: 'PRIMARY',
            createdAt,
          },
        ],
      });

      const primaryOnly = await service.findOne('org-1' as any, 'report-1');
      expect(primaryOnly.linkedEntities).toBeUndefined();
    });

    it('on update with linkedEntities and replace-entities, folds typed CONTEXT rows into entityCreates', async () => {
      (prisma.db.report.findFirst as jest.Mock).mockResolvedValue({
        id: 'report-1',
        reportType: 'FEATURE_TREE_ANALYSIS',
        schemaVersion: 1,
      });
      (prisma.db.report.update as jest.Mock).mockResolvedValue({
        id: 'report-1',
        organizationId: 'org-1',
        projectId: 'project-1',
        reportType: 'FEATURE_TREE_ANALYSIS',
        audience: 'PROJECT_VISIBLE',
        payload: { summary: 'updated' },
        version: 2,
        schemaVersion: 1,
        sourceExecutionId: null,
        parentReportId: null,
        createdAt,
        expiresAt,
        reportEntities: [
          {
            id: 'ent-1',
            entityType: 'TASK',
            entityId: 'task-1',
            relation: 'PRIMARY',
            createdAt,
          },
          {
            id: 'ent-2',
            entityType: 'TASK',
            entityId: 'task-2',
            relation: 'CONTEXT',
            createdAt,
          },
        ],
      });

      const result = await service.update('org-1' as any, 'report-1', {
        payload: {
          reportType: 'FEATURE_TREE_ANALYSIS',
          summary: 'updated',
          text: 'body',
        } as any,
        entities: [
          {
            entityType: ReportRelatedEntityType.Task,
            entityId: 'task-1',
            relation: ReportEntityRelation.Primary,
          },
        ],
        linkedEntities: [
          { entityType: ReportRelatedEntityType.Task, entityId: 'task-2' },
        ],
      });

      expect(entityRegistryService.getEntitiesByIds).not.toHaveBeenCalled();
      const updateArg = (prisma.db.report.update as jest.Mock).mock
        .calls[0]![0];
      expect(updateArg.data.reportEntities.deleteMany).toEqual({});
      expect(updateArg.data.reportEntities.create).toEqual([
        { entityType: 'TASK', entityId: 'task-1', relation: 'PRIMARY' },
        { entityType: 'TASK', entityId: 'task-2', relation: 'CONTEXT' },
      ]);
      expect(result.linkedEntities).toEqual([
        { entityType: ReportRelatedEntityType.Task, entityId: 'task-2' },
      ]);
    });

    it('on update with linkedEntities and no replace-entities, appends new CONTEXT rows without deleting existing ones', async () => {
      (prisma.db.report.findFirst as jest.Mock).mockResolvedValue({
        id: 'report-1',
        reportType: 'FEATURE_TREE_ANALYSIS',
        schemaVersion: 1,
      });
      (prisma.db.report.update as jest.Mock).mockResolvedValue({
        id: 'report-1',
        organizationId: 'org-1',
        projectId: 'project-1',
        reportType: 'FEATURE_TREE_ANALYSIS',
        audience: 'PROJECT_VISIBLE',
        payload: { summary: 'updated' },
        version: 2,
        schemaVersion: 1,
        sourceExecutionId: null,
        parentReportId: null,
        createdAt,
        expiresAt,
        // Pre-existing row already on the report (task-2 is a duplicate).
        reportEntities: [
          {
            id: 'ent-1',
            entityType: 'TASK',
            entityId: 'task-2',
            relation: 'CONTEXT',
            createdAt,
          },
        ],
      });
      (prisma.db.reportEntity.createMany as jest.Mock).mockResolvedValue({
        count: 1,
      });
      (prisma.db.report.findUnique as jest.Mock).mockResolvedValue({
        id: 'report-1',
        organizationId: 'org-1',
        projectId: 'project-1',
        reportType: 'FEATURE_TREE_ANALYSIS',
        audience: 'PROJECT_VISIBLE',
        payload: { summary: 'updated' },
        version: 2,
        schemaVersion: 1,
        sourceExecutionId: null,
        parentReportId: null,
        createdAt,
        expiresAt,
        reportEntities: [
          {
            id: 'ent-1',
            entityType: 'TASK',
            entityId: 'task-2',
            relation: 'CONTEXT',
            createdAt,
          },
          {
            id: 'ent-2',
            entityType: 'DESIGN_DOC',
            entityId: 'doc-3',
            relation: 'CONTEXT',
            createdAt,
          },
        ],
      });

      const result = await service.update('org-1' as any, 'report-1', {
        payload: {
          reportType: 'FEATURE_TREE_ANALYSIS',
          summary: 'updated',
          text: 'body',
        } as any,
        linkedEntities: [
          { entityType: ReportRelatedEntityType.Task, entityId: 'task-2' },
          { entityType: ReportRelatedEntityType.DesignDoc, entityId: 'doc-3' },
        ],
      });

      const updateArg = (prisma.db.report.update as jest.Mock).mock
        .calls[0]![0];
      // Replace-entities path was NOT taken.
      expect(updateArg.data.reportEntities).toBeUndefined();
      // Only the missing row was appended.
      expect(prisma.db.reportEntity.createMany).toHaveBeenCalledWith({
        data: [
          {
            reportId: 'report-1',
            entityType: 'DESIGN_DOC',
            entityId: 'doc-3',
            relation: 'CONTEXT',
          },
        ],
      });
      expect(result.linkedEntities).toEqual([
        { entityType: ReportRelatedEntityType.Task, entityId: 'task-2' },
        { entityType: ReportRelatedEntityType.DesignDoc, entityId: 'doc-3' },
      ]);
    });
  });

  describe('deleteReportsAttachedToEntity', () => {
    const { EntityType } = require('@prisma/client');

    it('deletes only reports with AGENT_SESSION link to the deleted session', async () => {
      (prisma.db.report.deleteMany as jest.Mock).mockResolvedValue({
        count: 2,
      });

      const deletedCount = await service.deleteReportsAttachedToEntity({
        organizationId: 'org-1' as any,
        entityId: 'agent-session-1',
        entityType: EntityType.AGENT_SESSION,
        projectId: 'project-1',
      });

      expect(prisma.db.report.deleteMany).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          reportEntities: {
            some: {
              entityType: 'AGENT_SESSION',
              entityId: 'agent-session-1',
            },
          },
        },
      });
      expect(deletedCount).toBe(2);
    });

    it('deletes only reports with TASK link to the archived task', async () => {
      (prisma.db.report.deleteMany as jest.Mock).mockResolvedValue({
        count: 3,
      });

      const deletedCount = await service.deleteReportsAttachedToEntity({
        organizationId: 'org-1' as any,
        entityId: 'task-1',
        entityType: EntityType.TASK,
        projectId: 'project-1',
      });

      expect(prisma.db.report.deleteMany).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          reportEntities: {
            some: {
              entityType: 'TASK',
              entityId: 'task-1',
            },
          },
        },
      });
      expect(deletedCount).toBe(3);
    });

    it('does not delete reports linked to other entities of the same type', async () => {
      (prisma.db.report.deleteMany as jest.Mock).mockResolvedValue({
        count: 1,
      });

      const deletedCount = await service.deleteReportsAttachedToEntity({
        organizationId: 'org-1' as any,
        entityId: 'agent-session-1',
        entityType: EntityType.AGENT_SESSION,
        projectId: 'project-1',
      });

      const deleteCallArg = (prisma.db.report.deleteMany as jest.Mock).mock
        .calls[0]![0];
      expect(deleteCallArg.where.reportEntities.some.entityId).toBe(
        'agent-session-1',
      );
      expect(deleteCallArg.where.reportEntities.some.entityType).toBe(
        'AGENT_SESSION',
      );
      expect(deletedCount).toBe(1);
    });

    it('handles no-matching-reports case gracefully (idempotent)', async () => {
      (prisma.db.report.deleteMany as jest.Mock).mockResolvedValue({
        count: 0,
      });

      const deletedCount = await service.deleteReportsAttachedToEntity({
        organizationId: 'org-1' as any,
        entityId: 'nonexistent-session',
        entityType: EntityType.AGENT_SESSION,
        projectId: 'project-1',
      });

      expect(deletedCount).toBe(0);
    });

    it('is idempotent on repeated calls with same entityId', async () => {
      (prisma.db.report.deleteMany as jest.Mock).mockResolvedValue({
        count: 0,
      });

      await service.deleteReportsAttachedToEntity({
        organizationId: 'org-1' as any,
        entityId: 'session-1',
        entityType: EntityType.AGENT_SESSION,
        projectId: 'project-1',
      });

      await service.deleteReportsAttachedToEntity({
        organizationId: 'org-1' as any,
        entityId: 'session-1',
        entityType: EntityType.AGENT_SESSION,
        projectId: 'project-1',
      });

      expect(prisma.db.report.deleteMany).toHaveBeenCalledTimes(2);
      const deleteCallArg = (prisma.db.report.deleteMany as jest.Mock).mock
        .calls[1]![0];
      expect(deleteCallArg.where.reportEntities.some.entityId).toBe(
        'session-1',
      );
    });

    it('works without projectId when provided', async () => {
      (prisma.db.report.deleteMany as jest.Mock).mockResolvedValue({
        count: 1,
      });

      await service.deleteReportsAttachedToEntity({
        organizationId: 'org-1' as any,
        entityId: 'agent-session-1',
        entityType: EntityType.AGENT_SESSION,
        projectId: undefined,
      });

      expect(prisma.db.report.deleteMany).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          reportEntities: {
            some: {
              entityType: 'AGENT_SESSION',
              entityId: 'agent-session-1',
            },
          },
        },
      });
    });
  });
});
