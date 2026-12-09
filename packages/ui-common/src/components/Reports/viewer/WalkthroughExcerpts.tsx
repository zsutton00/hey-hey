import { Box, Typography } from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import type { ChangeWalkthroughStep } from "../../../api";
import { SyntaxHighlightedCodeBlock } from "../../CodingPlan/SyntaxHighlightedCodeBlock";
import { WalkthroughSourceLink } from "./WalkthroughSourceLink";

/**
 * Ordered code excerpts. Each is one box: its explanation as a code comment,
 * the code, then its source link and notes as a footer.
 */
export const WalkthroughExcerpts: React.FC<{
  steps: readonly ChangeWalkthroughStep[];
  runId: string;
}> = ({ steps, runId }) => {
  const { t } = useTranslation();

  return steps.map(({ excerpt, explanation }, index) => (
    <Box
      component="figure"
      key={index}
      data-testid="walkthrough-step"
      sx={(theme) => ({
        m: 0,
        minWidth: 0,
        overflow: "hidden",
        borderRadius: 1,
        border: 1,
        borderColor: "divider",
        backgroundColor: theme.palette.background.default,
        "& pre": {
          backgroundColor: "transparent",
          borderRadius: 0,
        },
      })}
    >
      <Typography
        component="p"
        data-testid="walkthrough-code-comment"
        sx={{
          m: 0,
          px: 2,
          pt: 1.5,
          color: "text.secondary",
          fontFamily: "monospace",
          fontSize: "0.8rem",
          fontStyle: "italic",
          lineHeight: 1.45,
          overflowWrap: "anywhere",
          whiteSpace: "pre-wrap",
          "&::before": { content: '"// "' },
        }}
      >
        {explanation}
      </Typography>
      <SyntaxHighlightedCodeBlock
        code={excerpt.code}
        language={excerpt.language}
        testId="walkthrough-code"
      />
      <Box
        component="figcaption"
        data-testid="walkthrough-code-footer"
        sx={{
          minWidth: 0,
          px: 1,
          py: 0.5,
          borderTop: 1,
          borderColor: "divider",
        }}
      >
        <WalkthroughSourceLink excerpt={excerpt} runId={runId} />
        {excerpt.sourceVersion.kind === "GIT" && (
          <Typography
            variant="caption"
            sx={{ display: "block", px: 1, overflowWrap: "anywhere" }}
          >
            {t("changeWalkthrough.historicalRevision", {
              revision: excerpt.sourceVersion.revision,
            })}
          </Typography>
        )}
        {excerpt.verification.status === "UNRESOLVED" && (
          <Typography
            color="warning.main"
            variant="caption"
            sx={{ display: "block", px: 1 }}
          >
            {t("changeWalkthrough.unresolvedSource", {
              reason: excerpt.verification.reason,
            })}
          </Typography>
        )}
      </Box>
    </Box>
  ));
};
