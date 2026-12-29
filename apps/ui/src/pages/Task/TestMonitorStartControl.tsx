import { Alert, Link, Stack } from "@mui/material";
import type { SvgIconComponent } from "@mui/icons-material";
import {
  useItemMonitorKinds,
  useMonitorStart,
  useOptionalActionsCapsule,
} from "@hey-hey/ui-common/components";
import { WebPathService } from "@hey-hey/ui-common/services";
import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Link as RouterLink, useNavigate } from "react-router-dom";
import { TestScreenButton } from "./TestScreenButton";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

interface TestMonitorStartControlProps {
  organizationId: string;
  projectId: string;
  item: { id: string; name: string; type: string };
  label: string;
  tooltip: string;
  icon: SvgIconComponent;
}

/**
 * A Test page's screen button that sets up a Test monitor with this Test or
 * suite already chosen, then opens the monitor's setup. Any failure shows on
 * the page where the button sits.
 */
export function TestMonitorStartControl({
  organizationId,
  projectId,
  item,
  label,
  tooltip,
  icon,
}: TestMonitorStartControlProps) {
  const { startAgentSessions } = useProjectAccess();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const hasCapsule = useOptionalActionsCapsule() !== null;
  const [kind] = useItemMonitorKinds(organizationId, projectId, item.type);
  const handleCreated = useCallback(
    (monitorId: string) =>
      navigate(WebPathService.task({ projectId, taskId: monitorId })),
    [navigate, projectId],
  );
  const monitorStart = useMonitorStart({
    organizationId,
    projectId,
    item,
    kind,
    onCreated: handleCreated,
  });
  // The capsule re-registers a button whose click handler changes.
  const startRef = useRef(monitorStart.start);
  useEffect(() => {
    startRef.current = monitorStart.start;
  });
  const handleClick = useCallback(() => void startRef.current(), []);

  return (
    <>
      {hasCapsule && startAgentSessions && (
        <TestScreenButton
          button={{
            key: `test-monitor-start:${item.id}`,
            label,
            icon,
            accessibleName: label,
            tooltip: monitorStart.unavailableReason ?? tooltip,
            disabled: !monitorStart.canStart,
            pending: monitorStart.creating,
            onClick: handleClick,
          }}
        />
      )}
      {monitorStart.error && (
        <Stack gap={0.5} sx={{ mb: 2 }} data-testid="test-monitor-start-error">
          <Alert severity="error">
            {t("testPage.monitorFailed")} {monitorStart.error}
          </Alert>
          {monitorStart.unlinkedMonitorId && (
            <Link
              component={RouterLink}
              to={WebPathService.task({
                projectId,
                taskId: monitorStart.unlinkedMonitorId,
              })}
            >
              {t("testPage.openMonitor")}
            </Link>
          )}
        </Stack>
      )}
    </>
  );
}
