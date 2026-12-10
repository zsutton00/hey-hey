import { Chip, Link, Typography } from "@mui/material";
import { formatDistanceToNow } from "date-fns";
import upperFirst from "lodash/upperFirst.js";
import { useEffect } from "react";
import {
  ReportRelatedEntityType,
  type ReportDto,
  type WorkItemTypeMonitorKindDisplay,
  type WorkItemTypeMonitorResultReport,
} from "../../api";
import { usePathService } from "../../contexts/PathServiceContext";
import { useReports } from "../../data/hooks/useReports";

/** The `outcome` a result report states, for report types that carry one. */
const hasOutcome = (
  payload: ReportDto["payload"],
): payload is ReportDto["payload"] & { outcome: string } =>
  "outcome" in payload && typeof payload.outcome === "string";

/**
 * An item's latest result before a run, read from the kind's result report and
 * kept apart from the item's lifecycle status.
 */
export function TaskMonitorLatestResult({
  organizationId,
  projectId,
  itemId,
  display,
}: {
  organizationId: string;
  projectId: string;
  itemId: string;
  display: WorkItemTypeMonitorKindDisplay;
}) {
  const reportType = display.resultReport?.reportType;
  const { reports, error, isFetched } = useReports(organizationId, {
    projectId,
    entityType: ReportRelatedEntityType.Task,
    entityId: itemId,
    reportType,
    limit: 1,
    enabled: reportType !== undefined,
    refetchOnMount: true,
  });
  const latest = reports[0];
  const outcome =
    latest && hasOutcome(latest.payload) ? latest.payload.outcome : null;
  const verdict = display.verdicts.find(
    (declared) => outcome !== null && declared.reportOutcome === outcome,
  );
  const unrecognised = latest !== undefined && verdict === undefined;
  useEffect(() => {
    if (unrecognised) {
      console.warn("Monitor result report has an undeclared outcome", {
        reportId: latest.id,
        reportType,
        outcome,
      });
    }
  }, [latest, outcome, reportType, unrecognised]);

  if (reportType === undefined) {
    return null;
  }

  const label = error
    ? "Result unavailable"
    : !isFetched
      ? "Loading result…"
      : !latest
        ? "Never run"
        : verdict
          ? `${upperFirst(verdict.label)} · ${formatDistanceToNow(new Date(latest.createdAt), { addSuffix: true })}`
          : "Result not recognised";

  return (
    <Chip
      size="small"
      variant="outlined"
      data-testid="task-monitor-latest-result"
      label={label}
      color={
        verdict?.meaning === "SUCCESS"
          ? "success"
          : verdict?.meaning === "FAILURE"
            ? "error"
            : "default"
      }
    />
  );
}

/** The link to the detailed result a node's session recorded. */
export function TaskMonitorNodeReport({
  organizationId,
  projectId,
  agentSessionId,
  report,
}: {
  organizationId: string;
  projectId: string;
  agentSessionId: string | null;
  report: WorkItemTypeMonitorResultReport;
}) {
  const paths = usePathService();
  const { reports, error, isLoading } = useReports(organizationId, {
    projectId,
    entityType: ReportRelatedEntityType.AgentSession,
    entityId: agentSessionId ?? undefined,
    reportType: report.reportType,
    limit: 1,
    enabled: agentSessionId !== null,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
  });
  const recorded = agentSessionId ? reports[0] : undefined;
  if (recorded) {
    return (
      <Link
        variant="body2"
        href={paths.report({ projectId, reportId: recorded.id })}
        data-testid="task-monitor-node-report"
        sx={{ alignSelf: "flex-start" }}
      >
        {report.label}
      </Link>
    );
  }

  return (
    <Typography
      variant="body2"
      color="text.secondary"
      data-testid="task-monitor-node-report-missing"
    >
      {error
        ? `The ${report.label} could not be loaded.`
        : agentSessionId && isLoading
          ? `Loading ${report.label}…`
          : `No ${report.label}`}
    </Typography>
  );
}
