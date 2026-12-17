import { OutboxStore } from 'src/services/outbox-store.service';
import { GitHubAppClient } from 'src/services/integrations/github-app.client';
import { GitHubCredentialService } from 'src/services/integrations/github-credential.service';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { ExecutionContext, INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  ExternalRecordProvider,
  ExternalRecordType,
  GitHubIssueLocator,
  GitHubPullRequestLocator,
  WorkflowName,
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
  GITHUB_READ_CLIENT_FACTORY,
  GitHubPullRequestSourceService,
} from 'src/services/external-records/github-pull-request-source.service';
import {
  mergedPullRequestPayload,
  stubGitHubClient,
} from 'src/services/external-records/__tests__/github-pull-request.fixture';
import { IntegrationService } from 'src/services/integrations/integration.service';
import { GitHubIssueSourceService } from 'src/services/external-records/github-issue-source.service';
import { EVENT_TYPES } from 'src/core/events/types/event.types';
import { NotificationGenerationProcessor } from 'src/core/processing/notification-generation-processor.service';
import { AgentSessionService } from 'src/services/agent-session.service';
import { ConversationService } from 'src/services/conversation.service';
import { ConversationWorkflowService } from 'src/services/workflows/conversation-workflow.service';
import { WorkflowTypeRegistryService } from 'src/services/workflows/workflow-type-registry.service';
import { AgentEdgeClientService } from 'src/services/agent-edge-client.service';
import { ExternalRecordAssociationService } from '../external-record-association.service';
import { ExternalRecordController } from '../external-record.controller';
import { GitHubRecordProjector } from '../github-record-projector.service';
import {
  ExternalRecordService,
  ExternalRecordUpsertInput,
} from '../external-record.service';
import { personalSettingsFamilies } from '../../../services/personal-settings/personal-settings.families';
import { PersonalSettingsService } from '../../../services/personal-settings/personal-settings.service';

