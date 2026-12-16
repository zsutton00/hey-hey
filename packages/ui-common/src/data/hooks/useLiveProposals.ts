import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import {
  ProposalStatus,
  WorkItemChangeSetMaterializationState,
  type ProposalResponseDto,
} from "../../api";
import { proposalQueryOptions } from "../collections/proposals";

/**
 * A decided proposal whose changes have finished landing will not change
 * again, so its embedded copy can be trusted without a read.
 */
const isSettled = (proposal: ProposalResponseDto): boolean => {
  if (proposal.status === ProposalStatus.Draft) {
    return false;
  }

  const materialization = proposal.materialization;
  return (
    !materialization ||
    materialization.state === WorkItemChangeSetMaterializationState.Published
  );
};

const isNewer = (
  candidate: ProposalResponseDto,
  current: ProposalResponseDto,
): boolean => Date.parse(candidate.updatedAt) > Date.parse(current.updatedAt);

const proposalOptions = (proposal: ProposalResponseDto) =>
  proposalQueryOptions(
    proposal.organizationId,
    proposal.projectId,
    proposal.id,
  );

const combineData = (
  results: ReadonlyArray<{ data: ProposalResponseDto | null | undefined }>,
) => results.map((result) => result.data);

/**
 * Resolves proposals embedded in a conversation message (or any other
 * carrier) to the live record in the proposal cache, the same record
 * `useProposal` and the Proposal Page read.
 *
 * The carrier keeps which proposals it shows and in what order; each
 * proposal's state comes from the cache. The embedded copy is only the
 * initial value for a proposal not cached yet and is never written over a
 * cached record. A pending copy is seeded as stale so the card reads the
 * server once; a copy newer than the cached record re-reads that record.
 * Returning to the tab or reconnecting re-reads mounted proposals whatever
 * their age, because a rejection elsewhere is not pushed.
 */
export function useLiveProposals(
  proposals: readonly ProposalResponseDto[],
): ProposalResponseDto[] {
  const queryClient = useQueryClient();

  const liveData = useQueries({
    queries: proposals.map((proposal) => ({
      ...proposalOptions(proposal),
      initialData: proposal,
      initialDataUpdatedAt: isSettled(proposal) ? undefined : 0,
      refetchOnWindowFocus: "always" as const,
      refetchOnReconnect: "always" as const,
    })),
    combine: combineData,
  });

  useEffect(() => {
    for (const proposal of proposals) {
      const { queryKey } = proposalOptions(proposal);
      const cached = queryClient.getQueryData(queryKey);
      if (cached && isNewer(proposal, cached)) {
        void queryClient.invalidateQueries({ queryKey, exact: true });
      }
    }
  }, [proposals, queryClient]);

  return useMemo(
    () => proposals.map((proposal, index) => liveData[index] ?? proposal),
    [proposals, liveData],
  );
}
