import { queryOptions } from "@tanstack/react-query";
import { SuggestionType } from "../../api";
import { suggestionsClient } from "../../clients/serviceClients";
import { captureRequestOptions } from "../core/requestInitiator";
import { dataLayerQueryPolicy } from "../query/queryPolicy";

/** The session of the run started from an approved Test proposal, or null. */
export function testProposalRunOptions(
  organizationId: string,
  proposalId: string,
) {
  return queryOptions({
    ...dataLayerQueryPolicy,
    queryKey: ["testProposalRun", organizationId, proposalId],
    queryFn: async ({ signal }): Promise<string | null> => {
      const response = await suggestionsClient.getSuggestionDecision(
        {
          organizationId,
          type: SuggestionType.TestProposalRun,
          suggestionId: proposalId,
        },
        { ...captureRequestOptions(), signal },
      );
      const decision = response.data.data;
      if (!decision) {
        throw new Error("Missing Test proposal run record");
      }

      return decision.accepted &&
        decision.metadata?.kind === "TEST_PROPOSAL_RUN"
        ? decision.metadata.agentSessionId
        : null;
    },
  });
}
