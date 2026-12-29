import { DiagramElementLookupService } from './diagram-element-lookup.service';
import type { WorkItemStatusMeaningKind } from '@hey-hey/contracts/api/models';
import type { FeatureRequirementTestsNotWanted } from '@hey-hey/contracts/api/models';
import { readStoredTestsNotWanted } from './requirement-tests-not-wanted';
import {
  legacyScriptMatchesWording,
  readRecordedTestScript,
} from './test-script-provenance';
import { createHash } from 'node:crypto';
import {
  axiosResponseToLoggable,
  errorToLoggable,
} from '../../utils/logging.util';
import { restrictTaskWhere } from 'src/read-restriction/read-policy';
import { isDeepStrictEqual } from 'node:util';
import { WorkStatus } from '@hey-hey/contracts/api/models';
import { withApiSpan } from 'src/telemetry/api-tracing';
import type { ProjectModeSettings } from '@hey-hey/contracts/api/models';
import {
  findIneligibleProjectModeTypeKeys,
  PROJECT_MODE_SETTINGS_SCHEMA_REF,
} from './project-mode-settings.validator';
import {
  withDiagramDefaults,
  validateDiagramSections,
} from './diagram-metadata';
import { assertTaskMonitorMatchesKind } from './task-monitor-kind';
import {
  assertWorkItemSectionRevision,
  workItemSectionContentRevision,
} from './work-item-section-revision';
import {
  TASK_MONITOR_EXECUTION_DEFINITION_SECTION_KEY,
  validateTaskMonitorExecutionDefinitionContent,
} from './task-monitor-execution-definition.validator';
import { settleProposedTaskMonitorFollowUps } from './task-monitor-follow-up-outcomes';
import {
  diagramGroupMemberKey,
  formatDiagramGroupsIssues,
  parseDiagramGroupsContent,
  reconcileDiagramGroups,
  validateDiagramGroups,
} from './diagram-groups';
import {
  isBuiltInTestType,
  isTestSuite,
  assertTestSuiteCapacity,
} from './test-suite';
import {
  WORK_ITEM_TYPE_KEYS,
  type WorkItemTypeKey,
} from 'src/services/tasks/work-item-type-keys';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import {
  AgentSessionType,
  Priority,
  Prisma,
  TaskDependencyRelationType,
  TaskDependencySourceType,
  TaskSource,
  WorkItemTypeCascadeExecutionState,
} from '@prisma/client';
import {
  ArtifactType,
  ConversationResponseDto,
  CreateTaskDependencyDto,
  CreateTaskDto,
  Influence,
  TaskContentChangedEventPayload,
  TaskCreatedEventPayload,
  TaskDependencyResponseDto,
  TaskEventUpdateSnapshot,
  TaskHierarchyResponseDto,
  TaskOriginalArtifactData,
  TaskPriority,
  TaskResponseDto,
  ServiceTaskRelation,
  TaskSectionKey,
  TaskSectionUpdateSource,
  TaskStatusChangedEventPayload,
  TaskUpdatedEventPayload,
  GoalTrackedWorkSummary,
  TrackedEntitySnapshot,
  UpdateTaskDependencyDto,
  UpdateTaskDto,
  PaginatedWorkItemReferenceResponseDto,
  WorkItemGraphAggregateResponseDto,
  UxFlowMembershipResponseDto,
  FulfilledRequirementsResponseDto,
  WorkItemGraphDerivedReference,
  type WorkItemReferenceDto,
  WorkItemGraphLayoutValue,
  WorkItemGraphParticipationType,
  WorkItemSectionInput,
} from '@hey-hey/contracts/api/models';
import { AgentEdgeType as ApiAgentEdgeType } from '@hey-hey/contracts/api/models';
import type { AgentEdgeResponseDto } from '@hey-hey/contracts/api/models';
import type { WorkItemTypeSectionDefinition } from '@hey-hey/contracts/api/models';
import type {
  AgentEdge,
  AgentEdgeEndpointEntityType,
  SearchRequest,
  StructuredGraphReadResponse,
} from 'src/generated/graphs';
import { AgentEdgeType } from 'src/generated/graphs/model/agentEdgeType';
import { RelationshipType } from 'src/generated/graphs/model/relationshipType';
import { AgentEdgeClientService } from 'src/services/agent-edge-client.service';
import { GraphsClientService } from 'src/services/graphs-client.service';
import {
  AGENT_EDGE_LABELS,
  graphRelationshipToAgentEdge,
} from 'src/services/graphs/agent-edge-mapping';
import { TaskArchivedEventPayload } from '@hey-hey/contracts/api/models';
import { hasProposalSupport } from 'src/mcp/tools/proposal-tool-names';
import { TaskAssignedEventPayload } from '@hey-hey/contracts/api/models';
import { TaskUnassignedEventPayload } from '@hey-hey/contracts/api/models';
import { EntityType } from '@hey-hey/contracts/api/models';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  ConversationId,
  InitiativeId,
  OrganizationId,
  ProjectId,
  TaskId,
  UserId,
} from 'src/types';
import { DomainEventPublisher } from '../../core/events/domain-event-publisher';
import {
  EventContextManager,
  WithEventContext,
} from '../../core/events/observable-event.context';
import { DOMAIN_EVENT_PUBLISHER_TOKEN } from '../../core/events/tokens';
import {
  TaskArchivedEvent,
  TaskAssignedEvent,
  TaskContentChangedEvent,
  TaskCreatedEvent,
  TaskStatusChangedEvent,
  TaskUnassignedEvent,
  TaskUpdatedEvent,
} from '../../core/events/types/domain-events';
import { EVENT_TYPES } from '../../core/events/types/event.types';
import {
  MaterializedWorkItemSection,
  WorkItemSectionKey,
  WorkItemSectionRecord,
} from '../../types/work-item-section.types';
import {
  buildTaskEventContentSnapshot,
  buildTaskEventContentSnapshotFromSections,
  buildTaskEventUpdateSnapshot,
  extractTaskSectionContent,
  TaskEventContentSnapshot,
  toTaskSnapshot,
} from '../../utils/task-event.util';
import {
  TaskArtifactService,
  TaskOriginalData,
  toTaskOriginalArtifactTaskType,
} from './task-artifact.service';
import { TaskDraft } from './types';
import { FeatureRequirementAuthoringService } from './feature-requirement-authoring.service';
import { EMPTY_FEATURE_REQUIREMENTS_CONTENT } from './feature-requirements-reader';
import { WorkItemTypeRegistryService } from './work-item-type-registry.service';
import { taskStatusTransition } from './task-status-transition';
import {
  isFinishedMeaning,
  isInProgressMeaning,
} from './work-item-status-groups';
import {
  formatWorkItemStatusNotAllowedMessage,
  isOrdinaryStatusAssignmentAllowed,
} from './work-item-status-policy';
import { WorkItemParentageValidator } from './work-item-parentage-validator.service';
import {
  resolveWorkItemSectionContentKind,
  TaskSectionSchemaValidatorRegistry,
} from './task-section-schema-validator.registry';
import { PlanHierarchyRollupService } from './plan-hierarchy-rollup.service';
import { validateWorkItemGraphLayoutContent } from './work-item-graph-layout.validator';
import {
  WORK_ITEM_GRAPH_PARTICIPATION_LIMITS,
  WorkItemGraphParticipationComposer,
} from './work-item-graph-participation';
import {
  uxFlowElementsQuery,
  uxFlowMembershipsFromElements,
} from './ux-flow-membership';
import { readFulfilledRequirements } from './fulfilled-requirements';
import {
  readWorkItemConfig,
  validateWorkItemConfigForType,
} from './work-item-config';

export type TaskEntity = Prisma.TaskGetPayload<Prisma.TaskDefaultArgs>;

export type TaskUpdatePostCommit = {
  statusChange?: {
    previousStatus: TaskResponseDto['status'];
    newStatus: TaskResponseDto['status'];
  };
  updateOriginalArtifact?: boolean;
};

type TaskWithCounts = TaskEntity & {
  _count?: Record<string, number | undefined>;
};

type AgentSessionCounts = {
  codingSessionCount: number;
  agentSessionCount: number;
};

type TaskServiceRelationEntity = Prisma.ServiceTaskGetPayload<{
  select: {
    id: true;
    serviceId: true;
    taskId: true;
    relationType: true;
    createdAt: true;
  };
}>;

type TaskWithCountsAndRelations = TaskWithCounts & {
  serviceRelations?: TaskServiceRelationEntity[];
};

type TaskDependencyEntity =
  Prisma.TaskDependencyGetPayload<Prisma.TaskDependencyDefaultArgs>;

type TaskInitiativeInfo = {
  originatingProjectId: ProjectId | null;
};

type TaskResponseWithInitiative = TaskResponseDto & {
  initiative?: TaskInitiativeInfo | null;
};

type TaskUpdateInput = Partial<Omit<TaskResponseDto, 'sections'>> & {
  sections?: WorkItemSectionInput[];
  sectionUpdateSource?: TaskSectionUpdateSource;
};

type TaskWithCountsAndInitiative = TaskWithCountsAndRelations & {
  initiative?: { originatingProjectId: string | null } | null;
};

type TrackedTaskRow = {
  id: string;
  name: string;
  type: string;
  projectId: string;
  status: TaskResponseDto['status'];
  dueDate: Date | null;
};

/**
 * Independent GOAL projections built from one shared tracked-target load.
 * Snapshots default on for compatibility; the compact summary is opt-in.
 */
type TrackedGoalProjections = {
  includeTrackedEntities: boolean;
  includeTrackedWorkSummary: boolean;
};

const DEFAULT_TRACKED_GOAL_PROJECTIONS: TrackedGoalProjections = {
  includeTrackedEntities: true,
  includeTrackedWorkSummary: false,
};

type ChildCounts = {
  total: number;
  done: number;
  inProgress: number;
  backlog: number;
  /** Direct children that are Tests; decides whether a Test is a suite. */
  testChildren: number;
};

const INCIDENT_AGENT_EDGE_TYPES = new Set<string>(Object.values(AgentEdgeType));
/** The linked work-item ids found for each source item. */
interface LinkedTaskMatches {
  matches: Map<string, Set<string>>;
  truncatedSeedIds: Set<string>;
}

const TRAVERSAL_ONLY_INCIDENT_EDGE_TYPES = new Set<RelationshipType>([
  RelationshipType.ProposedTogether,
]);

const toIncidentAgentEdgeType = (
  relationshipType: RelationshipType,
): AgentEdgeType => {
  if (!INCIDENT_AGENT_EDGE_TYPES.has(relationshipType)) {
    throw new BadRequestException(
      `Unsupported work-item incident edge type: ${relationshipType}`,
    );
  }
  return relationshipType as AgentEdgeType;
};

/** What lists and trees show of a work item beside its reference. */
export interface WorkItemReferenceColumns {
  status: string;
  priority: string | null;
  tag: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The items linked to one work item. */
export interface LinkedWorkItems {
  items: TaskResponseDto[];
  /** The graph kept only part of this item's neighbours, so matches may be missing. */
  truncated: boolean;
}

const TASK_SECTION_FIELDS = Object.values(TaskSectionKey);

/**
 * Sentinel `includeSectionKeys` value meaning "every section THIS task's type
 * declares" — resolved per task at load time against the work-item type
 * registry, rather than a fixed built-in key list. This is the default for
 * single-item and full reads; it is what lets custom, per-project section keys
 * round-trip on read (a hardcoded built-in key set would drop them at the DB
 * boundary). Compared by reference in {@link TaskService.resolveTaskSectionsMap};
 * its contents are never used as DB keys.
 */
export const ALL_DECLARED_SECTIONS: string[] = ['__all_declared_sections__'];

/** Largest expansion target limit the Graphs structured read accepts. */
const MAX_GRAPH_EXPANSION_LIMIT = 500;

interface GraphAggregateRoot {
  root: TaskResponseDto;
  capability: NonNullable<
    ReturnType<WorkItemTypeRegistryService['getGraphCapability']>
  >;
}

export type TaskSectionField = string;

interface TaskSectionUpdate {
  key: TaskSectionField;
  content: string;
  expectedContentRevision?: string;
}

type TaskSectionRecord = WorkItemSectionRecord & { taskId: string };

type TaskSectionCreatePayload = {
  key: TaskSectionField;
  order: number;
  materializedMarkdown: string | null;
};

import type { TestRunFreshness } from '@hey-hey/contracts/api/models';
import { restrictReportWhere } from '../../read-restriction/read-policy';
import {
  createCheckedItemFingerprinter,
  graphDiagramConnectionReader,
} from './test-checked-item-fingerprints';
import {
  readTestCheckedItems,
  testWordingFingerprint,
  checkedItemKey,
} from './test-checked-items';

@Injectable()
export class TaskService {
  private readonly logger = new Logger(TaskService.name);
  private readonly diagramElements: DiagramElementLookupService;
  private readonly taskSectionSchemaValidators: TaskSectionSchemaValidatorRegistry;

  constructor(
    private prisma: PrismaService,
    @Inject(DOMAIN_EVENT_PUBLISHER_TOKEN)
    private eventPublisher: DomainEventPublisher,
    private taskArtifactService: TaskArtifactService,
    private readonly planHierarchyRollupService: PlanHierarchyRollupService,
    private readonly graphsClient: GraphsClientService,
    private readonly agentEdgeClient: AgentEdgeClientService,
    private readonly workItemTypeRegistry: WorkItemTypeRegistryService,
    private readonly workItemParentageValidator: WorkItemParentageValidator,
    private readonly participationComposer: WorkItemGraphParticipationComposer,
    @Optional() _redisService?: unknown,
    @Optional()
    private readonly featureRequirementAuthoringService?: FeatureRequirementAuthoringService,
  ) {
    this.diagramElements = new DiagramElementLookupService(
      prisma,
      agentEdgeClient,
    );
    this.taskSectionSchemaValidators = new TaskSectionSchemaValidatorRegistry();
    console.log('🔥 TASK SERVICE DEBUG: Constructor called', {
      prismaExists: !!prisma,
      eventPublisherExists: !!eventPublisher,
      taskArtifactServiceExists: !!taskArtifactService,
      timestamp: new Date().toISOString(),
      instanceId: Math.random().toString(36).substr(2, 9),
    });
  }

  private createEmptyChildCounts(): ChildCounts {
    return {
      total: 0,
      done: 0,
      inProgress: 0,
      backlog: 0,
      testChildren: 0,
    };
  }

  private resolveTaskType(type?: string | null): WorkItemTypeKey {
    // Default an omitted/null/empty type to STANDARD; otherwise return the
    // provided key verbatim. The four built-in keys pass through unchanged, and
    // a project-scoped custom key is preserved rather than collapsed to
    // STANDARD. The parameter is widened to `string` because `CreateTaskDto.type`
    // admits project-defined custom keys, not just the built-in union; the
    // value is still WorkItemTypeKey-shaped at runtime. The safety burden shifts to
    // assertTypeActive at the type-providing call sites, which reject an
    // unknown/archived key against the project scope before this resolves.
    if (type == null || type.length === 0) {
      return WORK_ITEM_TYPE_KEYS.Standard;
    }
    return type as WorkItemTypeKey;
  }

  private isMissingDueDate(value: unknown): boolean {
    return (
      value === undefined ||
      value === null ||
      (typeof value === 'string' && value.length === 0)
    );
  }

  private resolveInitialStatus(
    taskType: WorkItemTypeKey,
    dtoStatus: TaskResponseDto['status'] | undefined,
    projectId: string,
  ): TaskResponseDto['status'] {
    const policy = this.workItemTypeRegistry.getInitialStatusPolicy(
      taskType,
      projectId,
    );
    const status = dtoStatus ?? policy.initialStatus;
    const allowed = this.workItemTypeRegistry.getAllowedStatuses(
      taskType,
      projectId,
    );
    if (!isOrdinaryStatusAssignmentAllowed(status, allowed)) {
      throw new BadRequestException(
        formatWorkItemStatusNotAllowedMessage(status, taskType, allowed),
      );
    }
    return status;
  }

  private getSectionFieldsForTaskType(
    taskType: WorkItemTypeKey,
    projectId: string,
  ): TaskSectionField[] {
    return [...this.workItemTypeRegistry.getSections(taskType, projectId)];
  }

  private isAllowedTaskSectionKey(
    key: string,
    taskType: WorkItemTypeKey,
    projectId: string,
  ): key is TaskSectionField {
    return this.getSectionFieldsForTaskType(taskType, projectId).includes(
      key as TaskSectionField,
    );
  }

  private assertSectionKeysMatchTaskType(
    keys: string[],
    taskType: WorkItemTypeKey,
    projectId: string,
  ): void {
    const invalid = keys.filter(
      (key) => !this.isAllowedTaskSectionKey(key, taskType, projectId),
    );
    if (invalid.length > 0) {
      throw new BadRequestException(
        `Unsupported task section key(s) for ${taskType}: ${invalid.join(', ')}`,
      );
    }
  }

  private buildTaskSectionCreatePayload(
    values: Partial<Record<TaskSectionField, string | null | undefined>>,
    taskType: WorkItemTypeKey,
    projectId: string,
  ): TaskSectionCreatePayload[] {
    return this.workItemTypeRegistry
      .getSectionDefinitions(taskType, projectId)
      .map((sectionDefinition, index) => {
        const key = sectionDefinition.key;
        return {
          key,
          order: index,
          materializedMarkdown: this.initialMaterializedSectionContent(
            sectionDefinition,
            values[key],
          ),
        };
      });
  }

  private initialMaterializedSectionContent(
    sectionDefinition: WorkItemTypeSectionDefinition,
    content: string | null | undefined,
  ): string | null {
    if (content !== undefined && content !== null) {
      return content;
    }
    return resolveWorkItemSectionContentKind(sectionDefinition) === 'markdown'
      ? ''
      : null;
  }

  private buildTaskSectionUpdatesFromInput(
    projectId: string,
    sections?: WorkItemSectionInput[],
    taskType: WorkItemTypeKey = WORK_ITEM_TYPE_KEYS.Standard,
  ): TaskSectionUpdate[] {
    if (!sections || sections.length === 0) {
      return [];
    }

    const updates: TaskSectionUpdate[] = [];
    for (const section of sections) {
      const key = section.key as TaskSectionField;
      if (!this.isAllowedTaskSectionKey(key, taskType, projectId)) {
        throw new BadRequestException(
          `Unsupported task section key: ${section.key}`,
        );
      }
      const sectionDefinition = this.workItemTypeRegistry.getSectionDefinition(
        taskType,
        key,
        projectId,
      );

      updates.push({
        key,
        content: this.normalizeTaskSectionInputContent(
          sectionDefinition,
          section.content,
          projectId,
        ),
        ...(section.expectedContentRevision === undefined
          ? {}
          : { expectedContentRevision: section.expectedContentRevision }),
      });
    }

    return updates;
  }

  /** Future deltas reuse live-edit key admission and canonicalization. */
  public renderFutureTaskSections(
    projectId: string,
    taskType: WorkItemTypeKey,
    sections: WorkItemSectionInput[],
  ): Array<{ key: string; content: string }> {
    return this.buildTaskSectionUpdatesFromInput(projectId, sections, taskType);
  }

  private buildTaskSectionContentMap(
    projectId: string,
    sections?: WorkItemSectionInput[],
    taskType: WorkItemTypeKey = WORK_ITEM_TYPE_KEYS.Standard,
  ): Partial<Record<TaskSectionField, string>> {
    const values: Partial<Record<TaskSectionField, string>> = {};
    if (!sections) {
      return values;
    }

    for (const section of sections) {
      const key = section.key as TaskSectionField;
      if (!this.isAllowedTaskSectionKey(key, taskType, projectId)) {
        throw new BadRequestException(
          `Unsupported task section key: ${section.key}`,
        );
      }
      const sectionDefinition = this.workItemTypeRegistry.getSectionDefinition(
        taskType,
        key,
        projectId,
      );
      values[key] = this.normalizeTaskSectionInputContent(
        sectionDefinition,
        section.content,
        projectId,
      );
    }

    return values;
  }

  private featureRequirementAuthoring(): FeatureRequirementAuthoringService {
    return (
      this.featureRequirementAuthoringService ??
      new FeatureRequirementAuthoringService(this.workItemTypeRegistry)
    );
  }

  private throwFeatureRequirementDiagnostics(
    field: string,
    diagnostics: readonly { field: string; message: string }[],
  ): never {
    throw new BadRequestException(
      `${field} validation failed:\n${diagnostics
        .map((diagnostic) => `  ${diagnostic.field}: ${diagnostic.message}`)
        .join('\n')}`,
    );
  }

  private preparedFeatureRequirementSection(
    field: string,
    result: Awaited<
      ReturnType<
        FeatureRequirementAuthoringService['prepareInitialRequirements']
      >
    >,
  ): WorkItemSectionInput {
    if (!result.success) {
      return this.throwFeatureRequirementDiagnostics(field, result.diagnostics);
    }
    return { key: TaskSectionKey.Requirements, content: result.section };
  }

  private async assertFeatureRequirementSection(
    tx: Prisma.TransactionClient,
    organizationId: string,
    projectId: string,
    content: unknown,
    field: string,
    workItemId?: string,
    effectiveParentId?: string,
  ): Promise<void> {
    const result = await this.featureRequirementAuthoring().validate(content, {
      organizationId,
      projectId,
      workItemId,
      effectiveParentId,
      db: tx,
    });
    if (!result.success) {
      this.throwFeatureRequirementDiagnostics(field, result.diagnostics);
    }
  }

  private async sectionsForTaskCreate(
    taskType: WorkItemTypeKey,
    createTaskDto: CreateTaskDto,
    context: { organizationId: string; db: Prisma.TransactionClient },
  ): Promise<WorkItemSectionInput[] | undefined> {
    const initialRequirements = createTaskDto.initialRequirements;
    if (initialRequirements === undefined) {
      return createTaskDto.sections;
    }
    if (taskType !== WORK_ITEM_TYPE_KEYS.Feature) {
      throw new BadRequestException(
        'initialRequirements is only accepted for FEATURE tasks.',
      );
    }
    if (
      createTaskDto.sections?.some(
        (section) => section.key === TaskSectionKey.Requirements,
      )
    ) {
      throw new BadRequestException(
        'Provide FEATURE requirements through initialRequirements or sections[requirements], not both.',
      );
    }

    const requirements = this.preparedFeatureRequirementSection(
      'initialRequirements',
      await this.featureRequirementAuthoring().prepareInitialRequirements(
        initialRequirements,
        context,
      ),
    );
    return [...(createTaskDto.sections ?? []), requirements];
  }

  private normalizeTaskSectionInputContent(
    sectionDefinition: WorkItemTypeSectionDefinition | undefined,
    content: unknown,
    projectId: string,
  ): string {
    if (sectionDefinition) {
      const canonical = this.taskSectionSchemaValidators.canonicalize(
        sectionDefinition,
        content,
      );
      if (sectionDefinition.schemaRef === PROJECT_MODE_SETTINGS_SCHEMA_REF) {
        const ineligible = findIneligibleProjectModeTypeKeys(
          JSON.parse(canonical) as ProjectModeSettings,
          (typeKey) =>
            this.workItemTypeRegistry.isTypeActiveForProject(
              typeKey,
              projectId,
            ),
        );
        if (ineligible.length > 0) {
          throw new BadRequestException(
            `Eligible work-item type keys must be active in the project's effective registry: ${ineligible.join(', ')}`,
          );
        }
      }
      return canonical;
    }

    if (typeof content !== 'string') {
      throw new BadRequestException(
        'Task section content must be a string for key: unknown',
      );
    }
    return content;
  }

  private async ensureTaskSectionProfile(
    tx: Prisma.TransactionClient,
    taskId: TaskId,
    taskType: WorkItemTypeKey,
    projectId: string,
  ): Promise<void> {
    const allowedSectionDefinitions =
      this.workItemTypeRegistry.getSectionDefinitions(taskType, projectId);
    const allowedKeys = allowedSectionDefinitions.map((section) => section.key);
    const allowedDefinitionByKey = new Map(
      allowedSectionDefinitions.map((section) => [section.key, section]),
    );
    const allowedKeySet = new Set(allowedKeys);

    const existingSections = await tx.taskSection.findMany({
      where: { taskId },
      select: { id: true, key: true },
    });

    const existingByKey = new Map(
      existingSections.map((section) => [section.key, section.id]),
    );

    const disallowedIds = existingSections
      .filter((section) => !allowedKeySet.has(section.key as TaskSectionField))
      .map((section) => section.id);
    if (disallowedIds.length > 0) {
      await tx.taskSection.deleteMany({
        where: { id: { in: disallowedIds } },
      });
    }

    for (const [index, key] of allowedKeys.entries()) {
      const existingId = existingByKey.get(key);
      if (!existingId) {
        const sectionDefinition = allowedDefinitionByKey.get(key);
        await tx.taskSection.create({
          data: {
            taskId,
            key,
            order: index,
            materializedMarkdown:
              sectionDefinition &&
              resolveWorkItemSectionContentKind(sectionDefinition) !==
                'markdown'
                ? null
                : '',
          },
        });
        continue;
      }

      await tx.taskSection.update({
        where: { id: existingId },
        data: { order: index },
      });
    }
  }

  private async createSectionHistoryRow(
    tx: Prisma.TransactionClient,
    params: {
      taskId: string;
      sectionKey: string;
      contentSnapshot: string;
      changedBy?: UserId;
      changeReason?: string;
    },
  ): Promise<void> {
    const latestVersion = await tx.taskSectionHistory.findFirst({
      where: {
        taskId: params.taskId,
        sectionKey: params.sectionKey,
      },
      orderBy: { versionNumber: 'desc' },
      select: { id: true, versionNumber: true },
    });

    const nextVersion = (latestVersion?.versionNumber ?? 0) + 1;

    await tx.taskSectionHistory.create({
      data: {
        taskId: params.taskId,
        sectionKey: params.sectionKey,
        versionNumber: nextVersion,
        contentSnapshot: params.contentSnapshot,
        changedBy: params.changedBy ?? null,
        changeReason: params.changeReason ?? null,
        previousVersionId: latestVersion?.id ?? null,
      },
    });

    this.logger.debug('[applySectionUpdates] created section history row', {
      taskId: params.taskId,
      sectionKey: params.sectionKey,
      versionNumber: nextVersion,
      hasPreviousVersion: !!latestVersion,
    });
  }

  async getTaskSectionHistory(
    organizationId: OrganizationId,
    taskId: TaskId,
    sectionKey?: string,
  ): Promise<
    Array<{
      id: string;
      sectionKey: string;
      versionNumber: number;
      contentSnapshot: string;
      changedBy: string | null;
      changedAt: Date;
      changeReason: string | null;
      previousVersionId: string | null;
    }>
  > {
    const task = await this.prisma.db.task.findFirst({
      where: { id: taskId, organizationId, archivedAt: null },
      select: { id: true },
    });
    if (!task) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    const where: Prisma.TaskSectionHistoryWhereInput = { taskId };
    if (sectionKey) {
      where.sectionKey = sectionKey;
    }

    return this.prisma.db.taskSectionHistory.findMany({
      where,
      orderBy: { versionNumber: 'desc' },
      select: {
        id: true,
        sectionKey: true,
        versionNumber: true,
        contentSnapshot: true,
        changedBy: true,
        changedAt: true,
        changeReason: true,
        previousVersionId: true,
      },
    });
  }

  private async publishTaskCreatedEvent(
    tx: Prisma.TransactionClient,
    params: {
      task: TaskEntity;
      content: TaskEventContentSnapshot;
      organizationId: OrganizationId;
      initiativeId: InitiativeId | null;
      projectId: ProjectId;
    },
  ): Promise<string | null> {
    const payload: TaskCreatedEventPayload = {
      payloadType: EVENT_TYPES.TASK.CREATED,
      task: toTaskSnapshot(
        { ...params.task, type: params.task.type as WorkItemTypeKey },
        params.content,
      ),
      initiativeId: params.initiativeId ?? undefined,
      organizationId: params.organizationId,
      projectId: params.projectId,
    };

    const event: Omit<TaskCreatedEvent, 'id'> = {
      type: EVENT_TYPES.TASK.CREATED,
      aggregateId: params.task.id as TaskId,
      payload,
    };

    return this.eventPublisher.publishInTransaction(tx, event);
  }

  private async publishTaskCreatedEventOutOfTransaction(params: {
    task: TaskEntity;
    content: TaskEventContentSnapshot;
    organizationId: OrganizationId;
    initiativeId: InitiativeId | null;
    projectId: ProjectId;
  }): Promise<string | null> {
    const payload: TaskCreatedEventPayload = {
      payloadType: EVENT_TYPES.TASK.CREATED,
      task: toTaskSnapshot(
        { ...params.task, type: params.task.type as WorkItemTypeKey },
        {
          ...params.content,
          sections: await this.prisma.db.taskSection.findMany({
            where: { taskId: params.task.id },
            orderBy: { order: 'asc' },
            select: { key: true, order: true, materializedMarkdown: true },
          }),
        },
      ),
      initiativeId: params.initiativeId ?? undefined,
      organizationId: params.organizationId,
      projectId: params.projectId,
    };

    const event: Omit<TaskCreatedEvent, 'id'> = {
      type: EVENT_TYPES.TASK.CREATED,
      aggregateId: params.task.id as TaskId,
      payload,
    };

    return this.eventPublisher.publish(event);
  }

  private async publishTaskUpdatedEvent(
    tx: Prisma.TransactionClient,
    params: {
      taskId: TaskId;
      update: TaskEventUpdateSnapshot;
      organizationId: OrganizationId;
      initiativeId: InitiativeId | null;
      projectId: ProjectId;
      userId?: UserId;
      previousData?: Record<string, unknown>;
    },
  ): Promise<string | null> {
    const payload: TaskUpdatedEventPayload = {
      payloadType: EVENT_TYPES.TASK.UPDATED,
      update: params.update,
      previousData: params.previousData,
      organizationId: params.organizationId,
      initiativeId: params.initiativeId ?? undefined,
      projectId: params.projectId,
      userId: params.userId,
    };

    const event: Omit<TaskUpdatedEvent, 'id'> = {
      type: EVENT_TYPES.TASK.UPDATED,
      aggregateId: params.taskId,
      payload,
    };

    return this.eventPublisher.publishInTransaction(tx, event);
  }

