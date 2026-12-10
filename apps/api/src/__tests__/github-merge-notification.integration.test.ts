import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { load } from 'js-yaml';
import type { OutboxStore } from 'src/services/outbox-store.service';
import { EVENT_TYPES } from 'src/core/events/types/event.types';
import { GitHubWebhookAcceptedEvent } from 'src/core/events/types/domain-events';
import { NotificationGenerationProcessor } from 'src/core/processing/notification-generation-processor.service';
import {
  EntityType,
  NotificationEventType,
} from '@hey-hey/contracts/api/models';
import { EntityRegistryService } from 'src/services/entity-registry/entity-registry.service';
import { NotificationService } from 'src/services/notifications/notification.service';
import { ExternalRecordAssociationService } from 'src/modules/external-records/external-record-association.service';
import { ExternalRecordService } from 'src/modules/external-records/external-record.service';
import { GitHubRecordProjector } from 'src/modules/external-records/github-record-projector.service';
import { GitHubIntegrationHandler } from 'src/integration/handlers/github.integration.handler';
import {
  issuesWebhookPayload,
  openedIssuePayload,
} from 'src/services/external-records/__tests__/github-issue.fixture';
import { OrganizationId, ProjectId } from 'src/types';
import { resolveOpenapiRoot } from '../../test/helpers/openapi-root';

const ORGANIZATION_ID =
  '11111111-1111-4111-8111-111111111111' as OrganizationId;
const PROJECT_ID = '22222222-2222-4222-8222-222222222222' as ProjectId;
const RECIPIENT_ID = '33333333-3333-4333-8333-333333333333';
const ARTIFACT_ID = '44444444-4444-4444-8444-444444444444';
const TASK_ID = '55555555-5555-4555-8555-555555555555';
const INTEGRATION_ID = '66666666-6666-4666-8666-666666666666';

const buildAcceptedMergeEvent = (overrides?: {
  action?: string;
  title?: string;
  inboxId?: string;
  acceptedAt?: string;
}): GitHubWebhookAcceptedEvent => {
  const inboxId = overrides?.inboxId ?? 'inbox-1';
  return {
    id: `github-event-${inboxId}`,
    type: EVENT_TYPES.GITHUB_WEBHOOK.ACCEPTED,
    aggregateId: inboxId,
    payload: {
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      integrationId: INTEGRATION_ID,
      inboxId,
      deliveryId: `delivery-${inboxId}`,
      eventName: 'pull_request',
      action: overrides?.action ?? 'closed',
      repository: {
        id: 42,
        fullName: 'hey-hey/api',
        htmlUrl: 'https://github.com/hey-hey/api',
      },
      pullRequest: {
        id: 100,
        number: 12,
        title: overrides?.title ?? 'Preserve accepted merge facts',
        state: 'closed',
        merged: true,
        mergedAt: '2026-08-18T18:00:00.000Z',
        mergedByLogin: 'octocat',
        htmlUrl: 'https://github.com/hey-hey/api/pull/12',
        headSha: 'abc123',
        baseSha: 'def456',
      },
      acceptedAt: overrides?.acceptedAt ?? '2026-08-18T18:01:00.000Z',
    },
  };
};

