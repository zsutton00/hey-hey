import FindInPageOutlinedIcon from "@mui/icons-material/FindInPageOutlined";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import { Box, Chip, Stack, Typography } from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import {
  ReviewReportCriterionResult,
  ReviewReportDisposition,
  ReviewReportRatingLevel,
  type ReviewReportAssessment,
  type ReviewReportDefectFinding,
  type ReviewReportFinding,
  type ReviewReportPayloadV1,
  type ReviewReportPayloadV2,
  type ReviewReportPayloadV3,
  type ReviewReportPayloadV4,
  type ReviewReportQuestion,
  type ReviewReportRating,
  type ReviewReportRequirementAssessment,
} from "../../../api";
import type { ConversationCardSeverity } from "../../../contexts/ThemeContext";
import {
  ConversationCard,
  ConversationCardSection,
} from "../../Conversation/Card";
import { ReportLabeledText, ReportPanel } from "./reportPrimitives";
import type { ReportRenderer } from "./rendererContract";
import { ReviewAssessmentTable } from "./ReviewAssessmentTable";
import { ReviewProse } from "./ReviewProse";

/** The fields of a finding that hold a rating. */
type RatingField<F> = {
  [K in keyof F]: F[K] extends ReviewReportRating ? K : never;
}[keyof F];

interface RatingDimension<F> {
  field: RatingField<F>;
  labelKey: string;
}

/** Ratings saved since V3: how far behavior departs, how often, what one occurrence costs. */
const DEFECT_RATING_DIMENSIONS: ReadonlyArray<
  RatingDimension<ReviewReportDefectFinding>
> = [
  {
    field: "behaviorMismatch",
    labelKey: "reviewReport.rating.behaviorMismatch",
  },
  { field: "frequency", labelKey: "reviewReport.rating.frequency" },
  { field: "productImpact", labelKey: "reviewReport.rating.productImpact" },
];

/** V2 ratings keep the labels, and so the meaning, they were saved with. */
const HISTORICAL_RATING_DIMENSIONS: ReadonlyArray<
  RatingDimension<ReviewReportFinding>
> = [
  { field: "correctness", labelKey: "reviewReport.rating.correctness" },
  { field: "reachability", labelKey: "reviewReport.rating.reachability" },
  { field: "productImpact", labelKey: "reviewReport.rating.impact" },
];

interface RatedFinding {
  title: string;
  evidence: string;
  recommendation: string;
}

const LEVEL_TONES: Record<ReviewReportRatingLevel, ConversationCardSeverity> = {
  [ReviewReportRatingLevel.Low]: "low",
  [ReviewReportRatingLevel.Medium]: "medium",
  [ReviewReportRatingLevel.High]: "high",
};

const LEVEL_LABEL_KEYS: Record<ReviewReportRatingLevel, string> = {
  [ReviewReportRatingLevel.Low]: "reviewReport.level.low",
  [ReviewReportRatingLevel.Medium]: "reviewReport.level.medium",
  [ReviewReportRatingLevel.High]: "reviewReport.level.high",
};

/** A finding with its three ratings side by side. Nothing combines them. */
const FindingCard = <F extends RatedFinding>({
  dimensions,
  finding,
  position,
}: {
  dimensions: ReadonlyArray<RatingDimension<F>>;
  finding: F;
  position: number;
}): React.ReactElement => {
  const { t } = useTranslation();
  const ratingOf = (field: RatingField<F>) =>
    finding[field] as ReviewReportRating;

  return (
    <ConversationCard
      data-testid="review-finding"
      headerDivider={false}
      icon={<FindInPageOutlinedIcon fontSize="small" />}
      kindLabel={t("reviewReport.findingNumber", { position })}
      lead={<ReviewProse text={finding.title} />}
      tone={{ role: "informational" }}
    >
      <Stack direction="row" flexWrap="wrap" gap={1}>
        {dimensions.map(({ field, labelKey }) => {
          const label = t(labelKey);
          const { level } = ratingOf(field);

          return (
            <Chip
              aria-label={`${label} · ${t(LEVEL_LABEL_KEYS[level])}`}
              data-testid="review-finding-rating"
              data-rating={String(field)}
              key={String(field)}
              label={label}
              role="img"
              size="small"
              sx={(theme) => {
                const tone =
                  theme.palette.conversationCard.severities[LEVEL_TONES[level]];
                return { backgroundColor: tone.main, color: tone.contrastText };
              }}
            />
          );
        })}
      </Stack>
      <Box
        component="dl"
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", sm: "max-content 1fr" },
          columnGap: 1.5,
          rowGap: 0.5,
          m: 0,
        }}
      >
        {dimensions.map(({ field, labelKey }) => (
          <React.Fragment key={String(field)}>
            <Box component="dt" sx={{ color: "text.secondary" }}>
              {t(labelKey)}
            </Box>
            <Box
              component="dd"
              data-rating={String(field)}
              sx={{ m: 0, minWidth: 0 }}
            >
              <ReviewProse text={ratingOf(field).reason} />
            </Box>
          </React.Fragment>
        ))}
      </Box>
      <ConversationCardSection label={t("reviewReport.evidence")}>
        <ReviewProse text={finding.evidence} />
      </ConversationCardSection>
      <ConversationCardSection label={t("reviewReport.correction")}>
        <ReviewProse text={finding.recommendation} />
      </ConversationCardSection>
    </ConversationCard>
  );
};

