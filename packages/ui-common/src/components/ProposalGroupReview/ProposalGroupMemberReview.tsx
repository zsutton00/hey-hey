import { useModalState } from "../Modals/useModalState";
import { FunctionalDialog as Dialog } from "../Modals/FunctionalDialog";
import {
  ProposalReconciliationReview,
  ProposalReconciliationContext,
} from "../ProposalReconciliation/ProposalReconciliationReview";
import {
  Alert,
  Box,
  Button,
  Chip,
  Collapse,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ProposalAction,
  ProposalApprovalType,
  ProposalGroupMemberExecutionState,
  ProposalStatus,
  TargetEntityType,
  type ProposalGroupMemberSnapshot,
  type ProposalResponseDto,
} from "../../api";
import { useAuth } from "../../contexts/AuthContext";
import { usePathService } from "../../contexts/PathServiceContext";
import { useLatestProposal } from "../../data/hooks/useLatestProposal";
import { useProposalFutureApplicability } from "../../data/hooks/useProposalFutureApplicability";
import { useWorkItem } from "../../data/hooks/useWorkItem";
import { getMemberActionability } from "./memberActionability";
import { BlockedMembersContext } from "./useBlockedMembers";
import {
  formatApprovalProgress,
  formatExecutionStatus,
  isWaitingForApproval,
} from "./proposalGroupStatusText";
import {
  CreateProposal,
  DeleteProposal,
  getProposalDisplayTitle,
  UpdateProposal,
} from "../ProposalDispatchers";
import { ProposalTitle } from "../ProposalDispatchers/ProposalTitle";
import { ApprovedItemNextStep } from "../ProposalDispatchers/ApprovedItemNextStep";
import { getCreatedItem } from "../ProposalDispatchers/createdItem";
import { updateProposalTitleLinkSx } from "../ProposalDispatchers/updateProposalTitleLinkSx";
import {
  resolveProposalTaskType,
  useProposalHeaderTypeResolution,
} from "../ProposalDispatchers/proposalHeaderType";
import { getProposalRenderOverrides } from "../ProposalDispatchers/proposalRenderOverrides";
import { ProposalFailureDiagnostic } from "../ProposalDispatchers/ProposalFailureDiagnostic";
import { FutureApplyFooter } from "../ProposalDispatchers/FutureApplyFooter";
import { useProjectAccess } from "../ProjectAccess";

export interface ProposalGroupMemberReviewProps {
  member: ProposalGroupMemberSnapshot;
  members: ProposalGroupMemberSnapshot[];
  decisionProposal?: ProposalResponseDto;
  decisionOverride?: Exclude<MemberDecision, null>;
  organizationId: string;
  projectId: string;
  onApprove: (proposalId: string) => Promise<unknown>;
  onReject: (proposalId: string, reason: string) => Promise<unknown>;
  isDeciding: boolean;
  content?: React.ReactNode;
  /** True for the Diagram member that links a user flow journey's steps. */
  journeyFlow: boolean;
}

const JOURNEY_FLOW_TITLE_PREFIX = "User flow · links the steps above";
const JOURNEY_FLOW_TYPE_LABEL = "User flow";
const JOURNEY_FLOW_DECISION_LABELS = {
  approve: "Approve flow",
  reject: "Reject flow",
};

const formatTimestamp = (value: string): string =>
  new Date(value).toLocaleString();

type MemberDecision = "approved" | "rejected" | null;

export const getMemberDecision = (
  proposal: ProposalResponseDto,
  currentUserId: string | undefined,
): MemberDecision => {
  if (!currentUserId) return null;

  const latestDecision = (proposal.approvals ?? [])
    .filter(({ userId }) => userId === currentUserId)
    .reduce<(typeof proposal.approvals)[number] | undefined>(
      (latest, candidate) =>
        !latest || candidate.createdAt > latest.createdAt ? candidate : latest,
      undefined,
    );

  if (latestDecision?.type === ProposalApprovalType.Approval) {
    return "approved";
  }
  if (latestDecision?.type === ProposalApprovalType.Rejection) {
    return "rejected";
  }
  return null;
};

