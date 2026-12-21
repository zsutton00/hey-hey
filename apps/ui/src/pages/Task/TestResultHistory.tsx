import {
  Alert,
  Button,
  Chip,
  Link,
  List,
  ListItem,
  Stack,
  Typography,
} from "@mui/material";
import type { ReportDto } from "@hey-hey/ui-common/api";
import { CheckedByPerson } from "@hey-hey/ui-common/components";
import { WebPathService } from "@hey-hey/ui-common/services";
import { buildTestHistory } from "@hey-hey/ui-common/utils";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";

const historyOutcomeLabel = {
  PASSED: "testRun.historyPassed",
  FAILED: "testRun.historyFailed",
  SETUP_NEEDED: "testRun.historySetupNeeded",
} as const;

interface TestResultHistoryProps {
  organizationId: string;
  projectId: string;
  /** The Test's Test reports loaded so far, as listed by the API. */
  reports: readonly ReportDto[];
  hasOlder: boolean;
  isLoadingOlder: boolean;
  olderFailed: boolean;
  onLoadOlder: () => void;
  /** The Test's last-updated time, which runs record as its version. */
  currentVersion: string | Date | undefined;
}

/** A Test's past runs, newest first, each linking to its Test report. */
export function TestResultHistory({
  organizationId,
  projectId,
  reports,
  currentVersion,
  hasOlder,
  isLoadingOlder,
  olderFailed,
  onLoadOlder,
}: TestResultHistoryProps) {
  const { t } = useTranslation();
  const history = buildTestHistory(reports, currentVersion);

  return (
    <Stack gap={0.5} data-testid="test-result-history">
      <Typography variant="subtitle2">{t("testRun.history")}</Typography>
      {!history.length && (
        <Typography variant="body2">{t("testRun.historyEmpty")}</Typography>
      )}
      {!!history.length && (
        <List disablePadding dense>
          {history.map((entry) => (
            <ListItem
              key={entry.reportId}
              disableGutters
              data-testid="test-result-history-entry"
              data-report-id={entry.reportId}
              data-outcome={entry.outcome}
              data-checked-by={entry.checkedByUserId ? "PERSON" : "AGENT"}
            >
              <Stack gap={0.25}>
                <Stack direction="row" gap={1} alignItems="center">
                  <Typography variant="body2" fontWeight={600}>
                    {t(historyOutcomeLabel[entry.outcome])}
                  </Typography>
                  <Typography variant="body2">
                    {new Date(entry.ranAt).toLocaleString()}
                  </Typography>
                  <Link
                    component={RouterLink}
                    to={WebPathService.report({
                      projectId,
                      reportId: entry.reportId,
                    })}
                    data-testid="test-result-history-report-link"
                  >
                    {t("testRun.openReport")}
                  </Link>
                </Stack>
                <Typography variant="body2" color="text.secondary">
                  {entry.checkedByUserId ? (
                    <CheckedByPerson
                      organizationId={organizationId}
                      userId={entry.checkedByUserId}
                      at={entry.ranAt}
                    />
                  ) : (
                    t("testRun.checkedByAgent")
                  )}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {entry.target
                    ? t("testRun.historyTarget", { target: entry.target })
                    : t("testRun.historyNoTarget")}
                </Typography>
                <Stack direction="row" gap={1} alignItems="center">
                  <Typography variant="body2" color="text.secondary">
                    {t("testRun.historyVersion", {
                      version: new Date(entry.testVersion).toLocaleString(),
                    })}
                  </Typography>
                  {entry.isOlderVersion && (
                    <Chip
                      size="small"
                      label={t("testRun.olderVersion")}
                      data-testid="test-result-history-older-version"
                    />
                  )}
                </Stack>
              </Stack>
            </ListItem>
          ))}
        </List>
      )}
      {olderFailed && (
        <Alert severity="error">{t("testRun.historyOlderUnavailable")}</Alert>
      )}
      {hasOlder && (
        <Button
          size="small"
          sx={{ alignSelf: "flex-start" }}
          disabled={isLoadingOlder}
          onClick={onLoadOlder}
          data-testid="test-result-history-load-older"
        >
          {t("testRun.historyLoadOlder")}
        </Button>
      )}
    </Stack>
  );
}
