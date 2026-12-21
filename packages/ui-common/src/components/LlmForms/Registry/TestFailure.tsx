import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  ProposalAction,
  ProposalEdgeTargetType,
  ProposalEdgeType,
  ProposalType,
  TargetEntityType,
  type TestReportPayload,
  type TestsCardFailureSentBack,
} from "../../../api";
import { proposalsClient } from "../../../clients/serviceClients";
import { invalidateProposalLists } from "../../../data/collections/proposals";
import { BUG_TASK_TYPE } from "../../../constants/taskTypes";
import { getErrorMessage } from "../../../utils/errorUtils";
import { log } from "../../../utils/logger";
import { ConversationCardSection } from "../../Conversation/Card/ConversationCardSection";
import {
  MarkdownRenderer,
  type MarkdownRendererMentionConfig,
} from "../../shared/MarkdownRenderer";

const NEW_ENTITY_ID = "00000000-0000-0000-0000-000000000000";

/** A Test whose latest result is a failure, with what the card knows of it. */
export interface TestFailure {
  testId: string;
  testName: string;
  /** The failed result's report. */
  reportId: string;
  result: TestReportPayload;
  /** The Feature a bug goes under when no requirement is in doubt. */
  fallbackFeatureId: string | null;
  sentBack: TestsCardFailureSentBack["state"] | null;
}

/** Reads a requirement's statement and its Feature's name, as the card has loaded them. */
export type RequirementReader = (
  featureId: string,
  requirementId: string,
) => { featureName: string | undefined; statement: string | undefined };

const failedStepOf = ({ failedStep, steps }: TestReportPayload) =>
  failedStep
    ? {
        number: failedStep.index + 1,
        name: steps[failedStep.index]?.name ?? null,
        note: failedStep.note ?? null,
      }
    : null;

/** What went wrong, as the person recorded it in the walkthrough. */
export function FailedResultDetails({
  result,
  readRequirement,
  mentionConfig,
}: {
  result: TestReportPayload;
  readRequirement: RequirementReader;
  mentionConfig: MarkdownRendererMentionConfig;
}) {
  const step = failedStepOf(result);
  const inDoubt = result.requirementsInDoubt ?? [];

  return (
    <Box
      data-testid="tests-card-failure"
      sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}
    >
      {step ? (
        <Typography variant="body2" data-testid="tests-card-failed-step">
          Went wrong at step {step.number}
          {step.name ? `: ${step.name}` : "."}
        </Typography>
      ) : null}
      {step?.note ? (
        <Typography
          variant="body2"
          color="text.secondary"
          data-testid="tests-card-failure-note"
        >
          “{step.note}”
        </Typography>
      ) : null}
      {inDoubt.length > 0 ? (
        <ConversationCardSection label="In doubt">
          <Stack spacing={0.5} data-testid="tests-card-in-doubt">
            {inDoubt.map(({ featureId, requirementId }) => {
              const { featureName, statement } = readRequirement(
                featureId,
                requirementId,
              );
              return (
                <Box
                  key={`${featureId}:${requirementId}`}
                  sx={{ fontSize: "0.875rem" }}
                >
                  <Typography variant="body2">
                    {statement ?? "Loading requirement…"}
                  </Typography>
                  {featureName ? (
                    <MarkdownRenderer mentionConfig={mentionConfig}>
                      {`@[feature:${featureId}|${featureName}]`}
                    </MarkdownRenderer>
                  ) : null}
                </Box>
              );
            })}
          </Stack>
        </ConversationCardSection>
      ) : null}
    </Box>
  );
}

/** The Feature a bug for this failure goes under: the first requirement in doubt's. */
export const bugParentOf = (failure: TestFailure): string | null =>
  failure.result.requirementsInDoubt?.[0]?.featureId ??
  failure.fallbackFeatureId;

/** The bug's opening description: the Test, the step, the note and the requirements in doubt. */
export const bugDescriptionOf = (
  failure: TestFailure,
  readRequirement: RequirementReader,
): string => {
  const step = failedStepOf(failure.result);
  const inDoubt = failure.result.requirementsInDoubt ?? [];
  const lines = [
    `@[task:${failure.testId}|${failure.testName}] failed when a person checked it.`,
  ];
  if (step) {
    lines.push(
      "",
      `Went wrong at step ${step.number}${step.name ? `: ${step.name}` : "."}`,
    );
  }
  if (step?.note) {
    lines.push("", `> ${step.note}`);
  }
  if (inDoubt.length > 0) {
    lines.push("", "Requirements in doubt:");
    for (const { featureId, requirementId } of inDoubt) {
      const { featureName, statement } = readRequirement(
        featureId,
        requirementId,
      );
      const feature = featureName
        ? ` (@[feature:${featureId}|${featureName}])`
        : "";
      lines.push(`- ${statement ?? "A requirement"}${feature}`);
    }
  }
  return lines.join("\n");
};

