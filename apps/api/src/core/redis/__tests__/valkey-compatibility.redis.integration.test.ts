import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import Redis from 'ioredis';
import type { MachineEffectProofDto } from '@hey-hey/contracts/api/models';
import { AccountProofThrottleService } from '../../../auth/passkeys/account-proof-throttle.service';
import { PasswordRecoveryThrottleService } from '../../../auth/services/password-recovery-throttle.service';
import type { PrismaService } from '../../../prisma/prisma.service';
import { AgentSessionCurrentStateProjection } from '../../../services/agent-session-current-state-projection.service';
import { AgentSessionOutputAttentionProjection } from '../../../services/agent-session-output-attention-projection.service';
import { ConversationPhaseProjection } from '../../../services/conversation-phase-projection.service';
import { MachineEffectAdmissionService } from '../../../services/machine-effect-admission/machine-effect-admission.service';
import type { MachineId, UserId } from '../../../types';
import { RedisMessageBus } from '../../events/redis-message-bus.service';
import { EVENT_TYPES } from '../../events/types/event.types';
import { canonicalizeJcs } from '../../websockets/trigger-canonicalization';
import { RedisService } from '../redis.service';

/**
 * Proves that a Valkey-compatible server runs the API's own Lua scripts and
 * pub/sub exactly as the API expects. The desktop runtime accepts a server
 * only after this suite passes against it (see scripts/desktop-runtime).
 *
 * Opt-in: set VALKEY_COMPATIBILITY_URL to a disposable server. When it is set,
 * an unreachable server fails the suite instead of skipping it.
 */
const serverUrl = process.env.VALKEY_COMPATIBILITY_URL;
const describeServer = serverUrl ? describe : describe.skip;

