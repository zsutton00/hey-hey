import {
  getActivitySpinnerSx,
  getAgentSessionCurrentStatePresentation,
  type TaskMonitorRowStatus,
} from "@hey-hey/ui-common/components";
import { AgentSessionCurrentState } from "@hey-hey/contracts/api";
import type { SvgIconComponent } from "@mui/icons-material";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutline";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import PauseIcon from "@mui/icons-material/Pause";
import PauseCircleOutlineIcon from "@mui/icons-material/PauseCircleOutline";
import ScheduleIcon from "@mui/icons-material/Schedule";
import StopCircleOutlinedIcon from "@mui/icons-material/StopCircleOutlined";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import { Box, Tooltip } from "@mui/material";

export type OpenItemStatus =
  | TaskMonitorRowStatus
  | "queued"
  | "finished"
  | "finished_with_errors"
  | "stopped";

type StatusPresentation = {
  Icon: SvgIconComponent;
  color: "text.secondary" | "success.main" | "warning.main";
  viewBox?: string;
  spins?: boolean;
};

/** Running reuses the spinner a session shows while it is starting. */
const runningPresentation = (): StatusPresentation => {
  const { Icon, iconViewBox } = getAgentSessionCurrentStatePresentation(
    AgentSessionCurrentState.Starting,
  );

  return { Icon, viewBox: iconViewBox, color: "text.secondary", spins: true };
};

const succeeded: StatusPresentation = {
  Icon: CheckCircleOutlineIcon,
  color: "success.main",
};
const stopped: StatusPresentation = {
  Icon: StopCircleOutlinedIcon,
  color: "text.secondary",
};
const waitingOnUser: StatusPresentation = {
  Icon: PauseCircleOutlineIcon,
  color: "text.secondary",
};

const STATUS_PRESENTATION: Record<
  Exclude<OpenItemStatus, "running">,
  StatusPresentation
> = {
  queued: { Icon: ScheduleIcon, color: "text.secondary" },
  finished: succeeded,
  completed: succeeded,
  finished_with_errors: { Icon: WarningAmberIcon, color: "warning.main" },
  failed: { Icon: ErrorOutlineIcon, color: "warning.main" },
  stopped,
  halted: stopped,
  paused: { Icon: PauseIcon, color: "text.secondary" },
  waiting_usage_limit: { Icon: ScheduleIcon, color: "warning.main" },
  needs_feedback: waitingOnUser,
  awaiting_approval: waitingOnUser,
};

type OpenItemStatusIconProps = {
  status: OpenItemStatus;
  /** Names the state and its detail on hover and to screen readers. */
  label: string;
  /** The status is only the last one reported. */
  stale?: boolean;
  testId: string;
};

export const OpenItemStatusIcon = ({
  status,
  label,
  stale = false,
  testId,
}: OpenItemStatusIconProps) => {
  const { Icon, color, viewBox, spins } =
    status === "running" ? runningPresentation() : STATUS_PRESENTATION[status];

  return (
    <Tooltip title={label} disableInteractive>
      <Box
        role="img"
        aria-label={label}
        aria-live="polite"
        data-stale={stale}
        data-status={status}
        data-testid={testId}
        sx={{
          display: "inline-flex",
          flexShrink: 0,
          color,
          opacity: stale ? 0.6 : 1,
        }}
      >
        <Icon
          aria-hidden="true"
          viewBox={viewBox}
          sx={spins && !stale ? getActivitySpinnerSx() : undefined}
        />
      </Box>
    </Tooltip>
  );
};
