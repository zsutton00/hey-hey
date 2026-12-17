import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import {
  Alert,
  Box,
  Button,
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
  type RequirementTestSetupRun,
  type SystemMessageData,
} from "../../../api";
import { useConversationMessages } from "../../../data/hooks/useConversationMessages";
import { useSubmitControllerAuthorizedQuestionAnswer } from "../../../data/hooks/useSubmitControllerAuthorizedQuestionAnswer";
import { getErrorMessage } from "../../../utils/errorUtils";
import { ConversationCard } from "../../Conversation/Card/ConversationCard";
import type {
  FieldComponentContext,
  FieldComponentProps,
  FieldConfig,
} from "./types";

const choices = [
  {
    value: RequirementTestSetupChoice.Existing,
    label: "Tests already exist",
    detail: "Choose the Service that owns them and say how they run.",
  },
  {
    value: RequirementTestSetupChoice.NeedsSetup,
    label: "Tests still need setting up",
    detail: "I’ll help set them up in a new or existing Service.",
  },
];

interface RequirementTestSetupFieldProps extends Omit<
  FieldComponentProps,
  "config"
> {
  config: FieldConfig & { payload: RequirementTestSetupPayload };
}

/**
 * The CLI posts a new copy of the card whenever its state changes, so only the newest copy of a
 * request is the one to answer.
 */
function useIsSupersededCopy(
  {
    organizationId,
    projectId,
    conversationId,
    messageId,
  }: FieldComponentContext,
  requestId: string,
) {
  const { orderedData } = useConversationMessages(
    organizationId,
    projectId,
    conversationId,
  );
  const newest = orderedData
    .filter((message) =>
      (message.data as SystemMessageData | undefined)?.uiElements?.some(
        (element) =>
          element.type === "requirement_test_setup" &&
          (element.payload as RequirementTestSetupPayload).requestId ===
            requestId,
      ),
    )
    .at(-1);
  return newest !== undefined && newest.id !== messageId;
}

/** A card asked again carries a new token, so it starts over with no pending answer. */
export function RequirementTestSetupField(
  props: RequirementTestSetupFieldProps,
) {
  return (
    <TestSetupCard key={props.config.payload.idempotencyToken} {...props} />
  );
}

