import FindInPageOutlinedIcon from "@mui/icons-material/FindInPageOutlined";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import { Alert, Box, Button, Chip, Stack, Typography } from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import {
  ReviewReportCriterionResult,
  ReviewReportDisposition,
  ReviewReportRatingLevel,
  type ReportDto,
  type ReviewReportAssessment,
  type ReviewReportPayloadV1,
  type ReviewReportPayloadV2,
  type ReviewReportPayloadV3,
  type ReviewReportPayloadV4,
  type ReviewReportPlacement,
  type ReviewReportQuestion,
  type ReviewReportRequirementAssessment,
} from "../../../api";
import type { ConversationCardSeverity } from "../../../contexts/ThemeContext";
import { StartCodingSessionIcon } from "../../../utils/icons/StartCodingSession";
import {
  ConversationCard,
  ConversationCardSection,
  DiscussCircleControl,
} from "../../Conversation/Card";
import {
  StartedSessions,
  type StartedSession,
} from "../../FollowOnSession/StartedSessions";
import {
  ReviewFindingLaunchOffer,
  type FindingOffer,
} from "../../ReviewFinding/ReviewFindingLaunchOffer";
import type { UnsavedFindingSession } from "../../ReviewFinding/reviewFindingSessions";
import { ReportLabeledText, ReportPanel } from "./reportPrimitives";
import type { ReportRenderer, ReportRendererProps } from "./rendererContract";
import { ReviewAssessmentTable } from "./ReviewAssessmentTable";
import {
  DEFECT_RATING_DIMENSIONS,
  formatReviewFinding,
  HISTORICAL_RATING_DIMENSIONS,
  LEVEL_LABEL_KEYS,
  ratingOf,
  type RatedFinding,
  type RatingDimension,
} from "./reviewFindingRatings";
import { ReviewProse } from "./ReviewProse";

const LEVEL_TONES: Record<ReviewReportRatingLevel, ConversationCardSeverity> = {
  [ReviewReportRatingLevel.Low]: "low",
  [ReviewReportRatingLevel.Medium]: "medium",
  [ReviewReportRatingLevel.High]: "high",
};

/** A finding with its three ratings side by side. Nothing combines them. */
const FindingCard = <F extends RatedFinding>({
  dimensions,
  finding,
  position,
  onStartSession,
  started,
  unsaved,
}: {
  dimensions: ReadonlyArray<RatingDimension<F>>;
  finding: F;
  position: number;
  /** Shows the start control after the correction; the host opens the window. */
  onStartSession?: () => void;
  /** Sessions already started from this finding, newest first. */
  started?: {
    organizationId: string;
    projectId: string;
    sessions: readonly StartedSession[];
  };
  /** Started sessions whose link to this finding could not be saved. */
  unsaved?: {
    sessions: readonly UnsavedFindingSession[];
    onRetry: (key: string) => void;
    onDismiss: (key: string) => void;
  };
}): React.ReactElement => {
  const { t } = useTranslation();
  const startedLabels = {
    started: t("reviewFinding.started"),
    open: t("reviewFinding.openSession"),
    startedTimes: (count: number) => t("reviewFinding.startedTimes", { count }),
    menu: t("reviewFinding.startedMenu"),
  };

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
          const { level } = ratingOf(finding, field);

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
              <ReviewProse text={ratingOf(finding, field).reason} />
            </Box>
          </React.Fragment>
        ))}
      </Box>
      <ConversationCardSection label={t("reviewReport.evidence")}>
        <ReviewProse text={finding.evidence} />
      </ConversationCardSection>
      <ConversationCardSection label={t("reviewReport.correction")}>
        <ReviewProse
          text={finding.recommendation}
          trailing={
            onStartSession ? (
              <DiscussCircleControl
                Icon={StartCodingSessionIcon}
                label={t("reviewFinding.start")}
                testId="review-finding-start-session"
                onDiscuss={onStartSession}
              />
            ) : null
          }
        />
        {started ? (
          <StartedSessions
            organizationId={started.organizationId}
            projectId={started.projectId}
            sessions={started.sessions}
            Icon={StartCodingSessionIcon}
            labels={startedLabels}
            testIds={{
              indicator: "review-finding-started",
              open: "review-finding-open-session",
              menu: "review-finding-sessions",
              item: "review-finding-started-session",
            }}
          />
        ) : null}
        {unsaved?.sessions.map(({ key, agentSessionId }) => (
          <Alert
            key={key}
            severity="error"
            data-testid="review-finding-session-record-error"
            data-agent-session-id={agentSessionId}
            sx={{ mt: 1 }}
            action={
              <Stack direction="row" spacing={1}>
                <Button
                  color="inherit"
                  size="small"
                  data-testid="review-finding-session-record-retry"
                  onClick={() => unsaved.onRetry(key)}
                >
                  {t("reviewFinding.recordRetry")}
                </Button>
                <Button
                  color="inherit"
                  size="small"
                  data-testid="review-finding-session-record-dismiss"
                  onClick={() => unsaved.onDismiss(key)}
                >
                  {t("reviewFinding.recordDismiss")}
                </Button>
              </Stack>
            }
          >
            {t("reviewFinding.recordFailed")}
          </Alert>
        ))}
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

