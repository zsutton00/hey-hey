import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  type InMemoryPostgres,
  startInMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import { PrismaService } from '../../../prisma/prisma.service';
import type { ConversationId } from '../../../types';
import { PendingTriggerService } from '../pending-trigger.service';

// The lookup's rules live in SQL, so they run against the shipped migrations
// on a real PostgreSQL engine.
jest.setTimeout(180_000);

const NODE_ID = 'FeatureSyncAnalyze';

describe('PendingTriggerService.resolvePendingTriggerForNode', () => {
  const previousDatabaseUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID();
  const projectId = randomUUID();
  let database: InMemoryPostgres | undefined;
  let prisma: PrismaService;
  let service: PendingTriggerService;
  let warn: jest.SpyInstance;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    service = new PendingTriggerService(prisma);

    await prisma.db.organization.create({
      data: {
        id: organizationId,
        name: 'Pending triggers',
        slug: `pending-${organizationId}`,
      },
    });
    await prisma.db.project.create({
      data: { id: projectId, organizationId, name: 'Pending triggers' },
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

  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  async function createConversation(): Promise<ConversationId> {
    const { id } = await prisma.db.conversation.create({
      data: { organizationId, projectId, initiatedBy: 'USER' },
    });

    return id;
  }

  /** A conversation whose other system messages are large and unrelated. */
  async function createBusyConversation(): Promise<ConversationId> {
    const conversationId = await createConversation();

    for (let index = 0; index < 5; index += 1) {
      await addSystemMessage(conversationId, {
        response: `Progress update ${index}. ${'detail '.repeat(5_000)}`,
      });
    }

    return conversationId;
  }

  async function addSystemMessage(
    conversationId: ConversationId,
    data: Prisma.InputJsonObject,
    position: { id?: string; createdAt?: Date | null } = {},
  ): Promise<string> {
    const createdAt =
      position.createdAt === undefined ? new Date() : position.createdAt;
    const { id } = await prisma.db.message.create({
      data: {
        id: position.id,
        conversationId,
        projectId,
        type: 'SYSTEM',
        userId: 'system',
        data,
        createdAt,
        contentUpdatedAt: createdAt,
      },
    });

    return id;
  }

  function trigger(
    overrides: Prisma.InputJsonObject = {},
  ): Prisma.InputJsonObject {
    return {
      response: '',
      hidden: true,
      triggersAgent: {
        promptType: 'feature_sync_analyze',
        nodeId: NODE_ID,
        payload: { context: 'context '.repeat(500) },
        ...overrides,
      },
    };
  }

  function completionOf(triggerMessageId: string): Prisma.InputJsonObject {
    return {
      response: 'Nothing to flag.',
      completesExternalAgentNode: {
        nodeId: NODE_ID,
        action: 'NO_DISCREPANCY',
        completesTriggerMessageId: triggerMessageId,
      },
    };
  }

  async function resolve(conversationId: ConversationId) {
    const { triggerMessageId } = await service.resolvePendingTriggerForNode(
      conversationId,
      NODE_ID,
    );

    return triggerMessageId;
  }

  it('finds the open trigger when the conversation has no agent session or stored open-trigger row', async () => {
    const conversationId = await createBusyConversation();
    const open = await addSystemMessage(conversationId, trigger());

    expect(
      await prisma.db.pendingOpenTrigger.count({ where: { conversationId } }),
    ).toBe(0);
    expect(await resolve(conversationId)).toBe(open);
    expect(warn).not.toHaveBeenCalled();
  });

  it('closes a trigger only by a completion that refers to it', async () => {
    const conversationId = await createBusyConversation();
    const first = await addSystemMessage(conversationId, trigger());
    await addSystemMessage(conversationId, completionOf(first));

    expect(await resolve(conversationId)).toBeNull();

    const second = await addSystemMessage(conversationId, trigger());

    expect(await resolve(conversationId)).toBe(second);
  });

  it('ignores triggers for other steps and other conversations', async () => {
    const conversationId = await createBusyConversation();
    const otherConversationId = await createConversation();
    await addSystemMessage(conversationId, trigger({ nodeId: 'OtherStep' }));
    await addSystemMessage(otherConversationId, trigger());

    expect(await resolve(conversationId)).toBeNull();
  });

  it.each([
    ['an operation ID', randomUUID()],
    ['a null operation ID', null],
  ])('ignores a trigger that carries %s', async (_label, operationId) => {
    const conversationId = await createBusyConversation();
    const ordinary = await addSystemMessage(conversationId, trigger());
    await addSystemMessage(conversationId, trigger({ operationId }));

    expect(await resolve(conversationId)).toBe(ordinary);
    expect(warn).not.toHaveBeenCalled();
  });

  it('ignores triggers and completions that have not entered the timeline', async () => {
    const conversationId = await createBusyConversation();
    const open = await addSystemMessage(conversationId, trigger());
    await addSystemMessage(conversationId, trigger(), { createdAt: null });
    await addSystemMessage(conversationId, completionOf(open), {
      createdAt: null,
    });

    expect(await resolve(conversationId)).toBe(open);
    expect(warn).not.toHaveBeenCalled();
  });

  it('returns the newest of several open triggers and logs the anomaly', async () => {
    const conversationId = await createBusyConversation();
    const newest = await addSystemMessage(conversationId, trigger(), {
      createdAt: new Date('2026-01-01T00:00:05Z'),
    });
    const oldest = await addSystemMessage(conversationId, trigger(), {
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });

    expect(await resolve(conversationId)).toBe(newest);
    expect(warn).toHaveBeenCalledTimes(1);

    const warning = String(warn.mock.calls[0]?.[0]);
    for (const detail of [conversationId, NODE_ID, newest, oldest]) {
      expect(warning).toContain(detail);
    }
  });

  it('settles equal times by the highest ID', async () => {
    const conversationId = await createConversation();
    const createdAt = new Date('2026-01-01T00:00:00Z');
    const suffix = randomUUID().slice(1);
    const highest = `f${suffix}`;
    await addSystemMessage(conversationId, trigger(), {
      id: highest,
      createdAt,
    });
    await addSystemMessage(conversationId, trigger(), {
      id: `a${suffix}`,
      createdAt,
    });

    expect(await resolve(conversationId)).toBe(highest);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('returns none for a conversation with no system messages', async () => {
    expect(await resolve(await createConversation())).toBeNull();
  });
});
