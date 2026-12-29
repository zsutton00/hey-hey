import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  proposalStartOptions,
  type ProposalStartKind,
} from "../collections/proposalStarts";

/** The session started from an approved proposal, wherever it is shown. */
export function useProposalStart(
  organizationId: string,
  proposalId: string,
  kind: ProposalStartKind,
  { enabled }: { enabled: boolean },
) {
  return useQuery({
    ...proposalStartOptions(organizationId, proposalId, kind),
    enabled,
  });
}

/** Keeps every open copy of a proposal in step with what was started from it. */
export function useProposalStartUpdates(
  organizationId: string,
  kind: ProposalStartKind,
) {
  const client = useQueryClient();

  return useMemo(
    () => ({
      markStarted: async (proposalId: string, agentSessionId: string) => {
        const { queryKey } = proposalStartOptions(
          organizationId,
          proposalId,
          kind,
        );
        // A read already in flight would put back the answer from before the start.
        await client.cancelQueries({ queryKey });
        client.setQueryData(queryKey, agentSessionId);
      },
      refresh: (proposalId: string) =>
        client.invalidateQueries({
          queryKey: proposalStartOptions(organizationId, proposalId, kind)
            .queryKey,
        }),
    }),
    [client, organizationId, kind],
  );
}
