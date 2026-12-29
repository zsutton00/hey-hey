import { monitorHasCoordinatorRuntimeSettings } from "@hey-hey/contracts/monitor-kind-policy";
import { Alert, Stack } from "@mui/material";
import { useCallback, useState } from "react";
import { useWorkItemExecutionState } from "../../data/hooks/useWorkItemExecutionState";
import { TrackingProvider, useAuth } from "../../contexts";
import { DataStateBoundary } from "../shared/DataStateBoundary";
import { TaskMonitorWorkspace } from "./TaskMonitorWorkspace";
import type {
  TaskMonitorCommandInFlight,
  TaskMonitorLifecycleCommand,
  TaskMonitorUsageLimitCommand,
} from "./taskMonitorWorkspaceState";
import { useTaskMonitorProjection } from "./useTaskMonitorProjection";
import { useSetupVisibleTasks } from "./useSetupVisibleTasks";
import { useTaskMonitorStart } from "./useTaskMonitorStart";
import { useMonitorKind } from "./useMonitorKind";
import { useTaskMonitorPauseResume } from "./useTaskMonitorPauseResume";
import {
  clearTaskMonitorStartMessage,
  readTaskMonitorStartMessage,
  writeTaskMonitorStartMessage,
} from "./taskMonitorStartMessage";
import { defaultClient } from "../../clients";
import { syncTaskServiceLinks } from "../Plans/planStageTaskServiceLinks";
import {
  taskServiceIds,
  type TaskMonitorTaskServicesControl,
} from "./taskMonitorStartReadiness";
import { useMachineResolution } from "../AgentSession/runtime/coding/useMachineResolution";
import { getErrorMessage } from "../../utils/errorUtils";

export interface TaskMonitorProps {
  organizationId: string;
  projectId: string;
  monitorId: string;
}

