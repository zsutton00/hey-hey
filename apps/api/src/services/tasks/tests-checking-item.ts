import { AgentEdgeType } from '../../generated/graphs/model/agentEdgeType';
import type { AgentEdgeClientService } from '../agent-edge-client.service';
import type { OrganizationId, ProjectId } from '../../types';

/**
 * The Tests that check an item, found through the item's incoming CHECKS
 * links alone: one indexed Graph read on the link label and the item's node.
 * Tests that do not check the item are never read. For a requirement, pass
 * its Feature; the caller then reads only these Tests' lists to see which
 * requirement each one checks.
 */
export async function findTestsCheckingItem(
  agentEdgeClient: Pick<AgentEdgeClientService, 'findIncident'>,
  organizationId: OrganizationId,
  projectId: ProjectId,
  itemId: string,
  token: string,
): Promise<string[]> {
  const edges = await agentEdgeClient.findIncident(
    organizationId,
    projectId,
    { nodeIds: new Set([itemId]), types: new Set([AgentEdgeType.Checks]) },
    token,
  );
  const testIds = edges
    .filter(
      (edge) =>
        edge.type === AgentEdgeType.Checks && edge.targetNodeId === itemId,
    )
    .map((edge) => edge.sourceNodeId);
  return [...new Set(testIds)];
}
