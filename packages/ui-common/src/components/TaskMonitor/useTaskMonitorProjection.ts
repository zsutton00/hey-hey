import type { TaskResponseDto } from "../../api/api";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AgentSessionStatus,
  UpdateTaskResultStatus,
  WorkStatus,
  type AgentSessionDto,
  type ApplyTaskMonitorUnstartedLaunchConfigurationResponseDto,
  type TaskMonitorLaunchPolicy,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorExecutionNodeLaunchConfiguration,
  type TaskMonitorRuntimeSelection,
  WorkItemSectionRevisionConflictCode,
} from "../../api";
import { tasksClient, unifiedApiClient } from "../../clients/serviceClients";
import { extractErrorCode, getErrorMessage } from "../../utils/errorUtils";
import {
  linkTaskMonitorFollowUps,
  resolveTaskMonitorFollowUp,
  type TaskMonitorFollowUpResolutionRequest,
} from "./resolveTaskMonitorFollowUp";
import { agentSessionListQueryOptions } from "../../data/collections/agentSessions";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import { useAgentSessions, useWorkItem, useWorkItems } from "../../data/hooks";
import { parseTaskMonitorExecutionDefinition } from "./taskMonitorSchema";
import { excludeTask, includeTask } from "./taskMonitorSelection";

const TASK_MONITOR_TYPE = "TASK_MONITOR";
/** How often a save is reapplied when another writer saved first. */
const MAX_DEFINITION_SAVE_ATTEMPTS = 3;
const EXECUTION_DEFINITION_SECTION = "executionDefinition";

export type TaskMonitorProjectedTask =
  { kind: "loaded"; task: WorkItemResponseDto } | { kind: "missing" };

/**
 * A linked session's read is scoped to that session: "loading" and "failed"
 * never hold up the rest of the workspace once it has loaded.
 */
export type TaskMonitorProjectedSession =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "loaded"; session: AgentSessionDto }
  | { kind: "failed" }
  | { kind: "missing" };

export type TaskMonitorNodeVisualStatus =
  "idle" | "active" | "blocked" | "completed" | "stopped" | "errored";

export interface TaskMonitorProjectedNode {
  position: number;
  taskId: string;
  dependsOnTaskIds: readonly string[];
  isCursor: boolean;
  task: TaskMonitorProjectedTask;
  session: TaskMonitorProjectedSession;
  visualStatus: TaskMonitorNodeVisualStatus;
  launchConfiguration: TaskMonitorExecutionNodeLaunchConfiguration;
}

export interface UseTaskMonitorProjectionOptions {
  organizationId: string;
  projectId: string;
  monitorId: string;
}

export interface UseTaskMonitorProjectionResult {
  monitor: WorkItemResponseDto | null;
  definition: TaskMonitorExecutionDefinition | null;
  /** The tasks the run will start; tasks that are not included are not here. */
  nodes: readonly TaskMonitorProjectedNode[];
  /** Tasks left out of the run, kept so they can be included again before Start. */
  excludedNodes: readonly TaskMonitorProjectedNode[];
  isLoading: boolean;
  isFetched: boolean;
  errorMessage: string | null;
  isSavingLaunchConfiguration: boolean;
  /** True while the selected tasks (and their Services) are read again. */
  isRefreshingTasks: boolean;
  refreshTasks: () => Promise<unknown>;
  reconcileAfterCommand: () => Promise<void>;
  appendItem: (
    taskId: string,
    configuration: TaskMonitorExecutionNodeLaunchConfiguration,
  ) => Promise<void>;
  saveLaunchConfiguration: (
    taskId: string,
    configuration: TaskMonitorExecutionNodeLaunchConfiguration,
  ) => Promise<void>;
  /** Includes or leaves out a task before Start; its own setup is kept either way. */
  setTaskIncluded: (taskId: string, included: boolean) => Promise<void>;
  saveTestDecisions: (
    decisions: Map<
      string,
      Pick<
        TaskMonitorExecutionNodeLaunchConfiguration,
        "testFreshnessAction" | "acceptedFreshnessRevision"
      >
    >,
  ) => Promise<void>;
  saveCoordinatorRuntime: (
    runtime: TaskMonitorRuntimeSelection,
  ) => Promise<void>;
  saveReviewRuntime: (
    runtime: TaskMonitorRuntimeSelection | null,
  ) => Promise<void>;
  /** Saves monitor-wide launch policy (Review mode, shared worktree) before Start. */
  saveLaunchPolicy: (launchPolicy: TaskMonitorLaunchPolicy) => Promise<void>;
  /** Points open follow-ups at the proposal made from them. */
  linkFollowUps: (ids: readonly string[], proposalId: string) => Promise<void>;
  /** Marks one open follow-up Done or Dismissed; nothing else on the monitor changes. */
  resolveFollowUp: (
    resolution: TaskMonitorFollowUpResolutionRequest,
  ) => Promise<void>;
  /**
   * Replaces the launch configuration on every task without a session. The
   * server decides which tasks are unstarted and changes all of them or none.
   */
  applyToUnstartedTasks: (
    configuration: TaskMonitorExecutionNodeLaunchConfiguration,
  ) => Promise<ApplyTaskMonitorUnstartedLaunchConfigurationResponseDto>;
}

