import {
  AgentEdgeType,
  type AgentEdgeResponseDto,
} from "@hey-hey/contracts/api";
import { agentEdgesClient } from "@hey-hey/ui-common/clients";
import { serviceTestingRelationshipKeys } from "@hey-hey/ui-common/data";
import { useQuery } from "@tanstack/react-query";

export function useServiceTestingRelationships(
  organizationId: string,
  projectId: string,
  serviceId: string,
) {
  const scope = { organizationId, projectId };

  return useQuery({
    queryKey: serviceTestingRelationshipKeys.forService(
      organizationId,
      projectId,
      serviceId,
    ),
    queryFn: async () => {
      const groups = await Promise.all(
        [{ sourceNodeId: serviceId }, { targetNodeId: serviceId }].map(
          async (endpoint) => {
            const edges: AgentEdgeResponseDto[] = [];
            let page = 0;
            let totalPages: number;
            do {
              const response = await agentEdgesClient.listAgentEdges({
                ...scope,
                ...endpoint,
                type: AgentEdgeType.TestedBy,
                page,
                size: 100,
              });
              const data = response.data.data;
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
}
