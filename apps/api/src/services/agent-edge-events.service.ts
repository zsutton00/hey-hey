import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  EdgeCreatedEventPayload,
  EdgeDeletedEventPayload,
  EdgeEventEndpoint,
  EdgeUpdatedEventPayload,
} from '@hey-hey/contracts/api/models';
import { DomainEventPublisher } from 'src/core/events/domain-event-publisher';
import { DOMAIN_EVENT_PUBLISHER_TOKEN } from 'src/core/events/tokens';
import type { EdgeEvents } from 'src/core/events/types/domain-events';
import { EVENT_TYPES } from 'src/core/events/types/event.types';
import { AgentEdge, AgentEdgeType } from 'src/generated/graphs';
import type { OrganizationId, ProjectId } from 'src/types';
import { errorToLoggable } from 'src/utils/logging.util';

type EdgeChange = 'created' | 'updated' | 'deleted';

const AGENT_EDGE_TYPES = new Set<string>(Object.values(AgentEdgeType));

const isAgentEdgeType = (type: string): type is AgentEdgeType =>
  AGENT_EDGE_TYPES.has(type);

const sourceOf = (edge: AgentEdge): EdgeEventEndpoint => ({
  entityId: edge.sourceNodeId,
  ...(edge.sourceEntityType ? { entityType: edge.sourceEntityType } : {}),
});

const targetOf = (edge: AgentEdge): EdgeEventEndpoint => ({
  entityId: edge.targetNodeId,
  ...(edge.targetEntityType ? { entityType: edge.targetEntityType } : {}),
});

/**
 * Publishes the live `edge.*` events for authored links. Graph writes run
 * outside the API's database, so each event is stored in the outbox only
 * after Graph has confirmed the write; a failed write publishes nothing.
 */
@Injectable()
export class AgentEdgeEventService {
  private readonly logger = new Logger(AgentEdgeEventService.name);

  constructor(
    @Inject(DOMAIN_EVENT_PUBLISHER_TOKEN)
    private readonly eventPublisher: DomainEventPublisher,
  ) {}

  async created(
    organizationId: OrganizationId,
    projectId: ProjectId,
    edge: AgentEdge,
  ): Promise<void> {
    if (!this.isAuthored(edge, 'created')) {
      return;
    }

    const payload = {
      payloadType: EVENT_TYPES.EDGE.CREATED,
      organizationId,
      projectId,
      edgeId: edge.id,
      edgeType: edge.type,
      source: sourceOf(edge),
      target: targetOf(edge),
    } satisfies EdgeCreatedEventPayload;

    await this.publish({
      type: EVENT_TYPES.EDGE.CREATED,
      aggregateId: edge.id,
      payload,
    });
  }

  async updated(
    organizationId: OrganizationId,
    projectId: ProjectId,
    edge: AgentEdge,
    previous: AgentEdge | null,
  ): Promise<void> {
    if (!this.isAuthored(edge, 'updated')) {
      return;
    }

    const source = sourceOf(edge);
    const target = targetOf(edge);
    const previousSource = previous ? sourceOf(previous) : null;
    const previousTarget = previous ? targetOf(previous) : null;
    const payload = {
      payloadType: EVENT_TYPES.EDGE.UPDATED,
      organizationId,
      projectId,
      edgeId: edge.id,
      edgeType: edge.type,
      source,
      target,
      ...(previousSource && previousSource.entityId !== source.entityId
        ? { previousSource }
        : {}),
      ...(previousTarget && previousTarget.entityId !== target.entityId
        ? { previousTarget }
        : {}),
    } satisfies EdgeUpdatedEventPayload;

    await this.publish({
      type: EVENT_TYPES.EDGE.UPDATED,
      aggregateId: edge.id,
      payload,
    });
  }

  async deleted(
    organizationId: OrganizationId,
    projectId: ProjectId,
    edge: AgentEdge,
  ): Promise<void> {
    if (!this.isAuthored(edge, 'deleted')) {
      return;
    }

    const payload = {
      payloadType: EVENT_TYPES.EDGE.DELETED,
      organizationId,
      projectId,
      edgeId: edge.id,
      edgeType: edge.type,
      source: sourceOf(edge),
      target: targetOf(edge),
    } satisfies EdgeDeletedEventPayload;

    await this.publish({
      type: EVENT_TYPES.EDGE.DELETED,
      aggregateId: edge.id,
      payload,
    });
  }

  /** Structural Graph relationships are not authored links and have no event. */
  private isAuthored(
    edge: AgentEdge,
    change: EdgeChange,
  ): edge is AgentEdge & { type: AgentEdgeType } {
    if (isAgentEdgeType(edge.type)) {
      return true;
    }

    this.logger.warn('Skipping live event for a non-authored relationship', {
      edgeId: edge.id,
      relationshipType: edge.type,
      change,
    });
    return false;
  }

  /**
   * The Graph write has already happened, so a failure to store the event must
   * not turn a successful write into a failed one. Open views catch up on
   * their next read or reconnect.
   */
  private async publish(event: Omit<EdgeEvents, 'id'>): Promise<void> {
    try {
      await this.eventPublisher.publish(event);
    } catch (error) {
      this.logger.error('Failed to store live event for a link change', {
        eventType: event.type,
        edgeId: event.aggregateId,
        organizationId: event.payload.organizationId,
        projectId: event.payload.projectId,
        error: errorToLoggable(error),
      });
    }
  }
}
