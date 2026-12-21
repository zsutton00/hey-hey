import PersonOutlineIcon from "@mui/icons-material/PersonOutline";
import { Chip } from "@mui/material";
import { ReportRelatedEntityType, ReportType } from "@hey-hey/ui-common/api";
import { useReports } from "@hey-hey/ui-common/data";
import {
  latestTestOutcomeLabel,
  readTestReport,
  testOutcomeColor,
} from "@hey-hey/ui-common/utils";
import { formatDistanceToNow } from "date-fns";
import { useTranslation } from "react-i18next";

/** A suite row's leaf Test: its latest result, or that it has never run. */
export function LeafResultChip({
  organizationId,
  projectId,
  testId,
}: {
  organizationId: string;
  projectId: string;
  testId: string;
}) {
  const { t } = useTranslation();
  const latest = useReports(organizationId, {
    projectId,
    entityType: ReportRelatedEntityType.Task,
    entityId: testId,
    reportType: ReportType.TestReport,
    limit: 1,
  });
  const report = latest.reports[0];
  const payload = report ? readTestReport(report) : null;

  if (latest.error) {
    return (
      <Chip
        size="small"
        variant="outlined"
        color="error"
        label={t("testRun.resultUnavailable")}
        data-testid="test-row-result"
        data-outcome="UNAVAILABLE"
      />
    );
  }

  if (!latest.isFetched) {
    return (
      <Chip
        size="small"
        label={t("testPage.latestLoading")}
        data-testid="test-row-result"
        data-outcome="LOADING"
      />
    );
  }

  if (!payload || !report) {
    return (
      <Chip
        size="small"
        label={t("testPage.neverRun")}
        data-testid="test-row-result"
        data-outcome="NEVER_RUN"
      />
    );
  }

  return (
    <Chip
      size="small"
      color={testOutcomeColor[payload.outcome]}
      label={t(latestTestOutcomeLabel[payload.outcome], {
        when: formatDistanceToNow(new Date(report.createdAt), {
          addSuffix: true,
        }),
      })}
      icon={payload.checkedBy ? <PersonOutlineIcon /> : undefined}
      title={payload.checkedBy ? t("testRun.checkedByAPerson") : undefined}
      data-testid="test-row-result"
      data-outcome={payload.outcome}
      data-checked-by={payload.checkedBy ? "PERSON" : "AGENT"}
    />
  );
}
