import { Button } from "@mui/material";
import { useQueries } from "@tanstack/react-query";
import React from "react";
import {
  ProposalStatus,
  type PlanGenerationVisualPreviewApprovePayload,
} from "../../../api";
import { proposalQueryOptions } from "../../../data/collections/proposals";
import { log } from "../../../utils/logger";
import { useConversationEvents } from "../../Conversation/hooks/useConversationEvents";
import { type SecondaryActionRenderContext } from "./types";
import { useProjectAccess } from "../../ProjectAccess";

export type PlanGenerationVisualPreviewApproveActionProps = Pick<
  SecondaryActionRenderContext,
  "action" | "context" | "formValues" | "isSubmissionLocked" | "onExecute"
>;

/**
 * Whether every listed proposal is approved on the server. An empty list is
 * approved: confirming the visual set, and reviews saved without a list, wait
 * on nothing here.
 */
const useAllProposalsApproved = (
  organizationId: string,
  projectId: string,
  proposalIds: string[],
): boolean => {
  const results = useQueries({
    queries: proposalIds.map((proposalId) => ({
      ...proposalQueryOptions(organizationId, projectId, proposalId),
      refetchOnMount: "always" as const,
    })),
  });

  const failures = results.flatMap((result, index) =>
    result.error
      ? [{ proposalId: proposalIds[index], cause: result.error.message }]
      : [],
  );
  const failureKey = JSON.stringify(failures);

  React.useEffect(() => {
    if (failureKey !== "[]") {
      log.error("dynamic_form", "Could not read visual proposal status", {
        failures: failureKey,
      });
    }
  }, [failureKey]);

  return results.every(
    (result) => result.data?.status === ProposalStatus.Approved,
  );
};

/**
 * Moves past the approved visual under review, or confirms the complete,
 * all-approved visual set. It stays disabled until the proposals it lists are
 * approved, and only submits the typed answer: the API still decides from live
 * proposal status whether the run may move on, and this answer never approves
 * visuals.
 */
export const PlanGenerationVisualPreviewApproveAction: React.FC<
  PlanGenerationVisualPreviewApproveActionProps
> = ({ action, context, formValues, isSubmissionLocked, onExecute }) => {
  const { startAgentSessions } = useProjectAccess();
  const [submitted, setSubmitted] = React.useState(false);
  const submittedRef = React.useRef(false);
  const { on } = useConversationEvents(context.conversationId);
  const payload = action.payload as
    PlanGenerationVisualPreviewApprovePayload | undefined;
  const allApproved = useAllProposalsApproved(
    context.organizationId,
    context.projectId,
    payload?.reviewProposalIds ?? [],
  );
  const unavailable = action.disabled || isSubmissionLocked || !allApproved;

  // A failed submission leaves the review unanswered, so allow another attempt.
  React.useEffect(
    () =>
      on("submission-error", () => {
        submittedRef.current = false;
        setSubmitted(false);
      }),
    [on],
  );

  const submit = () => {
    if (unavailable || submittedRef.current) {
      return;
    }
    submittedRef.current = true;
    setSubmitted(true);
    onExecute(formValues);
  };

  return (
    startAgentSessions && (
      <Button
        variant="contained"
        size="small"
        disabled={unavailable || submitted}
        sx={{ py: 1.5, px: 2 }}
        onClick={submit}
        data-testid="plan-generation-visual-preview-approve"
      >
        {action.label}
      </Button>
    )
  );
};
