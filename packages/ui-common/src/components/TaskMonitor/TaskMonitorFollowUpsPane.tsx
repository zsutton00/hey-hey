import groupBy from "lodash/groupBy.js";
import uniq from "lodash/uniq.js";
import ChatBubbleOutlineIcon from "@mui/icons-material/ChatBubbleOutline";
import {
  Alert,
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Chip,
  Link,
  Menu,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import { Fragment, useEffect, useState } from "react";
import {
  TaskMonitorFollowUpKind,
  TaskMonitorFollowUpState,
  type TaskMonitorFollowUp,
  type TaskMonitorFollowUpAddedEvidence,
} from "../../api";
import { usePathService } from "../../contexts";
import { useProposal } from "../../data/hooks/useProposal";
import { useUsers } from "../../data/hooks/useUsers";
import { extractErrorCode, getErrorMessage } from "../../utils/errorUtils";
import { getProposalDisplayTitle } from "../ProposalDispatchers/getProposalDisplayTitle";
import { isCreateTaskUpdates } from "../ProposalDispatchers/types";
import { SelectionBar, type SelectionAction } from "../SelectionBar";
import {
  followUpEvidenceEntries,
  followUpSourceTaskIds,
} from "./followUpSources";
import { FOLLOW_UP_KIND_LABELS } from "./followUpWorkItemDraft";
import {
  isSelectableFollowUp,
  type TaskMonitorFollowUpResolutionRequest,
} from "./resolveTaskMonitorFollowUp";
import { StartedSessionMenuItem } from "../FollowOnSession/StartedSessions";
import type { FollowUpDiscussion } from "./useFollowUpDiscussions";
import type { RunProposal, RunProposals } from "./useRunProposals";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";
import { useProjectAccess } from "../ProjectAccess";

type ResolutionTarget = { id: string } | { ids: readonly string[] };
export type FollowUpResolutionInput = ResolutionTarget &
  Pick<TaskMonitorFollowUpResolutionRequest, "state" | "resolutionNote">;

/** Group key for open follow-ups that came from more than one Task; never a Task id. */
const SEVERAL_TASKS = "several-tasks";

const WINDOW_ACTIONS = ["Discuss", "Create Bug", "Create Task"] as const;
type WindowAction = (typeof WINDOW_ACTIONS)[number];

export interface TaskMonitorFollowUpsPaneProps {
  organizationId: string;
  projectId: string;
  monitorId: string;
  followUps: readonly TaskMonitorFollowUp[];
  nodes: readonly TaskMonitorProjectedNode[];
  windowActions: Partial<
    Record<WindowAction, (followUps: readonly TaskMonitorFollowUp[]) => void>
  >;
  onResolve: (resolution: FollowUpResolutionInput) => Promise<void>;
  /** The sessions started about a follow-up with Discuss, newest first. */
  discussionsFor: (followUpId: string) => readonly FollowUpDiscussion[];
  /** Pending proposals from the run's task sessions. */
  runProposals: RunProposals;
  onReview: (proposalId: string) => void;
}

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

function ProposedFollowUp({
  organizationId,
  projectId,
  proposalId,
}: {
  organizationId: string;
  projectId: string;
  proposalId: string;
}) {
  const pathService = usePathService();
  const { proposal } = useProposal(organizationId, projectId, proposalId);
  const type =
    proposal && isCreateTaskUpdates(proposal) ? proposal.updates.type : null;
  const label =
    type === "BUG" ? "Bug proposed" : type ? "Task proposed" : "Proposed";

  return (
    <Chip
      component="a"
      clickable
      href={pathService.proposal({ projectId, proposalId })}
      size="small"
      color="info"
      label={label}
      data-testid="task-monitor-follow-up-proposed"
    />
  );
}

/**
 * The card's one discussion control: Discuss until the follow-up has been
 * discussed, then Open discussion. One discussion opens directly; several open
 * a menu, newest first. While the follow-up is open, a Start new discussion
 * choice stays available.
 */
function DiscussionButton({
  organizationId,
  projectId,
  discussions,
  onDiscuss,
  disabled,
  color,
}: {
  organizationId: string;
  projectId: string;
  discussions: readonly FollowUpDiscussion[];
  onDiscuss?: () => void;
  disabled: boolean;
  color: "inherit" | "primary";
}) {
  const pathService = usePathService();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [only] = discussions;
  const buttonSx = { minWidth: 0, px: 1 };

  if (!only) {
    return onDiscuss ? (
      <Button
        size="small"
        color={color}
        startIcon={<ChatBubbleOutlineIcon />}
        disabled={disabled}
        onClick={onDiscuss}
        sx={buttonSx}
        data-testid="task-monitor-follow-up-discuss"
      >
        Discuss
      </Button>
    ) : null;
  }

  const single = discussions.length === 1;
  const menu = (
    <Menu
      anchorEl={anchor}
      open={anchor !== null}
      onClose={() => setAnchor(null)}
      slotProps={{ list: { "aria-label": "Discussions about this follow-up" } }}
      data-testid="task-monitor-follow-up-discussions"
    >
      {single
        ? null
        : discussions.map((discussion) => (
            <StartedSessionMenuItem
              key={discussion.agentSessionId}
              organizationId={organizationId}
              projectId={projectId}
              session={discussion}
              testId="task-monitor-follow-up-discussion"
            />
          ))}
      {onDiscuss ? (
        <MenuItem
          disabled={disabled}
          onClick={() => {
            setAnchor(null);
            onDiscuss();
          }}
          data-testid="task-monitor-follow-up-new-discussion"
        >
          Start new discussion
        </MenuItem>
      ) : null}
    </Menu>
  );

  if (single) {
    return (
      <>
        <Button
          size="small"
          color={color}
          startIcon={<ChatBubbleOutlineIcon />}
          component="a"
          href={pathService.agentSession({
            projectId,
            agentSessionId: only.agentSessionId,
          })}
          sx={buttonSx}
          data-testid="task-monitor-follow-up-open-discussion"
          data-count={1}
        >
          Open discussion
        </Button>
        {onDiscuss ? (
          <>
            <Button
              size="small"
              color={color}
              aria-label="More discussion options"
              aria-haspopup="menu"
              onClick={(event) => setAnchor(event.currentTarget)}
              sx={{ minWidth: 0, px: 0.5 }}
              data-testid="task-monitor-follow-up-discussion-options"
            >
              <ExpandMoreIcon fontSize="small" />
            </Button>
            {menu}
          </>
        ) : null}
      </>
    );
  }

  return (
    <>
      <Button
        size="small"
        color={color}
        startIcon={<ChatBubbleOutlineIcon />}
        endIcon={<ExpandMoreIcon />}
        aria-haspopup="menu"
        aria-expanded={anchor ? true : undefined}
        onClick={(event) => setAnchor(event.currentTarget)}
        sx={buttonSx}
        data-testid="task-monitor-follow-up-open-discussion"
        data-count={discussions.length}
      >
        Open discussion
      </Button>
      {menu}
    </>
  );
}

function ProposalCard({
  projectId,
  entry: { proposal, taskId },
  taskName,
  onReview,
}: {
  projectId: string;
  entry: RunProposal;
  taskName: string | null;
  onReview: () => void;
}) {
  const pathService = usePathService();

  return (
    <Box
      component="article"
      data-testid="task-monitor-proposal"
      data-proposal-id={proposal.id}
      sx={{
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        p: 1.5,
        bgcolor: "background.paper",
      }}
    >
      <Stack
        direction="row"
        useFlexGap
        gap={0.5}
        flexWrap="wrap"
        alignItems="flex-start"
      >
        <Chip size="small" color="secondary" label="Proposal" />
        <Box sx={{ flex: "1 1 8rem", minWidth: 0, overflowWrap: "anywhere" }}>
          <Typography
            variant="body2"
            sx={{ fontWeight: 600 }}
            data-testid="task-monitor-proposal-title"
          >
            {getProposalDisplayTitle(proposal)}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            From{" "}
            {taskName ? (
              <Link href={pathService.task({ projectId, taskId })}>
                {taskName}
              </Link>
            ) : (
              "a task that is unavailable"
            )}
          </Typography>
        </Box>
        <Button
          size="small"
          onClick={onReview}
          sx={{ minWidth: 0, py: 0, px: 1 }}
          data-testid="task-monitor-proposal-review"
        >
          Review
        </Button>
      </Stack>
    </Box>
  );
}

function FollowUpCard({
  organizationId,
  projectId,
  followUp,
  taskName,
  disabled,
  selected,
  onSelect,
  actions,
  onDiscuss,
  discussions,
  resolver,
  resolverLoading,
}: {
  organizationId: string;
  projectId: string;
  followUp: TaskMonitorFollowUp;
  discussions: readonly FollowUpDiscussion[];
  taskName: (taskId: string) => string | null;
  disabled: boolean;
  selected: boolean;
  onSelect: (checked: boolean) => void;
  actions: readonly SelectionAction[];
  onDiscuss?: () => void;
  resolver: string | null;
  resolverLoading: boolean;
}) {
  const { startAgentSessions } = useProjectAccess();
  const pathService = usePathService();
  const open = followUp.state === TaskMonitorFollowUpState.Open;
  const sourceTaskIds = followUpSourceTaskIds(followUp);
  const evidenceEntries = followUpEvidenceEntries(followUp);
  const evidenceHref = (evidence: TaskMonitorFollowUpAddedEvidence) =>
    evidence.messageId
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
        borderColor: selected ? "primary.main" : "divider",
        borderRadius: 1,
        p: 1.5,
        bgcolor: selected
          ? "primary.main"
          : open
            ? "background.paper"
            : "background.default",
        ...(selected
          ? {
              color: "primary.contrastText",
              "& a:not(.MuiChip-root)": { color: "inherit" },
            }
          : {}),
      }}
    >
      <Stack
        direction="row"
        useFlexGap
        gap={0.5}
        flexWrap="wrap"
        alignItems="flex-start"
      >
        {startAgentSessions && (
          <Checkbox
            size="small"
            checked={selected}
            disabled={disabled || !isSelectableFollowUp(followUp)}
            onChange={(_, checked) => onSelect(checked)}
            slotProps={{
              input: { "aria-label": `Select ${followUp.summary}` },
            }}
            sx={{
              p: 0.25,
              ...(selected
                ? { "&.Mui-checked": { color: "primary.contrastText" } }
                : {}),
            }}
            data-testid="task-monitor-follow-up-checkbox"
          />
        )}
        <Chip
          size="small"
          color={KIND_COLORS[followUp.kind]}
          label={FOLLOW_UP_KIND_LABELS[followUp.kind]}
          data-testid="task-monitor-follow-up-kind"
        />
        <Typography
          variant="body2"
          sx={{
            flex: "1 1 8rem",
            fontWeight: 600,
            minWidth: 0,
            overflowWrap: "anywhere",
          }}
          data-testid="task-monitor-follow-up-summary"
        >
          {followUp.summary}
        </Typography>
        {open ? (
          followUp.proposalId ? (
            <ProposedFollowUp
              organizationId={organizationId}
              projectId={projectId}
              proposalId={followUp.proposalId}
            />
          ) : null
        ) : (
          <Chip
            size="small"
            color="default"
            label={STATE_LABELS[followUp.state]}
            data-testid="task-monitor-follow-up-state"
          />
        )}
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
          "& dt": { color: selected ? "inherit" : "text.secondary" },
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
          {sourceTaskIds.map((taskId, index) => {
            const name = taskName(taskId);
            return (
              <Fragment key={taskId}>
                {index > 0 ? ", " : null}
                {name ? (
                  <Link
                    href={pathService.task({ projectId, taskId })}
                    data-testid="task-monitor-follow-up-source-task"
                  >
                    {name}
                  </Link>
                ) : (
                  "A task outside this monitor's selection"
                )}
              </Fragment>
            );
          })}
        </dd>
        <dt>Evidence</dt>
        <dd data-testid="task-monitor-follow-up-evidence">
          {evidenceEntries.map((evidence, index) => {
            const href = evidenceHref(evidence);
            const name =
              sourceTaskIds.length > 1 ? taskName(evidence.sourceTaskId) : null;
            return (
              <Box
                key={index}
                data-testid="task-monitor-follow-up-evidence-entry"
              >
                {name ? `${name}: ` : null}
                {evidence.summary}
                {href ? (
                  <>
                    {" · "}
                    <Link
                      href={href}
                      data-testid="task-monitor-follow-up-evidence-link"
                    >
                      {evidence.messageId ? "session message" : "session"}
                    </Link>
                  </>
                ) : null}
              </Box>
            );
          })}
        </dd>
      </Box>
      {open && (
        <Stack
          direction="row"
          useFlexGap
          gap={0.5}
          flexWrap="wrap"
          alignItems="center"
          sx={{ mt: 1 }}
          data-testid="task-monitor-follow-up-actions"
        >
          <DiscussionButton
            organizationId={organizationId}
            projectId={projectId}
            discussions={discussions}
            onDiscuss={onDiscuss}
            disabled={disabled}
            color={selected ? "inherit" : "primary"}
          />
          {actions.map(({ label, onClick, startIcon }) => (
            <Button
              key={label}
              size="small"
              color={selected ? "inherit" : "primary"}
              startIcon={startIcon}
              disabled={disabled || !onClick}
              onClick={onClick}
              sx={{ minWidth: 0, px: 1 }}
              data-testid={
                label === "Mark done"
                  ? "task-monitor-follow-up-done"
                  : label === "Dismiss"
                    ? "task-monitor-follow-up-dismiss"
                    : "task-monitor-follow-up-window-action"
              }
            >
              {label}
            </Button>
          ))}
        </Stack>
      )}
      {!open && (
        <Stack alignItems="flex-start" spacing={0.5} sx={{ mt: 1 }}>
          <DiscussionButton
            organizationId={organizationId}
            projectId={projectId}
            discussions={discussions}
            disabled={disabled}
            color={selected ? "inherit" : "primary"}
          />
          {followUp.convertedItemId && (
            <Link
              href={pathService.task({
                projectId,
                taskId: followUp.convertedItemId,
              })}
              data-testid="task-monitor-follow-up-converted-item"
            >
              Open created item
            </Link>
          )}
          {followUp.resolutionNote && (
            <Typography variant="body2">{followUp.resolutionNote}</Typography>
          )}
          <Typography variant="body2" color="text.secondary">
            {resolver
              ? `Resolved by ${resolver}`
              : resolverLoading
                ? "Loading resolver…"
                : "Resolver unavailable"}
          </Typography>
        </Stack>
      )}
    </Box>
  );
}

