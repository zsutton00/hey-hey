import {
  alpha,
  Chip,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import {
  ReviewReportCriterionResult,
  type ReviewReportAssessment,
  type ReviewReportRequirementAssessment,
} from "../../../api";
import { ReviewProse } from "./ReviewProse";

interface ResultPresentation {
  labelKey: string;
  /** Palette color behind the label. Unset stays neutral. Never red. */
  tint?: "success" | "warning";
}

const RESULT_PRESENTATION: Record<
  ReviewReportCriterionResult,
  ResultPresentation
> = {
  [ReviewReportCriterionResult.Met]: {
    labelKey: "reviewReport.result.met",
    tint: "success",
  },
  [ReviewReportCriterionResult.NotMet]: {
    labelKey: "reviewReport.result.notMet",
    tint: "warning",
  },
  [ReviewReportCriterionResult.NoEvidence]: {
    labelKey: "reviewReport.result.noEvidence",
  },
};

/** The label keeps the text color so it stays readable in both themes. */
const ResultChip: React.FC<{ result: ReviewReportCriterionResult }> = ({
  result,
}) => {
  const { t } = useTranslation();
  const { labelKey, tint } = RESULT_PRESENTATION[result];

  return (
    <Chip
      label={t(labelKey)}
      size="small"
      variant="outlined"
      sx={
        tint
          ? (theme) => ({
              fontWeight: 600,
              backgroundColor: alpha(theme.palette[tint].main, 0.16),
              borderColor: theme.palette[tint].main,
            })
          : { fontWeight: 600 }
      }
    />
  );
};

interface CheckRow {
  subject: string;
  result: ReviewReportCriterionResult;
  evidence: string;
}

/** One row per checked subject, with its result and evidence. */
const CheckTable: React.FC<{
  subjectLabel: string;
  rows: CheckRow[];
  testId: string;
  rowTestId: string;
}> = ({ subjectLabel, rows, testId, rowTestId }) => {
  const { t } = useTranslation();

  return (
    <TableContainer component={Paper} variant="outlined">
      <Table
        data-testid={testId}
        size="small"
        sx={{
          "& th, & td": {
            fontFamily: "inherit",
            fontSize: "0.875rem",
            verticalAlign: "top",
            px: 1.5,
          },
          "& th": { color: "text.secondary", fontWeight: 600 },
          "& tbody tr:last-of-type td": { borderBottom: 0 },
        }}
      >
        <TableHead>
          <TableRow>
            <TableCell sx={{ width: "34%" }}>{subjectLabel}</TableCell>
            {/* Fits the longest result, so the tables' columns line up. */}
            <TableCell sx={{ width: "8.5rem", whiteSpace: "nowrap" }}>
              {t("reviewReport.column.result")}
            </TableCell>
            <TableCell>{t("reviewReport.column.evidence")}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row, index) => (
            <TableRow
              data-result={row.result}
              data-testid={rowTestId}
              key={index}
            >
              <TableCell>
                <ReviewProse text={row.subject} />
              </TableCell>
              <TableCell sx={{ whiteSpace: "nowrap" }}>
                <ResultChip result={row.result} />
              </TableCell>
              <TableCell>
                <ReviewProse text={row.evidence} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
};

/**
 * The task's stated outcome first, then each acceptance criterion in order,
 * then each Feature requirement that names the task as a fulfiller. Earlier
 * reports saved no requirement checks.
 */
export const ReviewAssessmentTable: React.FC<{
  assessment: ReviewReportAssessment | ReviewReportRequirementAssessment;
}> = ({ assessment }) => {
  const { t } = useTranslation();
  const { taskOutcome, acceptanceCriteria } = assessment;
  const criterionRows = [
    {
      ...taskOutcome,
      criterion: t("reviewReport.taskOutcome", {
        outcome: taskOutcome.criterion,
      }),
    },
    ...acceptanceCriteria,
  ].map(({ criterion, result, evidence }) => ({
    subject: criterion,
    result,
    evidence,
  }));
  const featureRequirements =
    "featureRequirements" in assessment ? assessment.featureRequirements : [];
  const requirementRows = featureRequirements.map(
    ({ featureName, requirement, result, evidence }) => ({
      subject: t("reviewReport.featureRequirement", {
        feature: featureName,
        requirement,
      }),
      result,
      evidence,
    }),
  );

  return (
    <>
      <CheckTable
        rowTestId="review-assessment-row"
        rows={criterionRows}
        subjectLabel={t("reviewReport.column.criterion")}
        testId="review-assessment-table"
      />
      {requirementRows.length > 0 ? (
        <>
          <Typography component="h3" sx={{ pt: 1 }} variant="subtitle2">
            {t("reviewReport.featureRequirements")}
          </Typography>
          <CheckTable
            rowTestId="review-requirement-row"
            rows={requirementRows}
            subjectLabel={t("reviewReport.column.requirement")}
            testId="review-requirements-table"
          />
        </>
      ) : null}
    </>
  );
};