const MemberHeader: React.FC<{
  member: ProposalGroupMemberSnapshot;
  organizationId: string;
  projectId: string;
  contentExpanded: boolean;
  onToggleContent: () => void;
  canToggleContent: boolean;
  journeyFlow: boolean;
}> = ({
  member,
  organizationId,
  projectId,
  contentExpanded,
  onToggleContent,
  canToggleContent,
  journeyFlow,
}) => {
  const proposal = member.proposal;
  const pathService = usePathService();
  const isTaskProposal = proposal.targetEntityType === TargetEntityType.Task;
  const isExistingTask =
    isTaskProposal && proposal.action !== ProposalAction.Create;
  const { workItem, isLoading: workItemLoading } = useWorkItem(
    organizationId,
    "task",
    proposal.targetEntityId,
    { projectId, enabled: isExistingTask },
  );
  const resolvedTaskType = isTaskProposal
    ? resolveProposalTaskType(proposal, workItem?.type)
    : undefined;
  const { presentation: typePresentation } = useProposalHeaderTypeResolution(
    organizationId,
    projectId,
    isTaskProposal
      ? { kind: "task", taskType: resolvedTaskType }
      : { kind: "entity", entityType: proposal.targetEntityType },
  );
  const resolvedTypePresentation =
    isTaskProposal && workItemLoading
      ? { kind: "loading" as const }
      : typePresentation;
  const headerTypePresentation =
    journeyFlow && resolvedTypePresentation.kind === "available"
      ? { ...resolvedTypePresentation, label: JOURNEY_FLOW_TYPE_LABEL }
      : resolvedTypePresentation;
  const displayTitle = journeyFlow
    ? `${JOURNEY_FLOW_TITLE_PREFIX} — ${getProposalDisplayTitle(proposal)}`
    : getProposalDisplayTitle(proposal);
  const href = isTaskProposal
    ? resolvedTaskType === "FEATURE"
      ? pathService.feature({ projectId, featureId: proposal.targetEntityId })
      : pathService.task({ projectId, taskId: proposal.targetEntityId })
    : undefined;
  const existingUpdateTarget =
    (proposal.action === ProposalAction.Update ||
      proposal.action === ProposalAction.VersionedUpdate) &&
    (!isTaskProposal || Boolean(workItem));
  const materializedCreateTarget =
    proposal.action === ProposalAction.Create &&
    member.executionState === ProposalGroupMemberExecutionState.Applied;
  const targetExists = existingUpdateTarget || materializedCreateTarget;
  const headerOverrides = getProposalRenderOverrides(proposal.targetEntityType);
  const titleSx = headerOverrides.titleFontSize
    ? { fontSize: headerOverrides.titleFontSize }
    : undefined;

  return (
    <ProposalTitle
      proposal={proposal}
      resolvedTargetName={displayTitle}
      typePresentation={headerTypePresentation}
      target={
        targetExists
          ? {
              entityId: proposal.targetEntityId,
              entityType: proposal.targetEntityType,
              href,
              sx: { ...updateProposalTitleLinkSx, flex: 1 },
            }
          : undefined
      }
      typeTestId="proposal-group-member-type"
      hideTypeChip={headerOverrides.hideTypeChip}
      titleSx={titleSx}
      endAdornment={
        canToggleContent ? (
          <IconButton
            size="small"
            onClick={onToggleContent}
            aria-label={
              contentExpanded
                ? "Collapse accepted proposal"
                : "Expand accepted proposal"
            }
            aria-expanded={contentExpanded}
            data-testid="proposal-group-member-content-toggle"
            sx={{
              transform: contentExpanded ? "rotate(180deg)" : "rotate(0deg)",
              transition: "transform 0.2s",
            }}
          >
            <ExpandMoreIcon fontSize="small" />
          </IconButton>
        ) : undefined
      }
    />
  );
};

