import { TestsCheckingProposalTarget } from "./TestsCheckingProposalTarget";
import { useFutureOfferCheck } from "../../data/hooks/useFutureOfferCheck";
import {
  Alert,
  Box,
  Chip,
  CircularProgress,
  Stack,
  Typography,
} from "@mui/material";
import React, { useCallback, useEffect, useMemo, useRef } from "react";
import {
  ProposalAction,
  ProposalStatus,
  WorkItemChangeSetMaterializationState,
  type ProposalResponseDto,
  type UpdateProposalDto,
} from "../../api";
import { proposalsClient } from "../../clients/serviceClients";
import { useInvalidateConversation } from "../../data/hooks/useInvalidateConversation";
import { useInvalidateProposalReview } from "../../data/hooks/useInvalidateProposalReview";
import { useProposal } from "../../data/hooks/useProposal";
import logger from "../../utils/logger";
import { EntityLinkWithPreview } from "../Entity";
import { InteractionComponent } from "../InteractionComponent";
import {
  CreateProposal,
  DeleteProposal,
  UpdateProposal,
  isWorkItemGraphProposal,
  type OnAppliedProposal,
  type OnApplyProposal,
} from "../ProposalDispatchers";
import { getProposalDisplayTitle } from "../ProposalDispatchers/getProposalDisplayTitle";
import { ProposalGroupReview } from "../ProposalGroupReview";
import { formatProposalAction } from "../ProposalDispatchers/ProposalHeader";

const PROPOSAL_STATUS_LABEL: Record<ProposalStatus, string> = {
  [ProposalStatus.Draft]: "Needs review",
  [ProposalStatus.Approved]: "Approved",
  [ProposalStatus.Rejected]: "Rejected",
};

const formatTargetEntityType = (value: string): string =>
  value
    .split("_")
    .map((part) => part.charAt(0) + part.slice(1).toLowerCase())
    .join(" ");

const APPROVAL_TYPE_LABEL: Record<string, string> = {
  APPROVAL: "Approved",
  REJECTION: "Rejected",
};

const formatApprovalType = (value: string): string =>
  APPROVAL_TYPE_LABEL[value] ?? "Review decision";

const STATUS_COLOR: Record<
  string,
  "default" | "warning" | "success" | "error"
> = {
  [ProposalStatus.Draft]: "default",
  [ProposalStatus.Approved]: "success",
  [ProposalStatus.Rejected]: "error",
};

export interface ProposalReviewProps {
  proposalId: string;
  organizationId: string;
  projectId: string;
  /** Called once after a graph change set reports complete materialization. */
  onApplied?: OnAppliedProposal;
  /** Supplies the already-loaded display title to canonical page owners. */
  onPresentationLoaded?: (label: string) => void;
  /** Lets a page put its own chrome around a single proposal's review. */
  renderFrame?: (
    content: React.ReactNode,
    proposal: ProposalResponseDto,
  ) => React.ReactNode;
}

/**
 * One proposal's review, with its approve and reject controls, wherever it is
 * shown. A grouped proposal opens its whole group.
 */
export const ProposalReview: React.FC<ProposalReviewProps> = ({
  proposalId,
  organizationId,
  projectId,
  onApplied,
  onPresentationLoaded,
  renderFrame,
}) => {
  const { proposal, isLoading, error, refetch } = useProposal(
    organizationId,
    projectId,
    proposalId,
  );

  if (isLoading) {
    return (
      <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}>
        <CircularProgress />
      </Box>
    );
  }

  if (error || !proposal) {
    return (
      <Alert severity="error" sx={{ m: 2 }}>
        {error?.message ?? "Proposal not found"}
      </Alert>
    );
  }

  if (proposal.groupMembership) {
    return (
      <Box sx={{ p: 3 }}>
        <ProposalGroupReview
          organizationId={organizationId}
          projectId={projectId}
          groupId={proposal.groupMembership.groupId}
        />
      </Box>
    );
  }

  return (
    <ProposalReviewLoaded
      key={proposal.id}
      proposal={proposal}
      organizationId={organizationId}
      projectId={projectId}
      refetch={refetch}
      onApplied={onApplied}
      onPresentationLoaded={onPresentationLoaded}
      renderFrame={renderFrame}
    />
  );
};

interface ProposalReviewLoadedProps extends Pick<
  ProposalReviewProps,
  | "organizationId"
  | "projectId"
  | "onApplied"
  | "onPresentationLoaded"
  | "renderFrame"
