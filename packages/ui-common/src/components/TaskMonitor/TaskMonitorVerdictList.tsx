import { TestFreshnessIndicator } from "./TestFreshnessIndicator";
import { ButtonBase, Button, Chip, Stack, Typography } from "@mui/material";
import { useState, type ReactNode } from "react";
import {
  WorkItemTypeMonitorVerdictMeaning,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorExecutionNodeLaunchConfiguration,
  type WorkItemTypeMonitorKind,
  type WorkItemTypeMonitorKindDisplay,
} from "../../api";
import upperFirst from "lodash/upperFirst.js";
import {
  monitorNodeStates,
  monitorProgressSummary,
  monitorWords,
  type MonitorNodeState,
} from "./monitorKindDisplay";
import {
  TaskMonitorLatestResult,
  TaskMonitorNodeReport,
} from "./TaskMonitorVerdictEvidence";
import {
  TaskMonitorTaskSetup,
  type TaskMonitorTaskSetupContext,
} from "./TaskMonitorTaskSetup";
import { useMonitorSuites } from "./useMonitorSuites";
import type { MonitorPhase } from "./monitorKindDisplay";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

const CHIP_COLORS = {
  [WorkItemTypeMonitorVerdictMeaning.Success]: "success",
  [WorkItemTypeMonitorVerdictMeaning.Failure]: "error",
  [WorkItemTypeMonitorVerdictMeaning.NeedsAttention]: "warning",
  [WorkItemTypeMonitorVerdictMeaning.Blocked]: "default",
} as const;

const runtimeKey = (
  configuration: TaskMonitorExecutionNodeLaunchConfiguration,
): string =>
  [
    configuration.provider,
    configuration.model,
    configuration.reasoningEffort,
    configuration.fastMode ?? false,
  ].join("|");

/** The runtime most nodes use, which stands for the run-wide choice. */
const sharedRuntimeKey = (
  nodes: readonly TaskMonitorProjectedNode[],
): string | undefined => {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    const key = runtimeKey(node.launchConfiguration);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0];
};

export interface TaskMonitorVerdictListProps {
  organizationId: string;
  projectId: string;
  kind: WorkItemTypeMonitorKind;
  display: WorkItemTypeMonitorKindDisplay;
  definition: TaskMonitorExecutionDefinition;
  nodes: readonly TaskMonitorProjectedNode[];
  phase: MonitorPhase;
  finished: boolean;
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  taskSetup: TaskMonitorTaskSetupContext;
  /** Controls that act on the rows below, such as applying one setup to all. */
  header: ReactNode;
}

/**
 * A kind that reports verdicts shows each node as its item's name with what the
 * run came to: no lifecycle status or other work-item fields.
 */
export function TaskMonitorVerdictList({
  organizationId,
  projectId,
  kind,
  display,
  definition,
  nodes,
  phase,
  finished,
  selectedTaskId,
  onSelectTask,
  taskSetup,
  header,
}: TaskMonitorVerdictListProps) {
  const words = monitorWords(display);
  const groups = useMonitorSuites({ organizationId, projectId, kind, nodes });
  const states = monitorNodeStates({ definition, nodes, phase, finished });
  const stateById = new Map(states.map((state) => [state.node.taskId, state]));
  const sharedRuntime = sharedRuntimeKey(nodes);
  const setup = phase === "setup";
  const names = new Map(
    nodes.flatMap((node) =>
      node.task.kind === "loaded"
        ? [[node.taskId, node.task.task.name] as const]
        : [],
    ),
  );

  return (
    <Stack
      spacing={1}
      data-testid="task-monitor-verdict-list"
      sx={{ flex: 1, minHeight: 0, overflowY: "auto", p: 2 }}
    >
      {setup ? (
        <Typography variant="caption" color="text.secondary">
          {nodes.length === 1
            ? `1 ${words.item} will run.`
            : `${nodes.length} ${words.items} will run, one at a time, in this order.`}
        </Typography>
      ) : !finished ? (
        <Typography variant="body2" data-testid="task-monitor-run-progress">
          {monitorProgressSummary(
            display,
            states.map((state) => state.verdict),
            states.flatMap((state) => (state.pending ? [state.pending] : [])),
          )}
        </Typography>
      ) : null}
      {header}
      {groups.map((group) => (
        <Stack spacing={1} key={group.nodes[0].taskId}>
          {group.suite ? (
            <Typography
              variant="overline"
              component="h4"
              color="text.secondary"
              data-testid="task-monitor-suite-heading"
            >
              {group.suite.name}
            </Typography>
          ) : null}
          {group.nodes.map((node) => {
            const state = stateById.get(node.taskId);
            if (!state) {
              return null;
            }
            const editable =
              taskSetup.editable &&
              node.session.kind === "none" &&
              (setup || phase === "paused");

            return (
              <VerdictRow
                key={node.taskId}
                organizationId={organizationId}
                projectId={projectId}
                display={display}
                state={state}
                setup={setup}
                names={names}
                stateById={stateById}
                selected={node.taskId === selectedTaskId}
                onSelect={() => onSelectTask(node.taskId)}
                runtime={
                  editable ? (
                    <>
                      {node.task.kind === "loaded" &&
                        node.task.task.isTestSuite === false && (
                          <TestFreshnessIndicator
                            organizationId={organizationId}
                            projectId={projectId}
                            taskId={node.taskId}
                          />
                        )}
                      <NodeRuntime
                        node={node}
                        projectId={projectId}
                        taskSetup={taskSetup}
                        ownRuntime={
                          runtimeKey(node.launchConfiguration) !== sharedRuntime
                        }
                        onOpenSession={() => onSelectTask(node.taskId)}
                      />
                    </>
                  ) : null
                }
              />
            );
          })}
        </Stack>
      ))}
    </Stack>
  );
}

