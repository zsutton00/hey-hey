import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
import {
  Alert,
  Box,
  Chip,
  IconButton,
  Link,
  Menu,
  MenuItem,
  Stack,
  Typography,
} from "@mui/material";
import { useState } from "react";
import {
  TaskMonitorFollowUpKind,
  TaskMonitorFollowUpState,
  type TaskMonitorFollowUp,
} from "../../api";
import { usePathService } from "../../contexts";
import type { TaskMonitorFollowUpResolution } from "./resolveTaskMonitorFollowUp";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

type ResolvedState = TaskMonitorFollowUpResolution["state"];

export interface TaskMonitorFollowUpsPaneProps {
  projectId: string;
  followUps: readonly TaskMonitorFollowUp[];
  nodes: readonly TaskMonitorProjectedNode[];
  /** The follow-up whose resolution is being saved, if any. */
  resolvingId: string | null;
  errorMessage: string | null;
  onResolve: (followUpId: string, state: ResolvedState) => void;
}

const KIND_LABELS: Record<TaskMonitorFollowUpKind, string> = {
  [TaskMonitorFollowUpKind.ProblemFound]: "Problem found",
  [TaskMonitorFollowUpKind.CheckToRun]: "Check to run",
};

const KIND_COLORS = {
  [TaskMonitorFollowUpKind.ProblemFound]: "error",
  [TaskMonitorFollowUpKind.CheckToRun]: "info",
} as const;

const STATE_LABELS: Record<TaskMonitorFollowUpState, string> = {
  [TaskMonitorFollowUpState.Open]: "Open",
  [TaskMonitorFollowUpState.Done]: "Done",
  [TaskMonitorFollowUpState.Dismissed]: "Dismissed",
  [TaskMonitorFollowUpState.Converted]: "Converted",
};

const sourceTaskName = (
  nodes: readonly TaskMonitorProjectedNode[],
  taskId: string,
): string | null => {
  const node = nodes.find((candidate) => candidate.taskId === taskId);
  return node?.task.kind === "loaded" ? node.task.task.name : null;
};

