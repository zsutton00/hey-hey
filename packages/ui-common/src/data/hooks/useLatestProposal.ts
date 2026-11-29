import type { ProposalResponseDto } from "../../api";
import { useProposal } from "./useProposal";

export function useLatestProposal(
  initial: ProposalResponseDto,
  enabled = true,
) {
  const detail = useProposal(
    initial.organizationId,
    initial.projectId,
    initial.id,
    { enabled },
  );
  const current = enabled ? detail.proposal : null;
  const initialFuture = initial.reviewedFuture;
  const currentFuture = current?.reviewedFuture;
  // Applying or cancelling a future can leave the proposal timestamp unchanged.
  const initialHasLaterOutcome =
    initialFuture &&
    currentFuture &&
    initialFuture.id === currentFuture.id &&
    initialFuture.revision === currentFuture.revision &&
    initialFuture.outcome !== "STAGED" &&
    currentFuture.outcome === "STAGED";
  const proposal =
    current &&
    (current.updatedAt > initial.updatedAt ||
      (current.updatedAt === initial.updatedAt && !initialHasLaterOutcome))
      ? current
      : initial;
  return { ...detail, proposal };
}
