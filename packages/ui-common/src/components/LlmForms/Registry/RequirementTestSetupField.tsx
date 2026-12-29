import CheckIcon from "@mui/icons-material/Check";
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
  type RequirementTestSetupRecording,
  type RequirementTestSetupRun,
} from "../../../api";
import { useSubmitControllerAuthorizedQuestionAnswer } from "../../../data/hooks/useSubmitControllerAuthorizedQuestionAnswer";
import { getErrorMessage } from "../../../utils/errorUtils";
import { ConversationCard } from "../../Conversation/Card/ConversationCard";
import { MarkdownRenderer } from "../../shared/MarkdownRenderer";
import { useIsSupersededCardCopy } from "./useIsSupersededCardCopy";
import type { FieldComponentProps, FieldConfig } from "./types";
import { useProjectAccess } from "../../ProjectAccess";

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
  const { startAgentSessions } = useProjectAccess();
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
  const [recordingAction, setRecordingAction] = useState<string>();
  const [error, setError] = useState<string>();
  // The CLI posts a new copy of the card whenever its state changes.
  const superseded = useIsSupersededCardCopy(
    context,
    "requirement_test_setup",
    payload.requestId,
  );

  const { answer, run, testedService, recording } = payload;
  const serviceName = testedService.name;
  const blocked =
    run !== undefined && !provesSetup(run) && answer === undefined;
  const completed =
    conversationMessage?.message.status === MessageStatus.Completed;
  // A Couldn't record copy waits for Try again or Stop for now until the CLI settles it.
  const recordingFailed =
    recording?.state === "FAILED" && !completed && !superseded;
  const recorded = recording?.state === "RECORDED";
  const settled = (answer !== undefined || completed) && !recordingFailed;
  const canContinue =
    choice === RequirementTestSetupChoice.NeedsSetup ||
    (choice === RequirementTestSetupChoice.Existing &&
      testingServiceId !== "" &&
      description.trim() !== "");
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
    setRecordingAction(undefined);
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
      } else {
        setRecordingAction(chosen);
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

  function recordingFooter() {
    return {
      primary: {
        label: "Try again",
        onClick: () => {
          void send("retry_record", { action: "retry_record" });
        },
        disabled: unavailable,
        testId: "requirement-test-setup-retry-record",
      },
      secondary: [
        {
          label: "Stop for now",
          onClick: () => {
            void send("stop_record", { action: "stop_record" });
          },
          disabled: unavailable,
          testId: "requirement-test-setup-stop-record",
        },
      ],
    };
  }

  function footer() {
    if (recordingFailed) {
      return recordingFooter();
    }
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
      tone={{ role: recorded ? "informational" : "needsAnswer" }}
      icon={
        recorded ? (
          <CheckIcon fontSize="small" />
        ) : (
          <HelpOutlineIcon fontSize="small" />
        )
      }
      kindLabel="Test setup"
      data-testid="requirement-test-setup"
      footer={startAgentSessions ? footer() : undefined}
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
        ) : recordingFailed && run && recording ? (
          <ProvenRun payload={payload} run={run} recording={recording} />
        ) : settled ? (
          <SettledCard payload={payload} headingId={headingId} />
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
                          I’ll run this Test there first. Once it passes or
                          fails, I’ll record the setup.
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
        {awaitingConfirmation && !settled && !recordingFailed && (
          <Typography variant="body2" role="status">
            Waiting for the session to confirm your answer.
          </Typography>
        )}
        {recordingFailed && recordingAction && (
          <Typography
            variant="body2"
            role="status"
            data-testid="requirement-test-setup-recording-pending"
          >
            {recordingAction === "retry_record"
              ? "Trying to record the setup again. This card updates when it’s done."
              : "Stopping for now."}
          </Typography>
        )}
        {error && <Alert severity="error">{error}</Alert>}
      </Stack>
    </ConversationCard>
  );
}

/** Passed and Failed both prove the setup; otherwise no check ran. */
const provesSetup = ({ outcome }: RequirementTestSetupRun) =>
  outcome === "PASSED" || outcome === "FAILED";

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
  if (run.outcome === "NOT_RUN") {
    return (
      <>
        <Typography variant="subtitle1" fontWeight={600}>
          I need your help to finish this run{where ? ` in ${where}` : ""}.
        </Typography>
        {run.detail && (
          <Box>
            <Typography variant="subtitle2" fontWeight={600}>
              What’s blocking it
            </Typography>
            <MarkdownRenderer sx={{ typography: "body2" }}>
              {run.detail}
            </MarkdownRenderer>
          </Box>
        )}
        {run.step && (
          <Box data-testid="requirement-test-setup-step">
            <Typography variant="subtitle2" fontWeight={600}>
              Your step
            </Typography>
            <MarkdownRenderer sx={{ typography: "body2" }}>
              {run.step}
            </MarkdownRenderer>
          </Box>
        )}
        <Typography variant="body2" color="text.secondary">
          “{run.testName}” has no new result until a check runs. I’ll record the
          setup once it passes or fails.
        </Typography>
      </>
    );
  }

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
  recording,
}: {
  payload: RequirementTestSetupPayload;
  run: RequirementTestSetupRun;
  recording: RequirementTestSetupRecording | undefined;
}) {
  const where = serviceNameOf(payload, run.testingServiceId);
  const tested = payload.testedService.name;
  const failed = recording?.state === "FAILED";
  return (
    <>
      <Typography variant="subtitle1" fontWeight={600}>
        {failed
          ? `The Test ran in ${where}, but I couldn’t record the setup.`
          : `The Test ran in ${where}, so this setup works.`}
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
      {recording?.state === "RECORDED" && (
        <Typography
          variant="body2"
          color="text.secondary"
          data-testid="requirement-test-setup-recorded"
        >
          Recorded: {where} tests {tested}. Later Tests for {tested} run there.
        </Typography>
      )}
      {failed && (
        <Box data-testid="requirement-test-setup-record-failed">
          <Typography variant="subtitle2">What went wrong</Typography>
          <Typography variant="body2">
            Hey Hey didn’t save it: {recording.detail} ({recording.code})
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            The run worked, so it doesn’t need repeating. {tested} has no
            recorded tests until this is saved.
          </Typography>
        </Box>
      )}
      {payload.proposalId && !recording && (
        <Typography variant="body2" color="text.secondary">
          A proposal to record this setup was made earlier in this conversation.
        </Typography>
      )}
    </>
  );
}

function SettledCard({
  payload,
  headingId,
}: {
  payload: RequirementTestSetupPayload;
  headingId: string;
}) {
  const { answer, run, lead, setupGuide, recording } = payload;
  const serviceName = payload.testedService.name;

  if (run && provesSetup(run)) {
    return (
      <>
        <ProvenRun payload={payload} run={run} recording={recording} />
        {recording?.state === "FAILED" && (
          <Typography
            variant="body2"
            data-testid="requirement-test-setup-record-stopped"
          >
            Stopped for now. Nothing is recorded as testing {serviceName}.
          </Typography>
        )}
      </>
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
            {!lead && payload.proposalId && (
              <Typography variant="body2" color="text.secondary">
                A proposal to record this setup was made earlier in this
                conversation.
              </Typography>
            )}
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
        return (
          <Typography variant="body2">
            {run
              ? `Stopped for now. Nothing is recorded as testing ${serviceName}.`
              : "Skipped for now."}
          </Typography>
        );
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
