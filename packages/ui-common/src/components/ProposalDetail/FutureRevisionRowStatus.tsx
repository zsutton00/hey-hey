import { Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import type { FutureRevisionResponse, ProposalResponseDto } from "../../api";
import { useProposalFutureApplicability } from "../../data/hooks/useProposalFutureApplicability";
import { KEYS } from "../../i18n/keys";

const labels = KEYS.futureRevisionRow;

/** Label for a future from its recorded outcome and the live readiness read. */
export function getApplicationStatus(
  future: FutureRevisionResponse | undefined,
  applicability: ReturnType<typeof useProposalFutureApplicability>,
) {
  if (!future) {
    return labels.unavailable;
  }
  if (future.outcome === "APPLIED") {
    return future.appliedRevision === future.revision
      ? labels.applied
      : labels.unavailable;
  }
  if (future.outcome === "CANCELLED") {
    return labels.cancelled;
  }
  const { readiness, blockers } = applicability;
  if (readiness === "checking") {
    return labels.checking;
  }
  if (
    readiness === "unavailable" ||
    blockers?.includes("APPLIED") ||
    blockers?.includes("CANCELLED")
  ) {
    return labels.unavailable;
  }
  if (blockers?.includes("COMPLETION_INCOMPLETE")) {
    return labels.waiting;
  }
  return readiness === "ready" ? labels.ready : labels.blocked;
}

export function FutureRevisionRowStatus({
  proposal,
}: {
  proposal: ProposalResponseDto;
}) {
  const { t } = useTranslation();
  const future =
    proposal.reviewedFuture?.latestProposalId === proposal.id
      ? proposal.reviewedFuture
      : undefined;
  const applicability = useProposalFutureApplicability(
    future?.outcome === "STAGED" && future.completionEligibility.eligible
      ? future
      : undefined,
  );

  const waiting =
    future?.outcome === "STAGED" && !future.completionEligibility.eligible;

  return (
    <Typography variant="body2" color="text.secondary">
      {t(
        waiting ? labels.waiting : getApplicationStatus(future, applicability),
      )}
    </Typography>
  );
}
