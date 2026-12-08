import { Inject, Injectable, Logger } from '@nestjs/common';
import { isAxiosError } from 'axios';
import {
  ArtifactSourceType,
  ArtifactType,
  ExternalRecord,
} from '@prisma/client';
import { v5 as uuidv5 } from 'uuid';
import {
  AgentEdgeEndpointEntityType,
  AgentEdgeType,
  CreateAgentEdgeDto,
} from 'src/generated/graphs';
import { PrismaService } from 'src/prisma/prisma.service';
import { AgentEdgeClientService } from 'src/services/agent-edge-client.service';
import {
  SERVICE_TOKEN_FACTORY,
  type ServiceTokenFactory,
} from 'src/services/service-token-factory';
import { OrganizationId, ProjectId } from 'src/types';
import { errorToLoggable } from 'src/utils/logging.util';
import { AcceptedGitHubMerge } from './github-pull-request.mapper';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface AssociationTarget {
  type: AgentEdgeEndpointEntityType;
  id: string;
}

/**
 * Best-effort `RELATED_TO` enrichment from a merge's External Record to the artifact and
 * task already known for that pull request. It never throws: a missing, ambiguous,
 * invalid or failed association is logged with record and event context and the caller
 * carries on.
 */
@Injectable()
export class ExternalRecordAssociationService {
  private readonly logger = new Logger(ExternalRecordAssociationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agentEdgeClient: AgentEdgeClientService,
    @Inject(SERVICE_TOKEN_FACTORY)
    private readonly tokenFactory: ServiceTokenFactory,
  ) {}

  async enrichMerge(
    record: ExternalRecord,
    merge: AcceptedGitHubMerge,
    eventId: string,
  ): Promise<void> {
    const context = {
      externalRecordId: record.id,
      eventId,
      projectId: record.projectId,
      repositoryName: merge.repositoryName,
      pullRequestNumber: merge.pullRequestNumber,
    };

    try {
      const targets = await this.resolveTargets(record, merge, context);
      for (const target of targets) {
        await this.relate(record, target, context);
      }
    } catch (error) {
      this.logger.error('External Record association enrichment failed', {
        ...context,
        error: errorToLoggable(error),
      });
    }
  }

  private async resolveTargets(
    record: ExternalRecord,
    merge: AcceptedGitHubMerge,
    context: Record<string, unknown>,
  ): Promise<AssociationTarget[]> {
    const artifacts = await this.prisma.db.artifact.findMany({
      where: {
        organizationId: record.organizationId,
        projectId: record.projectId,
        type: ArtifactType.DECISION,
        sourceType: ArtifactSourceType.GITHUB_PULL_REQUEST,
        sourceId: `${merge.repositoryName}:${merge.pullRequestNumber}`,
      },
      orderBy: { createdAt: 'asc' },
      take: 2,
      select: { id: true },
    });

    if (artifacts.length === 0) {
      this.logger.log(
        'No artifact available to associate with External Record',
        context,
      );
      return [];
    }

    if (artifacts.length > 1) {
      this.logger.warn(
        'Ambiguous artifacts for External Record; skipping association',
        {
          ...context,
          artifactIds: artifacts.map((artifact) => artifact.id),
        },
      );
      return [];
    }

    const artifact = artifacts[0]!;
    const targets: AssociationTarget[] = [];

    if (this.isValidId(artifact.id, 'artifact', context)) {
      targets.push({
        type: AgentEdgeEndpointEntityType.Artifact,
        id: artifact.id,
      });
    }

    const taskIds = await this.findTaskIds(record, artifact.id);
    if (taskIds.length === 0) {
      this.logger.log('No task available to associate with External Record', {
        ...context,
        artifactId: artifact.id,
      });
    } else if (taskIds.length > 1) {
      this.logger.warn(
        'Ambiguous tasks for External Record; skipping task association',
        {
          ...context,
          artifactId: artifact.id,
          taskIds,
        },
      );
    } else if (this.isValidId(taskIds[0]!, 'task', context)) {
      targets.push({ type: AgentEdgeEndpointEntityType.Task, id: taskIds[0]! });
    }

    return targets;
  }

  /** Two task IDs are enough to tell a unique task from an ambiguous one. */
  private async findTaskIds(
    record: ExternalRecord,
    artifactId: string,
  ): Promise<string[]> {
    // Queried directly: Prisma applies a nested `take` in memory when it loads
    // relations for several parents. (artifactId, taskId) is unique.
    const relations = await this.prisma.db.artifactTask.findMany({
      where: {
        artifactId,
        task: {
          organizationId: record.organizationId,
          projectId: record.projectId,
        },
      },
      orderBy: { taskId: 'asc' },
      take: 2,
      select: { taskId: true },
    });

    return relations.map((relation) => relation.taskId);
  }

  private async relate(
    record: ExternalRecord,
    target: AssociationTarget,
    context: Record<string, unknown>,
  ): Promise<void> {
    const dto = {
      id: uuidv5(
        `external-record-related-to:${record.id}:${target.type}:${target.id}`,
        uuidv5.URL,
      ),
      sourceNodeId: record.id,
      sourceEntityType: AgentEdgeEndpointEntityType.ExternalRecord,
      targetNodeId: target.id,
      targetEntityType: target.type,
      type: AgentEdgeType.RelatedTo,
      reasoning: 'External Record projected from an accepted GitHub merge',
    } satisfies CreateAgentEdgeDto;

    try {
      await this.agentEdgeClient.create(
        record.organizationId as OrganizationId,
        record.projectId as ProjectId,
        dto,
        this.tokenFactory(
          record.organizationId as OrganizationId,
          record.projectId as ProjectId,
        ),
      );
      this.logger.log('External Record associated', {
        ...context,
        targetType: target.type,
        targetId: target.id,
      });
    } catch (error) {
      if (isAxiosError(error) && error.response?.status === 409) {
        this.logger.debug('External Record association already present', {
          ...context,
          targetType: target.type,
          targetId: target.id,
        });
        return;
      }

      this.logger.error('Failed to create External Record association', {
        ...context,
        targetType: target.type,
        targetId: target.id,
        error: errorToLoggable(error),
      });
    }
  }

  private isValidId(
    id: string,
    kind: string,
    context: Record<string, unknown>,
  ): boolean {
    if (UUID_PATTERN.test(id)) {
      return true;
    }

    this.logger.warn(
      'Invalid identifier; skipping External Record association',
      {
        ...context,
        kind,
        id,
      },
    );
    return false;
  }
}