/** In-memory stand-in for the tables the merge flow reads and writes. */
const createFakeDatabase = () => {
  const externalRecords: any[] = [];
  const registry: any[] = [];
  const notifications: any[] = [];
  let sequence = 0;

  const db: any = {
    $transaction: async (
      arg: ((tx: any) => Promise<unknown>) | Promise<unknown>[],
    ) => (typeof arg === 'function' ? arg(db) : Promise.all(arg)),
    // Row locking is proven against PostgreSQL in the External Record database tests.
    $queryRaw: async () => [],
    integration: {
      findFirst: jest.fn().mockResolvedValue({ createdBy: RECIPIENT_ID }),
    },
    project: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: PROJECT_ID, createdBy: RECIPIENT_ID }),
    },
    artifact: {
      findMany: jest.fn().mockResolvedValue([{ id: ARTIFACT_ID }]),
    },
    artifactTask: {
      findMany: jest.fn().mockResolvedValue([{ taskId: TASK_ID }]),
    },
    externalRecord: {
      findUnique: async ({ where }: any) => {
        if (where.id) {
          return externalRecords.find((row) => row.id === where.id) ?? null;
        }
        const key = where.integrationId_recordType_providerExternalId;
        return (
          externalRecords.find(
            (row) =>
              row.integrationId === key.integrationId &&
              row.recordType === key.recordType &&
              row.providerExternalId === key.providerExternalId,
          ) ?? null
        );
      },
      create: async ({ data }: any) => {
        sequence += 1;
        const row = {
          id: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
          revision: 1,
          createdAt: new Date(),
          ...data,
        };
        externalRecords.push(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const row = externalRecords.find((entry) => entry.id === where.id);
        const { revision, ...rest } = data;
        Object.assign(row, rest);
        if (revision?.increment) {
          row.revision += revision.increment;
        }
        return row;
      },
    },
    entityRegistry: {
      upsert: async ({ create }: any) => {
        if (
          !registry.some(
            (entry) =>
              entry.entityId === create.entityId &&
              entry.entityType === create.entityType,
          )
        ) {
          registry.push(create);
        }
      },
      findMany: async () => registry,
    },
    notification: {
      findUnique: async ({ where }: any) =>
        notifications.find((row) => row.id === where.id) ?? null,
      create: async ({ data }: any) => {
        const row = {
          readAt: null,
          acknowledgedAt: null,
          dismissedAt: null,
          ...data,
        };
        notifications.push(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const row = notifications.find((entry) => entry.id === where.id);
        Object.assign(row, data);
        return row;
      },
      count: async () => notifications.length,
      findMany: async () => [...notifications],
    },
    notificationDeliveryAttempt: { create: jest.fn() },
    notificationPreference: { findUnique: jest.fn().mockResolvedValue(null) },
  };

  return { db, externalRecords, registry, notifications };
};

const createFlow = (options?: { edgeCreate?: jest.Mock }) => {
  const database = createFakeDatabase();
  const prisma = { db: database.db } as any;
  const edgeClient = {
    create: options?.edgeCreate ?? jest.fn().mockResolvedValue({ id: 'edge' }),
  };

  const storeEventInTransaction = jest.fn<
    ReturnType<OutboxStore['storeEventInTransaction']>,
    Parameters<OutboxStore['storeEventInTransaction']>
  >();
  const externalRecordService = new ExternalRecordService(
    prisma,
    new EntityRegistryService(prisma),
    {
      storeEventInTransaction,
    } as Partial<OutboxStore> as OutboxStore,
  );
  const projector = new GitHubRecordProjector(
    externalRecordService,
    new ExternalRecordAssociationService(
      prisma,
      edgeClient as any,
      () => 'token',
    ),
  );

  const published: any[] = [];
  const processor = new NotificationGenerationProcessor(
    prisma,
    {
      publish: jest.fn(async (event: any) => {
        published.push(event);
        return 'outbox';
      }),
    } as any,
    { getMessage: jest.fn() } as any,
    undefined,
  );
  const notificationService = new NotificationService(
    {
      accessibleProjectIds: jest.fn().mockResolvedValue([PROJECT_ID]),
    } as any,
    prisma,
    { emitSystemNotification: jest.fn() } as any,
    { publish: jest.fn().mockResolvedValue('outbox') } as any,
  );

  // Mirrors CoreProcessor's sequencing: project first, then notify.
  const deliver = async (event: GitHubWebhookAcceptedEvent) => {
    const projected = await projector.projectAcceptedActivity(event);
    if (projected?.kind === 'pull_request_merged') {
      await processor.handleGitHubPullRequestMerged(event, projected);
    }
  };

  const persistPublished = async () => {
    for (const event of published) {
      await notificationService.handleSystemNotificationEvent({
        id: 'system-event',
        ...event,
      });
    }
  };

  const read = () =>
    notificationService.listNotifications({
      organizationId: ORGANIZATION_ID,
      actorUserId: RECIPIENT_ID as any,
      limit: 10,
      offset: 0,
    });

  return {
    database,
    edgeClient,
    deliver,
    published,
    persistPublished,
    read,
    storeEventInTransaction,
  };
};

