import EditIcon from "@mui/icons-material/Edit";
import VisibilityIcon from "@mui/icons-material/Visibility";
import React, { useCallback, useState } from "react";
import { EntityType, type ProposalResponseDto } from "../../api";
import { CapsuleAction } from "../ActionsCapsule";
import { RefinerChat } from "../AgentSession/RefinerChat";
import { ConversationPanelLayout, useConversationPanel } from "../Conversation";
import type { OnAppliedProposal } from "../ProposalDispatchers";
import { getProposalDisplayTitle } from "../ProposalDispatchers/getProposalDisplayTitle";
import { useProjectAccess } from "../ProjectAccess";
import { ProposalReview } from "./ProposalReview";

type ProposalMode = "read" | "edit";

const PROPOSAL_MODE_ACTION_ID = "proposal-mode-toggle";

export interface ProposalDetailProps {
  proposalId: string;
  organizationId: string;
  projectId: string;
  /**
   * @deprecated Retained for compatibility; proposal detail always opens in
   * Read mode regardless of this value.
   */
  initialEditing?: boolean;
  /** Called once after a graph change set reports complete materialization. */
  onApplied?: OnAppliedProposal;
  /** Supplies the already-loaded display title to canonical page owners. */
  onPresentationLoaded?: (label: string) => void;
}

export const ProposalDetail: React.FC<ProposalDetailProps> = ({
  proposalId,
  organizationId,
  projectId,
  onApplied,
  onPresentationLoaded,
}) => (
  <ProposalReview
    proposalId={proposalId}
    organizationId={organizationId}
    projectId={projectId}
    onApplied={onApplied}
    onPresentationLoaded={onPresentationLoaded}
    renderFrame={(content, proposal) => (
      <ProposalDetailFrame
        content={content}
        proposal={proposal}
        organizationId={organizationId}
        projectId={projectId}
      />
    )}
  />
);

/** The page's own Edit action and side chat around the shared review. */
const ProposalDetailFrame: React.FC<{
  content: React.ReactNode;
  proposal: ProposalResponseDto;
  organizationId: string;
  projectId: string;
}> = ({ content, proposal, organizationId, projectId }) => {
  const [requestedMode, setMode] = useState<ProposalMode>("read");
  const { changeContent } = useProjectAccess();
  const mode = changeContent ? requestedMode : "read";

  const { isExpanded } = useConversationPanel();

  const handleSwitchToEdit = useCallback(() => setMode("edit"), []);
  const handleSwitchToRead = useCallback(() => setMode("read"), []);

  const rightContent =
    mode === "edit" ? (
      <RefinerChat
        organizationId={organizationId}
        projectId={projectId}
        entityType={EntityType.Proposal}
        entityId={proposal.id}
        entityName={getProposalDisplayTitle(proposal)}
      />
    ) : null;

  return (
    <>
      {!changeContent ? null : mode === "read" ? (
        <CapsuleAction
          id={PROPOSAL_MODE_ACTION_ID}
          label="Edit"
          icon={EditIcon}
          actionGroup="page"
          tier="page"
          order={100}
          behavior="click"
          onClick={handleSwitchToEdit}
          iconStyle={{ backgroundColor: "#2563EB", color: "#fff" }}
        />
      ) : (
        <CapsuleAction
          id={PROPOSAL_MODE_ACTION_ID}
          label="Done"
          icon={VisibilityIcon}
          actionGroup="page"
          tier="page"
          order={100}
          behavior="click"
          onClick={handleSwitchToRead}
        />
      )}
      <ConversationPanelLayout
        isExpanded={isExpanded}
        leftContent={content}
        rightContent={rightContent}
      />
    </>
  );
};
