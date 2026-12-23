import {
  Alert,
  Box,
  Button,
  FormControl,
  RadioGroup,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { ConversationCardChoiceOption } from "../../Conversation/Card/ConversationCardChoiceOption";
import { ConversationCardSection } from "../../Conversation/Card/ConversationCardSection";
import {
  MarkdownRenderer,
  type MarkdownRendererMentionConfig,
} from "../../shared/MarkdownRenderer";
import type {
  TestsCardChoice,
  TestsCardChoices,
  TestsCardSubmitted,
} from "./useTestsCardChoices";
import { useProjectAccess } from "../../ProjectAccess";

const MAX_GUIDANCE_LENGTH = 4000;

const SUBMITTED_LABEL: Record<TestsCardSubmitted, string> = {
  asked: "Drafting a Test. It will join the card for review.",
  "waiting-approval": "Not wanted is waiting for approval.",
  "not-wanted": "Tests not wanted.",
};

/** A requirement's own wording and its Feature. */
export function RequirementText({
  featureId,
  featureName,
  statement,
  loading,
  mentionConfig,
}: {
  featureId: string;
  featureName: string | undefined;
  statement: string | undefined;
  loading: boolean;
  mentionConfig: MarkdownRendererMentionConfig;
}) {
  return (
    <>
      {statement ? (
        <Box sx={{ fontSize: "0.875rem" }}>
          <MarkdownRenderer mentionConfig={mentionConfig}>
            {statement}
          </MarkdownRenderer>
        </Box>
      ) : (
        <Typography variant="body2" color="text.secondary">
          {loading
            ? "Loading requirement…"
            : "This requirement could not be read."}
        </Typography>
      )}
      {featureName ? (
        <Box sx={{ fontSize: "0.8125rem" }}>
          <MarkdownRenderer mentionConfig={mentionConfig}>
            {`@[feature:${featureId}|${featureName}]`}
          </MarkdownRenderer>
        </Box>
      ) : null}
    </>
  );
}

/** An untested requirement, why it has no Test when that is known, and what to do about it. */
export function GapRow({
  requirementKey,
  featureId,
  featureName,
  statement,
  loading,
  reason,
  choices,
  mentionConfig,
}: {
  requirementKey: string;
  featureId: string;
  featureName: string | undefined;
  statement: string | undefined;
  loading: boolean;
  reason: string | undefined;
  choices: TestsCardChoices;
  mentionConfig: MarkdownRendererMentionConfig;
}) {
  const { changeContent } = useProjectAccess();
  const submitted = choices.submittedOf(requirementKey);
  const error = choices.errorOf(requirementKey);

  return (
    <Box
      data-testid="tests-card-gap"
      data-requirement={requirementKey}
      sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}
    >
      <RequirementText
        featureId={featureId}
        featureName={featureName}
        statement={statement}
        loading={loading}
        mentionConfig={mentionConfig}
      />
      {reason ? (
        <Alert severity="warning" data-testid="tests-card-gap-reason">
          <MarkdownRenderer mentionConfig={mentionConfig}>
            {reason}
          </MarkdownRenderer>
        </Alert>
      ) : null}
      {submitted ? (
        <Typography
          variant="caption"
          color="text.secondary"
          data-testid="tests-card-gap-submitted"
          data-submitted={submitted}
        >
          {SUBMITTED_LABEL[submitted]}
        </Typography>
      ) : (
        changeContent && (
          <Box sx={{ mt: 0.5 }}>
            <ConversationCardSection label="Choose one">
              <FormControl
                component="fieldset"
                disabled={choices.submitting}
                sx={{ width: "100%" }}
              >
                <RadioGroup
                  aria-label={statement ?? "Untested requirement"}
                  value={choices.choiceOf(requirementKey) ?? ""}
                  onChange={(event) =>
                    choices.choose(
                      requirementKey,
                      event.target.value as TestsCardChoice,
                    )
                  }
                  sx={(theme) => ({
                    gap: 0.75,
                    "& .MuiFormControlLabel-root, & .MuiFormControlLabel-root:hover":
                      {
                        py: 0.25,
                        bgcolor: theme.palette.conversationSurface.reply,
                        border: `1px solid ${theme.palette.conversationSurface.reply}`,
                      },
                    "& .MuiFormControlLabel-root:has(.Mui-checked)": {
                      borderColor: "var(--card-main)",
                    },
                    "& .MuiRadio-root.Mui-checked:not(.Mui-disabled)": {
                      color: "var(--card-main)",
                    },
                  })}
                >
                  <ConversationCardChoiceOption
                    alignTop={false}
                    data-testid="tests-card-add-test"
                    disabled={choices.submitting || !statement}
                    label={<Typography variant="body2">Add a Test</Typography>}
                    value={"add-test" satisfies TestsCardChoice}
                  />
                  <ConversationCardChoiceOption
                    alignTop={false}
                    data-testid="tests-card-not-wanted"
                    disabled={choices.submitting || !statement}
                    label={<Typography variant="body2">Not wanted</Typography>}
                    value={"not-wanted" satisfies TestsCardChoice}
                  />
                </RadioGroup>
              </FormControl>
            </ConversationCardSection>
          </Box>
        )
      )}
      {error ? (
        <Alert severity="error" data-testid="tests-card-gap-error">
          {error}
        </Alert>
      ) : null}
    </Box>
  );
}

/** One guidance box for every Test the person asks for. */
export function GuidanceField({ choices }: { choices: TestsCardChoices }) {
  return (
    <ConversationCardSection label="Guidance (optional)">
      <TextField
        fullWidth
        multiline
        minRows={2}
        size="small"
        disabled={choices.submitting}
        value={choices.guidance}
        onChange={(event) => choices.setGuidance(event.target.value)}
        placeholder="For example: one simple Test, not five cases."
        slotProps={{
          htmlInput: {
            "aria-label": "Guidance (optional)",
            "data-testid": "tests-card-guidance",
            maxLength: MAX_GUIDANCE_LENGTH,
          },
        }}
      />
    </ConversationCardSection>
  );
}

/** Sends every choice at once. `primary` when it is the card's main action. */
export function SubmitChoices({
  choices,
  primary,
}: {
  choices: TestsCardChoices;
  primary: boolean;
}) {
  const summary = [
    ...(choices.toTest > 0 ? [`${choices.toTest} to test`] : []),
    ...(choices.notWanted > 0 ? [`${choices.notWanted} not wanted`] : []),
  ].join(", ");

  return (
    <Stack direction="row" spacing={1} alignItems="center">
      <Button
        size="small"
        variant={primary ? "contained" : "outlined"}
        disableElevation
        data-testid="tests-card-submit"
        disabled={choices.submitting || !summary}
        onClick={() => void choices.submit()}
        sx={
          primary
            ? {
                backgroundColor: "var(--card-main)",
                color: "var(--card-contrast)",
                "&:hover": {
                  backgroundColor: "var(--card-main)",
                  filter: "brightness(0.92)",
                },
              }
            : {
                "&:not(.Mui-disabled)": {
                  borderColor: "var(--card-main)",
                  color: "var(--card-main)",
                },
              }
        }
      >
        Submit
      </Button>
      <Typography
        variant="caption"
        color="text.secondary"
        data-testid="tests-card-choice-summary"
      >
        {summary}
      </Typography>
    </Stack>
  );
}