const QuestionCard: React.FC<{
  question: ReviewReportQuestion;
  position: number;
}> = ({ question, position }) => {
  const { t } = useTranslation();

  return (
    <ConversationCard
      chips={
        <Chip
          label={t("reviewReport.unrated")}
          size="small"
          variant="outlined"
          sx={{ borderStyle: "dashed" }}
        />
      }
      data-testid="review-question"
      headerDivider={false}
      icon={<HelpOutlineIcon fontSize="small" />}
      kindLabel={t("reviewReport.questionNumber", { position })}
      lead={<ReviewProse text={question.unknown} />}
      tone={{ role: "informational" }}
    >
      <ConversationCardSection label={t("reviewReport.consequence")}>
        <ReviewProse text={question.consequence} />
      </ConversationCardSection>
    </ConversationCard>
  );
};

/** A Review's criteria checks, independently rated findings and questions. */
const RatedReviewReport = <F extends RatedFinding>({
  assessment,
  dimensions,
  findings,
  questions,
  reportTestId,
}: {
  assessment: ReviewReportAssessment | ReviewReportRequirementAssessment;
  dimensions: ReadonlyArray<RatingDimension<F>>;
  findings: F[];
  questions: ReviewReportQuestion[];
  reportTestId: string;
}): React.ReactElement => {
  const { t } = useTranslation();
  const criteria = assessment.acceptanceCriteria;
  const metCount = criteria.filter(
    ({ result }) => result === ReviewReportCriterionResult.Met,
  ).length;

  const counts = [
    criteria.length > 0
      ? t("reviewReport.criteriaMet", {
          met: metCount,
          count: criteria.length,
        })
      : t("reviewReport.noCriteria"),
    t("reviewReport.findingCount", { count: findings.length }),
    t("reviewReport.questionCount", { count: questions.length }),
  ];

  return (
    <Stack
      data-testid={`${reportTestId}-review`}
      spacing={3}
      // Sizes the prose; the app's body text grows on wide screens.
      sx={{ minWidth: 0, fontSize: "0.875rem" }}
    >
      <Typography
        color="text.secondary"
        data-testid={`${reportTestId}-review-counts`}
        variant="body2"
      >
        {counts.join(" · ")}
      </Typography>
      <ReportPanel
        testId={`${reportTestId}-review-assessment`}
        title={t("reviewReport.assessment")}
      >
        <ReviewAssessmentTable assessment={assessment} />
      </ReportPanel>
      <ReportPanel
        emptyMessage={t("reviewReport.noFindings")}
        isEmpty={findings.length === 0}
        testId={`${reportTestId}-review-findings`}
        title={t("reviewReport.findings")}
      >
        <Stack spacing={1.5}>
          {findings.map((finding, index) => (
            <FindingCard
              dimensions={dimensions}
              finding={finding}
              key={index}
              position={index + 1}
            />
          ))}
        </Stack>
      </ReportPanel>
      <ReportPanel
        emptyMessage={t("reviewReport.noQuestions")}
        isEmpty={questions.length === 0}
        testId={`${reportTestId}-review-questions`}
        title={t("reviewReport.questions")}
      >
        <Stack spacing={1.5}>
          {questions.map((question, index) => (
            <QuestionCard
              key={index}
              position={index + 1}
              question={question}
            />
          ))}
        </Stack>
      </ReportPanel>
    </Stack>
  );
};

/** A Review rated by behavior mismatch, frequency and product impact (V3, V4). */
export const ReviewReport: ReportRenderer<
  ReviewReportPayloadV3 | ReviewReportPayloadV4
> = ({ payload, reportTestId }) => (
  <RatedReviewReport
    assessment={payload.assessment}
    dimensions={DEFECT_RATING_DIMENSIONS}
    findings={payload.findings}
    questions={payload.questions}
    reportTestId={reportTestId}
  />
);

/** A V2 Review, shown with the correctness, reachability and impact it was rated by. */
export const ReachabilityReviewReport: ReportRenderer<
  ReviewReportPayloadV2
> = ({ payload, reportTestId }) => (
  <RatedReviewReport
    assessment={payload.assessment}
    dimensions={HISTORICAL_RATING_DIMENSIONS}
    findings={payload.findings}
    questions={payload.questions}
    reportTestId={reportTestId}
  />
);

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
    {/* Reports saved before payloads were validated may hold only one of these. */}
    {payload.summary ? (
      <ReportLabeledText
        label="Summary"
        renderMentions
        testId={`${reportTestId}-review-summary`}
        value={payload.summary}
      />
    ) : null}
    {payload.disposition ? (
      <ReportLabeledText
        label="Verdict"
        testId={`${reportTestId}-review-verdict`}
        value={VERDICT_LABELS[payload.disposition] ?? payload.disposition}
      />
    ) : null}
  </Stack>
);
