import { TaskMonitorVerdictList } from "./TaskMonitorVerdictList";
import { TaskMonitorRunSummary } from "./TaskMonitorRunSummary";
import { TestMonitorFreshnessSettings } from "./TestMonitorFreshnessSettings";
import {
  monitorShowsVerdicts,
  monitorWords,
  monitorVerdictLabel,
  type MonitorPhase,
} from "./monitorKindDisplay";
import { monitorHasCoordinatorRuntimeSettings } from "@hey-hey/contracts/monitor-kind-policy";
import { monitorRuntimeFields } from "./taskMonitorSetupFields";
import { TaskMonitorNodeOutcomes } from "./TaskMonitorNodeOutcomes";
import { TaskMonitorAddItems } from "./TaskMonitorAddItems";
import type { TaskResponseDto } from "../../api/api";
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  CircularProgress,
  Paper,
  Stack,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import {
  MessageType,
  TaskMonitorFollowUpState,
  TaskMonitorReviewMode,
  WorkStatus,
  WorkItemTypeMonitorSetupSettingKey,
  type WorkItemTypeMonitorFixedAgentMode,
  type MachineDto,
  type ApplyTaskMonitorUnstartedLaunchConfigurationResponseDto,
  type SubmitTaskMonitorCommandResponseDto,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorExecutionNodeLaunchConfiguration,
  type TaskMonitorFollowUp,
  type TaskMonitorLaunchPolicy,
  type TaskMonitorRuntimeSelection,
  type UserMessageDataTaskMonitor,
} from "../../api";
import { apiClient } from "../../clients/client.js";
import {
  toOpenApiConversationId,
  toOpenApiProjectId,
} from "../../clients/contractIdentifierAdapters";
import type { WorkItemExecutionStateResult } from "../../data/hooks/useWorkItemExecutionState";
import { AgentConversationView } from "../AgentSession";
import { MachinePicker } from "../AgentSession/MachinePicker";
import {
  TASK_MONITOR_COORDINATOR_SURFACE_ID,
  TASK_MONITOR_REVIEW_SURFACE_ID,
} from "../AgentSession/surfaceSelectionMemory";
import { rememberedTaskMonitorRuntime } from "./taskMonitorRuntimeSelection";
import {
  buildAgentInput,
  buildUserMessageData,
} from "../AgentSession/runtime/hooks/directTriggerInput";
import { submitStopRunViaPlatform } from "../AgentSession/runtime/hooks/submitStopRunViaPlatform";
import { bindGraphConversationAgentSessionMachine } from "../InteractionComponent/bindGraphConversationAgentSessionMachine";
import { PaneToggle } from "../PaneToggle";
import {
  taskMonitorCapsuleKey,
  TaskMonitorCapsuleButtons,
} from "./TaskMonitorCapsuleButtons";
import { TaskMonitorApplyToUnstartedTasks } from "./TaskMonitorApplyToUnstartedTasks";
import { TaskMonitorCommandOutcomeAlert } from "./TaskMonitorCommandOutcomeAlert";
import {
  TaskMonitorFollowUpsPane,
  type FollowUpResolutionInput,
} from "./TaskMonitorFollowUpsPane";
import {
  FollowUpWorkItemDialog,
  type FollowUpWorkItemRequest,
} from "./FollowUpWorkItemDialog";
import { FollowUpSessionDialog } from "./FollowUpSessionDialog";
import { useFollowUpDiscussions } from "./useFollowUpDiscussions";
import { TaskMonitorInspectorView } from "./TaskMonitorInspectorView";
import { RunProposalReviewDialog } from "./RunProposalReviewDialog";
import { useRunProposals } from "./useRunProposals";
import {
  TaskMonitorGuidanceSetting,
  TaskMonitorSettingsSection,
  TaskMonitorWorktreeBranchSetting,
} from "./TaskMonitorPreStartSettings";
import { TaskMonitorReadyToStart } from "./TaskMonitorReadyToStart";
import { ACTIONS_CAPSULE_CLEARANCE } from "../ActionsCapsule/actionsCapsuleLayout";
import { TaskMonitorResponsePresentationContext } from "./TaskMonitorResponsePresentationContext";
import { TaskMonitorReviewModeControl } from "./TaskMonitorReviewModeControl";
import { TaskMonitorRuntimeGroup } from "./TaskMonitorRuntimeGroup";
import { TaskMonitorStepsPane } from "./TaskMonitorStepsPane";
import { TaskMonitorUsageLimitCard } from "./TaskMonitorUsageLimitCard";
import {
  resolveTaskMonitorStartReadiness,
  type TaskMonitorStartReadiness,
  type TaskMonitorTaskServicesControl,
} from "./taskMonitorStartReadiness";
import {
  NO_TASK_MONITOR_CHOICES,
  isCurrentExecution,
  resolveTaskMonitorWorkspaceState,
  type TaskMonitorCommandInFlight,
  type TaskMonitorLifecycleCommand,
  type TaskMonitorPane,
  type TaskMonitorUsageLimitCommand,
  type TaskMonitorWorkspaceChoices,
  type TaskMonitorWorkspaceState,
} from "./taskMonitorWorkspaceState";
import { fullTaskOrder, monitorHasStarted } from "./taskMonitorSelection";
import { useMonitorKind } from "./useMonitorKind";
import { useTaskMonitorDockMotion } from "./useTaskMonitorDockMotion";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";
import { useTaskMonitorConversationFormResolver } from "./useTaskMonitorConversationFormResolver";
import { useTaskMonitorCoordinatorConversation } from "./useTaskMonitorSessionReports";
import { useProjectAccess } from "../ProjectAccess";

/** Side-by-side panes need this width; below it one pane shows at a time. */
const SIDE_BY_SIDE_BREAKPOINT = "lg";

/** Theme spacing between visible side-by-side panes (12px). */
const PANE_GAP = 1.5;

const FIXED_MODE_LABELS: Record<WorkItemTypeMonitorFixedAgentMode, string> = {
  test_runner: "Playwright Test Runner",
};

