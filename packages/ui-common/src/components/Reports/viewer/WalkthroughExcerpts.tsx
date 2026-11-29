import { Stack, Typography } from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import type { ChangeWalkthroughStep } from "../../../api";
import { SyntaxHighlightedCodeBlock } from "../../CodingPlan/SyntaxHighlightedCodeBlock";
import { ReportLabeledText } from "./reportPrimitives";
import { WalkthroughMarkdown } from "./WalkthroughMarkdown";
import { WalkthroughSourceLink } from "./WalkthroughSourceLink";

/** Ordered code excerpts, each with its source and then its explanation. */
export const WalkthroughExcerpts: React.FC<{
  steps: readonly ChangeWalkthroughStep[];
  runId: string;
}> = ({ steps, runId }) => {
  const { t } = useTranslation();

  return steps.map(({ excerpt, explanation }, index) => (
    <Stack key={index} spacing={0.5} data-testid="walkthrough-step">
      <SyntaxHighlightedCodeBlock
        code={excerpt.code}
        language={excerpt.language}
        testId="walkthrough-code"
      />
      <WalkthroughSourceLink excerpt={excerpt} runId={runId} />
      {excerpt.sourceVersion.kind === "GIT" && (
        <Typography variant="caption" sx={{ overflowWrap: "anywhere" }}>
          {t("changeWalkthrough.historicalRevision", {
            revision: excerpt.sourceVersion.revision,
          })}
        </Typography>
      )}
      {excerpt.verification.status === "UNRESOLVED" && (
        <Typography color="warning.main" variant="caption">
          {t("changeWalkthrough.unresolvedSource", {
            reason: excerpt.verification.reason,
          })}
        </Typography>
      )}
      <ReportLabeledText
        label={t("changeWalkthrough.explanation")}
        value={<WalkthroughMarkdown text={explanation} />}
      />
    </Stack>
  ));
};
