import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { CatalogUnavailableAlert } from "@hey-hey/ui-common/components";
import { WebPathService } from "@hey-hey/ui-common/services";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import type { LeafTestRunState } from "./useLeafTestRun";
import { TestReviewButtons } from "./TestReviewButtons";

interface TestRunDialogProps {
  projectId: string;
  taskName: string;
  run: LeafTestRunState;
}

/**
 * Runs a leaf Test on its own with optional guidance. When the Test or its
 * script is behind, the check before running takes over the dialog first.
 */
export function TestRunDialog({
  projectId,
  taskName,
  run,
}: TestRunDialogProps) {
  const { t } = useTranslation();
  const { behind, launching } = run;
  const scriptBehind =
    behind?.scriptState === "OLDER" || behind?.scriptState === "UNKNOWN";

  return (
    <Dialog
      data-testid="test-run-dialog"
      open={run.dialogOpen}
      onClose={run.closeDialog}
      maxWidth="sm"
      fullWidth
    >
      <DialogTitle>
        {behind
          ? t("testPage.checkBeforeRunTitle", { name: taskName })
          : t("testPage.runDialogTitle", { name: taskName })}
      </DialogTitle>
      {behind ? (
        <DialogContent data-testid="test-run-freshness-check">
          <Stack gap={1}>
            {behind.changedItems.map(({ label, item }) => (
              <Typography key={JSON.stringify(item)}>
                {t("testRun.changedItem", { label })}
              </Typography>
            ))}
            {behind.scriptState === "OLDER" && (
              <Typography>
                {t("testRun.scriptOlder", { version: behind.scriptVersion })}
              </Typography>
            )}
            {behind.scriptState === "UNKNOWN" && (
              <Typography>{t("testRun.scriptUnknown")}</Typography>
            )}
            <TestReviewButtons run={run} comparison={behind} />
            {run.error && <Alert severity="error">{run.error}</Alert>}
          </Stack>
        </DialogContent>
      ) : (
        <DialogContent>
          <Stack gap={1.5} sx={{ pt: 1 }}>
            {run.machine.executionReadyMachines.length > 1 && (
              <TextField
                select
                size="small"
                label={t("testRun.machine")}
                value={run.machineId ?? ""}
                onChange={(event) =>
                  run.machine.setSelectedMachineId(event.target.value)
                }
                data-testid="test-run-machine"
                disabled={launching}
              >
                {run.machine.executionReadyMachines.map((item) => (
                  <MenuItem key={item.machineId} value={item.machineId}>
                    {item.name}
                  </MenuItem>
                ))}
              </TextField>
            )}
            {run.catalog.status === "error" ? (
              <CatalogUnavailableAlert
                testIdPrefix="test-run"
                error={run.catalog.error}
              />
            ) : (
              run.unavailableReason && (
                <Typography variant="body2">{run.unavailableReason}</Typography>
              )
            )}
            <TextField
              multiline
              minRows={2}
              size="small"
              label={t("testRun.guidance")}
              value={run.guidance}
              onChange={(event) => run.setGuidance(event.target.value)}
              disabled={launching}
              data-testid="test-run-guidance"
            />
            {run.error && <Alert severity="error">{run.error}</Alert>}
            {run.endedWithoutReport && (
              <Alert
                severity="info"
                data-testid="test-run-ended-without-report"
              >
                {t("testRun.endedWithoutReport")}
              </Alert>
            )}
            {run.reportCheckFailed && (
              <Alert severity="error">
                {t("testRun.reportCheckUnavailable")}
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
            {run.sessionId && (
              <Link
                component={RouterLink}
                data-testid="test-run-session-link"
                to={WebPathService.agentSession({
                  projectId,
                  agentSessionId: run.sessionId,
                })}
              >
                {t("testRun.openSession")}
              </Link>
            )}
          </Stack>
        </DialogContent>
      )}
      <DialogActions>
        {behind ? (
          <>
            <Button disabled={launching} onClick={run.closeDialog}>
              {t("testRun.reviewFirst")}
            </Button>
            {scriptBehind && (
              <Button
                disabled={launching}
                data-testid="test-run-regenerate"
                onClick={() => void run.handleRun("regenerate")}
              >
                {t("testRun.regenerateAndRun")}
              </Button>
            )}
            <Button
              variant="contained"
              data-testid="test-run-anyway"
              disabled={
                launching ||
                (behind.scriptState === "UNKNOWN" && !behind.scriptCommit)
              }
              onClick={() => void run.handleRun("run")}
            >
              {t("testRun.runAnyway")}
            </Button>
          </>
        ) : (
          <>
            <Button disabled={launching} onClick={run.closeDialog}>
              {run.sessionId ? t("testPage.close") : t("testPage.cancel")}
            </Button>
            <Button
              variant="contained"
              data-testid="test-run-start"
              disabled={!run.canRun || launching}
              onClick={() => void run.handleRun()}
            >
              {t("testRun.start")}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
