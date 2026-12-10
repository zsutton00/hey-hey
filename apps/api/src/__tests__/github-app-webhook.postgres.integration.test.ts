import { GitHubWebhookAcceptedEvent } from '../core/events/types/domain-events';
import { ExternalRecordService } from '../modules/external-records/external-record.service';
import { GitHubRecordProjector } from '../modules/external-records/github-record-projector.service';
import { EntityRegistryService } from '../services/entity-registry/entity-registry.service';
import { createHmac, randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { Request } from 'express';
import { WebhookController } from '../controllers/webhook.controller';
import { DomainEventPublisher } from '../core/events/domain-event-publisher';
import { GitHubIntegrationHandler } from '../integration/handlers/github.integration.handler';
import { PrismaService } from '../prisma/prisma.service';
import { ArtifactService } from '../services/artifacts/artifact.service';
import { ConfigEncryptionService } from '../services/config-encryption.service';
import { GitHubAppWebhookService } from '../services/integrations/github-app-webhook.service';
import { OutboxStore } from '../services/outbox-store.service';
import { GitHubWebhookPayload } from '../types/webhook.types';
import {
  InMemoryPostgres,
  startInMemoryPostgres,
} from './helpers/in-memory-postgres';

// The shared GitHub App receiver against the shipped schema: real routing query, real inbox and
// outbox writes, real access-change updates. Only GitHub itself is played by the test.
jest.setTimeout(180_000);

const SECRET = 'environment-app-webhook-secret';

/** Two organizations on GitHub, each with its own installation of the one App. */
const ACME = { installationId: 1001, repository: repo(501, 'acme/api') };
const GLOBEX = { installationId: 2002, repository: repo(702, 'globex/web') };

function repo(id: number, fullName: string) {
  return {
    id,
    name: fullName.split('/')[1]!,
    full_name: fullName,
    html_url: `https://github.com/${fullName}`,
    clone_url: `https://github.com/${fullName}.git`,
    ssh_url: `git@github.com:${fullName}.git`,
    private: true,
    owner: { login: fullName.split('/')[0]!, id: 7, type: 'Organization' },
  } as const;
}

function mergedPullRequest(
  installationId: number,
  repository: ReturnType<typeof repo>,
): GitHubWebhookPayload {
  return {
    action: 'closed',
    installation: { id: installationId },
    repository,
    pull_request: {
      id: 9001,
      number: 12,
      title: 'Route deliveries through the shared receiver',
      state: 'closed',
      merged: true,
      merged_at: '2026-12-10T08:00:00.000Z',
      merged_by: { login: 'octocat' },
      html_url: `${repository.html_url}/pull/12`,
      head: { sha: 'abc123' },
      base: { sha: 'def456' },
    },
  };
}

describe('Shared GitHub App webhook', () => {
  const previous = {
    database: process.env.PROJECT_DATABASE_URL,
    secret: process.env.GITHUB_APP_WEBHOOK_SECRET,
  };
  let database: InMemoryPostgres;
  let prisma: PrismaService;
  let controller: WebhookController;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    process.env.GITHUB_APP_WEBHOOK_SECRET = SECRET;
    prisma = new PrismaService();
    await prisma.$connect();

    const handler = new GitHubIntegrationHandler(
      {} as ConfigEncryptionService,
      {} as ArtifactService,
      prisma,
      new DomainEventPublisher(new OutboxStore(prisma)),
      undefined!,
    );
    controller = new WebhookController(
      new GitHubAppWebhookService(prisma, handler),
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await database.close();
    for (const [key, value] of [
      ['PROJECT_DATABASE_URL', previous.database],
      ['GITHUB_APP_WEBHOOK_SECRET', previous.secret],
    ] as const) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  async function seedProject(name: string) {
    const organizationId = randomUUID();
    const userId = randomUUID();
    await prisma.db.organization.create({
      data: { id: organizationId, name, slug: `gh-${organizationId}` },
    });
    await prisma.db.user.create({
      data: {
        id: userId,
        email: `gh-${userId}@example.test`,
        name,
        passwordHash: 'unused',
        defaultOrganizationId: organizationId,
        memberships: { create: { organizationId, role: 'OWNER' } },
      },
    });
    const project = await prisma.db.project.create({
      data: { organizationId, name, createdBy: userId },
    });
    return { organizationId, projectId: project.id, userId };
  }

  /** A connection as GitHub App Connect stores it after signed-in confirmation. */
  async function connect(
    project: { organizationId: string; projectId: string; userId: string },
    installationId: number,
    repositories: Array<ReturnType<typeof repo>>,
  ) {
    return prisma.db.integration.create({
      data: {
        organizationId: project.organizationId,
        projectId: project.projectId,
        name: `GitHub ${randomUUID()}`,
        type: 'GITHUB',
        state: 'ACTIVE',
        connectionStatus: 'CONNECTED',
        createdBy: project.userId,
        config: {
          connectionKind: 'github_app',
          installationId,
          installationAccount: {
            login: repositories[0]!.owner.login,
            type: 'Organization',
          },
          repositories: repositories.map((repository) => ({
            id: repository.id,
            fullName: repository.full_name,
            owner: repository.owner.login,
            defaultBranch: 'main',
            url: repository.html_url,
          })),
          token: { _encrypted: true, data: 'opaque' },
        },
      },
    });
  }

  function deliver(
    eventName: string,
    payload: object,
    deliveryId: string = randomUUID(),
    secret: string = SECRET,
  ) {
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = `sha256=${createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex')}`;
    return controller.handleGitHubWebhook(
      { rawBody } as Request & { rawBody: Buffer },
      payload as GitHubWebhookPayload,
      eventName,
      signature,
      deliveryId,
    );
  }

  async function effectsOf(deliveryId: string) {
    const inbox = await prisma.db.gitHubWebhookInbox.findMany({
      where: { deliveryId },
    });
    const events = await prisma.db.outboxEvent.findMany({
      where: {
        eventType: 'github.webhook.accepted',
        aggregateId: { in: inbox.map(({ id }) => id) },
      },
    });
    return { inbox, events };
  }

  it('hands one delivery to each bound project, across organizations, once', async () => {
    const first = await seedProject('First');
    const second = await seedProject('Second');
    const elsewhere = await seedProject('Elsewhere');
    await connect(first, ACME.installationId, [ACME.repository]);
    await connect(second, ACME.installationId, [ACME.repository]);
    const globexConnection = await connect(elsewhere, GLOBEX.installationId, [
      GLOBEX.repository,
    ]);

    const acmeDelivery = randomUUID();
    const merge = mergedPullRequest(ACME.installationId, ACME.repository);
    await expect(deliver('pull_request', merge, acmeDelivery)).resolves.toEqual(
      { accepted: true },
    );
    // A sequential retry and two concurrent retries repeat nothing.
    await deliver('pull_request', merge, acmeDelivery);
    await Promise.all([
      deliver('pull_request', merge, acmeDelivery),
      deliver('pull_request', merge, acmeDelivery),
    ]);

    const acme = await effectsOf(acmeDelivery);
    expect(acme.inbox.map(({ projectId }) => projectId).sort()).toEqual(
      [first.projectId, second.projectId].sort(),
    );
    expect(acme.events).toHaveLength(2);
    const payloads = acme.events.map(
      ({ payload }) => payload as Record<string, unknown>,
    );
    expect(payloads.map(({ projectId }) => projectId).sort()).toEqual(
      [first.projectId, second.projectId].sort(),
    );
    expect(payloads[0]).toMatchObject({
      eventName: 'pull_request',
      deliveryId: acmeDelivery,
      repository: { id: ACME.repository.id, fullName: 'acme/api' },
      pullRequest: { merged: true, mergedByLogin: 'octocat', number: 12 },
    });

    const globexDelivery = randomUUID();
    await deliver(
      'pull_request',
      mergedPullRequest(GLOBEX.installationId, GLOBEX.repository),
      globexDelivery,
    );
    const globex = await effectsOf(globexDelivery);
    expect(globex.inbox.map(({ integrationId }) => integrationId)).toEqual([
      globexConnection.id,
    ]);
  });

  it('keeps one receipt, accepted event and issue record across reconnection', async () => {
    const project = await seedProject('Issues');
    const repository = repo(811, 'initech/app');
    const original = await connect(project, 3003, [repository]);

    const deliveryId = randomUUID();
    const payload = {
      action: 'opened',
      installation: { id: 3003 },
      repository,
      issue: {
        id: 4401,
        number: 7,
        title: 'Broken login',
        state: 'open',
        html_url: `${repository.html_url}/issues/7`,
        user: { login: 'reporter' },
        created_at: '2026-12-10T08:00:00Z',
      },
    };
    await deliver('issues', payload, deliveryId);
    await prisma.db.integration.update({
      where: { id: original.id },
      data: { deletedAt: new Date() },
    });
    await connect(project, 3003, [repository]);
    await deliver('issues', payload, deliveryId);

    const { inbox, events } = await effectsOf(deliveryId);
    expect(inbox).toHaveLength(1);
    expect(events).toHaveLength(1);
    const projector = new GitHubRecordProjector(
      new ExternalRecordService(
        prisma,
        new EntityRegistryService(prisma),
        new OutboxStore(prisma),
      ),
      undefined!,
    );
    for (const event of events) {
      await projector.projectAcceptedActivity({
        id: event.id,
        type: 'github.webhook.accepted',
        aggregateId: event.aggregateId,
        payload:
          event.payload as unknown as GitHubWebhookAcceptedEvent['payload'],
      });
    }
    expect(
      await prisma.db.externalRecord.count({
        where: { projectId: project.projectId },
      }),
    ).toBe(1);
    expect(events[0]!.payload).toMatchObject({
      projectId: project.projectId,
      action: 'opened',
      issue: { id: 4401, number: 7, authorLogin: 'reporter' },
    });
  });

  it('produces no project effects for a bad signature or an unbound installation', async () => {
    const project = await seedProject('Guarded');
    const repository = repo(912, 'umbrella/core');
    await connect(project, 4004, [repository]);
    const merge = mergedPullRequest(4004, repository);

    const forged = randomUUID();
    await expect(
      deliver('pull_request', merge, forged, 'not-the-app-secret'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect((await effectsOf(forged)).inbox).toHaveLength(0);

    const unbound = randomUUID();
    await expect(
      deliver('pull_request', mergedPullRequest(9999, repository), unbound),
    ).resolves.toEqual({ accepted: true });
    expect((await effectsOf(unbound)).inbox).toHaveLength(0);

    const unboundRepository = randomUUID();
    await deliver(
      'pull_request',
      mergedPullRequest(4004, repo(913, 'umbrella/other')),
      unboundRepository,
    );
    expect((await effectsOf(unboundRepository)).inbox).toHaveLength(0);
  });

  it('stops routing when access is withdrawn and resumes when it is restored', async () => {
    const project = await seedProject('Access');
    const kept = repo(1201, 'hooli/kept');
    const dropped = repo(1202, 'hooli/dropped');
    await connect(project, 5005, [kept, dropped]);
    const routed = async (repository: ReturnType<typeof repo>) => {
      const deliveryId = randomUUID();
      await deliver(
        'pull_request',
        mergedPullRequest(5005, repository),
        deliveryId,
      );
      return (await effectsOf(deliveryId)).inbox.length;
    };

    const grant = {
      action: 'added',
      installation: { id: 5005 },
      repositories_added: [{ id: dropped.id }],
      repositories_removed: [],
    };
    const grantDeliveryId = randomUUID();
    await deliver('installation_repositories', grant, grantDeliveryId);
    await deliver('installation_repositories', {
      action: 'removed',
      installation: { id: 5005 },
      repositories_added: [],
      repositories_removed: [{ id: dropped.id }],
    });
    await deliver('installation_repositories', grant, grantDeliveryId);
    expect(await routed(dropped)).toBe(0);
    expect(await routed(kept)).toBe(1);

    await deliver('installation_repositories', grant);
    expect(await routed(dropped)).toBe(1);

    await deliver('installation', {
      action: 'suspend',
      installation: { id: 5005 },
    });
    expect(await routed(kept)).toBe(0);
    await deliver('installation', {
      action: 'unsuspend',
      installation: { id: 5005 },
    });
    expect(await routed(kept)).toBe(1);

    await deliver('installation', {
      action: 'deleted',
      installation: { id: 5005 },
    });
    await deliver('installation', {
      action: 'unsuspend',
      installation: { id: 5005 },
    });
    expect(await routed(kept)).toBe(0);
  });
});
