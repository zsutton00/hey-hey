import { Chip, Stack } from "@mui/material";
import { WebPathService } from "@hey-hey/ui-common/services";
import { formatDistanceToNow } from "date-fns";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import { useLeafTestRunContext } from "./LeafTestRunContext";

/** A leaf Test's latest result and its script state, kept apart from status. */
export function LeafTestHeaderChips({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const run = useLeafTestRunContext();
  if (!run) {
    return null;
  }

  const { history, latest, result, freshness } = run;
  const scriptState = freshness?.scriptState;

  return (
    <Stack
      direction="row"
      gap={1}
      flexWrap="wrap"
      alignItems="center"
      data-testid="test-header-chips"
    >
      {result && latest ? (
        <Chip
          size="small"
          clickable
          component={RouterLink}
          to={WebPathService.report({ projectId, reportId: latest.id })}
          color={result.outcome === "PASSED" ? "success" : "error"}
          label={t(
            result.outcome === "PASSED"
              ? "testPage.latestPassed"
              : "testPage.latestFailed",
            {
              when: formatDistanceToNow(new Date(latest.createdAt), {
                addSuffix: true,
              }),
            },
          )}
          data-testid="test-latest-result"
          data-outcome={result.outcome}
        />
      ) : history.error ? (
        <Chip
          size="small"
          color="error"
          variant="outlined"
          label={t("testRun.resultUnavailable")}
          data-testid="test-latest-result"
          data-outcome="UNAVAILABLE"
        />
      ) : (
        <Chip
          size="small"
          label={
            history.isFetched
              ? t("testPage.neverRun")
              : t("testPage.latestLoading")
          }
          data-testid="test-latest-result"
          data-outcome={history.isFetched ? "NEVER_RUN" : "LOADING"}
        />
      )}
      {scriptState && (
        <Chip
          size="small"
          color={
            scriptState === "OLDER" || scriptState === "UNKNOWN"
              ? "warning"
              : "default"
          }
          label={
            scriptState === "NONE"
              ? t("testPage.scriptNone")
              : scriptState === "CURRENT"
                ? t("testPage.scriptCurrent")
                : t("testPage.scriptBehind")
          }
          data-testid="test-script-state"
          data-state={scriptState}
        />
      )}
    </Stack>
  );
}
