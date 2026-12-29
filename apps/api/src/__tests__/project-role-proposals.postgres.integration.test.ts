import { randomUUID } from 'node:crypto';
import {
  type ExecutionContext,
  ForbiddenException,
  type INestApplication,
  Logger,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { OrganizationRole, ProjectRole } from '@prisma/client';
import * as request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProjectRoleGuard } from '../auth/guards/project-role.guard';
import { ProjectAccessService } from '../auth/services/project-access.service';
import { ProjectResourceAccessService } from '../auth/services/project-resource-access.service';
import { ProposalController } from '../controllers/proposal.controller';
import { ServiceController } from '../controllers/service.controller';
import { TaskController } from '../controllers/task.controller';
import { PrismaService } from '../prisma/prisma.service';
import type { AgentEdgeClientService } from '../services/agent-edge-client.service';
import { ProjectApprovalPolicyStore } from '../services/proposal/project-approval-policy.store';
import { ProposalApprovalService } from '../services/proposal/proposal-approval.service';
import type { StampedCreateProposalDto } from '../services/proposal/proposal.types';
import { ProposalService } from '../services/proposal/proposal.service';
import { ServiceService } from '../services/service/service.service';
import { TaskService } from '../services/tasks/task.service';
import type { OrganizationId, ProjectId, UserId } from '../types';
import {
  type InMemoryPostgres,
  startInMemoryPostgres,
} from './helpers/in-memory-postgres';
import { createProposalApprovalStack } from './helpers/proposal-approval-stack';

jest.setTimeout(180_000);

const NEW_ITEM = '00000000-0000-0000-0000-000000000000';

