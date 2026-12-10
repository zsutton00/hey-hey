import { of, throwError } from 'rxjs';
import { AgentEdgeType } from 'src/generated/graphs/model/agentEdgeType';
import { AgentEdgeCategory } from 'src/generated/graphs/model/agentEdgeCategory';
import { AgentEdgeDirection } from 'src/generated/graphs/model/agentEdgeDirection';
import { AgentEdgeEndpointEntityType } from 'src/generated/graphs/model/agentEdgeEndpointEntityType';
import type { CreateAgentEdgeDto } from 'src/generated/graphs/model/createAgentEdgeDto';
import type { AgentEdgesService } from 'src/generated/graphs/api/agentEdges.service';
import type { AgentEdge } from 'src/generated/graphs/model/agentEdge';
import type { PrismaService } from 'src/prisma/prisma.service';
import {
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import { OrganizationId, ProjectId } from 'src/types';
import { DomainEventPublisher } from 'src/core/events/domain-event-publisher';
import type { OutboxStore } from 'src/services/outbox-store.service';
import { AgentEdgeEventService } from '../agent-edge-events.service';
import {
  AGENT_EDGE_BATCH_SIZE,
  AgentEdgeClientService,
} from '../agent-edge-client.service';

describe('AgentEdgeClientService', () => {
  it.each(['update', 'delete'] as const)(
    'preserves Graph %s conflicts and the reviewed version',
    async (operation) => {
      const body = {
        message: 'Relationship changed after review',
        correlationId: 'graph-conflict',
      };
      const conflict = {
        isAxiosError: true,
        response: { status: 409, data: body },
      };
      const generatedService = {
        getAgentEdge: jest.fn().mockReturnValue(of({ data: storedEdge() })),
        updateAgentEdge: jest.fn().mockReturnValue(throwError(() => conflict)),
        deleteAgentEdge: jest.fn().mockReturnValue(throwError(() => conflict)),
      };
      const service = new AgentEdgeClientService(
        generatedService as unknown as AgentEdgesService,
        createPrisma() as unknown as PrismaService,
      );
      const reviewedVersion = '2026-10-25T00:00:00.000Z';
      const result =
        operation === 'update'
          ? service.update(
              'org-1' as OrganizationId,
              'project-1' as ProjectId,
              'edge-1',
              {
                reasoning: 'Reviewed edit',
                lastModifiedBySessionId: 'session-1',
              },
              'token-1',
              undefined,
              reviewedVersion,
            )
          : service.delete(
              'org-1' as OrganizationId,
              'project-1' as ProjectId,
              'edge-1',
              'token-1',
              'Reviewed deletion',
              undefined,
              reviewedVersion,
            );
      const error = await result.catch((error: unknown) => error);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getStatus()).toBe(409);
      expect((error as ConflictException).getResponse()).toEqual(body);
      const call =
        operation === 'update'
          ? generatedService.updateAgentEdge.mock.calls[0]
          : generatedService.deleteAgentEdge.mock.calls[0];
      expect(call[2]).toBe('edge-1');
      expect(call[operation === 'update' ? 4 : 3]).toBe(reviewedVersion);
    },
  );

  it.each(['update', 'delete'] as const)(
    'answers a Graph %s of an unknown agent edge with the matching 404',
    async (operation) => {
      const body = { message: 'Agent edge not found' };
      const notFound = {
        isAxiosError: true,
        response: { status: 404, data: body },
      };
      const service = new AgentEdgeClientService(
        {
          getAgentEdge: jest.fn().mockReturnValue(throwError(() => notFound)),
          updateAgentEdge: jest
            .fn()
            .mockReturnValue(throwError(() => notFound)),
          deleteAgentEdge: jest
            .fn()
            .mockReturnValue(throwError(() => notFound)),
        } as unknown as AgentEdgesService,
        createPrisma() as unknown as PrismaService,
      );
      const result =
        operation === 'update'
          ? service.update(
              'org-1' as OrganizationId,
              'project-1' as ProjectId,
              'edge-1',
              { reasoning: 'x', lastModifiedBySessionId: 'session-1' },
              'token-1',
            )
          : service.delete(
              'org-1' as OrganizationId,
              'project-1' as ProjectId,
              'edge-1',
              'token-1',
            );
      const error = await result.catch((error: unknown) => error);
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(404);
      expect((error as HttpException).getResponse()).toEqual(body);
    },
  );

  it.each(['update', 'delete'] as const)(
    'keeps operational %s failures distinct from review conflicts',
    async (operation) => {
      const failure = { isAxiosError: true, response: { status: 503 } };
      const service = new AgentEdgeClientService(
        {
          getAgentEdge: jest.fn().mockReturnValue(of({ data: storedEdge() })),
          updateAgentEdge: jest.fn().mockReturnValue(throwError(() => failure)),
          deleteAgentEdge: jest.fn().mockReturnValue(throwError(() => failure)),
        } as unknown as AgentEdgesService,
        createPrisma() as unknown as PrismaService,
      );
      const result =
        operation === 'update'
          ? service.update(
              'org-1' as OrganizationId,
              'project-1' as ProjectId,
              'edge-1',
              {
                reasoning: 'Reviewed edit',
                lastModifiedBySessionId: 'session-1',
              },
              'token-1',
            )
          : service.delete(
              'org-1' as OrganizationId,
              'project-1' as ProjectId,
              'edge-1',
              'token-1',
            );
      await expect(result).rejects.toBe(failure);
    },
  );

  it('creates bounded batches and preserves global input correlation', async () => {
    const generatedService = {
      createAgentEdgesBatch: jest.fn(
        (
          _org: string,
          _project: string,
          request: { edges: CreateAgentEdgeDto[] },
        ) =>
          of({
            data: {
              results: request.edges.map((dto, index: number) => ({
                index,
                success: true,
                edge: { id: dto.id },
              })),
            },
          }),
      ),
    };
    const prisma = createPrisma();
    const service = new AgentEdgeClientService(
      generatedService as unknown as AgentEdgesService,
      prisma as unknown as PrismaService,
    );
    const dtos = Array.from(
      { length: AGENT_EDGE_BATCH_SIZE + 1 },
      (_, index) => ({
        id: `edge-${index}`,
        sourceNodeId: `source-${index}`,
        sourceEntityType: AgentEdgeEndpointEntityType.Task,
        targetNodeId: `target-${index}`,
        targetEntityType: AgentEdgeEndpointEntityType.Task,
        type: AgentEdgeType.RelatedTo,
        reasoning: `edge ${index}`,
      }),
    );

    const results = await service.createBatch(
      'org-1' as OrganizationId,
      'project-1' as ProjectId,
      dtos,
      'token-1',
    );

    expect(generatedService.createAgentEdgesBatch).toHaveBeenCalledTimes(2);
    expect(
      generatedService.createAgentEdgesBatch.mock.calls[0]![2].edges,
    ).toHaveLength(AGENT_EDGE_BATCH_SIZE);
    expect(
      generatedService.createAgentEdgesBatch.mock.calls[1]![2].edges,
    ).toHaveLength(1);
    expect(results).toHaveLength(AGENT_EDGE_BATCH_SIZE + 1);
    expect(results.at(-1)).toEqual(
      expect.objectContaining({
        index: AGENT_EDGE_BATCH_SIZE,
        success: true,
      }),
    );
    expect(prisma.db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('returns failed outcomes for every entry in an ambiguous transport failure', async () => {
    const generatedService = {
      createAgentEdgesBatch: jest
        .fn()
        .mockReturnValue(throwError(() => new Error('Graph timeout'))),
    };
    const service = new AgentEdgeClientService(
      generatedService as unknown as AgentEdgesService,
      createPrisma() as unknown as PrismaService,
    );
    const dto = {
      sourceNodeId: 'source-1',
      sourceEntityType: AgentEdgeEndpointEntityType.Task,
      targetNodeId: 'target-1',
      targetEntityType: AgentEdgeEndpointEntityType.Task,
      type: AgentEdgeType.RelatedTo,
      reasoning: 'related',
    };

    await expect(
      service.createBatch(
        'org-1' as OrganizationId,
        'project-1' as ProjectId,
        [dto, { ...dto, sourceNodeId: 'source-2' }],
        'token-1',
      ),
    ).resolves.toEqual([
      { index: 0, success: false, error: 'Graph timeout' },
      { index: 1, success: false, error: 'Graph timeout' },
    ]);
  });

  it('rejects an ambiguous batch acknowledgement as failed outcomes', async () => {
    const generatedService = {
      createAgentEdgesBatch: jest.fn().mockReturnValue(
        of({
          data: {
            results: [{ index: 1, success: true, edge: { id: 'edge-1' } }],
          },
        }),
      ),
    };
    const service = new AgentEdgeClientService(
      generatedService as unknown as AgentEdgesService,
      createPrisma() as unknown as PrismaService,
    );

    await expect(
      service.createBatch(
        'org-1' as OrganizationId,
        'project-1' as ProjectId,
        [
          {
            sourceNodeId: 'source-1',
            sourceEntityType: AgentEdgeEndpointEntityType.Task,
            targetNodeId: 'target-1',
            targetEntityType: AgentEdgeEndpointEntityType.Task,
            type: AgentEdgeType.RelatedTo,
            reasoning: 'related',
          },
        ],
        'token-1',
      ),
    ).resolves.toEqual([
      {
        index: 0,
        success: false,
        error:
          'Graph batch response results were not correlated in input order.',
      },
    ]);
  });

  it.each([
    {
      name: 'STANDARD',
      relationship: {
        type: AgentEdgeType.Standard,
        category: AgentEdgeCategory.Flow,
        direction: AgentEdgeDirection.Forward,
        actionLabel: 'tap Continue',
      },
    },
    {
      name: 'CONDITIONAL',
      relationship: {
        type: AgentEdgeType.Conditional,
        category: AgentEdgeCategory.Flow,
        direction: AgentEdgeDirection.Backward,
        predicate: 'approved',
        actionLabel: 'tap Approve',
      },
    },
    {
      name: 'LOOP without predicate',
      relationship: {
        type: AgentEdgeType.Loop,
        category: AgentEdgeCategory.Flow,
        actionLabel: 'tap Retry',
      },
    },
    {
      name: 'LOOP with predicate',
      relationship: {
        type: AgentEdgeType.Loop,
        category: AgentEdgeCategory.Flow,
        predicate: 'retryCount < 3',
        actionLabel: 'tap Retry',
      },
    },
    {
      name: 'STANDARD with a primary-progression role',
      relationship: {
        type: AgentEdgeType.Standard,
        category: AgentEdgeCategory.Flow,
        direction: AgentEdgeDirection.Forward,
        transitionRole: 'PRIMARY_PROGRESSION',
      },
    },
    {
      name: 'CONDITIONAL with an error-path role',
      relationship: {
        type: AgentEdgeType.Conditional,
        category: AgentEdgeCategory.Flow,
        direction: AgentEdgeDirection.Forward,
        predicate: 'approved',
        transitionRole: 'ERROR_PATH',
      },
    },
    {
      name: 'LOOP with a recovery role',
      relationship: {
        type: AgentEdgeType.Loop,
        category: AgentEdgeCategory.Flow,
        transitionRole: 'RECOVERY',
      },
    },
  ])(
    'accepts a contract-valid $name graph relationship',
    async ({ relationship }) => {
      const generatedService = {
        createAgentEdge: jest
          .fn()
          .mockReturnValue(of({ data: { id: 'edge-1' } })),
      };
      const service = new AgentEdgeClientService(
        generatedService as any,
        createPrisma() as any,
      );

      await expect(
        service.create(
          'org-1' as OrganizationId,
          'project-1' as ProjectId,
          {
            sourceNodeId: 'source-1',
            sourceEntityType: AgentEdgeEndpointEntityType.Task,
            targetNodeId: 'target-1',
            targetEntityType: AgentEdgeEndpointEntityType.Task,
            reasoning: 'Valid graph relationship',
            ...relationship,
          } as any,
          'token-1',
        ),
      ).resolves.toEqual({ id: 'edge-1' });

      expect(generatedService.createAgentEdge).toHaveBeenCalledTimes(1);
      expect(generatedService.createAgentEdge.mock.calls[0]?.[2]).toEqual(
        expect.objectContaining(relationship),
      );
    },
  );

  it.each([
    {
      name: 'STANDARD without direction',
      relationship: {
        type: AgentEdgeType.Standard,
        category: AgentEdgeCategory.Flow,
      },
      field: 'direction',
    },
    {
      name: 'STANDARD with predicate',
      relationship: {
        type: AgentEdgeType.Standard,
        category: AgentEdgeCategory.Flow,
        direction: AgentEdgeDirection.Forward,
        predicate: 'approved',
      },
      field: 'predicate',
    },
    {
      name: 'CONDITIONAL without direction',
      relationship: {
        type: AgentEdgeType.Conditional,
        category: AgentEdgeCategory.Flow,
        predicate: 'approved',
      },
      field: 'direction',
    },
    {
      name: 'CONDITIONAL without predicate',
      relationship: {
        type: AgentEdgeType.Conditional,
        category: AgentEdgeCategory.Flow,
        direction: AgentEdgeDirection.Forward,
      },
      field: 'predicate',
    },
    {
      name: 'LOOP with direction',
      relationship: {
        type: AgentEdgeType.Loop,
        category: AgentEdgeCategory.Flow,
        direction: AgentEdgeDirection.Forward,
      },
      field: 'direction',
    },
    {
      name: 'LOOP with nullable direction',
      relationship: {
        type: AgentEdgeType.Loop,
        category: AgentEdgeCategory.Flow,
        direction: null,
      },
      field: 'direction',
    },
    {
      name: 'flow relationship without flow category',
      relationship: {
        type: AgentEdgeType.Loop,
      },
      field: 'category',
    },
    {
      name: 'flow relationship with an unsupported transition role',
      relationship: {
        type: AgentEdgeType.Standard,
        category: AgentEdgeCategory.Flow,
        direction: AgentEdgeDirection.Forward,
        transitionRole: 'HAPPY_PATH',
      },
      field: 'transitionRole',
    },
    {
      name: 'meta relationship with a transition role',
      relationship: {
        type: AgentEdgeType.RelatedTo,
        category: AgentEdgeCategory.Meta,
        transitionRole: 'RECOVERY',
      },
      field: 'transitionRole',
    },
  ])(
    'rejects $name before the Graph request',
    async ({ relationship, field }) => {
      const generatedService = {
        createAgentEdge: jest.fn(),
      };
      const service = new AgentEdgeClientService(
        generatedService as any,
        createPrisma() as any,
      );

      await expect(
        service.create(
          'org-1' as OrganizationId,
          'project-1' as ProjectId,
          {
            sourceNodeId: 'source-1',
            sourceEntityType: AgentEdgeEndpointEntityType.Task,
            targetNodeId: 'target-1',
            targetEntityType: AgentEdgeEndpointEntityType.Task,
            reasoning: 'Invalid graph relationship',
            ...relationship,
          } as any,
          'token-1',
        ),
      ).rejects.toThrow(`CreateAgentEdgeDto.${field}`);

      expect(generatedService.createAgentEdge).not.toHaveBeenCalled();
    },
  );

  it('rejects create requests missing endpoint entity types before calling graph service', async () => {
    const generatedService = {
      createAgentEdge: jest.fn(),
    };
    const service = new AgentEdgeClientService(
      generatedService as any,
      createPrisma() as any,
    );

    await expect(
      service.create(
        'org-1' as OrganizationId,
        'project-1' as ProjectId,
        {
          sourceNodeId: 'source-1',
          targetNodeId: 'target-1',
          type: AgentEdgeType.DependsOn,
          reasoning: 'Needs the dependency first',
        } as any,
        'token-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(generatedService.createAgentEdge).not.toHaveBeenCalled();
  });

  it('serializes incident edge Set request fields as JSON arrays', async () => {
    const generatedService = {
      findIncidentAgentEdges: jest.fn().mockReturnValue(of({ data: [] })),
    };
    const service = new AgentEdgeClientService(
      generatedService as any,
      createPrisma() as any,
    );
    const request = {
      nodeIds: new Set(['node-1']),
      types: new Set([AgentEdgeType.DependsOn]),
    };

    await service.findIncident(
      'org-1' as OrganizationId,
      'project-1' as ProjectId,
      request,
      'token-1',
    );

    const call = generatedService.findIncidentAgentEdges.mock.calls[0];
    expect(call).toEqual([
      'org-1',
      'project-1',
      request,
      expect.objectContaining({
        config: expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer token-1',
          }),
          transformRequest: expect.any(Array),
        }),
      }),
    ]);

    const transformRequest = call[3].config.transformRequest[0];
    expect(transformRequest(request)).toBe(
      JSON.stringify({ nodeIds: ['node-1'], types: ['DEPENDS_ON'] }),
    );
  });

  it('rejects reconnect updates missing endpoint entity types before calling graph service', async () => {
    const generatedService = {
      updateAgentEdge: jest.fn(),
    };
    const service = new AgentEdgeClientService(
      generatedService as any,
      createPrisma() as any,
    );

    await expect(
      service.update(
        'org-1' as OrganizationId,
        'project-1' as ProjectId,
        'edge-1',
        {
          sourceNodeId: 'source-2',
          lastModifiedBySessionId: 'session-1',
        },
        'token-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(generatedService.updateAgentEdge).not.toHaveBeenCalled();
  });

  it('passes reconnect endpoints and metadata through generated update calls', async () => {
    const response = {
      id: 'edge-1',
      sourceNodeId: 'source-2',
      sourceEntityType: AgentEdgeEndpointEntityType.Task,
      targetNodeId: 'target-2',
      targetEntityType: AgentEdgeEndpointEntityType.Task,
      type: AgentEdgeType.RelatedTo,
      reasoning: 'Updated edge',
      metadata: { lane: 'secondary' },
      createdAt: '2026-07-13T00:00:00.000Z',
      updatedAt: '2026-07-13T00:00:00.000Z',
    };
    const generatedService = {
      getAgentEdge: jest.fn().mockReturnValue(of({ data: storedEdge() })),
      updateAgentEdge: jest.fn().mockReturnValue(of({ data: response })),
    };
    const service = new AgentEdgeClientService(
      generatedService as any,
      createPrisma() as any,
    );
    const dto = {
      sourceNodeId: 'source-2',
      sourceEntityType: AgentEdgeEndpointEntityType.Task,
      targetNodeId: 'target-2',
      targetEntityType: AgentEdgeEndpointEntityType.Task,
      type: AgentEdgeType.RelatedTo,
      metadata: { lane: 'secondary' },
      reasoning: 'Updated edge',
      lastModifiedBySessionId: 'session-1',
    };

    await expect(
      service.update(
        'org-1' as OrganizationId,
        'project-1' as ProjectId,
        'edge-1',
        dto,
        'token-1',
      ),
    ).resolves.toEqual(response);

    expect(generatedService.updateAgentEdge).toHaveBeenCalledWith(
      'org-1',
      'project-1',
      'edge-1',
      dto,
      undefined,
      expect.objectContaining({
        config: expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer token-1',
          }),
        }),
      }),
    );
  });

  it('allows direct Graph writes that touch a non-published materialization', async () => {
    const generatedService = {
      createAgentEdge: jest.fn().mockReturnValue(
        of({
          data: {
            id: 'edge-1',
            sourceNodeId: 'source-1',
            targetNodeId: 'target-1',
            type: AgentEdgeType.RelatedTo,
          },
        }),
      ),
    };
    const prisma = createPrisma();
    prisma.db.workItemChangeSetMaterialization.findMany.mockResolvedValue([
      {
        id: 'materialization-1',
        affectedWorkItemIds: ['source-1'],
        affectedRelationshipIds: ['edge-1'],
      },
    ]);
    const service = new AgentEdgeClientService(
      generatedService as any,
      prisma as any,
    );

    await expect(
      service.create(
        'org-1' as OrganizationId,
        'project-1' as ProjectId,
        {
          id: 'edge-1',
          sourceNodeId: 'source-1',
          sourceEntityType: AgentEdgeEndpointEntityType.Task,
          targetNodeId: 'target-1',
          targetEntityType: AgentEdgeEndpointEntityType.Task,
          type: AgentEdgeType.RelatedTo,
          reasoning: 'conflicting write',
        },
        'token-1',
      ),
    ).resolves.toEqual(expect.objectContaining({ id: 'edge-1' }));
    expect(generatedService.createAgentEdge).toHaveBeenCalledTimes(1);
    expect(
      prisma.db.workItemChangeSetMaterialization.findMany,
    ).not.toHaveBeenCalled();
  });

  it('allows the active materialization owner through later queued Graph fences', async () => {
    const generatedService = {
      createAgentEdge: jest.fn().mockReturnValue(
        of({
          data: {
            id: 'edge-1',
            sourceNodeId: 'source-1',
            targetNodeId: 'target-1',
            type: AgentEdgeType.RelatedTo,
          },
        }),
      ),
    };
    const prisma = createPrisma();
    prisma.db.workItemChangeSetMaterialization.findMany.mockResolvedValue([
      {
        id: 'materialization-1',
        status: 'APPLYING',
        affectedWorkItemIds: ['source-1'],
        affectedRelationshipIds: ['edge-1'],
      },
      {
        id: 'materialization-2',
        status: 'PREPARED',
        affectedWorkItemIds: ['source-1'],
        affectedRelationshipIds: ['edge-1'],
      },
    ]);
    const service = new AgentEdgeClientService(
      generatedService as any,
      prisma as any,
    );

    await expect(
      service.create(
        'org-1' as OrganizationId,
        'project-1' as ProjectId,
        {
          id: 'edge-1',
          sourceNodeId: 'source-1',
          sourceEntityType: AgentEdgeEndpointEntityType.Task,
          targetNodeId: 'target-1',
          targetEntityType: AgentEdgeEndpointEntityType.Task,
          type: AgentEdgeType.RelatedTo,
          reasoning: 'owned materialization write',
        },
        'token-1',
        'materialization-1',
      ),
    ).resolves.toEqual(expect.objectContaining({ id: 'edge-1' }));
  });

  it('rejects new incident edges while a custom type cascade is pending', async () => {
    const generatedService = { createAgentEdge: jest.fn() };
    const prisma = createPrisma();
    prisma.db.task.findMany.mockResolvedValue([{ type: 'CUSTOM' }]);
    prisma.db.workItemTypeCascadeExecution.findFirst.mockResolvedValue({
      typeKey: 'CUSTOM',
    });
    const service = new AgentEdgeClientService(
      generatedService as any,
      prisma as any,
    );

    await expect(
      service.create(
        'org-1' as OrganizationId,
        'project-1' as ProjectId,
        {
          sourceNodeId: 'source-1',
          sourceEntityType: AgentEdgeEndpointEntityType.Task,
          targetNodeId: 'target-1',
          targetEntityType: AgentEdgeEndpointEntityType.Task,
          type: AgentEdgeType.RelatedTo,
          reasoning: 'blocked during cascade',
        },
        'token-1',
      ),
    ).rejects.toThrow("work-item type 'CUSTOM'");
    expect(generatedService.createAgentEdge).not.toHaveBeenCalled();
  });

  it('allows direct writes in a caller-owned preflight transaction', async () => {
    const prisma = createPrisma();
    prisma.db.workItemChangeSetMaterialization.findMany.mockResolvedValue([
      {
        id: 'materialization-1',
        affectedWorkItemIds: ['source-1'],
        affectedRelationshipIds: [],
      },
    ]);
    const service = new AgentEdgeClientService({} as any, prisma as any);

    await expect(
      (service as any).assertGraphWriteAllowed(
        prisma.db as any,
        'org-1' as OrganizationId,
        'project-1' as ProjectId,
        ['source-1', 'target-1'],
      ),
    ).resolves.toBeUndefined();

    expect(
      prisma.db.workItemChangeSetMaterialization.findMany,
    ).not.toHaveBeenCalled();
    expect(prisma.db.$transaction).not.toHaveBeenCalled();
  });
  it('commits the preflight transaction before starting the Graph request', async () => {
    const events: string[] = [];
    const generatedService = {
      createAgentEdge: jest.fn().mockImplementation(() => {
        events.push('graph-request');
        return of({ data: { id: 'edge-1' } });
      }),
    };
    const prisma = createPrisma();
    (prisma.db.$transaction as jest.Mock).mockImplementation(
      async (callback: (transaction: unknown) => unknown) => {
        const result = await callback(prisma.db);
        events.push('transaction-committed');
        return result;
      },
    );
    const service = new AgentEdgeClientService(
      generatedService as any,
      prisma as any,
    );

    await service.create(
      'org-1' as OrganizationId,
      'project-1' as ProjectId,
      {
        id: 'edge-1',
        sourceNodeId: 'source-1',
        sourceEntityType: AgentEdgeEndpointEntityType.Task,
        targetNodeId: 'target-1',
        targetEntityType: AgentEdgeEndpointEntityType.Task,
        type: AgentEdgeType.RelatedTo,
        reasoning: 'post-commit publication',
      },
      'token-1',
    );

    expect(events).toEqual(['transaction-committed', 'graph-request']);
  });
});

