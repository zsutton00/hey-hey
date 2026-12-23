import {
  Alert,
  AlertTitle,
  Button,
  Link,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { WebPathService } from "@hey-hey/ui-common/services";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import { useLeafTestRunContext } from "./LeafTestRunContext";
import { TestReviewButtons } from "@hey-hey/ui-common/components";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

/**
 * The top of a leaf Test's Test tab: what is behind and how to fix it, plus any
 * failure from those fixes while the run dialog is closed.
 */
export function LeafTestBanners({ projectId }: { projectId: string }) {
  const { startAgentSessions } = useProjectAccess();
  const { t } = useTranslation();
  const run = useLeafTestRunContext();
  if (!run) {
    return null;
  }

  const { freshness } = run;
  const needsReview = Boolean(freshness && freshness.changedItems.length > 0);
  const scriptBehind =
    freshness?.scriptState === "OLDER" || freshness?.scriptState === "UNKNOWN";

  return (
    <Stack gap={2} sx={{ mb: 3 }} data-testid="test-banners">
      {run.comparisonError && (
        <Alert severity="error">{run.comparisonError.message}</Alert>
      )}
      {run.error && !run.dialogOpen && (
        <Alert severity="error">{run.error}</Alert>
      )}
      {freshness && needsReview && (
        <Alert severity="warning" data-testid="test-review-banner">
          <AlertTitle>{t("testPage.reviewBanner")}</AlertTitle>
          <Stack gap={1}>
            <Typography variant="body2">
              {t("testPage.reviewBannerHint")}
            </Typography>
            {freshness.changedItems.map(({ label, item }) => (
              <Typography
                key={JSON.stringify(item)}
                variant="body2"
                fontWeight={600}
              >
                {t("testRun.changedItem", { label })}
              </Typography>
            ))}
            <TestReviewButtons run={run} comparison={freshness} />
          </Stack>
        </Alert>
      )}
      {run.updateSessionId && (
        <Link
          component={RouterLink}
          to={WebPathService.agentSession({
            projectId,
            agentSessionId: run.updateSessionId,
          })}
        >
          {t("testRun.openUpdate")}
        </Link>
      )}
      {freshness && scriptBehind && (
        <Alert severity="warning" data-testid="test-script-banner">
          <AlertTitle>{t("testPage.scriptBanner")}</AlertTitle>
          <Stack gap={1} alignItems="flex-start">
            <Typography variant="body2">
              {freshness.scriptState === "OLDER"
                ? t("testRun.scriptOlder", { version: freshness.scriptVersion })
                : t("testRun.scriptUnknown")}
            </Typography>
            {startAgentSessions &&
              run.machine.executionReadyMachines.length > 1 && (
                <TextField
                  select
                  size="small"
                  label={t("testRun.machine")}
                  value={run.machineId ?? ""}
                  onChange={(event) =>
                    run.machine.setSelectedMachineId(event.target.value)
                  }
                  disabled={run.launching}
                  sx={{ minWidth: 200 }}
                >
                  {run.machine.executionReadyMachines.map((item) => (
                    <MenuItem key={item.machineId} value={item.machineId}>
                      {item.name}
                    </MenuItem>
                  ))}
                </TextField>
              )}
            {startAgentSessions && (
              <Button
                size="small"
                variant="outlined"
                data-testid="test-script-banner-regenerate"
                disabled={!run.canRun || run.launching}
                onClick={() => run.handleRegenerate(freshness)}
              >
                {t("testPage.regenerate")}
              </Button>
            )}
          </Stack>
        </Alert>
      )}
    </Stack>
  );
}