const unique = (values: readonly string[]): string[] => [...new Set(values)];

const executionDefinitionSection = (monitor: WorkItemResponseDto) =>
  monitor.sections?.find(
    (section) => section.key === EXECUTION_DEFINITION_SECTION,
  );

const executionDefinitionContent = (
  monitor: WorkItemResponseDto,
): string | null =>
  executionDefinitionSection(monitor)?.materializedMarkdown ?? null;

const parseMonitorDefinition = (
  monitor: WorkItemResponseDto,
): TaskMonitorExecutionDefinition => {
  if (monitor.type !== TASK_MONITOR_TYPE) {
    throw new Error("This work item is not a Task Monitor.");
  }
  const content = executionDefinitionContent(monitor);
  if (!content) {
    throw new Error("The Task Monitor has no execution definition.");
  }
  return parseTaskMonitorExecutionDefinition(content);
};

const linkedSessionIds = (
  definition: TaskMonitorExecutionDefinition,
): string[] =>
  unique(
    definition.executionPlan.flatMap((node) =>
      node.agentSessionId ? [node.agentSessionId] : [],
    ),
  );

const taskStatusToVisualStatus = (
  status: TaskResponseDto["status"],
): TaskMonitorNodeVisualStatus => {
  switch (status) {
    case WorkStatus.Active:
    case WorkStatus.Verifying:
      return "active";
    case WorkStatus.OnHold:
    case WorkStatus.Blocked:
      return "blocked";
    case WorkStatus.Completed:
      return "completed";
    case WorkStatus.Cancelled:
    case WorkStatus.Archived:
    case WorkStatus.Superseded:
      return "stopped";
    case WorkStatus.Generated:
    case WorkStatus.Backlog:
    case WorkStatus.Ready:
    case WorkStatus.Refining:
    case WorkStatus.RefiningDescription:
    case WorkStatus.RefiningDetails:
    case WorkStatus.RefiningAcceptanceCriteria:
    case WorkStatus.GeneratingDescription:
    case WorkStatus.GeneratingDetails:
    case WorkStatus.GeneratingDescriptionAndDetails:
    case WorkStatus.GeneratingAcceptanceCriteria:
    case WorkStatus.GeneratingAll:
    default:
      return "idle";
  }
};

const sessionStatusToVisualStatus = (
  status: AgentSessionStatus,
): TaskMonitorNodeVisualStatus => {
  switch (status) {
    case AgentSessionStatus.NotStarted:
      return "idle";
    case AgentSessionStatus.InProgress:
      return "active";
    case AgentSessionStatus.Completed:
      return "completed";
    case AgentSessionStatus.Errored:
      return "errored";
  }
};

