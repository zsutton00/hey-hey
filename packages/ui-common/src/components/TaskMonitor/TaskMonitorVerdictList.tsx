import { TestFreshnessIndicator } from "./TestFreshnessIndicator";
import {
  ButtonBase,
  Box,
  Button,
  Checkbox,
  Chip,
  Link,
  Stack,
  Typography,
} from "@mui/material";
import { useState, type ReactNode } from "react";
import {
  WorkItemTypeMonitorNodeVerdict,
  WorkItemTypeMonitorVerdictMeaning,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorExecutionNodeLaunchConfiguration,
  type WorkItemTypeMonitorKind,
  type WorkItemTypeMonitorKindDisplay,
} from "../../api";
import upperFirst from "lodash/upperFirst.js";
import { usePathService } from "../../contexts/PathServiceContext";
import { MarkdownRenderer } from "../shared/MarkdownRenderer";
import {
  monitorNodeStates,
  monitorProgressSummary,
  monitorVerdictDisplay,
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
import { fullTaskOrder } from "./taskMonitorSelection";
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
  /** The items the run will start. */
  nodes: readonly TaskMonitorProjectedNode[];
  /** Items left out of the run, shown dimmed in their place. */
  excludedNodes?: readonly TaskMonitorProjectedNode[];
  /** Includes or leaves out an item; null once the monitor can no longer change. */
  onSetTaskIncluded?: ((taskId: string, included: boolean) => void) | null;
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
  excludedNodes = [],
  onSetTaskIncluded = null,
  phase,
  finished,
  selectedTaskId,
  onSelectTask,
  taskSetup,
  header,
}: TaskMonitorVerdictListProps) {
  const words = monitorWords(display);
  const nodesById = new Map(
    [...nodes, ...excludedNodes].map((node) => [node.taskId, node]),
  );
  const orderedNodes = fullTaskOrder(definition).flatMap(({ taskId }) => {
    const node = nodesById.get(taskId);
    return node ? [node] : [];
  });
  const groups = useMonitorSuites({
    organizationId,
    projectId,
    kind,
    nodes: orderedNodes,
  });
  const states = monitorNodeStates({ definition, nodes, phase, finished });
  const stateById = new Map(states.map((state) => [state.node.taskId, state]));
  const sharedRuntime = sharedRuntimeKey(nodes);
  const setup = phase === "setup";
  const names = new Map(
    orderedNodes.flatMap((node) =>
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
              return (
                <ExcludedRow
                  key={node.taskId}
                  node={node}
                  name={names.get(node.taskId)}
                  itemWord={words.item}
                  onSetTaskIncluded={onSetTaskIncluded}
                />
              );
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
                onSetTaskIncluded={onSetTaskIncluded}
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

const includeInputAttributes = (taskId: string, name: string | undefined) => ({
  "aria-label": `Include ${name ?? "this item"}`,
  "data-testid": "task-monitor-task-include",
  "data-task-id": taskId,
});

/** An item left out of the run, kept in its place so it can be brought back. */
function ExcludedRow({
  node,
  name,
  itemWord,
  onSetTaskIncluded,
}: {
  node: TaskMonitorProjectedNode;
  name: string | undefined;
  itemWord: string;
  onSetTaskIncluded: ((taskId: string, included: boolean) => void) | null;
}) {
  return (
    <Stack
      direction="row"
      alignItems="center"
      spacing={1}
      data-testid="task-monitor-verdict-row"
      data-task-id={node.taskId}
      data-included="false"
      sx={{
        p: 1.25,
        border: 1,
        borderStyle: "dashed",
        borderRadius: 1,
        borderColor: "divider",
        bgcolor: "background.default",
      }}
    >
      {onSetTaskIncluded ? (
        <Checkbox
          size="small"
          checked={false}
          onChange={() => onSetTaskIncluded(node.taskId, true)}
          slotProps={{ input: includeInputAttributes(node.taskId, name) }}
          sx={{ p: 0 }}
        />
      ) : null}
      <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
        {name ?? `This ${itemWord} could not be loaded.`}
      </Typography>
      <Chip
        size="small"
        label="Not included"
        data-testid="task-monitor-task-not-included"
        sx={{ bgcolor: "grey.300", color: "text.primary" }}
      />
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
  if (rootStatus === "NOT_RUN") {
    return rootName
      ? `Waiting on ${rootName}, which did not run.`
      : `Waiting on an earlier item that did not run. ${reason}`;
  }
  return `Blocked by ${rootName ?? "an earlier failure"}. ${reason}`;
}

function VerdictRow({
  organizationId,
  projectId,
  display,
  state,
  setup,
  onSetTaskIncluded,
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
  onSetTaskIncluded: ((taskId: string, included: boolean) => void) | null;
  names: ReadonlyMap<string, string>;
  stateById: ReadonlyMap<string, MonitorNodeState>;
  selected: boolean;
  onSelect: () => void;
  runtime: ReactNode;
}) {
  const { node, entry, verdict, pending } = state;
  const words = monitorWords(display);
  const shown = verdict ? monitorVerdictDisplay(display, verdict) : null;
  const notRun = verdict === WorkItemTypeMonitorNodeVerdict.NotRun;
  const paths = usePathService();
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
        {onSetTaskIncluded ? (
          <Checkbox
            size="small"
            checked
            onChange={() => onSetTaskIncluded(node.taskId, false)}
            slotProps={{ input: includeInputAttributes(node.taskId, name) }}
            sx={{ p: 0 }}
          />
        ) : null}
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
            label={shown ? upperFirst(shown.label) : pending}
            color={shown ? CHIP_COLORS[shown.meaning] : "default"}
            variant={notRun ? "outlined" : "filled"}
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
      {outcome?.status === "NOT_RUN" && outcome.step ? (
        <Box data-testid="task-monitor-verdict-step">
          <MarkdownRenderer
            sx={{ typography: "body2", overflowWrap: "anywhere" }}
          >{`**Your step:** ${outcome.step}`}</MarkdownRenderer>
        </Box>
      ) : null}
      {notRun && entry.agentSessionId ? (
        <Link
          variant="body2"
          href={paths.agentSession({
            projectId,
            agentSessionId: entry.agentSessionId,
          })}
          data-testid="task-monitor-not-run-session"
          sx={{ alignSelf: "flex-start" }}
        >
          Open session
        </Link>
      ) : null}
      {!setup &&
      shown &&
      !notRun &&
      shown.meaning !== WorkItemTypeMonitorVerdictMeaning.Blocked &&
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
