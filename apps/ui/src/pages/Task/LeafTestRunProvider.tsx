import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import type { ReactNode } from "react";
import { useOptionalActionsCapsule } from "@hey-hey/ui-common/components";
import { useTranslation } from "react-i18next";
import { LeafTestRunContext } from "./LeafTestRunContext";
import { TestRunDialog } from "./TestRunDialog";
import { TestScreenButton } from "./TestScreenButton";
import { useLeafTestRun } from "./useLeafTestRun";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

interface LeafTestRunProviderProps {
  organizationId: string;
  projectId: string;
  task: { id: string; name: string };
  preferredServiceIds: readonly string[];
  children: ReactNode;
}

/**
 * Runs a leaf Test from its page: Run in the Action Capsule opens the run
 * dialog, and the page's header, Test tab and Runs tab read the same state.
 */
export function LeafTestRunProvider({
  organizationId,
  projectId,
  task,
  preferredServiceIds,
  children,
}: LeafTestRunProviderProps) {
  const { startAgentSessions } = useProjectAccess();
  const { t } = useTranslation();
  const hasCapsule = useOptionalActionsCapsule() !== null;
  const run = useLeafTestRun({
    organizationId,
    projectId,
    taskId: task.id,
    taskName: task.name,
    preferredServiceIds,
  });
  const label = t("testPage.run");

  return (
    <LeafTestRunContext.Provider value={run}>
      {hasCapsule && startAgentSessions && (
        <TestScreenButton
          button={{
            key: `test-run:${task.id}`,
            label,
            icon: PlayArrowIcon,
            accessibleName: label,
            tooltip: run.unavailableReason ?? t("testPage.runTooltip"),
            disabled: !run.canOpen,
            pending: run.launching,
            status: run.running
              ? { state: "running", text: t("testPage.running") }
              : undefined,
            onClick: run.openDialog,
          }}
        />
      )}
      {children}
      <TestRunDialog projectId={projectId} taskName={task.name} run={run} />
    </LeafTestRunContext.Provider>
  );
}