export interface TaskMonitorWorkspaceProps {
  organizationId: string;
  projectId: string;
  monitorId: string;
  monitorName: string;
  monitorSessionDate: string | null;
  savedStatus: TaskResponseDto["status"];
  definition: TaskMonitorExecutionDefinition;
  nodes: readonly TaskMonitorProjectedNode[];
  /** Tasks left out of the run; shown dimmed and can be included before Start. */
  excludedNodes: readonly TaskMonitorProjectedNode[];
  onSetTaskIncluded: (taskId: string, included: boolean) => Promise<void>;
  executionState: WorkItemExecutionStateResult;
  /** A command the container is submitting, if any. */
  commandInFlight: TaskMonitorCommandInFlight | null;
  /** Start was accepted and the monitor has not reported starting yet. */
  startAccepted: boolean;
  operationalErrorMessage: string | null;
  commandOutcome: SubmitTaskMonitorCommandResponseDto | null;
  machines: MachineDto[];
  selectedMachineId: string | null;
  onSelectMachine: (machineId: string) => void;
  /** Sends a lifecycle command; resolves whether it was accepted. */
  onCommand: (command: TaskMonitorLifecycleCommand) => Promise<boolean>;
  /** Sends Continue now, Pause or Stop while a session waits out a usage limit. */
  onUsageLimitCommand: (
    command: TaskMonitorUsageLimitCommand,
  ) => Promise<boolean>;
  isStartCatalogLoading: boolean;
  isSavingLaunchConfiguration: boolean;
  onSaveTestDecisions: React.ComponentProps<
    typeof TestMonitorFreshnessSettings
  >["onSave"];
  onSaveLaunchConfiguration: (
    taskId: string,
    configuration: TaskMonitorExecutionNodeLaunchConfiguration,
  ) => Promise<void>;
  onSaveCoordinatorRuntime: (
    runtime: TaskMonitorRuntimeSelection,
  ) => Promise<void>;
  /** Saves the runtime Review runs on; null clears it back to each task's session. */
  onSaveReviewRuntime: (
    runtime: TaskMonitorRuntimeSelection | null,
  ) => Promise<void>;
  /** Saves Review mode and the shared worktree; editable only before Start. */
  onSaveLaunchPolicy: (launchPolicy: TaskMonitorLaunchPolicy) => Promise<void>;
  /** Replaces the session setup on every task whose session does not exist yet. */
  onAppendItem: (
    taskId: string,
    configuration: TaskMonitorExecutionNodeLaunchConfiguration,
  ) => Promise<void>;
  onApplyToUnstartedTasks: (
    configuration: TaskMonitorExecutionNodeLaunchConfiguration,
  ) => Promise<ApplyTaskMonitorUnstartedLaunchConfigurationResponseDto>;
  /** The optional guidance sent with Start; a browser draft, never stored on the monitor. */
  startMessage: string;
  onChangeStartMessage: (message: string) => void;
  taskServices: TaskMonitorTaskServicesControl;
  onResolveFollowUp: (resolution: FollowUpResolutionInput) => Promise<void>;
  onLinkFollowUps: (
    ids: readonly string[],
    proposalId: string,
  ) => Promise<void>;
}

const startBlockedReasonOf = ({
  machineSelected,
  hasTasks,
  savingSetting,
  readiness,
  catalogLoading,
  coordinatorLoaded,
}: {
  machineSelected: boolean;
  hasTasks: boolean;
  savingSetting: boolean;
  readiness: TaskMonitorStartReadiness;
  catalogLoading: boolean;
  coordinatorLoaded: boolean;
}): string | null => {
  if (!machineSelected) {
    return "Choose the machine the sessions run on.";
  }
  if (!hasTasks) {
    return "No tasks are selected.";
  }
  if (readiness.blocked) {
    return "Not ready to start. The Task Monitor pane says what is missing.";
  }
  if (savingSetting) {
    return "Saving a setting.";
  }
  if (catalogLoading) {
    return "Loading the launch options.";
  }
  if (!coordinatorLoaded) {
    return "The Task Monitor coordinator is still loading.";
  }
  return null;
};

const taskLabel = (
  nodes: readonly TaskMonitorProjectedNode[],
  taskId: string,
): string => {
  const node = nodes.find((candidate) => candidate.taskId === taskId);
  if (!node) {
    return "A task outside this monitor's selection";
  }
  return node.task.kind === "loaded"
    ? `${node.position + 1}. ${node.task.task.name}`
    : `Step ${node.position + 1}`;
};

function TaskMonitorStatusBanner({
  state,
}: {
  state: TaskMonitorWorkspaceState;
}) {
  const { status } = state;
  const notices: ReactNode[] = [];

  if (status.kind === "loading") {
    notices.push(
      <Alert
        key="loading"
        severity="info"
        data-testid="task-monitor-state-loading"
      >
        Loading the monitor&apos;s state…
      </Alert>,
    );
  }
  if (status.kind === "unavailable") {
    notices.push(
      <Alert
        key="unavailable"
        severity="warning"
        data-testid="task-monitor-state-unavailable"
      >
        {status.reason}
      </Alert>,
    );
  }
  if (status.kind === "running" || status.kind === "halted") {
    const { attention } = status;
    const paused = status.kind === "running" && status.paused;
    // A pending judgment has no banner: the Task Monitor pane opens on its own
    // on the request message, which is the one place its question is shown.
    if (attention?.kind === "stuck") {
      notices.push(
        <Alert key="stuck" severity="error" data-testid="task-monitor-stuck">
          <AlertTitle>The monitor can&apos;t continue</AlertTitle>
          {attention.reason}
          {paused ? " The monitor is also paused." : ""}
        </Alert>,
      );
    } else if (
      paused &&
      status.kind === "running" &&
      status.usageLimitWait?.status !== "PAUSED_NO_RESET_TIME"
    ) {
      notices.push(
        <Alert key="paused" severity="info" data-testid="task-monitor-paused">
          The monitor is paused.
        </Alert>,
      );
    }
    if (status.kind === "halted") {
      notices.push(
        <Alert
          key="halted"
          severity="warning"
          data-testid="task-monitor-halted"
        >
          The monitor halted.
        </Alert>,
      );
    }
    if (status.failure) {
      notices.push(
        <Alert
          key="failure"
          severity="error"
          data-testid="task-monitor-current-failure"
        >
          {status.failure.code}: {status.failure.cause}
          <br />
          {status.failure.correctiveGuidance}
        </Alert>,
      );
    }
  }
  if (state.showStaleWarning) {
    notices.push(
      <Alert
        key="stale"
        severity="warning"
        data-testid="task-monitor-state-stale"
      >
        Last known state · updates unavailable
      </Alert>,
    );
  }

  return notices.length > 0 ? <Stack spacing={1}>{notices}</Stack> : null;
}

