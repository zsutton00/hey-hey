import { JourneyCanvas } from "./JourneyCanvas";
import { JourneyScreen, JourneyScreenPlaceholder } from "./JourneyScreen";
import React, { useMemo, useState } from "react";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  DialogContent,
  DialogTitle,
  Link,
  Stack,
} from "@mui/material";
import { FunctionalDialog } from "../Modals/FunctionalDialog";
import { useModalState } from "../Modals/useModalState";
import { SavedJourneyScreen } from "./SavedJourneyScreen";
import { UserFlowStepCard } from "./UserFlowStepCard";
import {
  getUserFlowStepDescription,
  getUserFlowStepKind,
} from "../shared/diagramElementMetadata";

import { useAuth } from "../../contexts/AuthContext";
import type {
  ProposalGroupMemberSnapshot,
  ProposalGroupSnapshot,
  ProposalResponseDto,
} from "../../api";
import { projectCanonicalProposalGroupGraph } from "./canonicalProposalGroupGraph";
import { useWorkItemTypeDefinitions } from "../../data/hooks/useWorkItemTypes";
import {
  isCreateTaskUpdates,
  isWorkItemGraphProposal,
} from "../ProposalDispatchers/types";
import {
  projectWorkItemGraphForWorkflowSurface,
  getDiagramElementMetadata,
} from "../shared/WorkflowMentionInlineRenderer";
import {
  DiagramStepsView,
  DiagramViewToggle,
  type DiagramView,
} from "../shared/diagramSteps/DiagramStepsView";
import { deriveDiagramSteps } from "../shared/diagramSteps/deriveDiagramSteps";
import {
  getMemberDecision,
  MemberDecisionControls,
  MemberNextStep,
  MemberState,
} from "./ProposalGroupMemberReview";

interface Props {
  group: ProposalGroupSnapshot;
  journey: ProposalGroupMemberSnapshot;
  onApprove: (proposalId: string) => Promise<unknown>;
  onReject: (proposalId: string, reason: string) => Promise<unknown>;
  decidingProposalIds: ReadonlySet<string>;
  decisionProposals: ReadonlyMap<string, ProposalResponseDto>;
}

const ScreenControls: React.FC<
  Omit<Props, "journey"> & { member: ProposalGroupMemberSnapshot }
> = ({
  group,
  member,
  onApprove,
  onReject,
  decidingProposalIds,
  decisionProposals,
}) => {
  const { user } = useAuth();
  const proposal = decisionProposals.get(member.proposal.id) ?? member.proposal;
  return (
    <Stack
      data-testid="journey-proposed-screen-review"
      data-proposal-id={member.proposal.id}
      spacing={0.75}
    >
      <MemberState member={member} members={group.members} />
      <MemberNextStep member={member} />
      <MemberDecisionControls
        member={member}
        decision={getMemberDecision(proposal, user?.id)}
        proposalStatus={proposal.status}
        onApprove={onApprove}
        onReject={onReject}
        isDeciding={decidingProposalIds.has(proposal.id)}
      />
    </Stack>
  );
};

/** A screen step's name; it opens the step's screen, with its review controls, in a dialog. */
const ScreenStepTitle: React.FC<{
  name: string;
  renderFullSize: () => React.ReactNode;
}> = ({ name, renderFullSize }) => {
  const [open, setOpen, ownerKey] = useModalState(false);
  return (
    <>
      <Link
        component="button"
        type="button"
        underline="hover"
        data-testid="journey-step-title"
        onClick={() => setOpen(true)}
        sx={{ font: "inherit", fontWeight: "inherit", textAlign: "left" }}
      >
        {name}
      </Link>
      <FunctionalDialog
        open={open}
        ownerKey={ownerKey}
        onClose={() => setOpen(false)}
        maxWidth="xl"
        fullWidth
      >
        <DialogTitle>
          {name}
          <Button onClick={() => setOpen(false)}>Close</Button>
        </DialogTitle>
        <DialogContent data-testid="journey-step-screen">
          {renderFullSize()}
        </DialogContent>
      </FunctionalDialog>
    </>
  );
};

