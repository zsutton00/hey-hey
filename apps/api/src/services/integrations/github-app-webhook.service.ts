import { Injectable, Logger } from '@nestjs/common';
import { Integration } from '@prisma/client';
import { z } from 'zod';
import {
  GitHubIntegrationConfig,
  IntegrationState,
  IntegrationType,
} from '@hey-hey/contracts/api/models';
import { PrismaService } from '../../prisma/prisma.service';
import { GitHubIntegrationHandler } from '../../integration/handlers/github.integration.handler';
import { GitHubWebhookAcceptanceInput } from '../../types/webhook.types';
import { isGitHubAppConfig } from './github-credential.service';

type AccessRevocation = NonNullable<
  GitHubIntegrationConfig['accessRevocation']
>;

const githubId = z.number().int().positive().safe();

/** The identities a repository delivery is routed by. */
const repositoryDeliverySchema = z.object({
  installation: z.object({ id: githubId }),
  repository: z.object({ id: githubId }),
});

const installationEventSchema = z.object({
  action: z.string(),
  installation: z.object({ id: githubId }),
});

const installationRepositoriesEventSchema = installationEventSchema.extend({
  repositories_added: z.array(z.object({ id: githubId })).default([]),
  repositories_removed: z.array(z.object({ id: githubId })).default([]),
});

export type GitHubAppDeliveryOutcome =
  | { kind: 'handed_off'; projectCount: number; duplicateCount: number }
  | { kind: 'not_routed'; reason: string }
  | { kind: 'access_updated'; connectionCount: number };

/**
 * Routes verified deliveries of the environment's GitHub App to the project connections that
 * bound the installation and repository, and keeps routing in step with access changes.
 */
@Injectable()
export class GitHubAppWebhookService {
  private readonly logger = new Logger(GitHubAppWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly handler: GitHubIntegrationHandler,
  ) {}

  /** The caller has verified the signature; identities in the payload can be trusted. */
  async accept(
    input: GitHubWebhookAcceptanceInput,
  ): Promise<GitHubAppDeliveryOutcome> {
    if (input.eventName === 'installation') {
      return this.recordInstallationChange(input);
    }
    if (input.eventName === 'installation_repositories') {
      return this.recordRepositoryAccessChange(input);
    }

    const identity = repositoryDeliverySchema.safeParse(input.payload);
    if (!identity.success) {
      return { kind: 'not_routed', reason: 'no_installation_repository' };
    }

    const installationId = identity.data.installation.id;
    const repositoryId = identity.data.repository.id;
    const connections = await this.eligibleConnections(
      installationId,
      repositoryId,
    );
    if (connections.length === 0) {
      return { kind: 'not_routed', reason: 'no_eligible_connection' };
    }

    const results = await this.handler.handOffDelivery(input, connections);
    return {
      kind: 'handed_off',
      projectCount: results.length,
      duplicateCount: results.filter(({ duplicate }) => duplicate).length,
    };
  }

