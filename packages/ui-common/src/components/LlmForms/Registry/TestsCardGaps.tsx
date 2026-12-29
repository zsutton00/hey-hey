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
import { DECISION_LABEL, type TestsCardView } from "./testsCardModel";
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
  "not-now": "Not now. It will be offered again when later work delivers it.",
  "waiting-approval": "Don't offer again is waiting for approval.",
  "not-wanted": "It won't be offered again.",
};

/** What a listed item is, as far as it could be read. */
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

/** One line for a Test this session proposed. The proposal itself shows what the Test says. */
function ProposedTestLine({
  view,
  mentionConfig,
}: {
  view: TestsCardView;
  mentionConfig: MarkdownRendererMentionConfig;
}) {
  if (view.state === "unavailable") {
    return (
      <Alert severity="warning" data-testid="tests-card-proposed-unavailable">
        Its proposed Test could not be loaded: {view.reason}
      </Alert>
    );
  }

  if (view.state === "loading") {
    return (
      <Typography variant="body2" color="text.secondary">
        Loading its proposed Test…
      </Typography>
    );
  }

  return (
    <Stack
      direction="row"
      spacing={1}
      alignItems="center"
      useFlexGap
      data-testid="tests-card-proposed-test"
      data-decision={view.decision}
      sx={{ flexWrap: "wrap", fontSize: "0.875rem" }}
    >
      <Box sx={{ minWidth: 0, maxWidth: "100%" }}>
        <MarkdownRenderer mentionConfig={mentionConfig}>
          {`@[proposal:${view.entry.proposalId}|${view.name}]`}
        </MarkdownRenderer>
      </Box>
      <Typography variant="caption" color="text.secondary">
        {DECISION_LABEL[view.decision]}
      </Typography>
    </Stack>
  );
}

interface ListedItemProps {
  featureId: string;
  featureName: string | undefined;
  item: GapItem;
  /** The Tests this session proposed for the item. */
  proposedTests: readonly TestsCardView[];
  organizationId: string;
  projectId: string;
  mentionConfig: MarkdownRendererMentionConfig;
}

/** A listed item: its Feature, what it is, and the Tests this session proposed for it. */
export function ListedItem({
  featureId,
  featureName,
  item,
  proposedTests,
  organizationId,
  projectId,
  mentionConfig,
}: ListedItemProps) {
  return (
    <>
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
      {proposedTests.map((view) => (
        <ProposedTestLine
          key={view.entry.proposalId}
          view={view}
          mentionConfig={mentionConfig}
        />
      ))}
    </>
  );
}

/** One untested item, and the choice of what to do about it. */
export function GapRow({
  gapKey,
  reason,
  plan,
  choices,
  ...listed
}: ListedItemProps & {
  gapKey: string;
  reason: string | undefined;
  plan: string | undefined;
  choices: TestsCardChoices;
}) {
  const { item, mentionConfig } = listed;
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
      <ListedItem {...listed} />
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
                    data-testid="tests-card-not-now"
                    disabled={choices.submitting || !name}
                    label={<Typography variant="body2">Not now</Typography>}
                    value={"not-now" satisfies TestsCardChoice}
                  />
                  <ConversationCardChoiceOption
                    alignTop={false}
                    data-testid="tests-card-not-wanted"
                    disabled={choices.submitting || !name}
                    label={
                      <Typography variant="body2">
                        Don&apos;t offer again
                      </Typography>
                    }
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

/** One guidance box, sent with whatever the person chose. */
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
    ...(choices.notNow > 0 ? [`${choices.notNow} not now`] : []),
    ...(choices.notWanted > 0
      ? [`${choices.notWanted} won't be offered again`]
      : []),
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
