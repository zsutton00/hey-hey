import { Alert, Button, Stack, TextField, Typography } from "@mui/material";
import { useState, type FormEvent } from "react";
import type {
  TaskMonitorContinueCommand,
  TaskMonitorExecutionDefinition,
  TaskMonitorStateProjection,
  SubmitTaskMonitorCommandResponseDto,
} from "../../api";
import { useSubmitTaskMonitorCommand } from "../../data/hooks";
import { TaskMonitorCommandOutcomeAlert } from "./TaskMonitorCommandOutcomeAlert";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

interface Props {
  organizationId: string;
  projectId: string;
  monitorId: string;
  machineId: string | null;
  definition: TaskMonitorExecutionDefinition;
  nodes: readonly TaskMonitorProjectedNode[];
  actions: NonNullable<TaskMonitorStateProjection["nodeActions"]>;
  doneWithFailures: boolean;
}

export function TaskMonitorNodeOutcomes({
  organizationId,
  projectId,
  monitorId,
  machineId,
  definition,
  nodes,
  actions,
  doneWithFailures,
}: Props) {
  const submit = useSubmitTaskMonitorCommand();
  const [draft, setDraft] = useState<{ taskId: string; reason: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [acknowledgement, setAcknowledgement] =
    useState<SubmitTaskMonitorCommandResponseDto | null>(null);
  const markFailed = actions.find((action) => action.kind === "MARK_FAILED");
  const reason =
    draft && draft.taskId === markFailed?.taskId ? draft.reason : "";
  const retryableIds = new Set(
    actions
      .filter((action) => action.kind === "RETRY_FAILED")
      .map((action) => action.taskId),
  );
  const outcomes = definition.executionPlan.filter((node) => node.outcome);
  const failedCount = outcomes.filter(
    (node) => node.outcome?.status === "FAILED",
  ).length;
  const describeNode = (taskId: string) => {
    const node = nodes.find((entry) => entry.taskId === taskId);
    if (node?.task.kind === "loaded") {
      return node.task.task.name;
    }
    return node ? `Item ${node.position + 1}` : "Unavailable item";
  };

  const send = async (command: TaskMonitorContinueCommand) => {
    if (!machineId || submit.isPending) {
      return;
    }
    setAcknowledgement(null);
    setError(null);
    try {
      const result = await submit.mutate({
        organizationId,
        projectId,
        monitorId,
        request: { requestId: crypto.randomUUID(), machineId, command },
      });
      setAcknowledgement(result);
      if (result.status !== "REJECTED" && command.markFailed) {
        setDraft(null);
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "The monitor command failed.",
      );
    }
  };

  const onMarkFailed = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (markFailed && reason.trim()) {
      void send({
        cause: "CONTINUE",
        markFailed: { taskId: markFailed.taskId, reason: reason.trim() },
      });
    }
  };

  return (
    <Stack
      spacing={1}
      data-testid="task-monitor-node-outcomes"
      sx={{ maxHeight: "40%", overflowY: "auto" }}
    >
      {doneWithFailures && (
        <Alert severity="warning">
          Done with {failedCount} failed and {outcomes.length - failedCount}{" "}
          blocked
        </Alert>
      )}
      {outcomes.map(
        ({ taskId, outcome }) =>
          outcome && (
            <Stack key={taskId} direction="row" alignItems="center" spacing={1}>
              <Typography variant="body2">
                {describeNode(taskId)}{" "}
                {outcome.status === "FAILED"
                  ? `failed. ${outcome.reason}`
                  : `was blocked by ${describeNode(outcome.failedTaskId)}. ${outcome.reason}`}
              </Typography>
              {retryableIds.has(taskId) && (
                <Button
                  data-testid="task-monitor-retry-failed-node"
                  disabled={!machineId || submit.isPending}
                  onClick={() =>
                    void send({ cause: "CONTINUE", retryTaskId: taskId })
                  }
                >
                  Retry
                </Button>
              )}
            </Stack>
          ),
      )}
      {markFailed && (
        <Stack
          key={markFailed.taskId}
          component="form"
          onSubmit={onMarkFailed}
          direction="row"
          spacing={1}
        >
          <TextField
            data-testid="task-monitor-node-failure-reason"
            label={`Reason to fail ${describeNode(markFailed.taskId)}`}
            value={reason}
            onChange={(event) =>
              setDraft({
                taskId: markFailed.taskId,
                reason: event.target.value,
              })
            }
            slotProps={{ htmlInput: { maxLength: 5000 } }}
            size="small"
          />
          <Button
            type="submit"
            data-testid="task-monitor-mark-node-failed"
            disabled={!machineId || submit.isPending || !reason.trim()}
          >
            Mark as failed
          </Button>
        </Stack>
      )}
      {error && <Alert severity="error">{error}</Alert>}
      {acknowledgement && (
        <TaskMonitorCommandOutcomeAlert outcome={acknowledgement} />
      )}
    </Stack>
  );
}
