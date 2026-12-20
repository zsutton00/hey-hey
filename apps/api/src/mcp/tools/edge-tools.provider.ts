import { Injectable, Logger } from '@nestjs/common';
import { Tool, Context } from '@rekog/mcp-nest';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Request } from 'express';
import { EntityType } from '@hey-hey/contracts/api/models';
import { PrismaService } from '../../prisma/prisma.service';
import { AgentEdgeClientService } from '../../services/agent-edge-client.service';
import { GoalTracksService } from '../../services/tasks/goal-tracks.service';
import { EntityContextService } from '../../services/entity-context/entity-context.service';
import { EntityRegistryService } from '../../services/entity-registry/entity-registry.service';
import type { CreateAgentEdgeDto } from '../../generated/graphs/model/createAgentEdgeDto';
import type { UpdateAgentEdgeDto } from '../../generated/graphs/model/updateAgentEdgeDto';
import { AgentEdgeEndpointEntityType } from '../../generated/graphs/model/agentEdgeEndpointEntityType';
import { OrganizationId, ProjectId, TaskId } from '../../types';
import {
  AGENT_EDGE_TYPES,
  CREATE_EDGE_TYPES,
  FREELY_AUTHORABLE_EDGE_TYPES,
  GET_EDGES_VISIBLE_EDGE_TYPES,
  WORKFLOW_FLOW_EDGE_TYPES,
  WORKFLOW_META_EDGE_TYPES,
} from './agent-edge-vocabulary';
import {
  AuthContext,
  extractAuthContext,
  isAgentSessionId,
  isAuthContext,
  mcpError,
  resolveAgentSessionId,
  resolveProjectId,
  isProjectId,
} from './mcp-tool.utils';
import { assertEdgeNotPlatformManaged } from '../../services/graphs/platform-managed-edges';
import { validateAuthoringRootProof } from './authoring-guidance';
import { admitWholeRecords, SIZE_BUDGET_REASON } from './response-budget';

const AGENT_EDGE_TYPE_LIST = AGENT_EDGE_TYPES.join(', ');
const WORKFLOW_META_EDGE_TYPE_LIST = WORKFLOW_META_EDGE_TYPES.join(', ');
const WORKFLOW_FLOW_EDGE_TYPE_LIST = WORKFLOW_FLOW_EDGE_TYPES.join(', ');
const GET_EDGES_TYPE_LIST = [
  ...GET_EDGES_VISIBLE_EDGE_TYPES,
  'INFLUENCES',
  'PROPOSED_TOGETHER',
  'CHECKS',
].join(', ');

function requireToken(auth: AuthContext): string | CallToolResult {
  if (!auth.token) {
    return mcpError('Authentication token required for edge operations.');
  }
  return auth.token;
}

function isToken(value: string | CallToolResult): value is string {
  return typeof value === 'string';
}

export const createEdgeParameters = z.object({
  authoringRootProof: z
    .string()
    .optional()
    .describe(
      'Reusable proof returned by get_authoring_guidance(). Required for this topology mutation.',
    ),
  sourceNodeId: z.string().uuid().describe('Entity ID of the source node'),
  targetNodeId: z.string().uuid().describe('Entity ID of the target node'),
  type: z.enum(CREATE_EDGE_TYPES).describe('Relationship type'),
  reasoning: z
    .string()
    .min(1)
    .describe(
      'Natural language rationale for why this edge exists — ' +
        'explain the discovered connection',
    ),
});

const createEdgeOutput = z.object({
  id: z.string().describe('Created edge ID'),
  sourceNodeId: z.string(),
  targetNodeId: z.string(),
  type: z.string(),
  reasoning: z.string(),
  createdBySessionId: z.string().nullable().optional(),
});

type CreateEdgeOutput = z.infer<typeof createEdgeOutput>;

