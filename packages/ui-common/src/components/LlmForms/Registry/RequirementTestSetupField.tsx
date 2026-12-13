import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import {
  Alert,
  Box,
  Divider,
  FormControlLabel,
  MenuItem,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useId, useState } from "react";
import {
  MessageStatus,
  RequirementTestSetupChoice,
  type RequirementTestSetupGuide,
  type RequirementTestSetupPayload,
} from "../../../api";
import { useSubmitControllerAuthorizedQuestionAnswer } from "../../../data/hooks/useSubmitControllerAuthorizedQuestionAnswer";
import { getErrorMessage } from "../../../utils/errorUtils";
import { ConversationCard } from "../../Conversation/Card/ConversationCard";
import type { FieldComponentProps, FieldConfig } from "./types";

const choices = [
  {
    value: RequirementTestSetupChoice.Existing,
    label: "Tests already exist",
    detail: "Choose the Service that owns them and say how they run.",
  },
  {
    value: RequirementTestSetupChoice.NeedsSetup,
    label: "Tests still need setting up",
    detail: "They could live in a new or existing Service.",
  },
];

interface RequirementTestSetupFieldProps extends Omit<
  FieldComponentProps,
  "config"
> {
  config: FieldConfig & { payload: RequirementTestSetupPayload };
}