function loadEventValidator() {
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  const base = 'https://schemas.heyhey.test/';
  const directory = join(resolveOpenapiRoot(), 'specs/schemas');
  for (const file of ['common.yaml', 'external-records.yaml', 'events.yaml']) {
    ajv.addSchema(
      load(readFileSync(join(directory, file), 'utf8')) as object,
      base + file,
    );
  }
  const common = load(
    readFileSync(join(directory, 'common.yaml'), 'utf8'),
  ) as Record<string, { format?: string; pattern?: string }>;
  for (const { format, pattern } of Object.values(common)) {
    if (format?.startsWith('branded-') && pattern) {
      ajv.addFormat(format, new RegExp(pattern));
    }
  }

  return ajv.compile({
    $ref: base + 'events.yaml#/components/schemas/ExternalRecordEvents',
  });
}

describe('GitHub merge External Record projection', () => {
  it('creates neither a record nor a notification for a non-merge delivery', async () => {
    const flow = createFlow();

    await flow.deliver(buildAcceptedMergeEvent({ action: 'synchronize' }));

    expect(flow.database.externalRecords).toHaveLength(0);
    expect(flow.published).toHaveLength(0);
  });

  it('persists one record before one notification that carries its identity, and converges on replay', async () => {
    const flow = createFlow();
    const merge = buildAcceptedMergeEvent();

    await flow.deliver(merge);
    await flow.deliver(merge);

    expect(flow.database.externalRecords).toHaveLength(1);
    const [record] = flow.database.externalRecords;
    expect(record.revision).toBe(1);
    expect(flow.storeEventInTransaction).toHaveBeenCalledTimes(1);
    expect(flow.storeEventInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventType: 'external_record.created',
        aggregateId: record.id,
        payload: {
          payloadType: 'external_record.created',
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          externalRecord: {
            id: record.id,
            organizationId: ORGANIZATION_ID,
            projectId: PROJECT_ID,
            integrationId: record.integrationId,
            externalIdentity: record.providerExternalId,
            provider: 'GITHUB',
            recordType: 'GITHUB_PULL_REQUEST',
            displayLabel: record.displayLabel,
            sourceUrl: record.sourceUrl,
            observedAt: record.observedAt.toISOString(),
            sourceUpdatedAt: record.sourceUpdatedAt?.toISOString(),
            revision: '1',
            schemaVersion: record.schemaVersion,
            locator: record.locator,
          },
        },
      }),
    );
    expect(flow.database.registry).toEqual([
      expect.objectContaining({
        entityId: record.id,
        entityType: 'EXTERNAL_RECORD',
      }),
    ]);

    expect(flow.published).toHaveLength(1);
    expect(flow.published[0].payload.notification).toMatchObject({
      eventType: NotificationEventType.PullRequestMerged,
      entityType: EntityType.ExternalRecord,
      entityId: record.id,
      payload: { externalRecordId: record.id },
    });
    expect(
      flow.published[0].payload.notification.payload.taskId,
    ).toBeUndefined();
  });

  it('reads a persisted merge notification back with its original External Record ID, with no task context', async () => {
    const flow = createFlow();
    flow.database.db.artifact.findMany.mockResolvedValue([]);

    await flow.deliver(buildAcceptedMergeEvent());
    await flow.persistPublished();
    const [record] = flow.database.externalRecords;

    const result = await flow.read();

    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({
      entityId: record.id,
      payload: { externalRecordId: record.id },
    });
  });

  it('bumps the revision only when a discovery fact changes', async () => {
    const flow = createFlow();

    await flow.deliver(buildAcceptedMergeEvent({ inboxId: 'inbox-1' }));
    await flow.deliver(
      buildAcceptedMergeEvent({
        inboxId: 'inbox-2',
        acceptedAt: '2026-08-18T18:02:00.000Z',
      }),
    );
    expect(flow.database.externalRecords[0].revision).toBe(1);

    await flow.deliver(
      buildAcceptedMergeEvent({
        inboxId: 'inbox-3',
        title: 'Retitled',
        acceptedAt: '2026-08-18T18:03:00.000Z',
      }),
    );
    expect(flow.database.externalRecords).toHaveLength(1);
    const validateEvent = loadEventValidator();
    expect(
      flow.storeEventInTransaction.mock.calls.map(
        ([, event]) => event.eventType,
      ),
    ).toEqual(['external_record.created', 'external_record.updated']);
    for (const [, event] of flow.storeEventInTransaction.mock.calls) {
      if (
        event.eventType !== 'external_record.created' &&
        event.eventType !== 'external_record.updated'
      ) {
        throw new Error('Unexpected lifecycle event in External Record outbox');
      }
      const envelope = {
        id: 'outbox-event',
        type: event.eventType,
        aggregateId: event.aggregateId,
        payload: event.payload,
      };
      validateEvent(envelope);
      expect(validateEvent.errors).toBeNull();
      expect(
        validateEvent({
          ...envelope,
          payload: { ...event.payload, body: 'provider-owned content' },
        }),
      ).toBe(false);
      expect(
        validateEvent({
          ...envelope,
          payload: {
            ...event.payload,
            externalRecord: {
              ...event.payload.externalRecord,
              body: 'provider-owned content',
            },
          },
        }),
      ).toBe(false);
    }

    expect(flow.database.externalRecords[0]).toMatchObject({
      revision: 2,
      displayLabel: 'hey-hey/api #12: Retitled',
    });
  });

  it('relates the record to its artifact and task through typed graph edges', async () => {
    const flow = createFlow();

    await flow.deliver(buildAcceptedMergeEvent());
    await new Promise((resolve) => setImmediate(resolve));

    const targets = flow.edgeClient.create.mock.calls.map(
      ([, , dto]: any[]) => [dto.type, dto.targetEntityType, dto.targetNodeId],
    );
    expect(targets).toEqual([
      ['RELATED_TO', 'ARTIFACT', ARTIFACT_ID],
      ['RELATED_TO', 'TASK', TASK_ID],
    ]);
  });

  it.each([
    ['is absent', () => [], undefined],
    ['is ambiguous', () => [{ id: ARTIFACT_ID }, { id: TASK_ID }], undefined],
    [
      'fails in the graph',
      () => [{ id: ARTIFACT_ID }],
      jest.fn().mockRejectedValue(new Error('graph unavailable')),
    ],
  ])(
    'still persists and notifies when association %s',
    async (_name, artifacts, edgeCreate) => {
      const flow = createFlow({ edgeCreate });
      flow.database.db.artifact.findMany.mockResolvedValue(artifacts());

      await flow.deliver(buildAcceptedMergeEvent());

      expect(flow.database.externalRecords).toHaveLength(1);
      expect(flow.published).toHaveLength(1);
    },
  );

  it('emits the notification while the graph request is still pending', async () => {
    const edgeCreate = jest.fn(() => new Promise<never>(() => undefined));
    const flow = createFlow({ edgeCreate });

    await flow.deliver(buildAcceptedMergeEvent());
    await new Promise((resolve) => setImmediate(resolve));

    expect(edgeCreate).toHaveBeenCalled();
    expect(flow.database.externalRecords).toHaveLength(1);
    expect(flow.published).toHaveLength(1);
  });
});