async function eventually(condition: () => boolean, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for delivery');
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describeServer('Valkey compatibility with the API', () => {
  let redisService: RedisService;
  let client: Redis;

  beforeAll(async () => {
    const url = new URL(serverUrl ?? '');
    redisService = new RedisService(
      new ConfigService({ REDIS_HOST: url.hostname, REDIS_PORT: url.port }),
    );
    client = redisService.getClient();
    await expect(client.ping()).resolves.toBe('PONG');
    const info = await client.info('server');
    // Recorded with the run so the evidence names the server it describes.
    console.log(
      info
        .split('\r\n')
        .filter((line) =>
          /^(redis_version|valkey_version|os|arch_bits):/.test(line),
        )
        .join(' '),
    );
  });

  afterAll(async () => {
    await client.quit();
  });

  describe('Lua scripts', () => {
    it('limits password proofs per account with an expiring counter', async () => {
      const throttle = new AccountProofThrottleService(redisService);
      const userId = randomUUID() as UserId;

      const decisions = [];
      for (let attempt = 0; attempt < 6; attempt += 1) {
        decisions.push(await throttle.allowPasswordProof(userId));
      }

      expect(decisions).toEqual([true, true, true, true, true, false]);
      const key = `auth:account-proof:password:${createHash('sha256').update(userId).digest('hex')}`;
      const ttl = await client.ttl(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(15 * 60);
    });

    it('counts password recovery per account and per source in one script', async () => {
      const throttle = new PasswordRecoveryThrottleService(
        new ConfigService({
          PASSWORD_RECOVERY_ACCOUNT_LIMIT: 2,
          PASSWORD_RECOVERY_SOURCE_LIMIT: 3,
        }),
        redisService,
      );
      // Unique per run, so earlier runs inside the window cannot interfere.
      const source = randomUUID();
      const first = `${randomUUID()}@example.test`;
      const second = `${randomUUID()}@example.test`;

      const results = [
        await throttle.check(first, source),
        await throttle.check(first, source),
        await throttle.check(first, source),
        await throttle.check(second, source),
      ];

      expect(results.map(({ allowed }) => allowed)).toEqual([
        true,
        true,
        false,
        false,
      ]);
    });

    it('moves output attention through revisions with cjson entries', async () => {
      const projection = new AgentSessionOutputAttentionProjection(
        redisService,
      );
      const identity = {
        agentSessionId: randomUUID(),
        organizationId: randomUUID(),
        projectId: randomUUID(),
        userId: randomUUID(),
      };

      const absent = await projection.transition({
        ...identity,
        state: 'NONE',
      });
      const raised = await projection.transition({
        ...identity,
        state: 'MESSAGE_READY',
      });
      const repeated = await projection.transition({
        ...identity,
        state: 'MESSAGE_READY',
      });
      const cleared = await projection.transition({
        ...identity,
        state: 'NONE',
      });

      expect(absent).toMatchObject({
        outcome: 'duplicate',
        entry: { revision: 0 },
      });
      expect(raised).toMatchObject({
        outcome: 'transition',
        transition: {
          entry: { ...identity, state: 'MESSAGE_READY', revision: 1 },
        },
      });
      expect(repeated).toMatchObject({
        outcome: 'duplicate',
        entry: { revision: 1 },
      });
      expect(cleared).toMatchObject({
        outcome: 'transition',
        transition: { entry: { state: 'NONE', revision: 2 } },
      });
      const stored = await projection.readMany([identity]);
      expect(stored.get(identity.agentSessionId)).toMatchObject({
        state: 'NONE',
        revision: 2,
      });
    });

    it('projects conversation phases with leases, staleness and expiry', async () => {
      const projection = new ConversationPhaseProjection(redisService);
      const context = {
        connectionId: randomUUID(),
        userId: randomUUID(),
        machineId: randomUUID(),
        organizationId: randomUUID(),
        projectId: randomUUID(),
        conversationId: randomUUID(),
      };
      const at = (offsetMs: number) =>
        new Date(Date.now() + offsetMs).toISOString();

      const started = await projection.observe(context, 'starting', at(0));
      const thinking = await projection.observe(context, 'thinking', at(1));
      const repeated = await projection.observe(context, 'thinking', at(2));
      const stale = await projection.observe(context, 'idle', at(-60_000));

      expect(started.entry).toMatchObject({ phase: 'starting', revision: 1 });
      expect(thinking).toMatchObject({
        outcome: 'transition',
        entry: { phase: 'thinking', revision: 2 },
      });
      expect(repeated).toMatchObject({ outcome: 'duplicate' });
      expect(stale).toMatchObject({ outcome: 'stale' });
      // Millisecond timestamps survive cjson's number encoding exactly.
      const stored = await projection.read(context.conversationId);
      expect(stored?.observedAtMs).toBe(Date.parse(stored?.observedAt ?? ''));
      expect(stored?.runtimeLeaseExpiresAtMs).toBeGreaterThan(Date.now());

      const afterLease = new Date(
        Date.now() + ConversationPhaseProjection.LEASE_TTL_MS + 1000,
      );
      await expect(projection.sweepExpiredLeases(afterLease)).resolves.toBe(1);
      await expect(
        projection.read(context.conversationId),
      ).resolves.toMatchObject({
        phase: 'idle',
        revision: 3,
      });
      // An empty claim returns the literal '[]' rather than cjson's '{}'.
      await expect(projection.sweepExpiredLeases(afterLease)).resolves.toBe(0);
    });

    it('settles a disconnected conversation to idle', async () => {
      const projection = new ConversationPhaseProjection(redisService);
      const context = {
        connectionId: randomUUID(),
        userId: randomUUID(),
        machineId: randomUUID(),
        organizationId: randomUUID(),
        projectId: randomUUID(),
        conversationId: randomUUID(),
      };
      await projection.observe(context, 'thinking', new Date().toISOString());

      await expect(
        projection.disconnect(context),
      ).resolves.toBeGreaterThanOrEqual(1);
      await expect(
        projection.read(context.conversationId),
      ).resolves.toMatchObject({
        phase: 'idle',
        revision: 2,
      });
    });

    it('tracks agent session state with runtime leases and disconnects', async () => {
      const projection = new AgentSessionCurrentStateProjection(redisService);
      const context = {
        agentSessionId: randomUUID(),
        organizationId: randomUUID(),
        projectId: randomUUID(),
        userId: randomUUID(),
        machineId: randomUUID(),
        connectionId: randomUUID(),
      };
      const at = (offsetMs: number) =>
        new Date(Date.now() + offsetMs).toISOString();

      const thinking = await projection.observe(context, 'THINKING', at(0));
      const repeated = await projection.observe(context, 'THINKING', at(1));
      const stale = await projection.observe(context, 'WRITING', at(-60_000));

      expect(thinking).toMatchObject({
        outcome: 'transition',
        transition: { entry: { currentState: 'THINKING', revision: 1 } },
      });
      expect(repeated).toMatchObject({ outcome: 'duplicate' });
      expect(stale).toMatchObject({ outcome: 'stale' });
      const stored = await projection.read(context.agentSessionId);
      expect(stored?.runtimeLeaseExpiresAtMs).toBeGreaterThan(Date.now());

      await expect(projection.disconnect(context)).resolves.toBe(1);
      await expect(
        projection.read(context.agentSessionId),
      ).resolves.toMatchObject({
        currentState: 'IDLE',
        revision: 2,
      });
    });

    it('expires an abandoned agent session lease under the sweep lock', async () => {
      const projection = new AgentSessionCurrentStateProjection(redisService);
      const context = {
        agentSessionId: randomUUID(),
        organizationId: randomUUID(),
        projectId: randomUUID(),
        userId: randomUUID(),
        machineId: randomUUID(),
        connectionId: randomUUID(),
      };
      await projection.observe(context, 'WRITING', new Date().toISOString());

      const afterLease = new Date(
        Date.now() + AgentSessionCurrentStateProjection.LEASE_TTL_MS + 1000,
      );
      await expect(
        projection.sweepExpiredLeases(afterLease),
      ).resolves.toBeGreaterThanOrEqual(1);

      await expect(
        projection.read(context.agentSessionId),
      ).resolves.toMatchObject({
        currentState: 'IDLE',
        revision: 2,
      });
      // The lock script released the sweep lock it took.
      await expect(
        client.exists(AgentSessionCurrentStateProjection.LEASE_SWEEP_LOCK_KEY),
      ).resolves.toBe(0);
    });

    it('admits a machine effect once and rejects nonce replay and rebinding', async () => {
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const machine = {
        id: randomUUID(),
        userId: randomUUID(),
        organizationId: randomUUID(),
        publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        revokedAt: null,
      };
      // Prisma is the database boundary; only the Redis replay store is real.
      const prisma = {
        db: { machine: { findUnique: jest.fn().mockResolvedValue(machine) } },
      } as unknown as PrismaService;
      const admission = new MachineEffectAdmissionService(prisma, redisService);
      const effectId = randomUUID();
      const request = (nonce: string, payload: unknown) => {
        const unsigned = {
          version: 1,
          operationId: 'updateTask',
          method: 'PATCH',
          path: `/tasks/${effectId}`,
          bodySha256: createHash('sha256')
            .update(canonicalizeJcs(payload), 'utf8')
            .digest('hex'),
          organizationId: machine.organizationId,
          effectId,
          nonce,
          timestampMs: Date.now(),
        } satisfies Omit<MachineEffectProofDto, 'signature'>;
        const signature = sign(
          null,
          Buffer.from(canonicalizeJcs(unsigned), 'utf8'),
          privateKey,
        ).toString('base64');
        return {
          authenticatedMachine: {
            machineId: machine.id as MachineId,
            userId: machine.userId as UserId,
          },
          proof: { ...unsigned, signature } satisfies MachineEffectProofDto,
          operationId: unsigned.operationId,
          method: unsigned.method,
          path: unsigned.path,
          payload,
        };
      };
      const nonce = randomUUID();

      await expect(
        admission.admit(request(nonce, { a: 1 })),
      ).resolves.toMatchObject({
        effectId,
      });
      await expect(
        admission.admit(request(nonce, { a: 1 })),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      // Same effect, new nonce, different body: the stored binding must differ.
      await expect(
        admission.admit(request(randomUUID(), { a: 2 })),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      // Same effect and body with a fresh nonce is a permitted retry.
      await expect(
        admission.admit(request(randomUUID(), { a: 1 })),
      ).resolves.toMatchObject({ effectId });
    });
  });

  describe('pub/sub', () => {
    const buses: RedisMessageBus[] = [];

    afterAll(async () => {
      await Promise.all(buses.map((bus) => bus.onModuleDestroy()));
    });

    // Another API replica's publish, as raw bytes on the bus channel.
    const publish = (type: string) =>
      client.publish(
        `hey-hey:bus:${type}`,
        JSON.stringify({
          event: { id: randomUUID(), type, payload: {} },
          timestamp: new Date().toISOString(),
        }),
      );

    it('delivers a bus event to one of two API replicas', async () => {
      const replicas = [
        new RedisMessageBus(serverUrl),
        new RedisMessageBus(serverUrl),
      ];
      buses.push(...replicas);
      const received: string[] = [];
      const type = EVENT_TYPES.TASK.CREATED;
      await Promise.all(
        replicas.map((bus, index) =>
          bus.subscribe(type, () => received.push(`replica-${index}`)),
        ),
      );

      await publish(type);

      await eventually(() => received.length === 1);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(received).toHaveLength(1);
    });

    it('delivers snapshot invalidations to every API replica', async () => {
      const replicas = [
        new RedisMessageBus(serverUrl),
        new RedisMessageBus(serverUrl),
      ];
      buses.push(...replicas);
      const received = new Set<number>();
      const type = EVENT_TYPES.WORK_ITEM_TYPE.CONFIG_CHANGED;
      await Promise.all(
        replicas.map((bus, index) =>
          bus.subscribe(type, () => received.add(index)),
        ),
      );

      await publish(type);

      await eventually(() => received.size === 2);
    });

    it('fans a websocket eviction broadcast out to a duplicated subscriber', async () => {
      const subscriber = client.duplicate();
      const messages: string[] = [];
      subscriber.on('message', (_channel, message) => messages.push(message));
      await subscriber.subscribe('hey-hey:websockets:machine-eviction');
      try {
        const machineId = randomUUID();
        await expect(
          client.publish('hey-hey:websockets:machine-eviction', machineId),
        ).resolves.toBe(1);
        await eventually(() => messages.includes(machineId));
      } finally {
        await subscriber.quit();
      }
    });
  });
});
