import { randomUUID } from 'node:crypto';
import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  ExternalRecordProvider,
  ExternalRecordType,
  GitHubPullRequestLocator,
} from '@hey-hey/contracts/api/models';
import * as request from 'supertest';
import { ProjectAccessService } from 'src/auth/services/project-access.service';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { PrismaService } from 'src/prisma/prisma.service';
import { EntityRegistryService } from 'src/services/entity-registry/entity-registry.service';
import { DomainEventPublisher } from 'src/core/events/domain-event-publisher';
import { WebsocketGateway } from 'src/core/websockets/websocket.gateway';
import { NotificationService } from 'src/services/notifications/notification.service';
import {
  InMemoryPostgres,
  startInMemoryPostgres,
} from 'src/__tests__/helpers/in-memory-postgres';
import { ExternalRecordId, OrganizationId, ProjectId, UserId } from 'src/types';
import { HttpExceptionFilter } from 'src/common/filters/http-exception.filter';
import { ExternalRecordCurrentSourceService } from 'src/services/external-records/external-record-current-source.service';
import {
  GITHUB_PULL_REQUEST_READ_CLIENT_FACTORY,
  GitHubPullRequestSourceService,
} from 'src/services/external-records/github-pull-request-source.service';
import {
  mergedPullRequestPayload,
  stubGitHubClient,
} from 'src/services/external-records/__tests__/github-pull-request.fixture';
import { IntegrationService } from 'src/services/integrations/integration.service';
import { ExternalRecordController } from '../external-record.controller';
import {
  ExternalRecordService,
  ExternalRecordUpsertInput,
} from '../external-record.service';

// The shipped Flyway migrations on a populated PostgreSQL engine. By default that is the
// in-process PGlite engine, which serves one connection, so it proves the schema, the
// authorization wiring, the legacy backfill and ordering, but not row locking between
// connections. Set EXTERNAL_RECORD_DB_URL to a migrated multi-connection PostgreSQL
// (with connection_limit >= 10) to also run the concurrent-writer test.
jest.setTimeout(180_000);

const realServerUrl = process.env.EXTERNAL_RECORD_DB_URL;
const itWithRealServer = realServerUrl ? it : it.skip;

const T0 = new Date('2026-08-18T18:00:00.000Z');
const T1 = new Date('2026-08-18T18:01:00.000Z');
const T2 = new Date('2026-08-18T18:02:00.000Z');

const upsertInput = (
  tenant: Tenant,
  overrides: Partial<ExternalRecordUpsertInput> = {},
): ExternalRecordUpsertInput => ({
  organizationId: tenant.organizationId,
  projectId: tenant.projectId,
  integrationId: tenant.integrationId,
  provider: ExternalRecordProvider.GITHUB,
  recordType: ExternalRecordType.GITHUB_PULL_REQUEST,
  providerExternalId: '100',
  sourceUrl: 'https://github.com/hey-hey/api/pull/12',
  displayLabel: 'hey-hey/api #12: First title',
  observedAt: T1,
  sourceUpdatedAt: T0,
  schemaVersion: 1,
  locator: {
    type: GitHubPullRequestLocator.TypeEnum.GithubPullRequest,
    repositoryName: 'hey-hey/api',
    pullRequestNumber: 12,
  },
  ...overrides,
});

interface Tenant {
  organizationId: OrganizationId;
  projectId: ProjectId;
  otherProjectId: ProjectId;
  integrationId: string;
  memberId: UserId;
  projectBOnlyId: UserId;
  outsiderId: UserId;
}

