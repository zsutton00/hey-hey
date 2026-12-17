import { randomUUID } from 'node:crypto';
import { ExecutionContext, INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  ConversationStatus,
  InitiationType,
  type CreateConversationDto,
} from '@hey-hey/contracts/api/models';
import * as request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProjectAccessService } from '../auth/services/project-access.service';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { ConversationController } from '../controllers/conversation.controller';
import { ProjectPersonalSettingsController } from '../controllers/personal-settings.controller';
import type { DomainEventPublisher } from '../core/events/domain-event-publisher';
import { PrismaService } from '../prisma/prisma.service';
import { ConversationService } from '../services/conversation.service';
import { MessageService } from '../services/message.service';
import {
  PERSONAL_SETTINGS_FAMILIES,
  personalSettingsFamilies,
} from '../services/personal-settings/personal-settings.families';
import { PersonalSettingsService } from '../services/personal-settings/personal-settings.service';
import { ConversationWorkflowService } from '../services/workflows/conversation-workflow.service';
import { WorkflowTypeRegistryService } from '../services/workflows/workflow-type-registry.service';
import { ConversationValidation } from '../validation/conversation.validation';
import { OrganizationId, ProjectId, UserId } from '../types';
import {
  InMemoryPostgres,
  startInMemoryPostgres,
} from './helpers/in-memory-postgres';

// The real creation path, settings routes, access guards and message read
// against migrated PostgreSQL: what matters is what another person can read.
jest.setTimeout(180_000);

const FAMILY = 'conversation_transcript_sharing';

