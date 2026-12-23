import {
  Alert,
  Box,
  Button,
  Chip,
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
import { MockupInlinePreview } from "../../shared/VisualArtifactCard";

const MAX_GUIDANCE_LENGTH = 4000;

const SUBMITTED_LABEL: Record<TestsCardSubmitted, string> = {
  asked: "Its Test will arrive in the conversation for review.",
  "waiting-approval": "Not wanted is waiting for approval.",
  "not-wanted": "Tests not wanted.",
};

/** What an untested item is, as far as it could be read. */
export type GapItem =
  | {
      kind: "requirement";
      statement: string | undefined;
      loading: boolean;
    }
  | {
      kind: "mockup";
      mockup: { id: string; name: string; typeKey: string } | undefined;
      loading: boolean;
    };

const KIND_LABEL: Record<GapItem["kind"], string> = {
  requirement: "Requirement",
  mockup: "Mockup",
};

function GapItemContent({
  item,
  organizationId,
  projectId,
  mentionConfig,
}: {
  item: GapItem;
  organizationId: string;
  projectId: string;
  mentionConfig: MarkdownRendererMentionConfig;
}) {
  const text =
    item.kind === "requirement"
      ? item.statement
      : item.mockup && `@[task:${item.mockup.id}|${item.mockup.name}]`;

  return (
    <Stack spacing={1} alignItems="flex-start">
      <Stack direction="row" spacing={1} alignItems="baseline">
        <Chip size="small" label={KIND_LABEL[item.kind]} />
        {text ? (
          <Box sx={{ fontSize: "0.875rem", minWidth: 0 }}>
            <MarkdownRenderer mentionConfig={mentionConfig}>
              {text}
            </MarkdownRenderer>
          </Box>
        ) : (
          <Typography variant="body2" color="text.secondary">
            {item.loading
              ? `Loading ${KIND_LABEL[item.kind]}…`
              : `This ${KIND_LABEL[item.kind]} could not be read.`}
          </Typography>
        )}
      </Stack>
      {item.kind === "mockup" && item.mockup ? (
        <MockupInlinePreview
          organizationId={organizationId}
          projectId={projectId}
          mockupId={item.mockup.id}
          typeKey={item.mockup.typeKey}
          name={item.mockup.name}
        />
      ) : null}
    </Stack>
  );
}

/** One untested item: its Feature, what it is, and the choice of what to do about it. */
export function GapRow({
  gapKey,
  featureId,
  featureName,
  item,
  reason,
  plan,
  choices,
  organizationId,
  projectId,
  mentionConfig,
}: {
  gapKey: string;
  featureId: string;
  featureName: string | undefined;
  item: GapItem;
  reason: string | undefined;
  plan: string | undefined;
  choices: TestsCardChoices;
  organizationId: string;
  projectId: string;
  mentionConfig: MarkdownRendererMentionConfig;
}) {
  const { changeContent } = useProjectAccess();
  const submitted = choices.submittedOf(gapKey);
  const error = choices.errorOf(gapKey);
  const name = item.kind === "requirement" ? item.statement : item.mockup?.name;

  return (
    <Box
      data-testid="tests-card-gap"
      data-requirement={gapKey}
      data-kind={item.kind}
      sx={{ display: "flex", flexDirection: "column", gap: 1 }}
    >
      {featureName ? (
        <Box
          sx={{ fontSize: "0.8125rem" }}
          data-testid="tests-card-gap-feature"
        >
          <MarkdownRenderer mentionConfig={mentionConfig}>
            {`@[feature:${featureId}|${featureName}]`}
          </MarkdownRenderer>
        </Box>
      ) : null}
      <GapItemContent
        item={item}
        organizationId={organizationId}
        projectId={projectId}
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
                  aria-label={name ?? "Untested item"}
                  value={choices.choiceOf(gapKey) ?? ""}
                  onChange={(event) =>
                    choices.choose(
                      gapKey,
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
                    disabled={choices.submitting || !name}
                    label={
                      <Typography variant="body2">
                        {plan ? (
                          <>
                            <Box component="span" sx={{ fontWeight: 600 }}>
                              Add a Test:
                            </Box>{" "}
                            {plan}
                          </>
                        ) : (
                          "Add a Test"
                        )}
                      </Typography>
                    }
                    value={"add-test" satisfies TestsCardChoice}
                  />
                  <ConversationCardChoiceOption
                    alignTop={false}
                    data-testid="tests-card-not-wanted"
                    disabled={choices.submitting || !name}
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

/** Sends every choice at once. */
export function SubmitChoices({ choices }: { choices: TestsCardChoices }) {
  const summary = [
    ...(choices.toTest > 0 ? [`${choices.toTest} to test`] : []),
    ...(choices.notWanted > 0 ? [`${choices.notWanted} not wanted`] : []),
  ].join(", ");

  return (
    <Stack direction="row" spacing={1} alignItems="center">
      <Button
        size="small"
        variant="contained"
        disableElevation
        data-testid="tests-card-submit"
        disabled={choices.submitting || !summary}
        onClick={() => void choices.submit()}
        sx={{
          backgroundColor: "var(--card-main)",
          color: "var(--card-contrast)",
          "&:hover": {
            backgroundColor: "var(--card-main)",
            filter: "brightness(0.92)",
          },
        }}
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
