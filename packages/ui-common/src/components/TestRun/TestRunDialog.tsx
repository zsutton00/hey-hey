import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  MenuItem,
  Skeleton,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { WebPathService } from "../../services/webPathService";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import { ServicesWorkIn } from "../AgentSession/ServicesWorkIn";
import type { LeafTestRunState } from "./useLeafTestRun";
import { TestReviewButtons } from "./TestReviewButtons";
import { TestRunRuntimeChoice } from "./TestRunRuntimeChoice";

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
  const { behind, launching, regenerating, place } = run;
  // A run that regenerates has already settled the script.
  const scriptBehind =
    !regenerating &&
    (behind?.scriptState === "OLDER" || behind?.scriptState === "UNKNOWN");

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
            {scriptBehind && behind.scriptState === "OLDER" && (
              <Typography>
                {t("testRun.scriptOlder", { version: behind.scriptVersion })}
              </Typography>
            )}
            {scriptBehind && behind.scriptState === "UNKNOWN" && (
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
                  run.handleMachineChange(event.target.value)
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
            {run.unavailableReason ? (
              <Typography variant="body2">{run.unavailableReason}</Typography>
            ) : (
              <TestRunRuntimeChoice run={run} />
            )}
            {run.machineId && place.loading && (
              <Skeleton
                variant="rounded"
                height={40}
                data-testid="test-run-place-loading"
              />
            )}
            {run.machineId && !place.loading && place.services.length > 0 && (
              <ServicesWorkIn
                organizationId={place.organizationId}
                projectId={place.projectId}
                machineId={run.machineId}
                services={place.services}
                choices={place.choices}
                disabled={launching}
                workItemName={taskName}
                registerOpenNameField={place.registerOpenNameField}
                onChange={place.onChange}
                onUnavailableChange={place.onUnavailableChange}
              />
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
          </Stack>
        </DialogContent>
      )}
      <DialogActions>
        {behind ? (
          <>
            <Button disabled={launching} onClick={run.closeDialog}>
              {t("testRun.reviewFirst")}
            </Button>
            {(scriptBehind || regenerating) && (
              <Button
                variant={regenerating ? "contained" : "text"}
                disabled={launching}
                data-testid="test-run-regenerate"
                onClick={() => void run.handleRun("regenerate")}
              >
                {t("testRun.regenerateAndRun")}
              </Button>
            )}
            {!regenerating && (
              <Button
                variant="contained"
                data-testid="test-run-anyway"
                disabled={
                  launching ||
                  (behind.scriptState === "UNKNOWN" && !behind.scriptPath)
                }
                onClick={() => void run.handleRun("run")}
              >
                {t("testRun.runAnyway")}
              </Button>
            )}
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
