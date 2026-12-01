import { useState } from "react";
import { ProposalAction, type ProposalResponseDto } from "../../api";
import { useLatestProposal } from "../../data/hooks/useLatestProposal";
import type { ProposalItemStatus } from "./types";

/**
 * Approval collapses the comparison when the renderer owns its disclosure.
 * Review surfaces that ask to `startExpanded` keep it open until the user collapses it.
 */
export function useUpdateProposalExpansion(
  proposal: ProposalResponseDto,
  status: ProposalItemStatus,
  presentationAction: ProposalAction | undefined,
  needsReconciliation: boolean,
  startExpanded: boolean,
  parentOwnsHeader: boolean,
) {
  const future = presentationAction === ProposalAction.VersionedUpdate;
  const { proposal: current } = useLatestProposal(
    proposal,
    future && !parentOwnsHeader,
  );
  const isApplied = future
    ? current.reviewedFuture?.outcome === "APPLIED"
    : status.state === "applied";
  const accepted =
    isApplied ||
    status.reviewAccepted ||
    (future && current.status === "APPROVED");
  const collapsible =
    !!accepted && !needsReconciliation && !(future && parentOwnsHeader);
  const initiallyExpanded = startExpanded || !collapsible;
  const [selection, setSelection] = useState({
    collapsible,
    isApplied,
    expanded: initiallyExpanded,
  });
  // Reset on the approval/application transition, including without a remount.
  if (
    selection.collapsible !== collapsible ||
    selection.isApplied !== isApplied
  ) {
    setSelection({ collapsible, isApplied, expanded: initiallyExpanded });
  }
  const expanded =
    selection.collapsible === collapsible && selection.isApplied === isApplied
      ? selection.expanded
      : initiallyExpanded;
  return {
    isApplied,
    collapsible,
    expanded,
    toggleExpanded: () =>
      setSelection({ collapsible, isApplied, expanded: !expanded }),
  };
}