describe('External Records on PostgreSQL', () => {
  const github = stubGitHubClient({
    kind: 'success',
    data: {
      ...mergedPullRequestPayload,
      html_url: 'https://github.com/hey-hey/api/pull/12',
    },
  });
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  let database: InMemoryPostgres | undefined;
  let prisma: PrismaService;
  let records: ExternalRecordService;
  let app: INestApplication;
  let tenant: Tenant;

  const seedUser = async (organizationId: OrganizationId | null) => {
    const id = randomUUID() as UserId;
    await prisma.db.user.create({
      data: {
        id,
        email: `er-${id}@example.test`,
        name: 'Record Reader',
        passwordHash: 'unused',
        ...(organizationId ? { defaultOrganizationId: organizationId } : {}),
      },
    });
    return id;
  };

  const seedTenant = async (): Promise<Tenant> => {
    const organizationId = randomUUID() as OrganizationId;
    await prisma.db.organization.create({
      data: { id: organizationId, name: 'Org', slug: `o-${organizationId}` },
    });
    const memberId = await seedUser(organizationId);
    const projectBOnlyId = await seedUser(organizationId);
    for (const userId of [memberId, projectBOnlyId]) {
      await prisma.db.organizationMember.create({
        data: { userId, organizationId, role: 'MEMBER' },
      });
    }

    const [projectId, otherProjectId] = await Promise.all(
      ['Project A', 'Project B'].map(async (name) => {
        const project = await prisma.db.project.create({
          data: { name, organizationId, createdBy: memberId },
        });
        return project.id as ProjectId;
      }),
    );
    await prisma.db.projectMember.createMany({
      data: [
        { projectId: projectId!, userId: memberId },
        { projectId: otherProjectId!, userId: memberId },
        { projectId: otherProjectId!, userId: projectBOnlyId },
      ],
    });

    const integration = await prisma.db.integration.create({
      data: {
        projectId: projectId!,
        organizationId,
        name: 'GitHub',
        type: 'github',
        config: {},
        createdBy: memberId,
      },
    });

    // A user in a different organization entirely.
    const otherOrganizationId = randomUUID() as OrganizationId;
    await prisma.db.organization.create({
      data: {
        id: otherOrganizationId,
        name: 'Other',
        slug: `o-${otherOrganizationId}`,
      },
    });
    const outsiderId = await seedUser(otherOrganizationId);
    await prisma.db.organizationMember.create({
      data: {
        userId: outsiderId,
        organizationId: otherOrganizationId,
        role: 'MEMBER',
      },
    });

    return {
      organizationId,
      projectId: projectId!,
      otherProjectId: otherProjectId!,
      integrationId: integration.id,
      memberId,
      projectBOnlyId,
      outsiderId,
    };
  };

  beforeAll(async () => {
    if (realServerUrl) {
      process.env.PROJECT_DATABASE_URL = realServerUrl;
    } else {
      database = await startInMemoryPostgres();
      process.env.PROJECT_DATABASE_URL = database.url;
    }

    prisma = new PrismaService();
    await prisma.$connect();
    records = new ExternalRecordService(
      prisma,
      new EntityRegistryService(prisma),
    );
    tenant = await seedTenant();

    const moduleRef = await Test.createTestingModule({
      controllers: [ExternalRecordController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ExternalRecordService, useValue: records },
        ProjectAccessService,
        ExternalRecordCurrentSourceService,
        GitHubPullRequestSourceService,
        {
          provide: GITHUB_PULL_REQUEST_READ_CLIENT_FACTORY,
          useValue: github.factory,
        },
        {
          provide: IntegrationService,
          useValue: {
            findActiveGitHubIntegrationForRead: jest.fn().mockResolvedValue({
              id: 'integration',
              type: 'github',
              state: 'ACTIVE',
              config: { token: 'gh-token' },
            }),
          },
        },
      ],
    })
      // Authentication is not under test; the organization and project guards are real.
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest();
          req.user = { userId: req.headers['x-test-user'] };
          return true;
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    await database?.close();
    if (previousUrl === undefined) {
      delete process.env.PROJECT_DATABASE_URL;
    } else {
      process.env.PROJECT_DATABASE_URL = previousUrl;
    }
  });

  describe('upsert', () => {
    it('keeps one identity, and a replay of the same facts leaves the revision alone', async () => {
      const input = upsertInput(tenant, { providerExternalId: 'replay' });

      const first = await records.upsert(input);
      const replay = await records.upsert(input);

      expect(first.outcome).toBe('created');
      expect(replay.outcome).toBe('unchanged');
      expect(replay.record.id).toBe(first.record.id);
      expect(replay.record.revision).toBe(1);
    });

    it('does not let an older delivery restore an older URL, label or locator', async () => {
      const newer = upsertInput(tenant, {
        providerExternalId: 'ordering',
        observedAt: T2,
        sourceUrl: 'https://github.com/hey-hey/api/pull/99',
        displayLabel: 'hey-hey/api #99: Newer title',
        locator: {
          type: GitHubPullRequestLocator.TypeEnum.GithubPullRequest,
          repositoryName: 'hey-hey/api',
          pullRequestNumber: 99,
        },
      });
      const older = upsertInput(tenant, {
        providerExternalId: 'ordering',
        observedAt: T1,
      });

      const created = await records.upsert(newer);
      const stale = await records.upsert(older);

      expect(stale.outcome).toBe('unchanged');
      expect(stale.record).toMatchObject({
        id: created.record.id,
        revision: 1,
        sourceUrl: newer.sourceUrl,
        displayLabel: newer.displayLabel,
        locator: newer.locator,
      });
      expect(stale.record.observedAt).toEqual(T2);
    });

    it('settles A, B, A with equal observation times on the stored facts, without raising the revision', async () => {
      const a = upsertInput(tenant, {
        providerExternalId: 'tie',
        displayLabel: 'hey-hey/api #12: A',
      });
      const b = upsertInput(tenant, {
        providerExternalId: 'tie',
        displayLabel: 'hey-hey/api #12: B',
      });

      const first = await records.upsert(a);
      const second = await records.upsert(b);
      const third = await records.upsert(a);

      expect([first.outcome, second.outcome, third.outcome]).toEqual([
        'created',
        'unchanged',
        'unchanged',
      ]);
      expect(third.record).toMatchObject({
        id: first.record.id,
        displayLabel: 'hey-hey/api #12: A',
        revision: 1,
      });
    });

    itWithRealServer(
      'advances the revision once when identical updates race',
      async () => {
        const base = upsertInput(tenant, { providerExternalId: 'race' });
        const { record } = await records.upsert(base);
        const changed = upsertInput(tenant, {
          providerExternalId: 'race',
          observedAt: T2,
          displayLabel: 'hey-hey/api #12: Raced title',
        });

        const results = await Promise.all(
          Array.from({ length: 8 }, () => records.upsert(changed)),
        );

        expect(results.filter((r) => r.outcome === 'revised')).toHaveLength(1);
        const stored = await prisma.db.externalRecord.findUniqueOrThrow({
          where: { id: record.id },
        });
        expect(stored.revision).toBe(2);
        expect(stored.displayLabel).toBe(changed.displayLabel);
      },
    );
  });

  describe('HTTP read access', () => {
    const urlFor = (projectId: string, suffix = '') =>
      `/api/v1/organizations/${tenant.organizationId}/projects/${projectId}/external-records${suffix}`;

    it('returns a record and a filtered list to a project member, with canonical identity and label', async () => {
      const { record } = await records.upsert(
        upsertInput(tenant, {
          providerExternalId: 'http-1',
          displayLabel: 'hey-hey/api #12: Findable searchable title',
        }),
      );

      const one = await request(app.getHttpServer())
        .get(urlFor(tenant.projectId, `/${record.id}`))
        .set('x-test-user', tenant.memberId)
        .expect(200);
      expect(one.body).toMatchObject({
        id: record.id,
        projectId: tenant.projectId,
        displayLabel: 'hey-hey/api #12: Findable searchable title',
        revision: '1',
      });

      const list = await request(app.getHttpServer())
        .get(urlFor(tenant.projectId))
        .query({
          provider: 'GITHUB',
          recordType: 'GITHUB_PULL_REQUEST',
          query: 'findable',
        })
        .set('x-test-user', tenant.memberId)
        .expect(200);
      expect(list.body.records.map((r: { id: string }) => r.id)).toEqual([
        record.id,
      ]);

      const noMatch = await request(app.getHttpServer())
        .get(urlFor(tenant.projectId))
        .query({ query: 'no-such-title' })
        .set('x-test-user', tenant.memberId)
        .expect(200);
      expect(noMatch.body.records).toEqual([]);
    });

    it('rejects a user from another organization', async () => {
      const { record } = await records.upsert(
        upsertInput(tenant, { providerExternalId: 'http-2' }),
      );

      await request(app.getHttpServer())
        .get(urlFor(tenant.projectId, `/${record.id}`))
        .set('x-test-user', tenant.outsiderId)
        .expect(403);
      await request(app.getHttpServer())
        .get(urlFor(tenant.projectId))
        .set('x-test-user', tenant.outsiderId)
        .expect(403);
    });

    it('rejects a user who is not a member of the requested project, and hides records of other projects from members', async () => {
      const { record } = await records.upsert(
        upsertInput(tenant, { providerExternalId: 'http-3' }),
      );

      // Member of project B only, asking for project A.
      await request(app.getHttpServer())
        .get(urlFor(tenant.projectId, `/${record.id}`))
        .set('x-test-user', tenant.projectBOnlyId)
        .expect(403);

      // Member of both projects, asking for A's record through project B.
      await request(app.getHttpServer())
        .get(urlFor(tenant.otherProjectId, `/${record.id}`))
        .set('x-test-user', tenant.memberId)
        .expect(404);
      const listB = await request(app.getHttpServer())
        .get(urlFor(tenant.otherProjectId))
        .set('x-test-user', tenant.memberId)
        .expect(200);
      expect(listB.body.records).toEqual([]);
    });
  });

  describe('HTTP current source', () => {
    const currentSourceUrl = (projectId: string, recordId: string) =>
      `/api/v1/organizations/${tenant.organizationId}/projects/${projectId}/external-records/${recordId}/current-source`;

    it('reads the provider only for a record in the caller scope', async () => {
      const { record } = await records.upsert(
        upsertInput(tenant, {
          providerExternalId: String(mergedPullRequestPayload.id),
        }),
      );
      github.get.mockClear();

      // Member of both projects, asking for A's record through project B.
      await request(app.getHttpServer())
        .get(currentSourceUrl(tenant.otherProjectId, record.id))
        .set('x-test-user', tenant.memberId)
        .expect(404);
      await request(app.getHttpServer())
        .get(currentSourceUrl(tenant.projectId, record.id))
        .set('x-test-user', tenant.outsiderId)
        .expect(403);
      expect(github.get).not.toHaveBeenCalled();

      const ok = await request(app.getHttpServer())
        .get(currentSourceUrl(tenant.projectId, record.id))
        .set('x-test-user', tenant.memberId)
        .expect(200);
      expect(ok.body).toMatchObject({
        externalRecordId: record.id,
        repositoryName: 'hey-hey/api',
        pullRequestNumber: 12,
        htmlUrl: 'https://github.com/hey-hey/api/pull/12',
      });

      const after = await records.findOne(
        tenant.organizationId,
        tenant.projectId,
        record.id as ExternalRecordId,
      );
      expect(after.revision).toBe(String(record.revision));
    });
  });

  describe('legacy merge notification backfill', () => {
    const notificationService = () =>
      new NotificationService(
        new ProjectAccessService(prisma),
        prisma,
        { emitSystemNotification: jest.fn() } as unknown as WebsocketGateway,
        { publish: jest.fn() } as unknown as DomainEventPublisher,
        records,
      );

    const seedLegacy = (pullRequestNumber: number, extra = {}) => {
      const id = randomUUID();
      return prisma.db.notification
        .create({
          data: {
            id,
            organizationId: tenant.organizationId,
            userId: tenant.memberId,
            projectId: tenant.projectId,
            eventType: 'pull_request.merged',
            entityId: tenant.projectId,
            entityType: 'PROJECT',
            entityTitle: 'Project A',
            affectedEntities: [{ id: tenant.projectId, type: 'PROJECT' }],
            payload: {
              repositoryName: 'legacy/repo',
              pullRequestNumber,
              pullRequestTitle: 'Legacy merge',
              pullRequestUrl: `https://github.com/legacy/repo/pull/${pullRequestNumber}`,
              mergedAt: T0.toISOString(),
              actorLogin: 'octocat',
              ...extra,
            },
            createdAt: new Date(),
          },
        })
        .then(() => id);
    };

    it('persists the reference, then reads it again after the repository locator changes; unresolvable rows are skipped', async () => {
      const { record } = await records.upsert(
        upsertInput(tenant, {
          providerExternalId: 'legacy-1',
          displayLabel: 'legacy/repo #7: Legacy merge',
          locator: {
            type: GitHubPullRequestLocator.TypeEnum.GithubPullRequest,
            repositoryName: 'legacy/repo',
            pullRequestNumber: 7,
          },
        }),
      );
      const resolvable = await seedLegacy(7, { taskId: randomUUID() });
      const unresolvable = await seedLegacy(8);
      const service = notificationService();
      const list = () =>
        service.listNotifications({
          organizationId: tenant.organizationId,
          actorUserId: tenant.memberId,
          limit: 50,
          offset: 0,
        });

      const first = await list();

      const ids = first.data.map((entry) => entry.id);
      expect(ids).toContain(resolvable);
      expect(ids).not.toContain(unresolvable);
      const stored = await prisma.db.notification.findUniqueOrThrow({
        where: { id: resolvable },
      });
      expect(stored).toMatchObject({
        entityId: record.id,
        entityType: 'EXTERNAL_RECORD',
        entityTitle: 'legacy/repo #7: Legacy merge',
      });
      expect(stored.payload).toMatchObject({ externalRecordId: record.id });

      // The record's locator moves on; the persisted reference must still resolve.
      await prisma.db.externalRecord.update({
        where: { id: record.id },
        data: {
          locator: {
            type: 'GITHUB_PULL_REQUEST',
            repositoryName: 'renamed/repo',
            pullRequestNumber: 7,
          },
        },
      });
      const second = await list();

      const reread = second.data.find((entry) => entry.id === resolvable);
      expect(reread).toMatchObject({
        entityId: record.id,
        payload: { externalRecordId: record.id },
      });
      expect(stored.payload).toMatchObject({ taskId: expect.any(String) });
    });
  });
});
