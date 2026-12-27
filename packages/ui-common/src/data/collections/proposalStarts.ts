import { queryOptions } from "@tanstack/react-query";
import { SuggestionType } from "../../api";
import { suggestionsClient } from "../../clients/serviceClients";
import { captureRequestOptions } from "../core/requestInitiator";
import { dataLayerQueryPolicy } from "../query/queryPolicy";

/** What was started from an approved proposal: a Test run, or a session or conversation. */
export type ProposalStartKind = "TEST_PROPOSAL_RUN" | "PROPOSAL_SESSION";

const DECISION_TYPES: Record<ProposalStartKind, SuggestionType> = {
  TEST_PROPOSAL_RUN: SuggestionType.TestProposalRun,
  PROPOSAL_SESSION: SuggestionType.ProposalSession,
};

/** The agent session last started from an approved proposal, or null. */
export function proposalStartOptions(
  organizationId: string,
  proposalId: string,
  kind: ProposalStartKind,
) {
  return queryOptions({
    ...dataLayerQueryPolicy,
    queryKey: ["proposalStart", organizationId, proposalId, kind],
    queryFn: async ({ signal }): Promise<string | null> => {
      const response = await suggestionsClient.getSuggestionDecision(
        {
          organizationId,
          type: DECISION_TYPES[kind],
          suggestionId: proposalId,
        },
        { ...captureRequestOptions(), signal },
      );
      const decision = response.data.data;
      if (!decision) {
        throw new Error("Missing record of what was started from the proposal");
      }

      const { accepted, metadata } = decision;
      const isStart =
        metadata?.kind === "TEST_PROPOSAL_RUN" ||
        metadata?.kind === "PROPOSAL_SESSION";

      return accepted && isStart ? metadata.agentSessionId : null;
    },
  });
}