const visualStatusFor = (
  task: TaskMonitorProjectedTask,
  session: TaskMonitorProjectedSession,
): TaskMonitorNodeVisualStatus => {
  if (
    task.kind === "missing" ||
    session.kind === "missing" ||
    session.kind === "failed"
  ) {
    return "errored";
  }
  if (session.kind === "loaded") {
    return sessionStatusToVisualStatus(session.session.status);
  }
  return taskStatusToVisualStatus(task.task.status);
};

export const useTaskMonitorProjection = ({
  organizationId,
  projectId,
  monitorId,
}: UseTaskMonitorProjectionOptions): UseTaskMonitorProjectionResult => {
  const enabled = Boolean(organizationId && projectId && monitorId);
  const monitorQuery = useWorkItem(organizationId, "task", monitorId, {
    projectId,
    enabled,
  });
  const queryClient = useQueryClient();
  const [isSavingLaunchConfiguration, setIsSavingLaunchConfiguration] =
    useState(false);

  const parsed = useMemo(() => {
    const monitor = monitorQuery.workItem;
    if (!monitor) return { definition: null, errorMessage: null };
    try {
      return {
        definition: parseMonitorDefinition(monitor),
        errorMessage: null,
      };
    } catch (error) {
      return {
        definition: null,
        errorMessage:
          error instanceof Error
            ? error.message
            : "The execution definition could not be read.",
      };
    }
  }, [monitorQuery.workItem]);

  const taskIds = useMemo(
    () =>
      unique([
        ...(parsed.definition?.executionPlan.map((node) => node.taskId) ?? []),
        ...(parsed.definition?.excludedTasks?.map((entry) => entry.taskId) ??
          []),
      ]),
    [parsed.definition],
  );
  const sessionIds = useMemo(
    () => (parsed.definition ? linkedSessionIds(parsed.definition) : []),
    [parsed.definition],
  );
  const tasksQuery = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    {
      taskIds,
      includeServiceRelations: true,
      enabled: enabled && taskIds.length > 0 && !parsed.errorMessage,
    },
  );
  const sessionsQuery = useAgentSessions(organizationId, projectId, {
    ids: sessionIds,
    enabled: enabled && sessionIds.length > 0 && !parsed.errorMessage,
  });

  // A newly linked session changes the read, so the previous sessions are
  // kept until it answers instead of disappearing while it loads.
  const retainedSessions = useRef(new Map<string, AgentSessionDto>());
  const sessionsById = useMemo(() => {
    const current = new Map(
      sessionsQuery.agentSessions.map((session) => [session.id, session]),
    );
    const merged = sessionsQuery.isFetched
      ? current
      : new Map([...retainedSessions.current, ...current]);
    retainedSessions.current = merged;
    return merged;
  }, [sessionsQuery.agentSessions, sessionsQuery.isFetched]);
  const sessionsRead = sessionsQuery.error
    ? "failed"
    : sessionsQuery.isFetched
      ? "settled"
      : "loading";
  const sessionsReadOnce = useRef(false);
  if (sessionsQuery.isFetched) {
    sessionsReadOnce.current = true;
  }

  const nodes = useMemo<readonly TaskMonitorProjectedNode[]>(() => {
    const tasksById = new Map(
      tasksQuery.workItems.map((task) => [task.id, task]),
    );
    return (parsed.definition?.executionPlan ?? []).map((node, position) => {
      const canonicalTask = tasksById.get(node.taskId);
      const task: TaskMonitorProjectedTask = canonicalTask
        ? { kind: "loaded", task: canonicalTask }
        : { kind: "missing" };
      const canonicalSession = node.agentSessionId
        ? sessionsById.get(node.agentSessionId)
        : null;
      const session: TaskMonitorProjectedSession = !node.agentSessionId
        ? { kind: "none" }
        : canonicalSession
          ? { kind: "loaded", session: canonicalSession }
          : sessionsRead === "settled"
            ? { kind: "missing" }
            : { kind: sessionsRead };
      return {
        position,
        taskId: node.taskId,
        dependsOnTaskIds: node.dependsOnTaskIds,
        isCursor: position === parsed.definition?.cursor,
        task,
        session,
        visualStatus:
          node.outcome?.status === "BLOCKED"
            ? "blocked"
            : node.outcome?.status === "FAILED"
              ? "errored"
              : visualStatusFor(task, session),
        launchConfiguration: node.launchConfiguration,
      };
    });
  }, [parsed.definition, sessionsById, sessionsRead, tasksQuery.workItems]);

  const excludedNodes = useMemo<readonly TaskMonitorProjectedNode[]>(() => {
    const tasksById = new Map(
      tasksQuery.workItems.map((task) => [task.id, task]),
    );
    return (parsed.definition?.excludedTasks ?? []).map((entry) => {
      const canonicalTask = tasksById.get(entry.taskId);
      const task: TaskMonitorProjectedTask = canonicalTask
        ? { kind: "loaded", task: canonicalTask }
        : { kind: "missing" };
      return {
        position: entry.position,
        taskId: entry.taskId,
        dependsOnTaskIds: entry.dependsOnTaskIds,
        isCursor: false,
        task,
        session: { kind: "none" },
        visualStatus: visualStatusFor(task, { kind: "none" }),
        launchConfiguration: entry.launchConfiguration,
      };
    });
  }, [parsed.definition, tasksQuery.workItems]);

  const tasksRequired = Boolean(parsed.definition && taskIds.length > 0);
  // Only the first session read holds the workspace; later reads, and any
  // read failure, show in the linked session's own pane.
  const sessionsHoldWorkspace = Boolean(
    parsed.definition && sessionIds.length > 0 && !sessionsReadOnce.current,
  );
  const loadError = monitorQuery.error ?? tasksQuery.error;
  useEffect(() => {
    if (sessionsQuery.error) {
      console.error(
        `Task Monitor ${monitorId}: reading linked sessions failed: ${getErrorMessage(sessionsQuery.error, "unknown error")}`,
        sessionsQuery.error,
      );
    }
  }, [monitorId, sessionsQuery.error]);
  const reconcileAfterCommand = useCallback(async (): Promise<void> => {
    const refreshedMonitor = await monitorQuery.refetch();
    if (!refreshedMonitor) {
      throw new Error("The canonical Task Monitor could not be refreshed.");
    }

    const refreshedDefinition = parseMonitorDefinition(refreshedMonitor);
    const refreshedSessionIds = linkedSessionIds(refreshedDefinition);
    if (refreshedSessionIds.length === 0) return;

    // A fresh read even when cached: the command may have changed sessions.
    await queryClient.fetchQuery({
      ...agentSessionListQueryOptions(organizationId, projectId, {
        ids: refreshedSessionIds,
      }),
      staleTime: 0,
    });
  }, [monitorQuery, organizationId, projectId, queryClient]);
  /**
   * Every writer saves the whole execution definition, so each save names the
   * revision it was read at. When another writer saved first (the monitor
   * recording a follow-up, a launch it recorded, or an apply to unstarted
   * tasks), the API refuses the save and the change is reapplied to a fresh
   * read.
   */
  const saveDefinition = useCallback(
    async (
      change: (
        current: TaskMonitorExecutionDefinition,
      ) => TaskMonitorExecutionDefinition,
      maxAttempts = MAX_DEFINITION_SAVE_ATTEMPTS,
      monitorAppendItemId?: string,
    ): Promise<void> => {
      if (!parsed.definition || isSavingLaunchConfiguration) {
        throw new Error("The Task Monitor setup is unavailable.");
      }
      setIsSavingLaunchConfiguration(true);
      try {
        for (let attempt = 1; ; attempt += 1) {
          const latestMonitor = await monitorQuery.refetch();
          if (!latestMonitor) {
            throw new Error(
              "The Task Monitor could not be read before saving.",
            );
          }
          const current = parseMonitorDefinition(latestMonitor);
          const content = change(current);
          if (content === current) {
            return;
          }
          const expectedContentRevision =
            executionDefinitionSection(latestMonitor)?.contentRevision;

          try {
            const response = await unifiedApiClient.updateTask({
              organizationId,
              projectId,
              taskId: monitorId,
              updateTaskDto: {
                ...(monitorAppendItemId === undefined
                  ? {}
                  : { monitorAppendItemId }),
                sections: [
                  {
                    key: EXECUTION_DEFINITION_SECTION,
                    content,
                    expectedContentRevision,
                  },
                ],
              },
            });
            if (
              response.data?.data?.status === UpdateTaskResultStatus.Pending
            ) {
              throw new Error("The monitor update is awaiting approval.");
            }
            break;
          } catch (error) {
            const conflict =
              extractErrorCode(error) ===
              WorkItemSectionRevisionConflictCode.WorkItemSectionRevisionConflict;
            if (!conflict || attempt >= maxAttempts) {
              if (monitorAppendItemId === undefined) {
                throw error;
              }
              // The proposal can still be finishing its Graph write, or the
              // response may have been lost after the plan was saved.
              const saved = await monitorQuery.refetch();
              if (
                !saved ||
                !parseMonitorDefinition(saved).executionPlan.some(
                  (node) => node.taskId === monitorAppendItemId,
                )
              ) {
                throw error;
              }
              console.warn(
                "Task Monitor append request failed after saving the item",
                {
                  monitorId,
                  taskId: monitorAppendItemId,
                  reason: getErrorMessage(
                    error,
                    "The append request was interrupted.",
                  ),
                },
              );
              throw new Error(
                "The item was saved to the monitor. Its link could not be confirmed and may need repair.",
              );
            }
            console.warn(
              `Task Monitor ${monitorId}: saving the execution definition hit ${WorkItemSectionRevisionConflictCode.WorkItemSectionRevisionConflict} on attempt ${String(attempt)}; reapplying to a fresh read.`,
            );
          }
        }
        await monitorQuery.refetch();
      } finally {
        setIsSavingLaunchConfiguration(false);
      }
    },
    [
      isSavingLaunchConfiguration,
      monitorId,
      monitorQuery,
      organizationId,
      parsed.definition,
      projectId,
    ],
  );
  const appendItem = useCallback(
    async (
      taskId: string,
      launchConfiguration: TaskMonitorExecutionNodeLaunchConfiguration,
    ) => {
      // A task that was left out comes back in its own place, not appended.
      if (parsed.definition?.excludedTasks?.some((e) => e.taskId === taskId)) {
        await saveDefinition((current) => includeTask(current, taskId));
        return;
      }
      await saveDefinition(
        (current) => {
          if (current.executionPlan.some((node) => node.taskId === taskId)) {
            return current;
          }
          return {
            ...current,
            executionPlan: [
              ...current.executionPlan,
              { taskId, launchConfiguration, dependsOnTaskIds: [] },
            ],
          };
        },
        MAX_DEFINITION_SAVE_ATTEMPTS,
        taskId,
      );
    },
    [parsed.definition, saveDefinition],
  );
  const setTaskIncluded = useCallback(
    (taskId: string, included: boolean): Promise<void> =>
      saveDefinition((current) =>
        included ? includeTask(current, taskId) : excludeTask(current, taskId),
      ),
    [saveDefinition],
  );
  const saveLaunchConfiguration = useCallback(
    (
      taskId: string,
      configuration: TaskMonitorExecutionNodeLaunchConfiguration,
    ): Promise<void> =>
      saveDefinition((current) => {
        const target = current.executionPlan.find(
          (node) => node.taskId === taskId,
        );
        if (target?.agentSessionId) {
          throw new Error(
            "This task's session has already started, so its setup can no longer change.",
          );
        }
        return {
          ...current,
          executionPlan: current.executionPlan.map((node) =>
            node.taskId === taskId
              ? { ...node, launchConfiguration: configuration }
              : node,
          ),
          ...(current.excludedTasks
            ? {
                excludedTasks: current.excludedTasks.map((entry) =>
                  entry.taskId === taskId
                    ? { ...entry, launchConfiguration: configuration }
                    : entry,
                ),
              }
            : {}),
        };
      }),
    [saveDefinition],
  );
  const saveTestDecisions = useCallback(
    (
      decisions: Map<
        string,
        Pick<
          TaskMonitorExecutionNodeLaunchConfiguration,
          "testFreshnessAction" | "acceptedFreshnessRevision"
        >
      >,
    ) =>
      saveDefinition((current) => ({
        ...current,
        executionPlan: current.executionPlan.map((node) => {
          const decision = decisions.get(node.taskId);
          if (!decision || node.agentSessionId) {
            return node;
          }
          return {
            ...node,
            launchConfiguration: { ...node.launchConfiguration, ...decision },
          };
        }),
      })),
    [saveDefinition],
  );
  const saveCoordinatorRuntime = useCallback(
    (runtime: TaskMonitorRuntimeSelection): Promise<void> =>
      saveDefinition((current) => ({
        ...current,
        coordinatorRuntime: runtime,
      })),
    [saveDefinition],
  );
  const saveReviewRuntime = useCallback(
    (runtime: TaskMonitorRuntimeSelection | null): Promise<void> =>
      saveDefinition((current) => {
        const { reviewRuntime: _previous, ...terminalSupervision } =
          current.launchPolicy.terminalSupervision;
        return {
          ...current,
          launchPolicy: {
            ...current.launchPolicy,
            terminalSupervision: runtime
              ? { ...terminalSupervision, reviewRuntime: runtime }
              : terminalSupervision,
          },
        };
      }),
    [saveDefinition],
  );
  const saveLaunchPolicy = useCallback(
    (launchPolicy: TaskMonitorLaunchPolicy): Promise<void> =>
      saveDefinition((current) => ({ ...current, launchPolicy })),
    [saveDefinition],
  );
  const resolveFollowUp = useCallback(
    (resolution: TaskMonitorFollowUpResolutionRequest): Promise<void> =>
      saveDefinition(
        (current) => resolveTaskMonitorFollowUp(current, resolution),
        2,
      ),
    [saveDefinition],
  );
  const linkFollowUps = useCallback(
    (ids: readonly string[], proposalId: string): Promise<void> =>
      saveDefinition((current) =>
        linkTaskMonitorFollowUps(current, ids, proposalId),
      ),
    [saveDefinition],
  );
  const applyToUnstartedTasks = useCallback(
    async (
      configuration: TaskMonitorExecutionNodeLaunchConfiguration,
    ): Promise<ApplyTaskMonitorUnstartedLaunchConfigurationResponseDto> => {
      setIsSavingLaunchConfiguration(true);
      try {
        const response =
          await tasksClient.applyTaskMonitorUnstartedLaunchConfiguration({
            organizationId,
            projectId,
            monitorId,
            taskMonitorExecutionNodeLaunchConfiguration: configuration,
          });
        const result = response.data?.data;
        if (!result) {
          throw new Error(
            "The server did not report which tasks were updated.",
          );
        }
        await monitorQuery.refetch();
        return result;
      } finally {
        setIsSavingLaunchConfiguration(false);
      }
    },
    [monitorId, monitorQuery, organizationId, projectId],
  );
  return {
    monitor: monitorQuery.workItem,
    definition: parsed.definition,
    nodes,
    excludedNodes,
    isLoading:
      enabled &&
      (monitorQuery.isLoading ||
        (tasksRequired && tasksQuery.isLoading) ||
        (sessionsHoldWorkspace && sessionsQuery.isLoading)),
    isFetched:
      !enabled ||
      (monitorQuery.isFetched &&
        (!tasksRequired || tasksQuery.isFetched) &&
        (!sessionsHoldWorkspace ||
          sessionsQuery.isFetched ||
          Boolean(sessionsQuery.error))),
    errorMessage:
      parsed.errorMessage ??
      (loadError ? "Unable to load the Task Monitor execution data." : null),
    isSavingLaunchConfiguration,
    isRefreshingTasks: tasksQuery.isFetching,
    refreshTasks: tasksQuery.refetch,
    reconcileAfterCommand,
    appendItem,
    saveLaunchConfiguration,
    setTaskIncluded,
    saveTestDecisions,
    saveCoordinatorRuntime,
    saveReviewRuntime,
    saveLaunchPolicy,
    resolveFollowUp,
    linkFollowUps,
    applyToUnstartedTasks,
  };
};
