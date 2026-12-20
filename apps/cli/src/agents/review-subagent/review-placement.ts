import { isAxiosError } from 'axios';
import { EntityContextApi } from '@hey-hey/contracts/api';
import {
  EntityType,
  type FullEntityContextDto,
  type ReadRestriction,
} from '@hey-hey/contracts/api/models';
import type { AgenticSession } from '../../session/types';
import { restrictedConfiguration } from '../../shared/api/read-restriction';
import type { ServerLogger } from '../../server/logger';
import { taskIdFromSession } from '../run-entity';
import type { SubmissionToolAuth } from '../submission-tools/submission-tool-auth';

/** Long stage goals are cut here; Review can read the stage for the rest. */
const STAGE_GOAL_MAX_LENGTH = 800;

interface PlacementEntry {
  id: string;
  name: string;
}

export interface ReviewPlanPlacement {
  plan: PlacementEntry;
  stage: PlacementEntry & { goal?: string };
  /** Every stage of the Plan in dependency order, including this one. */
  stages: PlacementEntry[];
}

/**
 * Where the originating item sits: its Plan stage and owning Feature. A part the project does not
 * record is absent; a part whose read failed is listed in `unavailable` instead.
 */
export interface ReviewPlacement {
  taskId: string;
  plan?: ReviewPlanPlacement;
  feature?: PlacementEntry & { description?: string };
  unavailable: { part: string; cause: string }[];
}

type PlacementClient = Pick<EntityContextApi, 'getEntityContext'>;

interface ReviewPlacementResolverOptions {
  auth: SubmissionToolAuth;
  apiBaseUrl: string;
  logger: ServerLogger;
  readRestriction?: ReadRestriction | undefined;
}

const causeOf = (error: unknown): string => {
  if (isAxiosError(error) && error.response) {
    return `HTTP ${String(error.response.status)}`;
  }

  return error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error';
};

const nearestFeature = (context: FullEntityContextDto): ReviewPlacement['feature'] => {
  const ancestors = (context.featureHierarchy ?? []).filter(
    (entry) => entry.relationshipType === 'structural' && entry.relationship === 'ancestor',
  );
  const [nearest] = ancestors.sort(
    (left, right) => (left.distance ?? Infinity) - (right.distance ?? Infinity),
  );
  if (!nearest) {
    return undefined;
  }

  return {
    id: nearest.id,
    name: nearest.name,
    ...(nearest.description ? { description: nearest.description } : {}),
  };
};

const shortGoal = (description: string | undefined): string | undefined => {
  const goal = description?.trim();
  if (!goal) {
    return undefined;
  }

  return goal.length > STAGE_GOAL_MAX_LENGTH ? `${goal.slice(0, STAGE_GOAL_MAX_LENGTH)}…` : goal;
};

export class ReviewPlacementResolver {
  private readonly auth: SubmissionToolAuth;
  private readonly apiBaseUrl: string;
  private readonly logger: ServerLogger;
  private readonly readRestriction: ReadRestriction | undefined;

  public constructor(options: ReviewPlacementResolverOptions) {
    this.auth = options.auth;
    this.apiBaseUrl = options.apiBaseUrl;
    this.logger = options.logger;
    this.readRestriction = options.readRestriction;
  }

  /** Null when the session has no originating task. A failed read never blocks Review. */
  public async resolve(run: AgenticSession): Promise<ReviewPlacement | null> {
    const taskId = taskIdFromSession(run);
    if (!taskId) {
      return null;
    }

    const placement: ReviewPlacement = { taskId, unavailable: [] };
    const { organizationId, projectId } = run.contextMetadata;
    if (!organizationId || !projectId) {
      return this.unavailable(run, placement, 'Plan and Feature', 'the session has no project');
    }

    let client: PlacementClient;
    let context: FullEntityContextDto;
    try {
      client = new EntityContextApi(
        restrictedConfiguration(
          { accessToken: await this.auth.getAccessToken(), basePath: this.apiBaseUrl },
          this.readRestriction,
        ),
      );
      context = await this.readContext(client, organizationId, projectId, taskId, true);
    } catch (error) {
      return this.unavailable(run, placement, 'Plan and Feature', causeOf(error));
    }

    const feature = context.taskType === 'FEATURE' ? undefined : nearestFeature(context);
    if (feature) {
      placement.feature = feature;
    }

    const { parentPlan, parentStage, siblingStages = [] } = context.planContext ?? {};
    if (parentPlan && parentStage) {
      placement.plan = {
        plan: { id: parentPlan.id, name: parentPlan.displayName },
        stage: { id: parentStage.id, name: parentStage.displayName },
        stages: siblingStages.map(({ id, displayName }) => ({ id, name: displayName })),
      };

      try {
        const stage = await this.readContext(client, organizationId, projectId, parentStage.id);
        const goal = shortGoal(stage.content?.sections['description']);
        if (goal) {
          placement.plan.stage.goal = goal;
        }
      } catch (error) {
        this.unavailable(run, placement, 'Plan stage goal', causeOf(error));
      }
    }

    this.logger.debug('local.review.placement.loaded', {
      runId: run.agentic_session_id,
      originatingTaskId: taskId,
      planId: placement.plan?.plan.id ?? null,
      stageId: placement.plan?.stage.id ?? null,
      stageCount: placement.plan?.stages.length ?? 0,
      hasStageGoal: Boolean(placement.plan?.stage.goal),
      featureId: placement.feature?.id ?? null,
    });
    return placement;
  }

  private async readContext(
    client: PlacementClient,
    organizationId: string,
    projectId: string,
    entityId: string,
    withPlacement = false,
  ): Promise<FullEntityContextDto> {
    const response = await client.getEntityContext({
      organizationId,
      projectId,
      entityType: EntityType.Task,
      entityId,
      includeRelatedEntities: false,
      includeProposals: false,
      includeAvailableMcpTools: false,
      includeFeatureHierarchy: withPlacement,
      includePlan: withPlacement,
    });
    const context = response.data.data;
    if (!context) {
      throw new Error('the context response held no data');
    }

    return context;
  }

  private unavailable(
    run: AgenticSession,
    placement: ReviewPlacement,
    part: string,
    cause: string,
  ): ReviewPlacement {
    this.logger.warn('local.review.placement.unavailable', {
      runId: run.agentic_session_id,
      originatingTaskId: placement.taskId,
      part,
      cause,
    });
    placement.unavailable.push({ part, cause });
    return placement;
  }
}