/**
 * Proposes a bug for a failure that won't be fixed now. It names the Test,
 * the step, the note and the requirements in doubt, and links to the Test.
 * The bug follows the project's approval rules like any other proposal.
 */
export function LogBugDialog({
  organizationId,
  projectId,
  failure,
  readRequirement,
  onClose,
}: {
  organizationId: string;
  projectId: string;
  failure: TestFailure;
  readRequirement: RequirementReader;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const parentId = bugParentOf(failure);
  const [name, setName] = useState(`${failure.testName} fails`);
  const [description, setDescription] = useState(() =>
    bugDescriptionOf(failure, readRequirement),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [proposed, setProposed] = useState(false);

  async function propose() {
    if (!parentId) {
      return;
    }
    setSaving(true);
    setError(undefined);
    const title = name.trim();
    try {
      await proposalsClient.createProposal({
        organizationId,
        projectId,
        createProposalRequestDto: {
          type: ProposalType.Single,
          action: ProposalAction.Create,
          targetEntityType: TargetEntityType.Task,
          targetEntityId: NEW_ENTITY_ID,
          title,
          eli5: "Logs a bug for a Test that failed when a person checked it.",
          updates: {
            type: BUG_TASK_TYPE,
            name: title,
            parentTaskId: parentId,
            sections: [{ key: "description", content: description }],
          },
          edges: [
            {
              targetEntityId: failure.testId,
              targetEntityType: ProposalEdgeTargetType.Task,
              edgeType: ProposalEdgeType.RelatedTo,
              description: "This Test failed and found the bug.",
            },
          ],
        },
      });
      void invalidateProposalLists(queryClient, organizationId, projectId);
      log.info("conversation_viewer", "Bug proposed from a failed Test", {
        testId: failure.testId,
        testReportId: failure.reportId,
        parentId,
      });
      setProposed(true);
    } catch (cause) {
      const message = getErrorMessage(cause, "The bug was not proposed.");
      log.error(
        "conversation_viewer",
        "Bug proposal from a failed Test failed",
        {
          code: "TESTS_CARD_LOG_BUG_FAILED",
          testId: failure.testId,
          testReportId: failure.reportId,
          parentId,
          error: message,
        },
      );
      setError(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={saving ? undefined : onClose}
      fullWidth
      maxWidth="sm"
      aria-labelledby="tests-card-log-bug-title"
      data-testid="tests-card-log-bug-dialog"
    >
      <DialogTitle id="tests-card-log-bug-title">Log a bug</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {proposed ? (
            <Alert severity="success" data-testid="tests-card-bug-proposed">
              The bug was proposed. It is created once the proposal is approved.
            </Alert>
          ) : null}
          {!parentId ? (
            <Alert severity="warning" data-testid="tests-card-bug-no-feature">
              This Test names no Feature, so there is nowhere to put the bug.
            </Alert>
          ) : null}
          <TextField
            label="Name"
            value={name}
            disabled={saving || proposed}
            onChange={(event) => setName(event.target.value)}
            slotProps={{ htmlInput: { "data-testid": "tests-card-bug-name" } }}
          />
          <TextField
            label="Description"
            value={description}
            disabled={saving || proposed}
            onChange={(event) => setDescription(event.target.value)}
            multiline
            minRows={5}
            slotProps={{
              htmlInput: { "data-testid": "tests-card-bug-description" },
            }}
          />
          {error ? (
            <Alert severity="error" data-testid="tests-card-bug-error">
              {error}
            </Alert>
          ) : null}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          {proposed ? "Close" : "Cancel"}
        </Button>
        {proposed ? null : (
          <Button
            variant="contained"
            disableElevation
            data-testid="tests-card-bug-propose"
            disabled={saving || !parentId || name.trim() === ""}
            onClick={() => void propose()}
          >
            Propose bug
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