const ReadOnlyProposalContent: React.FC<{
  proposal: ProposalResponseDto;
  allProposals: ProposalResponseDto[];
  organizationId: string;
  projectId: string;
}> = ({ proposal, allProposals, organizationId, projectId }) => {
  const proposals = useMemo(() => [proposal], [proposal]);
  const onApply = async (): Promise<void> => undefined;

  if (proposal.action === ProposalAction.Create) {
    return (
      <CreateProposal
        proposals={proposals}
        allProposals={allProposals}
        onApply={onApply}
        disabled
        renderMode="group-member"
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
        allProposals={allProposals}
        organizationId={organizationId}
        projectId={projectId}
        onApply={onApply}
        disabled
        renderMode="group-member"
      />
    );
  }

  if (proposal.action === ProposalAction.Delete) {
    return (
      <DeleteProposal
        proposals={proposals}
        allProposals={allProposals}
        organizationId={organizationId}
        projectId={projectId}
        onApply={onApply}
        disabled
        renderMode="group-member"
      />
    );
  }

  return <Alert severity="info">Unsupported proposal action.</Alert>;
};

interface MemberStatusPresentation {
  label: string;
  color: "default" | "success" | "error" | "warning" | "info";
}

const getMemberStatusPresentation = (
  executionState: ProposalGroupMemberExecutionState,
): MemberStatusPresentation => {
  switch (executionState) {
    case ProposalGroupMemberExecutionState.PendingApproval:
      return { label: "Awaiting approval", color: "default" };
    case ProposalGroupMemberExecutionState.WaitingOnDependencies:
      return { label: "Waiting for prerequisites", color: "warning" };
    case ProposalGroupMemberExecutionState.Ready:
      return { label: "Ready to apply", color: "info" };
    case ProposalGroupMemberExecutionState.Applying:
      return { label: "Applying", color: "info" };
    case ProposalGroupMemberExecutionState.Applied:
      return { label: "Applied", color: "success" };
    case ProposalGroupMemberExecutionState.RetryableFailure:
      return { label: "Retry available", color: "error" };
    case ProposalGroupMemberExecutionState.Failed:
      return { label: "Failed", color: "error" };
    case ProposalGroupMemberExecutionState.Rejected:
      return { label: "Rejected", color: "error" };
    case ProposalGroupMemberExecutionState.Invalidated:
      return { label: "Cannot apply", color: "warning" };
  }
};