describe('Transcript sharing for new conversations', () => {
  const previousDatabase = process.env.PROJECT_DATABASE_URL;
  let database: InMemoryPostgres;
  let app: INestApplication;
  let prisma: PrismaService;
  let conversations: ConversationService;
  let workflow: ConversationWorkflowService;

  let organizationId: OrganizationId;
  let projectId: ProjectId;
  let otherProjectId: ProjectId;
  let creator: UserId;
  let member: UserId;
  let outsider: UserId;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();

    const registry = new WorkflowTypeRegistryService(undefined!);
    const settings = new PersonalSettingsService(
      prisma,
      personalSettingsFamilies,
    );
    const messages = new MessageService(
      ...([prisma] as unknown as ConstructorParameters<typeof MessageService>),
    );
    conversations = new ConversationService(
      prisma,
      new ConversationValidation(),
      {
        publishInTransaction: jest.fn().mockResolvedValue(null),
      } as unknown as DomainEventPublisher,
      undefined!,
      messages,
      undefined!,
      undefined!,
      registry,
      settings,
    );
    workflow = new ConversationWorkflowService(
      conversations,
      registry,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
    );

    const module = await Test.createTestingModule({
      controllers: [ConversationController, ProjectPersonalSettingsController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ConversationService, useValue: conversations },
        { provide: MessageService, useValue: messages },
        { provide: PersonalSettingsService, useValue: settings },
        { provide: PERSONAL_SETTINGS_FAMILIES, useValue: [] },
        ProjectAccessService,
      ],
    })
      .useMocker(() => ({}))
      // Token checking is not under test; the project guards are real.
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest();
          req.user = {
            userId: req.headers['x-test-user'],
            orgMemberships: [],
          };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalGuards(module.get(JwtAuthGuard, { strict: false }));
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    await database?.close();
    process.env.PROJECT_DATABASE_URL = previousDatabase;
  });

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    organizationId = randomUUID() as OrganizationId;
    projectId = randomUUID() as ProjectId;
    otherProjectId = randomUUID() as ProjectId;
    await prisma.db.organization.create({
      data: { id: organizationId, name: 'Org', slug: `s-${organizationId}` },
    });
    creator = await addUser('OWNER');
    member = await addUser('MEMBER');
    outsider = await addUser('MEMBER');
    for (const id of [projectId, otherProjectId]) {
      await prisma.db.project.create({
        data: {
          id,
          organizationId,
          name: 'Project',
          members: {
            create: [
              { userId: creator, role: 'OWNER' },
              { userId: member, role: 'MEMBER' },
            ],
          },
        },
      });
    }
  });

  async function addUser(role: 'OWNER' | 'MEMBER'): Promise<UserId> {
    const id = randomUUID();
    await prisma.db.user.create({
      data: {
        id,
        email: `${id}@example.test`,
        name: 'Person',
        passwordHash: 'unused',
        memberships: { create: { organizationId, role } },
      },
    });
    return id as UserId;
  }

  const projectUrl = (project: ProjectId) =>
    `/api/v1/organizations/${organizationId}/projects/${project}`;

  const share = (
    shared: boolean,
    revision: number,
    project: ProjectId = projectId,
  ) =>
    request(app.getHttpServer())
      .put(`${projectUrl(project)}/me/settings/${FAMILY}`)
      .set('x-test-user', creator)
      .send({
        settingsFamily: FAMILY,
        schemaVersion: 1,
        scope: { type: 'project', projectId: project },
        expectedPersistenceRevision: revision,
        value: { shareNewTranscripts: shared },
      })
      .expect(200);

  const dto = (
    workflowName: 'agent-entity-conversation' | 'agent-session',
    project: ProjectId = projectId,
  ) =>
    ({
      organizationId,
      projectId: project,
      workflowName,
      workflowAboutType:
        workflowName === 'agent-session' ? 'agent-session' : 'task',
      workflowAboutId: randomUUID(),
      initiatedBy: InitiationType.User,
      status: ConversationStatus.NotStarted,
      context: {},
    }) as unknown as CreateConversationDto;

  const start = async (project: ProjectId = projectId) =>
    (await conversations.createConversation(
      dto('agent-entity-conversation', project),
      organizationId,
      { createdBy: creator },
    ))!.id;

  const readAs = (
    reader: UserId,
    conversationId: string,
    project: ProjectId = projectId,
  ) =>
    request(app.getHttpServer())
      .get(
        `${projectUrl(project)}/conversations/${conversationId}/messages/latest`,
      )
      .set('x-test-user', reader);

  it('keeps new conversations private until the creator chooses to share', async () => {
    const conversationId = await start();

    await readAs(creator, conversationId).expect(200);
    await readAs(member, conversationId).expect(403);
  });

  it('shares only later conversations, only in the chosen project', async () => {
    const before = await start();
    await share(true, 0);
    const shared = await start();
    const elsewhere = await start(otherProjectId);

    await readAs(member, shared).expect(200);
    await readAs(outsider, shared).expect(403);
    await readAs(member, before).expect(403);
    await readAs(member, elsewhere, otherProjectId).expect(403);

    await share(false, 1);
    const afterwards = await start();

    await readAs(member, shared).expect(200);
    await readAs(member, afterwards).expect(403);
  });

  it.each(['agent-entity-conversation', 'agent-session'] as const)(
    'applies the choice to a %s started through the workflow path',
    async (workflowName) => {
      await share(true, 0);

      const { conversation } = await workflow.createConversation(
        dto(workflowName),
        organizationId,
        { userId: creator },
      );

      await readAs(member, conversation.id).expect(200);
    },
  );

  it('keeps a conversation with no creator private', async () => {
    await share(true, 0);

    const conversation = await conversations.createConversation(
      dto('agent-entity-conversation'),
      organizationId,
    );

    await readAs(member, conversation!.id).expect(403);
    await readAs(creator, conversation!.id).expect(403);
  });

  it('creates a private conversation, and says why, when the saved choice is unreadable', async () => {
    await prisma.db.userSetting.create({
      data: {
        userId: creator,
        projectId,
        scope: 'project',
        family: FAMILY,
        schemaVersion: 9,
        persistenceRevision: 1,
        value: { shareNewTranscripts: true },
      },
    });
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    const conversationId = await start();

    await readAs(member, conversationId).expect(403);
    expect(JSON.stringify(logged.mock.calls)).toContain(
      'PERSONAL_SETTINGS_STATE_INCONSISTENT',
    );
  });
});
