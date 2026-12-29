import { Alert, Button, Stack, Typography } from "@mui/material";
import {
  CatalogLoadingAlert,
  RuntimeModelSelector,
} from "../AgentSession/RuntimeModelSelector";
import { useTranslation } from "react-i18next";
import type { LeafTestRunState } from "./useLeafTestRun";

const TEST_ID_PREFIX = "test-run-runtime";

/**
 * The "Runs with" group of the run dialog: provider, model, effort and Fast
 * mode chosen together, starting on the machine's default and limited to what
 * Test runs allow.
 */
export function TestRunRuntimeChoice({ run }: { run: LeafTestRunState }) {
  const { t } = useTranslation();
  const { limitsLoading, limitsUnreadable, onRetryLimits, ...picker } =
    run.runtimeChoice;

  return (
    <Stack
      component="section"
      gap={1}
      aria-label={t("testRun.runsWith")}
      data-testid="test-run-runtime"
    >
      <Typography variant="subtitle2">{t("testRun.runsWith")}</Typography>
      {limitsUnreadable ? (
        <Alert
          severity="error"
          data-testid={`${TEST_ID_PREFIX}-limits-error`}
          action={
            <Button color="inherit" size="small" onClick={onRetryLimits}>
              {t("testRun.limitsRetry")}
            </Button>
          }
        >
          {t("testRun.limitsUnavailable")}
        </Alert>
      ) : limitsLoading ? (
        <CatalogLoadingAlert testIdPrefix={TEST_ID_PREFIX} />
      ) : (
        <RuntimeModelSelector
          {...picker}
          testIdPrefix={TEST_ID_PREFIX}
          disabled={run.launching}
        />
      )}
      <Typography variant="caption" color="text.secondary">
        {t("testRun.runsWithNote")}
      </Typography>
    </Stack>
  );
}
