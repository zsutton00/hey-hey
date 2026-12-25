import { useQuery, useQueryClient } from "@tanstack/react-query";
import { testProposalRunOptions } from "../collections/testProposalRuns";

/** The run started from an approved Test proposal, wherever it is shown. */
export function useTestProposalRun(organizationId: string, proposalId: string) {
  return useQuery(testProposalRunOptions(organizationId, proposalId));
}

/** Keeps every open copy of a proposal in step with the run started from it. */
export function useTestProposalRunUpdates(organizationId: string) {
  const client = useQueryClient();

  return {
    markStarted: async (proposalId: string, agentSessionId: string) => {
      const { queryKey } = testProposalRunOptions(organizationId, proposalId);
      // A read already in flight would put back the answer from before the run.
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, agentSessionId);
    },
    refresh: (proposalId: string) =>
      client.invalidateQueries({
        queryKey: testProposalRunOptions(organizationId, proposalId).queryKey,
      }),
  };
}
