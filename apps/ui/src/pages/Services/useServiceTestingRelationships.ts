import {
  AgentEdgeEndpointEntityType,
  AgentEdgeType,
  type AgentEdgeResponseDto,
  type ListServices200Response,
  type ServiceDto,
} from "@hey-hey/contracts/api";
import { agentEdgesClient, dataClient } from "@hey-hey/ui-common/clients";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export function useServiceTestingRelationships(
  organizationId: string,
  projectId: string,
  serviceId: string,
) {
  const queryClient = useQueryClient();
  const scope = { organizationId, projectId };
  const queryPrefix = [
    "service-testing-relationships",
    organizationId,
    projectId,
  ];
  const relationships = useQuery({
    queryKey: [...queryPrefix, serviceId],
    queryFn: async () => {
      const groups = await Promise.all(
        [{ sourceNodeId: serviceId }, { targetNodeId: serviceId }].map(
          async (endpoint) => {
            const edges: AgentEdgeResponseDto[] = [];
            let page = 0;
            let totalPages: number;
            do {
              const { data } = await agentEdgesClient.listAgentEdges({
                ...scope,
                ...endpoint,
                type: AgentEdgeType.TestedBy,
                page,
                size: 100,
              });
              edges.push(...(data.content ?? []));
              totalPages = data.page?.totalPages ?? 0;
              page++;
            } while (page < totalPages);
            return edges;
          },
        ),
      );
      const byId = new Map(groups.flat().map((edge) => [edge.id, edge]));
      return [...byId.values()];
    },
  });

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: queryPrefix });
  const save = useMutation({
    mutationFn: async (draft: {
      agentEdgeId?: string;
      testerId: string;
      reasoning: string;
    }) => {
      if (draft.agentEdgeId) {
        await agentEdgesClient.updateAgentEdge({
          ...scope,
          agentEdgeId: draft.agentEdgeId,
          updateAgentEdgeRequest: { reasoning: draft.reasoning },
        });
        return;
      }
      await agentEdgesClient.createAgentEdge({
        ...scope,
        createAgentEdgeRequest: {
          type: AgentEdgeType.TestedBy,
          sourceNodeId: serviceId,
          targetNodeId: draft.testerId,
          sourceEntityType: AgentEdgeEndpointEntityType.Service,
          targetEntityType: AgentEdgeEndpointEntityType.Service,
          reasoning: draft.reasoning,
        },
      });
    },
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (agentEdgeId: string) =>
      agentEdgesClient.deleteAgentEdge({ ...scope, agentEdgeId }),
    onSuccess: refresh,
  });

  return { relationships, save, remove };
}

export function useTestingServiceOptions(
  organizationId: string,
  projectId: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["testing-service-options", organizationId, projectId],
    enabled,
    queryFn: async () => {
      const services: ServiceDto[] = [];
      const limit = 50;
      for (let page = 1; ; page++) {
        const { data } = await dataClient.request<ListServices200Response>({
          method: "GET",
          url: `/organizations/${organizationId}/services`,
          params: { projectId, page, limit },
        });
        const batch = data.data ?? [];
        services.push(...batch);
        if (batch.length < limit) {
          return services;
        }
      }
    },
  });
}