/** The real acceptance handler over an in-memory inbox; returns the events it publishes. */
const createIngestion = () => {
  const inbox = new Map<string, { id: string; acceptedAt: Date }>();
  const accepted: GitHubWebhookAcceptedEvent[] = [];
  const tx = {
    $queryRaw: async () => [],
    gitHubWebhookInbox: {
      findUnique: async ({ where }: any) =>
        inbox.get(where.integrationId_deliveryId.deliveryId) ?? null,
      create: async ({ data }: any) => {
        const row = {
          id: `inbox-${inbox.size + 1}`,
          acceptedAt: new Date(Date.UTC(2026, 10, 20, 10, inbox.size)),
        };
        inbox.set(data.deliveryId, row);
        return row;
      },
    },
  };
  const handler = new GitHubIntegrationHandler(
    undefined!,
    undefined!,
    { $transaction: async (run: any) => run(tx) } as any,
    {
      publishInTransaction: async (_tx: unknown, event: any) => {
        accepted.push({ id: `event-${accepted.length + 1}`, ...event });
      },
    } as any,
    undefined!,
  );

  const receive = (deliveryId: string, payload: any, eventName = 'issues') =>
    handler.handleWebhook(
      {
        payload,
        eventName,
        deliveryId,
        rawBody: Buffer.from(JSON.stringify(payload)),
      },
      {
        id: INTEGRATION_ID,
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
      } as any,
    );

  return { receive, accepted };
};