/** Rows on the run-wide runtime stay short; their editor opens on request. */
function NodeRuntime({
  node,
  projectId,
  taskSetup,
  ownRuntime,
  onOpenSession,
}: {
  node: TaskMonitorProjectedNode;
  projectId: string;
  taskSetup: TaskMonitorTaskSetupContext;
  ownRuntime: boolean;
  onOpenSession: () => void;
}) {
  const [opened, setOpened] = useState(false);
  if (!ownRuntime && !opened) {
    return (
      <Button
        size="small"
        sx={{ alignSelf: "flex-start" }}
        data-testid="task-monitor-node-runtime-edit"
        onClick={() => setOpened(true)}
      >
        Edit runtime
      </Button>
    );
  }

  return (
    <TaskMonitorTaskSetup
      node={node}
      projectId={projectId}
      setup={taskSetup}
      initiallyEditing={opened}
      onOpenSession={onOpenSession}
    />
  );
}

/** Why a blocked node did not run, naming the node it was waiting on. */
function describeBlocked(
  rootName: string | undefined,
  rootStatus:
    NonNullable<MonitorNodeState["entry"]["outcome"]>["status"] | undefined,
  reason: string,
): string {
  if (rootStatus === "SETUP_NEEDED") {
    return rootName
      ? `Waiting on ${rootName}, which needs setup.`
      : `Waiting on an earlier item that needs setup. ${reason}`;
  }
  return `Blocked by ${rootName ?? "an earlier failure"}. ${reason}`;
}

function VerdictRow({
  organizationId,
  projectId,
  display,
  state,
  setup,
  names,
  stateById,
  selected,
  onSelect,
  runtime,
}: {
  organizationId: string;
  projectId: string;
  display: WorkItemTypeMonitorKindDisplay;
  state: MonitorNodeState;
  setup: boolean;
  names: ReadonlyMap<string, string>;
  stateById: ReadonlyMap<string, MonitorNodeState>;
  selected: boolean;
  onSelect: () => void;
  runtime: ReactNode;
}) {
  const { node, entry, verdict, pending } = state;
  const words = monitorWords(display);
  const declared = display.verdicts.find(
    (candidate) => candidate.verdict === verdict,
  );
  const outcome = entry.outcome;
  const name = names.get(node.taskId);

  return (
    <Stack
      spacing={0.5}
      data-testid="task-monitor-verdict-row"
      data-task-id={node.taskId}
      data-verdict={verdict ?? undefined}
      data-active={selected || undefined}
      sx={{
        p: 1.25,
        border: 1,
        borderRadius: 1,
        borderColor: selected && !setup ? "primary.main" : "divider",
        bgcolor: "background.paper",
      }}
    >
      <Stack direction="row" alignItems="flex-start" spacing={1}>
        <Typography variant="body2" color="text.secondary">
          {node.position + 1}.
        </Typography>
        <ButtonBase
          data-testid="task-monitor-verdict-name"
          onClick={onSelect}
          sx={{ flex: 1, justifyContent: "flex-start", textAlign: "left" }}
        >
          <Typography variant="body2" color={name ? undefined : "error"}>
            {name ?? `This ${words.item} could not be loaded.`}
          </Typography>
        </ButtonBase>
        {setup ? (
          <TaskMonitorLatestResult
            organizationId={organizationId}
            projectId={projectId}
            itemId={node.taskId}
            display={display}
          />
        ) : (
          <Chip
            size="small"
            data-testid="task-monitor-verdict"
            label={declared ? upperFirst(declared.label) : pending}
            color={declared ? CHIP_COLORS[declared.meaning] : "default"}
          />
        )}
      </Stack>
      {outcome ? (
        <Typography
          variant="body2"
          color="text.secondary"
          data-testid="task-monitor-verdict-reason"
        >
          {outcome.status === "BLOCKED"
            ? describeBlocked(
                names.get(outcome.failedTaskId),
                stateById.get(outcome.failedTaskId)?.entry.outcome?.status,
                outcome.reason,
              )
            : outcome.reason}
        </Typography>
      ) : null}
      {!setup &&
      declared &&
      declared.meaning !== WorkItemTypeMonitorVerdictMeaning.Blocked &&
      display.resultReport ? (
        <TaskMonitorNodeReport
          organizationId={organizationId}
          projectId={projectId}
          agentSessionId={entry.agentSessionId ?? null}
          report={display.resultReport}
        />
      ) : null}
      {runtime}
    </Stack>
  );
}
