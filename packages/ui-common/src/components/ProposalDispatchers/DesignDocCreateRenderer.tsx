import { Box, Paper, Stack, Typography } from "@mui/material";
import React, { useMemo } from "react";
import { ProposalAction } from "../../api";
import type {
  ProposalResponseDto,
  CreateDesignDocDto,
  DesignDocDraftSection,
} from "../../api";
import { usePathService } from "../../contexts/PathServiceContext";
import { MarkdownRenderer } from "../shared/MarkdownRenderer";
import type { ProposalItemStatus } from "./types";
import { isPlaceholderEntityId } from "./types";
import { ProposalStateIndicator } from "./ProposalStateIndicator";
import { ProposalEdges } from "./ProposalEdges";
import type { ApprovalProgress } from "../../permissions";
import type { ProposalRenderOverrides } from "./proposalRenderOverrides";
import { ApprovedItemNextStep } from "./ApprovedItemNextStep";
import { getCreatedItem } from "./createdItem";
import { useAppliedProposalTarget } from "./useAppliedProposalTarget";
import { ProposalTitle } from "./ProposalTitle";
import { useProposalHeaderTypeResolution } from "./proposalHeaderType";

/**
 * Renders a design document creation proposal showing name and sections
 * summary.
 */
export const DesignDocCreateRenderer: React.FC<{
  proposal: ProposalResponseDto & { updates: CreateDesignDocDto };
  status: ProposalItemStatus;
  onApply: () => void;
  onReject?: (reason: string) => Promise<void>;
  disabled?: boolean;
  siblingProposals?: Map<string, ProposalResponseDto>;
  approvalProgress?: ApprovalProgress;
  overrides?: ProposalRenderOverrides;
}> = ({
  proposal,
  status,
  onApply,
  onReject,
  disabled,
  siblingProposals,
  approvalProgress,
  overrides,
}) => {
  const pathService = usePathService();

  const {
    entityId: resolvedEntityId,
    createdEntityId,
    resolving: resolvingEntityId,
  } = useAppliedProposalTarget(proposal, status.state === "applied");

  const canView =
    status.state === "applied" && !isPlaceholderEntityId(resolvedEntityId);

  const href = useMemo(
    () =>
      pathService.designDoc({
        projectId: proposal.projectId,
        designDocId: resolvedEntityId,
      }),
    [pathService, proposal.projectId, resolvedEntityId],
  );

  const { updates } = proposal;
  const { presentation: typePresentation } = useProposalHeaderTypeResolution(
    proposal.organizationId,
    proposal.projectId,
    { kind: "entity", entityType: proposal.targetEntityType },
  );

  const orderedSections = useMemo<DesignDocDraftSection[]>(() => {
    const sections = updates.sections ?? [];
    return [...sections].sort((a, b) => {
      const aOrder = a.order ?? Number.MAX_SAFE_INTEGER;
      const bOrder = b.order ?? Number.MAX_SAFE_INTEGER;
      return aOrder - bOrder;
    });
  }, [updates.sections]);

  const content = (
    <Stack spacing={1.5}>
      {!overrides?.hideHeader && (
        <ProposalTitle
          proposal={proposal}
          resolvedTargetName={updates.name}
          typePresentation={typePresentation}
          target={
            canView
              ? {
                  entityId: resolvedEntityId,
                  entityType: proposal.targetEntityType,
                  href,
                  sx: {
                    textDecoration: "none",
                    color: "primary.main",
                    "&:hover": { textDecoration: "underline" },
                  },
                }
              : undefined
          }
          hideTypeChip={overrides?.hideTypeChip}
          titleSx={
            overrides?.titleFontSize
              ? { fontSize: overrides.titleFontSize }
              : undefined
          }
        />
      )}
      {updates.summary && (
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ whiteSpace: "pre-wrap" }}
        >
          {updates.summary}
        </Typography>
      )}
      {orderedSections.length > 0 && (
        <Stack spacing={1.5}>
          {orderedSections.map((section, index) => (
            <Box key={section.id ?? `${section.key}-${index}`}>
              <Typography variant="subtitle2" gutterBottom>
                {section.key}
              </Typography>
              {section.content && (
                <MarkdownRenderer allowMentionEscapes>
                  {section.content}
                </MarkdownRenderer>
              )}
            </Box>
          ))}
        </Stack>
      )}
      {siblingProposals && (
        <ProposalEdges
          edges={proposal.edges}
          siblingProposals={siblingProposals}
          organizationId={proposal.organizationId}
          projectId={proposal.projectId}
          ownerApplied={status.state === "applied"}
        />
      )}
      {!overrides?.hideStateIndicator && (
        <Box sx={{ display: "flex", justifyContent: "flex-start" }}>
          <ProposalStateIndicator
            status={status}
            action={ProposalAction.Create}
            onApply={onApply}
            onReject={onReject}
            disabled={disabled}
            loading={resolvingEntityId}
            approvalProgress={approvalProgress}
            renderApplied={(completed) => (
              <ApprovedItemNextStep
                proposal={proposal}
                created={
                  createdEntityId
                    ? getCreatedItem(proposal, createdEntityId)
                    : null
                }
                fallback={completed}
              />
            )}
          />
        </Box>
      )}
    </Stack>
  );

  return overrides?.hideCard ? (
    content
  ) : (
    <Paper variant="outlined" sx={{ p: 2 }}>
      {content}
    </Paper>
  );
};
