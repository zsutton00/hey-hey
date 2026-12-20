import { DialogContent } from "@mui/material";
import { FunctionalDialog } from "../Modals";
import { ProposalReview } from "../ProposalDetail/ProposalReview";

/**
 * A run's proposal reviewed in place. It stays open after a decision so the
 * result, or a failure to apply, can be read.
 */
export function RunProposalReviewDialog({
  organizationId,
  projectId,
  proposalId,
  onClose,
}: {
  organizationId: string;
  projectId: string;
  proposalId: string;
  onClose: () => void;
}) {
  return (
    <FunctionalDialog
      open
      onClose={onClose}
      fullWidth
      maxWidth="lg"
      workTitle="Review proposal"
      data-testid="task-monitor-proposal-dialog"
    >
      <DialogContent>
        <ProposalReview
          organizationId={organizationId}
          projectId={projectId}
          proposalId={proposalId}
        />
      </DialogContent>
    </FunctionalDialog>
  );
}
