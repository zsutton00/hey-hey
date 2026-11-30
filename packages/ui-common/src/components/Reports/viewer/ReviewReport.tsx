import { Stack } from "@mui/material";
import {
  ReviewReportDisposition,
  type ReviewReportPayloadV1,
} from "../../../api";
import { ReportLabeledText } from "./reportPrimitives";
import type { ReportRenderer } from "./rendererContract";

const VERDICT_LABELS: Record<ReviewReportDisposition, string> = {
  [ReviewReportDisposition.Clean]: "Clean",
  [ReviewReportDisposition.FixRequired]: "Fix required",
  [ReviewReportDisposition.UserJudgment]: "Needs your judgment",
};

/** A historical Review report: the summary and overall verdict it was saved with. */
export const HistoricalReviewReport: ReportRenderer<ReviewReportPayloadV1> = ({
  payload,
  reportTestId,
}) => (
  <Stack data-testid={`${reportTestId}-review`} spacing={1.5}>
    <ReportLabeledText
      label="Summary"
      renderMentions
      testId={`${reportTestId}-review-summary`}
      value={payload.summary}
    />
    {/* Reports saved before payloads were validated may hold no verdict. */}
    {payload.disposition ? (
      <ReportLabeledText
        label="Verdict"
        testId={`${reportTestId}-review-verdict`}
        value={VERDICT_LABELS[payload.disposition] ?? payload.disposition}
      />
    ) : null}
  </Stack>
);