const updateEdgeParameters = z.object({
  authoringRootProof: z
    .string()
    .optional()
    .describe(
      'Reusable proof returned by get_authoring_guidance(). Required for this topology mutation.',
    ),
  edgeId: z.string().uuid().describe('ID of the edge to update'),
  type: z
    .enum(FREELY_AUTHORABLE_EDGE_TYPES)
    .optional()
    .describe('Updated relationship type'),
  reasoning: z
    .string()
    .min(1)
    .optional()
    .describe('Updated rationale for the edge'),
});

const updateEdgeOutput = z.object({
  id: z.string().describe('Updated edge ID'),
  type: z.string(),
  reasoning: z.string(),
  lastModifiedBySessionId: z.string().nullable().optional(),
});

type UpdateEdgeOutput = z.infer<typeof updateEdgeOutput>;

const deleteEdgeParameters = z.object({
  authoringRootProof: z
    .string()
    .optional()
    .describe(
      'Reusable proof returned by get_authoring_guidance(). Required for this topology mutation.',
    ),
  edgeId: z.string().uuid().describe('ID of the edge to delete'),
  reason: z
    .string()
    .optional()
    .describe('Optional reason for deletion, for audit trail'),
});

const deleteEdgeOutput = z.object({
  deleted: z.boolean(),
  edgeId: z.string(),
});

type DeleteEdgeOutput = z.infer<typeof deleteEdgeOutput>;

const GET_EDGES_MAX_SEEDS = 10;
const SUPPORTED_ENDPOINT_ENTITY_TYPES = new Set<string>(
  Object.values(AgentEdgeEndpointEntityType),
);

const getEdgesParameters = z.object({
  edgeType: z
    .literal('TESTED_BY')
    .optional()
    .describe(
      'Return every testing relationship, including self-links and notes. Outgoing links name Services that test the seed.',
    ),
  entities: z
    .array(
      z.object({
        entityType: z
          .string()
          .describe(
            'Entity type of the seed (TASK, FEATURE, DESIGN_DOC, PLAN, ...)',
          ),
        entityId: z.string().uuid().describe('Entity ID of the seed'),
      }),
    )
    .min(1)
    .describe(
      `Up to ${GET_EDGES_MAX_SEEDS} {entityType, entityId} seed pairs to ` +
        'read direct edges for. Edges are returned keyed by entityId.',
    ),
});

const getEdgesEndpointSchema = z.object({
  entityType: z.string().describe('Type of the entity at the far end'),
  entityId: z.string().describe('ID of the entity at the far end'),
  displayName: z
    .string()
    .describe('Human-readable name or title of the far entity'),
  taskType: z
    .string()
    .optional()
    .describe(
      'Opaque work-item type key when the far endpoint is a TASK; omitted for non-task endpoints.',
    ),
});

const getEdgesEntityEdgeSchema = z.object({
  direction: z
    .enum(['out', 'in'])
    .describe(
      'Edge direction relative to the seed: `out` when the seed is the ' +
        'edge source, `in` when it is the target.',
    ),
  edgeType: z
    .enum([
      ...GET_EDGES_VISIBLE_EDGE_TYPES,
      'INFLUENCES',
      'PROPOSED_TOGETHER',
      'CHECKS',
    ])
    .describe(
      'Relationship type: one of the meta agent edge types ' +
        `(${AGENT_EDGE_TYPE_LIST}), visible workflow meta edge types ` +
        `(${WORKFLOW_META_EDGE_TYPE_LIST}), workflow flow edge types ` +
        `(${WORKFLOW_FLOW_EDGE_TYPE_LIST}), INFLUENCES for proposal-influence ` +
        'edges, or PROPOSED_TOGETHER for symmetric, system-emitted edges ' +
        'between entities co-authored by the same approved proposal, or ' +
        'CHECKS for a Test (out) checking an item (in), kept by Hey Hey ' +
        "from the Test's checked-item list. " +
        'Workflow flow edge types are read-only sequencing links, and ' +
        'PROPOSED_TOGETHER and CHECKS are read-only — create_edge, ' +
        'update_edge and delete_edge reject them; only ' +
        'workflow-aware paths or the Graph service emit them.',
    ),
  otherEndpoint: getEdgesEndpointSchema,
  edgeId: z
    .string()
    .optional()
    .describe('Relationship ID for a TESTED_BY or TRACKS link'),
  reasoning: z
    .string()
    .optional()
    .describe('Plain-language test description for TESTED_BY'),
  createdAt: z.string().describe('When the edge was created (ISO 8601)'),
  reasonType: z
    .string()
    .optional()
    .describe(
      'Influence reason classification. Present only on INFLUENCES edges.',
    ),
});

