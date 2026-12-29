import { Alert, AlertTitle, Button, Stack, Typography } from "@mui/material";
import type { TaskMonitorUsageLimitWait } from "../../api";
import {
  usageLimitContinueTime,
  usageLimitProviderName,
  type TaskMonitorUsageLimitCommand,
} from "./taskMonitorWorkspaceState";
import { useProjectAccess } from "../ProjectAccess";

export interface TaskMonitorUsageLimitCardProps {
  wait: TaskMonitorUsageLimitWait;
  /** The monitor is paused, so a waiting card gives way to the paused notice. */
  paused: boolean;
  /** The task whose session stopped, as the page names it. */
  taskLabel: string;
  /** Controls are off while a command is in flight or updates are unavailable. */
  disabledReason: string | null;
  onCommand: (command: TaskMonitorUsageLimitCommand) => void;
}

/**
 * A task's session stopped on a provider usage limit. While the monitor waits
 * it says when the session continues; with no known reset time the monitor is
 * paused and waits for the user.
 */
export function TaskMonitorUsageLimitCard({
  wait,
  paused,
  taskLabel,
  disabledReason,
  onCommand,
}: TaskMonitorUsageLimitCardProps) {
  const { startAgentSessions } = useProjectAccess();
  const provider = usageLimitProviderName(wait);
  const disabled = disabledReason !== null;

  if (wait.status === "PAUSED_NO_RESET_TIME") {
    return (
      <Alert
        severity="warning"
        data-testid="no-reset-card"
        data-task-id={wait.taskId}
        action={
          startAgentSessions && (
            <Stack direction="row" spacing={1}>
              <Button
                size="small"
                variant="contained"
                color="warning"
                disabled={disabled}
                data-testid="no-reset-resume"
                onClick={() => onCommand("RESUME")}
              >
                Resume
              </Button>
              <Button
                size="small"
                color="inherit"
                disabled={disabled}
                data-testid="no-reset-stop"
                onClick={() => onCommand("STOP")}
              >
                Stop
              </Button>
            </Stack>
          )
        }
      >
        <AlertTitle>Paused: usage limit with no known reset time</AlertTitle>
        {taskLabel} stopped on the {provider} usage limit, and the reset time is
        not known. Resume continues the same session.
        {disabledReason ? (
          <Typography variant="caption" sx={{ display: "block", mt: 0.5 }}>
            {disabledReason}
          </Typography>
        ) : null}
      </Alert>
    );
  }

  if (paused || !wait.continueAt) {
    return null;
  }

  return (
    <Alert
      severity="warning"
      data-testid="waiting-card"
      data-task-id={wait.taskId}
      action={
        startAgentSessions && (
          <Stack direction="row" spacing={1}>
            <Button
              size="small"
              variant="contained"
              color="warning"
              disabled={disabled}
              data-testid="continue-now"
              onClick={() => onCommand("RESUME")}
            >
              Continue now
            </Button>
            <Button
              size="small"
              color="inherit"
              disabled={disabled}
              data-testid="waiting-pause"
              onClick={() => onCommand("PAUSE")}
            >
              Pause
            </Button>
            <Button
              size="small"
              color="inherit"
              disabled={disabled}
              data-testid="waiting-stop"
              onClick={() => onCommand("STOP")}
            >
              Stop
            </Button>
          </Stack>
        )
      }
    >
      <AlertTitle>Waiting for the {provider} usage limit to reset</AlertTitle>
      {taskLabel} stopped on the usage limit. The same session continues at{" "}
      <strong data-testid="continue-time">
        {usageLimitContinueTime(wait.continueAt)}
      </strong>
      .
      {disabledReason ? (
        <Typography variant="caption" sx={{ display: "block", mt: 0.5 }}>
          {disabledReason}
        </Typography>
      ) : null}
    </Alert>
  );
}
