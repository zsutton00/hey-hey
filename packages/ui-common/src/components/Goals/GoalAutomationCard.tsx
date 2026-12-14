import {
  Alert,
  Box,
  CircularProgress,
  LinearProgress,
  Link,
  Stack,
  Typography,
} from "@mui/material";
import React, { useMemo } from "react";
import { Link as RouterLink } from "react-router-dom";
import {
  AgentEdgeEndpointEntityType,
  AgentEdgeType,
  TaskSortBy,
  TaskSortDir,
  WorkStatus,
  type TaskMonitorExecutionDefinition,
  type WorkItemTypeDefinitionDto,
} from "../../api";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import { useWorkItems } from "../../data/hooks/useWorkItems";
import { useWorkItemTypeDefinitions } from "../../data/hooks/useWorkItemTypes";
import { logger } from "../../utils/logger";
import { isFinishedMeaning } from "../../utils/workItemStatusMeaning";
import { Card } from "../Card";
import { selectUniqueTaskMonitors } from "../Plans/PlanAutomationTab";
import {
  TASK_MONITOR_ROW_LABELS,
  type TaskMonitorRowSignal,
} from "../TaskMonitor/taskMonitorRowSignal";
import { parseTaskMonitorExecutionDefinition } from "../TaskMonitor/taskMonitorSchema";
import { TASK_MONITOR_TYPE_KEY } from "../TaskMonitor/useMonitorKind";
import { useTaskMonitorRowSignals } from "../TaskMonitor/useTaskMonitorRowSignals";

export interface GoalAutomationCardProps {
  organizationId: string;
  projectId: string;
  goalId: string;
  buildMonitorPath: (monitorId: string) => string;
}

const EXECUTION_DEFINITION_SECTION = "executionDefinition";

/** The monitor's saved selection, or null when it is missing or invalid. */
const readDefinition = (
  monitor: WorkItemResponseDto,
): TaskMonitorExecutionDefinition | null => {
  const content = monitor.sections?.find(
    (section) => section.key === EXECUTION_DEFINITION_SECTION,
  )?.materializedMarkdown;
  if (!content) {
    return null;
  }

  try {
    return parseTaskMonitorExecutionDefinition(content);
  } catch (cause) {
    logger.warn("ui", "[GoalAutomationCard] unreadable monitor", {
      monitorId: monitor.id,
      cause: cause instanceof Error ? cause.message : String(cause),
    });
    return null;
  }
};

/** Finished by the meaning the item's own type gives its status. */
const isFinishedTask = (
  task: WorkItemResponseDto,
  definitionsByKey: ReadonlyMap<string, WorkItemTypeDefinitionDto>,
): boolean => {
  if (task.status === WorkStatus.Superseded) {
    return true;
  }
  const meaning = definitionsByKey
    .get(task.type)
    ?.statuses.find((status) => status.name === task.status)?.meaning;
  return isFinishedMeaning(meaning);
};

const stateLabel = (
  signal: TaskMonitorRowSignal | undefined,
): string | null => {
  if (!signal || (signal.kind === "none" && signal.reason === "loading")) {
    return null;
  }
  return signal.kind === "status"
    ? TASK_MONITOR_ROW_LABELS[signal.status]
    : "Not started";
};

const newestFirst = (
  first: WorkItemResponseDto,
  second: WorkItemResponseDto,
): number => (second.createdAt ?? "").localeCompare(first.createdAt ?? "");

/**
 * The Task Monitors started from a goal: exactly the monitors directly
 * related to it, each with its state, progress and a link to open it. A
 * monitor whose saved selection is invalid is still listed, without
 * progress. Renders nothing until the goal has a monitor.
 */
