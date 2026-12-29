import { Alert, Box, Checkbox, Chip, Stack, Typography } from "@mui/material";
import type { ReactNode } from "react";
import { TaskMonitorResultEvidence } from "./TaskMonitorResultEvidence";
import { EntityListItem, taskAdapter } from "../Entity";
import { needsServiceBeforeStart } from "./taskMonitorStartReadiness";
import {
  TaskMonitorTaskSetup,
  type TaskMonitorTaskSetupContext,
} from "./TaskMonitorTaskSetup";
import type { TaskMonitorOrderedTask } from "./taskMonitorSelection";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

export interface TaskMonitorStepsPaneProps {
  results?: boolean;
  organizationId?: string;
  /** The tasks the run will start. */
  nodes: readonly TaskMonitorProjectedNode[];
  /** Tasks left out of the run, shown dimmed in their place. */
  excludedNodes?: readonly TaskMonitorProjectedNode[];
  /** Every task in its full order, included or not. Defaults to the run's tasks. */
  order?: readonly TaskMonitorOrderedTask[];
  /** Includes or leaves out a task; null once the monitor can no longer change. */
  onSetTaskIncluded?: ((taskId: string, included: boolean) => void) | null;
  projectId: string;
  /** The task the live snapshot says the monitor is working on. */
  activeTaskId: string | null;
  /** The task waiting on the user's judgment. */
  waitingTaskId: string | null;
  /** The task whose session stopped on a provider usage limit. */
  usageLimitTaskId: string | null;
  /** The task the user chose to look at. */
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  /** Each card's own session setup; null where cards show no setup. */
  taskSetup: TaskMonitorTaskSetupContext | null;
  /** Controls that act on the cards below, such as applying one setup to all. */
  header: ReactNode;
}

const includeInputAttributes = (node: TaskMonitorProjectedNode) => ({
  "aria-label": `Include ${
    node.task.kind === "loaded" ? node.task.task.name : "this task"
  }`,
  "data-testid": "task-monitor-task-include",
  "data-task-id": node.taskId,
});