export const MemberState: React.FC<{
  member: ProposalGroupMemberSnapshot;
  members: ProposalGroupMemberSnapshot[];
  proposal?: ProposalResponseDto;
}> = ({ member, members, proposal = member.proposal }) => {
  const membersById = useMemo(
    () => new Map(members.map((candidate) => [candidate.memberId, candidate])),
    [members],
  );
  const prerequisiteLabels = member.dependencies.map((dependency) => {
    const prerequisite = membersById.get(dependency.prerequisiteMemberId);
    return prerequisite
      ? getProposalDisplayTitle(prerequisite.proposal)
      : "Unavailable prerequisite";
  });
  const { approvalProgress, attempt, terminalTimestamps } = member;
  // Group enactment stores the approved future. Only the future outcome
  // says whether the target changed.
  const groupStagedFuture =
    proposal.action === ProposalAction.VersionedUpdate &&
    member.executionState === ProposalGroupMemberExecutionState.Applied;
  const future = groupStagedFuture ? proposal.reviewedFuture : undefined;
  const stagedFuture = future?.outcome === "STAGED" ? future : undefined;
  const review = React.useContext(ProposalReconciliationContext);
  const applicability = useProposalFutureApplicability(stagedFuture, review);
  let statusPresentation = getMemberStatusPresentation(member.executionState);
  if (groupStagedFuture && future?.outcome !== "APPLIED") {
    statusPresentation = { label: "Approved", color: "info" };
    if (future?.outcome === "CANCELLED") {
      statusPresentation = { label: "Cancelled", color: "default" };
    } else if (stagedFuture) {
      if (applicability.readiness === "checking") {
        statusPresentation = { label: "Checking readiness…", color: "default" };
      } else if (applicability.readiness === "unavailable") {
        statusPresentation = {
          label: "Readiness unavailable",
          color: "warning",
        };
      } else if (applicability.readiness === "ready") {
        statusPresentation = { label: "Ready to apply", color: "info" };
      } else if (
        !review?.approvalDisabled &&
        applicability.blockers?.includes("COMPLETION_INCOMPLETE")
      ) {
        statusPresentation = {
          label: "Waiting for linked work",
          color: "warning",
        };
      }
    }
  }
  const terminalEntries = [
    [
      proposal.action === ProposalAction.VersionedUpdate ? "Staged" : "Applied",
      terminalTimestamps.appliedAt,
    ],
    ["Rejected", terminalTimestamps.rejectedAt],
    ["Could not apply", terminalTimestamps.invalidatedAt],
    ["Failed", terminalTimestamps.failedAt],
  ].filter((entry): entry is [string, string] => entry[1] !== null);

  const details = (
    <Stack spacing={0.5}>
      <Typography variant="body2">
        {formatApprovalProgress(
          approvalProgress.receivedApprovals,
          approvalProgress.requiredApprovals,
          approvalProgress.approvalSatisfied,
        )}
      </Typography>
      {!groupStagedFuture && !isWaitingForApproval(member) && (
        <Typography variant="body2">{formatExecutionStatus(member)}</Typography>
      )}
      <Typography variant="body2">
        Prerequisites: {prerequisiteLabels.join(", ") || "None"}
      </Typography>
      {approvalProgress.approvalSatisfiedAt && (
        <Typography variant="body2">
          Approval satisfied{" "}
          {formatTimestamp(approvalProgress.approvalSatisfiedAt)}
        </Typography>
      )}
      {attempt && (
        <Stack spacing={0.25}>
          <Typography variant="body2">
            Attempts: {attempt.attemptCount}
          </Typography>
          {attempt.startedAt && (
            <Typography variant="body2">
              Started {formatTimestamp(attempt.startedAt)}
            </Typography>
          )}
          {attempt.completedAt && (
            <Typography variant="body2">
              Completed {formatTimestamp(attempt.completedAt)}
            </Typography>
          )}
          {attempt.lastAttemptedAt && (
            <Typography variant="body2">
              Last attempted {formatTimestamp(attempt.lastAttemptedAt)}
            </Typography>
          )}
        </Stack>
      )}
      {terminalEntries.map(([label, timestamp]) => (
        <Typography key={label} variant="body2">
          {label} {formatTimestamp(timestamp)}
        </Typography>
      ))}
    </Stack>
  );

  return (
    <Stack
      spacing={0.75}
      alignItems="flex-start"
      data-testid="proposal-group-member-state"
      data-execution-state={member.executionState}
      data-blocked-reason={member.blockedReason}
    >
      <Tooltip title={details} arrow describeChild>
        <Chip
          label={statusPresentation.label}
          color={statusPresentation.color}
          size="small"
          tabIndex={0}
          data-testid="proposal-group-member-status"
        />
      </Tooltip>
      {attempt?.lastError && (
        <Stack spacing={0.75}>
          <Alert severity="error" data-testid="proposal-group-member-error">
            {attempt.lastError}
          </Alert>
          <ProposalFailureDiagnostic diagnostic={attempt.diagnostic} />
        </Stack>
      )}
    </Stack>
  );
};