export const GoalAutomationCard: React.FC<GoalAutomationCardProps> = ({
  organizationId,
  projectId,
  goalId,
  buildMonitorPath,
}) => {
  const monitorsQuery = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    {
      taskType: TASK_MONITOR_TYPE_KEY,
      relatedEntityId: goalId,
      relatedEntityType: AgentEdgeEndpointEntityType.Task,
      edgeTypes: [AgentEdgeType.RelatedTo],
      includeSectionKeys: [EXECUTION_DEFINITION_SECTION],
      sortBy: TaskSortBy.CreatedAt,
      sortDir: TaskSortDir.Desc,
      refetchOnMount: true,
    },
  );
  const monitors = useMemo(
    () => selectUniqueTaskMonitors(monitorsQuery.workItems).sort(newestFirst),
    [monitorsQuery.workItems],
  );
  const definitions = useMemo(
    () =>
      new Map(monitors.map((monitor) => [monitor.id, readDefinition(monitor)])),
    [monitors],
  );
  const includedTaskIds = useMemo(
    () => [
      ...new Set(
        [...definitions.values()].flatMap(
          (definition) =>
            definition?.executionPlan.map((node) => node.taskId) ?? [],
        ),
      ),
    ],
    [definitions],
  );
  const tasksQuery = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    {
      taskIds: includedTaskIds,
      enabled: includedTaskIds.length > 0,
    },
  );
  const { workItemTypes } = useWorkItemTypeDefinitions(organizationId, {
    projectId,
  });
  const definitionsByKey = useMemo(
    () =>
      new Map(
        workItemTypes.map(({ definition }) => [definition.key, definition]),
      ),
    [workItemTypes],
  );
  const tasksById = useMemo(
    () => new Map(tasksQuery.workItems.map((task) => [task.id, task])),
    [tasksQuery.workItems],
  );
  const monitorIds = useMemo(
    () => monitors.map((monitor) => monitor.id),
    [monitors],
  );
  const signals = useTaskMonitorRowSignals(
    organizationId,
    projectId,
    monitorIds,
  );

  if (monitorsQuery.error) {
    return (
      <Card title="Automation" dataTestId="goal-automation-card">
        <Alert severity="error" data-testid="goal-automation-error">
          {monitorsQuery.error.message}
        </Alert>
      </Card>
    );
  }

  if (monitorsQuery.isLoading || !monitorsQuery.isFetched) {
    return (
      <Card title="Automation" dataTestId="goal-automation-card">
        <Box
          sx={{ display: "flex", justifyContent: "center", py: 1 }}
          data-testid="goal-automation-loading"
        >
          <CircularProgress size={20} />
        </Box>
      </Card>
    );
  }

  if (monitors.length === 0) {
    return null;
  }

  return (
    <Card title="Automation" dataTestId="goal-automation-card">
      <Stack spacing={1.5} data-testid="goal-automation-list">
        {monitors.map((monitor) => {
          const definition = definitions.get(monitor.id) ?? null;
          const taskIds =
            definition?.executionPlan.map((node) => node.taskId) ?? [];
          const progressKnown =
            definition !== null &&
            taskIds.length > 0 &&
            taskIds.every((taskId) => tasksById.has(taskId));
          const finishedCount = taskIds.filter((taskId) => {
            const task = tasksById.get(taskId);
            return task !== undefined && isFinishedTask(task, definitionsByKey);
          }).length;
          const state = stateLabel(signals[monitor.id]);
          const href = buildMonitorPath(monitor.id);

          return (
            <Stack
              key={monitor.id}
              spacing={0.5}
              data-testid="goal-automation-monitor"
              data-monitor-id={monitor.id}
            >
              <Stack direction="row" spacing={1} alignItems="baseline">
                <Typography
                  variant="body2"
                  fontWeight={600}
                  sx={{ flex: 1, minWidth: 0 }}
                  noWrap
                >
                  {monitor.name}
                </Typography>
                {state && (
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    data-testid="goal-automation-monitor-state"
                  >
                    {state}
                  </Typography>
                )}
                <Link
                  component={RouterLink}
                  to={href}
                  variant="body2"
                  data-testid="goal-automation-monitor-open"
                >
                  Open
                </Link>
              </Stack>
              {monitor.createdAt && (
                <Typography variant="caption" color="text.secondary">
                  {new Date(monitor.createdAt).toLocaleString()}
                </Typography>
              )}
              {progressKnown && (
                <Stack
                  direction="row"
                  spacing={1}
                  alignItems="center"
                  data-testid="goal-automation-monitor-progress"
                >
                  <LinearProgress
                    variant="determinate"
                    value={(finishedCount / taskIds.length) * 100}
                    sx={{ flex: 1, height: 6, borderRadius: 3 }}
                  />
                  <Typography variant="caption" color="text.secondary">
                    {finishedCount} of {taskIds.length} tasks
                  </Typography>
                </Stack>
              )}
            </Stack>
          );
        })}
      </Stack>
    </Card>
  );
};