  /**
   * One connection per project: active, confirmed through the GitHub App for this installation
   * and repository, and without withdrawn access.
   */
  private async eligibleConnections(
    installationId: number,
    repositoryId: number,
  ): Promise<Integration[]> {
    const candidates = await this.prisma.integration.findMany({
      where: {
        type: IntegrationType.Github,
        state: IntegrationState.Active,
        deletedAt: null,
        project: { deletedAt: null },
        organization: { isActive: true },
        config: { path: ['installationId'], equals: installationId },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    const byProject = new Map<string, Integration>();
    for (const candidate of candidates) {
      if (byProject.has(candidate.projectId)) {
        continue;
      }
      if (isRoutable(candidate.config, repositoryId)) {
        byProject.set(candidate.projectId, candidate);
      }
    }

    return [...byProject.values()];
  }

  private async recordInstallationChange(
    input: GitHubWebhookAcceptanceInput,
  ): Promise<GitHubAppDeliveryOutcome> {
    const event = installationEventSchema.safeParse(input.payload);
    if (!event.success) {
      return { kind: 'not_routed', reason: 'invalid_installation_event' };
    }

    const { action, installation } = event.data;
    return this.updateAccess(installation.id, input.deliveryId, (current) => {
      if (action === 'deleted') {
        return { ...current, installation: 'removed' };
      }
      if (action === 'suspend' && current.installation !== 'removed') {
        return { ...current, installation: 'suspended' };
      }
      if (action === 'unsuspend' && current.installation === 'suspended') {
        return { ...current, installation: undefined };
      }
      return current;
    });
  }

  private async recordRepositoryAccessChange(
    input: GitHubWebhookAcceptanceInput,
  ): Promise<GitHubAppDeliveryOutcome> {
    const event = installationRepositoriesEventSchema.safeParse(input.payload);
    if (!event.success) {
      return {
        kind: 'not_routed',
        reason: 'invalid_installation_repositories_event',
      };
    }

    const added = new Set(event.data.repositories_added.map(({ id }) => id));
    const removed = new Set(
      event.data.repositories_removed.map(({ id }) => id),
    );
    return this.updateAccess(
      event.data.installation.id,
      input.deliveryId,
      (current, bound) => {
        const revoked = new Set(current.repositoryIds ?? []);
        for (const id of bound) {
          if (removed.has(id)) {
            revoked.add(id);
          } else if (added.has(id)) {
            revoked.delete(id);
          }
        }
        return { ...current, repositoryIds: [...revoked] };
      },
    );
  }

  /**
   * Applies an access change to every connection of the installation. Only the
   * `accessRevocation` key is written, so the rest of the stored config is left as it is.
   */
  private async updateAccess(
    installationId: number,
    deliveryId: string,
    change: (current: AccessRevocation, bound: number[]) => AccessRevocation,
  ): Promise<GitHubAppDeliveryOutcome> {
    const lockKey = `github-installation:${installationId}`;
    const changed = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
      const claimed = await tx.$executeRaw`
        INSERT INTO github_app_access_deliveries (installation_id, delivery_id)
        VALUES (${installationId}, ${deliveryId})
        ON CONFLICT (installation_id, delivery_id) DO NOTHING`;
      if (claimed === 0) {
        return 0;
      }

      const connections = await tx.integration.findMany({
        where: {
          type: IntegrationType.Github,
          deletedAt: null,
          config: { path: ['installationId'], equals: installationId },
        },
      });

      let count = 0;
      for (const connection of connections) {
        if (!isGitHubAppConfig(connection.config)) {
          continue;
        }
        const current = connection.config.accessRevocation ?? {};
        const bound = (connection.config.repositories ?? []).map(
          ({ id }) => id,
        );
        const next = compact(change(current, bound));
        if (sameRevocation(current, next)) {
          continue;
        }

        await tx.$executeRaw`
          UPDATE integrations
          SET config = jsonb_set(config, '{accessRevocation}', ${JSON.stringify(next)}::jsonb),
              updated_at = now()
          WHERE id = ${connection.id}`;
        this.logger.log('github_app_access_changed', {
          integrationId: connection.id,
          projectId: connection.projectId,
          installationId,
          deliveryId,
          installationAccess: next.installation ?? 'granted',
          withdrawnRepositoryCount: next.repositoryIds?.length ?? 0,
        });
        count += 1;
      }
      return count;
    });

    return { kind: 'access_updated', connectionCount: changed };
  }
}

function isRoutable(config: unknown, repositoryId: number): boolean {
  if (!isGitHubAppConfig(config)) {
    return false;
  }

  const bound = (config.repositories ?? []).some(
    ({ id }) => id === repositoryId,
  );
  const revocation = config.accessRevocation;
  const withdrawn =
    revocation?.installation !== undefined ||
    (revocation?.repositoryIds ?? []).includes(repositoryId);
  return bound && !withdrawn;
}

function compact(revocation: AccessRevocation): AccessRevocation {
  return {
    ...(revocation.installation
      ? { installation: revocation.installation }
      : {}),
    ...(revocation.repositoryIds?.length
      ? { repositoryIds: [...revocation.repositoryIds].sort((a, b) => a - b) }
      : {}),
  };
}

function sameRevocation(
  current: AccessRevocation,
  next: AccessRevocation,
): boolean {
  const before = compact(current);
  const beforeIds = before.repositoryIds ?? [];
  const afterIds = next.repositoryIds ?? [];
  return (
    before.installation === next.installation &&
    beforeIds.length === afterIds.length &&
    beforeIds.every((id, index) => id === afterIds[index])
  );
}