export const MemberDecisionControls: React.FC<{
  member: ProposalGroupMemberSnapshot;
  decision: MemberDecision;
  proposalStatus: ProposalStatus;
  onApprove: (proposalId: string) => Promise<unknown>;
  onReject: (proposalId: string, reason: string) => Promise<unknown>;
  isDeciding: boolean;
  labels?: { approve: string; reject: string };
  /** For the conflict views, where approval is unavailable. */
  rejectOnly?: boolean;
}> = ({
  member,
  decision,
  proposalStatus,
  onApprove,
  onReject,
  isDeciding,
  labels = { approve: "Approve", reject: "Reject" },
  rejectOnly = false,
}) => {
  const { takePartInApproval } = useProjectAccess();
  const reconciliation = React.useContext(ProposalReconciliationContext);
  const [rejectDialogOpen, setRejectDialogOpen, rejectDialogOpenOwnerKey] =
    useModalState(false);
  const [rejectReason, setRejectReason] = useState("");
  const contentBlocked = React.useContext(BlockedMembersContext).has(
    member.proposal.id,
  );
  const actionability = getMemberActionability(member);
  const submitRejection = useCallback(async () => {
    const reason = rejectReason.trim();
    if (!reason) return;
    setRejectDialogOpen(false);
    setRejectReason("");
    await onReject(member.proposal.id, reason);
  }, [member.proposal.id, onReject, rejectReason]);

  if (
    !takePartInApproval ||
    (member.proposal.action === ProposalAction.VersionedUpdate &&
      proposalStatus === ProposalStatus.Approved) ||
    (!actionability.canApprove && !actionability.canReject && !decision)
  ) {
    return null;
  }

  const proposalIsTerminal =
    proposalStatus === ProposalStatus.Approved ||
    proposalStatus === ProposalStatus.Rejected;
  const approveDisabled =
    reconciliation?.approvalDisabled ||
    contentBlocked ||
    isDeciding ||
    proposalIsTerminal ||
    !actionability.canApprove ||
    decision !== null;
  const rejectDisabled =
    isDeciding ||
    proposalIsTerminal ||
    !actionability.canReject ||
    decision !== null;

  return (
    <>
      <Stack
        direction="row"
        spacing={1}
        data-testid="proposal-group-member-actions"
      >
        {rejectOnly ? null : (
          <Button
            size="small"
            variant={decision === "approved" ? "contained" : "outlined"}
            color="success"
            disabled={approveDisabled}
            onClick={() => void onApprove(member.proposal.id).catch(() => null)}
            data-testid="proposal-group-member-approve"
            data-selected={decision === "approved"}
            aria-pressed={decision === "approved"}
          >
            {labels.approve}
          </Button>
        )}
        <Button
          size="small"
          color="error"
          variant={decision === "rejected" ? "contained" : "outlined"}
          disabled={rejectDisabled}
          onClick={() => setRejectDialogOpen(true)}
          data-testid="proposal-group-member-reject"
          data-selected={decision === "rejected"}
          aria-pressed={decision === "rejected"}
        >
          {labels.reject}
        </Button>
      </Stack>
      <Dialog
        ownerKey={rejectDialogOpenOwnerKey}
        open={rejectDialogOpen}
        onClose={() => setRejectDialogOpen(false)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>Reject proposal</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            multiline
            minRows={2}
            label="Reason for rejection"
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            slotProps={{
              htmlInput: {
                "data-testid": "proposal-group-member-reject-reason",
              },
            }}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRejectDialogOpen(false)}>Cancel</Button>
          <Button
            color="error"
            variant="contained"
            disabled={!rejectReason.trim() || isDeciding}
            onClick={() => void submitRejection().catch(() => null)}
            data-testid="proposal-group-member-reject-submit"
          >
            Reject
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

/** The next step for the item an applied member created; the group's own status already says it was applied. */
export const MemberNextStep: React.FC<{
  member: ProposalGroupMemberSnapshot;
}> = ({ member: { proposal, executionState } }) => {
  const created =
    executionState === ProposalGroupMemberExecutionState.Applied
      ? getCreatedItem(proposal, proposal.targetEntityId)
      : null;

  return created ? (
    <Box>
      <ApprovedItemNextStep
        proposal={proposal}
        created={created}
        fallback={null}
      />
    </Box>
  ) : null;
};

export const ProposalGroupMemberReview: React.FC<
  ProposalGroupMemberReviewProps
> = ({
  member,
  members,
  decisionProposal,
  decisionOverride,
  content,
  organizationId,
  projectId,
  onApprove,
  onReject,
  isDeciding,
  journeyFlow,
}) => {
  const { user } = useAuth();
  const proposal = decisionProposal ?? member.proposal;
  const proposalRead = useLatestProposal(
    proposal,
    proposal.action === ProposalAction.VersionedUpdate,
  );
  const effectiveProposal = proposalRead.proposal;

  const decision =
    decisionOverride ?? getMemberDecision(effectiveProposal, user?.id);
  const acceptedUpdate =
    (proposal.action === ProposalAction.Update ||
      proposal.action === ProposalAction.VersionedUpdate) &&
    (decision === "approved" ||
      effectiveProposal.status === ProposalStatus.Approved ||
      member.executionState === ProposalGroupMemberExecutionState.Applied);
  const [contentExpanded, setContentExpanded] = useState(!acceptedUpdate);

  useEffect(() => {
    if (acceptedUpdate) {
      setContentExpanded(false);
    }
  }, [acceptedUpdate]);

  const handleToggleContent = () => setContentExpanded((expanded) => !expanded);

  const allProposals = useMemo(
    () => members.map((candidate) => candidate.proposal),
    [members],
  );
  const isFuture = effectiveProposal.action === ProposalAction.VersionedUpdate;
  const approvedFuture =
    isFuture && effectiveProposal.status === ProposalStatus.Approved;

  const card = (
    <Paper
      variant="outlined"
      data-testid="proposal-group-member-review"
      data-member-id={member.memberId}
      data-member-order={member.memberOrder}
      sx={{ p: 2 }}
    >
      <Stack spacing={2}>
        <MemberHeader
          member={member}
          organizationId={organizationId}
          projectId={projectId}
          contentExpanded={contentExpanded}
          onToggleContent={handleToggleContent}
          canToggleContent={acceptedUpdate}
          journeyFlow={journeyFlow}
        />
        <MemberState
          member={member}
          members={members}
          proposal={effectiveProposal}
        />
        <Divider />
        <Collapse in={contentExpanded} unmountOnExit>
          {content ?? (
            <ReadOnlyProposalContent
              proposal={approvedFuture ? effectiveProposal : member.proposal}
              allProposals={allProposals}
              organizationId={organizationId}
              projectId={projectId}
            />
          )}
          {approvedFuture && <FutureApplyFooter proposalRead={proposalRead} />}
        </Collapse>
        {isFuture &&
        !approvedFuture &&
        effectiveProposal.status !== ProposalStatus.Rejected &&
        "operation" in effectiveProposal.updates &&
        effectiveProposal.updates.operation === "REVISE" ? (
          // Members are approved with the group's controls below, so the
          // first step only names it.
          <FutureApplyFooter
            proposalRead={proposalRead}
            approveControl={
              <Chip size="small" variant="outlined" label="Needs approval" />
            }
          />
        ) : null}
        <MemberNextStep member={member} />
        <MemberDecisionControls
          member={member}
          decision={decision}
          proposalStatus={effectiveProposal.status}
          onApprove={onApprove}
          onReject={onReject}
          isDeciding={isDeciding}
          labels={journeyFlow ? JOURNEY_FLOW_DECISION_LABELS : undefined}
        />
      </Stack>
    </Paper>
  );

  return (
    <ProposalReconciliationReview
      grouped
      proposal={effectiveProposal}
      rejectControl={
        <MemberDecisionControls
          rejectOnly
          member={member}
          decision={decision}
          proposalStatus={effectiveProposal.status}
          onApprove={onApprove}
          onReject={onReject}
          isDeciding={isDeciding}
          labels={journeyFlow ? JOURNEY_FLOW_DECISION_LABELS : undefined}
        />
      }
      onApply={() => void onApprove(member.proposal.id).catch(() => null)}
    >
      {card}
    </ProposalReconciliationReview>
  );
};