function TestSetupCard({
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
  const superseded = useIsSupersededCopy(context, payload.requestId);

  const { answer, run, testedService } = payload;
  const serviceName = testedService.name;
  const blocked = run?.outcome === "SETUP_NEEDED" && answer === undefined;
  const settled =
    answer !== undefined ||
    conversationMessage?.message.status === MessageStatus.Completed;
  const canContinue =
    choice === RequirementTestSetupChoice.NeedsSetup ||
    (choice === RequirementTestSetupChoice.Existing &&
      testingServiceId !== "" &&
      description.trim() !== "");
  // A settled card still sends its answer again to retry a proposal that failed.
  const unavailable = disabled || isSubmitted || submitting;
  const locked = unavailable || settled || superseded;
  const awaitingConfirmation = awaitingChoice !== undefined;
  const inputsLocked = locked || awaitingConfirmation;
  const helping = choice === RequirementTestSetupChoice.NeedsSetup;

  async function send(chosen: string, answers?: Record<string, string>) {
    if (unavailable) {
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
          answers ??
          (chosen === RequirementTestSetupChoice.Existing
            ? {
                choice: chosen,
                testingServiceId,
                description: description.trim(),
              }
            : { choice: chosen }),
      });
      if (!answers) {
        setAwaitingChoice(chosen);
      }
    } catch (cause) {
      setError(getErrorMessage(cause, "Could not send your answer."));
    } finally {
      setSubmitting(false);
    }
  }

  function primaryLabel() {
    if (awaitingChoice === RequirementTestSetupChoice.Skipped) {
      return "Retry skip";
    }
    if (awaitingConfirmation) {
      return "Retry answer";
    }
    if (blocked) {
      return "Keep fixing it with me";
    }
    if (helping) {
      return "Help me set it up";
    }
    return choice === RequirementTestSetupChoice.Existing
      ? "Run it there"
      : "Continue";
  }

  function footer() {
    if (settled || superseded) {
      return undefined;
    }
    const chosen =
      awaitingChoice ??
      (blocked ? RequirementTestSetupChoice.NeedsSetup : choice);
    const ready = awaitingConfirmation || blocked || canContinue;
    const skipLabel = blocked
      ? "Stop for now"
      : helping
        ? "I’ll do it myself"
        : "Skip for now";
    return {
      primary: {
        label: primaryLabel(),
        onClick: () => {
          if (ready) {
            void send(chosen);
          }
        },
        disabled: locked || !ready,
        testId: "requirement-test-setup-continue",
      },
      secondary: awaitingConfirmation
        ? []
        : [
            {
              label: skipLabel,
              onClick: () => {
                void send(RequirementTestSetupChoice.Skipped);
              },
              disabled: locked,
              testId: "requirement-test-setup-skip",
            },
          ],
    };
  }

  return (
    <ConversationCard
      tone={{ role: "needsAnswer" }}
      icon={<HelpOutlineIcon fontSize="small" />}
      kindLabel="Test setup"
      data-testid="requirement-test-setup"
      footer={footer()}
    >
      <Stack spacing={1.5} sx={{ minWidth: 0, overflowWrap: "anywhere" }}>
        {superseded ? (
          <Typography
            variant="body2"
            color="text.secondary"
            data-testid="requirement-test-setup-superseded"
          >
            A newer copy of this card is further down the conversation.
          </Typography>
        ) : blocked && run ? (
          <BlockedRun payload={payload} run={run} />
        ) : settled ? (
          <SettledCard
            payload={payload}
            headingId={headingId}
            retrying={unavailable}
            onRetry={(answers) => {
              void send(answers.choice ?? "", answers);
            }}
          />
        ) : (
          <>
            <Typography variant="subtitle1" fontWeight={600}>
              {helping
                ? `Let’s get tests for ${serviceName} running.`
                : (payload.lead ??
                  `Nothing is recorded as testing ${serviceName} yet.`)}
            </Typography>
            {!choice && (
              <Typography variant="body2" color="text.secondary">
                Tests are plain-language checks that run with your project’s own
                test runner. You can keep drafting Tests while this is set up.
              </Typography>
            )}
            <Typography id={headingId} variant="subtitle2">
              Where do tests for {serviceName} live?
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
                              {id === testedService.id ? " (same Service)" : ""}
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
                          I’ll run a Test there first. You’ll review the setup
                          once it has run.
                        </Typography>
                      </Stack>
                    )}
                  {value === RequirementTestSetupChoice.NeedsSetup &&
                    choice === value &&
                    payload.setupGuide && (
                      <Box sx={{ pl: 1, mb: 1 }}>
                        <SetupSteps guide={payload.setupGuide} />
                      </Box>
                    )}
                </Box>
              ))}
            </RadioGroup>
          </>
        )}
        {awaitingConfirmation && !settled && (
          <Typography variant="body2" role="status">
            Waiting for the session to confirm your answer.
          </Typography>
        )}
        {error && <Alert severity="error">{error}</Alert>}
      </Stack>
    </ConversationCard>
  );
}

const serviceNameOf = (
  payload: RequirementTestSetupPayload,
  serviceId: string | undefined,
) => payload.services.find(({ id }) => id === serviceId)?.name;

function BlockedRun({
  payload,
  run,
}: {
  payload: RequirementTestSetupPayload;
  run: RequirementTestSetupRun;
}) {
  const where = serviceNameOf(payload, run.testingServiceId);
  return (
    <>
      {payload.lead && (
        <Typography
          variant="body2"
          color="text.secondary"
          data-testid="requirement-test-setup-shown-again"
        >
          {payload.lead}
        </Typography>
      )}
      <Typography variant="subtitle1" fontWeight={600}>
        {where
          ? `Tests can’t run in ${where} yet, so nothing has been recorded.`
          : `Tests for ${payload.testedService.name} can’t run yet, so nothing has been recorded.`}
      </Typography>
      {run.detail && (
        <Box>
          <Typography variant="subtitle2">What’s blocking it</Typography>
          <Typography variant="body2">{run.detail}</Typography>
        </Box>
      )}
      <Typography variant="body2" color="text.secondary">
        “{run.testName}” is recorded as Setup needed.
      </Typography>
    </>
  );
}