> {
  proposal: ProposalResponseDto;
  refetch: () => Promise<unknown>;
}

const ProposalReviewLoaded: React.FC<ProposalReviewLoadedProps> = ({
  proposal,
  organizationId,
  projectId,
  refetch,
  onApplied,
  onPresentationLoaded,
  renderFrame,
}) => {
  const invalidateConversation = useInvalidateConversation();
  const invalidateReview = useInvalidateProposalReview();
  const appliedNotificationIdsRef = useRef(new Set<string>());

  useEffect(() => {
    onPresentationLoaded?.(getProposalDisplayTitle(proposal));
  }, [onPresentationLoaded, proposal]);

  const notifyApplied = useCallback(
    async (proposalId: string): Promise<void> => {
      if (!onApplied || appliedNotificationIdsRef.current.has(proposalId))
        return;
      appliedNotificationIdsRef.current.add(proposalId);
      await onApplied(proposalId);
    },
    [onApplied],
  );

  const checkAppliedProposal = useFutureOfferCheck();

  const handleApply = useCallback(
    async (
      id: string,
      approvalRequest: Pick<
        UpdateProposalDto,
        "reviewedReconciliationRevisionId"
      > = {},
    ) => {
      if (proposal.id !== id) throw new Error(`Proposal ${id} not found`);

      logger.info("ui", "Approving proposal", {
        proposalId: id,
        projectId: proposal.projectId,
      });

      let approvedProposal: ProposalResponseDto;
      try {
        const response = await proposalsClient.updateProposal({
          organizationId: proposal.organizationId,
          projectId: proposal.projectId,
          proposalId: id,
          updateProposalDto: {
            status: ProposalStatus.Approved,
            ...approvalRequest,
          },
        });
        if (!response.data.data) {
          throw new Error(
            "Proposal approval response omitted the proposal state.",
          );
        }
        approvedProposal = response.data.data;
        checkAppliedProposal(approvedProposal);
      } finally {
        invalidateReview(proposal.organizationId, proposal.projectId);
        await refetch().catch(() => null);
      }

      if (proposal.conversationId) {
        invalidateConversation(proposal.conversationId);
      }
      return approvedProposal;
    },
    [
      proposal,
      refetch,
      invalidateConversation,
      invalidateReview,
      checkAppliedProposal,
    ],
  );

  useEffect(() => {
    if (
      isWorkItemGraphProposal(proposal) &&
      proposal.status === ProposalStatus.Approved &&
      proposal.materialization?.state ===
        WorkItemChangeSetMaterializationState.Published
    ) {
      void notifyApplied(proposal.id).catch(() => undefined);
    }
  }, [notifyApplied, proposal]);

  useEffect(() => {
    if (
      !isWorkItemGraphProposal(proposal) ||
      proposal.materialization?.state !==
        WorkItemChangeSetMaterializationState.Applying
    ) {
      return undefined;
    }
    const interval = window.setInterval(() => {
      void refetch();
    }, 1000);
    return () => window.clearInterval(interval);
  }, [proposal, refetch]);

  const handleReject = useCallback(
    async (id: string, reason: string) => {
      if (proposal.id !== id) throw new Error(`Proposal ${id} not found`);

      logger.info("ui", "Rejecting proposal", {
        proposalId: id,
        projectId: proposal.projectId,
        reason,
      });

      try {
        await proposalsClient.rejectProposal({
          organizationId: proposal.organizationId,
          projectId: proposal.projectId,
          proposalId: id,
          rejectProposalDto: { reason },
        });
      } finally {
        invalidateReview(proposal.organizationId, proposal.projectId);
        await refetch().catch(() => null);
      }

      if (proposal.conversationId) {
        invalidateConversation(proposal.conversationId);
      }
    },
    [proposal, refetch, invalidateConversation, invalidateReview],
  );

  const content = (
    <Stack spacing={3} sx={{ p: 3 }}>
      <InteractionComponent
        entityId={proposal.id}
        entityType="PROPOSAL"
        hasProposalSupport
        entityTitle={getProposalDisplayTitle(proposal)}
        organizationId={organizationId}
        projectId={projectId}
        draggable={false}
        size="medium"
      >
        <Stack spacing={1.5}>
          <Stack
            direction="row"
            spacing={1}
            alignItems="center"
            flexWrap="wrap"
          >
            <Chip
              label={
                PROPOSAL_STATUS_LABEL[proposal.status] ??
                "Review status unavailable"
              }
              size="small"
              color={STATUS_COLOR[proposal.status] ?? "default"}
            />
            <Chip
              label={formatProposalAction(proposal.action)}
              size="small"
              variant="outlined"
            />
          </Stack>

          <Stack direction="row" spacing={1} alignItems="center">
            <Typography variant="body2" color="text.secondary">
              Target:
            </Typography>
            <EntityLinkWithPreview
              label={formatTargetEntityType(proposal.targetEntityType)}
              entityId={proposal.targetEntityId}
              entityType={proposal.targetEntityType}
              projectId={projectId}
              organizationId={organizationId}
            />
          </Stack>
        </Stack>
      </InteractionComponent>

      {proposal.targetEntityType === "TASK" &&
        proposal.action === "UPDATE" &&
        proposal.targetEntityId && (
          <TestsCheckingProposalTarget
            organizationId={organizationId}
            projectId={projectId}
            targetId={proposal.targetEntityId}
          />
        )}
      <ProposalContent
        proposal={proposal}
        organizationId={organizationId}
        projectId={projectId}
        onApply={handleApply}
        onApplied={notifyApplied}
        onReject={handleReject}
      />

      <ProposalApprovals proposal={proposal} />
    </Stack>
  );

  return <>{renderFrame ? renderFrame(content, proposal) : content}</>;
};