describe('GitHub issue External Record projection', () => {
  const deliverAll = async (
    flow: ReturnType<typeof createFlow>,
    events: GitHubWebhookAcceptedEvent[],
  ) => {
    for (const event of events) {
      await flow.deliver(event);
    }
  };

  it('creates one record and no notification for an opened issue, however often it arrives', async () => {
    const flow = createFlow();
    const ingestion = createIngestion();

    await ingestion.receive('d-1', issuesWebhookPayload('opened'));
    const retry = await ingestion.receive(
      'd-1',
      issuesWebhookPayload('opened'),
    );
    await ingestion.receive('d-2', issuesWebhookPayload('opened'));
    // The outbox may also hand the same accepted event to projection twice.
    await deliverAll(flow, [...ingestion.accepted, ingestion.accepted[0]!]);

    expect(retry.duplicate).toBe(true);
    expect(ingestion.accepted).toHaveLength(2);
    expect(flow.database.externalRecords).toHaveLength(1);
    expect(flow.database.externalRecords[0]).toMatchObject({
      recordType: 'GITHUB_ISSUE',
      providerExternalId: String(openedIssuePayload.id),
      displayLabel: 'acme/widgets #31: Retries never back off',
      sourceUrl: openedIssuePayload.html_url,
      locator: {
        type: 'GITHUB_ISSUE',
        repositoryName: 'acme/widgets',
        issueNumber: 31,
      },
      revision: 1,
    });
    expect(JSON.stringify(flow.database.externalRecords)).not.toContain(
      openedIssuePayload.body,
    );
    expect(flow.published).toHaveLength(0);

    const validateEvent = loadEventValidator();
    const [, created] = flow.storeEventInTransaction.mock.calls[0]!;
    validateEvent({
      id: 'outbox-event',
      type: created.eventType,
      aggregateId: created.aggregateId,
      payload: created.payload,
    });
    expect(validateEvent.errors).toBeNull();
  });

  it.each(['edited', 'closed', 'reopened', 'transferred', 'deleted'])(
    'neither creates nor updates a record when an issue is %s',
    async (action) => {
      const flow = createFlow();
      const ingestion = createIngestion();
      const later = issuesWebhookPayload(action, {
        ...openedIssuePayload,
        title: 'Retitled later',
      });

      await ingestion.receive('d-before', later);
      await deliverAll(flow, ingestion.accepted);
      expect(flow.database.externalRecords).toHaveLength(0);

      await ingestion.receive('d-open', issuesWebhookPayload('opened'));
      await ingestion.receive('d-after', later);
      await deliverAll(flow, ingestion.accepted.slice(1));

      expect(flow.database.externalRecords).toHaveLength(1);
      expect(flow.database.externalRecords[0]).toMatchObject({
        revision: 1,
        displayLabel: 'acme/widgets #31: Retries never back off',
      });
      expect(flow.published).toHaveLength(0);
    },
  );

  it('still accepts a delivery with an unusable issue, and records nothing', async () => {
    const flow = createFlow();
    const ingestion = createIngestion();

    const result = await ingestion.receive(
      'd-bad',
      issuesWebhookPayload('opened', {
        ...openedIssuePayload,
        number: 'thirty-one',
      }),
    );
    await deliverAll(flow, ingestion.accepted);

    expect(result).toMatchObject({ accepted: true, duplicate: false });
    expect(ingestion.accepted).toHaveLength(1);
    expect(flow.database.externalRecords).toHaveLength(0);
    expect(flow.published).toHaveLength(0);
  });
});
