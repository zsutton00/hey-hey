import { Paper, Stack, Typography } from "@mui/material";
import groupBy from "lodash/groupBy.js";
import {
  type TaskMonitorExecutionDefinition,
  type WorkItemTypeMonitorKind,
  type WorkItemTypeMonitorKindDisplay,
} from "../../api";
import {
  monitorFellShort,
  monitorNodeStates,
  monitorProgressSummary,
  monitorRunCounts,
  monitorRunSummary,
  monitorShortfallSummary,
  monitorSuiteSummary,
} from "./monitorKindDisplay";
import { useMonitorSuites } from "./useMonitorSuites";
import type { MonitorPhase } from "./monitorKindDisplay";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

/** A run's counts, generated from the verdict meanings its kind declares. */
export function TaskMonitorRunSummary({
  organizationId,
  projectId,
  kind,
  display,
  definition,
  nodes,
  phase,
  finished,
}: {
  organizationId: string;
  projectId: string;
  kind: WorkItemTypeMonitorKind;
  display: WorkItemTypeMonitorKindDisplay;
  definition: TaskMonitorExecutionDefinition;
  nodes: readonly TaskMonitorProjectedNode[];
  phase: MonitorPhase;
  finished: boolean;
}) {
  const groups = useMonitorSuites({ organizationId, projectId, kind, nodes });
  const states = monitorNodeStates({ definition, nodes, phase, finished });
  const verdicts = states.map((state) => state.verdict);
  const fellShort = monitorFellShort(display, verdicts);
  const verdictByTaskId = new Map(
    states.map((state) => [state.node.taskId, state.verdict]),
  );
  // A suite can hold several separate stretches of the run; it gets one row.
  const stretches = groups.flatMap((group) =>
    group.suite ? [{ ...group, suite: group.suite }] : [],
  );
  const suites = Object.values(
    groupBy(stretches, (stretch) => stretch.suite.id),
  ).map((ofSuite) => ({
    ...ofSuite[0].suite,
    nodes: ofSuite.flatMap((stretch) => stretch.nodes),
  }));

  return (
    <Stack spacing={1.5} sx={{ p: 2 }} data-testid="task-monitor-results">
      <Typography variant="h6" component="h2">
        Results
      </Typography>
      <Paper variant="outlined" sx={{ p: 1.5 }}>
        <Typography
          variant="subtitle1"
          fontWeight={600}
          data-testid="task-monitor-run-summary"
        >
          {!finished
            ? monitorProgressSummary(
                display,
                verdicts,
                states.flatMap((state) =>
                  state.pending ? [state.pending] : [],
                ),
              )
            : fellShort
              ? monitorShortfallSummary(display, verdicts)
              : monitorRunSummary(display, verdicts)}
        </Typography>
        {finished && fellShort ? (
          <Typography
            variant="body2"
            color="text.secondary"
            data-testid="task-monitor-run-counts"
          >
            {monitorRunCounts(display, verdicts)}.
          </Typography>
        ) : null}
      </Paper>
      {suites.length > 0 ? (
        <Paper variant="outlined" sx={{ p: 1.5 }}>
          <Typography variant="subtitle2">By suite</Typography>
          {suites.map((suite) => (
            <Typography
              key={suite.id}
              variant="body2"
              data-testid="task-monitor-suite-result"
            >
              {suite.name}:{" "}
              {monitorSuiteSummary(
                display,
                suite.nodes.map(
                  (node) => verdictByTaskId.get(node.taskId) ?? null,
                ),
              )}
            </Typography>
          ))}
        </Paper>
      ) : null}
    </Stack>
  );
}
