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
} from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import {
  ReviewReportCriterionResult,
  type ReviewReportAssessment,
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

/** The task's stated outcome first, then each acceptance criterion in order. */
export const ReviewAssessmentTable: React.FC<{
  assessment: ReviewReportAssessment;
}> = ({ assessment }) => {
  const { t } = useTranslation();
  const { taskOutcome, acceptanceCriteria } = assessment;
  const rows = [
    {
      ...taskOutcome,
      criterion: t("reviewReport.taskOutcome", {
        outcome: taskOutcome.criterion,
      }),
    },
    ...acceptanceCriteria,
  ];

  return (
    <TableContainer component={Paper} variant="outlined">
      <Table
        data-testid="review-assessment-table"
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
            <TableCell sx={{ width: "34%" }}>
              {t("reviewReport.column.criterion")}
            </TableCell>
            <TableCell sx={{ width: "1%", whiteSpace: "nowrap" }}>
              {t("reviewReport.column.result")}
            </TableCell>
            <TableCell>{t("reviewReport.column.evidence")}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row, index) => (
            <TableRow
              data-result={row.result}
              data-testid="review-assessment-row"
              key={index}
            >
              <TableCell>
                <ReviewProse text={row.criterion} />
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
