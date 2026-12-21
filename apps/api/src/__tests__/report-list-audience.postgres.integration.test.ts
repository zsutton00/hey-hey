import { randomUUID } from 'node:crypto';
import {
  type ImplementReportPayload,
  type PhaseGroundingReportPayload,
  ReportAudience,
  ReportRelatedEntityType,
  ReportSortOrder,
  ReportType,
} from '@hey-hey/contracts/api/models';
import { BadRequestException } from '@nestjs/common';
import { ProjectAccessService } from '../auth/services/project-access.service';
import {
  ProjectReportsController,
  ReportController,
} from '../controllers/report.controller';
import { PrismaService } from '../prisma/prisma.service';
import { EntityRegistryService } from '../services/entity-registry/entity-registry.service';
import { ReportService } from '../services/reports/report.service';
import { ChangeCommitRequestService } from '../services/reports/change-commit-request.service';
import { AgentSessionCurrentStateReadService } from '../services/agent-session-current-state-read.service';
import { REVIEW_REPORT_V4 } from '../services/reports/__tests__/report-payload.fixtures';
import { OrganizationId } from '../types';
import { createMockDomainEventPublisher } from '../utils/testUtils';
import {
  InMemoryPostgres,
  startInMemoryPostgres,
} from './helpers/in-memory-postgres';

// Exercise the controllers, report queries and DTO mapping against the shipped
// migrations and real PostgreSQL. Only event publication is stubbed.
jest.setTimeout(180_000);