const getEdgesOmissionSchema = z.object({
  omitted: z.literal(true),
  reason: z.literal(SIZE_BUDGET_REASON),
  entityType: z.string().describe('Entity type of the omitted seed'),
  entityId: z.string().describe('Entity ID of the omitted seed'),
});

const getEdgesTestingSchema = z.object({
  unreadable: z
    .boolean()
    .optional()
    .describe(
      'True when the stored choice could not be read; treat as unknown',
    ),
  choice: z
    .enum(['not_wanted', 'not_yet'])
    .optional()
    .describe(
      'not_wanted: no tests wanted (wholly, or for the parts in scope). ' +
        'not_yet: tests wanted but no runner set up.',
    ),
  reason: z.string().optional().describe("The person's wording"),
  scope: z
    .string()
    .optional()
    .describe('Which parts the choice covers; absent means the whole Service'),
  recordedAt: z.string().optional().describe('When it was recorded (ISO 8601)'),
  recordedBy: z.string().optional().describe('Who recorded it'),
});

const getEdgesOutput = z.object({
  testingByService: z
    .record(getEdgesTestingSchema)
    .optional()
    .describe(
      "A Service's recorded testing choice, keyed by Service ID, for every " +
        'Service that is a seed or a far endpoint here and has one. Absent ' +
        'or missing key means no choice recorded. Read it with the date and ' +
        'use judgement; it is not a rule.',
    ),
  edgesByEntity: z
    .record(z.array(getEdgesEntityEdgeSchema))
    .describe(
      'Direct edges keyed by the seed entityId, for every seed returned ' +
        'whole. A returned seed with no edges (or an unknown/stale ID) ' +
        'maps to an empty array. Seeds listed in omittedEntities are not ' +
        'keys here.',
    ),
  omittedEntities: z
    .array(getEdgesOmissionSchema)
    .describe(
      'Seeds left out because returning their edges would exceed the ' +
        'response size budget, in request order. Empty when every seed was ' +
        'returned. Re-request exactly these entityType/entityId pairs.',
    ),
});

type GetEdgesOutput = z.infer<typeof getEdgesOutput>;

type EdgeBucket = {
  entityType: string;
  entityId: string;
  edges: GetEdgesOutput['edgesByEntity'][string];
};
type EdgeOmission = z.infer<typeof getEdgesOmissionSchema>;

function toGetEdgesOutput(
  entries: readonly (EdgeBucket | EdgeOmission)[],
): GetEdgesOutput {
  const edgesByEntity: GetEdgesOutput['edgesByEntity'] = {};
  const omittedEntities: GetEdgesOutput['omittedEntities'] = [];
  for (const entry of entries) {
    if ('omitted' in entry) omittedEntities.push(entry);
    else edgesByEntity[entry.entityId] = entry.edges;
  }
  return { edgesByEntity, omittedEntities };
}

function budgetEdges(
  entities: z.infer<typeof getEdgesParameters>['entities'],
  edgesByEntity: GetEdgesOutput['edgesByEntity'],
): GetEdgesOutput {
  const entries = admitWholeRecords<EdgeBucket, EdgeOmission>(
    entities.map(({ entityType, entityId }) => ({
      entityType,
      entityId,
      edges: edgesByEntity[entityId] ?? [],
    })),
    ({ entityType, entityId }) => ({
      omitted: true,
      reason: SIZE_BUDGET_REASON,
      entityType,
      entityId,
    }),
    (entry) => JSON.stringify(entry).length,
  );
  return toGetEdgesOutput(entries);
}

@Injectable()
export class EdgeToolsProvider {
  private readonly logger = new Logger(EdgeToolsProvider.name);

