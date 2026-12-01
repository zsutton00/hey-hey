import React from "react";
import { Box } from "@mui/material";
import { alpha, lighten, type Theme } from "@mui/material/styles";
import { diffWordsWithSpaceInlineAware } from "../../utils/inlineTokenDiff";
import { renderInlineMentions } from "../SmarterTextAreaCard/renderInlineMentions";

const getHighlightColors = (theme: Theme, onSolid: boolean) => {
  const { success, common, mode } = theme.palette;

  // Solid Architecture blocks are dark in both themes, so a pale highlight
  // with dark text stands out on every role color.
  if (onSolid) {
    return {
      color: success.dark,
      backgroundColor: lighten(success.light, 0.35),
    };
  }
  if (mode === "dark") {
    return {
      color: common.white,
      backgroundColor: alpha(success.main, 0.45),
    };
  }

  return { color: success.dark, backgroundColor: alpha(success.main, 0.2) };
};

const getHighlightSx = (onSolid: boolean) => (theme: Theme) => ({
  ...getHighlightColors(theme, onSolid),
  borderRadius: "2px",
  px: "1px",
  boxDecorationBreak: "clone",
  WebkitBoxDecorationBreak: "clone",
});

interface DiagramElementChangedSummaryProps {
  /** The card summary the update replaces. */
  replacedSummary: string;
  /** The card summary the update proposes. */
  summary: string;
  disableLinks: boolean;
  onSolid: boolean;
}

/**
 * A card summary with the words an update adds or rewords highlighted. Removed
 * words are not drawn; the proposal's change list shows them.
 */
export function DiagramElementChangedSummary({
  replacedSummary,
  summary,
  disableLinks,
  onSolid,
}: DiagramElementChangedSummaryProps) {
  const proposedRuns = diffWordsWithSpaceInlineAware(
    replacedSummary,
    summary,
  ).filter((change) => !change.removed);

  return proposedRuns.map((run, index) => {
    const content = renderInlineMentions(run.value, "minimal", {
      disableLinks,
    });

    if (!run.added || !run.value.trim()) {
      return <React.Fragment key={index}>{content}</React.Fragment>;
    }

    return (
      <Box
        key={index}
        component="mark"
        data-testid="diagram-element-changed-text"
        sx={getHighlightSx(onSolid)}
      >
        {content}
      </Box>
    );
  });
}
