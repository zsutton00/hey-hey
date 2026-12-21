import { Alert, Box, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { useLeafTestRunContext } from "./LeafTestRunContext";
import { TestResultHistory } from "./TestResultHistory";

interface LeafTestRunsTabProps {
  organizationId: string;
  projectId: string;
  /** The Test's last-updated time, which runs record as its version. */
  currentVersion: string | Date | undefined;
}

/** A leaf Test's past results, from people and agent runs alike, newest first. */
export function LeafTestRunsTab({
  organizationId,
  projectId,
  currentVersion,
}: LeafTestRunsTabProps) {
  const { t } = useTranslation();
  const run = useLeafTestRunContext();
  if (!run) {
    return null;
  }

  const { history, result } = run;

  return (
    <Box sx={{ p: 3 }} data-testid="test-runs-tab">
      {result?.failureReason && (
        <Alert
          severity="error"
          sx={{ mb: 2 }}
          data-testid="test-latest-failure"
        >
          <Typography variant="body2" fontWeight={600}>
            {t("testPage.latestFailure")}
          </Typography>
          {result.failureReason}
        </Alert>
      )}
      {history.error && !history.olderFailed && (
        <Alert severity="error">{t("testRun.resultUnavailable")}</Alert>
      )}
      {history.isFetched && (!history.error || history.reports.length > 0) && (
        <TestResultHistory
          organizationId={organizationId}
          projectId={projectId}
          reports={history.reports}
          currentVersion={currentVersion}
          hasOlder={history.hasOlder}
          isLoadingOlder={history.isLoadingOlder}
          olderFailed={history.olderFailed}
          onLoadOlder={history.loadOlder}
        />
      )}
    </Box>
  );
}