describe('AgentEdgeClientService live link events', () => {
  const org = 'org-1' as OrganizationId;
  const project = 'project-1' as ProjectId;
  const graphConflict = {
    isAxiosError: true,
    response: { status: 409, data: { message: 'Relationship changed' } },
  };

  function harness(graph: Partial<Record<keyof AgentEdgesService, jest.Mock>>) {
    const outbox = { storeEvent: jest.fn().mockResolvedValue('outbox-1') };
    const service = new AgentEdgeClientService(
      graph as unknown as AgentEdgesService,
      createPrisma() as unknown as PrismaService,
      new AgentEdgeEventService(
        new DomainEventPublisher(outbox as unknown as OutboxStore),
      ),
    );
    const stored = () =>
      outbox.storeEvent.mock.calls.map(([event]) => ({
        eventType: event.eventType,
        aggregateId: event.aggregateId,
        payload: event.payload,
      }));
    return { service, outbox, stored };
  }

  const createDto: CreateAgentEdgeDto = {
    id: 'edge-1',
    sourceNodeId: 'source-1',
    sourceEntityType: AgentEdgeEndpointEntityType.Task,
    targetNodeId: 'target-1',
    targetEntityType: AgentEdgeEndpointEntityType.Task,
    type: AgentEdgeType.DependsOn,
    reasoning: 'Needs the API first',
  };

  it('publishes edge.created with the link and both endpoints once Graph has written it', async () => {
    const { service, stored } = harness({
      createAgentEdge: jest.fn().mockReturnValue(of({ data: storedEdge() })),
    });

    await service.create(org, project, createDto, 'token-1');

    expect(stored()).toEqual([
      {
        eventType: 'edge.created',
        aggregateId: 'edge-1',
        payload: {
          payloadType: 'edge.created',
          organizationId: org,
          projectId: project,
          edgeId: 'edge-1',
          edgeType: 'DEPENDS_ON',
          source: { entityId: 'source-1', entityType: 'TASK' },
          target: { entityId: 'target-1', entityType: 'TASK' },
        },
      },
    ]);
  });

  it('publishes nothing when Graph rejects the write', async () => {
    const { service, outbox } = harness({
      createAgentEdge: jest
        .fn()
        .mockReturnValue(throwError(() => graphConflict)),
    });

    await expect(
      service.create(org, project, createDto, 'token-1'),
    ).rejects.toBeDefined();

    expect(outbox.storeEvent).not.toHaveBeenCalled();
  });

  it('publishes one edge.created per link a batch wrote, and none for failed entries', async () => {
    const { service, stored } = harness({
      createAgentEdgesBatch: jest.fn().mockReturnValue(
        of({
          data: {
            results: [
              { index: 0, success: true, edge: storedEdge() },
              { index: 1, success: false, error: 'Endpoint missing' },
            ],
          },
        }),
      ),
    });

    await service.createBatch(
      org,
      project,
      [createDto, { ...createDto, id: 'edge-2', targetNodeId: 'missing' }],
      'token-1',
    );

    expect(stored().map(({ aggregateId }) => aggregateId)).toEqual(['edge-1']);
  });

  it('names the previous endpoint when an update reconnects the link', async () => {
    const { service, stored } = harness({
      getAgentEdge: jest.fn().mockReturnValue(of({ data: storedEdge() })),
      updateAgentEdge: jest
        .fn()
        .mockReturnValue(
          of({ data: storedEdge({ targetNodeId: 'target-2' }) }),
        ),
    });

    await service.update(
      org,
      project,
      'edge-1',
      {
        targetNodeId: 'target-2',
        targetEntityType: AgentEdgeEndpointEntityType.Task,
        lastModifiedBySessionId: 'session-1',
      },
      'token-1',
    );

    expect(stored()).toEqual([
      expect.objectContaining({
        eventType: 'edge.updated',
        payload: expect.objectContaining({
          edgeId: 'edge-1',
          source: { entityId: 'source-1', entityType: 'TASK' },
          target: { entityId: 'target-2', entityType: 'TASK' },
          previousTarget: { entityId: 'target-1', entityType: 'TASK' },
        }),
      }),
    ]);
    expect(stored()[0]!.payload).not.toHaveProperty('previousSource');
  });

  it("publishes edge.deleted with the removed link's endpoints after Graph deletes it", async () => {
    const { service, stored } = harness({
      getAgentEdge: jest.fn().mockReturnValue(of({ data: storedEdge() })),
      deleteAgentEdge: jest.fn().mockReturnValue(of({ data: undefined })),
    });

    await service.delete(org, project, 'edge-1', 'token-1');

    expect(stored()).toEqual([
      expect.objectContaining({
        eventType: 'edge.deleted',
        aggregateId: 'edge-1',
        payload: expect.objectContaining({
          edgeType: 'DEPENDS_ON',
          source: { entityId: 'source-1', entityType: 'TASK' },
          target: { entityId: 'target-1', entityType: 'TASK' },
        }),
      }),
    ]);
  });

  it('publishes nothing when Graph refuses the delete', async () => {
    const { service, outbox } = harness({
      getAgentEdge: jest.fn().mockReturnValue(of({ data: storedEdge() })),
      deleteAgentEdge: jest
        .fn()
        .mockReturnValue(throwError(() => graphConflict)),
    });

    await expect(
      service.delete(org, project, 'edge-1', 'token-1'),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(outbox.storeEvent).not.toHaveBeenCalled();
  });

  it('keeps a successful write successful when the event cannot be stored', async () => {
    const { service, outbox } = harness({
      createAgentEdge: jest.fn().mockReturnValue(of({ data: storedEdge() })),
    });
    outbox.storeEvent.mockRejectedValue(new Error('outbox unavailable'));

    await expect(
      service.create(org, project, createDto, 'token-1'),
    ).resolves.toEqual(storedEdge());
  });
});

function storedEdge(overrides: Partial<AgentEdge> = {}): AgentEdge {
  return {
    id: 'edge-1',
    sourceNodeId: 'source-1',
    sourceEntityType: AgentEdgeEndpointEntityType.Task,
    targetNodeId: 'target-1',
    targetEntityType: AgentEdgeEndpointEntityType.Task,
    type: AgentEdgeType.DependsOn,
    reasoning: 'Needs the API first',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function createPrisma() {
  const db = {
    $queryRaw: jest.fn().mockResolvedValue([{ pg_advisory_xact_lock: null }]),
    workItemChangeSetMaterialization: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    task: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    workItemTypeCascadeExecution: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  return {
    db: {
      ...db,
      $transaction: jest.fn(async (callback) => callback(db)),
    },
  };
}