export const TaskMonitor = ({
  organizationId,
  projectId,
  monitorId,
}: TaskMonitorProps) => {
  const executionState = useWorkItemExecutionState(monitorId);
  const { user } = useAuth();
  const [userMessage, setUserMessage] = useState<string | null>(() =>
    readTaskMonitorStartMessage(organizationId, projectId, monitorId),
  );
  const projection = useTaskMonitorProjection({
    organizationId,
    projectId,
    monitorId,
  });
  const { machines, selectedMachine, setSelectedMachineId } =
    useMachineResolution();
  const [updatingServiceTaskIds, setUpdatingServiceTaskIds] = useState<
    string[]
  >([]);
  const [serviceErrorsByTaskId, setServiceErrorsByTaskId] = useState<
    Record<string, string>
  >({});
  const { refreshTasks } = projection;
  const changeTaskServices = useCallback(
    async (taskId: string, nextServiceIds: string[]): Promise<void> => {
      const node = projection.nodes.find(
        (candidate) => candidate.taskId === taskId,
      );
      if (!node || updatingServiceTaskIds.includes(taskId)) {
        return;
      }

      setServiceErrorsByTaskId(({ [taskId]: _cleared, ...rest }) => rest);
      setUpdatingServiceTaskIds((current) => [...current, taskId]);
      try {
        // Only a real link on the task counts; nothing is filled in for it.
        await syncTaskServiceLinks({
          client: defaultClient,
          organizationId,
          taskId,
          currentServiceIds: taskServiceIds(node),
          nextServiceIds,
        });
        await refreshTasks();
      } catch (error) {
        const message = getErrorMessage(
          error,
          "Unable to update the task's Services.",
        );
        console.error(
          `Task Monitor ${monitorId}: saving Services for task ${taskId} failed: ${message}`,
          error,
        );
        setServiceErrorsByTaskId((current) => ({
          ...current,
          [taskId]: message,
        }));
      } finally {
        setUpdatingServiceTaskIds((current) =>
          current.filter((candidate) => candidate !== taskId),
        );
      }
    },
    [
      monitorId,
      organizationId,
      projection.nodes,
      refreshTasks,
      updatingServiceTaskIds,
    ],
  );
  const taskServices: TaskMonitorTaskServicesControl = {
    updatingTaskIds: updatingServiceTaskIds,
    errorsByTaskId: serviceErrorsByTaskId,
    onChange: (taskId, serviceIds) => {
      void changeTaskServices(taskId, serviceIds);
    },
  };
  const launchNode = projection.definition
    ? (projection.definition.executionPlan[projection.definition.cursor] ??
      null)
    : null;
  const monitorKind = useMonitorKind(
    organizationId,
    projectId,
    projection.definition?.kind ?? "",
  );
  const visibleTasks = useSetupVisibleTasks({
    organizationId,
    projectId,
    monitorId,
    definition: projection.definition,
    nodes: projection.nodes,
    excludedNodes: projection.excludedNodes,
  });
  const start = useTaskMonitorStart({
    organizationId,
    projectId,
    monitorId,
    machineId: selectedMachine?.machineId ?? null,
    userMessage,
    testNodes:
      monitorKind?.fixedAgentMode === "test_runner"
        ? projection.definition?.executionPlan.slice(
            projection.definition.cursor,
          )
        : undefined,
    launchNode,
    launchNodeSkipped: Boolean(
      launchNode && visibleTasks.hiddenTaskIds.has(launchNode.taskId),
    ),
    launchPolicy: projection.definition?.launchPolicy ?? null,
    coordinatorRuntime: monitorHasCoordinatorRuntimeSettings(monitorKind)
      ? (projection.definition?.coordinatorRuntime ?? null)
      : null,
    reconcileProjection: projection.reconcileAfterCommand,
  });
  const pauseResume = useTaskMonitorPauseResume({
    organizationId,
    projectId,
    monitorId,
    machineId: selectedMachine?.machineId ?? null,
    reconcileProjection: projection.reconcileAfterCommand,
  });
  const contextError =
    !organizationId || !projectId || !monitorId
      ? "Organization, project, and Task Monitor route context are required."
      : null;
  const commandInFlight: TaskMonitorCommandInFlight | null = start.isSubmitting
    ? "START"
    : pauseResume.pendingAction;

  /** Sends the command the workspace state offered; it is not re-derived here. */
  const sendCommand = useCallback(
    async (command: TaskMonitorLifecycleCommand): Promise<boolean> => {
      if (command === "PAUSE") {
        return pauseResume.pause();
      }
      if (command === "RESUME") {
        return pauseResume.resume();
      }

      const submitted = await start.start();
      if (submitted) {
        clearTaskMonitorStartMessage(organizationId, projectId, monitorId);
        setUserMessage(null);
      }
      return submitted;
    },
    [monitorId, organizationId, pauseResume, projectId, start],
  );
  /** Continue now (Resume), Pause and Stop from the usage-limit cards. */
  const sendUsageLimitCommand = useCallback(
    (command: TaskMonitorUsageLimitCommand): Promise<boolean> => {
      if (command === "STOP") {
        return pauseResume.stop();
      }
      return command === "PAUSE" ? pauseResume.pause() : pauseResume.resume();
    },
    [pauseResume],
  );
  const loadError =
    contextError ??
    projection.errorMessage ??
    visibleTasks.errorMessage ??
    (!projection.definition || !projection.monitor
      ? "The Task Monitor status or execution data is unavailable."
      : null);

  return (
    <TrackingProvider
      context={{
        page: {
          name: "task-monitor",
          path: typeof window === "undefined" ? "" : window.location.pathname,
          section: "task-monitor",
        },
        attentionEntity: {
          type: "task",
          id: monitorId,
          projectId,
          name: "Task Monitor",
        },
      }}
    >
      <Stack data-testid="task-monitor" sx={{ height: "100%", minHeight: 0 }}>
        <DataStateBoundary
          loading={
            !contextError && (projection.isLoading || visibleTasks.isLoading)
          }
          fetched={
            Boolean(contextError) ||
            (projection.isFetched && !visibleTasks.isLoading)
          }
        >
          {loadError || !projection.definition || !projection.monitor ? (
            <Alert severity="error" data-testid="task-monitor-load-error">
              {loadError}
            </Alert>
          ) : (
            <TaskMonitorWorkspace
              organizationId={organizationId}
              projectId={projectId}
              monitorId={monitorId}
              monitorName={projection.monitor.name}
              monitorSessionDate={projection.monitor.createdAt ?? null}
              savedStatus={projection.monitor.status}
              definition={projection.definition}
              nodes={visibleTasks.nodes}
              excludedNodes={visibleTasks.excludedNodes}
              onSetTaskIncluded={projection.setTaskIncluded}
              executionState={executionState}
              commandInFlight={commandInFlight}
              startAccepted={start.acceptedAwaitingRefresh}
              operationalErrorMessage={
                pauseResume.errorMessage ?? start.errorMessage
              }
              commandOutcome={
                pauseResume.commandOutcome ?? start.commandOutcome
              }
              machines={machines}
              selectedMachineId={selectedMachine?.machineId ?? null}
              onSelectMachine={setSelectedMachineId}
              onCommand={sendCommand}
              onUsageLimitCommand={sendUsageLimitCommand}
              isStartCatalogLoading={start.isCatalogLoading}
              isSavingLaunchConfiguration={
                projection.isSavingLaunchConfiguration
              }
              onSaveLaunchConfiguration={projection.saveLaunchConfiguration}
              onSaveCoordinatorRuntime={projection.saveCoordinatorRuntime}
              onSaveReviewRuntime={projection.saveReviewRuntime}
              onSaveLaunchPolicy={projection.saveLaunchPolicy}
              onSaveTestDecisions={projection.saveTestDecisions}
              onAppendItem={projection.appendItem}
              onApplyToUnstartedTasks={projection.applyToUnstartedTasks}
              startMessage={userMessage ?? ""}
              onChangeStartMessage={(message) => {
                writeTaskMonitorStartMessage(
                  organizationId,
                  projectId,
                  monitorId,
                  message,
                );
                setUserMessage(message);
              }}
              taskServices={taskServices}
              onLinkFollowUps={projection.linkFollowUps}
              onResolveFollowUp={async (resolution) => {
                if (!user) {
                  throw new Error("Sign in to resolve follow-ups.");
                }
                await projection.resolveFollowUp({
                  ...resolution,
                  resolvedAt: new Date().toISOString(),
                  resolvedBy: user.id,
                });
              }}
            />
          )}
        </DataStateBoundary>
      </Stack>
    </TrackingProvider>
  );
};