  constructor(
    private readonly agentEdgeClient: AgentEdgeClientService,
    private readonly entityContextService: EntityContextService,
    private readonly entityRegistryService: EntityRegistryService,
    private readonly goalTracksService: GoalTracksService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Why a tested-by link cannot be created, or null when it can. Both ends must
   * be live Services in this project (a Service may test itself), and the
   * description is what a Test runner follows, so it cannot be blank.
   */
  private async testedByRejection(
    organizationId: OrganizationId,
    projectId: ProjectId,
    params: { sourceNodeId: string; targetNodeId: string; reasoning: string },
  ): Promise<{ code: string; message: string } | null> {
    if (!params.reasoning.trim()) {
      return {
        code: 'MISSING_TEST_DESCRIPTION',
        message:
          'TESTED_BY needs reasoning that says what the tests are and how they run.',
      };
    }

    const endpointIds = [
      ...new Set([params.sourceNodeId, params.targetNodeId]),
    ];
    const services = await this.prisma.db.service.findMany({
      where: {
        id: { in: endpointIds },
        organizationId,
        projectId,
        archivedAt: null,
        status: { not: 'ARCHIVED' },
      },
      select: { id: true },
    });
    const found = new Set(services.map(({ id }) => id));
    const missing = endpointIds.filter((id) => !found.has(id));
    if (missing.length > 0) {
      return {
        code: 'INVALID_TESTING_SERVICE',
        message: `TESTED_BY runs from the tested Service to the Service that tests it, and both must be Services in this project. Not a Service here: ${missing.join(', ')}.`,
      };
    }
    return null;
  }

  /** Refuses changing a tested-by link into another type; its type is fixed. */
  private async assertTypeChangeAllowed(
    organizationId: OrganizationId,
    projectId: ProjectId,
    edgeId: string,
    token: string,
  ): Promise<void> {
    const existing = await this.agentEdgeClient.get(
      organizationId,
      projectId,
      edgeId,
      token,
    );
    if (existing.type !== 'TESTED_BY') {
      return;
    }
    this.logger.warn('update_edge refused a tested-by type change', {
      organizationId,
      projectId,
      edgeId,
      code: 'TESTED_BY_TYPE_FIXED',
    });
    throw new Error(
      'A TESTED_BY link keeps its type. Change its reasoning, or delete it and create the link you need.',
    );
  }

  private async readTestingByService(
    organizationId: OrganizationId,
    projectId: ProjectId,
    seeds: readonly { entityType: string; entityId: string }[],
    edgesByEntity: GetEdgesOutput['edgesByEntity'],
  ): Promise<NonNullable<GetEdgesOutput['testingByService']>> {
    const serviceIds = new Set<string>();
    for (const seed of seeds) {
      if (seed.entityType === 'SERVICE') {
        serviceIds.add(seed.entityId);
      }
    }
    for (const edges of Object.values(edgesByEntity)) {
      for (const edge of edges) {
        if (edge.otherEndpoint.entityType === 'SERVICE') {
          serviceIds.add(edge.otherEndpoint.entityId);
        }
      }
    }

    try {
      return await this.entityContextService.getServiceTesting(
        organizationId,
        projectId,
        [...serviceIds],
      );
    } catch (error) {
      this.logger.warn('get_edges: failed to read Service testing choices', {
        error: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }

  @Tool({
    name: 'get_edges',
    description:
      'Read the direct (1-hop) edges of up to ten entities in one call. ' +
      `For each seed: every edge's type (${GET_EDGES_TYPE_LIST}), direction, ` +
      'far endpoint and creation time. Services also come back with their ' +
      'recorded testing choice (not wanted / not yet, with date and who) in ' +
      'testingByService. Results fit an 8,000-token budget; ' +
      're-request any seeds listed in omittedEntities. TRACKS runs from a ' +
      'goal (out) to the work it tracks and carries the edgeId delete_edge ' +
      'needs. STANDARD, CONDITIONAL and LOOP are workflow sequencing, not ' +
      'general links. PROPOSED_TOGETHER (co-authored in one proposal) and ' +
      'CHECKS (a Test checking an item) are system-kept and read-only. Use ' +
      'get_context for hierarchy, proposal history or consequences, and ' +
      'get_entity_identities for titles.',
    parameters: getEdgesParameters,
    outputSchema: getEdgesOutput,
  })
  async getEdges(
    params: z.infer<typeof getEdgesParameters>,
    _context: Context,
    request: Request,
  ): Promise<GetEdgesOutput | CallToolResult> {
    const auth = extractAuthContext({}, request);
    if (!isAuthContext(auth)) return auth;

    const projectId = resolveProjectId({}, request);
    if (!isProjectId(projectId)) return projectId;

    const token = requireToken(auth);
    if (!isToken(token)) return token;

    const { entities } = params;
    if (entities.length > GET_EDGES_MAX_SEEDS) {
      return mcpError(
        `get_edges accepts at most ${GET_EDGES_MAX_SEEDS} entities per ` +
          `call; received ${entities.length}. Split the request into ` +
          `batches of ${GET_EDGES_MAX_SEEDS} or fewer.`,
      );
    }

    this.logger.log('get_edges called', {
      organizationId: auth.organizationId,
      projectId,
      entityCount: entities.length,
    });

    try {
      const edgesByEntity = await this.entityContextService.getEdges(
        auth.organizationId as OrganizationId,
        projectId as ProjectId,
        entities,
        token,
        ...(params.edgeType ? ([params.edgeType] as const) : []),
      );
      const budgeted = budgetEdges(entities, edgesByEntity);
      const testingByService = await this.readTestingByService(
        auth.organizationId as OrganizationId,
        projectId as ProjectId,
        entities,
        budgeted.edgesByEntity,
      );
      return Object.keys(testingByService).length > 0
        ? { ...budgeted, testingByService }
        : budgeted;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      const stack = error instanceof Error ? (error.stack ?? '') : '';
      this.logger.warn(`get_edges failed: ${message}\n${stack}`);
      return mcpError(`Edge read failed: ${message}`);
    }
  }

  @Tool({
    name: 'create_edge',
    description:
      'Link two entities (work items, design docs and so on) to record a ' +
      'meaningful connection the graph lacks. To add existing work to a ' +
      'goal, use TRACKS with the goal as source and the work as target ' +
      '(re-adding returns the existing link); to remove it, delete_edge ' +
      'that link (get_edges gives its edgeId). This overrides older goal ' +
      'instructions that name other goal tools or say create_edge rejects ' +
      'TRACKS. TESTED_BY runs from the tested Service to the Service that ' +
      'tests it (the same Service when it tests itself); its reasoning says ' +
      'what the tests are and how they run. SUPERSEDES goes through the ' +
      'supersede transition, and FULFILLED_BY and workflow flow links ' +
      'through workflow authoring.',
    parameters: createEdgeParameters,
    outputSchema: createEdgeOutput,
  })
  async createEdge(
    params: z.infer<typeof createEdgeParameters>,
    _context: Context,
    request: Request,
  ): Promise<CreateEdgeOutput | CallToolResult> {
    const auth = extractAuthContext({}, request);
    if (!isAuthContext(auth)) return auth;

    const projectId = resolveProjectId({}, request);
    if (!isProjectId(projectId)) return projectId;

    const rootProofError = validateAuthoringRootProof({
      toolName: 'create_edge',
      token: params.authoringRootProof,
      required: true,
    });
    if (rootProofError) return mcpError(rootProofError);

    const agentSessionId = resolveAgentSessionId(request);
    if (!isAgentSessionId(agentSessionId)) return agentSessionId;

    const token = requireToken(auth);
    if (!isToken(token)) return token;

    const { sourceNodeId, targetNodeId, type, reasoning } = params;

    this.logger.log('create_edge called', {
      organizationId: auth.organizationId,
      projectId,
      sourceNodeId,
      targetNodeId,
      type,
    });

    try {
      const endpointTypes = await this.resolveCreateEdgeEndpointTypes(
        auth.organizationId,
        sourceNodeId,
        targetNodeId,
      );

      if (type === 'TESTED_BY') {
        const rejection = await this.testedByRejection(
          auth.organizationId,
          projectId as ProjectId,
          params,
        );
        if (rejection) {
          this.logger.warn('create_edge refused a tested-by link', {
            organizationId: auth.organizationId,
            projectId,
            sourceNodeId,
            targetNodeId,
            code: rejection.code,
          });
          return mcpError(`${rejection.message} (${rejection.code})`);
        }
      }

      if (type === 'TRACKS') {
        const { edge } = await this.goalTracksService.attachToGoal(
          auth.organizationId,
          projectId as ProjectId,
          sourceNodeId as TaskId,
          {
            targetEntityId: targetNodeId,
            targetEntityType: endpointTypes.targetEntityType as EntityType,
          },
          agentSessionId,
          token,
          reasoning,
        );
        return {
          id: edge.id,
          sourceNodeId: edge.sourceNodeId,
          targetNodeId: edge.targetNodeId,
          type: edge.type,
          reasoning: edge.reasoning,
          createdBySessionId: edge.createdBySessionId,
        };
      }

      const dto: CreateAgentEdgeDto = {
        sourceNodeId,
        sourceEntityType: endpointTypes.sourceEntityType,
        targetNodeId,
        targetEntityType: endpointTypes.targetEntityType,
        type,
        reasoning,
        createdBySessionId: agentSessionId,
      };

      const created = await this.agentEdgeClient.create(
        auth.organizationId,
        projectId as ProjectId,
        dto,
        token,
      );

      return {
        id: created.id,
        sourceNodeId: created.sourceNodeId,
        targetNodeId: created.targetNodeId,
        type: created.type,
        reasoning: created.reasoning,
        createdBySessionId: created.createdBySessionId,
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      const stack = error instanceof Error ? (error.stack ?? '') : '';
      this.logger.warn(`create_edge failed: ${message}\n${stack}`);
      return mcpError(`Edge creation failed: ${message}`);
    }
  }

  private async resolveCreateEdgeEndpointTypes(
    organizationId: OrganizationId,
    sourceNodeId: string,
    targetNodeId: string,
  ): Promise<{
    sourceEntityType: AgentEdgeEndpointEntityType;
    targetEntityType: AgentEdgeEndpointEntityType;
  }> {
    const entities = await this.entityRegistryService.getEntitiesByIds({
      organizationId,
      entities: [{ entityId: sourceNodeId }, { entityId: targetNodeId }],
    });

    return {
      sourceEntityType: this.resolveEndpointEntityType(
        entities,
        sourceNodeId,
        'sourceNodeId',
      ),
      targetEntityType: this.resolveEndpointEntityType(
        entities,
        targetNodeId,
        'targetNodeId',
      ),
    };
  }

  private resolveEndpointEntityType(
    entities: Awaited<ReturnType<EntityRegistryService['getEntitiesByIds']>>,
    entityId: string,
    field: 'sourceNodeId' | 'targetNodeId',
  ): AgentEdgeEndpointEntityType {
    const matches = entities.filter((entity) => entity.entityId === entityId);
    if (matches.length === 0) {
      throw new Error(
        `Unable to resolve ${field} ${entityId} in the entity registry.`,
      );
    }
    if (matches.length > 1) {
      throw new Error(
        `Unable to resolve ${field} ${entityId}: multiple entity types matched.`,
      );
    }
    const entityType = matches[0]!.entityType;
    if (!SUPPORTED_ENDPOINT_ENTITY_TYPES.has(entityType)) {
      throw new Error(
        `Entity type ${entityType} for ${field} ${entityId} is not supported as a graph edge endpoint.`,
      );
    }
    return entityType as AgentEdgeEndpointEntityType;
  }

  @Tool({
    name: 'update_edge',
    description:
      "Change an existing link's type or reasoning. A TESTED_BY link's " +
      'reasoning can change but not its type. SUPERSEDES goes through ' +
      'the supersede transition, and FULFILLED_BY and workflow flow links ' +
      'through workflow authoring.',
    parameters: updateEdgeParameters,
    outputSchema: updateEdgeOutput,
  })
  async updateEdge(
    params: z.infer<typeof updateEdgeParameters>,
    _context: Context,
    request: Request,
  ): Promise<UpdateEdgeOutput | CallToolResult> {
    const auth = extractAuthContext({}, request);
    if (!isAuthContext(auth)) return auth;

    const projectId = resolveProjectId({}, request);
    if (!isProjectId(projectId)) return projectId;

    const rootProofError = validateAuthoringRootProof({
      toolName: 'update_edge',
      token: params.authoringRootProof,
      required: true,
    });
    if (rootProofError) return mcpError(rootProofError);

    const agentSessionId = resolveAgentSessionId(request);
    if (!isAgentSessionId(agentSessionId)) return agentSessionId;

    const token = requireToken(auth);
    if (!isToken(token)) return token;

    const { edgeId, type, reasoning } = params;

    if (type === undefined && reasoning === undefined) {
      return mcpError('No fields provided to update.');
    }

    this.logger.log('update_edge called', {
      organizationId: auth.organizationId,
      edgeId,
      type,
    });

    try {
      await assertEdgeNotPlatformManaged(
        this.agentEdgeClient,
        auth.organizationId,
        projectId as ProjectId,
        edgeId,
        token,
        this.logger,
      );
      if (type !== undefined) {
        await this.assertTypeChangeAllowed(
          auth.organizationId,
          projectId as ProjectId,
          edgeId,
          token,
        );
      }

      const dto: UpdateAgentEdgeDto = {
        lastModifiedBySessionId: agentSessionId,
        ...(type !== undefined && { type }),
        ...(reasoning !== undefined && { reasoning }),
      };

      const updated = await this.agentEdgeClient.update(
        auth.organizationId,
        projectId as ProjectId,
        edgeId,
        dto,
        token,
      );

      return {
        id: updated.id,
        type: updated.type,
        reasoning: updated.reasoning,
        lastModifiedBySessionId: updated.lastModifiedBySessionId ?? null,
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      const stack = error instanceof Error ? (error.stack ?? '') : '';
      this.logger.warn(`update_edge failed: ${message}\n${stack}`);
      return mcpError(`Edge update failed: ${message}`);
    }
  }

  @Tool({
    name: 'delete_edge',
    description:
      'Delete a link that is wrong or no longer relevant. Deleting a TRACKS ' +
      'link removes that work from its goal.',
    parameters: deleteEdgeParameters,
    outputSchema: deleteEdgeOutput,
  })
  async deleteEdge(
    params: z.infer<typeof deleteEdgeParameters>,
    _context: Context,
    request: Request,
  ): Promise<DeleteEdgeOutput | CallToolResult> {
    const auth = extractAuthContext({}, request);
    if (!isAuthContext(auth)) return auth;

    const projectId = resolveProjectId({}, request);
    if (!isProjectId(projectId)) return projectId;

    const rootProofError = validateAuthoringRootProof({
      toolName: 'delete_edge',
      token: params.authoringRootProof,
      required: true,
    });
    if (rootProofError) return mcpError(rootProofError);

    const token = requireToken(auth);
    if (!isToken(token)) return token;

    const { edgeId, reason } = params;

    this.logger.log('delete_edge called', {
      organizationId: auth.organizationId,
      edgeId,
      reason,
    });

    try {
      await assertEdgeNotPlatformManaged(
        this.agentEdgeClient,
        auth.organizationId,
        projectId as ProjectId,
        edgeId,
        token,
        this.logger,
      );

      await this.agentEdgeClient.delete(
        auth.organizationId,
        projectId as ProjectId,
        edgeId,
        token,
        reason,
      );

      return { deleted: true, edgeId };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      const stack = error instanceof Error ? (error.stack ?? '') : '';
      this.logger.warn(`delete_edge failed: ${message}\n${stack}`);
      return mcpError(`Edge deletion failed: ${message}`);
    }
  }
}
