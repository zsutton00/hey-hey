import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import { Alert, Link, Stack } from "@mui/material";
import type { TrackedEntitySnapshot } from "@hey-hey/contracts/api";
import {
  CapsuleAction,
  useGoalTaskMonitorLaunch,
  type UseGoalTaskMonitorLaunchOptions,
} from "@hey-hey/ui-common/components";
import { WebPathService } from "@hey-hey/ui-common/services";
import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Link as RouterLink, useNavigate } from "react-router-dom";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

interface GoalAutomateActionProps {
  organizationId: string;
  projectId: string;
  goal: { id: string; name: string };
  trackedEntities: readonly TrackedEntitySnapshot[];
  trackedTasks: UseGoalTaskMonitorLaunchOptions["trackedTasks"];
  isTrackedWorkLoading: boolean;
}

/**
 * The goal page's Automate screen button. Each press starts a fresh Task
 * Monitor over the goal's unfinished tracked tasks and bugs and opens it;
 * any failure shows on the goal page. Mount only while the goal is open.
 */
export function GoalAutomateAction({
  organizationId,
  projectId,
  goal,
  trackedEntities,
  trackedTasks,
  isTrackedWorkLoading,
}: GoalAutomateActionProps) {
  const { startAgentSessions } = useProjectAccess();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const handleLaunched = useCallback(
    (monitorId: string) =>
      navigate(WebPathService.task({ projectId, taskId: monitorId })),
    [navigate, projectId],
  );
  const launch = useGoalTaskMonitorLaunch({
    organizationId,
    projectId,
    goal,
    trackedEntities,
    trackedTasks,
    isTrackedWorkLoading,
    onLaunched: handleLaunched,
  });
  // The capsule re-registers an action whose click handler changes.
  const launchRef = useRef(launch.launch);
  useEffect(() => {
    launchRef.current = launch.launch;
  });
  const handleAutomate = useCallback(() => void launchRef.current(), []);

  if (!startAgentSessions) {
    return null;
  }

  return (
    <>
      <CapsuleAction
        id="automate-goal"
        label={t("goals.automate", "Automate")}
        title={
          launch.unavailableReason ??
          t(
            "goals.automateTooltip",
            "Start a Task Monitor over this goal's unfinished tasks and bugs",
          )
        }
        icon={AutoAwesomeIcon}
        behavior="click"
        onClick={handleAutomate}
        disabled={!launch.canLaunch}
        inProgress={launch.launching}
        actionGroup="page"
        tier="page"
        order={10}
      />
      {launch.error && (
        <Stack gap={0.5} sx={{ mb: 2 }} data-testid="goal-automate-error">
          <Alert severity="error" onClose={launch.clearError}>
            {launch.error.message}
          </Alert>
          {launch.error.unlinkedMonitorId && (
            <Link
              component={RouterLink}
              to={WebPathService.task({
                projectId,
                taskId: launch.error.unlinkedMonitorId,
              })}
              data-testid="goal-automate-open-unlinked"
            >
              {t("goals.openMonitor", "Open the monitor")}
            </Link>
          )}
        </Stack>
      )}
    </>
  );
}
