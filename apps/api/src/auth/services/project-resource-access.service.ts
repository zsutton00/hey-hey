import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { type ProjectRef, toRef } from '../project-operation';
import { ProjectAccessService } from './project-access.service';

export type ProjectResource =
  | 'project'
  | 'task'
  | 'designDoc'
  | 'conversation'
  | 'message'
  | 'service'
  | 'proposal'
  | 'proposalGroup'
  | 'agentSession'
  | 'report'
  | 'artifact'
  | 'initiative'
  | 'validationSession'
  | 'integration'
  | 'implementationHint'
  | 'execution'
  | 'notification'
  | 'llmRecord'
  | 'tag';

export const ENTITY_RESOURCES: Record<string, ProjectResource> = {
  PROJECT: 'project',
  TASK: 'task',
  FEATURE: 'task',
  GOAL: 'task',
  BUG: 'task',
  PLAN: 'task',
  PLAN_STAGE: 'task',
  CONTRACT: 'task',
  DIAGRAM: 'task',
  DIAGRAM_ELEMENT: 'task',
  DESIGN_DOC: 'designDoc',
  CONVERSATION: 'conversation',
  MESSAGE: 'message',
  SERVICE: 'service',
  PROPOSAL: 'proposal',
  AGENT_SESSION: 'agentSession',
  REPORT: 'report',
  ARTIFACT: 'artifact',
  INITIATIVE: 'initiative',
  VALIDATION_SESSION: 'validationSession',
  IMPLEMENTATION_HINT: 'implementationHint',
};

/** The reference for an item named by entity type and ID, if projects own it. */
export function entityRef(entityType: unknown, id: unknown): ProjectRef[] {
  const resource =
    typeof entityType === 'string' ? ENTITY_RESOURCES[entityType] : undefined;
  return resource ? toRef(resource, 'entityId', id) : [];
}

@Injectable()
export class ProjectResourceAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
  ) {}

  /** The conversation and message a recorded suggestion decision belongs to. */
  async suggestionSources(
    organizationId: string,
    type: string,
    suggestionId: string,
  ): Promise<ProjectRef[]> {
    const decision = await this.prisma.db.suggestionDecision.findUnique({
      where: {
        organizationId_type_suggestionId: {
          organizationId,
          type,
          suggestionId,
        },
      },
      select: { sourceConversationId: true, sourceMessageId: true },
    });
    return [
      ...toRef('conversation', 'conversation', decision?.sourceConversationId),
      ...toRef('message', 'message', decision?.sourceMessageId),
    ];
  }

  async accessibleTagIds(
    userId: string,
    organizationId: string,
  ): Promise<string[]> {
    await this.access.assertOrganization(userId, organizationId);
    const candidates = await this.prisma.db.tag.findMany({
      where: { organizationId },
      select: { id: true, entityType: true, entityId: true },
    });
    const ids: string[] = [];
    for (const candidate of candidates) {
      const resource = ENTITY_RESOURCES[candidate.entityType];
      try {
        if (resource)
          await this.assertResource(
            userId,
            organizationId,
            resource,
            candidate.entityId,
          );
        ids.push(candidate.id);
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
      }
    }
    return ids;
  }

  async assertResource(
    userId: string,
    organizationId: string,
    kind: ProjectResource,
    id: string,
    expectedProjectId?: string,
  ): Promise<void> {
    const owner = await this.findOwningProject(
      organizationId,
      kind,
      id,
      userId,
    );
    if (
      !owner ||
      (expectedProjectId && owner.projectId !== expectedProjectId)
    ) {
      throw new ForbiddenException(
        'Resource is not accessible in this project',
      );
    }
    if (owner.projectId) {
      await this.access.assertProject(userId, organizationId, owner.projectId);
    } else {
      await this.access.assertOrganization(userId, organizationId);
    }
  }

  /**
   * The project an item is stored in: null when the item does not exist here,
   * `{ projectId: null }` when it belongs to the organization only.
   */
  async findOwningProject(
    organizationId: string,
    kind: ProjectResource,
    id: string,
    userId: string,
  ): Promise<{ projectId: string | null } | null> {
    const where = { id, organizationId };
    const select = { projectId: true } as const;
    switch (kind) {
      case 'project':
        return { projectId: id };
      case 'implementationHint': {
        const row = await this.prisma.db.implementationHint.findFirst({
          where: { id, service: { organizationId } },
          select: { service: { select } },
        });
        return row?.service ?? null;
      }
      case 'tag': {
        const row = await this.prisma.db.tag.findFirst({
          where,
          select: { entityId: true, entityType: true },
        });
        if (!row) {
          return null;
        }
        const resource = ENTITY_RESOURCES[row.entityType];
        const taggedOwner = resource
          ? await this.findOwningProject(
              organizationId,
              resource,
              row.entityId,
              userId,
            )
          : null;
        // A tag outlives what it was put on, and then no project owns it.
        return taggedOwner ?? { projectId: null };
      }
      case 'llmRecord':
        return this.prisma.db.lLMPromptResponse.findFirst({ where, select });
      case 'execution':
        return this.prisma.db.flowExecution.findFirst({ where, select });
      case 'notification':
        return this.prisma.db.notification.findFirst({
          where: { ...where, userId },
          select,
        });
      case 'integration':
        return this.prisma.db.integration.findFirst({ where, select });
      case 'task':
        return this.prisma.db.task.findFirst({ where, select });
      case 'designDoc':
        return this.prisma.db.designDoc.findFirst({ where, select });
      case 'conversation':
        return this.prisma.db.conversation.findFirst({ where, select });
      case 'service':
        return this.prisma.db.service.findFirst({ where, select });
      case 'proposal':
        return this.prisma.db.proposal.findFirst({ where, select });
      case 'proposalGroup':
        return this.prisma.db.proposalGroup.findFirst({ where, select });
      case 'agentSession':
        return this.prisma.db.agentSession.findFirst({ where, select });
      case 'report':
        return this.prisma.db.report.findFirst({ where, select });
      case 'artifact':
        return this.prisma.db.artifact.findFirst({ where, select });
      case 'initiative': {
        const row = await this.prisma.db.initiative.findFirst({
          where,
          select: { originatingProjectId: true },
        });
        return row ? { projectId: row.originatingProjectId } : null;
      }
      case 'message': {
        const row = await this.prisma.db.message.findFirst({
          where: { id, conversation: { organizationId } },
          select: { projectId: true, conversation: { select } },
        });
        if (row && row.projectId !== row.conversation.projectId) {
          throw new ForbiddenException('Message ownership mismatch');
        }
        return row;
      }
      case 'validationSession': {
        const row = await this.prisma.db.validationSession.findFirst({
          where,
          select: { task: { select } },
        });
        return row?.task ?? null;
      }
    }
  }
}