export const TaskMonitorStepsPane = ({
  nodes,
  excludedNodes = [],
  order,
  onSetTaskIncluded = null,
  results = false,
  organizationId,
  projectId,
  activeTaskId,
  waitingTaskId,
  usageLimitTaskId,
  selectedTaskId,
  onSelectTask,
  taskSetup,
  header,
}: TaskMonitorStepsPaneProps) => {
  const cards = (
    order ?? nodes.map((node) => ({ taskId: node.taskId, included: true }))
  ).flatMap(({ taskId, included }) => {
    const node = [...nodes, ...excludedNodes].find(
      (candidate) => candidate.taskId === taskId,
    );
    return node ? [{ node, included }] : [];
  });

  if (cards.length === 0) {
    return (
      <Alert severity="info" data-testid="task-monitor-steps-empty">
        No execution work has been selected.
      </Alert>
    );
  }

  return (
    <Stack
      spacing={1}
      data-testid="task-monitor-steps-pane"
      sx={{ flex: 1, minHeight: 0, overflowY: "auto", p: 2 }}
    >
      {header}
      {cards.map(({ node, included }) => {
        if (node.task.kind === "missing") {
          return (
            <Box key={node.taskId}>
              <Alert
                severity="error"
                data-testid="task-monitor-step-missing"
                data-task-id={node.taskId}
              >
                The canonical selected task could not be loaded. Start stays off
                until it loads.
              </Alert>
              {results && organizationId ? (
                <TaskMonitorResultEvidence
                  organizationId={organizationId}
                  projectId={projectId}
                  node={node}
                />
              ) : null}
            </Box>
          );
        }

        const isActive = node.taskId === activeTaskId;
        const isWaiting = node.taskId === waitingTaskId;
        const isSelected = node.taskId === selectedTaskId;
        const itemProps = taskAdapter.toEntityListItemProps(node.task.task, {
          projectId,
          onClick: () => onSelectTask(node.taskId),
        });

        const needsService =
          included &&
          taskSetup !== null &&
          taskSetup.editable &&
          needsServiceBeforeStart(node);

        return (
          <Box
            key={node.taskId}
            data-testid="task-monitor-task-card"
            data-task-id={node.taskId}
            data-active={isActive || undefined}
            data-waiting={isWaiting || undefined}
            data-selected={isSelected || undefined}
            sx={{
              position: "relative",
              flexShrink: 0,
              mb: 1.5,
              border: isWaiting || isSelected ? 2 : 1,
              borderColor:
                isWaiting || needsService
                  ? "warning.main"
                  : isSelected
                    ? "primary.main"
                    : "divider",
              borderRadius: 1,
              borderStyle: included ? "solid" : "dashed",
              bgcolor: included ? "background.paper" : "background.default",
            }}
          >
            {included ? null : (
              <Chip
                size="small"
                label="Not included"
                data-testid="task-monitor-task-not-included"
                sx={{
                  position: "absolute",
                  top: 8,
                  right: 8,
                  zIndex: 1,
                  bgcolor: "grey.300",
                  color: "text.primary",
                }}
              />
            )}
            {included ? (
              <Box
                component="span"
                aria-label={`Step ${node.position + 1}`}
                data-testid="task-monitor-step-number"
                sx={{
                  position: "absolute",
                  top: -10,
                  left: -10,
                  zIndex: 1,
                  width: 24,
                  height: 24,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  border: 1,
                  borderColor: "divider",
                  borderRadius: "50%",
                  bgcolor: "background.paper",
                  color: "text.secondary",
                  fontSize: "0.75rem",
                  fontWeight: 700,
                  lineHeight: 1,
                  pointerEvents: "none",
                }}
              >
                {node.position + 1}
              </Box>
            ) : null}
            <Box sx={{ display: "flex", alignItems: "flex-start" }}>
              {onSetTaskIncluded ? (
                <Checkbox
                  checked={included}
                  onChange={(event) =>
                    onSetTaskIncluded(node.taskId, event.target.checked)
                  }
                  slotProps={{ input: includeInputAttributes(node) }}
                  sx={{ flexShrink: 0, mt: 0.5 }}
                />
              ) : null}
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <EntityListItem
                  {...itemProps}
                  href={undefined}
                  displayMode="list"
                  statusLeadingAdornment={
                    isActive ? (
                      <Box
                        component="span"
                        aria-label="Active task"
                        data-testid="task-monitor-active-step"
                        sx={{
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          bgcolor: "primary.main",
                          flexShrink: 0,
                        }}
                      />
                    ) : undefined
                  }
                />
                {isWaiting ? (
                  <Typography
                    variant="caption"
                    data-testid="task-monitor-step-waiting"
                    sx={{
                      display: "block",
                      px: 1.25,
                      pb: 1,
                      color: "warning.dark",
                      fontWeight: 600,
                    }}
                  >
                    Waiting on your judgment
                  </Typography>
                ) : null}
                {node.taskId === usageLimitTaskId ? (
                  <Chip
                    size="small"
                    label="Waiting for usage limit"
                    data-testid="task-waiting-chip"
                    sx={{
                      mx: 1.25,
                      mb: 1,
                      bgcolor: "warning.light",
                      color: "warning.contrastText",
                      fontWeight: 600,
                    }}
                  />
                ) : null}
                {taskSetup ? (
                  <Box sx={{ px: 1.25, pb: 1.25 }}>
                    <TaskMonitorTaskSetup
                      node={node}
                      included={included}
                      projectId={projectId}
                      setup={taskSetup}
                      onOpenSession={() => onSelectTask(node.taskId)}
                    />
                  </Box>
                ) : null}
                {results && organizationId ? (
                  <TaskMonitorResultEvidence
                    organizationId={organizationId}
                    projectId={projectId}
                    node={node}
                  />
                ) : null}
              </Box>
            </Box>
          </Box>
        );
      })}
    </Stack>
  );
};
