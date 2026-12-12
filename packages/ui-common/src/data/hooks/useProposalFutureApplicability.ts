import { skipToken, useQuery } from "@tanstack/react-query";
import type { FutureRevisionResponse } from "../../api";
import { proposalsClient } from "../../clients/serviceClients";

export const proposalFutureApplicabilityKey = "proposal-future-applicability";

export function useProposalFutureApplicability(
  future: FutureRevisionResponse | undefined,
  review?: {
    approvalDisabled: boolean;
    state: { futureRevision?: number } | null;
  } | null,
) {
  const query = useQuery({
    queryKey: [
      proposalFutureApplicabilityKey,
      future?.organizationId,
      future?.projectId,
      future?.id,
      future?.revision,
      future?.outcome,
      future?.completionEligibility.eligible,
    ],
    queryFn: future
      ? async () => {
          const { organizationId, projectId, id: futureId } = future;
          const result = await proposalsClient.getProposalFutureApplicability({
            organizationId,
            projectId,
            futureId,
          });
          if (!result.data.data) {
            throw new Error("Application readiness unavailable");
          }
          return result.data.data;
        }
      : skipToken,
    staleTime: 0,
  });
  const data =
    query.isSuccess && query.data.revision === future?.revision
      ? query.data
      : undefined;
  const reviewedRevision = review?.state?.futureRevision;
  const ready =
    data?.canApply &&
    !review?.approvalDisabled &&
    (reviewedRevision === undefined || reviewedRevision === future?.revision);

  const readiness =
    query.isFetching || query.isPending
      ? "checking"
      : !data
        ? "unavailable"
        : ready
          ? "ready"
          : "blocked";
  return {
    readiness,
    blockers: data?.blockers,
    error: query.error,
    refetch: query.refetch,
  };
}
