import { randomUUID } from 'node:crypto';
import { EntityType } from '@prisma/client';
import {
  AgentSessionConfigValidationV1,
  AgentSessionType,
  ValidationLaunchContext,
} from '@hey-hey/contracts/api/models';
import { PrismaService } from '../prisma/prisma.service';
import { AgentSessionService } from '../services/agent-session.service';
import type { OrganizationId, ProjectId, UserId } from '../types';
import {
  InMemoryPostgres,
  startInMemoryPostgres,
} from './helpers/in-memory-postgres';

// What a validation session validates must survive a reload, so it is saved and
// read back through the shipped migrations and real PostgreSQL.
jest.setTimeout(180_000);

describe('validation session target', () => {
  const previousDatabaseUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID() as OrganizationId;
  const projectId = randomUUID() as ProjectId;
  const userId = randomUUID() as UserId;
  const machineId = randomUUID();
  const taskId = randomUUID();

  let database: InMemoryPostgres;
  let prisma: PrismaService;
  let sessions: AgentSessionService;

  const configFor = (
    scope: ValidationLaunchContext.ScopeEnum,
    model = 'claude-opus-5-5',
  ) =>
    ({
      type: AgentSessionConfigValidationV1.TypeEnum.Validation,
      version: AgentSessionConfigValidationV1.VersionEnum.V1,
      model,
      effort: 'high',
      target: { scope, entityId: taskId },
    }) satisfies AgentSessionConfigValidationV1;

  const create = (config?: AgentSessionConfigValidationV1) =>
    sessions.create(organizationId, projectId, userId, {
      projectId,
      sessionDate: new Date().toISOString(),
      type: AgentSessionType.Validation,
      entityType: EntityType.TASK,
      entityId: taskId,
      ...(config ? { config } : {}),
    });

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    sessions = new AgentSessionService(
      prisma,
      {
        publishInTransaction: jest.fn().mockResolvedValue(randomUUID()),
      } as never,
      {} as never,
      { registerEntity: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
    );

    await prisma.db.user.create({
      data: {
        id: userId,
        email: 'validation-target@example.com',
        name: 'Ana',
        passwordHash: 'integration-test-password-hash',
      },
    });
    await prisma.db.organization.create({
      data: { id: organizationId, name: 'Acme', slug: `acme-${randomUUID()}` },
    });
    await prisma.db.organizationMember.create({
      data: { organizationId, userId },
    });
    await prisma.db.project.create({
      data: { id: projectId, organizationId, name: 'Shop', status: 'ACTIVE' },
    });
    await prisma.db.task.create({
      data: {
        id: taskId,
        organizationId,
        projectId,
        name: 'Lock accounts',
        type: 'STANDARD',
        status: 'ACTIVE',
      },
    });
    await prisma.db.machine.create({
      data: {
        id: machineId,
        userId,
        name: 'Laptop',
        publicKey: 'key',
        tokenHash: randomUUID(),
      },
    });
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

  it.each(Object.values(ValidationLaunchContext.ScopeEnum))(
    'reads back what a %s validation was asked to validate',
    async (scope) => {
      const config = configFor(scope);
      const created = await create(config);
      expect(created.config).toEqual(config);

      const read = await sessions.findOne(organizationId, created.id);
      expect(read.config).toEqual(config);
    },
  );

  it('lets a session created without a target load, then save one when it starts', async () => {
    const created = await create();
    const stuck = await sessions.findOne(organizationId, created.id);
    expect(stuck.config).toBeNull();
    expect(stuck.provider).toBeUndefined();

    const config = configFor(ValidationLaunchContext.ScopeEnum.Task, 'gpt-6');
    await sessions.update(organizationId, created.id, {
      machineId,
      provider: 'codex',
      config,
    });

    const read = await sessions.findOne(organizationId, created.id);
    expect(read).toMatchObject({ config, provider: 'codex', machineId });
  });

  it('refuses a target that names no item', async () => {
    await expect(
      create({
        ...configFor(ValidationLaunchContext.ScopeEnum.Task),
        target: {
          scope: ValidationLaunchContext.ScopeEnum.Task,
          entityId: 'not-an-id',
        },
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
