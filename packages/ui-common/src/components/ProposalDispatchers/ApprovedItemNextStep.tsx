import { Alert, Button, CircularProgress, Link } from "@mui/material";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import {
  AgentSessionType,
  type ProposalResponseDto,
  type TaskResponseDto,
} from "../../api";
import { useModal } from "../../contexts/ModalContext";
import { usePathService } from "../../contexts/PathServiceContext";
import { TERMS } from "../../i18n/terminology";
import { EntityActionButton } from "../EntityActionButton";
import { RunTestDialog } from "../TestRun/RunTestDialog";
import type { CreatedItem } from "./createdItem";
import { StartItemSessionAction } from "./StartItemSessionAction";
import {
  useApprovedItemNextStep,
  type ApprovedItemNextStepState,
  type NextStepAction,
} from "./useApprovedItemNextStep";

interface ApprovedItemNextStepProps {
  proposal: ProposalResponseDto;
  /** The new item, or null when there is none to act on, or not yet. */
  created: CreatedItem | null;
  /** Shown when there is nothing this person can start from here. */
  fallback: React.ReactElement | null;
}

/**
 * What an approved proposal shows in place of Created: the new item's next
 * step, then a link to what was started from it. It never shows how that went.
 */
export const ApprovedItemNextStep: React.FC<ApprovedItemNextStepProps> = ({
  proposal,
  created,
  fallback,
}) =>
  created ? (
    <CreatedItemNextStep
      proposal={proposal}
      created={created}
      fallback={fallback}
    />
  ) : (
    fallback
  );

interface CreatedItemNextStepProps extends ApprovedItemNextStepProps {
  created: CreatedItem;
}

const CreatedItemNextStep: React.FC<CreatedItemNextStepProps> = ({
  proposal,
  created,
  fallback,
}) => {
  const step = useApprovedItemNextStep(proposal, created);
  const [runningTest, setRunningTest] = useState<TaskResponseDto | null>(null);

  return (
    <>
      <StepContent
        proposal={proposal}
        created={created}
        fallback={fallback}
        step={step}
        onRunTest={setRunningTest}
      />
      {/* Beside the action, so a refused launch can still say why. */}
      {runningTest ? (
        <RunTestDialog
          organizationId={proposal.organizationId}
          projectId={proposal.projectId}
          test={{ id: runningTest.id, name: runningTest.name }}
          preferredServiceIds={(runningTest.serviceRelations ?? []).map(
            ({ serviceId }) => serviceId,
          )}
          sourceProposalId={proposal.id}
          onClose={() => setRunningTest(null)}
        />
      ) : null}
    </>
  );
};

const StepContent: React.FC<
  CreatedItemNextStepProps & {
    step: ApprovedItemNextStepState;
    onRunTest: (test: TaskResponseDto) => void;
  }
> = ({ proposal, created, fallback, step, onRunTest }) => {
  const { t } = useTranslation();
  const modal = useModal();
  const { organizationId, projectId } = proposal;

  switch (step.state) {
    case "loading":
      return <CircularProgress size={20} />;
    case "none":
      return fallback;
    case "unavailable":
      return (
        <Alert
          severity="error"
          data-testid="proposal-next-step-unavailable"
          action={
            <Button color="inherit" size="small" onClick={step.retry}>
              {t("common.retry")}
            </Button>
          }
        >
          {step.reason === "started"
            ? t("proposalNextStep.startedUnavailable")
            : t("proposalNextStep.itemUnavailable")}
        </Alert>
      );
    case "started":
      return (
        <StartedLink
          projectId={projectId}
          action={step.action}
          agentSessionId={step.agentSessionId}
        />
      );
    case "runTest":
      return (
        <Button
          data-testid="test-proposal-run"
          size="small"
          variant="contained"
          color="test"
          onClick={() => onRunTest(step.test)}
        >
          {t("testRun.start")}
        </Button>
      );
    case "startSession":
      return <StartItemSessionAction proposal={proposal} item={step.item} />;
    case "startConversation":
      return (
        <EntityActionButton
          data-testid="proposal-start-conversation"
          size="small"
          variant="contained"
          verb="start"
          noun={TERMS.Conversation}
          entityType="agent_session"
          agentSessionType={AgentSessionType.EntityConversation}
          disabled={!modal}
          onClick={() =>
            modal?.openModal({
              type: "discuss",
              organizationId,
              projectId,
              entityId: created.id,
              entityType: step.entityType,
              entityTitle: step.title,
              sourceProposalId: proposal.id,
            })
          }
        />
      );
  }
};

const STARTED_LABEL_KEYS = {
  runTest: "testRun.started",
  startSession: "proposalNextStep.sessionStarted",
  startConversation: "proposalNextStep.conversationStarted",
} as const satisfies Record<NextStepAction, string>;

const StartedLink: React.FC<{
  projectId: string;
  action: NextStepAction;
  agentSessionId: string;
}> = ({ projectId, action, agentSessionId }) => {
  const { t } = useTranslation();
  const pathService = usePathService();
  const color = action === "runTest" ? "test" : "primary";

  return (
    <Link
      component={RouterLink}
      to={pathService.agentSession({ projectId, agentSessionId })}
      data-testid="proposal-started-link"
      data-action={action}
      underline="always"
      variant="body2"
      sx={({ palette }) => ({
        // The main tone is too dark to read as text on a dark card.
        color: palette.mode === "dark" ? `${color}.light` : `${color}.main`,
        fontWeight: 600,
        textDecorationColor: "currentcolor",
      })}
    >
      {t(STARTED_LABEL_KEYS[action])}
    </Link>
  );
};