describe('proposals and stored owners by project role', () => {
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  const updateService = jest.fn(async () => ({}));
  let database: InMemoryPostgres;
  let prisma: PrismaService;
  let app: INestApplication;
  let stack: Awaited<ReturnType<typeof createProposalApprovalStack>>;
  let organizationId: OrganizationId;
  let projectId: ProjectId;
  let featureId: string;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    const graph = { createBatch: async () => [], findIncident: async () => [] };
    stack = await createProposalApprovalStack(
      prisma,
      graph as unknown as AgentEdgeClientService,
    );

    const module = await Test.createTestingModule({
      controllers: [ProposalController, ServiceController, TaskController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ProposalService, useValue: stack.proposals },
        { provide: ProposalApprovalService, useValue: stack.approval },
        { provide: TaskService, useValue: stack.tasks },
        { provide: ServiceService, useValue: { update: updateService } },
        ProjectAccessService,
        ProjectResourceAccessService,
        ProjectRoleGuard,
        { provide: APP_GUARD, useExisting: JwtAuthGuard },
        { provide: APP_GUARD, useExisting: ProjectRoleGuard },
        JwtAuthGuard,
      ],
    })
      .useMocker(() => ({}))
      // Token checking is not under test.
      .overrideProvider(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const http = context.switchToHttp().getRequest();
          http.user = {
            userId: http.headers['x-test-user'],
            orgMemberships: [],
          };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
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

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockReturnValue(undefined);
    updateService.mockClear();
    organizationId = randomUUID() as OrganizationId;
    await prisma.organization.create({
      data: { id: organizationId, name: 'Roles', slug: organizationId },
    });
    projectId = await addProject();
    await stack.registry.refresh();
    const feature = await prisma.$transaction((tx) =>
      stack.tasks.createInTransaction(
        tx,
        organizationId,
        null,
        { name: 'Filters', type: 'FEATURE', tag: 'product', sections: [] },
        projectId,
      ),
    );
    featureId = feature.id;
  });

  afterEach(() => jest.restoreAllMocks());

  async function addProject(): Promise<ProjectId> {
    const id = randomUUID() as ProjectId;
    await prisma.project.create({
      data: { id, name: 'Roles', organizationId },
    });
    return id;
  }

  async function addPerson(
    projectRole: ProjectRole,
    organizationRole: OrganizationRole = 'MEMBER',
  ): Promise<UserId> {
    const id = randomUUID() as UserId;
    await prisma.user.create({
      data: {
        id,
        name: 'Person',
        email: `${id}@example.test`,
        passwordHash: 'unused',
        memberships: { create: { organizationId, role: organizationRole } },
      },
    });
    await join(id, projectId, projectRole);
    return id;
  }

  const join = (userId: UserId, project: ProjectId, role: ProjectRole) =>
    prisma.projectMember.create({ data: { userId, projectId: project, role } });

  const proposals = (id = '') =>
    `/api/v1/organizations/${organizationId}/projects/${projectId}/proposals${id && `/${id}`}`;

  const newTask = () => ({
    type: 'SINGLE',
    action: 'CREATE',
    targetEntityId: NEW_ITEM,
    targetEntityType: 'TASK',
    title: 'Add a task',
    eli5: 'Adds a task.',
    updates: {
      name: 'Saved filters',
      type: 'STANDARD',
      parentTaskId: featureId,
      sections: [{ key: 'description', content: 'Keep filters on reload.' }],
    },
    influences: [],
  });

  const propose = (userId: UserId) =>
    request(app.getHttpServer())
      .post(proposals())
      .set('x-test-user', userId)
      .send(newTask());

  const proposeAsAgentOf = (userId: UserId) =>
    stack.proposals.create(organizationId, projectId, userId, {
      ...newTask(),
      requestorContext: {
        userId,
        organizationId,
        toolName: 'create_work_item',
        timestamp: new Date().toISOString(),
        source: 'agent',
      },
    } as unknown as StampedCreateProposalDto);

  const storedProposals = () =>
    prisma.proposal.findMany({ where: { organizationId } });

  it('lets the project role, not the organization role, decide who proposes', async () => {
    const reader = await addPerson('VIEWER', 'MEMBER');
    const architect = await addPerson('ARCHITECT', 'VIEWER');

    await propose(reader).expect(403);
    await expect(proposeAsAgentOf(reader)).rejects.toThrow(ForbiddenException);
    expect(await storedProposals()).toEqual([]);

    await propose(architect).expect(201);
    await proposeAsAgentOf(architect);
    expect(await storedProposals()).toHaveLength(2);
  });

  it('refuses a VIEWER every decision on a proposal, and lets a MEMBER approve it', async () => {
    const author = await addPerson('MEMBER');
    const reader = await addPerson('VIEWER');
    const member = await addPerson('MEMBER');
    const proposal = await proposeAsAgentOf(author);
    const as = (userId: UserId) => ({ 'x-test-user': userId });
    const http = request(app.getHttpServer());

    await http.get(proposals(proposal.id)).set(as(reader)).expect(200);
    for (const update of [{ title: 'Other' }, { status: 'APPROVED' }]) {
      await http
        .patch(proposals(proposal.id))
        .set(as(reader))
        .send(update)
        .expect(403);
    }
    await http
      .post(`${proposals(proposal.id)}/reject`)
      .set(as(reader))
      .send({ reason: 'No' })
      .expect(403);
    await http.delete(proposals(proposal.id)).set(as(reader)).expect(403);
    await expect(
      stack.approval.approve(proposal.id, organizationId, projectId, reader),
    ).rejects.toThrow(ForbiddenException);
    expect(await storedProposals()).toMatchObject([
      { id: proposal.id, status: 'DRAFT', title: 'Add a task' },
    ]);

    await http
      .patch(proposals(proposal.id))
      .set(as(member))
      .send({ status: 'APPROVED' })
      .expect(200);
    expect(await storedProposals()).toMatchObject([{ status: 'APPROVED' }]);
    expect(
      await prisma.task.count({ where: { parentTaskId: featureId } }),
    ).toBe(1);
  });

  it('never waits for a VIEWER to approve', async () => {
    await new ProjectApprovalPolicyStore(prisma).write(projectId, 0, [
      {
        conditions: {},
        requirement: 'PROJECT_REQUIRED',
        requiredApprovals: 2,
        allowsProposerApproval: false,
      },
    ]);
    const owner = await addPerson('OWNER');
    await addPerson('VIEWER');
    const proposal = await proposeAsAgentOf(owner);

    const result = await stack.approval.approve(
      proposal.id,
      organizationId,
      projectId,
      owner,
    );

    expect(result).toMatchObject({ enacted: true });
  });

  it('applies a role change to the next request', async () => {
    const person = await addPerson('MEMBER');
    await propose(person).expect(201);

    await prisma.projectMember.updateMany({
      where: { userId: person, projectId },
      data: { role: 'VIEWER' },
    });

    await propose(person).expect(403);
  });

  it('uses the project an item is stored in, whatever project the caller names', async () => {
    const reader = await addPerson('VIEWER');
    const elsewhere = await addProject();
    await join(reader, elsewhere, 'OWNER');
    const stored = await prisma.service.create({
      data: { organizationId, projectId, name: 'Stored here' },
    });
    const rename = (userId: UserId) =>
      request(app.getHttpServer())
        .patch(`/api/v1/organizations/${organizationId}/services/${stored.id}`)
        .set('x-test-user', userId)
        .send({ name: 'Renamed', projectId: elsewhere });

    await rename(reader).expect(403);
    expect(updateService).not.toHaveBeenCalled();

    await request(app.getHttpServer())
      .delete(
        `/api/v1/organizations/${organizationId}/projects/${elsewhere}/work-items/${featureId}`,
      )
      .set('x-test-user', reader)
      .expect(403);
    expect(await prisma.task.findUnique({ where: { id: featureId } })).toEqual(
      expect.objectContaining({ archivedAt: null }),
    );

    const member = await addPerson('MEMBER');
    await join(member, elsewhere, 'MEMBER');
    await rename(member).expect(200);
    expect(updateService).toHaveBeenCalledTimes(1);
  });
});