function FollowUpActions({
  followUp,
  resolving,
  onResolve,
}: {
  followUp: TaskMonitorFollowUp;
  resolving: boolean;
  onResolve: (followUpId: string, state: ResolvedState) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const choose = (state: ResolvedState) => {
    setAnchor(null);
    onResolve(followUp.id, state);
  };

  return (
    <>
      <IconButton
        size="small"
        aria-label="Follow-up actions"
        aria-haspopup="menu"
        disabled={resolving}
        onClick={(event) => setAnchor(event.currentTarget)}
        data-testid="task-monitor-follow-up-actions"
      >
        <MoreHorizIcon fontSize="small" />
      </IconButton>
      <Menu
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
      >
        <MenuItem
          onClick={() => choose(TaskMonitorFollowUpState.Done)}
          data-testid="task-monitor-follow-up-done"
        >
          Mark done
        </MenuItem>
        <MenuItem
          onClick={() => choose(TaskMonitorFollowUpState.Dismissed)}
          data-testid="task-monitor-follow-up-dismiss"
        >
          Dismiss
        </MenuItem>
      </Menu>
    </>
  );
}

function FollowUpCard({
  projectId,
  followUp,
  nodes,
  resolving,
  onResolve,
}: {
  projectId: string;
  followUp: TaskMonitorFollowUp;
  nodes: readonly TaskMonitorProjectedNode[];
  resolving: boolean;
  onResolve: (followUpId: string, state: ResolvedState) => void;
}) {
  const pathService = usePathService();
  const open = followUp.state === TaskMonitorFollowUpState.Open;
  const taskName = sourceTaskName(nodes, followUp.sourceTaskId);
  const { evidence } = followUp;
  const evidenceHref = evidence.messageId
    ? pathService.resolveMessageById({
        projectId,
        messageId: evidence.messageId,
      })
    : evidence.agentSessionId
      ? pathService.agentSession({
          projectId,
          agentSessionId: evidence.agentSessionId,
        })
      : null;

  return (
    <Box
      component="article"
      data-testid="task-monitor-follow-up"
      data-follow-up-id={followUp.id}
      data-state={followUp.state}
      sx={{
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        p: 1.5,
        bgcolor: open ? "background.paper" : "background.default",
      }}
    >
      <Stack direction="row" spacing={1} alignItems="flex-start">
        <Chip
          size="small"
          color={KIND_COLORS[followUp.kind]}
          label={KIND_LABELS[followUp.kind]}
          data-testid="task-monitor-follow-up-kind"
        />
        <Typography
          variant="body2"
          sx={{ flex: 1, fontWeight: 600, minWidth: 0 }}
          data-testid="task-monitor-follow-up-summary"
        >
          {followUp.summary}
        </Typography>
        {open ? (
          followUp.proposalId ? (
            <Chip
              size="small"
              variant="outlined"
              label="Proposed"
              data-testid="task-monitor-follow-up-proposed"
            />
          ) : null
        ) : (
          <Chip
            size="small"
            variant="outlined"
            label={STATE_LABELS[followUp.state]}
            data-testid="task-monitor-follow-up-state"
          />
        )}
        {open ? (
          <FollowUpActions
            followUp={followUp}
            resolving={resolving}
            onResolve={onResolve}
          />
        ) : null}
      </Stack>
      <Box
        component="dl"
        sx={{
          m: 0,
          mt: 1,
          display: "grid",
          gridTemplateColumns: "auto 1fr",
          columnGap: 1.5,
          rowGap: 0.5,
          typography: "body2",
          "& dt": { color: "text.secondary" },
          "& dd": { m: 0 },
        }}
      >
        <dt>Why it didn&apos;t block</dt>
        <dd data-testid="task-monitor-follow-up-why">
          {followUp.whyNotBlocking}
        </dd>
        <dt>What would settle it</dt>
        <dd data-testid="task-monitor-follow-up-settled-by">
          {followUp.settledBy}
        </dd>
        <dt>From</dt>
        <dd data-testid="task-monitor-follow-up-source">
          {taskName ? (
            <Link
              href={pathService.task({
                projectId,
                taskId: followUp.sourceTaskId,
              })}
            >
              {taskName}
            </Link>
          ) : (
            "A task outside this monitor's selection"
          )}
        </dd>
        <dt>Evidence</dt>
        <dd data-testid="task-monitor-follow-up-evidence">
          {evidence.summary}
          {evidenceHref ? (
            <>
              {" · "}
              <Link
                href={evidenceHref}
                data-testid="task-monitor-follow-up-evidence-link"
              >
                {evidence.messageId ? "session message" : "session"}
              </Link>
            </>
          ) : null}
        </dd>
      </Box>
    </Box>
  );
}

/**
 * The follow-ups the monitor recorded: open ones first, each with its kind,
 * what it is, why it did not block, what would settle it, and where it came
 * from. Resolving one changes nothing else on the monitor.
 */
export function TaskMonitorFollowUpsPane({
  projectId,
  followUps,
  nodes,
  resolvingId,
  errorMessage,
  onResolve,
}: TaskMonitorFollowUpsPaneProps) {
  const openFollowUps = followUps.filter(
    (followUp) => followUp.state === TaskMonitorFollowUpState.Open,
  );
  const resolvedFollowUps = followUps.filter(
    (followUp) => followUp.state !== TaskMonitorFollowUpState.Open,
  );

  return (
    <Stack spacing={1.5} sx={{ p: 2 }} data-testid="task-monitor-follow-ups">
      <Typography variant="h6">Follow-ups</Typography>
      {errorMessage ? (
        <Alert severity="error" data-testid="task-monitor-follow-up-error">
          {errorMessage}
        </Alert>
      ) : null}
      {followUps.length === 0 ? (
        <Typography
          color="text.secondary"
          data-testid="task-monitor-follow-ups-empty"
        >
          No follow-ups. Checks the monitor could not run and problems it found
          that did not block a task will appear here.
        </Typography>
      ) : null}
      {followUps.length > 0 && openFollowUps.length === 0 ? (
        <Typography
          color="text.secondary"
          data-testid="task-monitor-follow-ups-none-open"
        >
          Nothing is left open.
        </Typography>
      ) : null}
      {[...openFollowUps, ...resolvedFollowUps].map((followUp) => (
        <FollowUpCard
          key={followUp.id}
          projectId={projectId}
          followUp={followUp}
          nodes={nodes}
          resolving={resolvingId === followUp.id}
          onResolve={onResolve}
        />
      ))}
    </Stack>
  );
}