function TaskMonitorActiveTaskLine({
  state,
  nodes,
}: {
  state: TaskMonitorWorkspaceState;
  nodes: readonly TaskMonitorProjectedNode[];
}) {
  const { activeTask, status } = state;
  if (status.kind !== "running" && status.kind !== "halted") {
    return null;
  }

  return (
    <Typography
      variant="body2"
      color="text.secondary"
      data-testid="task-monitor-active-task"
      data-task-id={activeTask.kind === "task" ? activeTask.taskId : undefined}
    >
      {activeTask.kind === "task" ? (
        <>
          Active task: <strong>{taskLabel(nodes, activeTask.taskId)}</strong>
        </>
      ) : activeTask.kind === "none" ? (
        "No task is active."
      ) : (
        "The monitor's machine does not report its active task."
      )}
    </Typography>
  );
}

export const TaskMonitorWorkspace = ({
  organizationId,
  projectId,
  monitorId,
  monitorName,
  monitorSessionDate,
  savedStatus,
  definition,
  nodes,
  executionState,
  commandInFlight,
  startAccepted,
  operationalErrorMessage,
  commandOutcome,
  machines,
  selectedMachineId: pickedMachineId,
  onSelectMachine,
  onCommand,
  onUsageLimitCommand,
  isStartCatalogLoading,
  isSavingLaunchConfiguration,
  onSaveTestDecisions,
  onSaveLaunchConfiguration,
  onSaveCoordinatorRuntime,
  onSaveReviewRuntime,
  onSaveLaunchPolicy,
  onAppendItem,
  excludedNodes,
  onSetTaskIncluded,
  onApplyToUnstartedTasks,
  startMessage,
  onChangeStartMessage,
  taskServices,
  onResolveFollowUp,
  onLinkFollowUps,
}: TaskMonitorWorkspaceProps) => {
  const { startAgentSessions } = useProjectAccess();
  const theme = useTheme();
  const compactLayout = useMediaQuery(
    theme.breakpoints.down(SIDE_BY_SIDE_BREAKPOINT),
  );
  const monitorRef = useRef<HTMLDivElement>(null);
  const startIntent = useRef(false);
  const [choices, setChoices] = useState<TaskMonitorWorkspaceChoices>(
    NO_TASK_MONITOR_CHOICES,
  );
  const [bindingCommand, setBindingCommand] =
    useState<TaskMonitorLifecycleCommand | null>(null);
  const [workItemRequest, setWorkItemRequest] =
    useState<FollowUpWorkItemRequest | null>(null);
  const [sessionFollowUps, setSessionFollowUps] = useState<
    readonly TaskMonitorFollowUp[] | null
  >(null);
  // Held here so the review stays open after its card leaves the pane.
  const [reviewProposalId, setReviewProposalId] = useState<string | null>(null);
  const [isSavingSetting, setIsSavingSetting] = useState(false);
  const [isStoppingCoordinator, setIsStoppingCoordinator] = useState(false);
  const [coordinatorError, setCoordinatorError] = useState<string | null>(null);
  const [launchPolicyError, setLaunchPolicyError] = useState<string | null>(
    null,
  );
  const [worktreeBranchPending, setWorktreeBranchPending] = useState(false);
  const followUps = definition.followUps ?? [];
  const linkedSessionIds = useMemo(
    () =>
      new Map(
        definition.executionPlan.flatMap((node) =>
          node.agentSessionId ? [[node.taskId, node.agentSessionId]] : [],
        ),
      ),
    [definition.executionPlan],
  );
  const runProposals = useRunProposals(
    organizationId,
    projectId,
    monitorId,
    nodes,
  );
  const openFollowUpCount =
    followUps.filter(
      (followUp) => followUp.state === TaskMonitorFollowUpState.Open,
    ).length + runProposals.proposals.length;

  const monitorKind = useMonitorKind(
    organizationId,
    projectId,
    definition.kind,
  );
  const display = monitorKind?.display;
  const words = monitorWords(display);
  const usesCoordinator =
    monitorKind?.supervision?.type !== "DIRECT_ACCEPTANCE";
  const resultsPane = monitorShowsVerdicts(display) && !usesCoordinator;
  const coordinator = useTaskMonitorCoordinatorConversation({
    organizationId,
    projectId,
    monitorId,
    sessionDate: monitorKind && usesCoordinator ? monitorSessionDate : null,
  });
  const coordinatorSession = usesCoordinator ? coordinator.session : null;
  const coordinatorConversationId = coordinatorSession?.conversationId?.trim();
  const followUpDiscussions = useFollowUpDiscussions({
    organizationId,
    projectId,
    monitorId,
    monitor: {
      kindLoaded: Boolean(monitorKind),
      usesCoordinator,
      sessionDate: monitorSessionDate,
      conversationId: coordinatorConversationId || null,
    },
  });
  // A started monitor already runs on the machine its coordinator session was
  // bound to; the picker only decides where a monitor that has not started goes.
  const selectedMachineId = coordinatorSession?.machineId ?? pickedMachineId;

  const settings = new Set(
    monitorKind?.setupSettings?.map(({ setting }) => setting),
  );
  const setting = WorkItemTypeMonitorSetupSettingKey;
  const coordinatorFields = monitorRuntimeFields(settings, "coordinator");
  const reviewerFields = monitorRuntimeFields(settings, "reviewer");
  const runFields = monitorRuntimeFields(settings, "run");
  const showCoordinatorRuntime =
    monitorHasCoordinatorRuntimeSettings(monitorKind);
  const showReviewerRuntime = reviewerFields.size > 0;
  const showRunRuntime = settings.has(setting.RunMethod) || runFields.size > 0;
  const showMachine = settings.has(setting.Machine);
  const showWorktree = settings.has(setting.WorktreeBranch);
  const showReview = settings.has(setting.Review);
  const worktreeBranch = showWorktree
    ? (definition.launchPolicy.worktree?.branch ?? null)
    : null;
  const readiness = resolveTaskMonitorStartReadiness({
    nodes,
    requiresTaskService: monitorKind?.fixedAgentMode === undefined,
    updatingServiceTaskIds: taskServices.updatingTaskIds,
    worktreeBranch,
    worktreeBranchPending: showWorktree && worktreeBranchPending,
  });

  const state = resolveTaskMonitorWorkspaceState({
    execution: executionState,
    savedStatus,
    nodes,
    commandInFlight: bindingCommand ?? commandInFlight,
    startAccepted,
    startBlockedReason: startBlockedReasonOf({
      machineSelected: selectedMachineId !== null,
      hasTasks: nodes.length > 0,
      savingSetting: isSavingSetting,
      readiness,
      catalogLoading: isStartCatalogLoading,
      coordinatorLoaded:
        monitorKind !== undefined &&
        (!usesCoordinator || Boolean(coordinatorSession)),
    }),
    layout: compactLayout ? "compact" : "wide",
    choices,
    openFollowUpCount,
    resultsPane,
  });
  const { status, layoutKey } = state;
  const usageLimitWait =
    status.kind === "running" ? status.usageLimitWait : null;
  const usageLimitDisabledReason =
    bindingCommand !== null || commandInFlight !== null
      ? "Waiting for the monitor to confirm the command."
      : isCurrentExecution(executionState)
        ? null
        : "Updates from the monitor's machine are unavailable, so its controls are off until they return.";
  const setup = status.kind === "setup";
  const settingUp = setup && !status.starting;
  const editableSetup = settingUp && startAgentSessions;
  const showMachineSection = startAgentSessions
    ? showMachine || showWorktree
    : settingUp && showWorktree;
  const results = status.kind === "completed" || status.kind === "halted";
  const isOpen = (pane: TaskMonitorPane): boolean =>
    state.panes.find((button) => button.pane === pane)?.open ?? false;
  const tasksOpen = isOpen("tasks");
  const monitorOpen = isOpen("monitor");
  const sessionOpen = isOpen("session");
  const followUpsOpen = isOpen("followUps");

  /** Records a pane choice for the situation the user made it in. */
  const choosePanes = useCallback(
    (
      panes: Partial<Record<TaskMonitorPane, boolean>>,
      compactPane: TaskMonitorPane | null,
    ) =>
      setChoices((previous) => {
        const sameSituation = previous.layoutKey === layoutKey;
        return {
          layoutKey,
          panes: { ...(sameSituation ? previous.panes : {}), ...panes },
          compactPane:
            compactPane ?? (sameSituation ? previous.compactPane : null),
          clickedTaskId: previous.clickedTaskId,
        };
      }),
    [layoutKey],
  );

  const openMonitor = useCallback(() => {
    choosePanes({ monitor: true }, "monitor");
    requestAnimationFrame(() => monitorRef.current?.focus());
  }, [choosePanes]);

  const dockMonitor = useCallback(() => {
    choosePanes({ monitor: false, tasks: true }, "tasks");
    requestAnimationFrame(() => {
      const button = Array.from(
        document.querySelectorAll<HTMLButtonElement>("[data-screen-key]"),
      ).find(
        (element) =>
          element.dataset.screenKey === taskMonitorCapsuleKey(monitorId),
      );
      const target =
        button ??
        document.querySelector<HTMLButtonElement>(
          '[data-testid="capsule-toggle"], [data-testid="capsule-restore-button"]',
        );
      target?.focus();
    });
  }, [choosePanes, monitorId]);

  const handleAnswered = useCallback(
    (targetMonitorId: string) => {
      if (targetMonitorId === monitorId) {
        dockMonitor();
      }
    },
    [dockMonitor, monitorId],
  );

  const runCommand = useCallback(
    (command: TaskMonitorLifecycleCommand) => {
      if (command === "PAUSE") {
        void onCommand(command);
        return;
      }
      if (!selectedMachineId || (usesCoordinator && !coordinatorSession)) {
        setCoordinatorError(
          "The Task Monitor coordinator or its machine is not ready. Try again in a moment.",
        );
        return;
      }

      // Start and Resume run the coordinator on the chosen machine first.
      setCoordinatorError(null);
      setBindingCommand(command);
      const bindMachine =
        usesCoordinator && coordinatorSession
          ? bindGraphConversationAgentSessionMachine({
              organizationId,
              projectId,
              agentSessionId: coordinatorSession.id,
              machineId: selectedMachineId,
            })
          : Promise.resolve();
      void bindMachine
        .then(async () => {
          startIntent.current = command === "START" && setup;
          setBindingCommand(null);
          const accepted = await onCommand(command);
          if (!accepted) {
            startIntent.current = false;
          }
        })
        .catch((error: unknown) => {
          const message =
            error instanceof Error
              ? error.message
              : "The Task Monitor coordinator could not be bound to the selected machine.";
          console.error(
            `Task Monitor ${monitorId}: binding the coordinator for ${command} failed: ${message}`,
            error,
          );
          setCoordinatorError(message);
          setBindingCommand(null);
        });
    },
    [
      coordinatorSession,
      monitorId,
      onCommand,
      organizationId,
      projectId,
      selectedMachineId,
      setup,
      usesCoordinator,
    ],
  );

  const conversationFormResolver = useTaskMonitorConversationFormResolver({
    organizationId,
    projectId,
    monitorId,
    selectedMachineId,
  });
  const answeringFormResolver = useCallback<typeof conversationFormResolver>(
    (message) => {
      const form = conversationFormResolver(message);
      if (!form) {
        return null;
      }
      return {
        ...form,
        submit: async (data) => {
          await form.submit(data);
          handleAnswered(monitorId);
        },
      };
    },
    [conversationFormResolver, handleAnswered, monitorId],
  );

  const stopCoordinatorRun = useCallback(() => {
    if (
      !coordinatorSession ||
      !coordinatorConversationId ||
      isStoppingCoordinator
    ) {
      return;
    }

    setCoordinatorError(null);
    setIsStoppingCoordinator(true);
    void submitStopRunViaPlatform({
      apiClient,
      runId: coordinatorSession.id,
      organizationId,
      projectId,
      agentSessionId: coordinatorSession.id,
      conversationId: coordinatorConversationId,
    })
      .then((result) => {
        if (!result.ok) {
          setCoordinatorError(result.error);
        }
      })
      .finally(() => setIsStoppingCoordinator(false));
  }, [
    coordinatorConversationId,
    coordinatorSession,
    isStoppingCoordinator,
    organizationId,
    projectId,
  ]);

  useTaskMonitorDockMotion({
    monitorId,
    setup,
    hasCommittedExecution:
      status.kind === "running" ||
      status.kind === "halted" ||
      status.kind === "completed",
    monitorOpen,
    monitorRef,
    startIntent,
  });

  const saveLaunchPolicy = (launchPolicy: TaskMonitorLaunchPolicy): void => {
    setLaunchPolicyError(null);
    void onSaveLaunchPolicy(launchPolicy).catch((error: unknown) => {
      const message =
        error instanceof Error
          ? error.message
          : "The Task Monitor setting could not be saved.";
      console.error(
        `Task Monitor ${monitorId}: saving the launch policy failed: ${message}`,
        error,
      );
      setLaunchPolicyError(message);
    });
  };

  const catalogSource = selectedMachineId
    ? { organizationId, projectId, machineId: selectedMachineId }
    : null;
  // Session existence decides whether a task's setup can still change; a
  // finished monitor runs nothing further.
  const unstartedNodes = nodes.filter((node) => node.session.kind === "none");
  const monitorFinished = results;
  const displayPhase: MonitorPhase =
    status.kind === "completed"
      ? "done"
      : status.kind === "running"
        ? status.paused
          ? "paused"
          : status.attention
            ? "attention"
            : "running"
        : status.kind === "setup" || status.kind === "halted"
          ? status.kind
          : "unknown";
  const finished = status.kind === "completed";
  const sessionNode =
    nodes.find((node) => node.taskId === state.sessionTaskId) ?? null;
  const sessionButton = state.panes.find((button) => button.pane === "session");
  const activeTaskId =
    state.activeTask.kind === "task" ? state.activeTask.taskId : null;
  const activeNode = nodes.find((node) => node.taskId === activeTaskId) ?? null;
  const waitingNode =
    nodes.find((node) => node.taskId === state.waitingTaskId) ?? null;

  const retainedMonitor =
    executionState.status === "retained" ? executionState : null;
  const snapshot = retainedMonitor?.state.projection;
  const currentExecution = isCurrentExecution(executionState);
  const nodeActions = startAgentSessions ? (snapshot?.nodeActions ?? []) : [];

  const selectNode = (taskId: string) => {
    setChoices((previous) => ({
      ...previous,
      clickedTaskId: taskId,
    }));
    if (!setup) {
      choosePanes({ session: true }, "session");
    }
  };
  const taskSetup = {
    organizationId,
    machineId: selectedMachineId,
    monitorKindKey: definition.kind,
    editable: startAgentSessions && !monitorFinished,
    isSavingLaunchConfiguration,
    onSaveLaunchConfiguration,
    services: taskServices,
  };
  const applyToUnstarted =
    startAgentSessions &&
    monitorKind &&
    showRunRuntime &&
    unstartedNodes[0] &&
    !monitorFinished ? (
      <TaskMonitorApplyToUnstartedTasks
        seed={
          (
            unstartedNodes.find((node) => node.taskId === activeTaskId) ??
            unstartedNodes[0]
          ).launchConfiguration
        }
        unstartedConfigurations={unstartedNodes.map(
          (node) => node.launchConfiguration,
        )}
        monitorKind={monitorKind}
        visibleRuntimeFields={runFields}
        showMethod={
          monitorKind?.fixedAgentMode === undefined &&
          settings.has(setting.RunMethod)
        }
        catalogSource={catalogSource}
        onApply={async (configuration) => {
          const result = await onApplyToUnstartedTasks(configuration);
          // The server also skips the settled tasks setup hides; report only
          // skipped tasks the user can see.
          return {
            ...result,
            skippedTaskIds: result.skippedTaskIds.filter((taskId) =>
              nodes.some((node) => node.taskId === taskId),
            ),
          };
        }}
      />
    ) : null;
  const settingsContent = (
    <>
      <Typography variant="h6" sx={{ px: 2, pt: 1 }}>
        {words.monitor} settings
      </Typography>
      <Stack spacing={1.5} sx={{ px: 2, py: 1 }}>
        {monitorKind?.fixedAgentMode && (
          <Typography variant="body2">
            Agent mode: {FIXED_MODE_LABELS[monitorKind.fixedAgentMode]}
          </Typography>
        )}
        {showCoordinatorRuntime && (
          <TaskMonitorSettingsSection
            title="Task Monitor"
            explanation="The agent that supervises this run. It starts each task's session in order, decides when work needs review and when a task is done, and answers or raises questions from the sessions."
            testId="task-monitor-agent-section"
          >
            <TaskMonitorRuntimeGroup
              label="Runs on"
              testId="task-monitor-coordinator-runtime"
              memorySurfaceId={TASK_MONITOR_COORDINATOR_SURFACE_ID}
              visibleRuntimeFields={coordinatorFields}
              value={definition.coordinatorRuntime ?? null}
              catalogSource={catalogSource}
              editable={editableSetup}
              isSaving={isSavingLaunchConfiguration}
              onSave={onSaveCoordinatorRuntime}
              onBusyChange={setIsSavingSetting}
              defaultLabel="Default (provider default model and effort)"
            />
            <Typography variant="caption" color="text.secondary">
              Only the supervising agent. Each task&apos;s session is set on its
              card.
            </Typography>
          </TaskMonitorSettingsSection>
        )}
        {showMachineSection && (
          <TaskMonitorSettingsSection
            title="Machine"
            explanation="Where the task sessions run."
            testId="task-monitor-machine-section"
          >
            {startAgentSessions &&
              showMachine &&
              (machines.length > 0 ? (
                <Stack spacing={0.5} data-testid="task-monitor-session-machine">
                  <Typography variant="overline" color="text.secondary">
                    Sessions run on
                  </Typography>
                  <MachinePicker
                    machines={machines}
                    selectedMachineId={selectedMachineId}
                    onSelect={onSelectMachine}
                  />
                </Stack>
              ) : (
                <Alert
                  severity="warning"
                  data-testid="task-monitor-machine-unavailable"
                >
                  No paired CLI machine is available. Begin pairing locally
                  before controlling the Task Monitor.
                </Alert>
              ))}
            {settingUp && showWorktree ? (
              <TaskMonitorWorktreeBranchSetting
                words={words}
                worktreeBranch={worktreeBranch}
                locked={!editableSetup}
                onChangeWorktreeBranch={(branch) => {
                  const { worktree: _previous, ...launchPolicy } =
                    definition.launchPolicy;
                  saveLaunchPolicy(
                    branch === null
                      ? launchPolicy
                      : {
                          ...launchPolicy,
                          worktree: { enabled: true, branch },
                        },
                  );
                }}
                onWorktreeBranchPendingChange={setWorktreeBranchPending}
              />
            ) : null}
          </TaskMonitorSettingsSection>
        )}
        {(showReview || showReviewerRuntime) && (
          <TaskMonitorSettingsSection
            title="Review"
            optional
            explanation="Require a review of each task's work before it counts as done. With Agent decides, the Task Monitor chooses when to ask for one."
            testId="task-monitor-review"
          >
            {showReview && (
              <TaskMonitorReviewModeControl
                value={definition.launchPolicy.terminalSupervision.mode}
                disabled={!editableSetup || isSavingLaunchConfiguration}
                onChange={(mode) => {
                  const {
                    reviewRuntime: savedReviewRuntime,
                    ...terminalSupervision
                  } = definition.launchPolicy.terminalSupervision;
                  // A Review runtime applies only to required Review, so leaving it
                  // drops the choice. Turning Review on with none saved starts from
                  // the user's last Review choice.
                  const reviewRuntime =
                    mode === TaskMonitorReviewMode.RequireReview
                      ? (savedReviewRuntime ??
                        (showReviewerRuntime
                          ? rememberedTaskMonitorRuntime(
                              TASK_MONITOR_REVIEW_SURFACE_ID,
                              selectedMachineId,
                            )
                          : null))
                      : null;
                  saveLaunchPolicy({
                    ...definition.launchPolicy,
                    terminalSupervision: reviewRuntime
                      ? { ...terminalSupervision, mode, reviewRuntime }
                      : { ...terminalSupervision, mode },
                  });
                }}
              />
            )}
            {showReviewerRuntime &&
            definition.launchPolicy.terminalSupervision.mode ===
              TaskMonitorReviewMode.RequireReview ? (
              <>
                <TaskMonitorRuntimeGroup
                  label="Reviewer runs on"
                  testId="task-monitor-review-runtime"
                  memorySurfaceId={TASK_MONITOR_REVIEW_SURFACE_ID}
                  visibleRuntimeFields={reviewerFields}
                  value={
                    definition.launchPolicy.terminalSupervision.reviewRuntime ??
                    null
                  }
                  catalogSource={catalogSource}
                  editable={editableSetup}
                  isSaving={isSavingLaunchConfiguration}
                  onSave={onSaveReviewRuntime}
                  onClear={() => onSaveReviewRuntime(null)}
                  onBusyChange={setIsSavingSetting}
                  defaultLabel="Each task's session"
                />
                {editableSetup ? (
                  <Typography variant="caption" color="text.secondary">
                    Optional. Defaults to each task&apos;s own session; the
                    review runs inside that session.
                  </Typography>
                ) : null}
              </>
            ) : null}
          </TaskMonitorSettingsSection>
        )}
        {editableSetup && settings.has(setting.Guidance) ? (
          <TaskMonitorSettingsSection
            title="Guidance"
            optional
            explanation="Instructions the Task Monitor follows for the whole run."
            testId="task-monitor-guidance-section"
          >
            <TaskMonitorGuidanceSetting
              placeholder={`Guidance for the ${words.monitor} (optional)`}
              note={
                monitorKind?.fixedAgentMode === "test_runner"
                  ? "Leave empty to use your Playwright setup as it is."
                  : "Leave empty to use the monitor's default guidance."
              }
              startMessage={startMessage}
              onChangeStartMessage={onChangeStartMessage}
            />
          </TaskMonitorSettingsSection>
        ) : null}
        {editableSetup && monitorKind?.fixedAgentMode === "test_runner" && (
          <TestMonitorFreshnessSettings
            organizationId={organizationId}
            projectId={projectId}
            nodes={nodes}
            onSave={onSaveTestDecisions}
          />
        )}
        {launchPolicyError ? (
          <Alert
            severity="error"
            data-testid="task-monitor-launch-policy-error"
          >
            {launchPolicyError}
          </Alert>
        ) : null}
      </Stack>
    </>
  );
  const coordinatorContent = !usesCoordinator ? null : coordinator.loading ? (
    <Stack alignItems="center" spacing={2} sx={{ py: 8 }}>
      <CircularProgress />
      <Typography color="text.secondary">
        Loading coordinator conversation…
      </Typography>
    </Stack>
  ) : coordinator.errorMessage ? (
    <Alert severity="error" sx={{ m: 2 }}>
      {coordinator.errorMessage}
    </Alert>
  ) : coordinatorSession && coordinatorConversationId ? (
    <AgentConversationView
      organizationId={organizationId}
      projectId={projectId}
      agentSessionId={coordinatorSession.id}
      conversationId={coordinatorConversationId}
      taskMonitorId={monitorId}
      conversationFormResolver={answeringFormResolver}
      buildReplyMessage={(text) => {
        const agentInput = {
          monitorId,
          userMessage: text.trim(),
          cause: "CONTINUE",
          correlationId: crypto.randomUUID(),
          promptType: "task_monitor",
        } satisfies UserMessageDataTaskMonitor;

        return {
          projectId: toOpenApiProjectId(projectId),
          conversationId: toOpenApiConversationId(coordinatorConversationId),
          type: MessageType.User,
          data: buildUserMessageData({
            agentInput: buildAgentInput(agentInput),
          }),
        };
      }}
      onStopRun={stopCoordinatorRun}
      stoppingRun={isStoppingCoordinator}
      scrollable
    />
  ) : settingUp ? null : setup ? (
    <Alert severity="info" sx={{ m: 2 }}>
      Starting the Task Monitor. The coordinator conversation will appear here
      shortly.
    </Alert>
  ) : (
    <Alert severity="warning" sx={{ m: 2 }}>
      The coordinator conversation could not be loaded after the monitor
      started.
    </Alert>
  );

  const railMarker = (
    node: TaskMonitorProjectedNode | null,
    testId: string,
    label: string,
    color: string,
  ) =>
    node ? (
      <Box
        component="span"
        data-testid={testId}
        data-task-id={node.taskId}
        title={`${label}: ${taskLabel(nodes, node.taskId)}`}
        sx={{
          width: 24,
          height: 24,
          mt: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "50%",
          bgcolor: color,
          color: "common.white",
          fontSize: "0.75rem",
          fontWeight: 700,
        }}
      >
        <span aria-hidden>{node.position + 1}</span>
        <Box component="span" sx={visuallyHidden}>
          {label}: {taskLabel(nodes, node.taskId)}
        </Box>
      </Box>
    ) : null;

  const stepsColumn = tasksOpen
    ? !sessionOpen && !monitorOpen && !followUpsOpen
      ? "minmax(0, 1fr)"
      : setup
        ? "minmax(0, 1fr)"
        : "minmax(0, 28%)"
    : "44px";

  return (
    <TaskMonitorResponsePresentationContext.Provider value={handleAnswered}>
      <Stack
        spacing={2}
        data-status={status.kind}
        data-testid="task-monitor-workspace"
        sx={{ height: "100%", minHeight: 0 }}
      >
        <TaskMonitorCapsuleButtons
          monitorId={monitorId}
          name={monitorName}
          lifecycle={startAgentSessions ? state.lifecycle : null}
          capsule={state.capsule}
          onCommand={runCommand}
          onOpenMonitor={openMonitor}
        />
        <Stack
          direction="row"
          spacing={2}
          alignItems="center"
          sx={{ flexShrink: 0, flexWrap: "wrap", rowGap: 1 }}
        >
          <Box data-testid="task-monitor-pane-control">
            <PaneToggle
              ariaLabel="Workspace panes"
              compactBelow={SIDE_BY_SIDE_BREAKPOINT}
              segments={state.panes.map((button) => ({
                value: button.pane,
                label:
                  button.pane === "tasks" && resultsPane
                    ? words.itemsTitle
                    : button.pane === "monitor" && resultsPane
                      ? setup
                        ? words.monitor
                        : "Results"
                      : button.label,
                count:
                  button.pane === "followUps" ? openFollowUpCount : undefined,
                disabledReason: button.disabledReason,
              }))}
              visibleValues={state.panes
                .filter((button) => button.open)
                .map((button) => button.pane)}
              onChange={(visible) => {
                if (compactLayout) {
                  choosePanes({}, visible[0]);
                  return;
                }
                const changed = state.panes.find(
                  (button) => button.open !== visible.includes(button.pane),
                );
                if (changed) {
                  choosePanes({ [changed.pane]: !changed.open }, null);
                }
              }}
            />
          </Box>
          {!resultsPane && (
            <TaskMonitorActiveTaskLine state={state} nodes={nodes} />
          )}
        </Stack>
        <TaskMonitorStatusBanner state={state} />
        {status.kind === "running" && usageLimitWait ? (
          <TaskMonitorUsageLimitCard
            wait={usageLimitWait}
            paused={status.paused}
            taskLabel={taskLabel(nodes, usageLimitWait.taskId)}
            disabledReason={usageLimitDisabledReason}
            onCommand={(command) => {
              // Resuming a paused monitor binds its coordinator like the header Resume.
              if (command === "RESUME" && status.paused) {
                runCommand("RESUME");
                return;
              }
              void onUsageLimitCommand(command);
            }}
          />
        ) : null}
        {coordinatorError || operationalErrorMessage ? (
          <Alert severity="error" data-testid="task-monitor-start-error">
            {coordinatorError ?? operationalErrorMessage}
          </Alert>
        ) : null}
        {commandOutcome ? (
          <TaskMonitorCommandOutcomeAlert outcome={commandOutcome} />
        ) : null}
        {followUpDiscussions.unsaved.map(({ key, agentSessionId }) => (
          <Alert
            key={key}
            severity="error"
            data-testid="follow-up-discussion-record-error"
            data-agent-session-id={agentSessionId}
            action={
              <Stack direction="row" spacing={1}>
                <Button
                  color="inherit"
                  size="small"
                  data-testid="follow-up-discussion-record-retry"
                  onClick={() => followUpDiscussions.retry(key)}
                >
                  Try again
                </Button>
                <Button
                  color="inherit"
                  size="small"
                  data-testid="follow-up-discussion-record-dismiss"
                  onClick={() => followUpDiscussions.dismiss(key)}
                >
                  Dismiss
                </Button>
              </Stack>
            }
          >
            A discussion started from follow-ups, but the follow-ups could not
            be linked to it, so they will not show it.
          </Alert>
        ))}
        <Box
          data-testid="task-monitor-workspace-layout"
          sx={{
            display: { xs: "block", lg: "grid" },
            gridTemplateColumns: {
              lg: `${stepsColumn} ${monitorOpen ? "minmax(0, 1fr)" : "0px"} ${sessionOpen ? "minmax(0, 1fr)" : "0px"} ${followUpsOpen ? "minmax(0, 1fr)" : "0px"}`,
            },
            flex: 1,
            height: "100%",
            minHeight: 0,
          }}
        >
          <Paper
            variant="outlined"
            data-testid="task-monitor-steps-surface"
            data-open={tasksOpen || undefined}
            sx={{
              display: {
                xs: tasksOpen ? "flex" : "none",
                lg: "flex",
              },
              flexDirection: "column",
              position: "relative",
              minWidth: 0,
              minHeight: 0,
              height: "100%",
              overflow: "hidden",
            }}
          >
            <Stack
              data-testid="task-monitor-steps-rail"
              alignItems="center"
              sx={{
                display: { xs: "none", lg: tasksOpen ? "none" : "flex" },
                pt: 1.5,
              }}
            >
              <Typography
                variant="overline"
                aria-hidden
                sx={{ writingMode: "vertical-rl", color: "text.secondary" }}
              >
                {results ? "Results" : "Tasks"}
              </Typography>
              {railMarker(
                activeNode,
                "task-monitor-rail-active-task",
                "Active task",
                "primary.main",
              )}
              {waitingNode && waitingNode !== activeNode
                ? railMarker(
                    waitingNode,
                    "task-monitor-rail-waiting-task",
                    "Waiting on your judgment",
                    "warning.main",
                  )
                : null}
            </Stack>
            <Box
              sx={{
                display: { xs: "flex", lg: tasksOpen ? "flex" : "none" },
                flex: 1,
                minHeight: 0,
                flexDirection: "column",
              }}
            >
              {startAgentSessions &&
                monitorKind &&
                !monitorFinished &&
                (setup ||
                  (monitorKind.allowAddingAfterStart &&
                    (savedStatus === WorkStatus.Active ||
                      savedStatus === WorkStatus.OnHold))) && (
                  <TaskMonitorAddItems
                    organizationId={organizationId}
                    projectId={projectId}
                    kind={monitorKind}
                    definition={definition}
                    disabled={isSavingLaunchConfiguration}
                    catalogSource={catalogSource}
                    onAppend={onAppendItem}
                  />
                )}
              {(definition.executionPlan.some((node) => node.outcome) ||
                nodeActions.length > 0) && (
                <TaskMonitorNodeOutcomes
                  display={display}
                  organizationId={organizationId}
                  projectId={projectId}
                  monitorId={monitorId}
                  machineId={
                    currentExecution
                      ? (retainedMonitor?.ownerMachineId ?? null)
                      : null
                  }
                  definition={definition}
                  nodes={nodes}
                  actions={currentExecution ? nodeActions : []}
                  doneWithFailures={
                    snapshot?.execution.lifecycle === "DONE_WITH_FAILURES"
                  }
                />
              )}
              {monitorKind &&
              monitorShowsVerdicts(display) &&
              nodes.length + excludedNodes.length > 0 ? (
                <TaskMonitorVerdictList
                  organizationId={organizationId}
                  projectId={projectId}
                  kind={monitorKind}
                  display={display}
                  definition={definition}
                  nodes={nodes}
                  excludedNodes={excludedNodes}
                  onSetTaskIncluded={
                    editableSetup && !monitorHasStarted(definition)
                      ? onSetTaskIncluded
                      : null
                  }
                  phase={displayPhase}
                  finished={finished}
                  selectedTaskId={choices.clickedTaskId}
                  onSelectTask={selectNode}
                  taskSetup={taskSetup}
                  header={
                    setup || displayPhase === "paused" ? applyToUnstarted : null
                  }
                />
              ) : (
                <TaskMonitorStepsPane
                  nodes={nodes}
                  excludedNodes={excludedNodes}
                  order={fullTaskOrder(definition)}
                  onSetTaskIncluded={
                    editableSetup && !monitorHasStarted(definition)
                      ? onSetTaskIncluded
                      : null
                  }
                  results={results}
                  organizationId={organizationId}
                  projectId={projectId}
                  activeTaskId={activeTaskId}
                  waitingTaskId={state.waitingTaskId}
                  usageLimitTaskId={usageLimitWait?.taskId ?? null}
                  selectedTaskId={choices.clickedTaskId}
                  onSelectTask={selectNode}
                  taskSetup={taskSetup}
                  header={applyToUnstarted}
                />
              )}
            </Box>
          </Paper>

          <Paper
            ref={monitorRef}
            tabIndex={-1}
            variant="outlined"
            data-testid="task-monitor-coordinator-pane"
            data-open={monitorOpen || undefined}
            inert={!monitorOpen}
            sx={{
              display: {
                xs: monitorOpen ? "flex" : "none",
                lg: "flex",
              },
              visibility: { lg: monitorOpen ? "visible" : "hidden" },
              // Space belongs to the open pane, so a closed one leaves no gap.
              ml: { lg: monitorOpen ? PANE_GAP : 0 },
              flexDirection: "column",
              minWidth: 0,
              minHeight: 0,
              height: "100%",
              overflowY: "auto",
            }}
          >
            {setup ? settingsContent : null}
            {editableSetup ? (
              <Box sx={{ px: 2, pb: `${ACTIONS_CAPSULE_CLEARANCE}px` }}>
                <TaskMonitorReadyToStart
                  readiness={readiness}
                  words={words}
                  directRun={
                    !usesCoordinator && monitorKind?.fixedAgentMode
                      ? {
                          modeLabel:
                            FIXED_MODE_LABELS[monitorKind.fixedAgentMode],
                          failureLabel: display
                            ? monitorVerdictLabel(display, "FAILED")
                            : "failed",
                          leavesStatus:
                            monitorKind.start?.type === "NO_STATUS_CHANGE" &&
                            monitorKind.acceptance?.type === "NO_STATUS_CHANGE",
                        }
                      : null
                  }
                  machineSelected={selectedMachineId !== null}
                  hasTasks={nodes.length > 0}
                  startDisabled={!state.lifecycle?.enabled}
                  onStart={() => runCommand("START")}
                />
              </Box>
            ) : null}
            {monitorKind &&
            !usesCoordinator &&
            monitorShowsVerdicts(display) &&
            !setup ? (
              <TaskMonitorRunSummary
                organizationId={organizationId}
                projectId={projectId}
                kind={monitorKind}
                display={display}
                definition={definition}
                nodes={nodes}
                phase={displayPhase}
                finished={finished}
              />
            ) : (
              coordinatorContent
            )}
          </Paper>

          <Paper
            variant="outlined"
            data-testid="task-monitor-inspector-pane"
            data-open={sessionOpen || undefined}
            inert={!sessionOpen}
            sx={{
              display: {
                xs: sessionOpen ? "flex" : "none",
                lg: "flex",
              },
              visibility: { lg: sessionOpen ? "visible" : "hidden" },
              ml: { lg: sessionOpen ? PANE_GAP : 0 },
              flexDirection: "column",
              minWidth: 0,
              minHeight: 0,
              height: "100%",
              overflow: "hidden",
            }}
          >
            {sessionNode ? (
              <Box sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
                <TaskMonitorInspectorView
                  organizationId={organizationId}
                  projectId={projectId}
                  monitorId={monitorId}
                  monitorStatus={savedStatus}
                  node={sessionNode}
                />
              </Box>
            ) : (
              <>
                <Alert
                  severity="info"
                  data-testid="task-monitor-inspector-empty-selection"
                  sx={{ m: 2 }}
                >
                  {sessionButton?.disabledReason}
                </Alert>
              </>
            )}
          </Paper>

          <Paper
            variant="outlined"
            data-testid="task-monitor-follow-ups-pane"
            data-open={followUpsOpen || undefined}
            inert={!followUpsOpen}
            sx={{
              display: {
                xs: followUpsOpen ? "flex" : "none",
                lg: "flex",
              },
              visibility: { lg: followUpsOpen ? "visible" : "hidden" },
              ml: { lg: followUpsOpen ? PANE_GAP : 0 },
              flexDirection: "column",
              minWidth: 0,
              minHeight: 0,
              height: "100%",
              overflowY: "auto",
            }}
          >
            <TaskMonitorFollowUpsPane
              projectId={projectId}
              followUps={followUps}
              nodes={nodes}
              key={monitorId}
              organizationId={organizationId}
              monitorId={monitorId}
              windowActions={{
                Discuss: setSessionFollowUps,
                "Create Bug": (items) =>
                  setWorkItemRequest({ type: "BUG", followUps: items }),
                "Create Task": (items) =>
                  setWorkItemRequest({ type: "STANDARD", followUps: items }),
              }}
              onResolve={onResolveFollowUp}
              discussionsFor={followUpDiscussions.discussionsFor}
              runProposals={runProposals}
              onReview={setReviewProposalId}
            />
          </Paper>
        </Box>
        {reviewProposalId && (
          <RunProposalReviewDialog
            organizationId={organizationId}
            projectId={projectId}
            proposalId={reviewProposalId}
            onClose={() => setReviewProposalId(null)}
          />
        )}
        {sessionFollowUps && (
          <FollowUpSessionDialog
            organizationId={organizationId}
            projectId={projectId}
            monitorId={monitorId}
            followUps={sessionFollowUps}
            linkedSessionIds={linkedSessionIds}
            monitorMachineId={selectedMachineId}
            onStarted={(agentSessionId) =>
              followUpDiscussions.record(
                agentSessionId,
                sessionFollowUps.map(({ id }) => id),
              )
            }
            onClose={() => setSessionFollowUps(null)}
          />
        )}
        {workItemRequest && (
          <FollowUpWorkItemDialog
            organizationId={organizationId}
            projectId={projectId}
            monitorId={monitorId}
            request={workItemRequest}
            followUps={followUps}
            nodes={nodes}
            onLink={onLinkFollowUps}
            onClose={() => setWorkItemRequest(null)}
          />
        )}
      </Stack>
    </TaskMonitorResponsePresentationContext.Provider>
  );
};

const visuallyHidden = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
} as const;