  private async publishTaskContentChangedEvent(
    tx: Prisma.TransactionClient,
    params: {
      taskId: TaskId;
      content: TaskEventContentSnapshot;
      organizationId: OrganizationId;
      initiativeId: InitiativeId | null;
      projectId: ProjectId;
      userId?: UserId;
    },
  ): Promise<string | null> {
    this.logger.debug(
      '[publishTaskContentChangedEvent] preparing task.content_changed payload',
      {
        taskId: params.taskId,
        organizationId: params.organizationId,
        initiativeId: params.initiativeId,
        projectId: params.projectId,
        userId: params.userId,
        contentLengths: {
          type: params.content.type,
          description: params.content.description.length,
          acceptanceCriteria: params.content.acceptanceCriteria?.length ?? 0,
        },
      },
    );

    const payload: TaskContentChangedEventPayload = {
      payloadType: EVENT_TYPES.TASK.CONTENT_CHANGED,
      content: params.content,
      organizationId: params.organizationId,
      initiativeId: params.initiativeId ?? undefined,
      projectId: params.projectId,
      userId: params.userId,
    };

    const event: Omit<TaskContentChangedEvent, 'id'> = {
      type: EVENT_TYPES.TASK.CONTENT_CHANGED,
      aggregateId: params.taskId,
      payload,
    };

    this.logger.debug(
      '[publishTaskContentChangedEvent] publishing task.content_changed in transaction',
      {
        taskId: params.taskId,
        eventType: event.type,
      },
    );

    const outboxId = await this.eventPublisher.publishInTransaction(tx, event);

    this.logger.debug(
      '[publishTaskContentChangedEvent] task.content_changed persisted to outbox',
      {
        taskId: params.taskId,
        outboxId,
      },
    );

    return outboxId;
  }

  private async publishTaskStatusChangedEvent(
    tx: Prisma.TransactionClient,
    params: {
      taskId: TaskId;
      previousStatus: TaskResponseDto['status'];
      newStatus: TaskResponseDto['status'];
      organizationId: OrganizationId;
      initiativeId: InitiativeId | null;
      projectId: ProjectId;
      originatingProjectId?: ProjectId | null;
      userId?: UserId;
    },
  ): Promise<string | null> {
    const payload: TaskStatusChangedEventPayload = {
      payloadType: EVENT_TYPES.TASK.STATUS_CHANGED,
      previousStatus: params.previousStatus,
      newStatus: params.newStatus,
      organizationId: params.organizationId,
      initiativeId: params.initiativeId ?? undefined,
      projectId: params.projectId,
      originatingProjectId: params.originatingProjectId ?? undefined,
      userId: params.userId,
    };

    const event: Omit<TaskStatusChangedEvent, 'id'> = {
      type: EVENT_TYPES.TASK.STATUS_CHANGED,
      aggregateId: params.taskId,
      payload,
    };

    return this.eventPublisher.publishInTransaction(tx, event);
  }

  private async rollUpCanonicalPlanHierarchy(
    tx: Prisma.TransactionClient,
    childTaskId: TaskId | null,
    userId?: UserId,
    formerParentTaskId?: string | null,
  ): Promise<void> {
    const transitions = await this.planHierarchyRollupService.rollUp(tx, {
      taskId: childTaskId,
      formerParentTaskId,
    });
    if (transitions.length > 0) {
      this.logger.debug('[rollUpCanonicalPlanHierarchy] applied transitions', {
        childTaskId,
        formerParentTaskId: formerParentTaskId ?? null,
        transitionCount: transitions.length,
      });
    }
    for (const transition of transitions) {
      await this.publishTaskStatusChangedEvent(tx, {
        taskId: transition.taskId as TaskId,
        previousStatus: transition.previousStatus,
        newStatus: transition.newStatus,
        organizationId: transition.organizationId as OrganizationId,
        initiativeId: transition.initiativeId as InitiativeId | null,
        projectId: transition.projectId as ProjectId,
        originatingProjectId: transition.projectId as ProjectId,
        userId,
      });
    }
  }

  private async publishTaskAssignedEvent(
    tx: Prisma.TransactionClient,
    params: {
      taskId: TaskId;
      assigneeId: UserId;
      previousAssigneeId?: UserId;
      organizationId: OrganizationId;
      initiativeId: InitiativeId | null;
      projectId: ProjectId;
    },
  ): Promise<string | null> {
    const payload: TaskAssignedEventPayload = {
      payloadType: EVENT_TYPES.TASK.ASSIGNED,
      assigneeId: params.assigneeId,
      previousAssigneeId: params.previousAssigneeId,
      organizationId: params.organizationId,
      initiativeId: params.initiativeId ?? undefined,
      projectId: params.projectId,
    };

    const event: Omit<TaskAssignedEvent, 'id'> = {
      type: EVENT_TYPES.TASK.ASSIGNED,
      aggregateId: params.taskId,
      payload,
    };

    return this.eventPublisher.publishInTransaction(tx, event);
  }

  private async publishTaskUnassignedEvent(
    tx: Prisma.TransactionClient,
    params: {
      taskId: TaskId;
      previousAssigneeId: UserId;
      organizationId: OrganizationId;
      initiativeId: InitiativeId | null;
      projectId: ProjectId;
    },
  ): Promise<string | null> {
    const payload: TaskUnassignedEventPayload = {
      payloadType: EVENT_TYPES.TASK.UNASSIGNED,
      previousAssigneeId: params.previousAssigneeId,
      organizationId: params.organizationId,
      initiativeId: params.initiativeId ?? undefined,
      projectId: params.projectId,
    };

    const event: Omit<TaskUnassignedEvent, 'id'> = {
      type: EVENT_TYPES.TASK.UNASSIGNED,
      aggregateId: params.taskId,
      payload,
    };

    return this.eventPublisher.publishInTransaction(tx, event);
  }

  private async publishTaskArchivedEvent(
    tx: Prisma.TransactionClient,
    params: {
      taskId: TaskId;
      archivedAt: Date;
      organizationId: OrganizationId;
      initiativeId: InitiativeId | null;
      projectId: ProjectId;
    },
  ): Promise<string | null> {
    const payload: TaskArchivedEventPayload = {
      payloadType: EVENT_TYPES.TASK.ARCHIVED,
      archivedAt: params.archivedAt.toISOString(),
      organizationId: params.organizationId,
      initiativeId: params.initiativeId ?? undefined,
      projectId: params.projectId,
    };

    const event: Omit<TaskArchivedEvent, 'id'> = {
      type: EVENT_TYPES.TASK.ARCHIVED,
      aggregateId: params.taskId,
      payload,
    };

    return this.eventPublisher.publishInTransaction(tx, event);
  }

  private async loadTaskEventContentSnapshot(
    taskId: TaskId,
    taskType: WorkItemTypeKey,
    projectId: string,
  ): Promise<TaskEventContentSnapshot> {
    const sectionsByTaskId = await this.loadTaskSectionsMap(
      [taskId],
      this.getSectionFieldsForTaskType(taskType, projectId),
    );
    const sections = sectionsByTaskId.get(taskId);
    return buildTaskEventContentSnapshotFromSections(taskType, sections);
  }

  private assertNoDirectSectionUpdates(
    update: Partial<Record<TaskSectionField, unknown>>,
  ): void {
    const blocked = TASK_SECTION_FIELDS.filter(
      (field) => update[field] !== undefined,
    );
    if (blocked.length > 0) {
      throw new BadRequestException(
        `Task content is edited via sections. Remove: ${blocked.join(', ')}`,
      );
    }
  }

  private shouldUpdateOriginalArtifactFromSource(
    source?: TaskSectionUpdateSource,
  ): boolean {
    return source === TaskSectionUpdateSource.AgentSuggested;
  }

  async applySectionUpdates(
    organizationId: OrganizationId,
    taskId: TaskId,
    updates: Array<{ key: TaskSectionField; content: string }>,
    options?: {
      updateOriginalArtifact?: boolean;
      taskTypeOverride?: WorkItemTypeKey;
      changedBy?: UserId;
      changeReason?: string;
      effectiveParentId?: string | null;
    },
  ): Promise<TaskResponseDto> {
    if (!updates.length) {
      const existing = await this.findOne(organizationId, taskId);
      if (!existing) {
        throw new NotFoundException(`Task with ID ${taskId} not found.`);
      }
      return existing;
    }

    const initiativeId = await this.prisma.$transaction(async (tx) => {
      const result = await this.applySectionUpdatesInTransaction(
        tx,
        organizationId,
        taskId,
        updates,
        options,
      );
      return result.initiativeId;
    });

    // Post-commit work — refines the TASK_ORIGINAL artifact based on this
    // change; not load-bearing for atomicity, runs on its own connection.
    if (options?.updateOriginalArtifact) {
      await this.updateOriginalArtifactForRefinementOverwrites(
        organizationId,
        taskId,
      );
    } else {
      this.logger.debug(
        '[applySectionUpdates] skipping TASK_ORIGINAL update (not agent-generated)',
        {
          taskId,
          organizationId,
        },
      );
    }

    const [response] = await this.mapTasksWithChildCounts(
      [
        {
          ...(await this.prisma.db.task.findUniqueOrThrow({
            where: { id: taskId },
          })),
        },
      ],
      organizationId,
      initiativeId,
      undefined,
      undefined,
      ALL_DECLARED_SECTIONS,
    );

    if (!response) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    return response;
  }