// The shipped Flyway migrations on a populated PostgreSQL engine. By default that is the
// in-process PGlite engine, which serves one connection, so it proves the schema, the
// authorization wiring and ordering, but not row locking between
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
  let app: INestApplication<Server>;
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
      new OutboxStore(prisma),
    );
    tenant = await seedTenant();

    const moduleRef = await Test.createTestingModule({
      controllers: [ExternalRecordController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ExternalRecordService, useValue: records },
        ProjectAccessService,
        ExternalRecordCurrentSourceService,
        GitHubCredentialService,
        GitHubAppClient,
        GitHubPullRequestSourceService,
        GitHubIssueSourceService,
        {
          provide: GITHUB_READ_CLIENT_FACTORY,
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

  it('persists the authorized record scope on the attached non-Temporal conversation', async () => {
    const launchTenant = await seedTenant();
    const { organizationId, projectId, memberId, otherProjectId } =
      launchTenant;
    const { record } = await records.upsert(upsertInput(launchTenant));
    const registry = new WorkflowTypeRegistryService(undefined!);
    const eventPublisher = {
      publishInTransaction: jest.fn().mockResolvedValue(null),
    } as unknown as DomainEventPublisher;
    const conversations = new ConversationService(
      prisma,
      undefined!,
      eventPublisher,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      registry,
      new PersonalSettingsService(prisma, personalSettingsFamilies),
    );
    const workflow = new ConversationWorkflowService(
      conversations,
      registry,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
    );
    const sessions = new AgentSessionService(
      prisma,
      eventPublisher,
      workflow,
      new EntityRegistryService(prisma),
      undefined!,
      undefined,
      undefined,
      conversations,
      undefined,
      undefined,
      records,
    );
    const created = await sessions.create(organizationId, projectId, memberId, {
      projectId,
      sessionDate: T1.toISOString(),
      type: 'ENTITY_CONVERSATION',
      entityType: 'EXTERNAL_RECORD',
      entityId: record.id,
      config: {
        type: 'ENTITY_CONVERSATION',
        version: 'v1',
        model: 'gpt-5.6-luna',
      },
    });
    const { conversation } = await sessions.createConversationForSession(
      organizationId,
      projectId,
      created.id,
      {
        workflowType: WorkflowName.FeatureSync,
        workflowAboutType: 'project',
        workflowAboutId: otherProjectId,
      },
    );

    const storedSession = await prisma.db.agentSession.findUniqueOrThrow({
      where: { id: created.id },
    });
    const storedConversation = await prisma.db.conversation.findUniqueOrThrow({
      where: { id: conversation.id },
    });
    expect(storedSession.conversationId).toBe(storedConversation.id);
    expect(storedSession.config).toMatchObject({
      type: 'EXTERNAL_RECORD_AGENT',
      externalRecordId: record.id,
      recordType: record.recordType,
      launchRevision: Number(record.revision),
    });
    expect(storedConversation).toMatchObject({
      organizationId,
      projectId,
      workflowName: WorkflowName.AgentEntityConversation,
      workflowAboutType: 'EXTERNAL_RECORD',
      workflowAboutId: record.id,
    });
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

    it('lists, filters and searches an issue record beside a pull request', async () => {
      const mixedTenant = await seedTenant();
      const { record: pullRequest } = await records.upsert(
        upsertInput(mixedTenant),
      );
      const { record: issue } = await records.upsert(
        upsertInput(mixedTenant, {
          recordType: ExternalRecordType.GithubIssue,
          sourceUrl: 'https://github.com/hey-hey/api/issues/31',
          displayLabel: 'hey-hey/api #31: Retries never back off',
          observedAt: T2,
          locator: {
            type: GitHubIssueLocator.TypeEnum.GithubIssue,
            repositoryName: 'hey-hey/api',
            issueNumber: 31,
          },
        }),
      );
      const listed = async (query: Record<string, string>) => {
        const response = await request(app.getHttpServer())
          .get(
            `/api/v1/organizations/${mixedTenant.organizationId}/projects/${mixedTenant.projectId}/external-records`,
          )
          .query(query)
          .set('x-test-user', mixedTenant.memberId)
          .expect(200);
        return response.body.records.map((r: { id: string }) => r.id);
      };

      expect(await listed({})).toEqual([issue.id, pullRequest.id]);
      expect(await listed({ recordType: 'GITHUB_ISSUE' })).toEqual([issue.id]);
      expect(await listed({ query: 'back off' })).toEqual([issue.id]);
    });

    it('pages through records that share an observation time without skipping or repeating any', async () => {
      const pageTenant = await seedTenant();
      const shared = new Date('2026-09-01T12:00:00.000Z');
      const created: string[] = [];
      for (let index = 0; index < 5; index += 1) {
        const { record } = await records.upsert(
          upsertInput(pageTenant, {
            providerExternalId: `page-${index}`,
            displayLabel: `hey-hey/api #${index}: Shared time`,
            // Three records share one instant, so it straddles both page boundaries.
            observedAt:
              index < 3 ? shared : new Date(shared.getTime() - index * 1000),
          }),
        );
        created.push(record.id);
      }

      interface ListPage {
        records: { id: string }[];
        nextCursor: string | null;
      }
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: request.Response = await request(app.getHttpServer())
          .get(
            `/api/v1/organizations/${pageTenant.organizationId}/projects/${pageTenant.projectId}/external-records`,
          )
          .query({ limit: 2, ...(cursor ? { cursor } : {}) })
          .set('x-test-user', pageTenant.memberId)
          .expect(200);
        const body: ListPage = page.body;
        seen.push(...body.records.map((r) => r.id));
        cursor = body.nextCursor;
      } while (cursor);

      expect(seen).toHaveLength(created.length);
      expect(new Set(seen)).toEqual(new Set(created));
    });

    // Adds an enum value to the database, so it only runs on the disposable engine.
    const itInMemory = realServerUrl ? it.skip : it;

    itInMemory(
      'answers unreadable stored records with the shared error and lists the readable ones',
      async () => {
        const mixed = await seedTenant();
        const base = new Date('2026-09-03T00:00:00.000Z').getTime();
        const seed = async (index: number) =>
          (
            await records.upsert(
              upsertInput(mixed, {
                providerExternalId: `mixed-${index}`,
                displayLabel: `hey-hey/api #${index}: Mixed`,
                observedAt: new Date(base - index * 1000),
              }),
            )
          ).record.id;
        // Newest first. A whole batch of unreadable rows separates the readable ones.
        const ids: string[] = [];
        for (let index = 0; index < 8; index += 1) {
          ids.push(await seed(index));
        }
        const [newer, older, unknownLocator, first, a, b, unknownType, last] =
          ids as [
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
          ];
        const rewrite = (id: string, schemaVersion: number, locator: object) =>
          prisma.db.externalRecord.update({
            where: { id },
            data: { schemaVersion, locator },
          });
        await rewrite(newer, 2, {
          type: 'GITHUB_PULL_REQUEST',
          repository: { owner: 'hey-hey', name: 'api' },
          pullRequestNumber: 1,
        });
        await rewrite(older, 1, { repositoryName: 'hey-hey/api' });
        await rewrite(unknownLocator, 1, { type: 'GITHUB_ISSUE', number: 3 });
        await rewrite(a, 2, { type: 'GITHUB_PULL_REQUEST' });
        await rewrite(b, 2, { type: 'GITHUB_PULL_REQUEST' });
        // What a newer release leaves behind: a type this client cannot decode.
        await prisma.db.$executeRawUnsafe(
          `ALTER TYPE external_record_type ADD VALUE IF NOT EXISTS 'FUTURE_TYPE'`,
        );
        await prisma.db
          .$executeRaw`UPDATE external_records SET record_type = 'FUTURE_TYPE' WHERE id = ${unknownType}`;

        const warnings = jest.spyOn(Logger.prototype, 'warn');
        const listUrl = `/api/v1/organizations/${mixed.organizationId}/projects/${mixed.projectId}/external-records`;
        const get = (suffix: string, userId = mixed.memberId) =>
          request(app.getHttpServer())
            .get(`${listUrl}${suffix}`)
            .set('x-test-user', userId);

        const page1 = await get('?limit=1').expect(200);
        expect(page1.body.records.map((r: { id: string }) => r.id)).toEqual([
          first,
        ]);
        const page2 = await get(
          `?limit=1&cursor=${page1.body.nextCursor}`,
        ).expect(200);
        expect(page2.body.records.map((r: { id: string }) => r.id)).toEqual([
          last,
        ]);
        expect(page2.body.nextCursor).toBeNull();

        const unreadable = [newer, older, unknownLocator, a, b, unknownType];
        // The second page does not read the gap between the two matches again.
        expect(warnings).toHaveBeenCalledTimes(unreadable.length);
        for (const externalRecordId of unreadable) {
          expect(warnings).toHaveBeenCalledWith(
            'External Record left out of the list: unreadable',
            expect.objectContaining({
              externalRecordId,
              code: 'EXTERNAL_RECORD_STORED_LOCATOR_UNSUPPORTED',
              reason: expect.any(String),
            }),
          );
        }
        expect(warnings).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            externalRecordId: unknownType,
            recordType: 'FUTURE_TYPE',
          }),
        );
        warnings.mockRestore();

        github.factory.mockClear();
        for (const externalRecordId of unreadable) {
          for (const suffix of ['', '/current-source']) {
            const response = await get(`/${externalRecordId}${suffix}`).expect(
              502,
            );
            expect(response.body).toEqual({
              externalRecordId,
              message:
                'We encountered an error retrieving the data for this external record.',
            });
          }
        }
        expect(github.factory).not.toHaveBeenCalled();

        // An unreadable row stays invisible outside its project.
        await request(app.getHttpServer())
          .get(
            `/api/v1/organizations/${mixed.organizationId}/projects/${mixed.otherProjectId}/external-records/${unknownType}`,
          )
          .set('x-test-user', mixed.memberId)
          .expect(404);
      },
    );

    itInMemory(
      'logs every unknown-type row the requested listing traverses, and no others',
      async () => {
        const future = await seedTenant();
        const base = new Date('2026-09-04T00:00:00.000Z').getTime();
        const at = (second: number) => new Date(base - second * 1000);
        const seed = async (name: string, second: number, label = 'Plain') =>
          (
            await records.upsert(
              upsertInput(future, {
                providerExternalId: name,
                displayLabel: `hey-hey/api ${name}: ${label}`,
                observedAt: at(second),
              }),
            )
          ).record.id;

        // Newest first: unknown rows ahead of, between and behind the readable
        // ones, with more than 100 of them inside a single page.
        const head = await seed('head', 0);
        const newest = await seed('known-newest', 10);
        const middle: string[] = [];
        for (let index = 0; index < 105; index += 1) {
          middle.push(await seed(`middle-${index}`, 20 + index));
        }
        const needle = await seed('needle', 200, 'Needle');
        // Three rows share one instant; ids break the tie, so the readable row
        // takes the middle id and has an unknown row on each side of it.
        const [below, known, above] = (
          [
            await seed('tie-a', 300),
            await seed('tie-b', 300),
            await seed('tie-c', 300),
          ] as const
        )
          .slice()
          .sort() as [string, string, string];
        await prisma.db.externalRecord.update({
          where: { id: known },
          data: { displayLabel: 'hey-hey/api known-middle: Needle' },
        });
        const lower = await seed('lower', 400);
        const oldest = await seed('known-oldest', 500);
        const tail = await seed('tail', 600, 'Needle');
        const unknown = [head, ...middle, needle, above, below, lower, tail];

        await prisma.db.$executeRawUnsafe(
          `ALTER TYPE external_record_type ADD VALUE IF NOT EXISTS 'FUTURE_TYPE'`,
        );
        for (const id of unknown) {
          await prisma.db
            .$executeRaw`UPDATE external_records SET record_type = 'FUTURE_TYPE' WHERE id = ${id}`;
        }

        const warnings = jest.spyOn(Logger.prototype, 'warn');
        const list = async (query: Record<string, string | number>) => {
          warnings.mockClear();
          const response = await request(app.getHttpServer())
            .get(
              `/api/v1/organizations/${future.organizationId}/projects/${future.projectId}/external-records`,
            )
            .query(query)
            .set('x-test-user', future.memberId)
            .expect(200);
          const logged = warnings.mock.calls.map(([message, detail]) => {
            expect(message).toBe(
              'External Record left out of the list: unreadable',
            );
            expect(detail).toMatchObject({
              projectId: future.projectId,
              code: 'EXTERNAL_RECORD_STORED_LOCATOR_UNSUPPORTED',
              recordType: 'FUTURE_TYPE',
              reason: expect.stringContaining('FUTURE_TYPE'),
            });
            return (detail as { externalRecordId: string }).externalRecordId;
          });
          return {
            ids: (response.body.records as { id: string }[]).map((r) => r.id),
            nextCursor: response.body.nextCursor as string | null,
            logged: logged.sort(),
          };
        };
        const sorted = (...ids: string[]) => ids.sort();

        const first = await list({ limit: 1 });
        expect(first.ids).toEqual([newest]);
        // The page reads one readable row ahead, and stops there.
        expect(first.logged).toEqual(sorted(head, ...middle, needle, above));

        const second = await list({ limit: 1, cursor: first.nextCursor! });
        expect(second.ids).toEqual([known]);
        // The rows the first page read ahead through are not named again.
        expect(second.logged).toEqual(sorted(below, lower));

        const third = await list({ limit: 1, cursor: second.nextCursor! });
        expect(third.ids).toEqual([oldest]);
        expect(third.nextCursor).toBeNull();
        expect(third.logged).toEqual([tail]);
        expect(
          sorted(...first.logged, ...second.logged, ...third.logged),
        ).toEqual(sorted(...unknown));

        // A cursor issued by an earlier release names the last returned record,
        // ahead of the unreadable rows, and still continues from there.
        const earlier = await list({
          limit: 1,
          cursor: Buffer.from(
            JSON.stringify({
              observedAt: at(10).toISOString(),
              id: newest,
            }),
          ).toString('base64url'),
        });
        expect(earlier.ids).toEqual([known]);
        expect(earlier.logged).toEqual(
          sorted(...middle, needle, above, below, lower),
        );

        const searched = await list({ query: 'needle' });
        expect(searched.ids).toEqual([known]);
        expect(searched.logged).toEqual(sorted(needle, tail));

        const dated = await list({
          startDate: at(450).toISOString(),
          endDate: at(250).toISOString(),
        });
        expect(dated.ids).toEqual([known]);
        expect(dated.logged).toEqual(sorted(above, below, lower));

        const typed = await list({ recordType: 'GITHUB_PULL_REQUEST' });
        expect(typed.ids).toEqual([newest, known, oldest]);
        expect(typed.logged).toEqual([]);

        const provided = await list({ provider: 'GITHUB' });
        expect(provided.logged).toEqual(sorted(...unknown));

        warnings.mockRestore();
      },
    );

    it('reaches and opens the 101st match through the continuation cursor', async () => {
      const pageTenant = await seedTenant();
      const base = new Date('2026-09-02T00:00:00.000Z').getTime();
      for (let index = 0; index < 101; index += 1) {
        await records.upsert(
          upsertInput(pageTenant, {
            providerExternalId: `bulk-${index}`,
            displayLabel: `hey-hey/api #${index}: Bulk`,
            observedAt: new Date(base - index * 1000),
          }),
        );
      }
      const listUrl = `/api/v1/organizations/${pageTenant.organizationId}/projects/${pageTenant.projectId}/external-records`;

      const first = await request(app.getHttpServer())
        .get(listUrl)
        .query({ limit: 100, query: 'bulk' })
        .set('x-test-user', pageTenant.memberId)
        .expect(200);
      expect(first.body.records).toHaveLength(100);
      expect(first.body.nextCursor).toEqual(expect.any(String));

      const second = await request(app.getHttpServer())
        .get(listUrl)
        .query({ limit: 100, query: 'bulk', cursor: first.body.nextCursor })
        .set('x-test-user', pageTenant.memberId)
        .expect(200);
      expect(second.body.records).toHaveLength(1);
      expect(second.body.nextCursor).toBeNull();
      const last = second.body.records[0];
      expect(last.displayLabel).toBe('hey-hey/api #100: Bulk');

      await request(app.getHttpServer())
        .get(`${listUrl}/${last.id}`)
        .set('x-test-user', pageTenant.memberId)
        .expect(200)
        .expect((response) => expect(response.body.id).toBe(last.id));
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

  describe('merge task association', () => {
    const seedTasks = async (
      tenant: Tenant,
      projectId: ProjectId,
      ids: string[],
    ) => {
      await prisma.db.task.createMany({
        data: ids.map((id) => ({
          id,
          name: 'Linked task',
          organizationId: tenant.organizationId,
          projectId,
        })),
      });
      return ids;
    };

    it.each([0, 1, 25])(
      'links a task only when it is the sole eligible one of %i',
      async (eligibleCount) => {
        const linkTenant = await seedTenant();
        const eligible = await seedTasks(
          linkTenant,
          linkTenant.projectId,
          Array.from({ length: eligibleCount }, () => randomUUID()),
        );
        // Tasks of another project, ordered ahead of every random ID.
        const ineligible = await seedTasks(
          linkTenant,
          linkTenant.otherProjectId,
          [1, 2, 3].map(
            () => `00000000-${randomUUID().slice('00000000-'.length)}`,
          ),
        );
        const { record } = await records.upsert(upsertInput(linkTenant));
        const artifact = await prisma.db.artifact.create({
          data: {
            organizationId: linkTenant.organizationId,
            projectId: linkTenant.projectId,
            type: 'DECISION',
            sourceType: 'GITHUB_PULL_REQUEST',
            sourceId: 'hey-hey/api:12',
            data: {},
            taskRelations: {
              create: [...ineligible, ...eligible].map((taskId) => ({
                taskId,
              })),
            },
          },
        });
        const createEdge = jest.fn<
          Promise<{ id: string }>,
          Parameters<AgentEdgeClientService['create']>
        >(async () => ({ id: 'edge' }));
        const warnings = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);

        await new ExternalRecordAssociationService(
          prisma,
          { create: createEdge } as never,
          () => 'token',
        ).enrichMerge(
          record,
          {
            repositoryName: 'hey-hey/api',
            pullRequestId: 100,
            pullRequestNumber: 12,
            pullRequestTitle: 'First title',
            pullRequestUrl: 'https://github.com/hey-hey/api/pull/12',
            mergedAt: T0.toISOString(),
            actorLogin: 'octocat',
            acceptedAt: T1.toISOString(),
          },
          'event',
        );

        expect(
          createEdge.mock.calls.map((call) => call[2].targetNodeId),
        ).toEqual(
          eligibleCount === 1 ? [artifact.id, eligible[0]] : [artifact.id],
        );
        if (eligibleCount > 1) {
          expect(warnings).toHaveBeenCalledTimes(1);
          const [, diagnostic] = warnings.mock.calls[0] as [
            string,
            { taskIds: string[] },
          ];
          expect(diagnostic.taskIds).toHaveLength(2);
          expect(eligible).toEqual(expect.arrayContaining(diagnostic.taskIds));
        } else {
          expect(warnings).not.toHaveBeenCalled();
        }

        warnings.mockRestore();
      },
    );
  });

  describe('merge notification reload', () => {
    it('reads a new merge notification with no task back through a fresh request and opens its record', async () => {
      const mergeTenant = await seedTenant();
      const projector = new GitHubRecordProjector(
        records,
        new ExternalRecordAssociationService(
          prisma,
          { create: jest.fn().mockResolvedValue({ id: 'edge' }) } as never,
          () => 'token',
        ),
      );
      type SystemEvent = Parameters<
        NotificationService['handleSystemNotificationEvent']
      >[0];
      const published: SystemEvent[] = [];
      const processor = new NotificationGenerationProcessor(
        prisma,
        {
          publish: jest.fn(async (event: Omit<SystemEvent, 'id'>) => {
            published.push({ id: 'system-event', ...event });
            return 'outbox';
          }),
        } as never,
        { getMessage: jest.fn() } as never,
        undefined,
      );
      const publishStatusChange = jest.fn();
      const freshNotificationService = () =>
        new NotificationService(
          new ProjectAccessService(prisma),
          prisma,
          { emitSystemNotification: jest.fn() } as unknown as WebsocketGateway,
          { publish: publishStatusChange } as unknown as DomainEventPublisher,
        );
      const inboxId = randomUUID();
      const event = {
        id: `github-event-${inboxId}`,
        type: EVENT_TYPES.GITHUB_WEBHOOK.ACCEPTED,
        aggregateId: inboxId,
        payload: {
          organizationId: mergeTenant.organizationId,
          projectId: mergeTenant.projectId,
          integrationId: mergeTenant.integrationId,
          inboxId,
          deliveryId: `delivery-${inboxId}`,
          eventName: 'pull_request',
          action: 'closed',
          repository: {
            id: 42,
            fullName: 'hey-hey/reload',
            htmlUrl: 'https://github.com/hey-hey/reload',
          },
          pullRequest: {
            id: 900,
            number: 31,
            title: 'Reload proof',
            state: 'closed',
            merged: true,
            mergedAt: '2026-09-03T10:00:00.000Z',
            mergedByLogin: 'octocat',
            htmlUrl: 'https://github.com/hey-hey/reload/pull/31',
            headSha: 'abc',
            baseSha: 'def',
          },
          acceptedAt: '2026-09-03T10:01:00.000Z',
        },
      } as Parameters<GitHubRecordProjector['projectAcceptedActivity']>[0];

      const projected = await projector.projectAcceptedActivity(event);
      if (projected?.kind !== 'pull_request_merged') {
        throw new Error('Expected the merge to be projected');
      }
      await processor.handleGitHubPullRequestMerged(event, projected);
      expect(published).toHaveLength(1);
      const [systemEvent] = published;
      await freshNotificationService().handleSystemNotificationEvent(
        systemEvent!,
      );

      // A new service instance stands in for the reloaded page's request.
      const reloaded = await freshNotificationService().listNotifications({
        organizationId: mergeTenant.organizationId,
        actorUserId: mergeTenant.memberId,
        limit: 10,
        offset: 0,
      });

      const merge = reloaded.data.find(
        (entry) => entry.eventType === 'pull_request.merged',
      );
      expect(merge?.eventType).toBe('pull_request.merged');
      if (merge?.eventType !== 'pull_request.merged') {
        throw new Error('merge notification missing after reload');
      }
      expect(merge.payload).not.toHaveProperty('taskId');
      expect(merge.payload.externalRecordId).toBe(projected!.record.id);
      expect(merge.affectedEntities).toContainEqual({
        type: 'PROJECT',
        id: mergeTenant.projectId,
      });

      await request(app.getHttpServer())
        .get(
          `/api/v1/organizations/${mergeTenant.organizationId}/projects/${mergeTenant.projectId}/external-records/${merge.payload.externalRecordId}`,
        )
        .set('x-test-user', mergeTenant.memberId)
        .expect(200)
        .expect((response) =>
          expect(response.body.id).toBe(projected!.record.id),
        );

      for (const [change, status] of [
        ['markRead', 'read'],
        ['dismiss', 'dismissed'],
      ] as const) {
        publishStatusChange.mockClear();

        const changed = await freshNotificationService()[change](
          mergeTenant.organizationId,
          mergeTenant.memberId,
          merge.id,
        );

        expect(changed).toMatchObject({ id: merge.id, status });
        expect(publishStatusChange).toHaveBeenCalledWith(
          expect.objectContaining({
            payload: expect.objectContaining({ notification: changed }),
          }),
        );
      }
    });
  });
});