/** The journey as its map, or as numbered steps whose screen steps open their screen. */
const JourneyWithSteps: React.FC<{
  steps: React.ComponentProps<typeof JourneyCanvas>["steps"];
  edges: React.ComponentProps<typeof JourneyCanvas>["edges"];
  savedPositions: ReadonlyMap<string, { x: number; y: number }>;
  renderScreen: React.ComponentProps<typeof JourneyCanvas>["renderScreen"];
  /** The step's screen at full size with its review controls; null when the step has none. */
  renderStepScreen: (
    step: React.ComponentProps<typeof JourneyCanvas>["steps"][number],
  ) => React.ReactNode;
}> = ({ steps, edges, savedPositions, renderScreen, renderStepScreen }) => {
  const [view, setView] = useState<DiagramView>("map");
  const outline = useMemo(
    () => deriveDiagramSteps({ kind: "UX_FLOW", steps, edges, savedPositions }),
    [edges, savedPositions, steps],
  );

  return (
    <>
      <DiagramViewToggle view={view} onChange={setView} />
      {view === "steps" ? (
        <DiagramStepsView
          outline={outline}
          renderStepTitle={({ stepId, name }) => {
            const step = steps.find(({ id }) => id === stepId);
            const screen = step ? renderStepScreen(step) : null;
            return screen ? (
              <ScreenStepTitle name={name} renderFullSize={() => screen} />
            ) : (
              name
            );
          }}
        />
      ) : (
        <JourneyCanvas
          steps={steps}
          edges={edges}
          savedPositions={savedPositions}
          renderScreen={renderScreen}
        />
      )}
    </>
  );
};

/** The authored Diagram determines transitions; group dependencies only govern application. */
export const ProposalGroupJourneyReview: React.FC<Props> = (props) => {
  const { group } = props;
  const registry = useWorkItemTypeDefinitions(group.organizationId, {
    projectId: group.projectId,
  });
  const definition = registry.workItemTypes.find(
    ({ definition }) => definition.key === "DIAGRAM",
  )?.definition;
  const graph = definition
    ? projectCanonicalProposalGroupGraph(group, definition)
    : null;
  if (registry.isLoading) {
    return <CircularProgress aria-label="Loading journey" />;
  }
  if (graph?.kind !== "ready") {
    return (
      <Alert severity="warning">The journey preview is unavailable. </Alert>
    );
  }
  const surface = projectWorkItemGraphForWorkflowSurface(graph.projection, {
    organizationId: group.organizationId,
    projectId: group.projectId,
  });
  const savedPositions = new Map(
    graph.projection.layoutSource === "authored"
      ? graph.projection.effectiveLayout.nodes.map(({ node, position }) => [
          node.refType === "existing" ? node.id : `temporary:${node.tempId}`,
          position,
        ])
      : [],
  );
  const screens = group.members.filter(
    ({ proposal, reservedEntityId }) =>
      reservedEntityId &&
      !isWorkItemGraphProposal(proposal) &&
      isCreateTaskUpdates(proposal) &&
      proposal.updates.type === "mockup",
  );
  const renderScreen = (
    step: (typeof surface.steps)[number],
    fullSize: boolean,
  ): React.ReactNode => {
    const kind = getUserFlowStepKind(step);
    if (kind !== "screen") {
      return (
        <UserFlowStepCard
          kind={kind}
          name={step.name}
          description={getUserFlowStepDescription(step)}
          size="map"
        />
      );
    }
    const reference = getDiagramElementMetadata(step)?.canonicalReference;
    const member = screens.find(
      ({ reservedEntityId }) => reservedEntityId === reference?.entityId,
    );
    if (member && isCreateTaskUpdates(member.proposal)) {
      return (
        <>
          <JourneyScreen
            name={member.proposal.updates.name}
            source={{ kind: "proposal", proposalId: member.proposal.id }}
            sections={(member.proposal.updates.sections ?? []).map(
              (section) => ({
                key: section.key,
                materializedMarkdown: section.content,
              }),
            )}
            group={group}
            fullSize={fullSize}
          >
            {fullSize ? null : <ScreenControls {...props} member={member} />}
          </JourneyScreen>
          {fullSize ? <ScreenControls {...props} member={member} /> : null}
        </>
      );
    }
    if (reference?.entityType === "TASK") {
      return (
        <SavedJourneyScreen
          id={reference.entityId}
          name={step.name}
          group={group}
          fullSize={fullSize}
        />
      );
    }
    return <JourneyScreenPlaceholder name={step.name} />;
  };
  return (
    <Box data-testid="proposal-group-journey-review">
      <JourneyWithSteps
        steps={surface.steps}
        edges={surface.edges}
        savedPositions={savedPositions}
        renderScreen={(step) => renderScreen(step, false)}
        renderStepScreen={(step) =>
          getUserFlowStepKind(step) === "screen"
            ? renderScreen(step, true)
            : null
        }
      />
    </Box>
  );
};