describe('User-facing session report audiences', () => {
  const previousDatabaseUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID() as OrganizationId;
  const userId = randomUUID();
  const sessionId = randomUUID();
  const projectId = randomUUID();
  let database: InMemoryPostgres | undefined;
  let prisma: PrismaService;
  let controller: ReportController;
  let projectController: ProjectReportsController;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    const service = new ReportService(
      prisma,
      createMockDomainEventPublisher(),
      new EntityRegistryService(prisma),
    );
    controller = new ReportController(
      new ProjectAccessService(prisma),
      service,
    );
    projectController = new ProjectReportsController(
      service,
      new ChangeCommitRequestService(
        prisma,
        new AgentSessionCurrentStateReadService(prisma),
        new EntityRegistryService(prisma),
      ),
    );

    await prisma.db.organization.create({
      data: {
        id: organizationId,
        name: 'Reports',
        slug: `r-${organizationId}`,
      },
    });
    await prisma.db.user.create({
      data: {
        id: userId,
        email: `${userId}@example.test`,
        name: 'Report viewer',
        passwordHash: 'unused',
        memberships: { create: { organizationId, role: 'MEMBER' } },
      },
    });
    await prisma.db.project.create({
      data: {
        id: projectId,
        organizationId,
        name: 'Private session reports',
        members: { create: { userId, role: 'MEMBER' } },
      },
    });
    await prisma.db.agentSession.create({
      data: {
        id: sessionId,
        organizationId,
        projectId,
        userId,
        title: 'Session with published output and internal grounding',
        sessionDate: new Date(),
      },
    });

    for (const [index, audience] of [
      ReportAudience.ProjectVisible,
      ReportAudience.OrganizationVisible,
      ReportAudience.WorkflowOnly,
    ].entries()) {
      await prisma.db.report.create({
        data: {
          organizationId,
          projectId,
          audience,
          reportType:
            audience === 'WORKFLOW_ONLY' ? 'PHASE_GROUNDING' : 'IMPLEMENT',
          payload:
            audience === 'WORKFLOW_ONLY'
              ? ({
                  reportType: 'PHASE_GROUNDING',
                  summary: 'Internal grounding',
                  touchPoints: [
                    {
                      file: 'src/private.ts',
                      expectedOutcome: 'Internal work',
                    },
                  ],
                } satisfies PhaseGroundingReportPayload)
              : ({
                  reportType: 'IMPLEMENT',
                  summary: 'Published implementation result',
                  filesChanged: ['src/private.ts'],
                } satisfies ImplementReportPayload),
          createdAt: new Date(Date.UTC(2026, 10, 13, 0, index)),
          reportEntities: {
            create: {
              entityType: 'AGENT_SESSION',
              entityId: sessionId,
              relation: 'CONTEXT',
            },
          },
        },
      });
    }
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await database?.close();
    if (previousDatabaseUrl === undefined) {
      delete process.env.PROJECT_DATABASE_URL;
    } else {
      process.env.PROJECT_DATABASE_URL = previousDatabaseUrl;
    }
  });

  const readSessionReports = (
    audience?: ReportAudience,
    limit?: string,
    reportType?: ReportType,
    after?: { createdAt: string; id: string },
    session = sessionId,
    sortOrder?: ReportSortOrder,
  ) =>
    controller.findAll(
      userId,
      organizationId,
      projectId,
      reportType,
      audience,
      undefined,
      ReportRelatedEntityType.AgentSession,
      session,
      undefined,
      undefined,
      undefined,
      limit,
      undefined,
      sortOrder,
      undefined,
      after?.createdAt,
      after?.id,
    );

  it('returns both visible audiences without internal reports, filtering before pagination', async () => {
    const reports = await readSessionReports();
    expect(reports.map((report) => report.audience)).toEqual([
      'ORGANIZATION_VISIBLE',
      'PROJECT_VISIBLE',
    ]);
    expect(await readSessionReports(undefined, '1')).toEqual([reports[0]]);
    expect(
      await projectController.listProjectReports(organizationId, projectId),
    ).toEqual(reports);
  });

  it('preserves visible audience selection and cannot opt into workflow-only reports', async () => {
    expect(await readSessionReports(ReportAudience.WorkflowOnly)).toEqual([]);
    const reports = await readSessionReports(ReportAudience.ProjectVisible);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.audience).toBe('PROJECT_VISIBLE');
  });

  describe('continuing a session listing after a boundary', () => {
    const reviewSessionId = randomUUID();
    const otherSessionId = randomUUID();
    const tiedAt = new Date(Date.UTC(2026, 10, 30, 22, 25, 52, 123));
    // Ascending UUIDs make the expected ID tie-break order explicit.
    const tiedIds = [1, 2, 3, 4].map(
      (n) => `00000000-0000-4000-8000-00000000000${n}`,
    );
    const reviewPayload = (summary: string) => ({
      ...REVIEW_REPORT_V4,
      summary,
    });

    beforeAll(async () => {
      for (const id of [reviewSessionId, otherSessionId]) {
        await prisma.db.agentSession.create({
          data: {
            id,
            organizationId,
            projectId,
            userId,
            title: 'Reviewed coding session',
            sessionDate: new Date(),
          },
        });
      }
      const seed = async (
        id: string,
        session: string,
        createdAt: Date,
      ): Promise<void> => {
        await prisma.db.report.create({
          data: {
            id,
            organizationId,
            projectId,
            audience: 'PROJECT_VISIBLE',
            reportType: 'REVIEW',
            payload: reviewPayload(`Review ${id}`),
            createdAt,
            reportEntities: {
              create: {
                entityType: 'AGENT_SESSION',
                entityId: session,
                relation: 'CONTEXT',
              },
            },
          },
        });
      };
      // Inserted out of ID order so only the tie-breaker can order them.
      for (const id of [...tiedIds].reverse()) {
        await seed(id, reviewSessionId, tiedAt);
      }
      await seed(randomUUID(), otherSessionId, tiedAt);
      await seed(
        '00000000-0000-4000-8000-000000000000',
        reviewSessionId,
        new Date(tiedAt.getTime() + 1),
      );
    });

    it('pages a session history across equal timestamps without gaps or repeats', async () => {
      const seen: string[] = [];
      let after: { createdAt: string; id: string } | undefined;
      for (;;) {
        const page = await readSessionReports(
          undefined,
          '2',
          ReportType.Review,
          after,
          reviewSessionId,
          ReportSortOrder.Asc,
        );
        seen.push(...page.map((report) => report.id));
        if (page.length < 2) {
          break;
        }
        const last = page.at(-1)!;
        after = { createdAt: String(last.createdAt), id: last.id };
      }

      expect(seen).toEqual([
        ...tiedIds,
        '00000000-0000-4000-8000-000000000000',
      ]);
    });

    it('keeps the first page unchanged for callers that do not continue', async () => {
      const page = await readSessionReports(
        undefined,
        undefined,
        ReportType.Review,
        undefined,
        reviewSessionId,
      );
      expect(page.map((report) => report.id)).toEqual([
        '00000000-0000-4000-8000-000000000000',
        ...[...tiedIds].reverse(),
      ]);
    });

    it('rejects half a boundary', async () => {
      await expect(
        controller.findAll(
          userId,
          organizationId,
          projectId,
          undefined,
          undefined,
          undefined,
          ReportRelatedEntityType.AgentSession,
          reviewSessionId,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          tiedAt.toISOString(),
          undefined,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
