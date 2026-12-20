import { ForbiddenException, Logger } from '@nestjs/common';
import type { OrganizationId, ProjectId } from '../../types';
import type { AgentEdgeClientService } from '../agent-edge-client.service';

/**
 * Edge types Hey Hey keeps in step with an item's own content. They are
 * stored through the Graph agent-edge API like any other typed link, but only
 * platform code writes them: every user and agent authoring surface refuses
 * to create, change or delete one.
 *
 * CHECKS: a Test checks an item, derived from the Test's checked-item list.
 */
export const PLATFORM_MANAGED_EDGE_TYPES = ['CHECKS'] as const;

export type PlatformManagedEdgeType =
  (typeof PLATFORM_MANAGED_EDGE_TYPES)[number];

export function isPlatformManagedEdgeType(
  type: string | null | undefined,
): type is PlatformManagedEdgeType {
  return (
    type !== null &&
    type !== undefined &&
    (PLATFORM_MANAGED_EDGE_TYPES as readonly string[]).includes(type)
  );
}

export function platformManagedEdgeMessage(type: string): string {
  return `${type} links are managed by Hey Hey from each Test's checked-item list and cannot be created, changed or deleted directly. Edit the Test's list instead.`;
}

/**
 * Refuse a user- or agent-initiated change to an existing edge when that edge
 * is platform-managed. Reads the stored edge so the decision never depends on
 * what the caller claims the edge is.
 */
export async function assertEdgeNotPlatformManaged(
  agentEdgeClient: Pick<AgentEdgeClientService, 'get'>,
  organizationId: OrganizationId,
  projectId: ProjectId,
  edgeId: string,
  userToken: string,
  logger: Logger,
): Promise<void> {
  const existing = await agentEdgeClient.get(
    organizationId,
    projectId,
    edgeId,
    userToken,
  );
  if (!isPlatformManagedEdgeType(existing.type)) {
    return;
  }
  logger.warn('Refused a direct change to a platform-managed edge', {
    organizationId,
    projectId,
    edgeId,
    type: existing.type,
    code: 'PLATFORM_MANAGED_EDGE',
  });
  throw new ForbiddenException(platformManagedEdgeMessage(existing.type));
}