const ProposalContent: React.FC<{
  proposal: ProposalResponseDto;
  organizationId: string;
  projectId: string;
  onApply: OnApplyProposal;
  onApplied: OnAppliedProposal;
  onReject: (id: string, reason: string) => Promise<void>;
}> = ({
  proposal,
  organizationId,
  projectId,
  onApply,
  onApplied,
  onReject,
}) => {
  const proposals = useMemo(() => [proposal], [proposal]);
  // Eval output is never application-eligible: show it read-only from its
  // retained content. The server refuses approval regardless.
  const renderMode =
    proposal.applicationEligible === false ? "evaluation-output" : "detail";

  if (proposal.action === ProposalAction.Create) {
    return (
      <CreateProposal
        proposals={proposals}
        onApply={onApply}
        onApplied={isWorkItemGraphProposal(proposal) ? onApplied : undefined}
        onReject={onReject}
        allProposals={proposals}
        renderMode={renderMode}
      />
    );
  }

  if (
    proposal.action === ProposalAction.Update ||
    proposal.action === ProposalAction.VersionedUpdate
  ) {
    return (
      <UpdateProposal
        proposals={proposals}
        onApply={onApply}
        onApplied={
          isWorkItemGraphProposal(proposal) ||
          proposal.action === ProposalAction.VersionedUpdate
            ? onApplied
            : undefined
        }
        onReject={onReject}
        organizationId={organizationId}
        projectId={projectId}
        allProposals={proposals}
        renderMode={renderMode}
      />
    );
  }

  if (proposal.action === ProposalAction.Delete) {
    return (
      <DeleteProposal
        proposals={proposals}
        onApply={onApply}
        onApplied={isWorkItemGraphProposal(proposal) ? onApplied : undefined}
        onReject={onReject}
        organizationId={organizationId}
        projectId={projectId}
        allProposals={proposals}
        renderMode={renderMode}
      />
    );
  }

  return (
    <Alert severity="info">This proposal uses an unsupported action.</Alert>
  );
};

const ProposalApprovals: React.FC<{
  proposal: ProposalResponseDto;
}> = ({ proposal }) => {
  const approvals = proposal.approvals ?? [];
  if (approvals.length === 0) return null;

  return (
    <Stack spacing={1}>
      <Typography variant="subtitle2">Approval History</Typography>
      {approvals.map((approval) => (
        <Stack
          key={`${approval.userId}-${approval.createdAt}`}
          direction="row"
          spacing={1}
          alignItems="center"
        >
          <Chip
            label={formatApprovalType(approval.type)}
            size="small"
            color={approval.type === "APPROVAL" ? "success" : "error"}
            variant="outlined"
          />
          <Typography variant="body2" color="text.secondary">
            Recorded by a reviewer
          </Typography>
          {approval.reason && (
            <Typography variant="body2" color="text.secondary">
              — {approval.reason}
            </Typography>
          )}
          <Typography variant="caption" color="text.disabled">
            {new Date(approval.createdAt).toLocaleString()}
          </Typography>
        </Stack>
      ))}
    </Stack>
  );
};