const PLACEMENT_LINES = [
  { field: "goal", labelKey: "reviewReport.placement.goal" },
  { field: "plan", labelKey: "reviewReport.placement.plan" },
  { field: "feature", labelKey: "reviewReport.placement.feature" },
  { field: "connectsTo", labelKey: "reviewReport.placement.connectsTo" },
] as const satisfies ReadonlyArray<{
  field: keyof ReviewReportPlacement;
  labelKey: string;
}>;

/** Where the reviewed work sits, as saved; a line Review left out is not shown. */
const PlacementPanel: React.FC<{
  placement: ReviewReportPlacement;
  testId: string;
}> = ({ placement, testId }) => {
  const { t } = useTranslation();

  return (
    <Stack
      component="section"
      data-testid={testId}
      spacing={0.75}
      sx={{
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        backgroundColor: "background.paper",
        px: 2,
        py: 1.5,
      }}
    >
      <Typography component="h2" variant="subtitle2">
        {t("reviewReport.placement")}
      </Typography>
      <Box
        component="dl"
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", sm: "max-content 1fr" },
          columnGap: 1.5,
          rowGap: 0.75,
          m: 0,
        }}
      >
        {PLACEMENT_LINES.map(({ field, labelKey }) => {
          const text = placement[field];
          if (!text) {
            return null;
          }

          return (
            <React.Fragment key={field}>
              <Box
                component="dt"
                sx={{ color: "text.secondary", fontWeight: 600 }}
              >
                {t(labelKey)}
              </Box>
              <Box
                component="dd"
                data-placement={field}
                data-testid="review-placement-line"
                sx={{ m: 0, minWidth: 0 }}
              >
                <ReviewProse text={text} />
              </Box>
            </React.Fragment>
          );
        })}
      </Box>
    </Stack>
  );
};

/** A Review's criteria checks, independently rated findings and questions. */
const RatedReviewReport = <F extends RatedFinding>({
  assessment,
  dimensions,
  findings,
  placement,
  questions,
  report,
  reportTestId,
  offersSessions,
}: {
  assessment: ReviewReportAssessment | ReviewReportRequirementAssessment;
  /** Absent on reports saved before Review wrote it. */
  placement: ReviewReportPlacement | undefined;
  dimensions: ReadonlyArray<RatingDimension<F>>;
  findings: F[];
  questions: ReviewReportQuestion[];
  report: ReportDto;
  reportTestId: string;
  offersSessions: boolean;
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
      {placement ? (
        <PlacementPanel
          placement={placement}
          testId={`${reportTestId}-review-placement`}
        />
      ) : null}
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
        <ReviewFindingLaunchOffer
          offered={offersSessions && findings.length > 0}
          report={report}
        >
          {({ startSession, started }: FindingOffer) => (
            <Stack spacing={1.5}>
              {findings.map((finding, index) => (
                <FindingCard
                  dimensions={dimensions}
                  finding={finding}
                  key={index}
                  started={
                    started
                      ? {
                          organizationId: started.organizationId,
                          projectId: started.projectId,
                          sessions: started.sessionsFor(index + 1),
                        }
                      : undefined
                  }
                  unsaved={
                    started
                      ? {
                          sessions: started.unsavedFor(index + 1),
                          onRetry: started.retry,
                          onDismiss: started.dismiss,
                        }
                      : undefined
                  }
                  onStartSession={
                    startSession
                      ? () =>
                          startSession({
                            position: index + 1,
                            markdown: formatReviewFinding(
                              finding,
                              dimensions,
                              t,
                            ),
                          })
                      : undefined
                  }
                  position={index + 1}
                />
              ))}
            </Stack>
          )}
        </ReviewFindingLaunchOffer>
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

type RatedReviewProps<TPayload> = ReportRendererProps<TPayload> & {
  /** False for display-only output, such as a saved evaluation attempt. */
  offersSessions: boolean;
};

/** A Review rated by behavior mismatch, frequency and product impact (V3, V4). */
export const ReviewReport: React.FC<
  RatedReviewProps<ReviewReportPayloadV3 | ReviewReportPayloadV4>
> = ({ payload, report, reportTestId, offersSessions }) => (
  <RatedReviewReport
    assessment={payload.assessment}
    dimensions={DEFECT_RATING_DIMENSIONS}
    findings={payload.findings}
    offersSessions={offersSessions}
    placement={"placement" in payload ? payload.placement : undefined}
    questions={payload.questions}
    report={report}
    reportTestId={reportTestId}
  />
);

/** A V2 Review, shown with the correctness, reachability and impact it was rated by. */
export const ReachabilityReviewReport: React.FC<
  RatedReviewProps<ReviewReportPayloadV2>
> = ({ payload, report, reportTestId, offersSessions }) => (
  <RatedReviewReport
    assessment={payload.assessment}
    dimensions={HISTORICAL_RATING_DIMENSIONS}
    findings={payload.findings}
    offersSessions={offersSessions}
    placement={undefined}
    questions={payload.questions}
    report={report}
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