  /**
   * Transaction-aware section-updates path. Runs all reads and writes on the
   * caller's tx so the section change is atomic with whatever the caller is
   * coordinating (e.g. a proposal row flip from DRAFT → APPROVED).
   *
   * Returns `initiativeId` so callers can do post-commit response shaping
   * without a redundant DB read.
   */
  async applySectionUpdatesInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: OrganizationId,
    taskId: TaskId,
    updates: Array<{
      key: TaskSectionField;
      content: string | null;
      expectedContentRevision?: string;
    }>,
    options?: {
      updateOriginalArtifact?: boolean;
      taskTypeOverride?: WorkItemTypeKey;
      changedBy?: UserId;
      changeReason?: string;
      materializationId?: string;
      effectiveParentId?: string | null;
    },
  ): Promise<{ initiativeId: InitiativeId | null }> {
    const existingTask = await tx.task.findFirst({
      where: { id: taskId, organizationId, archivedAt: null },
      select: {
        id: true,
        type: true,
        tag: true,
        status: true,
        projectId: true,
        initiativeId: true,
        parentTaskId: true,
      },
    });
    if (!existingTask) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    const projectId = existingTask.projectId as ProjectId;
    await this.assertWorkItemWriteAllowed(
      tx,
      organizationId,
      projectId,
      [taskId],
      options?.materializationId,
      options?.taskTypeOverride,
    );

    const effectiveTaskType =
      options?.taskTypeOverride ??
      this.resolveTaskType(existingTask.type as WorkItemTypeKey);

    this.logger.debug('Applying task section updates', {
      taskId,
      organizationId,
      taskType: effectiveTaskType,
      updates: updates.map((update) => ({
        key: update.key,
        contentLength: update.content?.length ?? 0,
      })),
    });
    this.assertSectionKeysMatchTaskType(
      updates.map((update) => update.key),
      effectiveTaskType,
      projectId,
    );
    const groupsSectionKey = this.graphGroupsSectionKey(
      effectiveTaskType,
      projectId,
    );
    if (groupsSectionKey) {
      updates = await this.reconcileDiagramGroupsUpdate(
        tx,
        organizationId,
        taskId,
        groupsSectionKey,
        updates,
      );
    }
    if (
      effectiveTaskType === 'DIAGRAM' ||
      effectiveTaskType === 'DIAGRAM_ELEMENT'
    ) {
      const persisted = await tx.taskSection.findMany({
        where: { taskId },
        select: { key: true, materializedMarkdown: true },
      });
      const sections = new Map<string, WorkItemSectionInput>(
        persisted.map((section) => [
          section.key,
          { key: section.key, content: section.materializedMarkdown },
        ]),
      );
      for (const update of updates)
        sections.set(update.key, { key: update.key, content: update.content });
      await validateDiagramSections({
        db: tx,
        organizationId,
        projectId,
        type: effectiveTaskType,
        sections: [...sections.values()],
        definitions: this.workItemTypeRegistry.getSectionDefinitions(
          effectiveTaskType,
          projectId,
        ),
      });
    }

    const requirementsUpdate = updates.find(
      (update) => update.key === TaskSectionKey.Requirements,
    );
    if (
      effectiveTaskType === WORK_ITEM_TYPE_KEYS.Feature &&
      requirementsUpdate
    ) {
      await this.assertFeatureRequirementSection(
        tx,
        organizationId,
        projectId,
        requirementsUpdate.content,
        'sections[requirements]',
        taskId,
        options?.effectiveParentId !== undefined
          ? (options.effectiveParentId ?? undefined)
          : (existingTask.parentTaskId ?? undefined),
      );
    }

    this.logger.debug(
      '[applySectionUpdates] task.content_changed transaction started',
      {
        taskId,
        organizationId,
        updateKeys: updates.map((update) => update.key),
      },
    );

    if (
      options?.taskTypeOverride &&
      this.resolveTaskType(existingTask.type as WorkItemTypeKey) !==
        options.taskTypeOverride
    ) {
      await this.ensureTaskSectionProfile(
        tx,
        taskId,
        options.taskTypeOverride,
        projectId,
      );
    }

    const updateKeys = updates.map((update) => update.key);
    const revisionChecks = updates.filter(
      (update) => update.expectedContentRevision !== undefined,
    );
    const writesMonitorDefinition =
      effectiveTaskType === WORK_ITEM_TYPE_KEYS.TaskMonitor &&
      updateKeys.includes(TASK_MONITOR_EXECUTION_DEFINITION_SECTION_KEY);
    // Holding the row keeps the stored content read below current until this
    // write commits, for the revision check and the monitor's own rules.
    let monitorStatus: string | undefined;
    if (revisionChecks.length > 0 || writesMonitorDefinition) {
      const [locked] = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status::text FROM tasks WHERE id = ${taskId} AND organization_id = ${organizationId}
        FOR UPDATE
      `;
      monitorStatus = locked?.status;
    }
    const sections = await tx.taskSection.findMany({
      where: {
        taskId,
        key: { in: updateKeys },
      },
      select: {
        id: true,
        key: true,
        materializedMarkdown: true,
      },
    });

    const sectionMap = new Map(
      sections.map((section) => [section.key, section]),
    );
    for (const { key, expectedContentRevision } of revisionChecks) {
      assertWorkItemSectionRevision({
        taskId,
        key,
        expectedContentRevision: expectedContentRevision!,
        storedContent: sectionMap.get(key)?.materializedMarkdown,
      });
    }
    if (writesMonitorDefinition) {
      updates = await this.settleNewlyProposedFollowUps(
        tx,
        organizationId,
        taskId,
        updates,
        sectionMap.get(TASK_MONITOR_EXECUTION_DEFINITION_SECTION_KEY)
          ?.materializedMarkdown,
      );
    }
    const monitorDefinitionUpdate = writesMonitorDefinition
      ? updates
          .filter(
            (update) =>
              update.key === TASK_MONITOR_EXECUTION_DEFINITION_SECTION_KEY,
          )
          .at(-1)
      : undefined;
    const storedMonitorDefinition = sectionMap.get(
      TASK_MONITOR_EXECUTION_DEFINITION_SECTION_KEY,
    )?.materializedMarkdown;

    // A runtime writer may have read the list immediately before an append.
    // Preserve the saved suffix when that writer updates the running prefix.
    if (monitorDefinitionUpdate && monitorStatus === WorkStatus.Active) {
      const stored = validateTaskMonitorExecutionDefinitionContent(
        storedMonitorDefinition,
      );
      const incoming = validateTaskMonitorExecutionDefinitionContent(
        monitorDefinitionUpdate.content,
      );
      const kind = stored.success
        ? this.workItemTypeRegistry
            .getDefinition(projectId, effectiveTaskType)
            ?.definition.capabilities?.monitorKinds?.find(
              (candidate) => candidate.key === stored.value.kind,
            )
        : undefined;
      if (stored.success && incoming.success && kind?.allowAddingAfterStart) {
        const prior = stored.value.executionPlan;
        const next = incoming.value.executionPlan;
        if (
          next.length > 0 &&
          next.length < prior.length &&
          next.every((node, index) => node.taskId === prior[index]?.taskId)
        ) {
          monitorDefinitionUpdate.content = JSON.stringify({
            ...incoming.value,
            executionPlan: [...next, ...prior.slice(next.length)],
          });
        }
      }
    }

    await this.assertMonitorNodesMatchKind(tx, {
      organizationId,
      projectId,
      monitorId: taskId,
      type: effectiveTaskType,
      executionDefinitionContent: monitorDefinitionUpdate?.content,
      storedExecutionDefinitionContent: storedMonitorDefinition,
      storedStatus: monitorStatus,
    });
    const sectionDefinitions = this.workItemTypeRegistry.getSectionDefinitions(
      effectiveTaskType,
      projectId,
    );
    const sectionDefinitionByKey = new Map(
      sectionDefinitions.map((definition, index) => [
        definition.key,
        { definition, order: index },
      ]),
    );

    for (const key of new Set(updateKeys)) {
      if (sectionMap.has(key)) {
        continue;
      }
      const declaredSection = sectionDefinitionByKey.get(key);
      if (!declaredSection) {
        throw new BadRequestException(
          `Unsupported task section key(s) for ${effectiveTaskType}: ${key}`,
        );
      }
      const section = await tx.taskSection.upsert({
        where: { taskId_key: { taskId, key } },
        create: {
          taskId,
          key,
          order: declaredSection.order,
          materializedMarkdown:
            resolveWorkItemSectionContentKind(declaredSection.definition) ===
            'markdown'
              ? ''
              : null,
        },
        update: {},
        select: {
          id: true,
          key: true,
          materializedMarkdown: true,
        },
      });
      sectionMap.set(section.key, section);
    }

    if (sectionMap.size !== updateKeys.length) {
      throw new BadRequestException(
        `Task ${taskId} is missing required sections.`,
      );
    }

    this.logger.debug(
      '[applySectionUpdates] located task sections for requested updates',
      {
        taskId,
        foundSectionCount: sections.length,
        requestedSectionCount: updateKeys.length,
      },
    );

    for (const update of updates) {
      const existing = sectionMap.get(update.key);
      if (!existing) {
        this.logger.warn('Attempted to update missing task section', {
          taskId,
          sectionKey: update.key,
        });
        continue;
      }

      const previousContent = existing.materializedMarkdown;

      if (previousContent != null && previousContent !== '') {
        await this.createSectionHistoryRow(tx, {
          taskId,
          sectionKey: update.key,
          contentSnapshot: previousContent,
          changedBy: options?.changedBy,
          changeReason: options?.changeReason,
        });
      } else {
        this.logger.debug(
          '[applySectionUpdates] skipping history for initial section content',
          { taskId, sectionKey: update.key },
        );
      }

      await tx.taskSection.update({
        where: { id: existing.id },
        data: {
          materializedMarkdown: update.content,
        },
      });
    }

    const sectionsForEvent = (await tx.taskSection.findMany({
      where: {
        taskId,
      },
      orderBy: { order: 'asc' },
      select: {
        id: true,
        key: true,
        order: true,
        materializedMarkdown: true,
      },
    })) as Array<{
      id: string;
      key: TaskSectionField;
      order: number;
      materializedMarkdown: string | null;
    }>;

    this.logger.debug(
      '[applySectionUpdates] loaded sections for content_changed snapshot',
      {
        taskId,
        sectionKeys: sectionsForEvent.map((section) => section.key),
        sectionCount: sectionsForEvent.length,
      },
    );

    const contentSnapshot = buildTaskEventContentSnapshotFromSections(
      effectiveTaskType,
      sectionsForEvent,
      existingTask.tag,
    );

    this.logger.debug(
      '[applySectionUpdates] built content snapshot for task.content_changed',
      {
        taskId,
        contentLengths: {
          type: contentSnapshot.type,
          description: contentSnapshot.description.length,
          acceptanceCriteria: contentSnapshot.acceptanceCriteria?.length ?? 0,
          requirements: contentSnapshot.requirements?.length ?? 0,
        },
      },
    );

    const outboxId = await this.publishTaskContentChangedEvent(tx, {
      taskId,
      content: contentSnapshot,
      organizationId,
      initiativeId: existingTask.initiativeId as InitiativeId | null,
      projectId,
    });

    this.logger.debug(
      '[applySectionUpdates] task.content_changed publish call completed',
      {
        taskId,
        outboxId,
      },
    );

    return {
      initiativeId: existingTask.initiativeId as InitiativeId | null,
    };
  }

  private isBuiltInTest(task: Pick<TaskEntity, 'projectId' | 'type'>): boolean {
    const summary = this.workItemTypeRegistry.getDefinition(
      task.projectId,
      task.type,
    );

    return isBuiltInTestType(task.type, summary?.effectiveSource);
  }

  private toTaskResponse(
    task: TaskEntity,
    childCounts?: ChildCounts,
    designDocCount?: number,
    agentSessionCounts?: AgentSessionCounts,
    sections?: MaterializedWorkItemSection[],
    serviceRelations?: ServiceTaskRelation[],
    edges?: AgentEdge[],
    trackedEntities?: TrackedEntitySnapshot[],
    trackedWorkSummary?: GoalTrackedWorkSummary,
  ): TaskResponseDto {
    // Test-child counts are known only when the caller counted children; a
    // response built without them leaves the suite flag unknown, never false.
    const { testChildren, ...publicChildCounts } = childCounts ?? {
      ...this.createEmptyChildCounts(),
      testChildren: undefined,
    };

    return {
      ...task,
      parentTaskId: task.parentTaskId || null,
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
      archivedAt: task.archivedAt?.toISOString() || null,
      dueDate: task.dueDate?.toISOString() || null,
      ...(task.config !== undefined
        ? { config: readWorkItemConfig(task.config) }
        : {}),
      tag: task.tag ?? undefined,
      testsNotWanted: readStoredTestsNotWanted(task.testsNotWanted, (detail) =>
        this.logger.warn('Ignored an unreadable testsNotWanted choice', {
          taskId: task.id,
          detail,
        }),
      ),
      childCounts: publicChildCounts,
      ...(testChildren !== undefined && this.isBuiltInTest(task)
        ? {
            isTestSuite: isTestSuite(testChildren),
            directTestCount: testChildren,
          }
        : {}),
      designDocCount: designDocCount ?? null,
      codingSessionCount: agentSessionCounts?.codingSessionCount ?? null,
      agentSessionCount: agentSessionCounts?.agentSessionCount ?? null,
      hasProposalSupport: hasProposalSupport('TASK'),
      sections,
      ...(serviceRelations !== undefined ? { serviceRelations } : {}),
      ...(edges !== undefined ? { edges } : {}),
      ...(trackedEntities !== undefined ? { trackedEntities } : {}),
      ...(trackedWorkSummary !== undefined ? { trackedWorkSummary } : {}),
    } as TaskResponseDto;
  }

  private toServiceTaskRelation(
    relation: TaskServiceRelationEntity,
  ): ServiceTaskRelation {
    return {
      id: relation.id,
      serviceId: relation.serviceId,
      taskId: relation.taskId,
      relationType: relation.relationType ?? undefined,
      createdAt: relation.createdAt.toISOString(),
    };
  }

  private mapServiceTaskRelations(
    task: TaskWithCountsAndRelations,
  ): ServiceTaskRelation[] | undefined {
    if (!Object.prototype.hasOwnProperty.call(task, 'serviceRelations')) {
      return undefined;
    }

    return (task.serviceRelations ?? []).map((relation) =>
      this.toServiceTaskRelation(relation),
    );
  }

  private async buildChildCountsMap(
    organizationId: OrganizationId,
    initiativeId: InitiativeId | null | undefined,
    parents: readonly Pick<TaskEntity, 'id' | 'projectId'>[],
  ): Promise<Map<string, ChildCounts>> {
    if (parents.length === 0) {
      return new Map();
    }

    const where: Prisma.TaskWhereInput = {
      organizationId,
      archivedAt: null,
      parentTaskId: {
        in: parents.map(({ id }) => id),
      },
      ...(initiativeId !== undefined
        ? { OR: [{ initiativeId }, { type: WORK_ITEM_TYPE_KEYS.Test }] }
        : {}),
    };

    const parentProjects = new Map(
      parents.map(({ id, projectId }) => [id, projectId]),
    );
    const grouped = await this.prisma.db.task.groupBy({
      by: ['parentTaskId', 'status', 'type', 'projectId', 'initiativeId'],
      where: restrictTaskWhere(where),
      _count: {
        _all: true,
      },
    });

    const countsMap = new Map<string, ChildCounts>();

    for (const row of grouped) {
      if (!row.parentTaskId) {
        continue;
      }

      let counts = countsMap.get(row.parentTaskId);
      if (!counts) {
        counts = this.createEmptyChildCounts();
        countsMap.set(row.parentTaskId, counts);
      }

      if (
        row.projectId === parentProjects.get(row.parentTaskId) &&
        row.status !== WorkStatus.Archived &&
        row.type === WORK_ITEM_TYPE_KEYS.Test &&
        this.isBuiltInTest(row)
      ) {
        counts.testChildren += row._count._all;
      }
      if (initiativeId !== undefined && row.initiativeId !== initiativeId) {
        continue;
      }
      counts.total += row._count._all;

      const meaning = this.findStatusDefinition(row)?.meaning;
      if (isFinishedMeaning(meaning)) {
        counts.done += row._count._all;
      } else if (isInProgressMeaning(meaning)) {
        counts.inProgress += row._count._all;
      } else {
        // Unknown statuses default to backlog bucket
        counts.backlog += row._count._all;
      }
    }

    return countsMap;
  }

  private async buildDesignDocCountsMapForTaskIds(
    organizationId: OrganizationId,
    taskIds: string[],
  ): Promise<Map<string, number>> {
    if (taskIds.length === 0) {
      return new Map();
    }
    const counts = await this.prisma.db.designDoc.groupBy({
      by: ['parentEntityId'],
      where: {
        parentEntityType: 'TASK',
        parentEntityId: { in: taskIds },
        organizationId,
        archivedAt: null,
      },
      _count: { _all: true },
    });
    const map = new Map<string, number>();
    for (const row of counts) {
      if (row.parentEntityId) {
        map.set(row.parentEntityId, row._count._all);
      }
    }
    return map;
  }

  private static readonly TASK_EDGES_PAGE_SIZE = 100;

  private async resolveRelatedTaskIds(
    organizationId: OrganizationId,
    projectId: ProjectId | undefined,
    relatedEntityId: string | undefined,
    relatedEntityType: AgentEdgeEndpointEntityType | undefined,
    edgeTypes: readonly RelationshipType[] | undefined,
    userToken: string | null | undefined,
    includeSamePart?: boolean,
  ): Promise<Set<string> | undefined> {
    const hasId = relatedEntityId !== undefined;
    const hasType = relatedEntityType !== undefined;
    if (!hasId && !hasType) {
      return undefined;
    }
    if (!hasId || !hasType) {
      throw new BadRequestException(
        'relatedEntityId and relatedEntityType must be provided together',
      );
    }
    if (!edgeTypes || edgeTypes.length === 0) {
      throw new BadRequestException(
        'edgeTypes is required when filtering by a related entity',
      );
    }
    if (!projectId) {
      throw new BadRequestException(
        'projectId is required when filtering by a related entity',
      );
    }
    if (!userToken) {
      throw new BadRequestException(
        'An authenticated user token is required when filtering by a related entity',
      );
    }

    const placements =
      includeSamePart && relatedEntityType === 'TASK'
        ? await this.diagramElements.findSamePartIds(
            organizationId,
            projectId,
            relatedEntityId,
          )
        : undefined;
    const sourceIds = placements ?? [relatedEntityId];
    if (sourceIds.length === 0) {
      return new Set();
    }

    const { edges } = await this.findIncidentEdges(
      organizationId,
      projectId,
      sourceIds,
      edgeTypes,
      userToken,
    );
    // A same-part placement's FULFILLED_BY link points back at the item it
    // places, not at a related item.
    const matches = this.matchLinkedTaskIds(
      edges,
      sourceIds,
      relatedEntityType,
      placements ? new Set(['FULFILLED_BY']) : undefined,
    );

    return new Set([...matches.values()].flatMap((ids) => [...ids]));
  }

  /** The work items at the other end of each source entity's edges. */
  private matchLinkedTaskIds(
    edges: readonly AgentEdge[],
    sourceIds: readonly string[],
    sourceType: AgentEdgeEndpointEntityType,
    skipIncoming: ReadonlySet<string> = new Set(),
  ): Map<string, Set<string>> {
    const matches = new Map(
      sourceIds.map((sourceId) => [sourceId, new Set<string>()]),
    );
    const matchesFor = (
      nodeId: string,
      entityType: AgentEdgeEndpointEntityType | undefined,
    ): Set<string> | undefined =>
      entityType === undefined || entityType === sourceType
        ? matches.get(nodeId)
        : undefined;
    const isTaskEndpoint = (
      entityType: AgentEdgeEndpointEntityType | undefined,
    ): boolean => entityType === undefined || entityType === 'TASK';

    for (const edge of edges) {
      const touchesRequestedId =
        matches.has(edge.sourceNodeId) || matches.has(edge.targetNodeId);
      if (!touchesRequestedId) {
        throw new Error(
          `Incident edge ${edge.id} did not touch the requested related entity`,
        );
      }
      if (isTaskEndpoint(edge.targetEntityType)) {
        matchesFor(edge.sourceNodeId, edge.sourceEntityType)?.add(
          edge.targetNodeId,
        );
      }
      if (
        !skipIncoming.has(edge.type) &&
        isTaskEndpoint(edge.sourceEntityType)
      ) {
        matchesFor(edge.targetNodeId, edge.targetEntityType)?.add(
          edge.sourceNodeId,
        );
      }
    }

    return matches;
  }

  /**
   * Direct children of several work items in one read, filtered as the list
   * read filters and never capped. Child counts are not computed.
   */
  async findChildrenByParentIds(
    organizationId: OrganizationId,
    projectId: ProjectId,
    parentTaskIds: TaskId[],
    taskTypes?: string[],
  ): Promise<Map<TaskId, TaskResponseDto[]>> {
    const children = await this.findRelationItems(organizationId, projectId, {
      parentTaskId: { in: parentTaskIds },
      ...(taskTypes ? { type: { in: taskTypes } } : {}),
    });

    return new Map(
      parentTaskIds.map((parentId) => [
        parentId,
        children.filter((child) => child.parentTaskId === parentId),
      ]),
    );
  }

  /**
   * Work items joined to each source item by a link of the given types, in
   * either direction. The graph supplies only the links; which items may be
   * returned is decided here. Child counts are not computed.
   *
   * `rankedNeighbors` first keeps the graph's top-ranked neighbors of each
   * source item, chosen over every authored link and entity type, and applies
   * the link and work-item types to those.
   */
  async findLinkedByItemIds(
    organizationId: OrganizationId,
    projectId: ProjectId,
    itemIds: TaskId[],
    edgeTypes: readonly RelationshipType[],
    userToken: string | null,
    taskTypes?: string[],
    rankedNeighbors = false,
  ): Promise<Map<TaskId, LinkedWorkItems>> {
    if (!userToken) {
      throw new BadRequestException(
        'An authenticated user token is required to read linked items',
      );
    }

    let links: LinkedTaskMatches;
    try {
      links = rankedNeighbors
        ? await this.findRankedLinkMatches(
            organizationId,
            projectId,
            itemIds,
            edgeTypes,
            userToken,
          )
        : await this.findLinkMatches(
            organizationId,
            projectId,
            itemIds,
            edgeTypes,
            userToken,
          );
    } catch (error) {
      this.logger.error('[findLinkedByItemIds] graph link lookup failed', {
        organizationId,
        projectId,
        itemCount: itemIds.length,
        edgeTypes,
        error: errorToLoggable(error),
        downstream: axiosResponseToLoggable(error),
      });
      throw new BadGatewayException({
        code: 'WORK_ITEM_LINKS_UNAVAILABLE',
        message: 'Linked work items could not be read from the graph service',
      });
    }

    const linkedIds = [
      ...new Set([...links.matches.values()].flatMap((ids) => [...ids])),
    ];
    const linked =
      linkedIds.length > 0
        ? await this.findRelationItems(organizationId, projectId, {
            id: { in: linkedIds },
            ...(taskTypes ? { type: { in: taskTypes } } : {}),
          })
        : [];

    return new Map(
      itemIds.map((itemId) => [
        itemId,
        {
          items: linked.filter((item) =>
            links.matches.get(itemId)?.has(item.id),
          ),
          truncated: links.truncatedSeedIds.has(itemId),
        },
      ]),
    );
  }

  /** Every link of the given types. */
  private async findLinkMatches(
    organizationId: OrganizationId,
    projectId: ProjectId,
    itemIds: TaskId[],
    edgeTypes: readonly RelationshipType[],
    userToken: string,
  ): Promise<LinkedTaskMatches> {
    const { edges, truncatedSeedIds } = await this.findIncidentEdges(
      organizationId,
      projectId,
      itemIds,
      edgeTypes,
      userToken,
    );

    return {
      matches: this.matchLinkedTaskIds(edges, itemIds, 'TASK'),
      truncatedSeedIds,
    };
  }

  /**
   * Links of the given types to each item's top-ranked neighbors. The request
   * names every authored label, as the entity-context read does, because the
   * graph ranks neighbors over the whole set it is asked for.
   */
  private async findRankedLinkMatches(
    organizationId: OrganizationId,
    projectId: ProjectId,
    itemIds: TaskId[],
    edgeTypes: readonly RelationshipType[],
    userToken: string,
  ): Promise<LinkedTaskMatches> {
    const response = await this.graphsClient.readIncidentEdges(
      organizationId,
      projectId,
      {
        seedEntityIds: itemIds,
        relationshipTypes: [...AGENT_EDGE_LABELS, 'AGENT_LINKED'],
      },
      userToken,
    );

    const requestedTypes = new Set<string>(edgeTypes);
    const matches = new Map<string, Set<string>>();
    const truncatedSeedIds = new Set<string>();
    // Matched group by group: a link between two source items counts only for
    // the one that kept the other as a neighbor.
    for (const group of response.groups) {
      const edges = (group.relationships ?? [])
        .map(graphRelationshipToAgentEdge)
        .filter((edge) => edge !== null)
        .filter((edge) => requestedTypes.has(edge.type));
      const seedId = group.seedEntityId;
      const groupMatches = this.matchLinkedTaskIds(edges, [seedId], 'TASK');
      matches.set(seedId, groupMatches.get(seedId) ?? new Set<string>());

      if (group.neighborTotal > TaskService.TASK_EDGES_PAGE_SIZE) {
        truncatedSeedIds.add(seedId);
      }
    }

    return { matches, truncatedSeedIds };
  }

  /**
   * For each start id, the first Feature found at that item or above it. Like
   * the hierarchy the Web UI resolves, the walk passes through other types and
   * does not skip archived ancestors.
   */
  async findNearestFeatures(
    organizationId: OrganizationId,
    projectId: ProjectId,
    startIds: TaskId[],
  ): Promise<Map<TaskId, TaskResponseDto>> {
    const rows = new Map<string, TaskEntity>();
    const requested = new Set<string>();
    const isFeature = (row: TaskEntity): boolean =>
      this.workItemTypeRegistry.isHierarchyNode(row.type, projectId);

    let frontier: string[] = [...new Set(startIds)];
    while (frontier.length > 0) {
      frontier.forEach((id) => requested.add(id));
      // Only ancestry is followed here; nothing but a Feature is returned.
      const level = (await this.prisma.db.task.findMany({
        where: { id: { in: frontier }, organizationId, projectId },
      })) as TaskEntity[];
      level.forEach((row) => rows.set(row.id, row));

      const parents = level
        .filter((row) => !isFeature(row))
        .map((row) => row.parentTaskId)
        .filter((id): id is string => !!id && !requested.has(id));
      frontier = [...new Set(parents)];
    }

    const features = new Map<TaskId, TaskResponseDto>();
    const responses = new Map<string, TaskResponseDto>();
    for (const startId of startIds) {
      const visited = new Set<string>();
      let row = rows.get(startId);
      while (row && !isFeature(row) && !visited.has(row.id)) {
        visited.add(row.id);
        row = row.parentTaskId ? rows.get(row.parentTaskId) : undefined;
      }
      if (!row || !isFeature(row)) {
        continue;
      }

      const response = responses.get(row.id) ?? this.toTaskResponse(row);
      responses.set(row.id, response);
      features.set(startId, response);
    }

    return features;
  }

  /** The list read's visibility filtering, without its page limit or counts. */
  private async findRelationItems(
    organizationId: OrganizationId,
    projectId: ProjectId,
    where: Prisma.TaskWhereInput,
  ): Promise<TaskResponseDto[]> {
    const tasks = (await this.prisma.db.task.findMany({
      where: restrictTaskWhere({
        ...where,
        organizationId,
        projectId,
        archivedAt: null,
      }),
      orderBy: { createdAt: 'desc' },
    })) as TaskEntity[];

    return tasks.map((task) => this.toTaskResponse(task));
  }

  private async buildTaskEdgesMap(
    organizationId: OrganizationId,
    projectId: ProjectId,
    taskIds: string[],
    userToken: string | null,
    edgeTypes?: readonly RelationshipType[],
  ): Promise<Map<string, AgentEdge[]>> {
    this.logger.debug('[buildTaskEdgesMap] loading agent edges', {
      organizationId,
      projectId,
      taskCount: taskIds.length,
      hasToken: !!userToken,
    });

    if (taskIds.length === 0 || !userToken) {
      return new Map();
    }

    const { edges } = await this.findIncidentEdges(
      organizationId,
      projectId,
      taskIds,
      edgeTypes && edgeTypes.length > 0 ? edgeTypes : AGENT_EDGE_LABELS,
      userToken,
    );
    const taskIdSet = new Set(taskIds);
    const map = new Map<string, AgentEdge[]>();
    const seenByTaskId = new Map<string, Set<string>>();

    const addEdge = (taskId: string, edge: AgentEdge): void => {
      let seen = seenByTaskId.get(taskId);
      if (!seen) {
        seen = new Set<string>();
        seenByTaskId.set(taskId, seen);
      }
      if (seen.has(edge.id)) return;

      seen.add(edge.id);
      const taskEdges = map.get(taskId) ?? [];
      taskEdges.push(edge);
      map.set(taskId, taskEdges);
    };

    for (const edge of edges) {
      let attached = false;
      if (taskIdSet.has(edge.sourceNodeId)) {
        addEdge(edge.sourceNodeId, edge);
        attached = true;
      }
      if (
        edge.targetNodeId !== edge.sourceNodeId &&
        taskIdSet.has(edge.targetNodeId)
      ) {
        addEdge(edge.targetNodeId, edge);
        attached = true;
      }
      if (!attached) {
        throw new Error(
          `Incident edge ${edge.id} did not touch any requested work item`,
        );
      }
    }

    this.logger.debug('[buildTaskEdgesMap] loaded agent edges', {
      organizationId,
      projectId,
      taskCount: taskIds.length,
      taskCoverage: map.size,
    });

    return map;
  }

  /**
   * Incident-query only serves stored agent-authored edges; derived types such
   * as PROPOSED_TOGETHER exist only at read time, so they go through the graph
   * exact grouped incident projection instead.
   */
  private async findIncidentEdges(
    organizationId: OrganizationId,
    projectId: ProjectId,
    nodeIds: string[],
    relationshipTypes: readonly RelationshipType[],
    userToken: string,
  ): Promise<{ edges: AgentEdge[]; truncatedSeedIds: Set<string> }> {
    const traversalOnlyTypes = relationshipTypes.filter((type) =>
      TRAVERSAL_ONLY_INCIDENT_EDGE_TYPES.has(type),
    );
    const authorableTypes = relationshipTypes.filter(
      (type) => !TRAVERSAL_ONLY_INCIDENT_EDGE_TYPES.has(type),
    );
    this.logger.debug('[findIncidentEdges] resolving incident edges', {
      organizationId,
      projectId,
      nodeCount: nodeIds.length,
      authorableTypes,
      traversalOnlyTypes,
    });

    const [incidentEdges, traversal] = await Promise.all([
      authorableTypes.length > 0
        ? this.agentEdgeClient.findIncident(
            organizationId,
            projectId,
            {
              nodeIds: new Set(nodeIds),
              types: new Set(authorableTypes.map(toIncidentAgentEdgeType)),
            },
            userToken,
          )
        : Promise.resolve([]),
      traversalOnlyTypes.length > 0
        ? this.findTraversalOnlyIncidentEdges(
            organizationId,
            projectId,
            nodeIds,
            traversalOnlyTypes,
            userToken,
          )
        : Promise.resolve({ edges: [], truncatedSeedIds: new Set<string>() }),
    ]);

    return {
      edges: [...incidentEdges, ...traversal.edges],
      truncatedSeedIds: traversal.truncatedSeedIds,
    };
  }

  private async findTraversalOnlyIncidentEdges(
    organizationId: OrganizationId,
    projectId: ProjectId,
    taskIds: string[],
    relationshipTypes: readonly RelationshipType[],
    userToken: string,
  ): Promise<{ edges: AgentEdge[]; truncatedSeedIds: Set<string> }> {
    const pageSize = TaskService.TASK_EDGES_PAGE_SIZE;
    const response = await this.graphsClient.readIncidentEdges(
      organizationId,
      projectId,
      {
        seedEntityIds: taskIds,
        relationshipTypes: [...relationshipTypes],
      },
      userToken,
    );

    const truncatedSeedIds = new Set<string>();
    for (const group of response.groups) {
      if (group.neighborTotal > pageSize) {
        truncatedSeedIds.add(group.seedEntityId);
        this.logger.warn(
          '[findTraversalOnlyIncidentEdges] edges may be truncated',
          {
            seedEntityId: group.seedEntityId,
            neighborTotal: group.neighborTotal,
            pageSize,
          },
        );
      }
    }

    const requestedTaskIds = new Set(taskIds);
    const requestedTypes = new Set<string>(relationshipTypes);
    const seen = new Set<string>();
    const edges: AgentEdge[] = [];
    for (const seedResult of response.groups) {
      if (!requestedTaskIds.has(seedResult.seedEntityId)) continue;
      for (const relationship of seedResult.relationships ?? []) {
        if (!requestedTypes.has(relationship.type)) continue;
        const edge = graphRelationshipToAgentEdge(relationship);
        if (!edge) continue;
        const dedupeKey =
          edge.type === RelationshipType.ProposedTogether
            ? `${edge.type}:${[edge.sourceNodeId, edge.targetNodeId]
                .sort()
                .join(':')}`
            : `id:${edge.id}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        edges.push(edge);
      }
    }
    return { edges, truncatedSeedIds };
  }

  private assertRequestedGraphEdgeTypesAllowed(
    tasks: readonly Pick<TaskWithCountsAndRelations, 'id' | 'type'>[],
    projectId: ProjectId,
    edgeTypes: readonly RelationshipType[] | undefined,
  ): void {
    if (!edgeTypes || edgeTypes.length === 0) {
      return;
    }

    for (const task of tasks) {
      const typeKey = this.resolveTaskType(task.type);
      const graphCapability = this.workItemTypeRegistry.getGraphCapability(
        typeKey,
        projectId,
      );
      if (!graphCapability) {
        continue;
      }

      const allowed = new Set<string>(
        graphCapability.readableRelationships.map(
          (relationship) => relationship.edgeType,
        ),
      );
      const disallowed = edgeTypes.filter((edgeType) => !allowed.has(edgeType));
      if (disallowed.length > 0) {
        throw new BadRequestException(
          `Requested edgeTypes are not readable for graph-capable work-item type ${typeKey}: ${[
            ...new Set(disallowed),
          ].join(', ')}`,
        );
      }
    }
  }

  private getDefaultReadableEdgeTypesForTask(
    task: Pick<TaskWithCountsAndRelations, 'type'>,
    projectId: ProjectId,
  ): readonly RelationshipType[] {
    const typeKey = this.resolveTaskType(task.type);
    const graphCapability = this.workItemTypeRegistry.getGraphCapability(
      typeKey,
      projectId,
    );
    return graphCapability
      ? (graphCapability.readableRelationships.map(
          (relationship) => relationship.edgeType,
        ) as RelationshipType[])
      : AGENT_EDGE_LABELS;
  }

  private resolveReadableEdgeTypesByTaskId(
    tasks: readonly Pick<TaskWithCountsAndRelations, 'id' | 'type'>[],
    projectId: ProjectId,
    requestedEdgeTypes: readonly RelationshipType[] | undefined,
  ): Map<string, Set<RelationshipType>> {
    const map = new Map<string, Set<RelationshipType>>();
    for (const task of tasks) {
      const readableTypes =
        requestedEdgeTypes && requestedEdgeTypes.length > 0
          ? requestedEdgeTypes
          : this.getDefaultReadableEdgeTypesForTask(task, projectId);
      map.set(task.id, new Set(readableTypes));
    }
    return map;
  }

  private resolveIncidentEdgeTypesToLoad(
    readableEdgeTypesByTaskId: Map<string, Set<RelationshipType>>,
  ): RelationshipType[] {
    const edgeTypes = new Set<RelationshipType>();
    for (const readableTypes of readableEdgeTypesByTaskId.values()) {
      for (const edgeType of readableTypes) {
        edgeTypes.add(edgeType);
      }
    }
    return [...edgeTypes];
  }

  private filterEdgesMapByReadableTypes(
    edgesMap: Map<string, AgentEdge[]>,
    readableEdgeTypesByTaskId: Map<string, Set<RelationshipType>>,
  ): Map<string, AgentEdge[]> {
    const filtered = new Map<string, AgentEdge[]>();
    for (const [taskId, edges] of edgesMap.entries()) {
      const readableTypes = readableEdgeTypesByTaskId.get(taskId);
      if (!readableTypes) {
        continue;
      }
      const readableEdges = edges.filter((edge) =>
        readableTypes.has(edge.type as RelationshipType),
      );
      if (readableEdges.length > 0) {
        filtered.set(taskId, readableEdges);
      }
    }
    return filtered;
  }

  private async buildGraphGatedTaskEdgesMap(
    organizationId: OrganizationId,
    projectId: ProjectId,
    tasks: readonly Pick<TaskWithCountsAndRelations, 'id' | 'type'>[],
    userToken: string | null,
    edgeTypes: readonly RelationshipType[] | undefined,
  ): Promise<Map<string, AgentEdge[]>> {
    this.assertRequestedGraphEdgeTypesAllowed(tasks, projectId, edgeTypes);
    const readableEdgeTypesByTaskId = this.resolveReadableEdgeTypesByTaskId(
      tasks,
      projectId,
      edgeTypes,
    );
    const incidentEdgeTypesToLoad = this.resolveIncidentEdgeTypesToLoad(
      readableEdgeTypesByTaskId,
    );
    if (incidentEdgeTypesToLoad.length === 0) {
      return new Map();
    }
    const edgesMap = await this.buildTaskEdgesMap(
      organizationId,
      projectId,
      tasks.map((task) => task.id),
      userToken,
      incidentEdgeTypesToLoad,
    );
    return this.filterEdgesMapByReadableTypes(
      edgesMap,
      readableEdgeTypesByTaskId,
    );
  }

  /**
   * Loads each Goal's resolved TRACKS targets once (grouped identity read plus
   * one batched task read). Both the snapshot projection and the compact
   * summary are derived from these rows, so requesting both costs one graph
   * call. The graph request shape is governed by the grouped identity-read
   * contract and must not change here.
   */
  private async loadTrackedTaskRowsByGoal(
    organizationId: OrganizationId,
    projectId: ProjectId,
    goalTaskIds: string[],
    userToken: string | null,
    projections: TrackedGoalProjections = DEFAULT_TRACKED_GOAL_PROJECTIONS,
  ): Promise<Map<string, TrackedTaskRow[]>> {
    this.logger.debug('[loadTrackedTaskRowsByGoal] loading tracked targets', {
      organizationId,
      projectId,
      goalCount: goalTaskIds.length,
      hasToken: !!userToken,
      includeTrackedEntities: projections.includeTrackedEntities,
      includeTrackedWorkSummary: projections.includeTrackedWorkSummary,
    });

    if (goalTaskIds.length === 0 || !userToken) {
      return new Map();
    }

    const startedAt = Date.now();
    const request: SearchRequest = {
      seedEntityIds: goalTaskIds,
      projection: 'IDENTITIES_BY_SEED',
      traversal: {
        direction: 'OUTGOING',
        depth: 1,
        relationshipTypes: ['TRACKS'],
      },
      includeSeedEntities: false,
    };

    const response = await this.graphsClient.searchGraph(
      organizationId,
      projectId,
      request,
      userToken,
    );
    const graphMs = Date.now() - startedAt;

    const goalIdSet = new Set(goalTaskIds);
    const targetsByGoal = new Map<string, string[]>();
    const taskTargetIds = new Set<string>();

    if (!response.identitiesBySeed) {
      throw new Error(
        'Graph identity projection response is missing identitiesBySeed',
      );
    }
    for (const seedResult of response.identitiesBySeed) {
      if (!goalIdSet.has(seedResult.seedNodeId)) continue;
      const targets = seedResult.targets
        .filter((target) => target.entityType === 'TASK')
        .map((target) => target.entityId);
      targetsByGoal.set(seedResult.seedNodeId, targets);
      for (const targetId of targets) {
        taskTargetIds.add(targetId);
      }
    }

    const tasks: TrackedTaskRow[] = await this.prisma.db.task.findMany({
      where: {
        id: { in: Array.from(taskTargetIds) },
        organizationId,
        archivedAt: null,
      },
      select: {
        id: true,
        name: true,
        type: true,
        projectId: true,
        status: true,
        dueDate: true,
      },
    });

    const taskById = new Map(tasks.map((t) => [t.id, t]));
    const map = new Map<string, TrackedTaskRow[]>();
    for (const [goalId, targetIds] of targetsByGoal.entries()) {
      const rows: TrackedTaskRow[] = [];
      for (const targetId of targetIds) {
        const taskRow = taskById.get(targetId);
        if (taskRow) rows.push(taskRow);
      }
      map.set(goalId, rows);
    }

    this.logger.debug('[loadTrackedTaskRowsByGoal] loaded tracked targets', {
      organizationId,
      projectId,
      goalCount: goalTaskIds.length,
      goalCoverage: map.size,
      targetCount: taskTargetIds.size,
      resolvedTargetCount: tasks.length,
      graphMs,
      totalMs: Date.now() - startedAt,
      includeTrackedEntities: projections.includeTrackedEntities,
      includeTrackedWorkSummary: projections.includeTrackedWorkSummary,
    });

    return map;
  }

  /**
   * The row's status in its type's effective definition. A removed status is
   * simply absent; a type that cannot be resolved is logged, because every
   * status meaning for that row is then unknown.
   */
  private findStatusDefinition(row: {
    type: string;
    projectId: string;
    status: string;
  }) {
    const rules = this.workItemTypeRegistry.getRulesForProject(
      row.type,
      row.projectId,
    );
    if (!rules) {
      this.logger.warn('Work item type not resolved for status meaning', {
        typeKey: row.type,
        projectId: row.projectId,
      });
    }

    return rules?.statuses.find((status) => status.name === row.status);
  }

  private toTrackedSnapshots(rows: TrackedTaskRow[]): TrackedEntitySnapshot[] {
    return rows.map((row) => {
      const status = this.findStatusDefinition(row);

      return {
        targetEntityId: row.id,
        targetEntityType: 'TASK',
        title: row.name,
        status: row.status,
        statusMeaning: status?.meaning,
        dueDate: row.dueDate ? row.dueDate.toISOString() : null,
      };
    });
  }

  /**
   * Counts only resolved, non-archived targets. Past-due and undated counts
   * cover open targets (neither completed nor cancelled); undated open targets
   * are left for the caller to resolve against the Goal's own due date, which
   * mirrors the snapshot-based derived goal-status rule.
   */
  private toTrackedWorkSummary(
    rows: TrackedTaskRow[],
    now: Date = new Date(),
  ): GoalTrackedWorkSummary {
    const summary: GoalTrackedWorkSummary = {
      totalCount: rows.length,
      completedCount: 0,
      cancelledCount: 0,
      pastDueCount: 0,
      openUndatedCount: 0,
    };
    const nowMs = now.getTime();
    for (const row of rows) {
      const status = this.findStatusDefinition(row);
      if (status?.meaning.kind === 'COMPLETED') {
        summary.completedCount += 1;
        continue;
      }
      if (status?.meaning.kind === 'CANCELLED') {
        summary.cancelledCount += 1;
        continue;
      }
      if (!row.dueDate) {
        summary.openUndatedCount += 1;
      } else if (row.dueDate.getTime() < nowMs) {
        summary.pastDueCount += 1;
      }
    }
    return summary;
  }

  private toTrackedGoalFields(
    task: TaskEntity,
    trackedRowsByGoal: Map<string, TrackedTaskRow[]> | undefined,
    projections: TrackedGoalProjections,
    now: Date,
  ): {
    trackedEntities?: TrackedEntitySnapshot[];
    trackedWorkSummary?: GoalTrackedWorkSummary;
  } {
    if (task.type !== WORK_ITEM_TYPE_KEYS.Goal) return {};
    const rows = trackedRowsByGoal?.get(task.id) ?? [];
    return {
      trackedEntities: projections.includeTrackedEntities
        ? this.toTrackedSnapshots(rows)
        : undefined,
      // Without a loaded map (no token) a zero summary would be fabricated
      // data, so the summary is omitted instead.
      trackedWorkSummary:
        projections.includeTrackedWorkSummary && trackedRowsByGoal
          ? this.toTrackedWorkSummary(rows, now)
          : undefined,
    };
  }

  private async buildAgentSessionCountsMap(
    organizationId: OrganizationId,
    taskIds: string[],
  ): Promise<Map<string, AgentSessionCounts>> {
    if (taskIds.length === 0) {
      return new Map();
    }

    const grouped = await this.prisma.db.agentSession.groupBy({
      by: ['entityId', 'type'],
      where: {
        organizationId,
        entityType: 'TASK',
        entityId: { in: taskIds },
      },
      _count: { _all: true },
    });

    const map = new Map<string, AgentSessionCounts>();

    for (const row of grouped) {
      if (!row.entityId) continue;

      let counts = map.get(row.entityId);
      if (!counts) {
        counts = { codingSessionCount: 0, agentSessionCount: 0 };
        map.set(row.entityId, counts);
      }

      if (row.type === AgentSessionType.CODING) {
        counts.codingSessionCount += row._count._all;
      } else {
        counts.agentSessionCount += row._count._all;
      }
    }

    return map;
  }

  private async resolveFeatureSubtreeIds(
    projectId: ProjectId,
    rootFeatureId: string,
  ): Promise<string[]> {
    const rows = await this.prisma.db.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE feature_subtree AS (
        SELECT id
        FROM   tasks
        WHERE  id = ${rootFeatureId}
          AND  project_id = ${projectId}
          AND  type = 'FEATURE'
          AND  archived_at IS NULL
        UNION ALL
        SELECT t.id
        FROM   tasks t
        JOIN   feature_subtree fs ON t.parent_task_id = fs.id
        WHERE  t.project_id = ${projectId}
          AND  t.type = 'FEATURE'
          AND  t.archived_at IS NULL
      )
      SELECT id FROM feature_subtree
    `;

    const subtreeIds = rows.map((r) => r.id);

    this.logger.debug('[resolveFeatureSubtreeIds] resolved feature subtree', {
      projectId,
      rootFeatureId,
      subtreeSize: subtreeIds.length,
    });

    return subtreeIds;
  }

  private buildTaskInclude(
    organizationId: OrganizationId,
    options: {
      includeDesignDocCounts?: boolean;
      includeInitiative?: boolean;
      includeServiceRelations?: boolean;
    },
  ): Prisma.TaskInclude | undefined {
    const include: Prisma.TaskInclude = {};
    const countSelect: Prisma.TaskCountOutputTypeSelect = {};

    if (Object.keys(countSelect).length > 0) {
      include._count = {
        select: countSelect,
      };
    }

    if (options.includeInitiative) {
      include.initiative = {
        select: {
          originatingProjectId: true,
        },
      };
    }

    if (options.includeServiceRelations) {
      include.serviceRelations = {
        select: {
          id: true,
          serviceId: true,
          taskId: true,
          relationType: true,
          createdAt: true,
        },
      };
    }

    return Object.keys(include).length > 0 ? include : undefined;
  }

  private async hydrateTaskSections(
    sections: TaskSectionRecord[],
    _prismaClient: PrismaService['db'] | Prisma.TransactionClient = this.prisma
      .db,
  ): Promise<TaskSectionRecord[]> {
    return sections;
  }

  private async loadTaskSectionsMap(
    taskIds: string[],
    includeSectionKeys?: string[],
  ): Promise<Map<string, MaterializedWorkItemSection[]>> {
    if (taskIds.length === 0) {
      return new Map();
    }

    const rawSections = (await this.prisma.db.taskSection.findMany({
      where: {
        taskId: { in: taskIds },
        ...(includeSectionKeys && includeSectionKeys.length > 0
          ? { key: { in: includeSectionKeys } }
          : {}),
      },
      orderBy: { order: 'asc' },
      select: {
        id: true,
        taskId: true,
        key: true,
        order: true,
        materializedMarkdown: true,
      },
    })) as TaskSectionRecord[];

    const hydrated = await this.hydrateTaskSections(rawSections);
    const provenanceByTaskAndSection =
      await this.loadMaterializedSectionProvenance(taskIds);
    const sectionsByTaskId = new Map<string, MaterializedWorkItemSection[]>();

    for (const section of hydrated) {
      const list = sectionsByTaskId.get(section.taskId) ?? [];
      list.push({
        id: section.id,
        key: section.key,
        order: section.order,
        materializedMarkdown: section.materializedMarkdown ?? '',
        contentRevision: workItemSectionContentRevision(
          section.materializedMarkdown,
        ),
        materializedProposalId:
          provenanceByTaskAndSection.get(section.taskId)?.get(section.key) ??
          '',
      });
      sectionsByTaskId.set(section.taskId, list);
    }

    for (const taskId of taskIds) {
      const sections = sectionsByTaskId.get(taskId) ?? [];
      if (sections.length === 0) {
        if (!includeSectionKeys || includeSectionKeys.length === 0) {
          throw new BadRequestException(
            `Task ${taskId} is missing required sections.`,
          );
        }
        sectionsByTaskId.set(taskId, []);
        continue;
      }
      sections.sort((a, b) => a.order - b.order);
      sectionsByTaskId.set(taskId, sections);
    }

    return sectionsByTaskId;
  }

  private async loadMaterializedSectionProvenance(
    taskIds: string[],
  ): Promise<Map<string, Map<string, string>>> {
    const proposals = await this.prisma.db.proposal.findMany({
      where: {
        targetEntityType: 'TASK',
        targetEntityId: { in: taskIds },
        status: 'APPROVED',
      },
      orderBy: { updatedAt: 'asc' },
      select: {
        id: true,
        targetEntityId: true,
        updatedAt: true,
        updates: true,
        groupMembership: { select: { executionState: true, appliedAt: true } },
        workItemChangeSetMaterialization: {
          select: { status: true, publishedAt: true, operationSet: true },
        },
      },
    });
    const result = new Map<string, Map<string, string>>();
    const materializedContext = new Map<string, Map<string, string>>();
    const materializedProposals = proposals
      .filter((proposal) => {
        const membership = proposal.groupMembership;
        const materialization = proposal.workItemChangeSetMaterialization;
        return (
          (!membership || membership.executionState === 'APPLIED') &&
          (!materialization || materialization.status === 'PUBLISHED')
        );
      })
      .sort((left, right) => {
        const leftMaterializedAt =
          left.workItemChangeSetMaterialization?.publishedAt ??
          left.groupMembership?.appliedAt ??
          left.updatedAt;
        const rightMaterializedAt =
          right.workItemChangeSetMaterialization?.publishedAt ??
          right.groupMembership?.appliedAt ??
          right.updatedAt;
        const chronological =
          leftMaterializedAt.getTime() - rightMaterializedAt.getTime();
        return chronological || left.id.localeCompare(right.id);
      });
    for (const proposal of materializedProposals) {
      const materialization = proposal.workItemChangeSetMaterialization;
      const changes = this.changedStructuredMockupSections(
        materialization?.operationSet ?? proposal.updates,
        proposal.targetEntityId,
      );
      if (changes.length === 0) continue;
      const taskMap = result.get(proposal.targetEntityId) ?? new Map();
      const contextMap =
        materializedContext.get(proposal.targetEntityId) ?? new Map();
      for (const change of changes) {
        if (contextMap.get(change.key) === change.context) continue;
        contextMap.set(change.key, change.context);
        taskMap.set(change.key, proposal.id);
      }
      materializedContext.set(proposal.targetEntityId, contextMap);
      result.set(proposal.targetEntityId, taskMap);
    }
    return result;
  }

  private changedStructuredMockupSections(
    value: unknown,
    taskId: string,
  ): Array<{ key: string; context: string }> {
    if (!value || typeof value !== 'object') return [];
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.sections)) {
      return record.sections.flatMap((section) => {
        if (!section || typeof section !== 'object') return [];
        const candidate = section as Record<string, unknown>;
        return this.visualMockupContext(candidate.key, candidate.content);
      });
    }
    if (!Array.isArray(record.operations)) return [];
    const root =
      record.root &&
      typeof record.root === 'object' &&
      !Array.isArray(record.root)
        ? (record.root as Record<string, unknown>)
        : null;
    return record.operations.flatMap((operation) => {
      if (!operation || typeof operation !== 'object') return [];
      const candidate = operation as Record<string, unknown>;
      if (candidate.op !== 'section.replace') return [];
      const ref = candidate.ref;
      if (!ref || typeof ref !== 'object') return [];
      const identity = ref as Record<string, unknown>;
      let targetsMaterializedRoot =
        identity.refType === 'existing' && identity.id === taskId;
      if (root?.refType === 'temporary') {
        targetsMaterializedRoot =
          typeof root.tempId === 'string' &&
          identity.refType === 'temporary' &&
          identity.tempId === root.tempId;
      } else if (root?.refType === 'existing') {
        targetsMaterializedRoot =
          root.id === taskId &&
          identity.refType === 'existing' &&
          identity.id === taskId;
      }
      return targetsMaterializedRoot
        ? this.visualMockupContext(candidate.key, candidate.content)
        : [];
    });
  }

  private visualMockupContext(
    key: unknown,
    content: unknown,
  ): Array<{ key: string; context: string }> {
    const structured = this.structuredMockupContext(key, content);
    return structured.length > 0
      ? structured
      : this.htmlCssMockupContext(key, content);
  }

  private htmlCssMockupContext(
    key: unknown,
    content: unknown,
  ): Array<{ key: string; context: string }> {
    if (typeof key !== 'string') return [];
    let decoded = content;
    if (typeof content === 'string') {
      try {
        decoded = JSON.parse(content) as unknown;
      } catch {
        return [];
      }
    }
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      return [];
    }
    const document = decoded as Record<string, unknown>;
    if (typeof document.html !== 'string' || typeof document.css !== 'string') {
      return [];
    }
    return [
      {
        key,
        context: JSON.stringify({
          html: document.html,
          css: document.css,
          sizeKey: document.sizeKey ?? null,
        }),
      },
    ];
  }

  private structuredMockupContext(
    key: unknown,
    content: unknown,
  ): Array<{ key: string; context: string }> {
    if (typeof key !== 'string') return [];
    let decoded = content;
    if (typeof content === 'string') {
      try {
        decoded = JSON.parse(content) as unknown;
      } catch {
        return [];
      }
    }
    if (!decoded || typeof decoded !== 'object') return [];
    const document = decoded as Record<string, unknown>;
    if (
      document.schemaVersion !== 'work-item-structured-mockup.v3' &&
      document.schemaVersion !== 'work-item-structured-mockup.v4' &&
      document.schemaVersion !== 'work-item-structured-mockup.v5'
    )
      return [];
    return [
      {
        key,
        context: JSON.stringify({
          content: document.content,
          sizeKey: document.sizeKey ?? null,
        }),
      },
    ];
  }

  /**
   * Resolve the section map for a set of tasks about to be returned to a
   * caller. Three modes, selected by `includeSectionKeys`:
   *   - the {@link ALL_DECLARED_SECTIONS} sentinel → each task surfaces its full
   *     declared section set, resolved per its OWN type + project. The default
   *     for single-item and full reads; this is what lets custom, per-project
   *     section keys round-trip.
   *   - a non-empty literal key list → restrict to exactly those keys (e.g. a
   *     list view asking for `description` only). Named custom keys still
   *     resolve, since the filter is on the keys the caller supplied.
   *   - undefined / empty → no sections loaded.
   */
  private async resolveTaskSectionsMap(
    tasks: TaskWithCountsAndRelations[],
    includeSectionKeys: string[] | undefined,
  ): Promise<Map<string, MaterializedWorkItemSection[]>> {
    if (includeSectionKeys === ALL_DECLARED_SECTIONS) {
      return this.loadDeclaredTaskSectionsMap(tasks);
    }
    if (includeSectionKeys && includeSectionKeys.length > 0) {
      return this.loadTaskSectionsMap(
        tasks.map((task) => task.id),
        includeSectionKeys,
      );
    }
    return new Map<string, MaterializedWorkItemSection[]>();
  }

  /**
   * Load each task's declared sections, resolved per the task's OWN type +
   * project via the work-item type registry rather than a hardcoded built-in
   * key set. Custom, per-project section keys round-trip; a key the type no
   * longer declares is excluded. Mirrors the per-type resolution already used
   * by {@link loadTaskEventContentSnapshot}.
   */
  private async loadDeclaredTaskSectionsMap(
    tasks: TaskWithCountsAndRelations[],
  ): Promise<Map<string, MaterializedWorkItemSection[]>> {
    if (tasks.length === 0) {
      return new Map();
    }

    const declaredByTaskId = new Map<string, Set<string>>();
    const unionKeys = new Set<string>();
    for (const task of tasks) {
      const declared = this.getSectionFieldsForTaskType(
        this.resolveTaskType(task.type),
        task.projectId,
      );
      declaredByTaskId.set(task.id, new Set(declared));
      for (const key of declared) {
        unionKeys.add(key);
      }
    }

    // No type in this batch declares any section — nothing to load.
    if (unionKeys.size === 0) {
      return new Map(tasks.map((task) => [task.id, []]));
    }

    // One query over the union of declared keys, then constrain each task to
    // the keys ITS OWN type declares (the union may carry another task type's
    // keys). Per-task rows already arrive ordered by the declared sequence.
    const loaded = await this.loadTaskSectionsMap(
      tasks.map((task) => task.id),
      Array.from(unionKeys),
    );

    const result = new Map<string, MaterializedWorkItemSection[]>();
    for (const task of tasks) {
      const declared = declaredByTaskId.get(task.id) ?? new Set<string>();
      result.set(
        task.id,
        (loaded.get(task.id) ?? []).filter((section) =>
          declared.has(section.key),
        ),
      );
    }
    return result;
  }

  private async mapTasksWithChildCounts(
    tasks: TaskWithCountsAndRelations[],
    organizationId: OrganizationId,
    initiativeId: InitiativeId | null | undefined,
    designDocCountsMap?: Map<string, number>,
    agentSessionCountsMap?: Map<string, AgentSessionCounts>,
    includeSectionKeys?: string[],
    edgesMap?: Map<string, AgentEdge[]>,
    trackedRowsByGoal?: Map<string, TrackedTaskRow[]>,
    trackedProjections: TrackedGoalProjections = DEFAULT_TRACKED_GOAL_PROJECTIONS,
  ): Promise<TaskResponseDto[]> {
    if (!tasks.length) {
      return [];
    }

    const countsMap = await this.buildChildCountsMap(
      organizationId,
      initiativeId,
      tasks,
    );
    const sectionsByTaskId = await this.resolveTaskSectionsMap(
      tasks,
      includeSectionKeys,
    );

    const now = new Date();
    const responses = tasks.map((task) => {
      const tracked = this.toTrackedGoalFields(
        task,
        trackedRowsByGoal,
        trackedProjections,
        now,
      );
      return this.toTaskResponse(
        task,
        countsMap.get(task.id) ?? this.createEmptyChildCounts(),
        designDocCountsMap?.get(task.id),
        agentSessionCountsMap?.get(task.id),
        sectionsByTaskId.get(task.id),
        this.mapServiceTaskRelations(task),
        edgesMap ? (edgesMap.get(task.id) ?? []) : undefined,
        tracked.trackedEntities,
        tracked.trackedWorkSummary,
      );
    });
    return responses;
  }

  private async loadActiveParentTask(
    organizationId: OrganizationId,
    parentTaskId: TaskId,
    db: { task: { findFirst: (...args: any[]) => any } } = this.prisma.db,
    projectId?: ProjectId,
  ): Promise<{ id: string; type: string }> {
    const parentTask = await db.task.findFirst({
      where: {
        id: parentTaskId,
        organizationId,
        archivedAt: null,
        ...(projectId
          ? { projectId, status: { not: WorkStatus.Archived } }
          : {}),
      },
      select: { id: true, type: true },
    });

    if (!parentTask) {
      throw new NotFoundException(
        `Parent task with ID ${parentTaskId} not found in this organization.`,
      );
    }

    return parentTask;
  }

  private validateParentTaskPlacement(
    parentTask: { type: string },
    movingTaskType: WorkItemTypeKey,
    projectId: ProjectId,
  ): void {
    this.workItemParentageValidator.assertValid({
      childType: movingTaskType,
      parentEntityType: EntityType.Task,
      parentType: parentTask.type,
      projectId,
    });
  }

  private async validateParentTaskOwnership(
    organizationId: OrganizationId,
    parentTaskId: TaskId,
    movingTaskType: WorkItemTypeKey,
    projectId: ProjectId,
    db: { task: { findFirst: (...args: any[]) => any } } = this.prisma.db,
  ): Promise<void> {
    const parentTask = await this.loadActiveParentTask(
      organizationId,
      parentTaskId,
      db,
    );
    this.validateParentTaskPlacement(parentTask, movingTaskType, projectId);
  }

  private async mapMixedInitiativeTasksWithChildCounts(
    tasks: TaskWithCountsAndRelations[],
    organizationId: OrganizationId,
    designDocCountsMap?: Map<string, number>,
    agentSessionCountsMap?: Map<string, AgentSessionCounts>,
    includeSectionKeys?: string[],
    edgesMap?: Map<string, AgentEdge[]>,
    trackedRowsByGoal?: Map<string, TrackedTaskRow[]>,
    trackedProjections: TrackedGoalProjections = DEFAULT_TRACKED_GOAL_PROJECTIONS,
  ): Promise<TaskResponseDto[]> {
    if (!tasks.length) {
      return [];
    }

    const grouped = new Map<string | null, TaskEntity[]>();
    for (const task of tasks) {
      const group = grouped.get(task.initiativeId) ?? [];
      group.push(task);
      grouped.set(task.initiativeId, group);
    }

    const initiativeCounts = new Map<string | null, Map<string, ChildCounts>>();

    await Promise.all(
      Array.from(grouped.entries()).map(async ([initiativeId, groupTasks]) => {
        const counts = await this.buildChildCountsMap(
          organizationId,
          initiativeId as InitiativeId | null,
          groupTasks,
        );
        initiativeCounts.set(initiativeId, counts);
      }),
    );

    const sectionsByTaskId = await this.resolveTaskSectionsMap(
      tasks,
      includeSectionKeys,
    );

    const now = new Date();
    return tasks.map((task) => {
      const counts =
        initiativeCounts.get(task.initiativeId)?.get(task.id) ??
        this.createEmptyChildCounts();
      const tracked = this.toTrackedGoalFields(
        task,
        trackedRowsByGoal,
        trackedProjections,
        now,
      );
      return this.toTaskResponse(
        task,
        counts,
        designDocCountsMap?.get(task.id),
        agentSessionCountsMap?.get(task.id),
        sectionsByTaskId.get(task.id),
        this.mapServiceTaskRelations(task),
        edgesMap ? (edgesMap.get(task.id) ?? []) : undefined,
        tracked.trackedEntities,
        tracked.trackedWorkSummary,
      );
    });
  }

  @WithEventContext('TaskService')
  async create(
    organizationId: OrganizationId,
    initiativeId: InitiativeId | undefined,
    createTaskDto: CreateTaskDto,
    projectId: ProjectId,
  ): Promise<TaskResponseDto> {
    // Set up event context with business data
    const contextManager = EventContextManager.getInstance();
    const currentContext = contextManager.getCurrentContext();

    if (currentContext) {
      currentContext.organizationId = organizationId;
      currentContext.metadata = {
        ...currentContext.metadata,
        initiativeId,
      };
    }

    // Create task and publish event in transaction
    const task = await this.prisma.$transaction(async (tx) => {
      return this.createInTransaction(
        tx,
        organizationId,
        initiativeId ?? null,
        createTaskDto,
        projectId,
      );
    });

    // FEATURE tasks have no initiative — skip artifact storage and return directly
    if (!initiativeId) {
      const [response] = await this.mapTasksWithChildCounts(
        [task],
        organizationId,
        null,
        undefined,
        undefined,
        ALL_DECLARED_SECTIONS,
      );
      if (!response) {
        throw new NotFoundException(`Task with ID ${task.id} not found.`);
      }
      return response;
    }

    // Derive values needed for post-transaction work without re-querying
    const taskType = this.resolveTaskType(createTaskDto.type);
    const sectionValues = this.buildTaskSectionContentMap(
      projectId,
      createTaskDto.sections,
      taskType,
    );

    // Store original task data for change detection — only when there's
    // meaningful content to use as a baseline for diffing user edits.
    const hasDescription = Boolean(sectionValues.description?.trim());
    if (hasDescription) {
      try {
        const originalData: TaskOriginalData = {
          type: ArtifactType.TaskOriginal,
          taskType: toTaskOriginalArtifactTaskType(taskType),
          name: task.name,
          description: sectionValues.description ?? '',
          acceptanceCriteria: this.workItemTypeRegistry.isSectionAllowed(
            taskType,
            TaskSectionKey.AcceptanceCriteria,
            projectId,
          )
            ? (sectionValues.acceptanceCriteria ?? '')
            : undefined,
          priority: this.normalizeOriginalPriority(createTaskDto.priority),
          estimatedEffort: undefined,
          tags: [] as string[],
          reasoning: undefined,
        };

        await this.taskArtifactService.storeOriginalGeneration(
          [originalData],
          [{ id: task.id as TaskId }],
          organizationId,
          projectId,
          {
            sourceId: task.id,
            generationModel: 'manual-creation',
            generationPrompt: 'user-created-task',
            influences: [],
          },
        );

        this.logger.debug(
          '[create] Stored TASK_ORIGINAL artifact for manually created task',
          {
            taskId: task.id,
            organizationId,
            initiativeId,
          },
        );
      } catch (error) {
        this.logger.error('[create] Failed to store TASK_ORIGINAL artifact', {
          error: error instanceof Error ? error.message : error,
          taskId: task.id,
          organizationId,
          initiativeId,
        });
      }
    }

    const [response] = await this.mapTasksWithChildCounts(
      [task],
      organizationId,
      initiativeId,
      undefined,
      undefined,
      ALL_DECLARED_SECTIONS,
    );
    if (!response) {
      throw new NotFoundException(`Task with ID ${task.id} not found.`);
    }
    return response;
  }

  /**
   * Core task-creation logic that runs inside an existing Prisma transaction.
   *
   * Performs the same validation and entity creation as {@link create} but
   * within the caller's transaction.  Use this when task creation must be
   * atomic with other operations (e.g. proposal approval).
   */
  async createInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: OrganizationId,
    initiativeId: InitiativeId | null,
    createTaskDto: CreateTaskDto,
    explicitProjectId?: ProjectId,
    explicitTaskId?: TaskId,
    materializationId?: string,
  ): Promise<TaskEntity> {
    let projectId: ProjectId | null = explicitProjectId ?? null;

    if (initiativeId) {
      const initiative = await tx.initiative.findFirst({
        where: { id: initiativeId, organizationId },
        select: { id: true, originatingProjectId: true },
      });

      if (!initiative) {
        throw new NotFoundException(
          `Initiative with ID ${initiativeId} not found in this organization.`,
        );
      }

      if (!initiative.originatingProjectId) {
        throw new BadRequestException(
          `Initiative ${initiativeId} is missing originating project data.`,
        );
      }

      if (
        explicitProjectId &&
        initiative.originatingProjectId !== explicitProjectId
      ) {
        throw new BadRequestException(
          `Initiative ${initiativeId} belongs to project ${initiative.originatingProjectId}, not ${explicitProjectId}.`,
        );
      }

      projectId = initiative.originatingProjectId as ProjectId;
    }

    const parentTaskId = (createTaskDto.parentTaskId ?? null) as TaskId | null;

    const taskType = this.resolveTaskType(createTaskDto.type);

    // Fetch the parent (if any) so it can supply the project scope when no
    // explicit/initiative project was given — every per-type rule check below
    // resolves the type's rules in the task's project, so projectId must be
    // settled before any of them run. Its existence is validated AFTER the
    // top-level rule below, so a top-level-only type given a parentTaskId fails
    // as "must be top-level" rather than "parent not found".
    const parentTask = parentTaskId
      ? await tx.task.findFirst({
          where: {
            id: parentTaskId,
            organizationId,
            archivedAt: null,
            ...(taskType === WORK_ITEM_TYPE_KEYS.Diagram ||
            taskType === WORK_ITEM_TYPE_KEYS.DiagramElement
              ? { status: { not: WorkStatus.Archived } }
              : {}),
          },
          select: { id: true, type: true, projectId: true },
        })
      : null;
    if (!projectId && parentTask?.projectId) {
      projectId = parentTask.projectId as ProjectId;
    }
    if (!projectId) {
      throw new BadRequestException('projectId is required to create a task.');
    }
    await this.assertWorkItemWriteAllowed(
      tx,
      organizationId,
      projectId,
      [explicitTaskId, parentTaskId].filter((id): id is TaskId => !!id),
      materializationId,
    );

    // Reject an unrecognized work-item type — before deriving sections/scalars
    // — so callers get a message naming the project's valid types instead of
    // resolveTaskType's silent coercion to STANDARD or a downstream registry
    // snapshot-miss. Gated here, after projectId is settled (it can derive from
    // the parent), so the check fires in every project-resolution path: a
    // provided-but-unknown/archived custom key throws regardless of where the
    // project came from. An omitted type defaults to STANDARD and is untouched;
    // the four built-in system types are always active, so this is
    // behavior-preserving for them.
    if (createTaskDto.type != null) {
      this.workItemTypeRegistry.assertTypeActive(createTaskDto.type, projectId);
    }
    const config = validateWorkItemConfigForType(
      createTaskDto.config,
      this.workItemTypeRegistry.getAcceptedConfigKinds(taskType, projectId),
      taskType,
    );
    await this.assertWorkItemWriteAllowed(
      tx,
      organizationId,
      projectId,
      [],
      undefined,
      taskType,
    );
    if (
      this.workItemTypeRegistry.isScalarRequired(
        taskType,
        'dueDate',
        projectId,
      ) &&
      this.isMissingDueDate(createTaskDto.dueDate)
    ) {
      throw new BadRequestException('GOAL tasks require a dueDate.');
    }
    if (
      this.workItemTypeRegistry.isScalarRequired(taskType, 'tag', projectId) &&
      createTaskDto.tag === undefined
    ) {
      throw new BadRequestException(
        'FEATURE tasks require a tag (one of: product, frontend, backend, infra, design, AI).',
      );
    }
    if (
      createTaskDto.tag !== undefined &&
      this.workItemTypeRegistry.isScalarForbidden(taskType, 'tag', projectId)
    ) {
      throw new BadRequestException(
        `tag is only valid on FEATURE tasks (got ${taskType}).`,
      );
    }

    if (parentTaskId && !parentTask) {
      throw new NotFoundException(
        `Parent task with ID ${parentTaskId} not found in this organization.`,
      );
    }
    if (
      (taskType === WORK_ITEM_TYPE_KEYS.Diagram ||
        taskType === WORK_ITEM_TYPE_KEYS.DiagramElement) &&
      parentTask &&
      parentTask.projectId !== projectId
    ) {
      throw new BadRequestException(
        'Diagram parent must belong to the same project.',
      );
    }
    this.workItemParentageValidator.assertValid({
      childType: taskType,
      parentEntityType: parentTask ? EntityType.Task : null,
      parentType: parentTask?.type ?? null,
      projectId,
    });

    if (
      parentTask?.type === WORK_ITEM_TYPE_KEYS.Test &&
      parentTask.projectId === projectId
    ) {
      await assertTestSuiteCapacity(
        {
          db: tx,
          registry: this.workItemTypeRegistry,
          organizationId,
          projectId,
        },
        {
          childType: taskType,
          childStatus: createTaskDto.status,
          parentId: parentTask.id,
          field: 'parentTaskId',
          operation: 'create',
        },
      );
    }

    const createSections = withDiagramDefaults(
      taskType,
      await this.sectionsForTaskCreate(taskType, createTaskDto, {
        organizationId,
        db: tx,
      }),
    );
    await validateDiagramSections({
      db: tx,
      organizationId,
      projectId,
      type: taskType,
      sections: createSections,
      definitions: this.workItemTypeRegistry.getSectionDefinitions(
        taskType,
        projectId,
      ),
    });
    const createGroupsKey = this.graphGroupsSectionKey(taskType, projectId);
    const createdGroups = createGroupsKey
      ? createSections.find((section) => section.key === createGroupsKey)
          ?.content
      : undefined;
    if (createdGroups) {
      const parsed = parseDiagramGroupsContent(createdGroups);
      // A Diagram has no elements before it exists, so no member can resolve.
      const issues = parsed.success
        ? validateDiagramGroups(parsed.value, new Set())
        : [];
      if (!parsed.success || issues.length > 0) {
        throw new BadRequestException(
          `Invalid Diagram groups: ${parsed.success ? formatDiagramGroupsIssues(issues) : parsed.message}`,
        );
      }
    }
    const sectionValues = this.buildTaskSectionContentMap(
      projectId,
      createSections,
      taskType,
    );
    // Check the value that will be persisted, which for a repeated key is the
    // last entry.
    await this.assertMonitorNodesMatchKind(tx, {
      organizationId,
      projectId,
      monitorId: explicitTaskId,
      type: taskType,
      executionDefinitionContent:
        sectionValues[TASK_MONITOR_EXECUTION_DEFINITION_SECTION_KEY],
    });
    if (
      taskType === WORK_ITEM_TYPE_KEYS.Feature &&
      this.workItemTypeRegistry.isSectionAllowed(
        taskType,
        TaskSectionKey.Requirements,
        projectId,
      ) &&
      sectionValues.requirements === undefined
    ) {
      sectionValues.requirements = EMPTY_FEATURE_REQUIREMENTS_CONTENT;
    }
    if (
      taskType === WORK_ITEM_TYPE_KEYS.Feature &&
      sectionValues.requirements !== undefined &&
      sectionValues.requirements !== EMPTY_FEATURE_REQUIREMENTS_CONTENT
    ) {
      await this.assertFeatureRequirementSection(
        tx,
        organizationId,
        projectId,
        sectionValues.requirements,
        'sections[requirements]',
        explicitTaskId,
        parentTaskId ?? undefined,
      );
    }
    const contentSnapshot = buildTaskEventContentSnapshot({
      type: taskType,
      tag:
        taskType === WORK_ITEM_TYPE_KEYS.Feature
          ? createTaskDto.tag
          : undefined,
      description: sectionValues.description ?? '',
      acceptanceCriteria: this.workItemTypeRegistry.isSectionAllowed(
        taskType,
        TaskSectionKey.AcceptanceCriteria,
        projectId,
      )
        ? (sectionValues.acceptanceCriteria ?? '')
        : undefined,
      requirements: this.workItemTypeRegistry.isSectionAllowed(
        taskType,
        TaskSectionKey.Requirements,
        projectId,
      )
        ? (sectionValues.requirements ?? '')
        : undefined,
    });
    const sectionCreatePayload = this.buildTaskSectionCreatePayload(
      sectionValues,
      taskType,
      projectId,
    );
    contentSnapshot.sections = sectionCreatePayload;

    const createdTask = await tx.task.create({
      data: {
        ...(explicitTaskId ? { id: explicitTaskId } : {}),
        name: createTaskDto.name,
        status: this.resolveInitialStatus(
          taskType,
          createTaskDto.status,
          projectId,
        ),
        source:
          (createTaskDto.source as TaskSource | undefined) ?? TaskSource.system,
        priority: createTaskDto.priority ?? Priority.MEDIUM,
        dueDate: createTaskDto.dueDate
          ? new Date(createTaskDto.dueDate)
          : undefined,
        assigneeId: createTaskDto.assigneeId ?? undefined,
        parentTaskId,
        type: taskType,
        tag:
          taskType === WORK_ITEM_TYPE_KEYS.Feature
            ? createTaskDto.tag
            : undefined,
        config: config ?? Prisma.DbNull,
        initiativeId: initiativeId ?? undefined,
        organizationId,
        projectId,
        sections: {
          create: sectionCreatePayload,
        },
      },
    });

    this.logger.debug('[createInTransaction] task created', {
      taskId: createdTask.id,
      type: taskType,
      tag: createdTask.tag ?? null,
      organizationId,
      projectId,
    });

    if (createTaskDto.serviceId) {
      await tx.serviceTask.create({
        data: {
          serviceId: createTaskDto.serviceId,
          taskId: createdTask.id,
        },
      });
    }

    await this.publishTaskCreatedEvent(tx, {
      task: createdTask,
      content: contentSnapshot,
      organizationId,
      initiativeId,
      projectId,
    });

    await this.rollUpCanonicalPlanHierarchy(
      tx,
      createdTask.id as TaskId,
      undefined,
    );

    return createdTask;
  }

  /**
   * Create multiple tasks from draft specifications
   * Similar to InitiativeService.createFromDrafts pattern
   *
   * @param drafts - Array of task drafts from LLM
   * @param organizationId - Organization ID
   * @param initiativeId - Parent initiative ID
   * @param sourceConversationId - Optional conversation that triggered creation
   * @returns Array of created task DTOs
   */
  @WithEventContext('TaskService')
  async createFromDrafts(
    drafts: TaskDraft[],
    organizationId: OrganizationId,
    initiativeId?: InitiativeId,
    sourceConversationId?: ConversationId,
    artifactContext?: {
      projectId?: ProjectId;
      generationModel?: string;
      generationPrompt?: string;
    },
  ): Promise<TaskResponseDto[]> {
    const contextManager = EventContextManager.getInstance();
    const currentContext = contextManager.getCurrentContext();

    this.logger.log('[createFromDrafts] Creating tasks from drafts', {
      draftCount: drafts.length,
      organizationId,
      initiativeId,
      sourceConversationId,
      correlationId: currentContext?.correlationId,
    });

    // Validation
    if (!drafts || drafts.length === 0) {
      throw new BadRequestException('Task drafts array cannot be empty');
    }
    if (!organizationId) {
      throw new BadRequestException('Organization ID is required');
    }

    let projectId: ProjectId | undefined = artifactContext?.projectId;

    // If initiativeId provided, verify it exists and resolve projectId from it
    if (initiativeId) {
      const initiative = await this.prisma.db.initiative.findFirst({
        where: {
          id: initiativeId,
          organizationId,
        },
      });

      if (!initiative) {
        throw new NotFoundException(
          `Initiative ${initiativeId} not found in organization ${organizationId}. ` +
            `Ensure the initiative exists and user has access.`,
        );
      }

      if (!initiative.originatingProjectId) {
        throw new BadRequestException(
          `Initiative ${initiativeId} is missing originating project data.`,
        );
      }

      projectId = initiative.originatingProjectId as ProjectId;
    }

    if (!projectId) {
      throw new BadRequestException(
        'Project ID is required — provide an initiativeId or artifactContext.projectId.',
      );
    }

    const createdTasks: TaskEntity[] = [];
    const originalDataForArtifacts: TaskOriginalData[] = [];

    // Create each task
    for (const draft of drafts) {
      try {
        const priority = this.mapDraftPriorityToPrisma(draft.priority);
        // Reject an unrecognized work-item type before it is persisted — now
        // that resolveTaskType preserves provided keys verbatim, an
        // LLM-hallucinated type would otherwise be written as-is. Gating
        // against the resolved project scope yields the same named-types error
        // as the create/re-parent paths instead of the registry snapshot-miss
        // throw that would surface downstream at getSections.
        if (draft.taskType != null) {
          this.workItemTypeRegistry.assertTypeActive(draft.taskType, projectId);
        }
        const taskType = this.resolveTaskType(draft.taskType);

        const task = await this.prisma.db.$transaction(async (tx) => {
          await this.assertWorkItemWriteAllowed(
            tx as unknown as Prisma.TransactionClient,
            organizationId,
            projectId,
            draft.parentTaskId ? [draft.parentTaskId] : [],
          );
          await this.assertWorkItemWriteAllowed(
            tx as unknown as Prisma.TransactionClient,
            organizationId,
            projectId,
            [],
            undefined,
            taskType,
          );
          if (draft.parentTaskId) {
            await assertTestSuiteCapacity(
              {
                db: tx,
                registry: this.workItemTypeRegistry,
                organizationId,
                projectId,
              },
              {
                childType: taskType,
                parentId: draft.parentTaskId,
                field: 'parentTaskId',
                operation: 'create',
              },
            );
          }
          return tx.task.create({
            data: {
              name: draft.title, // LLM 'title' maps to DB 'name'
              organizationId,
              projectId,
              initiativeId: initiativeId ?? undefined,
              status: WorkStatus.Generated, // AI generated, pending user acceptance
              source: TaskSource.system,
              priority,
              type: taskType,
              reasoning: draft.reasoning,
              parentTaskId: draft.parentTaskId,
              generationMetadata: {
                estimatedEffort: draft.estimatedEffort,
                influences: draft.influences || [],
                category: draft.category,
              },
              sourceConversationId,
              creatorId: 'system',
              sections: {
                create: this.buildTaskSectionCreatePayload(
                  {
                    description: draft.description,
                    requirements: this.workItemTypeRegistry.isSectionAllowed(
                      taskType,
                      TaskSectionKey.Requirements,
                      projectId,
                    )
                      ? EMPTY_FEATURE_REQUIREMENTS_CONTENT
                      : undefined,
                    acceptanceCriteria:
                      this.workItemTypeRegistry.isSectionAllowed(
                        taskType,
                        TaskSectionKey.AcceptanceCriteria,
                        projectId,
                      )
                        ? draft.acceptanceCriteria
                        : undefined,
                  },
                  taskType,
                  projectId,
                ),
              },
              // Optional fields: assigneeId, creatorId, dueDate can be null
            },
          });
        });

        this.logger.debug('[createFromDrafts] Created task', {
          taskId: task.id,
          name: task.name,
          status: task.status,
          priority: task.priority,
        });

        originalDataForArtifacts.push({
          type: 'TASK_ORIGINAL',
          taskType: toTaskOriginalArtifactTaskType(taskType),
          name: draft.title,
          description: draft.description ?? '',
          acceptanceCriteria: this.workItemTypeRegistry.isSectionAllowed(
            taskType,
            TaskSectionKey.AcceptanceCriteria,
            projectId,
          )
            ? (draft.acceptanceCriteria ?? '')
            : undefined,
          priority: this.normalizeOriginalPriority(draft.priority),
          estimatedEffort: this.normalizeEstimatedEffort(draft.estimatedEffort),
          tags: [] as string[],
          reasoning: draft.reasoning,
        });

        createdTasks.push(task);

        await this.publishTaskCreatedEventOutOfTransaction({
          task,
          content: buildTaskEventContentSnapshot({
            type: taskType,
            description: draft.description,
            acceptanceCriteria: this.workItemTypeRegistry.isSectionAllowed(
              taskType,
              TaskSectionKey.AcceptanceCriteria,
              projectId,
            )
              ? (draft.acceptanceCriteria ?? '')
              : undefined,
            requirements: this.workItemTypeRegistry.isSectionAllowed(
              taskType,
              TaskSectionKey.Requirements,
              projectId,
            )
              ? EMPTY_FEATURE_REQUIREMENTS_CONTENT
              : undefined,
          }),
          organizationId,
          initiativeId: initiativeId ?? null,
          projectId,
        });
      } catch (error) {
        this.logger.error('[createFromDrafts] Failed to create task', {
          error: error instanceof Error ? error.message : error,
          draft,
        });
        throw error; // Re-throw to fail entire operation
      }
    }

    // Store original artifacts for change detection
    try {
      await this.taskArtifactService.storeOriginalGeneration(
        originalDataForArtifacts,
        createdTasks.map((task) => ({ id: task.id as TaskId })),
        organizationId,
        projectId,
        {
          sourceId: sourceConversationId,
          generationModel:
            artifactContext?.generationModel ?? 'task-generation',
          generationPrompt:
            artifactContext?.generationPrompt ?? 'task-generation',
          influences: drafts.flatMap((draft) => draft.influences || []),
        },
      );

      this.logger.debug(
        '[createFromDrafts] Stored TASK_ORIGINAL artifacts for generated tasks',
        {
          taskCount: createdTasks.length,
          organizationId,
          initiativeId,
        },
      );
    } catch (error) {
      this.logger.error(
        '[createFromDrafts] Failed to store TASK_ORIGINAL artifacts',
        {
          error: error instanceof Error ? error.message : error,
          organizationId,
          initiativeId,
        },
      );
      // Do not throw - artifact creation should not block task creation
    }

    this.logger.log('[createFromDrafts] Tasks created successfully', {
      taskCount: createdTasks.length,
      organizationId,
      initiativeId,
      correlationId: currentContext?.correlationId,
    });

    return this.mapTasksWithChildCounts(
      createdTasks,
      organizationId,
      initiativeId,
      undefined,
      undefined,
      ALL_DECLARED_SECTIONS,
    );
  }

  /**
   * Map draft priority string to Prisma Priority enum
   * Defaults to MEDIUM if priority is unknown
   */
  private mapDraftPriorityToPrisma(priority?: string): Priority {
    switch (priority?.toLowerCase()) {
      case 'low':
        return Priority.LOW;
      case 'high':
        return Priority.HIGH;
      case 'medium':
      default:
        return Priority.MEDIUM;
    }
  }

  private normalizeOriginalPriority(
    priority?: string | null,
  ): TaskOriginalArtifactData.PriorityEnum {
    switch (priority?.toString().toLowerCase()) {
      case 'low':
        return TaskOriginalArtifactData.PriorityEnum.Low;
      case 'high':
        return TaskOriginalArtifactData.PriorityEnum.High;
      case 'critical':
        return TaskOriginalArtifactData.PriorityEnum.Critical;
      case 'medium':
      default:
        return TaskOriginalArtifactData.PriorityEnum.Medium;
    }
  }

  private normalizeEstimatedEffort(
    effort?: string | null,
  ): TaskOriginalArtifactData.EstimatedEffortEnum | undefined {
    switch (effort?.toString().toLowerCase()) {
      case 'small':
        return TaskOriginalArtifactData.EstimatedEffortEnum.Small;
      case 'medium':
        return TaskOriginalArtifactData.EstimatedEffortEnum.Medium;
      case 'large':
        return TaskOriginalArtifactData.EstimatedEffortEnum.Large;
      default:
        return undefined;
    }
  }

  /**
   * Whether moving a GENERATED item to `newStatus` accepts it. A Task or Bug is
   * accepted by any status that keeps the work: everything except Archived and
   * the statuses its type marks as cancelled. Other types are accepted into
   * refinement.
   */
  private acceptsGeneratedItem(
    type: string,
    newStatus: string,
    projectId: ProjectId,
  ): boolean {
    if (
      type !== WORK_ITEM_TYPE_KEYS.Standard &&
      type !== WORK_ITEM_TYPE_KEYS.Bug
    ) {
      return (
        newStatus === WorkStatus.RefiningDescription ||
        newStatus === WorkStatus.RefiningAcceptanceCriteria
      );
    }

    if (newStatus === WorkStatus.Archived) {
      return false;
    }

    const status = this.findStatusDefinition({
      type,
      projectId,
      status: newStatus,
    });
    return status?.meaning.kind !== 'CANCELLED';
  }

  /**
   * Record the original generated content when a GENERATED item is accepted.
   * Uses stored generationMetadata to build artifact.
   */
  private async createArtifactOnAcceptance(
    task: {
      id: string;
      name: string;
      type: WorkItemTypeKey;
      priority: Priority | null;
      reasoning: string | null;
      generationMetadata: unknown;
      sourceConversationId: string | null;
    },
    organizationId: OrganizationId,
    projectId: string,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    this.logger.debug(
      '[createArtifactOnAcceptance] Creating artifact for accepted task',
      {
        taskId: task.id,
        organizationId,
      },
    );

    const metadata = task.generationMetadata as {
      estimatedEffort?: string;
      influences?: Array<{
        entityType: string;
        entityId: string;
        reasoning: string;
        reasonType: string;
        confidence?: number;
      }>;
      category?: string;
    } | null;

    const sectionsByTaskId = await this.loadTaskSectionsMap([task.id]);
    const sectionContent = extractTaskSectionContent(
      sectionsByTaskId.get(task.id),
    );
    const originalData: TaskOriginalData = {
      type: ArtifactType.TaskOriginal,
      taskType: toTaskOriginalArtifactTaskType(task.type),
      name: task.name,
      description: sectionContent.description ?? '',
      acceptanceCriteria: this.workItemTypeRegistry.isSectionAllowed(
        task.type,
        TaskSectionKey.AcceptanceCriteria,
        projectId,
      )
        ? (sectionContent.acceptanceCriteria ?? '')
        : undefined,
      priority: this.normalizeOriginalPriority(task.priority),
      estimatedEffort: this.normalizeEstimatedEffort(
        metadata?.estimatedEffort || undefined,
      ),
      tags: [] as string[],
      reasoning: task.reasoning ?? undefined,
    };

    try {
      await this.taskArtifactService.storeOriginalGeneration(
        [originalData],
        [{ id: task.id as TaskId }],
        organizationId,
        undefined,
        {
          sourceId: task.sourceConversationId || undefined,
          generationModel: 'unknown',
          generationPrompt: 'task-generation',
          influences: (metadata?.influences || []).map((inf) => ({
            entityId: inf.entityId,
            entityType: (inf.entityType?.toUpperCase() ??
              'ARTIFACT') as Influence['entityType'],
            reasoning: inf.reasoning,
            reasonType: inf.reasonType,
            confidence: inf.confidence,
          })),
        },
      );

      this.logger.debug(
        '[createArtifactOnAcceptance] Artifact created successfully',
        {
          taskId: task.id,
        },
      );
    } catch (error) {
      // Log but don't fail the status transition - artifacts can be recreated
      this.logger.error(
        '[createArtifactOnAcceptance] Failed to create artifact',
        {
          error: error instanceof Error ? error.message : error,
          taskId: task.id,
        },
      );
    }
  }

  /** The display columns of the given items, for reference reads that ask. */
  async findReferenceColumns(
    organizationId: OrganizationId,
    projectId: ProjectId,
    ids: TaskId[],
  ): Promise<Map<TaskId, WorkItemReferenceColumns>> {
    const rows = await this.prisma.db.task.findMany({
      where: restrictTaskWhere({
        organizationId,
        projectId,
        id: { in: ids },
        archivedAt: null,
      }),
      select: {
        id: true,
        status: true,
        priority: true,
        tag: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return new Map(
      rows.map(({ id, createdAt, updatedAt, ...columns }) => [
        id as TaskId,
        {
          ...columns,
          createdAt: createdAt.toISOString(),
          updatedAt: updatedAt.toISOString(),
        },
      ]),
    );
  }

  async findReferences(
    organizationId: OrganizationId,
    projectId: ProjectId,
    type: string,
    page: number,
    limit: number,
    filter?: string,
    statuses?: TaskResponseDto['status'][],
    sortBy: 'name' | 'createdAt' = 'name',
    sortOrder: 'asc' | 'desc' = 'asc',
  ): Promise<PaginatedWorkItemReferenceResponseDto> {
    const normalizedFilter = filter?.trim();
    const where: Prisma.TaskWhereInput = restrictTaskWhere({
      organizationId,
      projectId,
      type,
      archivedAt: null,
      status: {
        not: WorkStatus.Archived,
        ...(statuses && statuses.length > 0 ? { in: statuses } : {}),
      },
      ...(normalizedFilter
        ? { name: { contains: normalizedFilter, mode: 'insensitive' } }
        : {}),
    });
    const skip = (page - 1) * limit;

    const [total, rows] = await Promise.all([
      this.prisma.db.task.count({ where }),
      this.prisma.db.task.findMany({
        where,
        select: {
          id: true,
          name: true,
          type: true,
          parentTaskId: true,
        },
        orderBy:
          sortBy === 'createdAt'
            ? [{ createdAt: sortOrder }, { id: 'asc' }]
            : [{ name: sortOrder }, { id: 'asc' }],
        skip,
        take: limit,
      }),
    ]);

    const totalPages = Math.ceil(total / limit);

    return {
      items: rows.map((row) => ({
        id: row.id,
        name: row.name,
        type: row.type,
        parentTaskId: row.parentTaskId,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNext: page < totalPages,
        hasPrevious: page > 1,
      },
    } satisfies PaginatedWorkItemReferenceResponseDto;
  }

  async findAll(
    organizationId: OrganizationId,
    initiativeId: InitiativeId | null | undefined,
    filters?: {
      parentTaskId?: TaskId | null;
      parentTaskIds?: TaskId[];
      includeDescendants?: boolean;
      includeTrackedEntities?: boolean;
      includeTrackedWorkSummary?: boolean;
      projectId?: ProjectId;
      includeDesignDocCounts?: boolean;
      includeAgentSessionCounts?: boolean;
      includeServiceRelations?: boolean;
      includeEdges?: boolean;
      userToken?: string | null;
      edgeTypes?: RelationshipType[];
      relatedEntityId?: string;
      includeSamePart?: boolean;
      statusMeaning?: WorkItemStatusMeaningKind;
      relatedEntityType?: AgentEdgeEndpointEntityType;
      statuses?: TaskResponseDto['status'][];
      taskIds?: TaskId[];
      includeSectionKeys?: string[];
      taskType?: string;
      taskTypes?: string[];
      page?: number;
      limit?: number;
      sortBy?:
        | 'createdAt'
        | 'updatedAt'
        | 'title'
        | 'status'
        | 'priority'
        | 'completedAt';
      sortDir?: 'asc' | 'desc';
    },
  ): Promise<TaskResponseDto[]> {
    const trackedProjections: TrackedGoalProjections = {
      includeTrackedEntities: filters?.includeTrackedEntities !== false,
      includeTrackedWorkSummary: filters?.includeTrackedWorkSummary === true,
    };
    const requestedTaskIds = filters?.taskIds
      ? this.validateUuidFilterList('taskIds', filters.taskIds, 200)
      : undefined;
    const requestedParentTaskIds = filters?.parentTaskIds
      ? this.validateUuidFilterList('parentTaskIds', filters.parentTaskIds, 200)
      : undefined;
    const page = Math.max(filters?.page ?? 1, 1);
    const defaultLimit = Math.max(50, requestedTaskIds?.length ?? 0);
    const limit = Math.min(Math.max(filters?.limit ?? defaultLimit, 1), 500);
    const skip = (page - 1) * limit;
    const relatedTaskIds = await this.resolveRelatedTaskIds(
      organizationId,
      filters?.projectId,
      filters?.relatedEntityId,
      filters?.relatedEntityType,
      filters?.edgeTypes,
      filters?.userToken,
      filters?.includeSamePart,
    );
    const candidateTaskIds = relatedTaskIds
      ? requestedTaskIds
        ? requestedTaskIds.filter((taskId) => relatedTaskIds.has(taskId))
        : [...relatedTaskIds]
      : requestedTaskIds;

    const where: Prisma.TaskWhereInput = {
      organizationId,
      archivedAt: null,
    };

    if (filters?.projectId) {
      where.projectId = filters.projectId;
    }
    if (initiativeId !== undefined) {
      where.initiativeId = initiativeId;
    }

    if (filters && 'parentTaskId' in filters) {
      const rootId = filters.parentTaskId;
      if (filters.includeDescendants && rootId != null && filters.projectId) {
        this.logger.debug(
          '[findAll] resolving feature subtree for includeDescendants',
          { organizationId, rootId, projectId: filters.projectId },
        );
        const subtreeIds = await this.resolveFeatureSubtreeIds(
          filters.projectId,
          rootId as string,
        );
        where.parentTaskId = { in: subtreeIds } as Prisma.StringNullableFilter;
      } else {
        where.parentTaskId = rootId ?? null;
      }
    }
    if (requestedParentTaskIds) {
      if ('parentTaskId' in (filters || {}) || filters?.includeDescendants) {
        throw new BadRequestException(
          'parentTaskIds is mutually exclusive with parentTaskId and includeDescendants.',
        );
      }
      where.parentTaskId = { in: requestedParentTaskIds };
    }

    if (filters?.statuses && filters.statuses.length > 0) {
      where.status = { in: filters.statuses };
    }

    if (candidateTaskIds) {
      where.id = { in: candidateTaskIds };
    }

    if (filters?.taskType) {
      where.type = filters.taskType;
    }
    if (
      filters?.taskType === WORK_ITEM_TYPE_KEYS.Test &&
      filters.parentTaskId
    ) {
      where.status = {
        ...(filters.statuses?.length ? { in: filters.statuses } : {}),
        not: WorkStatus.Archived,
      };
    }

    if (filters?.taskTypes) {
      where.type = { in: filters.taskTypes };
      where.AND = [{ status: { not: 'ARCHIVED' } }];
    }

    const taskInclude = this.buildTaskInclude(organizationId, {
      includeDesignDocCounts: filters?.includeDesignDocCounts,
      includeServiceRelations: filters?.includeServiceRelations,
    });

    const sortBy = filters?.sortBy ?? 'createdAt';
    const sortDir = filters?.sortDir ?? 'desc';
    const completionOrder = sortBy === 'completedAt';
    if (filters?.includeSamePart || filters?.statusMeaning || completionOrder) {
      where.AND = [{ status: { not: 'ARCHIVED' } }];
    }
    const selection = await this.selectTaskListPage(
      where,
      filters?.statusMeaning,
      completionOrder,
      sortDir,
      skip,
      limit,
    );
    const prismaSortBy =
      sortBy === 'title' ? 'name' : completionOrder ? 'createdAt' : sortBy;

    const findManyArgs: Prisma.TaskFindManyArgs = {
      where: selection?.where ?? restrictTaskWhere(where),
      // The id breaks ties so pages never overlap or skip rows that share a
      // sort value, such as siblings created in one transaction.
      orderBy: [{ [prismaSortBy]: sortDir }, { id: sortDir }],
      skip: selection ? 0 : skip,
      take: limit,
    };
    if (taskInclude) {
      findManyArgs.include = taskInclude;
    }

    const tasks = (await this.prisma.db.task.findMany(
      findManyArgs as any,
    )) as TaskWithCountsAndRelations[];

    const designDocCountsMap = filters?.includeDesignDocCounts
      ? await this.buildDesignDocCountsMapForTaskIds(
          organizationId,
          tasks.map((t) => t.id),
        )
      : undefined;
    const agentSessionCountsMap = filters?.includeAgentSessionCounts
      ? await this.buildAgentSessionCountsMap(
          organizationId,
          tasks.map((t) => t.id),
        )
      : undefined;
    const edgesMap =
      filters?.includeEdges && filters?.projectId
        ? await this.buildGraphGatedTaskEdgesMap(
            organizationId,
            filters.projectId,
            tasks,
            filters?.userToken ?? null,
            filters?.edgeTypes,
          )
        : undefined;
    const goalTaskIds =
      trackedProjections.includeTrackedEntities ||
      trackedProjections.includeTrackedWorkSummary
        ? tasks
            .filter((t) => t.type === WORK_ITEM_TYPE_KEYS.Goal)
            .map((t) => t.id)
        : [];
    const trackedRowsByGoal =
      goalTaskIds.length > 0 && filters?.projectId && filters?.userToken
        ? await this.loadTrackedTaskRowsByGoal(
            organizationId,
            filters.projectId,
            goalTaskIds,
            filters.userToken,
            trackedProjections,
          )
        : undefined;

    const responses = await this.mapTasksWithChildCounts(
      tasks,
      organizationId,
      initiativeId,
      designDocCountsMap,
      agentSessionCountsMap,
      filters?.includeSectionKeys,
      edgesMap,
      trackedRowsByGoal,
      trackedProjections,
    );
    return this.applyCompletionPage(responses, selection);
  }

  async findManyByIds(
    organizationId: OrganizationId,
    taskIds: TaskId[],
    includeSectionKeys?: string[],
  ): Promise<Map<TaskId, TaskResponseDto>> {
    if (taskIds.length === 0) {
      return new Map();
    }

    const tasks = (await this.prisma.db.task.findMany({
      where: restrictTaskWhere({
        id: { in: taskIds },
        organizationId,
        archivedAt: null,
      }),
    })) as TaskEntity[];

    const sectionsByTaskId =
      includeSectionKeys && includeSectionKeys.length > 0
        ? await this.loadTaskSectionsMap(taskIds, includeSectionKeys)
        : new Map<string, MaterializedWorkItemSection[]>();

    const responses = new Map<TaskId, TaskResponseDto>();
    for (const task of tasks) {
      responses.set(
        task.id as TaskId,
        this.toTaskResponse(
          task,
          undefined,
          undefined,
          undefined,
          sectionsByTaskId.get(task.id),
        ),
      );
    }

    return responses;
  }

  async findOne(
    organizationId: OrganizationId,
    taskId: TaskId,
    includeDesignDocCounts?: boolean,
    includeAgentSessionCounts?: boolean,
    includeInitiative?: false,
    includeServiceRelations?: boolean,
    includeEdges?: boolean,
    userToken?: string | null,
    edgeTypes?: RelationshipType[],
  ): Promise<TaskResponseDto | null>;
  async findOne(
    organizationId: OrganizationId,
    taskId: TaskId,
    includeDesignDocCounts: boolean,
    includeAgentSessionCounts: boolean,
    includeInitiative: true,
    includeServiceRelations?: boolean,
    includeEdges?: boolean,
    userToken?: string | null,
    edgeTypes?: RelationshipType[],
  ): Promise<TaskResponseWithInitiative | null>;
  async findOne(
    organizationId: OrganizationId,
    taskId: TaskId,
    includeDesignDocCounts = false,
    includeAgentSessionCounts = false,
    includeInitiative = false,
    includeServiceRelations = false,
    includeEdges = false,
    userToken: string | null = null,
    edgeTypes?: RelationshipType[],
  ): Promise<TaskResponseDto | TaskResponseWithInitiative | null> {
    const task = (await this.findPersistedByOrganization(
      organizationId,
      taskId,
      includeDesignDocCounts,
      includeInitiative,
      includeServiceRelations,
    )) as TaskWithCountsAndInitiative | null;

    if (!task) {
      return null;
    }

    const taskInitiative = includeInitiative
      ? {
          originatingProjectId:
            (task.initiative?.originatingProjectId as ProjectId) ?? null,
        }
      : null;
    const { initiative: _initiative, ...taskForResponse } = task;

    const trackedRowsByGoal =
      task.type === WORK_ITEM_TYPE_KEYS.Goal && userToken
        ? await this.loadTrackedTaskRowsByGoal(
            organizationId,
            taskForResponse.projectId as ProjectId,
            [taskForResponse.id],
            userToken,
          )
        : undefined;
    const edgesMap =
      includeEdges && userToken
        ? await this.buildGraphGatedTaskEdgesMap(
            organizationId,
            taskForResponse.projectId as ProjectId,
            [taskForResponse],
            userToken,
            edgeTypes,
          )
        : undefined;

    const [response] = await this.mapTasksWithChildCounts(
      [taskForResponse],
      organizationId,
      task.initiativeId as InitiativeId,
      includeDesignDocCounts
        ? await this.buildDesignDocCountsMapForTaskIds(organizationId, [
            taskForResponse.id,
          ])
        : undefined,
      includeAgentSessionCounts
        ? await this.buildAgentSessionCountsMap(organizationId, [
            taskForResponse.id,
          ])
        : undefined,
      ALL_DECLARED_SECTIONS,
      edgesMap,
      trackedRowsByGoal,
    );
    if (!response) {
      return null;
    }

    if (includeInitiative) {
      Object.defineProperty(response, 'initiative', {
        value: taskInitiative,
        enumerable: false,
      });
    }

    return response;
  }

  async findPersistedByOrganization(
    organizationId: OrganizationId,
    taskId: TaskId,
    includeDesignDocCounts = false,
    includeInitiative = false,
    includeServiceRelations = false,
  ): Promise<TaskEntity | null> {
    const taskInclude = this.buildTaskInclude(organizationId, {
      includeDesignDocCounts,
      includeInitiative,
      includeServiceRelations,
    });

    const findFirstArgs: Prisma.TaskFindFirstArgs = {
      where: restrictTaskWhere({
        id: taskId,
        organizationId,
        archivedAt: null,
        status: { not: WorkStatus.Archived },
      }),
    };
    if (taskInclude) {
      findFirstArgs.include = taskInclude;
    }

    return this.prisma.db.task.findFirst(findFirstArgs as any);
  }

  /** Read a mutation result, including a task archived by that mutation. */
  async findMutationResultByOrganization(
    organizationId: OrganizationId,
    taskId: TaskId,
  ): Promise<TaskResponseDto | null> {
    const task = await this.prisma.db.task.findFirst({
      where: { id: taskId, organizationId },
    });
    if (!task) {
      return null;
    }

    const [response] = await this.mapTasksWithChildCounts(
      [task],
      organizationId,
      task.initiativeId as InitiativeId,
      undefined,
      undefined,
      ALL_DECLARED_SECTIONS,
    );
    return response ?? null;
  }

  async findOneByOrganization(
    organizationId: OrganizationId,
    taskId: TaskId,
    includeDesignDocCounts = false,
    includeAgentSessionCounts = false,
    includeServiceRelations = false,
    includeEdges = false,
    userToken: string | null = null,
    edgeTypes?: RelationshipType[],
  ): Promise<TaskResponseDto | null> {
    return this.findOne(
      organizationId,
      taskId,
      includeDesignDocCounts,
      includeAgentSessionCounts,
      false,
      includeServiceRelations,
      includeEdges,
      userToken,
      edgeTypes,
    );
  }

  async getTestRunFreshness(
    organizationId: OrganizationId,
    projectId: ProjectId,
    workItemId: TaskId,
    token: string | null,
  ): Promise<TestRunFreshness> {
    return (
      await this.compareTestRunFreshness(
        organizationId,
        projectId,
        workItemId,
        token,
      )
    ).freshness;
  }

  async notifyTestsCheckingChangedItems(
    tx: Prisma.TransactionClient,
    organizationId: OrganizationId,
    projectId: ProjectId,
    testIds: ReadonlySet<string>,
    token: string,
  ) {
    const tests = await tx.task.findMany({
      where: {
        organizationId,
        projectId,
        archivedAt: null,
        id: { in: [...testIds] },
        type: WORK_ITEM_TYPE_KEYS.Test,
      },
      select: {
        id: true,
        sections: {
          where: { key: 'requirements' },
          select: { materializedMarkdown: true },
        },
      },
    });
    const fingerprint = createCheckedItemFingerprinter({
      db: tx,
      organizationId,
      projectId,
      allowMissingTargets: true,
      readDiagramConnections: graphDiagramConnectionReader(
        this.agentEdgeClient,
        organizationId,
        projectId,
        token,
      ),
    });
    for (const test of tests) {
      const entries = readTestCheckedItems(
        test.sections[0]?.materializedMarkdown,
      );
      const current = await fingerprint(entries);
      // A change can restore the snapshot wording, so invalidate both transitions.
      this.logger.debug('test_review.compared', {
        testId: test.id,
        changed: entries.filter(
          (entry) =>
            !entry.snapshot ||
            entry.snapshot.fingerprint !== current.get(checkedItemKey(entry)),
        ).length,
      });
      await this.publishTaskUpdatedEvent(tx, {
        organizationId,
        projectId,
        taskId: test.id as TaskId,
        initiativeId: null,
        update: {},
      });
    }
  }

  async confirmTestRunFreshness(
    organizationId: OrganizationId,
    projectId: ProjectId,
    workItemId: TaskId,
    token: string | null,
    revision: string,
  ): Promise<void> {
    const { freshness, entries, current, original } =
      await this.compareTestRunFreshness(
        organizationId,
        projectId,
        workItemId,
        token,
      );
    if (freshness.revision !== revision) {
      this.logger.warn('test_confirmation.comparison_changed', {
        organizationId,
        projectId,
        workItemId,
      });
      throw new ConflictException(
        'The comparison changed. Review the Test again.',
      );
    }
    if (freshness.changedItems.length === 0) {
      return;
    }
    const takenAt = new Date().toISOString();
    const citations = entries.map((entry) => {
      const fingerprint = current.get(checkedItemKey(entry));
      if (!fingerprint) {
        this.logger.warn('test_confirmation.checked_item_missing', {
          workItemId,
          key: checkedItemKey(entry),
        });
        throw new ConflictException(
          'A checked item is missing. Update what the Test checks.',
        );
      }
      return entry.snapshot?.fingerprint === fingerprint
        ? entry
        : { ...entry, snapshot: { fingerprint, takenAt } };
    });
    await this.prisma.withTransaction(async (tx) => {
      await this.assertWorkItemWriteAllowed(tx, organizationId, projectId, [
        workItemId,
      ]);
      const saved = await tx.taskSection.updateMany({
        where: {
          taskId: workItemId,
          key: 'requirements',
          materializedMarkdown: original,
        },
        data: { materializedMarkdown: JSON.stringify({ citations }) },
      });
      if (saved.count !== 1) {
        this.logger.warn('test_confirmation.snapshots_changed', {
          organizationId,
          projectId,
          workItemId,
        });
        throw new ConflictException(
          'What this Test checks changed during confirmation.',
        );
      }
      await this.publishTaskUpdatedEvent(tx, {
        organizationId,
        projectId,
        taskId: workItemId,
        initiativeId: null,
        update: {},
      });
    });
  }

  private async compareTestRunFreshness(
    organizationId: OrganizationId,
    projectId: ProjectId,
    workItemId: TaskId,
    token: string | null,
  ) {
    const task = await this.findOneByOrganization(
      organizationId,
      workItemId,
      false,
      false,
      false,
      false,
      token,
    );
    if (!task || task.projectId !== projectId || task.isTestSuite !== false) {
      this.logger.warn('test_run_freshness.invalid_target', {
        organizationId,
        projectId,
        workItemId,
        code: task ? 'not_leaf_test' : 'test_not_found',
      });
      if (!task || task.projectId !== projectId) {
        throw new NotFoundException('Test not found');
      }
      throw new BadRequestException(
        'Freshness can be checked only for a leaf Test',
      );
    }
    const section = (key: string) =>
      task.sections?.find((row) => row.key === key)?.materializedMarkdown ?? '';
    const entries = readTestCheckedItems(section('requirements') || undefined);
    const labels = new Map<string, string>();
    const current = await this.prisma.withTransaction((db) =>
      createCheckedItemFingerprinter({
        db,
        organizationId,
        projectId,
        allowMissingTargets: true,
        labels,
        readDiagramConnections: async (ids) => {
          if (!token) {
            throw new BadRequestException(
              'Diagram comparison requires an authenticated token',
            );
          }
          return graphDiagramConnectionReader(
            this.agentEdgeClient,
            organizationId,
            projectId,
            token,
          )(ids);
        },
      })(entries),
    );
    const compared = entries.map((entry) => [
      checkedItemKey(entry),
      current.get(checkedItemKey(entry)) ?? null,
    ]);
    const changedItems = entries
      .filter(
        (entry) =>
          !entry.snapshot ||
          entry.snapshot.fingerprint !== current.get(checkedItemKey(entry)),
      )
      .map((item) => ({
        item,
        label: labels.get(checkedItemKey(item)) ?? checkedItemKey(item),
      }));
    const wordingFingerprint = testWordingFingerprint(
      section('steps'),
      section('expectedOutcome'),
      section('assumptions'),
    );
    const testReports = {
      organizationId,
      projectId,
      reportType: 'TEST_REPORT',
      reportEntities: {
        some: {
          entityId: workItemId,
          entityType: 'TASK',
          relation: 'PRIMARY',
        },
      },
    } satisfies Prisma.ReportWhereInput;
    const previous = await this.prisma.db.report.findFirst({
      where: restrictReportWhere({
        ...testReports,
        OR: [
          { payload: { path: ['script'], not: Prisma.AnyNull } },
          {
            AND: [
              { payload: { path: ['freshness'], equals: Prisma.AnyNull } },
              { payload: { path: ['summary'], string_contains: '\nScript: ' } },
            ],
          },
        ],
      }),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { payload: true },
    });
    const script = previous
      ? readRecordedTestScript(previous.payload)
      : undefined;
    const scriptVersion = script?.testVersion;
    const scriptPath = script?.path;
    // An uncommitted script can still be brought over from an earlier commit of the same wording.
    const committed =
      script && !script.commit && script.wordingFingerprint
        ? await this.prisma.db.report.findFirst({
            where: restrictReportWhere({
              ...testReports,
              AND: [
                {
                  payload: { path: ['script', 'commit'], not: Prisma.AnyNull },
                },
                {
                  payload: {
                    path: ['script', 'path'],
                    equals: script.path,
                  },
                },
                {
                  payload: {
                    path: ['script', 'wordingFingerprint'],
                    equals: script.wordingFingerprint,
                  },
                },
              ],
            }),
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { payload: true },
          })
        : null;
    const scriptCommit =
      script?.commit ??
      (committed
        ? readRecordedTestScript(committed.payload)?.commit
        : undefined);
    const matchesLegacy =
      script &&
      !script.wordingFingerprint &&
      legacyScriptMatchesWording(
        await this.prisma.db.taskSection.findMany({
          where: {
            taskId: workItemId,
            key: { in: ['steps', 'expectedOutcome', 'assumptions'] },
          },
          select: { key: true, createdAt: true, updatedAt: true },
        }),
        script.testVersion,
      );
    const scriptState = !previous
      ? 'NONE'
      : !script
        ? 'UNKNOWN'
        : script.wordingFingerprint
          ? script.wordingFingerprint === wordingFingerprint
            ? 'CURRENT'
            : 'OLDER'
          : matchesLegacy
            ? 'CURRENT'
            : 'UNKNOWN';
    const revision = createHash('sha256')
      .update(
        JSON.stringify([
          workItemId,
          entries,
          compared,
          wordingFingerprint,
          script ?? null,
          scriptState,
          ...(committed ? [scriptCommit] : []),
        ]),
      )
      .digest('hex');
    const freshness: TestRunFreshness = {
      revision,
      wordingFingerprint,
      changedItems,
      scriptState,
      ...(scriptVersion ? { scriptVersion } : {}),
      ...(scriptPath ? { scriptPath } : {}),
      ...(scriptCommit ? { scriptCommit } : {}),
    };
    return { freshness, entries, current, original: section('requirements') };
  }

  async getUxFlowMemberships(
    organizationId: OrganizationId,
    projectId: ProjectId,
    workItemId: TaskId,
    userToken: string | null,
  ): Promise<UxFlowMembershipResponseDto> {
    const workItem = await this.findOneByOrganization(
      organizationId,
      workItemId,
      false,
      false,
      false,
      false,
      userToken,
    );
    if (!workItem || workItem.projectId !== projectId) {
      throw new NotFoundException('Work item not found');
    }

    const elements = await this.prisma.db.task.findMany(
      uxFlowElementsQuery({ organizationId, projectId, workItemId }),
    );

    return { flows: uxFlowMembershipsFromElements(elements, workItemId) };
  }

  /** Current Feature requirements whose fulfilledBy slot names the work item. */
  async getFulfilledRequirements(
    organizationId: OrganizationId,
    projectId: ProjectId,
    workItemId: TaskId,
  ): Promise<FulfilledRequirementsResponseDto> {
    const workItem = await this.findOneByOrganization(
      organizationId,
      workItemId,
    );
    if (!workItem || workItem.projectId !== projectId) {
      throw new NotFoundException('Work item not found');
    }

    const result = await readFulfilledRequirements(this.prisma, {
      organizationId,
      projectId,
      workItemId,
    });
    for (const unreadable of result.unreadableFeatures) {
      this.logger.warn(
        `Fulfilled requirements for work item ${workItemId}: Feature ${unreadable.featureId} is unreadable (${unreadable.reason})`,
      );
    }

    return result;
  }

  async getGraphAggregate(
    organizationId: OrganizationId,
    projectId: ProjectId,
    workItemId: TaskId,
    userToken: string | null,
    incidentRelationshipTypes: WorkItemGraphParticipationType[] = [],
  ): Promise<WorkItemGraphAggregateResponseDto> {
    const results = await this.getGraphAggregates(
      organizationId,
      projectId,
      [workItemId],
      userToken,
      incidentRelationshipTypes,
    );
    const result = results.get(workItemId);
    if (result instanceof Error) {
      throw result;
    }
    if (!result) {
      throw new NotFoundException('Work item not found');
    }

    return result;
  }

  /**
   * Graph aggregates for several roots in one pass: children are read in one
   * query, each work-item type's roots share one structured graph read, and
   * derived references are hydrated once. Each root gets exactly what
   * {@link getGraphAggregate} returns for it alone, or the error it would
   * throw. Contract participation, when requested, is still composed per root.
   */
  async getGraphAggregates(
    organizationId: OrganizationId,
    projectId: ProjectId,
    workItemIds: TaskId[],
    userToken: string | null,
    incidentRelationshipTypes: WorkItemGraphParticipationType[] = [],
  ): Promise<Map<TaskId, WorkItemGraphAggregateResponseDto | Error>> {
    if (!userToken) {
      throw new UnauthorizedException(
        'An authenticated user token is required for graph aggregate reads',
      );
    }

    const results = new Map<
      TaskId,
      WorkItemGraphAggregateResponseDto | Error
    >();
    const roots = await this.readGraphRoots(
      organizationId,
      projectId,
      workItemIds,
      userToken,
      results,
    );
    if (roots.length === 0) {
      return results;
    }

    const childrenByRoot = await this.readGraphChildren(
      organizationId,
      projectId,
      roots,
    );
    const graphByRoot = await this.readStructuredGraphs(
      organizationId,
      projectId,
      roots,
      childrenByRoot,
      userToken,
    );
    const referencesByRoot = await this.hydrateGraphReadReferencesByRoot(
      organizationId,
      projectId,
      graphByRoot,
    );

    await Promise.all(
      roots.map(async ({ root, capability }) => {
        const graph = graphByRoot.get(root.id)!;
        try {
          const relationshipById = new Map(
            graph.directEdges.map((edge) => [
              edge.id,
              this.toApiAgentEdge(edge),
            ]),
          );
          const layout = this.readGraphAggregateLayout(
            root,
            capability.layout.sectionKey,
          );
          const participation = await this.composeGraphParticipation(
            organizationId,
            projectId,
            root.id as TaskId,
            incidentRelationshipTypes,
            userToken,
          );

          results.set(root.id as TaskId, {
            root,
            children: childrenByRoot.get(root.id) ?? [],
            relationships: [...relationshipById.values()].sort((a, b) =>
              a.id.localeCompare(b.id),
            ),
            layout,
            derivedReferences: referencesByRoot.get(root.id) ?? [],
            participation,
          } satisfies WorkItemGraphAggregateResponseDto);
        } catch (error) {
          results.set(
            root.id as TaskId,
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      }),
    );

    return results;
  }

  /** Roots readable in the project with a graph capability; others get their error. */
  private async readGraphRoots(
    organizationId: OrganizationId,
    projectId: ProjectId,
    workItemIds: TaskId[],
    userToken: string,
    results: Map<TaskId, WorkItemGraphAggregateResponseDto | Error>,
  ): Promise<GraphAggregateRoot[]> {
    const rows = await Promise.all(
      workItemIds.map((id) =>
        this.findOneByOrganization(
          organizationId,
          id,
          false,
          false,
          false,
          false,
          userToken,
        ),
      ),
    );

    const roots: GraphAggregateRoot[] = [];
    workItemIds.forEach((id, index) => {
      const root = rows[index];
      if (!root || root.projectId !== projectId) {
        results.set(id, new NotFoundException('Work item not found'));
        return;
      }

      const capability = this.workItemTypeRegistry.getGraphCapability(
        root.type,
        projectId,
      );
      if (!capability) {
        results.set(
          id,
          new BadRequestException(
            `Work-item type ${root.type} does not declare a graph capability`,
          ),
        );
        return;
      }

      roots.push({ root, capability });
    });

    return roots;
  }

  /** Each root's graph children, read in one query. */
  private async readGraphChildren(
    organizationId: OrganizationId,
    projectId: ProjectId,
    roots: GraphAggregateRoot[],
  ): Promise<Map<string, TaskResponseDto[]>> {
    const childRows = (await this.prisma.db.task.findMany({
      where: restrictTaskWhere({
        organizationId,
        projectId,
        OR: roots.map(({ root, capability }) => ({
          parentTaskId: root.id,
          type: capability.nodeChildType,
        })),
        archivedAt: null,
        status: { not: WorkStatus.Archived },
      }),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })) as TaskWithCountsAndRelations[];
    const children = await this.mapMixedInitiativeTasksWithChildCounts(
      childRows,
      organizationId,
      undefined,
      undefined,
      ALL_DECLARED_SECTIONS,
    );

    const childrenByRoot = new Map<string, TaskResponseDto[]>();
    for (const child of children) {
      const parentId = child.parentTaskId as string;
      const siblings = childrenByRoot.get(parentId) ?? [];
      siblings.push(child);
      childrenByRoot.set(parentId, siblings);
    }

    return childrenByRoot;
  }

  /**
   * One structured graph read per work-item type, split back into the read
   * each root would get alone. Direct edges are partitioned by each root's
   * seeds; expansion keys are prefixed with the root id. In a shared read,
   * root exclusion is applied here, requesting one extra target so the limit
   * still holds. A root alone in its read is sent the single-root request. A type
   * whose root-excluding expansion is already at the Graphs maximum is read
   * per root, since the extra target cannot be requested.
   */
  private async readStructuredGraphs(
    organizationId: OrganizationId,
    projectId: ProjectId,
    roots: GraphAggregateRoot[],
    childrenByRoot: Map<string, TaskResponseDto[]>,
    userToken: string,
  ): Promise<Map<string, StructuredGraphReadResponse>> {
    const groups = new Map<string, GraphAggregateRoot[]>();
    for (const entry of roots) {
      const exact = (entry.capability.readExpansions ?? []).some(
        (expansion) =>
          expansion.excludeRoot && expansion.limit >= MAX_GRAPH_EXPANSION_LIMIT,
      );
      const key = exact ? `root:${entry.root.id}` : `type:${entry.root.type}`;
      groups.set(key, [...(groups.get(key) ?? []), entry]);
    }

    const graphByRoot = new Map<string, StructuredGraphReadResponse>();
    await Promise.all(
      [...groups.values()].map(async (group) => {
        const graph = await this.graphsClient.readStructuredGraph(
          organizationId,
          projectId,
          this.combinedStructuredGraphRequest(group, childrenByRoot),
          userToken,
        );
        for (const entry of group) {
          graphByRoot.set(
            entry.root.id,
            this.structuredGraphForRoot(
              entry,
              graph,
              childrenByRoot,
              group.length === 1,
            ),
          );
        }
      }),
    );

    return graphByRoot;
  }

  private combinedStructuredGraphRequest(
    group: GraphAggregateRoot[],
    childrenByRoot: Map<string, TaskResponseDto[]>,
  ) {
    const identity = (item: { id: string }) => ({
      entityId: item.id,
      entityType: 'TASK' as const,
    });
    const { capability } = group[0]!;
    // A lone root is read exactly as a single-root aggregate read.
    const single = group.length === 1;
    const readableTypes = [
      ...new Set(
        capability.readableRelationships.map(
          (relationship) => relationship.edgeType as RelationshipType,
        ),
      ),
    ];

    return {
      root: identity(group[0]!.root),
      seeds: group.flatMap(({ root }) => [
        identity(root),
        ...(childrenByRoot.get(root.id) ?? []).map(identity),
      ]),
      directEdgeTypes: readableTypes.map((type) => type as AgentEdgeType),
      expansions: group.flatMap(({ root }) =>
        (capability.readExpansions ?? []).map((expansion) => ({
          key: single ? expansion.key : `${root.id}:${expansion.key}`,
          seeds: (expansion.seed === 'graphRoot'
            ? [root]
            : (childrenByRoot.get(root.id) ?? [])
          ).map(identity),
          path: expansion.path.map((hop) => ({
            relationshipType: hop.relationshipType as RelationshipType,
            direction: hop.direction,
            entityTypes: hop.target.entityTypes,
            workItemTypeKeys: hop.target.workItemTypeKeys,
          })),
          excludeRoot: single ? (expansion.excludeRoot ?? false) : false,
          limit:
            !single && expansion.excludeRoot
              ? Math.min(expansion.limit + 1, MAX_GRAPH_EXPANSION_LIMIT)
              : expansion.limit,
        })),
      ),
    };
  }

  private structuredGraphForRoot(
    { root, capability }: GraphAggregateRoot,
    graph: StructuredGraphReadResponse,
    childrenByRoot: Map<string, TaskResponseDto[]>,
    single: boolean,
  ): StructuredGraphReadResponse {
    const seedIds = new Set([
      root.id,
      ...(childrenByRoot.get(root.id) ?? []).map((child) => child.id),
    ]);
    const prefix = single ? '' : `${root.id}:`;

    return {
      // Seeds are TASK identities; Graphs matches an endpoint by id and type.
      directEdges: graph.directEdges.filter(
        (edge) =>
          (edge.sourceEntityType === 'TASK' &&
            seedIds.has(edge.sourceNodeId)) ||
          (edge.targetEntityType === 'TASK' && seedIds.has(edge.targetNodeId)),
      ),
      expansions: (capability.readExpansions ?? []).map((expansion) => {
        const result = graph.expansions.find(
          (candidate) => candidate.key === `${prefix}${expansion.key}`,
        );
        const targets = (result?.targets ?? []).filter(
          (target) =>
            !expansion.excludeRoot || target.identity.entityId !== root.id,
        );

        return {
          key: expansion.key,
          targets: targets.slice(0, expansion.limit),
        };
      }),
    };
  }

  /** Hydrates every root's derived references with one pair of lookups. */
  private async hydrateGraphReadReferencesByRoot(
    organizationId: OrganizationId,
    projectId: ProjectId,
    graphByRoot: Map<string, StructuredGraphReadResponse>,
  ): Promise<Map<string, WorkItemGraphDerivedReference[]>> {
    const combined: StructuredGraphReadResponse = {
      directEdges: [],
      expansions: [...graphByRoot.entries()].flatMap(([rootId, graph]) =>
        graph.expansions.map((expansion) => ({
          ...expansion,
          key: `${rootId}:${expansion.key}`,
        })),
      ),
    };
    const references = await this.hydrateGraphReadReferences(
      organizationId,
      projectId,
      combined,
    );

    const byRoot = new Map<string, WorkItemGraphDerivedReference[]>();
    for (const reference of references) {
      const separator = reference.expansionKey.indexOf(':');
      const rootId = reference.expansionKey.slice(0, separator);
      const rootReferences = byRoot.get(rootId) ?? [];
      rootReferences.push({
        ...reference,
        expansionKey: reference.expansionKey.slice(separator + 1),
      });
      byRoot.set(rootId, rootReferences);
    }

    return byRoot;
  }

  private async composeGraphParticipation(
    organizationId: OrganizationId,
    projectId: ProjectId,
    rootId: TaskId,
    incidentRelationshipTypes: WorkItemGraphParticipationType[],
    userToken: string,
  ): Promise<WorkItemGraphAggregateResponseDto['participation']> {
    if (incidentRelationshipTypes.length === 0) {
      return {
        entries: [],
        summary: {
          completeness: 'COMPLETE' as const,
          uniqueContractCount: 0,
          participantCount: 0,
          responsibilityCount: 0,
          limits: WORK_ITEM_GRAPH_PARTICIPATION_LIMITS,
          truncationReasons: [],
          errors: [],
        },
      };
    }

    return this.participationComposer.compose(
      organizationId,
      projectId,
      rootId,
      incidentRelationshipTypes,
      userToken,
    );
  }

  private toApiAgentEdge(edge: AgentEdge): AgentEdgeResponseDto {
    if (
      !Object.values(ApiAgentEdgeType).includes(edge.type as ApiAgentEdgeType)
    ) {
      throw new Error(`Graph returned non-agent relationship '${edge.type}'`);
    }
    return {
      id: edge.id,
      sourceNodeId: edge.sourceNodeId,
      sourceEntityType: edge.sourceEntityType,
      sourceNodeName: edge.sourceNodeName,
      targetNodeId: edge.targetNodeId,
      targetEntityType: edge.targetEntityType,
      targetNodeName: edge.targetNodeName,
      targetNodeType: edge.targetNodeType,
      type: edge.type as ApiAgentEdgeType,
      category: edge.category,
      direction: edge.direction,
      predicate: edge.predicate,
      actionLabel: edge.actionLabel,
      transitionRole: edge.transitionRole,
      messageOrder: edge.messageOrder,
      reasoning: edge.reasoning,
      createdBySessionId: edge.createdBySessionId,
      lastModifiedBySessionId: edge.lastModifiedBySessionId,
      metadata: edge.metadata,
      createdAt: edge.createdAt,
      updatedAt: edge.updatedAt,
    } satisfies AgentEdgeResponseDto;
  }

  private readGraphAggregateLayout(
    root: TaskResponseDto,
    sectionKey: string,
  ): WorkItemGraphLayoutValue | null {
    const section = root.sections?.find(
      (candidate) => candidate.key === sectionKey,
    );
    if (!section || section.materializedMarkdown.trim().length === 0) {
      return null;
    }
    const result = validateWorkItemGraphLayoutContent(
      section.materializedMarkdown,
    );
    if (!result.success) {
      throw new BadRequestException(
        `Invalid work item graph layout: ${result.message}`,
      );
    }
    return result.value satisfies WorkItemGraphLayoutValue;
  }

  private async hydrateGraphReadReferences(
    organizationId: OrganizationId,
    projectId: ProjectId,
    graph: StructuredGraphReadResponse,
  ): Promise<WorkItemGraphDerivedReference[]> {
    const targetIds = [
      ...new Set(
        graph.expansions.flatMap((expansion) =>
          expansion.targets.map((target) => target.identity.entityId),
        ),
      ),
    ];
    if (targetIds.length === 0) return [];
    const [registryRows, taskRows] = await Promise.all([
      this.prisma.db.entityRegistry.findMany({
        where: {
          organizationId,
          entityId: { in: targetIds },
          deletedAt: null,
        },
        select: { entityId: true, entityType: true, entityName: true },
      }),
      this.prisma.db.task.findMany({
        where: {
          organizationId,
          projectId,
          id: { in: targetIds },
          archivedAt: null,
          status: { not: WorkStatus.Archived },
        },
        select: { id: true, type: true, name: true },
      }),
    ]);
    const registryByIdentity = new Map(
      registryRows.map((row) => [`${row.entityType}:${row.entityId}`, row]),
    );
    const taskById = new Map<string, (typeof taskRows)[number]>(
      taskRows.map((row) => [row.id, row]),
    );
    return graph.expansions.flatMap((expansion) =>
      expansion.targets
        .flatMap((target) => {
          const { entityId, entityType } = target.identity;
          const registry = registryByIdentity.get(`${entityType}:${entityId}`);
          if (!registry) return [];
          const task =
            entityType === 'TASK' ? taskById.get(entityId) : undefined;
          if (entityType === 'TASK' && !task) return [];
          const displayName = task?.name ?? registry.entityName;
          if (!displayName)
            throw new Error(
              `Graph expansion ${expansion.key} returned a target without a display name`,
            );
          return [
            {
              expansionKey: expansion.key,
              projectionKind: 'workItemReference',
              entityId,
              entityType,
              ...(task ? { workItemTypeKey: task.type } : {}),
              displayName,
              viaEntityIds: [
                ...new Set(
                  target.paths.map((path) => path.identities[1]!.entityId),
                ),
              ].sort(),
            } satisfies WorkItemGraphDerivedReference,
          ];
        })
        .sort((a, b) => a.entityId.localeCompare(b.entityId)),
    );
  }

  async findHierarchy(
    organizationId: OrganizationId,
    taskId: TaskId,
    includeDesignDocCounts = false,
    includeAgentSessionCounts = false,
    includeServiceRelations = false,
  ): Promise<TaskHierarchyResponseDto> {
    const task = await this.findOne(
      organizationId,
      taskId,
      includeDesignDocCounts,
      includeAgentSessionCounts,
      false,
      includeServiceRelations,
      false,
    );

    if (!task) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    const parent =
      task.parentTaskId != null
        ? await this.findOne(
            organizationId,
            task.parentTaskId as TaskId,
            includeDesignDocCounts,
            includeAgentSessionCounts,
            false,
            includeServiceRelations,
            false,
          )
        : null;

    const children = await this.findAll(organizationId, undefined, {
      parentTaskId: task.id as TaskId,
      includeDesignDocCounts,
      includeAgentSessionCounts,
      includeServiceRelations,
      includeSectionKeys: ALL_DECLARED_SECTIONS,
    });

    return {
      parent: parent ?? undefined,
      task,
      children,
    };
  }

  async findHierarchyByOrganization(
    organizationId: OrganizationId,
    taskId: TaskId,
    includeDesignDocCounts = false,
    includeAgentSessionCounts = false,
    includeServiceRelations = false,
  ): Promise<TaskHierarchyResponseDto> {
    const taskExists = await this.prisma.db.task.findFirst({
      where: restrictTaskWhere({
        id: taskId,
        organizationId,
        archivedAt: null,
      }),
      select: { id: true },
    });

    if (!taskExists) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    return this.findHierarchy(
      organizationId,
      taskId,
      includeDesignDocCounts,
      includeAgentSessionCounts,
      includeServiceRelations,
    );
  }

  private async updateOriginalArtifactForRefinementOverwrites(
    organizationId: OrganizationId,
    taskId: TaskId,
  ): Promise<void> {
    this.logger.debug(
      '[updateOriginalArtifactForRefinementOverwrites] synchronizing TASK_ORIGINAL with current task content',
      {
        taskId,
        organizationId,
      },
    );

    const task = await this.prisma.db.task.findFirst({
      where: { id: taskId, organizationId, archivedAt: null },
      select: { type: true, projectId: true },
    });
    if (!task) {
      return;
    }

    const taskType = this.resolveTaskType(task.type as WorkItemTypeKey);
    const contentSnapshot = await this.loadTaskEventContentSnapshot(
      taskId,
      taskType,
      task.projectId,
    );
    const updates: Partial<
      Pick<TaskOriginalArtifactData, 'description' | 'acceptanceCriteria'>
    > = {
      description: contentSnapshot.description,
      acceptanceCriteria: contentSnapshot.acceptanceCriteria,
    };

    try {
      await this.taskArtifactService.updateOriginalArtifactFields(
        taskId,
        organizationId,
        updates,
      );
    } catch (error) {
      this.logger.warn(
        '[updateOriginalArtifactForRefinementOverwrites] Failed to update TASK_ORIGINAL',
        {
          error: error instanceof Error ? error.message : error,
          taskId,
          organizationId,
        },
      );
    }
  }

  @WithEventContext('TaskService')
  async update(
    organizationId: OrganizationId,
    initiativeId: InitiativeId | null,
    taskId: TaskId,
    updateTaskDto: UpdateTaskDto,
    userId?: UserId,
  ): Promise<TaskResponseDto> {
    const { task, postCommit } = await this.prisma.$transaction(async (tx) => {
      return this.updateInTransaction(
        tx,
        organizationId,
        initiativeId,
        taskId,
        updateTaskDto,
        userId,
      );
    });

    await this.runUpdatePostCommit(organizationId, taskId, postCommit);

    // Post-commit work — read-only response shaping for HTTP callers; never
    // belongs inside the write tx.
    const [response] = await this.mapTasksWithChildCounts(
      [task],
      organizationId,
      task.initiativeId as InitiativeId,
      undefined,
      undefined,
      ALL_DECLARED_SECTIONS,
    );

    if (!response) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    return response;
  }

  async replaceServiceAssignmentsInTransaction(
    tx: Prisma.TransactionClient,
    taskId: TaskId,
    serviceIds: readonly string[],
  ): Promise<void> {
    await tx.serviceTask.deleteMany({
      where: { taskId, serviceId: { notIn: [...serviceIds] } },
    });
    if (serviceIds.length > 0) {
      await tx.serviceTask.createMany({
        data: serviceIds.map((serviceId) => ({ taskId, serviceId })),
        skipDuplicates: true,
      });
    }
  }

  async hardDeleteByTypeInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: OrganizationId,
    projectId: ProjectId,
    typeKey: string,
  ): Promise<number> {
    const result = await tx.task.deleteMany({
      where: { organizationId, projectId, type: typeKey },
    });
    this.logger.log('Hard-deleted work items for custom type', {
      organizationId,
      projectId,
      typeKey,
      deletedWorkItemCount: result.count,
    });
    return result.count;
  }

  async hardDeleteByIdsInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: OrganizationId,
    projectId: ProjectId,
    typeKey: string,
    workItemIds: readonly string[],
  ): Promise<number> {
    const result = await tx.task.deleteMany({
      where: {
        id: { in: [...new Set(workItemIds)] },
        organizationId,
        projectId,
        type: typeKey,
      },
    });
    this.logger.log('Hard-deleted captured work items for custom type', {
      organizationId,
      projectId,
      typeKey,
      requestedWorkItemCount: workItemIds.length,
      deletedWorkItemCount: result.count,
    });
    return result.count;
  }

  /**
   * Transaction-aware task-update path. Performs the same validation and
   * entity write as {@link update} but inside the caller's transaction so
   * the entity write can be atomic with whatever the caller is coordinating
   * (e.g. the proposal-row state machine flipping DRAFT → APPROVED).
   *
   * Returns the raw updated task row plus a `postCommit` payload describing
   * any side effects the caller must run after its tx commits — status
   * change syncs into plan steps (cross-aggregate write) and the
   * TASK_ORIGINAL artifact refresh. These intentionally do not run inside
   * the tx; they were never atomic with the entity write under the previous
   * implementation either.
   */
  async updateInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: OrganizationId,
    initiativeId: InitiativeId | null,
    taskId: TaskId,
    updateTaskDto: UpdateTaskDto,
    userId?: UserId,
    materializationId?: string,
    effectiveParentId?: string | null,
    requirementsReplacedLater = false,
    supersessionTransition = false,
    /** The choice with its person and time, taken at approval. */
    stampedTestsNotWanted?: FeatureRequirementTestsNotWanted,
  ): Promise<{ task: TaskEntity; postCommit: TaskUpdatePostCommit }> {
    const contextManager = EventContextManager.getInstance();
    const currentContext = contextManager.getCurrentContext();

    if (currentContext) {
      currentContext.organizationId = organizationId;
      if (userId) {
        currentContext.userId = userId;
      }
      currentContext.metadata = {
        ...currentContext.metadata,
        initiativeId: initiativeId ?? undefined,
        taskId,
      };
    }

    let existingTask = await tx.task.findFirst({
      where: { id: taskId, organizationId, archivedAt: null },
    });
    if (!existingTask) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    this.assertNoDirectSectionUpdates(updateTaskDto as Record<string, unknown>);

    if (
      updateTaskDto.type !== undefined &&
      updateTaskDto.type !== existingTask.type
    ) {
      throw new BadRequestException(
        'Task type cannot be changed after creation.',
      );
    }

    const targetTaskType = this.resolveTaskType(
      existingTask.type as WorkItemTypeKey,
    );
    const projectId = existingTask.projectId as ProjectId;
    await this.assertWorkItemWriteAllowed(
      tx,
      organizationId,
      projectId,
      [taskId],
      materializationId,
    );

    if (
      updateTaskDto.parentTaskId !== undefined &&
      this.isBuiltInTest(existingTask)
    ) {
      // Another move may have committed while this request waited for the lock.
      existingTask = await tx.task.findFirst({
        where: { id: taskId, organizationId, archivedAt: null },
      });
      if (!existingTask) {
        throw new NotFoundException(`Task with ID ${taskId} not found.`);
      }
    }

    const { expectedMonitorExecutionPlan } = updateTaskDto;
    if (expectedMonitorExecutionPlan !== undefined) {
      if (
        targetTaskType !== WORK_ITEM_TYPE_KEYS.TaskMonitor ||
        updateTaskDto.status !== WorkStatus.Completed ||
        updateTaskDto.sections?.some(
          (section) =>
            section.key === TASK_MONITOR_EXECUTION_DEFINITION_SECTION_KEY,
        )
      ) {
        this.logger.warn('Monitor completion precondition is inapplicable', {
          code: 'MONITOR_COMPLETION_PRECONDITION_INVALID',
          taskId,
          type: targetTaskType,
          status: updateTaskDto.status,
        });
        throw new BadRequestException(
          'expectedMonitorExecutionPlan requires a Task Monitor completion.',
        );
      }

      await tx.$queryRaw`
        SELECT id FROM tasks WHERE id = ${taskId} AND organization_id = ${organizationId}
        FOR UPDATE
      `;
      const section = await tx.taskSection.findUnique({
        where: {
          taskId_key: {
            taskId,
            key: TASK_MONITOR_EXECUTION_DEFINITION_SECTION_KEY,
          },
        },
        select: { materializedMarkdown: true },
      });
      const stored = validateTaskMonitorExecutionDefinitionContent(
        section?.materializedMarkdown,
      );
      if (!stored.success) {
        this.logger.error(
          'Monitor completion encountered an invalid stored plan',
          {
            code: 'MONITOR_COMPLETION_PLAN_INVALID',
            taskId,
            detail: stored.message,
          },
        );
        throw new InternalServerErrorException({
          code: 'MONITOR_COMPLETION_PLAN_INVALID',
          message: 'The stored monitor execution plan is invalid.',
        });
      }
      if (
        !isDeepStrictEqual(
          stored.value.executionPlan,
          expectedMonitorExecutionPlan,
        )
      ) {
        this.logger.warn('Monitor completion plan changed before the write', {
          code: 'MONITOR_COMPLETION_PLAN_CHANGED',
          taskId,
        });
        throw new ConflictException({
          code: 'MONITOR_COMPLETION_PLAN_CHANGED',
          message: 'The monitor execution plan has changed.',
        });
      }
    }

    const isReparenting =
      updateTaskDto.parentTaskId !== undefined &&
      updateTaskDto.parentTaskId !== existingTask.parentTaskId;

    if (updateTaskDto.parentTaskId === taskId) {
      throw new BadRequestException('Task cannot be its own parent.');
    }

    let targetParentTask: { id: string; type: string } | undefined;
    if (isReparenting) {
      if (updateTaskDto.parentTaskId) {
        targetParentTask = await this.loadActiveParentTask(
          organizationId,
          updateTaskDto.parentTaskId as TaskId,
          tx,
          targetTaskType === WORK_ITEM_TYPE_KEYS.Diagram ||
            targetTaskType === WORK_ITEM_TYPE_KEYS.DiagramElement
            ? projectId
            : undefined,
        );
      }
      this.workItemParentageValidator.assertValid({
        childType: targetTaskType,
        parentEntityType: targetParentTask ? EntityType.Task : null,
        parentType: targetParentTask?.type ?? null,
        projectId,
      });
      if (targetParentTask?.type === WORK_ITEM_TYPE_KEYS.Test) {
        await assertTestSuiteCapacity(
          {
            db: tx,
            registry: this.workItemTypeRegistry,
            organizationId,
            projectId,
          },
          {
            childType: targetTaskType,
            childStatus: updateTaskDto.status ?? existingTask.status,
            parentId: targetParentTask.id,
            field: 'parentTaskId',
            operation: 'move',
          },
        );
      }
    }

    if (
      this.workItemTypeRegistry.isScalarRequired(
        targetTaskType,
        'dueDate',
        projectId,
      ) &&
      updateTaskDto.dueDate !== undefined &&
      this.isMissingDueDate(updateTaskDto.dueDate)
    ) {
      throw new BadRequestException('GOAL tasks require a dueDate.');
    }

    // Validate explicit assignments even when they match a retained status.
    if (
      updateTaskDto.status !== undefined &&
      !(
        supersessionTransition &&
        updateTaskDto.status === WorkStatus.Superseded &&
        this.workItemTypeRegistry.isSupersedable(targetTaskType, projectId)
      ) &&
      !isOrdinaryStatusAssignmentAllowed(
        updateTaskDto.status,
        this.workItemTypeRegistry.getAllowedStatuses(targetTaskType, projectId),
      )
    ) {
      const allowed = this.workItemTypeRegistry.getAllowedStatuses(
        targetTaskType,
        projectId,
      );
      throw new BadRequestException(
        formatWorkItemStatusNotAllowedMessage(
          updateTaskDto.status,
          targetTaskType,
          allowed,
        ),
      );
    }

    const requirementOps = updateTaskDto.requirementOps;
    let structuredRequirementsSection: WorkItemSectionInput | undefined;
    if (requirementOps !== undefined) {
      if (targetTaskType !== WORK_ITEM_TYPE_KEYS.Feature) {
        throw new BadRequestException(
          'requirementOps is only accepted for FEATURE tasks.',
        );
      }
      if (
        updateTaskDto.sections?.some(
          (section) => section.key === TaskSectionKey.Requirements,
        )
      ) {
        throw new BadRequestException(
          'Provide FEATURE requirements through requirementOps or sections[requirements], not both.',
        );
      }
      if (requirementOps.length > 0) {
        const requirementsSection = await tx.taskSection.findFirst({
          where: { taskId, key: TaskSectionKey.Requirements },
          select: { materializedMarkdown: true },
        });
        const prepared =
          await this.featureRequirementAuthoring().prepareRequirementOperations(
            requirementsSection?.materializedMarkdown,
            requirementOps,
            { organizationId, db: tx },
          );
        if (!prepared.success) {
          this.throwFeatureRequirementDiagnostics(
            'requirementOps',
            prepared.diagnostics,
          );
        }
        structuredRequirementsSection = {
          key: TaskSectionKey.Requirements,
          content: prepared.section,
        };
      }
    }

    const {
      requirementOps: _requirementOps,
      expectedMonitorExecutionPlan: _expectedMonitorExecutionPlan,
      ...updateWithoutRequirementOps
    } = updateTaskDto;
    void _requirementOps;
    void _expectedMonitorExecutionPlan;
    const effectiveSections = structuredRequirementsSection
      ? [...(updateTaskDto.sections ?? []), structuredRequirementsSection]
      : updateTaskDto.sections;
    const effectiveParentForRequirements =
      effectiveParentId !== undefined
        ? effectiveParentId
        : isReparenting
          ? updateTaskDto.parentTaskId
          : existingTask.parentTaskId;
    const hasRequirementsSectionUpdate = effectiveSections?.some(
      (section) => section.key === TaskSectionKey.Requirements,
    );
    if (
      targetTaskType === WORK_ITEM_TYPE_KEYS.Feature &&
      isReparenting &&
      !hasRequirementsSectionUpdate &&
      !requirementsReplacedLater &&
      typeof (
        tx.taskSection as unknown as {
          findFirst?: unknown;
        }
      ).findFirst === 'function'
    ) {
      const existingRequirements = await tx.taskSection.findFirst({
        where: { taskId, key: TaskSectionKey.Requirements },
        select: { materializedMarkdown: true },
      });
      if (
        existingRequirements?.materializedMarkdown !== undefined &&
        existingRequirements.materializedMarkdown !== null
      ) {
        await this.assertFeatureRequirementSection(
          tx,
          organizationId,
          projectId,
          existingRequirements.materializedMarkdown,
          'sections[requirements]',
          taskId,
          effectiveParentForRequirements ?? undefined,
        );
      }
    }
    const effectiveUpdateTaskDto: UpdateTaskDto = {
      ...updateWithoutRequirementOps,
      ...(effectiveSections !== undefined
        ? { sections: effectiveSections }
        : {}),
    };

    const sectionUpdates = this.buildTaskSectionUpdatesFromInput(
      projectId,
      effectiveUpdateTaskDto.sections,
      targetTaskType,
    );
    const updateOriginalArtifact = this.shouldUpdateOriginalArtifactFromSource(
      updateTaskDto.sectionUpdateSource,
    );

    let nonSectionUpdates = effectiveUpdateTaskDto;
    if (sectionUpdates.length > 0) {
      const {
        sections,
        sectionUpdateSource: _sectionUpdateSource,
        ...rest
      } = effectiveUpdateTaskDto;
      nonSectionUpdates = rest;

      if (Object.keys(nonSectionUpdates).length === 0) {
        await this.applySectionUpdatesInTransaction(
          tx,
          organizationId,
          taskId,
          sectionUpdates,
          {
            updateOriginalArtifact,
            taskTypeOverride: targetTaskType,
            materializationId,
            effectiveParentId: effectiveParentForRequirements,
          },
        );
        // Re-read the task row inside the tx so callers needing response
        // shaping have a consistent view; entity row didn't change in the
        // section-only path but a fresh fetch keeps the contract uniform.
        const refreshed = await tx.task.findUniqueOrThrow({
          where: { id: taskId },
        });
        return {
          task: refreshed as TaskEntity,
          postCommit: { updateOriginalArtifact },
        };
      }

      await this.applySectionUpdatesInTransaction(
        tx,
        organizationId,
        taskId,
        sectionUpdates,
        {
          updateOriginalArtifact,
          taskTypeOverride: targetTaskType,
          materializationId,
          effectiveParentId: effectiveParentForRequirements,
        },
      );
    }

    const updateSnapshot = buildTaskEventUpdateSnapshot(nonSectionUpdates);

    const targetInitiativeId =
      (nonSectionUpdates.initiativeId as InitiativeId | undefined) ??
      initiativeId;

    if (currentContext && targetInitiativeId !== initiativeId) {
      currentContext.metadata = {
        ...currentContext.metadata,
        initiativeId: targetInitiativeId ?? undefined,
      };
    }

    if (
      nonSectionUpdates.initiativeId &&
      nonSectionUpdates.initiativeId !== initiativeId
    ) {
      const targetInitiative = await tx.initiative.findFirst({
        where: { id: targetInitiativeId!, organizationId },
        select: { id: true },
      });

      if (!targetInitiative) {
        throw new NotFoundException(
          `Initiative with ID ${targetInitiativeId} not found in this organization.`,
        );
      }
    }

    const resolvedProjectId = existingTask.projectId as ProjectId;
    const statusChanged =
      updateTaskDto.status !== undefined &&
      existingTask.status !== updateTaskDto.status;
    const newStatus = statusChanged ? updateTaskDto.status : undefined;

    if (
      nonSectionUpdates.tag !== undefined &&
      this.workItemTypeRegistry.isScalarForbidden(
        this.resolveTaskType(existingTask.type as WorkItemTypeKey),
        'tag',
        resolvedProjectId,
      )
    ) {
      throw new BadRequestException(
        `tag is only valid on FEATURE tasks (target is ${existingTask.type}).`,
      );
    }

    const { testsNotWanted } = nonSectionUpdates;
    if (
      testsNotWanted !== undefined &&
      targetTaskType !== WORK_ITEM_TYPE_KEYS.Mockup
    ) {
      this.logger.warn('Rejected testsNotWanted on a non-Mockup', {
        taskId,
        type: targetTaskType,
      });
      throw new BadRequestException(
        `testsNotWanted is only accepted for Mockups (target is ${targetTaskType}).`,
      );
    }
    if (testsNotWanted && !stampedTestsNotWanted?.recordedBy) {
      this.logger.warn('Rejected testsNotWanted without an approving person', {
        taskId,
      });
      throw new ConflictException(
        'Only a person can decide that something does not want Tests. Approve this proposal to record the choice.',
      );
    }

    const updateData: Prisma.TaskUncheckedUpdateInput = {};
    if (testsNotWanted !== undefined) {
      updateData.testsNotWanted = testsNotWanted
        ? (stampedTestsNotWanted as Prisma.InputJsonObject)
        : Prisma.DbNull;
    }
    if (nonSectionUpdates.name !== undefined) {
      updateData.name = nonSectionUpdates.name;
    }
    if (nonSectionUpdates.status !== undefined) {
      updateData.status = nonSectionUpdates.status;
    }
    if (nonSectionUpdates.priority !== undefined) {
      updateData.priority = nonSectionUpdates.priority;
    }
    if (nonSectionUpdates.type !== undefined) {
      // This path rejects any type change up front (see the
      // 'Task type cannot be changed after creation.' guard above), so a
      // provided type here always equals the already-persisted existingTask.type.
      // This is a verbatim re-write of that persisted key — no assertTypeActive
      // gate, which would wrongly reject a task whose custom type was later
      // archived while still being edited on unrelated fields.
      updateData.type = this.resolveTaskType(nonSectionUpdates.type);
    }
    if (nonSectionUpdates.tag !== undefined) {
      updateData.tag = nonSectionUpdates.tag;
    }
    if (nonSectionUpdates.assigneeId !== undefined) {
      updateData.assigneeId = nonSectionUpdates.assigneeId;
    }
    if (nonSectionUpdates.initiativeId !== undefined) {
      updateData.initiativeId = nonSectionUpdates.initiativeId;
    }
    if (nonSectionUpdates.parentTaskId !== undefined) {
      updateData.parentTaskId = nonSectionUpdates.parentTaskId;
    }
    if (nonSectionUpdates.dueDate !== undefined) {
      updateData.dueDate = nonSectionUpdates.dueDate
        ? new Date(nonSectionUpdates.dueDate)
        : null;
    }

    const updated = await tx.task.update({
      where: { id: taskId },
      data: updateData,
    });

    if (nonSectionUpdates.tag !== undefined) {
      this.logger.debug('[updateInTransaction] feature tag updated', {
        taskId,
        previousTag: existingTask.tag ?? null,
        newTag: updated.tag ?? null,
        organizationId,
      });
    }

    if (
      nonSectionUpdates.type !== undefined &&
      this.resolveTaskType(nonSectionUpdates.type) !==
        this.resolveTaskType(existingTask.type as WorkItemTypeKey)
    ) {
      await this.ensureTaskSectionProfile(
        tx,
        taskId,
        this.resolveTaskType(nonSectionUpdates.type),
        resolvedProjectId,
      );
    }

    await this.publishTaskUpdatedEvent(tx, {
      taskId,
      update: updateSnapshot,
      organizationId,
      initiativeId: targetInitiativeId,
      projectId: resolvedProjectId,
      userId,
    });

    if (statusChanged && newStatus) {
      await this.publishTaskStatusChangedEvent(tx, {
        taskId,
        previousStatus: existingTask.status,
        newStatus,
        organizationId,
        initiativeId: targetInitiativeId,
        projectId: resolvedProjectId,
        originatingProjectId: resolvedProjectId,
        userId,
      });
    }
    if ((statusChanged && newStatus) || isReparenting) {
      await this.rollUpCanonicalPlanHierarchy(
        tx,
        taskId,
        userId,
        isReparenting ? existingTask.parentTaskId : null,
      );
    }

    if (
      updateTaskDto.assigneeId !== undefined &&
      existingTask.assigneeId !== updateTaskDto.assigneeId
    ) {
      if (updateTaskDto.assigneeId) {
        await this.publishTaskAssignedEvent(tx, {
          taskId,
          assigneeId: updateTaskDto.assigneeId as UserId,
          previousAssigneeId: (existingTask.assigneeId || undefined) as
            | UserId
            | undefined,
          organizationId,
          initiativeId: targetInitiativeId,
          projectId: resolvedProjectId,
        });
      } else if (existingTask.assigneeId) {
        await this.publishTaskUnassignedEvent(tx, {
          taskId,
          previousAssigneeId: existingTask.assigneeId as UserId,
          organizationId,
          initiativeId: targetInitiativeId,
          projectId: resolvedProjectId,
        });
      }
    }

    return {
      task: updated as TaskEntity,
      postCommit: {
        statusChange:
          statusChanged && newStatus
            ? { previousStatus: existingTask.status, newStatus }
            : undefined,
        updateOriginalArtifact,
      },
    };
  }

  /**
   * Runs the post-commit side effects produced by {@link updateInTransaction}.
   * Called by both the {@link update} wrapper and the proposal-approval flow
   * once their outer tx has committed, so the side-effect set lives in one
   * place. None of these are load-bearing for atomicity.
   */
  async runUpdatePostCommit(
    organizationId: OrganizationId,
    taskId: TaskId,
    postCommit: TaskUpdatePostCommit,
  ): Promise<void> {
    if (postCommit.statusChange) {
    }

    if (postCommit.updateOriginalArtifact) {
      await this.updateOriginalArtifactForRefinementOverwrites(
        organizationId,
        taskId,
      );
    }
  }

  @WithEventContext('TaskService')
  async remove(
    organizationId: OrganizationId,
    taskId: TaskId,
  ): Promise<TaskResponseDto> {
    // Set up event context
    const contextManager = EventContextManager.getInstance();
    const currentContext = contextManager.getCurrentContext();

    if (currentContext) {
      currentContext.organizationId = organizationId;
      currentContext.metadata = {
        ...currentContext.metadata,
        taskId,
      };
    }

    // First, verify the task exists
    const existingTask = await this.prisma.db.task.findFirst({
      where: { id: taskId, organizationId, archivedAt: null },
      select: {
        id: true,
        projectId: true,
        initiativeId: true,
        parentTaskId: true,
      },
    });
    if (!existingTask) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    const projectId = existingTask.projectId as ProjectId;
    const initiativeId = existingTask.initiativeId as InitiativeId | null;

    // Archive task and publish event in transaction
    const archivedTask = await this.prisma.$transaction(async (tx) => {
      await this.assertWorkItemWriteAllowed(tx, organizationId, projectId, [
        taskId,
      ]);
      const archived = await tx.task.update({
        where: {
          id: taskId,
        },
        data: {
          archivedAt: new Date(),
        },
      });

      await this.publishTaskArchivedEvent(tx, {
        taskId,
        archivedAt: archived.archivedAt ?? new Date(),
        organizationId,
        initiativeId,
        projectId,
      });

      await this.rollUpCanonicalPlanHierarchy(
        tx,
        null,
        undefined,
        existingTask.parentTaskId,
      );

      return archived;
    });

    const [response] = await this.mapTasksWithChildCounts(
      [archivedTask],
      organizationId,
      initiativeId,
      undefined,
      undefined,
      ALL_DECLARED_SECTIONS,
    );

    if (!response) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    return response;
  }

  async removeByOrganization(
    organizationId: OrganizationId,
    taskId: TaskId,
  ): Promise<TaskResponseDto> {
    return this.remove(organizationId, taskId);
  }

  /**
   * Transaction-aware soft-delete. Mirrors {@link remove} but runs the
   * archive write and the `task.archived` event on the caller's tx, so the
   * deletion is atomic with whatever the caller coordinates (e.g. a proposal
   * row flipping DRAFT → APPROVED). The `task.archived` event still drives
   * downstream cleanup (mentions, child handling) through its existing
   * consumers — consistent with the {@link enactUpdate}-via-updateInTransaction
   * pattern the proposal-approval flow already uses.
   */
  async removeInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: OrganizationId,
    taskId: TaskId,
    materializationId?: string,
  ): Promise<void> {
    const existingTask = await tx.task.findFirst({
      where: { id: taskId, organizationId, archivedAt: null },
      select: {
        id: true,
        projectId: true,
        initiativeId: true,
        parentTaskId: true,
      },
    });
    if (!existingTask) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    const projectId = existingTask.projectId as ProjectId;
    await this.assertWorkItemWriteAllowed(
      tx,
      organizationId,
      projectId,
      [taskId],
      materializationId,
    );
    const initiativeId = existingTask.initiativeId as InitiativeId | null;

    const archived = await tx.task.update({
      where: { id: taskId },
      data: { archivedAt: new Date() },
    });

    this.logger.log('[removeInTransaction] archived task', {
      taskId,
      organizationId,
      projectId,
    });

    await this.publishTaskArchivedEvent(tx, {
      taskId,
      archivedAt: archived.archivedAt ?? new Date(),
      organizationId,
      initiativeId,
      projectId,
    });

    await this.pruneDiagramGroupMembership(
      tx,
      organizationId,
      existingTask.parentTaskId,
      taskId,
      materializationId,
    );

    await this.rollUpCanonicalPlanHierarchy(
      tx,
      null,
      undefined,
      existingTask.parentTaskId,
    );
  }

  private graphGroupsSectionKey(
    typeKey: string,
    projectId: string,
  ): string | undefined {
    try {
      return (
        this.workItemTypeRegistry.getGraphCapability(typeKey, projectId)?.groups
          ?.sectionKey ?? undefined
      );
    } catch {
      return undefined;
    }
  }

  /**
   * Direct and materialized writes of a graph's groups section resolve
   * members against the graph's current children and re-parent children of
   * removed groups through the previously persisted value. Saved positions
   * are untouched.
   */
  /**
   * A monitor must select a kind its project-effective type declares, keep
   * that kind, and use only nodes and launch settings the kind allows.
   */
  private async assertMonitorNodesMatchKind(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: OrganizationId;
      projectId: ProjectId;
      monitorId: string | undefined;
      type: string;
      executionDefinitionContent: unknown;
      storedExecutionDefinitionContent?: unknown;
      storedStatus?: string;
    },
  ): Promise<void> {
    if (
      params.type !== WORK_ITEM_TYPE_KEYS.TaskMonitor ||
      params.executionDefinitionContent === undefined
    ) {
      return;
    }

    const effectiveKinds = this.workItemTypeRegistry.getDefinition(
      params.projectId,
      params.type,
    )?.definition.capabilities?.monitorKinds;
    await assertTaskMonitorMatchesKind({
      db: tx,
      organizationId: params.organizationId,
      projectId: params.projectId,
      monitorId: params.monitorId,
      kinds: effectiveKinds,
      roleByTypeKey: new Map(
        this.workItemTypeRegistry
          .getDefinitions(params.projectId)
          .map((summary) => [summary.definition.key, summary.definition.role]),
      ),
      executionDefinitionContent: params.executionDefinitionContent,
      storedExecutionDefinitionContent: params.storedExecutionDefinitionContent,
      storedStatus: params.storedStatus,
    });
  }

  /**
   * A save that points follow-ups at a Bug or Task proposal that has already
   * been decided (a user's own proposal is often approved as it is created)
   * settles them in the same write: CONVERTED when approved, plain OPEN when
   * rejected. The monitor row is held, so a decision recorded afterwards sees
   * this save and one recorded before is seen by it.
   */
  private async settleNewlyProposedFollowUps<
    Update extends { key: TaskSectionField; content: string | null },
  >(
    tx: Prisma.TransactionClient,
    organizationId: OrganizationId,
    monitorId: TaskId,
    updates: Update[],
    storedContent: string | null | undefined,
  ): Promise<Update[]> {
    const index = updates.findLastIndex(
      (update) => update.key === TASK_MONITOR_EXECUTION_DEFINITION_SECTION_KEY,
    );
    const content = updates[index]?.content;
    if (content === null || content === undefined) {
      return updates;
    }
    // Structural problems are reported by the section validator.
    const next = validateTaskMonitorExecutionDefinitionContent(content);
    if (!next.success || next.value.followUps === undefined) {
      return updates;
    }
    const stored = storedContent
      ? validateTaskMonitorExecutionDefinitionContent(storedContent)
      : undefined;

    const settled = await settleProposedTaskMonitorFollowUps({
      tx,
      organizationId,
      stored: stored?.success ? (stored.value.followUps ?? []) : [],
      next: next.value.followUps,
    });
    if (settled.settledIds.length === 0) {
      return updates;
    }

    this.logger.log('Settled follow-ups pointed at a decided proposal', {
      monitorId,
      followUpIds: settled.settledIds,
    });
    const settledContent = JSON.stringify({
      ...next.value,
      followUps: settled.followUps,
    });
    return updates.map((update, position) =>
      position === index ? { ...update, content: settledContent } : update,
    );
  }

  private async reconcileDiagramGroupsUpdate(
    tx: Prisma.TransactionClient,
    organizationId: OrganizationId,
    graphId: TaskId,
    sectionKey: string,
    updates: Array<{ key: TaskSectionField; content: string | null }>,
  ): Promise<Array<{ key: TaskSectionField; content: string | null }>> {
    const update = updates.find((candidate) => candidate.key === sectionKey);
    if (!update || update.content === null) return updates;
    const parsed = parseDiagramGroupsContent(update.content);
    if (!parsed.success) {
      throw new BadRequestException(
        `Invalid Diagram groups: ${parsed.message}`,
      );
    }
    const previousSection = await tx.taskSection.findFirst({
      where: { taskId: graphId, key: sectionKey },
      select: { materializedMarkdown: true },
    });
    const previous = previousSection?.materializedMarkdown
      ? parseDiagramGroupsContent(previousSection.materializedMarkdown)
      : null;
    const reconciled = reconcileDiagramGroups(parsed.value, {
      previous: previous?.success ? previous.value : null,
    });
    const elements = await tx.task.findMany({
      where: { parentTaskId: graphId, organizationId, archivedAt: null },
      select: { id: true },
    });
    const issues = validateDiagramGroups(
      reconciled,
      new Set(elements.map((element) => `existing:${element.id}`)),
    );
    if (issues.length > 0) {
      throw new BadRequestException(
        `Invalid Diagram groups: ${formatDiagramGroupsIssues(issues)}`,
      );
    }
    return updates.map((candidate) =>
      candidate === update
        ? { ...candidate, content: JSON.stringify(reconciled) }
        : candidate,
    );
  }

  /** Membership belongs to the placement, so removing it prunes its groups. */
  private async pruneDiagramGroupMembership(
    tx: Prisma.TransactionClient,
    organizationId: OrganizationId,
    graphId: string | null,
    elementId: string,
    materializationId?: string,
  ): Promise<void> {
    if (!graphId) return;
    const graph = await tx.task.findFirst({
      where: { id: graphId, organizationId, archivedAt: null },
      select: { type: true, projectId: true },
    });
    const sectionKey = graph
      ? this.graphGroupsSectionKey(graph.type, graph.projectId)
      : undefined;
    if (!sectionKey) return;
    const section = await tx.taskSection.findFirst({
      where: { taskId: graphId, key: sectionKey },
      select: { materializedMarkdown: true },
    });
    if (!section?.materializedMarkdown) return;
    const parsed = parseDiagramGroupsContent(section.materializedMarkdown);
    if (!parsed.success) return;
    const removed = new Set([`existing:${elementId}`]);
    if (
      !parsed.value.groups.some((group) =>
        group.members.some((member) =>
          removed.has(diagramGroupMemberKey(member)),
        ),
      )
    ) {
      return;
    }
    await this.applySectionUpdatesInTransaction(
      tx,
      organizationId,
      graphId as TaskId,
      [
        {
          key: sectionKey,
          content: JSON.stringify(
            reconcileDiagramGroups(parsed.value, {
              removedMemberKeys: removed,
            }),
          ),
        },
      ],
      { materializationId },
    );
  }

  private async assertWorkItemWriteAllowed(
    tx: Prisma.TransactionClient,
    organizationId: OrganizationId,
    projectId: ProjectId,
    workItemIds: readonly string[],
    materializationId?: string,
    typeKey?: string,
  ): Promise<void> {
    if (workItemIds.length === 0 && !typeKey) return;
    await withApiSpan('work_item.write.advisory_lock', () =>
      tx.$queryRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${organizationId}:${projectId}`}, 0))::text AS "lockAcquired"`,
      ),
    );
    if (materializationId) {
      const intents = await tx.workItemChangeSetMaterialization.findMany({
        where: {
          organizationId,
          projectId,
          id: materializationId,
        },
        select: {
          id: true,
          status: true,
        },
      });
      const owner = intents.find((intent) => intent.id === materializationId);
      if (owner?.status !== 'APPLYING') {
        throw new ConflictException(
          'Work-item change-set write is not owned by the active materialization.',
        );
      }
    }
    if (typeKey) {
      const execution = await tx.workItemTypeCascadeExecution.findFirst({
        where: {
          organizationId,
          projectId,
          typeKey,
          state: { not: WorkItemTypeCascadeExecutionState.COMPLETED },
        },
        select: { id: true },
      });
      if (execution) {
        throw new ConflictException(
          `Work-item type '${typeKey}' is frozen while its cascade deletion is pending.`,
        );
      }
    }
  }

  // Adapter methods for unified work item interface compatibility

  /**
   * Find task by ID without requiring initiative ID
   * Adapter method for unified refinement system
   */
  async findOneForAdapter(
    taskId: string,
    organizationId: OrganizationId,
  ): Promise<TaskResponseDto | null> {
    const task = await this.prisma.db.task.findFirst({
      where: restrictTaskWhere({
        id: taskId,
        organizationId,
        archivedAt: null,
      }),
    });

    if (!task) {
      return null;
    }

    const [response] = await this.mapTasksWithChildCounts(
      [task],
      organizationId,
      task.initiativeId,
      undefined,
      undefined,
      ALL_DECLARED_SECTIONS,
    );

    return response ?? null;
  }

  /**
   * Update task without requiring initiative ID
   * Adapter method for unified refinement system
   */
  @WithEventContext('TaskService')
  async updateForAdapter(
    taskId: TaskId,
    updatesInput: TaskUpdateInput,
    organizationId: OrganizationId,
    userId?: UserId,
  ): Promise<TaskResponseDto> {
    let updates = updatesInput;
    // Set up event context
    const contextManager = EventContextManager.getInstance();
    const currentContext = contextManager.getCurrentContext();

    if (currentContext) {
      currentContext.organizationId = organizationId;
      if (userId) {
        currentContext.userId = userId;
      }
      currentContext.metadata = {
        ...currentContext.metadata,
        taskId,
      };
    }

    // First, verify the task exists
    const existingTask = await this.findOne(
      organizationId,
      taskId,
      false,
      false,
      true,
    );
    if (!existingTask) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    // This path permits a genuine type change, so a provided type must be
    // asserted active for the project before resolveTaskType (which now
    // preserves it verbatim) lets it reach the section/parentage accessors.
    // An unknown/archived key throws the named-types error here rather than the
    // registry snapshot-miss further down. A re-parent with no type change
    // leaves the existing persisted type untouched.
    if (updates.type !== undefined && existingTask.projectId) {
      this.workItemTypeRegistry.assertTypeActive(
        updates.type as string,
        existingTask.projectId as ProjectId,
      );
    }

    const targetTaskType = this.resolveTaskType(
      (updates.type as WorkItemTypeKey | undefined) ?? existingTask.type,
    );
    const isChangingTaskType =
      updates.type !== undefined &&
      targetTaskType !== this.resolveTaskType(existingTask.type);
    const taskProjectId = existingTask.projectId as ProjectId;
    const sectionUpdates = this.buildTaskSectionUpdatesFromInput(
      taskProjectId,
      updates.sections,
      targetTaskType,
    );
    const updateOriginalArtifact = this.shouldUpdateOriginalArtifactFromSource(
      updates.sectionUpdateSource,
    );

    if (sectionUpdates.length > 0) {
      const {
        sections,
        sectionUpdateSource: _sectionUpdateSource,
        ...nonSectionUpdates
      } = updates;

      if (Object.keys(nonSectionUpdates).length === 0) {
        return this.applySectionUpdates(
          organizationId,
          taskId,
          sectionUpdates,
          {
            updateOriginalArtifact,
            taskTypeOverride: targetTaskType,
          },
        );
      }

      await this.applySectionUpdates(organizationId, taskId, sectionUpdates, {
        updateOriginalArtifact,
        taskTypeOverride: targetTaskType,
      });
      updates = nonSectionUpdates;
    }

    const updateSnapshot = buildTaskEventUpdateSnapshot(
      updates as UpdateTaskDto,
    );
    const statusChanged =
      updates.status !== undefined && existingTask.status !== updates.status;
    const newStatus = statusChanged ? updates.status : undefined;

    if (updates.parentTaskId !== undefined && updates.parentTaskId === taskId) {
      throw new BadRequestException('Task cannot be its own parent.');
    }

    const targetInitiativeId =
      (updates.initiativeId as InitiativeId | undefined) ??
      (existingTask.initiativeId as InitiativeId);

    if (
      currentContext &&
      updates.initiativeId &&
      updates.initiativeId !== existingTask.initiativeId
    ) {
      currentContext.metadata = {
        ...currentContext.metadata,
        initiativeId: targetInitiativeId,
      };
    }

    if (updates.parentTaskId !== undefined || isChangingTaskType) {
      const targetParentTaskId =
        updates.parentTaskId !== undefined
          ? updates.parentTaskId
          : existingTask.parentTaskId;
      if (targetParentTaskId) {
        await this.validateParentTaskOwnership(
          organizationId,
          targetParentTaskId as TaskId,
          targetTaskType,
          existingTask.projectId as ProjectId,
        );
      } else {
        this.workItemParentageValidator.assertValid({
          childType: targetTaskType,
          parentEntityType: null,
          parentType: null,
          projectId: existingTask.projectId as ProjectId,
        });
      }
    }

    if (
      updates.initiativeId &&
      updates.initiativeId !== existingTask.initiativeId
    ) {
      const targetInitiative = await this.prisma.db.initiative.findFirst({
        where: { id: targetInitiativeId, organizationId },
        select: { id: true },
      });

      if (!targetInitiative) {
        throw new NotFoundException(
          `Initiative with ID ${targetInitiativeId} not found in this organization.`,
        );
      }
    }

    // Build update data, filtering out undefined values
    const updateData: Prisma.TaskUncheckedUpdateInput = {};
    if (updates.name !== undefined) updateData.name = updates.name;
    if (updates.status !== undefined) updateData.status = updates.status;
    if (updates.priority !== undefined) updateData.priority = updates.priority;
    if (updates.assigneeId !== undefined)
      updateData.assigneeId = updates.assigneeId;
    if (updates.initiativeId !== undefined)
      updateData.initiativeId = updates.initiativeId;
    if (updates.parentTaskId !== undefined)
      updateData.parentTaskId = updates.parentTaskId;
    if (updates.dueDate !== undefined)
      updateData.dueDate = updates.dueDate ? new Date(updates.dueDate) : null;
    if (updates.type !== undefined) {
      updateData.type = this.resolveTaskType(updates.type);
    }

    // Update task and publish events in transaction
    const updatedTask = await this.prisma.$transaction(async (tx) => {
      await this.assertWorkItemWriteAllowed(
        tx,
        organizationId,
        taskProjectId,
        [taskId],
        undefined,
        targetTaskType,
      );
      if (
        (updates.parentTaskId !== undefined || isChangingTaskType) &&
        this.isBuiltInTest({ type: targetTaskType, projectId: taskProjectId })
      ) {
        const current = await tx.task.findFirstOrThrow({
          where: { id: taskId, organizationId, archivedAt: null },
          select: { parentTaskId: true, status: true, type: true },
        });
        const parentId =
          updates.parentTaskId === undefined
            ? current.parentTaskId
            : updates.parentTaskId;
        if (parentId) {
          await assertTestSuiteCapacity(
            {
              db: tx,
              registry: this.workItemTypeRegistry,
              organizationId,
              projectId: taskProjectId,
            },
            {
              childType: targetTaskType,
              childStatus: updates.status ?? current.status,
              parentId,
              previousParentId:
                current.type === targetTaskType ? current.parentTaskId : null,
              field: 'parentTaskId',
              operation: 'move',
            },
          );
        }
      }
      const updated = await tx.task.update({
        where: {
          id: taskId,
        },
        data: updateData,
      });

      if (
        updates.type !== undefined &&
        this.resolveTaskType(updates.type) !==
          this.resolveTaskType(existingTask.type)
      ) {
        await this.ensureTaskSectionProfile(
          tx,
          taskId,
          this.resolveTaskType(updates.type),
          taskProjectId,
        );
      }

      const projectId = existingTask.initiative?.originatingProjectId;
      if (!projectId) {
        throw new BadRequestException(
          `Task ${taskId} is missing originating project data.`,
        );
      }

      await this.publishTaskUpdatedEvent(tx, {
        taskId,
        update: updateSnapshot,
        organizationId,
        initiativeId: (updated.initiativeId ?? null) as InitiativeId | null,
        projectId: projectId,
        userId,
      });

      // Check for status change and publish separate event
      if (statusChanged && newStatus) {
        // Fetch originatingProjectId from initiative if present
        const initiative = updated.initiativeId
          ? await tx.initiative.findUnique({
              where: { id: updated.initiativeId },
              select: { originatingProjectId: true },
            })
          : null;

        await this.publishTaskStatusChangedEvent(tx, {
          taskId,
          previousStatus: existingTask.status,
          newStatus,
          organizationId,
          initiativeId: (updated.initiativeId ?? null) as InitiativeId | null,
          projectId: projectId,
          originatingProjectId:
            (initiative?.originatingProjectId as ProjectId) || null,
          userId,
        });

        if (
          existingTask.status === WorkStatus.Generated &&
          this.acceptsGeneratedItem(
            targetTaskType,
            newStatus,
            existingTask.projectId as ProjectId,
          )
        ) {
          await this.createArtifactOnAcceptance(
            { ...updated, type: updated.type as WorkItemTypeKey },
            organizationId,
            projectId,
            tx,
          );
        }
      }

      const formerParentTaskId =
        updates.parentTaskId !== undefined &&
        updates.parentTaskId !== existingTask.parentTaskId
          ? (existingTask.parentTaskId ?? null)
          : undefined;
      if ((statusChanged && newStatus) || formerParentTaskId !== undefined) {
        await this.rollUpCanonicalPlanHierarchy(
          tx,
          taskId,
          userId,
          formerParentTaskId,
        );
      }

      // Check for assignment change and publish separate event
      if (
        updates.assigneeId !== undefined &&
        existingTask.assigneeId !== updates.assigneeId
      ) {
        if (updates.assigneeId) {
          await this.publishTaskAssignedEvent(tx, {
            taskId,
            assigneeId: updates.assigneeId as UserId,
            previousAssigneeId: (existingTask.assigneeId || undefined) as
              | UserId
              | undefined,
            organizationId,
            initiativeId: (updated.initiativeId ?? null) as InitiativeId | null,
            projectId: projectId,
          });
        } else if (existingTask.assigneeId) {
          await this.publishTaskUnassignedEvent(tx, {
            taskId,
            previousAssigneeId: existingTask.assigneeId as UserId,
            organizationId,
            initiativeId: (updated.initiativeId ?? null) as InitiativeId | null,
            projectId: projectId,
          });
        }
      }

      return updated;
    });

    if (statusChanged && newStatus) {
    }

    const [response] = await this.mapTasksWithChildCounts(
      [updatedTask],
      organizationId,
      updatedTask.initiativeId as InitiativeId,
      undefined,
      undefined,
      ALL_DECLARED_SECTIONS,
    );

    if (!response) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    return response;
  }

  async updateByOrganization(
    organizationId: OrganizationId,
    taskId: TaskId,
    updateTaskDto: UpdateTaskDto,
    userId?: UserId,
  ): Promise<TaskResponseDto> {
    const task = await this.prisma.db.task.findFirst({
      where: { id: taskId, organizationId, archivedAt: null },
      select: { initiativeId: true },
    });

    if (!task) {
      throw new NotFoundException(`Task with ID ${taskId} not found.`);
    }

    return this.update(
      organizationId,
      task.initiativeId as InitiativeId | null,
      taskId,
      updateTaskDto,
      userId,
    );
  }

  /**
   * Find all tasks by organization (for bulk operations)
   * Adapter method for unified refinement system
   */
  async findAllByOrganizationForAdapter(
    organizationId: OrganizationId,
    filters?: {
      statuses?: TaskResponseDto['status'][];
      priority?: string;
      assigneeId?: string;
      parentTaskId?: string | null;
      parentTaskIds?: TaskId[];
      includeDescendants?: boolean;
      includeTrackedEntities?: boolean;
      includeTrackedWorkSummary?: boolean;
      page?: number;
      limit?: number;
      includeDesignDocCounts?: boolean;
      includeAgentSessionCounts?: boolean;
      includeServiceRelations?: boolean;
      includeEdges?: boolean;
      userToken?: string | null;
      edgeTypes?: RelationshipType[];
      relatedEntityId?: string;
      includeSamePart?: boolean;
      statusMeaning?: WorkItemStatusMeaningKind;
      relatedEntityType?: AgentEdgeEndpointEntityType;
      initiativeId?: InitiativeId;
      projectId?: ProjectId;
      includeSectionKeys?: string[];
      taskIds?: TaskId[];
      taskType?: string;
      sortBy?:
        | 'createdAt'
        | 'updatedAt'
        | 'title'
        | 'status'
        | 'priority'
        | 'completedAt';
      sortDir?: 'asc' | 'desc';
    },
  ): Promise<TaskResponseDto[]> {
    const trackedProjections: TrackedGoalProjections = {
      includeTrackedEntities: filters?.includeTrackedEntities !== false,
      includeTrackedWorkSummary: filters?.includeTrackedWorkSummary === true,
    };
    const requestedTaskIds = filters?.taskIds
      ? this.validateUuidFilterList('taskIds', filters.taskIds, 200)
      : undefined;
    const requestedParentTaskIds = filters?.parentTaskIds
      ? this.validateUuidFilterList('parentTaskIds', filters.parentTaskIds, 200)
      : undefined;
    const page = Math.max(filters?.page ?? 1, 1);
    const defaultLimit = Math.max(50, requestedTaskIds?.length ?? 0);
    const limit = Math.min(Math.max(filters?.limit ?? defaultLimit, 1), 500);
    const skip = (page - 1) * limit;
    const relatedTaskIds = await this.resolveRelatedTaskIds(
      organizationId,
      filters?.projectId,
      filters?.relatedEntityId,
      filters?.relatedEntityType,
      filters?.edgeTypes,
      filters?.userToken,
      filters?.includeSamePart,
    );
    const candidateTaskIds = relatedTaskIds
      ? requestedTaskIds
        ? requestedTaskIds.filter((taskId) => relatedTaskIds.has(taskId))
        : [...relatedTaskIds]
      : requestedTaskIds;

    const where: Prisma.TaskWhereInput = {
      organizationId,
      archivedAt: null,
    };

    if (filters?.projectId) {
      where.projectId = filters.projectId;
    }
    if (filters?.initiativeId) {
      where.initiativeId = filters.initiativeId;
    }
    if (filters?.statuses && filters.statuses.length > 0) {
      where.status = { in: filters.statuses };
    }
    if (candidateTaskIds) {
      where.id = { in: candidateTaskIds };
    }
    if (filters?.priority) where.priority = filters.priority as TaskPriority;
    if (filters?.assigneeId) where.assigneeId = filters.assigneeId;
    if ('parentTaskId' in (filters || {})) {
      const rootId = filters?.parentTaskId;
      if (filters?.includeDescendants && rootId != null && filters?.projectId) {
        this.logger.debug(
          '[findAllByOrganizationForAdapter] resolving feature subtree for includeDescendants',
          { organizationId, rootId, projectId: filters.projectId },
        );
        const subtreeIds = await this.resolveFeatureSubtreeIds(
          filters.projectId as ProjectId,
          rootId as string,
        );
        where.parentTaskId = { in: subtreeIds } as Prisma.StringNullableFilter;
      } else {
        where.parentTaskId = rootId ?? null;
      }
    }
    if (requestedParentTaskIds) {
      if ('parentTaskId' in (filters || {}) || filters?.includeDescendants) {
        throw new BadRequestException(
          'parentTaskIds is mutually exclusive with parentTaskId and includeDescendants.',
        );
      }
      where.parentTaskId = { in: requestedParentTaskIds };
    }
    if (filters?.taskType) {
      where.type = filters.taskType;
    }
    if (
      filters?.taskType === WORK_ITEM_TYPE_KEYS.Test &&
      filters.parentTaskId
    ) {
      where.status = {
        ...(filters.statuses?.length ? { in: filters.statuses } : {}),
        not: WorkStatus.Archived,
      };
    }

    const sortBy = filters?.sortBy ?? 'createdAt';
    const sortDir = filters?.sortDir ?? 'desc';
    const completionOrder = sortBy === 'completedAt';
    if (filters?.includeSamePart || filters?.statusMeaning || completionOrder) {
      where.AND = [{ status: { not: 'ARCHIVED' } }];
    }
    const selection = await this.selectTaskListPage(
      where,
      filters?.statusMeaning,
      completionOrder,
      sortDir,
      skip,
      limit,
    );
    const prismaSortBy =
      sortBy === 'title' ? 'name' : completionOrder ? 'createdAt' : sortBy;

    const taskInclude = this.buildTaskInclude(organizationId, {
      includeDesignDocCounts: filters?.includeDesignDocCounts,
      includeServiceRelations: filters?.includeServiceRelations,
    });

    const findManyArgs: Prisma.TaskFindManyArgs = {
      where: selection?.where ?? restrictTaskWhere(where),
      orderBy: [{ [prismaSortBy]: sortDir }, { id: sortDir }],
      skip: selection ? 0 : skip,
      take: limit,
    };
    if (taskInclude) {
      findManyArgs.include = taskInclude;
    }

    const tasks = (await this.prisma.db.task.findMany(
      findManyArgs as any,
    )) as TaskWithCountsAndRelations[];

    const designDocCountsMap = filters?.includeDesignDocCounts
      ? await this.buildDesignDocCountsMapForTaskIds(
          organizationId,
          tasks.map((t) => t.id),
        )
      : undefined;
    const agentSessionCountsMap = filters?.includeAgentSessionCounts
      ? await this.buildAgentSessionCountsMap(
          organizationId,
          tasks.map((t) => t.id),
        )
      : undefined;
    const edgesMap =
      filters?.includeEdges && filters?.projectId
        ? await this.buildGraphGatedTaskEdgesMap(
            organizationId,
            filters.projectId,
            tasks,
            filters?.userToken ?? null,
            filters?.edgeTypes,
          )
        : undefined;
    const goalTaskIds =
      trackedProjections.includeTrackedEntities ||
      trackedProjections.includeTrackedWorkSummary
        ? tasks
            .filter((t) => t.type === WORK_ITEM_TYPE_KEYS.Goal)
            .map((t) => t.id)
        : [];
    const trackedRowsByGoal =
      goalTaskIds.length > 0 && filters?.projectId && filters?.userToken
        ? await this.loadTrackedTaskRowsByGoal(
            organizationId,
            filters.projectId,
            goalTaskIds,
            filters.userToken,
            trackedProjections,
          )
        : undefined;

    const responses = await this.mapMixedInitiativeTasksWithChildCounts(
      tasks,
      organizationId,
      designDocCountsMap,
      agentSessionCountsMap,
      filters?.includeSectionKeys,
      edgesMap,
      trackedRowsByGoal,
      trackedProjections,
    );
    return this.applyCompletionPage(responses, selection);
  }

  private async selectTaskListPage(
    where: Prisma.TaskWhereInput,
    statusMeaning: WorkItemStatusMeaningKind | undefined,
    completionOrder: boolean,
    direction: 'asc' | 'desc',
    skip: number,
    limit: number,
  ) {
    if (!statusMeaning && !completionOrder) {
      return undefined;
    }

    const candidates = await this.prisma.db.task.findMany({
      where: restrictTaskWhere(where),
      select: {
        id: true,
        status: true,
        projectId: true,
        type: true,
        createdAt: true,
      },
    });
    const matching = statusMeaning
      ? candidates.filter(
          (row) =>
            this.findStatusDefinition(row)?.meaning?.kind === statusMeaning,
        )
      : candidates;

    if (!completionOrder) {
      where.id = { in: matching.map(({ id }) => id) };
      return undefined;
    }

    const completed = new Map<string, Date>();
    const byId = new Map<string, (typeof matching)[number]>(
      matching.map((row) => [row.id, row]),
    );
    if (matching.length > 0) {
      const events = await this.prisma.db.outboxEvent.findMany({
        where: {
          aggregateId: { in: [...byId.keys()] },
          eventType: EVENT_TYPES.TASK.STATUS_CHANGED,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { aggregateId: true, createdAt: true, payload: true },
      });
      for (const event of events) {
        const row = byId.get(event.aggregateId);
        if (!row || completed.has(row.id)) {
          continue;
        }
        const status = taskStatusTransition.safeParse(event.payload);
        if (!status.success) {
          this.logger.warn('Unreadable task status transition', {
            taskId: row.id,
            issues: status.error.issues,
          });
          continue;
        }
        const { previousStatus, newStatus } = status.data;
        if (
          this.findStatusDefinition({ ...row, status: newStatus })?.meaning
            ?.kind === 'COMPLETED' &&
          this.findStatusDefinition({ ...row, status: previousStatus })?.meaning
            ?.kind !== 'COMPLETED'
        ) {
          completed.set(row.id, event.createdAt);
        }
      }
    }

    const sign = direction === 'asc' ? 1 : -1;
    matching.sort((left, right) => {
      const leftCompletion = completed.get(left.id);
      const rightCompletion = completed.get(right.id);
      if (Boolean(leftCompletion) !== Boolean(rightCompletion)) {
        return leftCompletion ? -1 : 1;
      }
      const byDate =
        leftCompletion && rightCompletion
          ? leftCompletion.getTime() - rightCompletion.getTime()
          : left.createdAt.getTime() - right.createdAt.getTime();
      return sign * (byDate || left.id.localeCompare(right.id));
    });
    const ids = matching.slice(skip, skip + limit).map(({ id }) => id);
    return {
      ids,
      completed,
      where: restrictTaskWhere({ ...where, id: { in: ids } }),
    };
  }

  private applyCompletionPage(
    items: TaskResponseDto[],
    selection: Awaited<ReturnType<TaskService['selectTaskListPage']>>,
  ): TaskResponseDto[] {
    if (!selection) {
      return items;
    }
    const byId = new Map(items.map((item) => [item.id, item]));
    return selection.ids.flatMap((id) => {
      const item = byId.get(id);
      return item
        ? [
            {
              ...item,
              completedAt: selection.completed.get(id)?.toISOString() ?? null,
            },
          ]
        : [];
    });
  }

  private validateUuidFilterList<T extends string>(
    field: string,
    ids: T[],
    maxItems: number,
  ): T[] {
    if (ids.length === 0) {
      throw new BadRequestException(`${field} must contain at least one UUID`);
    }
    if (ids.length > maxItems) {
      throw new BadRequestException(
        `${field} may contain at most ${maxItems} UUIDs`,
      );
    }
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException(`${field} must contain unique UUIDs`);
    }

    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    for (const id of ids) {
      if (!uuidPattern.test(id)) {
        throw new BadRequestException(`${field} contains invalid UUID: ${id}`);
      }
    }

    return ids;
  }

  private toTaskDependencyResponse(
    dependency: TaskDependencyEntity,
  ): TaskDependencyResponseDto {
    return {
      id: dependency.id,
      dependentTaskId: dependency.dependentTaskId,
      dependencyTaskId: dependency.dependencyTaskId,
      relationType: dependency.relationType,
      sourceType: dependency.sourceType,
      createdById: dependency.createdById ?? undefined,
      reason: dependency.reason ?? undefined,
      createdAt: dependency.createdAt.toISOString(),
      updatedAt: dependency.updatedAt.toISOString(),
    };
  }

  private async loadTaskDependencyContext(
    organizationId: OrganizationId,
    taskId: TaskId,
  ): Promise<{
    taskId: TaskId;
    initiativeId: InitiativeId | null;
    projectId: ProjectId;
  }> {
    const task = await this.prisma.db.task.findFirst({
      where: {
        id: taskId,
        organizationId,
        archivedAt: null,
      },
      select: {
        id: true,
        initiativeId: true,
        projectId: true,
      },
    });

    if (!task) {
      throw new NotFoundException(`Task ${taskId} not found`);
    }

    return {
      taskId: task.id,
      initiativeId: task.initiativeId,
      projectId: task.projectId as ProjectId,
    };
  }

  private async assertNoCircularDependency(params: {
    organizationId: OrganizationId;
    projectId: ProjectId;
    dependentTaskId: TaskId;
    dependencyTaskId: TaskId;
    excludeDependencyIds?: string[];
  }): Promise<void> {
    if (params.dependentTaskId === params.dependencyTaskId) {
      throw new BadRequestException('Task cannot depend on itself');
    }

    const existingDependencies = await this.prisma.db.taskDependency.findMany({
      where: {
        ...(params.excludeDependencyIds?.length
          ? { id: { notIn: params.excludeDependencyIds } }
          : {}),
        dependentTask: {
          organizationId: params.organizationId,
          projectId: params.projectId,
          archivedAt: null,
        },
        dependencyTask: {
          organizationId: params.organizationId,
          projectId: params.projectId,
          archivedAt: null,
        },
      },
      select: {
        dependentTaskId: true,
        dependencyTaskId: true,
      },
    });

    const adjacency = new Map<string, Set<string>>();
    for (const dependency of existingDependencies) {
      const list =
        adjacency.get(dependency.dependentTaskId) ?? new Set<string>();
      list.add(dependency.dependencyTaskId);
      adjacency.set(dependency.dependentTaskId, list);
    }

    const newEdge = adjacency.get(params.dependentTaskId) ?? new Set<string>();
    newEdge.add(params.dependencyTaskId);
    adjacency.set(params.dependentTaskId, newEdge);

    const visited = new Set<string>();
    const stack: string[] = [params.dependencyTaskId];
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) {
        continue;
      }
      if (current === params.dependentTaskId) {
        throw new BadRequestException('Circular dependency detected');
      }
      if (visited.has(current)) {
        continue;
      }
      visited.add(current);
      const neighbors = adjacency.get(current);
      if (neighbors) {
        for (const next of neighbors) {
          if (!visited.has(next)) {
            stack.push(next);
          }
        }
      }
    }
  }

  async listDependenciesByOrganization(
    organizationId: OrganizationId,
    taskId: TaskId,
  ): Promise<TaskDependencyResponseDto[]> {
    await this.loadTaskDependencyContext(organizationId, taskId);

    const dependencies = await this.prisma.db.taskDependency.findMany({
      where: {
        dependentTaskId: taskId,
        dependentTask: {
          organizationId,
          archivedAt: null,
        },
      },
      orderBy: {
        createdAt: 'asc',
      },
    });

    return dependencies.map((dependency) =>
      this.toTaskDependencyResponse(dependency),
    );
  }

  async listDependenciesForInitiative(
    organizationId: OrganizationId,
    initiativeId: InitiativeId,
  ): Promise<TaskDependencyResponseDto[]> {
    const dependencies = await this.prisma.db.taskDependency.findMany({
      where: {
        dependentTask: {
          organizationId,
          initiativeId,
          archivedAt: null,
        },
        dependencyTask: {
          organizationId,
          archivedAt: null,
        },
      },
      orderBy: {
        createdAt: 'asc',
      },
    });

    return dependencies.map((dependency) =>
      this.toTaskDependencyResponse(dependency),
    );
  }

  async applyInferredDependenciesForTask(
    organizationId: OrganizationId,
    initiativeId: InitiativeId | null,
    targetTaskId: TaskId,
    params: {
      newDependencies: Array<{
        dependentTaskId: TaskId;
        dependencyTaskId: TaskId;
        relationType: TaskDependencyRelationType;
        reason?: string | null;
      }>;
      updatedDependencies: Array<{
        originalDependentTaskId: TaskId;
        originalDependencyTaskId: TaskId;
        newDependencyTaskId: TaskId;
        reason?: string | null;
      }>;
    },
  ): Promise<void> {
    const { newDependencies, updatedDependencies } = params;
    if (!newDependencies.length && !updatedDependencies.length) {
      return;
    }

    const targetContext = await this.loadTaskDependencyContext(
      organizationId,
      targetTaskId,
    );

    let dependenciesToReplace: Array<{
      id: string;
      dependentTaskId: string;
      dependencyTaskId: string;
    }> = [];

    if (updatedDependencies.length) {
      const dependentIds = Array.from(
        new Set(updatedDependencies.map((dep) => dep.originalDependentTaskId)),
      );
      const dependencyIds = Array.from(
        new Set(updatedDependencies.map((dep) => dep.originalDependencyTaskId)),
      );

      dependenciesToReplace = await this.prisma.db.taskDependency.findMany({
        where: {
          dependentTaskId: { in: dependentIds },
          dependencyTaskId: { in: dependencyIds },
          dependentTask: {
            organizationId,
            archivedAt: null,
          },
          dependencyTask: {
            organizationId,
            archivedAt: null,
          },
        },
        select: {
          id: true,
          dependentTaskId: true,
          dependencyTaskId: true,
        },
      });

      const existingByKey = new Map(
        dependenciesToReplace.map((dep) => [
          `${dep.dependentTaskId}|${dep.dependencyTaskId}`,
          dep,
        ]),
      );
      const missingUpdates = updatedDependencies.filter(
        (dep) =>
          !existingByKey.has(
            `${dep.originalDependentTaskId}|${dep.originalDependencyTaskId}`,
          ),
      );

      if (missingUpdates.length) {
        throw new BadRequestException(
          `Inferred dependency updates include unknown edges: ${missingUpdates.length}`,
        );
      }
    }

    const inferredDependencies = [
      ...newDependencies,
      ...updatedDependencies.flatMap((dep) => [
        {
          dependentTaskId: dep.originalDependentTaskId,
          dependencyTaskId: dep.newDependencyTaskId,
          relationType: TaskDependencyRelationType.DEPENDS_ON,
          reason: dep.reason ?? undefined,
        },
        {
          dependentTaskId: dep.newDependencyTaskId,
          dependencyTaskId: dep.originalDependencyTaskId,
          relationType: TaskDependencyRelationType.DEPENDS_ON,
          reason: dep.reason ?? undefined,
        },
      ]),
    ];

    if (inferredDependencies.length && !initiativeId) {
      this.logger.debug(
        `Skipping ${inferredDependencies.length} inferred dependencies for task ${targetTaskId} — no initiativeId`,
      );
    }
    if (inferredDependencies.length && initiativeId) {
      const targetTaskIds = Array.from(
        new Set([
          targetTaskId,
          ...updatedDependencies.map((dep) => dep.newDependencyTaskId),
        ]),
      );

      await this.applyInferredDependenciesByInitiative(
        organizationId,
        initiativeId,
        {
          targetTaskIds,
          dependencies: inferredDependencies,
        },
      );
    }

    if (dependenciesToReplace.length) {
      await this.prisma.db.taskDependency.deleteMany({
        where: {
          id: { in: dependenciesToReplace.map((dep) => dep.id) },
        },
      });
    }
  }

  async applyInferredDependenciesByInitiative(
    organizationId: OrganizationId,
    initiativeId: InitiativeId,
    params: {
      targetTaskIds: TaskId[];
      dependencies: Array<{
        dependentTaskId: TaskId;
        dependencyTaskId: TaskId;
        relationType: TaskDependencyRelationType;
        reason?: string | null;
      }>;
    },
  ): Promise<TaskDependencyResponseDto[]> {
    if (!params.dependencies.length || !params.targetTaskIds.length) {
      return [];
    }

    const initiative = await this.prisma.db.initiative.findFirst({
      where: {
        id: initiativeId,
        organizationId,
      },
      select: {
        originatingProjectId: true,
      },
    });

    if (!initiative) {
      throw new NotFoundException(
        `Initiative ${initiativeId} not found for dependency inference.`,
      );
    }

    if (!initiative.originatingProjectId) {
      throw new BadRequestException(
        `Initiative ${initiativeId} is missing originating project data.`,
      );
    }

    const projectId = initiative.originatingProjectId as ProjectId;

    const tasks = await this.prisma.db.task.findMany({
      where: {
        organizationId,
        initiativeId,
        archivedAt: null,
      },
      select: {
        id: true,
      },
    });

    const taskIdSet = new Set(
      tasks.map((task) => task.id as unknown as TaskId),
    );
    const targetTaskSet = new Set(
      params.targetTaskIds.filter((taskId) => taskIdSet.has(taskId)),
    );

    if (!targetTaskSet.size) {
      return [];
    }

    const invalidEdges: Array<{
      dependentTaskId: TaskId;
      dependencyTaskId: TaskId;
    }> = [];
    const candidateEdges = new Map<
      string,
      (typeof params.dependencies)[number]
    >();

    for (const dependency of params.dependencies) {
      const { dependentTaskId, dependencyTaskId } = dependency;

      if (
        !taskIdSet.has(dependentTaskId) ||
        !taskIdSet.has(dependencyTaskId) ||
        dependentTaskId === dependencyTaskId
      ) {
        invalidEdges.push({ dependentTaskId, dependencyTaskId });
        continue;
      }

      if (
        !targetTaskSet.has(dependentTaskId) &&
        !targetTaskSet.has(dependencyTaskId)
      ) {
        continue;
      }

      const key = `${dependentTaskId}|${dependencyTaskId}`;
      if (!candidateEdges.has(key)) {
        candidateEdges.set(key, dependency);
      }
    }

    if (invalidEdges.length) {
      throw new BadRequestException(
        `Inferred dependencies include invalid task references: ${invalidEdges.length}`,
      );
    }

    if (!candidateEdges.size) {
      return [];
    }

    const existingDependencies = await this.prisma.db.taskDependency.findMany({
      where: {
        dependentTask: {
          organizationId,
          initiativeId,
          archivedAt: null,
        },
        dependencyTask: {
          organizationId,
          archivedAt: null,
        },
      },
      select: {
        dependentTaskId: true,
        dependencyTaskId: true,
      },
    });

    const existingPairs = new Set(
      existingDependencies.map(
        (dependency) =>
          `${dependency.dependentTaskId}|${dependency.dependencyTaskId}`,
      ),
    );

    const created: TaskDependencyResponseDto[] = [];

    for (const dependency of candidateEdges.values()) {
      const pairKey = `${dependency.dependentTaskId}|${dependency.dependencyTaskId}`;
      if (existingPairs.has(pairKey)) {
        continue;
      }

      await this.assertNoCircularDependency({
        organizationId,
        projectId,
        dependentTaskId: dependency.dependentTaskId,
        dependencyTaskId: dependency.dependencyTaskId,
      });

      const createdDependency = await this.prisma.db.taskDependency.create({
        data: {
          dependentTaskId: dependency.dependentTaskId,
          dependencyTaskId: dependency.dependencyTaskId,
          relationType: dependency.relationType,
          sourceType: TaskDependencySourceType.SYSTEM,
          reason: dependency.reason ?? null,
        },
      });

      created.push(this.toTaskDependencyResponse(createdDependency));
    }

    return created;
  }

  async createDependencyByOrganization(
    organizationId: OrganizationId,
    taskId: TaskId,
    dto: CreateTaskDependencyDto,
    userId?: UserId,
  ): Promise<TaskDependencyResponseDto> {
    if (!dto.dependencyTaskId) {
      throw new BadRequestException('dependencyTaskId is required');
    }

    const dependent = await this.loadTaskDependencyContext(
      organizationId,
      taskId,
    );
    const dependency = await this.loadTaskDependencyContext(
      organizationId,
      dto.dependencyTaskId as TaskId,
    );

    if (dependent.projectId !== dependency.projectId) {
      throw new BadRequestException(
        'Tasks must belong to the same originating project',
      );
    }

    if (dependent.taskId === dependency.taskId) {
      throw new BadRequestException('Task cannot depend on itself');
    }

    const existing = await this.prisma.db.taskDependency.findFirst({
      where: {
        dependentTaskId: dependent.taskId,
        dependencyTaskId: dependency.taskId,
      },
    });

    if (existing) {
      throw new BadRequestException('Task dependency already exists');
    }

    await this.assertNoCircularDependency({
      organizationId,
      projectId: dependent.projectId,
      dependentTaskId: dependent.taskId,
      dependencyTaskId: dependency.taskId,
    });

    const sourceType =
      (dto.sourceType as TaskDependencySourceType | undefined) ??
      TaskDependencySourceType.USER;
    if (sourceType === TaskDependencySourceType.USER && !userId) {
      throw new BadRequestException(
        'createdBy is required for user-created dependencies',
      );
    }

    const created = await this.prisma.db.taskDependency.create({
      data: {
        dependentTaskId: dependent.taskId,
        dependencyTaskId: dependency.taskId,
        relationType:
          (dto.relationType as TaskDependencyRelationType | undefined) ??
          TaskDependencyRelationType.DEPENDS_ON,
        sourceType,
        createdById:
          sourceType === TaskDependencySourceType.USER ? userId : null,
        reason: dto.reason ?? null,
      },
    });

    return this.toTaskDependencyResponse(created);
  }

  async updateDependencyByOrganization(
    organizationId: OrganizationId,
    taskId: TaskId,
    dependencyId: string,
    dto: UpdateTaskDependencyDto,
    userId?: UserId,
  ): Promise<TaskDependencyResponseDto> {
    if (!userId) {
      throw new BadRequestException('createdBy is required for updates');
    }

    const updatePayload = {
      dependencyTaskId: dto.dependencyTaskId,
      relationType: dto.relationType,
      reason: dto.reason,
    };
    const hasUpdates = Object.values(updatePayload).some(
      (value) => value !== undefined,
    );
    if (!hasUpdates) {
      throw new BadRequestException('No updates provided');
    }

    const dependent = await this.loadTaskDependencyContext(
      organizationId,
      taskId,
    );
    const existing = await this.prisma.db.taskDependency.findFirst({
      where: {
        id: dependencyId,
        dependentTaskId: taskId,
      },
    });

    if (!existing) {
      throw new NotFoundException('Task dependency not found');
    }

    const dependencyTaskId = (dto.dependencyTaskId ??
      existing.dependencyTaskId) as TaskId;
    const dependency = await this.loadTaskDependencyContext(
      organizationId,
      dependencyTaskId,
    );

    if (dependent.projectId !== dependency.projectId) {
      throw new BadRequestException(
        'Tasks must belong to the same originating project',
      );
    }

    if (dependent.taskId === dependency.taskId) {
      throw new BadRequestException('Task cannot depend on itself');
    }

    const duplicate = await this.prisma.db.taskDependency.findFirst({
      where: {
        id: { not: dependencyId },
        dependentTaskId: taskId,
        dependencyTaskId: dependency.taskId,
      },
    });

    if (duplicate) {
      throw new BadRequestException('Task dependency already exists');
    }

    await this.assertNoCircularDependency({
      organizationId,
      projectId: dependent.projectId,
      dependentTaskId: dependent.taskId,
      dependencyTaskId: dependency.taskId,
      excludeDependencyIds: [dependencyId],
    });

    const updated = await this.prisma.db.taskDependency.update({
      where: { id: dependencyId },
      data: {
        dependencyTaskId: dependency.taskId,
        relationType:
          (dto.relationType as TaskDependencyRelationType | undefined) ??
          existing.relationType,
        reason: dto.reason ?? existing.reason,
        sourceType: TaskDependencySourceType.USER,
        createdById: userId,
      },
    });

    return this.toTaskDependencyResponse(updated);
  }

  async removeDependencyByOrganization(
    organizationId: OrganizationId,
    taskId: TaskId,
    dependencyId: string,
  ): Promise<TaskDependencyResponseDto> {
    await this.loadTaskDependencyContext(organizationId, taskId);

    const existing = await this.prisma.db.taskDependency.findFirst({
      where: {
        id: dependencyId,
        dependentTaskId: taskId,
      },
    });

    if (!existing) {
      throw new NotFoundException('Task dependency not found');
    }

    const removed = await this.prisma.db.taskDependency.delete({
      where: { id: dependencyId },
    });

    return this.toTaskDependencyResponse(removed);
  }

  /**
   * Create task refinement conversation
   * Adapter method that will delegate to task lifecycle service when created
   */
  async createRefinementConversation(
    taskId: TaskId,
    organizationId: OrganizationId,
    projectId?: ProjectId,
  ): Promise<{
    conversation: ConversationResponseDto;
    entities: TaskResponseDto[];
  }> {
    // For now, this is a placeholder until we create TaskLifecycleService
    // similar to InitiativeLifecycleService
    this.logger.warn(
      'Task refinement conversation creation not yet implemented - requires TaskLifecycleService',
      {
        taskId,
        organizationId,
        projectId,
      },
    );

    throw new Error(
      'Task refinement conversations not yet implemented. This will be completed in Phase 4.',
    );
  }

  /**
   * Get active task refinement conversation
   * Adapter method for unified refinement system
   */
  async getActiveRefinementConversation(
    taskId: TaskId,
    organizationId: OrganizationId,
  ): Promise<string | null> {
    // This will need to be implemented similar to initiative conversations
    this.logger.warn(
      'Task active refinement conversation lookup not yet implemented',
      {
        taskId,
        organizationId,
      },
    );

    return null; // Will be implemented when task workflows are created
  }
}
