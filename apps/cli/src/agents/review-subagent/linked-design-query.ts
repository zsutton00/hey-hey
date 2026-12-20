import { AgentEdgeType } from '@hey-hey/contracts/api/models';

const excludedEdges = new Set<AgentEdgeType>([
  AgentEdgeType.Standard,
  AgentEdgeType.Conditional,
  AgentEdgeType.Loop,
  AgentEdgeType.ProposedTogether,
]);
export const linkedDesignQuery = `query ReviewLinkedDesigns($id: ID!, $type: String!, $edges: [EdgeType!]!, $page: Int!, $limit: Int!) {
  workItems(type: $type, relatedTo: { entityId: $id, entityType: Task, edgeTypes: $edges }, page: $page, limit: $limit) {
    id name type status archivedAt
  }
}`;

export const designEdgeNames = Object.entries(AgentEdgeType)
  .filter(([, value]) => !excludedEdges.has(value))
  .map(([name]) => name);