export function RequirementTestSetupField({
  config: { payload },
  context,
  disabled,
  isSubmitted,
  conversationMessage,
}: RequirementTestSetupFieldProps) {
  const headingId = useId();
  const { submit } = useSubmitControllerAuthorizedQuestionAnswer(
    context.organizationId,
    context.projectId,
    context.agentSessionId,
  );
  const [choice, setChoice] = useState("");
  const [testingServiceId, setTestingServiceId] = useState("");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [awaitingChoice, setAwaitingChoice] = useState<string>();
  const [error, setError] = useState<string>();

  const canContinue =
    choice === RequirementTestSetupChoice.NeedsSetup ||
    (choice === RequirementTestSetupChoice.Existing &&
      testingServiceId !== "" &&
      description.trim() !== "");
  const settled =
    payload.answer !== undefined ||
    conversationMessage?.message.status === MessageStatus.Completed;
  const locked = disabled || isSubmitted || settled || submitting;
  const awaitingConfirmation = awaitingChoice !== undefined;
  const inputsLocked = locked || awaitingConfirmation;

  async function send(answer: string) {
    if (locked) {
      return;
    }
    setError(undefined);
    setSubmitting(true);
    try {
      await submit({
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        agentType: payload.agentType,
        idempotencyToken: payload.idempotencyToken,
        answers:
          answer === RequirementTestSetupChoice.Existing
            ? {
                choice: answer,
                testingServiceId,
                description: description.trim(),
              }
            : { choice: answer },
      });
      setAwaitingChoice(answer);
    } catch (cause) {
      setError(getErrorMessage(cause, "Could not send your answer."));
    } finally {
      setSubmitting(false);
    }
  }

  const serviceName = payload.testedService.name;
  const answeredChoice = payload.answer?.choice;
  return (
    <ConversationCard
      tone={{ role: "needsAnswer" }}
      icon={<HelpOutlineIcon fontSize="small" />}
      kindLabel="Test setup"
      data-testid="requirement-test-setup"
      footer={
        settled
          ? undefined
          : {
              primary: {
                label:
                  awaitingChoice === RequirementTestSetupChoice.Skipped
                    ? "Retry skip"
                    : awaitingConfirmation
                      ? "Retry answer"
                      : "Continue",
                onClick: () => {
                  if (awaitingChoice !== undefined || canContinue) {
                    void send(awaitingChoice ?? choice);
                  }
                },
                disabled: locked || (!awaitingConfirmation && !canContinue),
                testId: "requirement-test-setup-continue",
              },
              secondary: awaitingConfirmation
                ? []
                : [
                    {
                      label: "Skip for now",
                      onClick: () => {
                        void send(RequirementTestSetupChoice.Skipped);
                      },
                      disabled: locked,
                      testId: "requirement-test-setup-skip",
                    },
                  ],
            }
      }
    >
      <Stack spacing={1.5} sx={{ minWidth: 0, overflowWrap: "anywhere" }}>
        {settled ? (
          <Stack spacing={0.5}>
            <Typography id={headingId} variant="subtitle1" fontWeight={600}>
              Where do tests for {serviceName} live?
            </Typography>

            {answeredChoice === RequirementTestSetupChoice.Existing ? (
              <>
                <Typography variant="body2">
                  {
                    payload.services.find(
                      ({ id }) => id === payload.answer?.testingServiceId,
                    )?.name
                  }
                </Typography>
                <Typography variant="body2">
                  {payload.answer?.description}
                </Typography>
                {payload.proposalId ? (
                  <Typography variant="body2">
                    Setup proposed for review.
                  </Typography>
                ) : (
                  <Alert severity="error">Could not propose this setup.</Alert>
                )}
              </>
            ) : answeredChoice === RequirementTestSetupChoice.NeedsSetup &&
              payload.setupGuide ? (
              <SetupGuide guide={payload.setupGuide} />
            ) : (
              <Typography variant="body2">
                {answeredChoice === RequirementTestSetupChoice.Skipped
                  ? "Skipped for now."
                  : answeredChoice === RequirementTestSetupChoice.NeedsSetup
                    ? "Tests still need setting up."
                    : "This setup question is closed."}
              </Typography>
            )}
          </Stack>
        ) : (
          <>
            <Box>
              <Typography variant="subtitle2">
                How Requirement Tests work
              </Typography>
              <Stack
                component="ul"
                spacing={0.75}
                sx={{ m: 0, mt: 0.5, pl: 2.5 }}
              >
                <Typography component="li" variant="body2">
                  Hey Hey drafts reusable, plain-language Tests from your
                  Feature’s requirements. Each Test spells out what to check and
                  what should happen.
                </Typography>
                <Typography component="li" variant="body2">
                  When you approve a change to a requirement, Tests that check
                  it are flagged for review. You can update them or confirm they
                  still apply.
                </Typography>
                <Typography component="li" variant="body2">
                  When you’re ready to run a Test, the agent uses your project’s
                  test runner. You can draft Tests before a runner is set up.
                </Typography>
              </Stack>
            </Box>
            <Divider />
            <Typography id={headingId} variant="subtitle1" fontWeight={600}>
              Where do tests for {serviceName} live?
            </Typography>
            <Typography variant="body2" color="text.secondary">
              I don’t have a test setup recorded for {serviceName} yet.
            </Typography>
            <RadioGroup
              aria-labelledby={headingId}
              value={choice}
              onChange={(_, value) => setChoice(value)}
            >
              {choices.map(({ value, label, detail }) => (
                <Box key={value}>
                  <FormControlLabel
                    value={value}
                    disabled={inputsLocked}
                    control={
                      <Radio
                        color="secondary"
                        data-testid={`requirement-test-setup-${value}`}
                      />
                    }
                    sx={{ alignItems: "flex-start", mx: 0, mb: 1 }}
                    label={
                      <Stack sx={{ pt: 0.75 }}>
                        <Typography variant="body2" fontWeight={600}>
                          {label}
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                          {detail}
                        </Typography>
                      </Stack>
                    }
                  />
                  {value === RequirementTestSetupChoice.Existing &&
                    choice === value && (
                      <Stack spacing={1.5} sx={{ pl: 1, mb: 1 }}>
                        <TextField
                          select
                          fullWidth
                          size="small"
                          label="Service that owns the tests"
                          value={testingServiceId}
                          disabled={inputsLocked}
                          onChange={(event) =>
                            setTestingServiceId(event.target.value)
                          }
                          data-testid="requirement-test-setup-service"
                        >
                          {payload.services.map(({ id, name }) => (
                            <MenuItem
                              key={id}
                              value={id}
                              sx={{
                                whiteSpace: "normal",
                                overflowWrap: "anywhere",
                              }}
                            >
                              {name}
                              {id === payload.testedService.id
                                ? " (same Service)"
                                : ""}
                            </MenuItem>
                          ))}
                        </TextField>
                        <TextField
                          fullWidth
                          multiline
                          size="small"
                          label="How do the tests run?"
                          value={description}
                          disabled={inputsLocked}
                          onChange={(event) =>
                            setDescription(event.target.value)
                          }
                          slotProps={{
                            htmlInput: {
                              "data-testid":
                                "requirement-test-setup-description",
                            },
                          }}
                        />
                        <Typography variant="caption" color="text.secondary">
                          You’ll review this setup before it’s saved.
                        </Typography>
                      </Stack>
                    )}
                </Box>
              ))}
            </RadioGroup>
            {awaitingConfirmation && (
              <Typography variant="body2" role="status">
                Waiting for the session to confirm your answer.
              </Typography>
            )}
            {error && <Alert severity="error">{error}</Alert>}
          </>
        )}
      </Stack>
    </ConversationCard>
  );
}

function SetupGuide({ guide }: { guide: RequirementTestSetupGuide }) {
  return (
    <Stack
      spacing={1}
      sx={{ pt: 0.5 }}
      data-testid="requirement-test-setup-guide"
    >
      <Typography variant="body2">Tests still need setting up.</Typography>
      <Divider />
      <Typography variant="subtitle2">{guide.heading}</Typography>
      <Typography variant="body2">{guide.intro}</Typography>
      <Stack component="ol" spacing={0.75} sx={{ m: 0, pl: 2.5 }}>
        {guide.steps.map((step) => (
          <Typography key={step} component="li" variant="body2">
            {step}
          </Typography>
        ))}
      </Stack>
      <Typography variant="body2" color="text.secondary">
        {guide.note}
      </Typography>
    </Stack>
  );
}
