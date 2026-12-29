import { Box, Chip } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import React from "react";
import type { AgentUncertaintySystemMessageData } from "../../api";
import { ConversationCard, DiscussCircleControl } from "../Conversation/Card";
import { OpenSessionControl } from "../Conversation/Card/OpenSessionControl";
import { renderInlineMentions } from "../SmarterTextAreaCard/renderInlineMentions";
import { NEEDS_YOUR_ANSWER_LABEL } from "./QuestionFrame";

export const UNCERTAINTY_CATEGORY_LABELS: Record<
  AgentUncertaintySystemMessageData["category"],
  string
> = {
  lack_of_evidence: "Lack of evidence",
  conflict: "Conflict",
  ambiguity: "Ambiguity",
  not_implemented: "Not implemented",
  question: "Question",
  feature_sync: "Feature Sync",
};

// Sizes are px strings: in MUI `sx`, a bare `1` means 100%, which would make
// this label as large as the conversation and give the page a second scroller.
const visuallyHidden = {
  border: 0,
  clip: "rect(0 0 0 0)",
  height: "1px",
  width: "1px",
  margin: "-1px",
  overflow: "hidden",
  padding: 0,
  position: "absolute",
  whiteSpace: "nowrap",
} as const;

type Severity = AgentUncertaintySystemMessageData["severity"];

/** Card-standard severity colors: orange high, amber medium, grey low. */
const severityChipSx = (severity: Severity) => (theme: Theme) => {
  const tone = theme.palette.conversationCard.severities[severity];

  return { backgroundColor: tone.main, color: tone.contrastText };
};

export interface SeverityChipProps {
  severity: Severity;
}

export const SeverityChip: React.FC<SeverityChipProps> = ({ severity }) => (
  <Chip label={severity} size="small" sx={severityChipSx(severity)} />
);

const HeaderBadge: React.FC<{
  symbol: "?" | "!";
  /** Colors the badge by severity; without it the badge takes the card color. */
  severity?: Severity;
}> = ({ symbol, severity }) => (
  <Box
    {...(severity
      ? { role: "img", "aria-label": `${severity} severity` }
      : { "aria-hidden": true })}
    sx={(theme) => {
      const tone = severity
        ? theme.palette.conversationCard.severities[severity]
        : null;
      // A light glyph would wash out on grey, so grey takes the card surface.
      const glyph =
        severity === "low"
          ? theme.palette.background.paper
          : tone?.contrastText;

      return {
        width: 20,
        height: 20,
        borderRadius: "50%",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 13,
        fontWeight: 700,
        backgroundColor: tone?.main ?? "var(--card-main)",
        color: glyph ?? "var(--card-contrast)",
      };
    }}
  >
    {symbol}
  </Box>
);

export interface UncertaintyItemProps {
  severity: Severity;
  category: AgentUncertaintySystemMessageData["category"];
  statement: string;
  testId: string;
  /** Reports omit the "Needs your answer" band; conversations show it. */
  showAnswerBand?: boolean;
  /** Shows a Discuss control on non-question cards; the host opens the conversation. */
  onDiscuss?: () => void;
  /** Set once a session has started; replaces the Discuss control. */
  openSessionPath?: string;
  children?: React.ReactNode;
}

export const UncertaintyItem: React.FC<UncertaintyItemProps> = ({
  severity,
  category,
  statement,
  testId,
  showAnswerBand = true,
  onDiscuss,
  openSessionPath,
  children,
}) => {
  if (category === "question") {
    return (
      <ConversationCard
        data-testid={testId}
        tone={{ role: "needsAnswer" }}
        icon={<HeaderBadge symbol="?" />}
        kindLabel={showAnswerBand ? NEEDS_YOUR_ANSWER_LABEL : "Question"}
        chips={
          <>
            <SeverityChip severity={severity} />
            {showAnswerBand ? (
              <Chip
                label={UNCERTAINTY_CATEGORY_LABELS.question}
                size="small"
                variant="outlined"
              />
            ) : null}
          </>
        }
        lead={renderInlineMentions(statement)}
      >
        {children}
      </ConversationCard>
    );
  }

  const isFeatureSync = category === "feature_sync";

  return (
    <ConversationCard
      data-testid={testId}
      tone={{ role: isFeatureSync ? "projectSync" : "uncertainty" }}
      icon={
        isFeatureSync ? (
          <HeaderBadge symbol="!" />
        ) : (
          <HeaderBadge symbol="?" severity={severity} />
        )
      }
      kindLabel={UNCERTAINTY_CATEGORY_LABELS[category]}
      chips={
        isFeatureSync ? (
          <Box component="span" sx={visuallyHidden}>
            {`${severity} severity`}
          </Box>
        ) : null
      }
      lead={
        <>
          {renderInlineMentions(statement)}
          {openSessionPath ? (
            <OpenSessionControl
              testId="uncertainty-open-session"
              to={openSessionPath}
            />
          ) : onDiscuss ? (
            <DiscussCircleControl
              label="Discuss this"
              testId="uncertainty-discuss-control"
              onDiscuss={onDiscuss}
            />
          ) : null}
        </>
      }
    >
      {children}
    </ConversationCard>
  );
};