function ProvenRun({
  payload,
  run,
  retrying,
  onRetry,
}: {
  payload: RequirementTestSetupPayload;
  run: RequirementTestSetupRun;
  retrying: boolean;
  onRetry: (answers: Record<string, string>) => void;
}) {
  const where = serviceNameOf(payload, run.testingServiceId);
  const { answer, proposalId, proposalError } = payload;
  return (
    <>
      <Typography variant="subtitle1" fontWeight={600}>
        The Test ran in {where}, so this setup works.
      </Typography>
      <Typography variant="body2">
        {run.command ? (
          <>
            Ran <code>{run.command}</code>:{" "}
          </>
        ) : null}
        <strong>{run.outcome === "PASSED" ? "passed" : "failed"}</strong>
        {run.detail ? `. ${run.detail}` : "."} The Test’s result is recorded
        separately.
      </Typography>
      {proposalId && (
        <Typography variant="body2" color="text.secondary">
          Review the proposal in this conversation to record that {where} tests{" "}
          {payload.testedService.name}.
        </Typography>
      )}
      {proposalError && answer && (
        <Alert
          severity="error"
          action={
            <Button
              color="inherit"
              size="small"
              disabled={retrying}
              onClick={() => onRetry({ ...answer })}
              data-testid="requirement-test-setup-retry-proposal"
            >
              Retry
            </Button>
          }
        >
          Could not propose this setup: {proposalError}
        </Alert>
      )}
    </>
  );
}

function SettledCard({
  payload,
  headingId,
  retrying,
  onRetry,
}: {
  payload: RequirementTestSetupPayload;
  headingId: string;
  retrying: boolean;
  onRetry: (answers: Record<string, string>) => void;
}) {
  const { answer, run, lead, setupGuide } = payload;
  const serviceName = payload.testedService.name;

  if (run && run.outcome !== "SETUP_NEEDED") {
    return (
      <ProvenRun
        payload={payload}
        run={run}
        retrying={retrying}
        onRetry={onRetry}
      />
    );
  }

  function answered() {
    switch (answer?.choice) {
      case RequirementTestSetupChoice.Existing: {
        const where = serviceNameOf(payload, answer.testingServiceId);
        // Cards from before runs proved a setup carry no lead.
        return (
          <>
            <Typography variant="body2">
              {lead ? `Running a Test in ${where}.` : where}
            </Typography>
            <Typography variant="body2">{answer.description}</Typography>
            {!lead &&
              (payload.proposalId ? (
                <Typography variant="body2">
                  Setup proposed for review.
                </Typography>
              ) : (
                <Alert severity="error">Could not propose this setup.</Alert>
              ))}
          </>
        );
      }
      case RequirementTestSetupChoice.NeedsSetup:
        if (!lead && setupGuide) {
          return <SetupGuide guide={setupGuide} />;
        }
        return (
          <Typography variant="body2">
            {lead
              ? `Setting up tests for ${serviceName}.`
              : "Tests still need setting up."}
          </Typography>
        );
      case RequirementTestSetupChoice.Skipped:
        return <Typography variant="body2">Skipped for now.</Typography>;
      default:
        return (
          <Typography variant="body2">
            This setup question is closed.
          </Typography>
        );
    }
  }

  return (
    <Stack spacing={0.5}>
      <Typography id={headingId} variant="subtitle1" fontWeight={600}>
        Where do tests for {serviceName} live?
      </Typography>
      {answered()}
    </Stack>
  );
}

function SetupSteps({ guide }: { guide: RequirementTestSetupGuide }) {
  return (
    <Stack spacing={1} data-testid="requirement-test-setup-steps">
      <Typography variant="subtitle2">{guide.heading}</Typography>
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