export function TaskMonitorFollowUpsPane({
  organizationId,
  projectId,
  monitorId,
  followUps,
  nodes,
  windowActions,
  onResolve,
  discussionsFor,
  runProposals,
  onReview,
}: TaskMonitorFollowUpsPaneProps) {
  const { startAgentSessions } = useProjectAccess();
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [dismissTarget, setDismissTarget] = useState<ResolutionTarget | null>(
    null,
  );
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const open = followUps.filter(
    (followUp) => followUp.state === TaskMonitorFollowUpState.Open,
  );
  const resolved = followUps.filter(
    (followUp) => followUp.state !== TaskMonitorFollowUpState.Open,
  );
  const eligible = open.filter(isSelectableFollowUp);
  const eligibleIds = new Set(eligible.map(({ id }) => id));
  const selected = eligible.filter(({ id }) => selectedIds.includes(id));
  const severalTasks = open.filter(
    (followUp) => followUpSourceTaskIds(followUp).length > 1,
  );
  const { proposals } = runProposals;
  const followUpsByTask = groupBy(
    open.filter((followUp) => !severalTasks.includes(followUp)),
    (followUp) => followUp.sourceTaskId,
  );
  const proposalsByTask = groupBy(proposals, (entry) => entry.taskId);
  const taskIds = uniq([
    ...Object.keys(followUpsByTask),
    ...Object.keys(proposalsByTask),
  ]);
  const groupList = [
    ...(severalTasks.length > 0
      ? [
          {
            key: SEVERAL_TASKS,
            title: "Several Tasks",
            items: severalTasks,
            proposed: [],
          },
        ]
      : []),
    ...taskIds.map((taskId) => ({
      key: taskId,
      title: sourceTaskName(nodes, taskId) ?? "Source task unavailable",
      items: followUpsByTask[taskId] ?? [],
      proposed: proposalsByTask[taskId] ?? [],
    })),
  ];
  // Emptiness is only claimed once the proposals are known.
  const nothingWaiting =
    open.length === 0 &&
    proposals.length === 0 &&
    !runProposals.isLoading &&
    !runProposals.errorMessage;
  const { data: members, isLoading: membersLoading } = useUsers(
    organizationId,
    {
      enabled: resolved.some(({ resolvedBy }) => Boolean(resolvedBy)),
    },
  );

  useEffect(() => {
    setSelectedIds((current) => {
      const remaining = current.filter((id) =>
        followUps.some((item) => item.id === id && isSelectableFollowUp(item)),
      );
      return remaining.length === current.length ? current : remaining;
    });
  }, [followUps]);

  async function resolve(resolution: FollowUpResolutionInput) {
    setErrorMessage(null);
    setSaving(true);
    try {
      await onResolve(resolution);
      setDismissTarget(null);
    } catch (error) {
      const message = getErrorMessage(
        error,
        "The follow-ups could not be saved.",
      );
      const ids =
        "ids" in resolution ? resolution.ids.join(", ") : resolution.id;
      console.error(
        `Task Monitor ${monitorId}: resolving follow-ups ${ids} as ${resolution.state} failed (${extractErrorCode(error) ?? "no error code"}): ${message}`,
      );
      setErrorMessage(message);
    } finally {
      setSaving(false);
    }
  }

  function actionsFor(
    items: readonly TaskMonitorFollowUp[],
    target: ResolutionTarget,
  ): SelectionAction[] {
    if (!startAgentSessions) {
      return [];
    }

    const actions = WINDOW_ACTIONS.map((label): SelectionAction => {
      const openWindow = windowActions[label];
      return {
        label,
        startIcon: label === "Discuss" ? <ChatBubbleOutlineIcon /> : undefined,
        onClick:
          !saving &&
          openWindow &&
          items.length > 0 &&
          items.every(isSelectableFollowUp)
            ? () => openWindow(items)
            : undefined,
      };
    });
    actions.push({
      label: "Dismiss",
      onClick:
        saving || items.length === 0
          ? undefined
          : () => {
              setErrorMessage(null);
              setNote("");
              setDismissTarget(target);
            },
    });
    return actions;
  }

  function card(
    followUp: TaskMonitorFollowUp,
    actions: readonly SelectionAction[],
    onDiscuss?: () => void,
  ) {
    const resolver = members.find(
      ({ userId }) => userId === followUp.resolvedBy,
    )?.user?.name;
    return (
      <FollowUpCard
        key={followUp.id}
        organizationId={organizationId}
        projectId={projectId}
        followUp={followUp}
        taskName={(taskId) => sourceTaskName(nodes, taskId)}
        disabled={saving}
        selected={
          eligibleIds.has(followUp.id) && selectedIds.includes(followUp.id)
        }
        onSelect={(checked) =>
          setSelectedIds((ids) =>
            checked
              ? [...ids, followUp.id]
              : ids.filter((id) => id !== followUp.id),
          )
        }
        actions={actions}
        onDiscuss={onDiscuss}
        discussions={discussionsFor(followUp.id)}
        resolver={resolver ?? null}
        resolverLoading={membersLoading}
      />
    );
  }

  const alert = errorMessage && (
    <Alert severity="error" data-testid="task-monitor-follow-up-error">
      {errorMessage}
    </Alert>
  );

  return (
    <Stack spacing={1.5} sx={{ p: 2 }} data-testid="task-monitor-follow-ups">
      <Typography variant="h6">Follow-ups</Typography>
      {!dismissTarget && alert}
      {runProposals.errorMessage && (
        <Alert severity="error" data-testid="task-monitor-proposals-error">
          {runProposals.errorMessage}
        </Alert>
      )}
      {!nothingWaiting ? null : followUps.length === 0 ? (
        <Typography
          color="text.secondary"
          data-testid="task-monitor-follow-ups-empty"
        >
          No follow-ups. Checks the monitor could not run, problems it found
          that did not block a task and proposals waiting for your review will
          appear here.
        </Typography>
      ) : (
        <Typography
          color="text.secondary"
          data-testid="task-monitor-follow-ups-none-open"
        >
          Nothing is left open.
        </Typography>
      )}
      {startAgentSessions && (
        <SelectionBar
          selectedCount={selected.length}
          selectableCount={eligible.length}
          onToggleAll={() =>
            setSelectedIds(
              selected.length === eligible.length
                ? []
                : eligible.map(({ id }) => id),
            )
          }
          actions={actionsFor(selected, { ids: selected.map(({ id }) => id) })}
        />
      )}
      {groupList.map(({ key, title, items, proposed }) => (
        <Stack
          key={key}
          spacing={1}
          component="section"
          data-testid="task-monitor-follow-up-group"
          data-group={key}
        >
          <Typography component="h3" variant="subtitle2">
            {title} · {items.length + proposed.length} open
          </Typography>
          {items.map((item) => {
            const itemActions = actionsFor([item], { id: item.id });
            const discuss = itemActions.find(
              ({ label }) => label === "Discuss",
            );
            return card(
              item,
              !startAgentSessions
                ? []
                : [
                    ...itemActions.filter(({ label }) => label !== "Discuss"),
                    {
                      label: "Mark done",
                      onClick: () =>
                        void resolve({
                          id: item.id,
                          state: TaskMonitorFollowUpState.Done,
                        }),
                    },
                  ],
              discuss?.onClick,
            );
          })}
          {proposed.map((entry) => (
            <ProposalCard
              key={entry.proposal.id}
              projectId={projectId}
              entry={entry}
              taskName={sourceTaskName(nodes, entry.taskId)}
              onReview={() => onReview(entry.proposal.id)}
            />
          ))}
        </Stack>
      ))}
      {resolved.length > 0 && (
        <Accordion
          disableGutters
          elevation={0}
          variant="outlined"
          data-testid="task-monitor-follow-ups-resolved"
        >
          <AccordionSummary expandIcon={<ExpandMoreIcon />}>
            Resolved ({resolved.length})
          </AccordionSummary>
          <AccordionDetails>
            <Stack spacing={1}>{resolved.map((item) => card(item, []))}</Stack>
          </AccordionDetails>
        </Accordion>
      )}
      <Dialog
        open={dismissTarget !== null}
        onClose={saving ? undefined : () => setDismissTarget(null)}
        fullWidth
        maxWidth="xs"
        aria-labelledby="task-monitor-dismiss-title"
        data-testid="task-monitor-dismiss-dialog"
      >
        <DialogTitle id="task-monitor-dismiss-title">
          {dismissTarget &&
          "ids" in dismissTarget &&
          dismissTarget.ids.length > 1
            ? `Dismiss ${dismissTarget.ids.length} follow-ups`
            : "Dismiss follow-up"}
        </DialogTitle>
        <Box
          component="form"
          onSubmit={(event) => {
            event.preventDefault();
            if (dismissTarget && !saving) {
              const resolutionNote = note.trim();
              void resolve({
                ...dismissTarget,
                state: TaskMonitorFollowUpState.Dismissed,
                ...(resolutionNote ? { resolutionNote } : {}),
              });
            }
          }}
        >
          <DialogContent>
            {alert}
            <TextField
              autoFocus
              fullWidth
              size="small"
              label="Reason (optional)"
              value={note}
              disabled={saving}
              onChange={(event) => setNote(event.target.value)}
              data-testid="task-monitor-dismiss-reason"
            />
          </DialogContent>
          <DialogActions>
            <Button
              onClick={() => setDismissTarget(null)}
              disabled={saving}
              data-testid="task-monitor-dismiss-cancel"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              color="error"
              variant="contained"
              disabled={saving}
              data-testid="task-monitor-dismiss-confirm"
            >
              Dismiss
            </Button>
          </DialogActions>
        </Box>
      </Dialog>
    </Stack>
  );
}
