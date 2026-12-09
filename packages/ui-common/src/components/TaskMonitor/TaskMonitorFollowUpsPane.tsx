import groupBy from "lodash/groupBy.js";
import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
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
  IconButton,
  Link,
  Menu,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import { useEffect, useState } from "react";
import {
  TaskMonitorFollowUpKind,
  TaskMonitorFollowUpState,
  type TaskMonitorFollowUp,
} from "../../api";
import { usePathService } from "../../contexts";
import { useProposal } from "../../data/hooks/useProposal";
import { useUsers } from "../../data/hooks/useUsers";
import { extractErrorCode, getErrorMessage } from "../../utils/errorUtils";
import { isCreateTaskUpdates } from "../ProposalDispatchers/types";
import { SelectionBar, type SelectionAction } from "../SelectionBar";
import { FOLLOW_UP_KIND_LABELS } from "./followUpWorkItemDraft";
import {
  isSelectableFollowUp,
  type TaskMonitorFollowUpResolutionRequest,
} from "./resolveTaskMonitorFollowUp";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

type ResolutionTarget = { id: string } | { ids: readonly string[] };
export type FollowUpResolutionInput = ResolutionTarget &
  Pick<TaskMonitorFollowUpResolutionRequest, "state" | "resolutionNote">;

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

function FollowUpActions({
  disabled,
  actions,
}: {
  disabled: boolean;
  actions: readonly SelectionAction[];
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  return (
    <>
      <IconButton
        size="small"
        aria-label="Follow-up actions"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        disabled={disabled}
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
        {actions.map(({ label, onClick }) => (
          <MenuItem
            key={label}
            disabled={disabled || !onClick}
            onClick={() => {
              setAnchor(null);
              onClick?.();
            }}
            data-testid={
              label === "Mark done"
                ? "task-monitor-follow-up-done"
                : label === "Dismiss"
                  ? "task-monitor-follow-up-dismiss"
                  : "task-monitor-follow-up-window-action"
            }
          >
            {label}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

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
  resolver,
  resolverLoading,
}: {
  organizationId: string;
  projectId: string;
  followUp: TaskMonitorFollowUp;
  taskName: string | null;
  disabled: boolean;
  selected: boolean;
  onSelect: (checked: boolean) => void;
  actions: readonly SelectionAction[];
  onDiscuss?: () => void;
  resolver: string | null;
  resolverLoading: boolean;
}) {
  const pathService = usePathService();
  const open = followUp.state === TaskMonitorFollowUpState.Open;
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
        <Checkbox
          size="small"
          checked={selected}
          disabled={disabled || !isSelectableFollowUp(followUp)}
          onChange={(_, checked) => onSelect(checked)}
          slotProps={{ input: { "aria-label": `Select ${followUp.summary}` } }}
          sx={{
            p: 0.25,
            ...(selected
              ? { "&.Mui-checked": { color: "primary.contrastText" } }
              : {}),
          }}
          data-testid="task-monitor-follow-up-checkbox"
        />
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
        {open && onDiscuss ? (
          <Button
            size="small"
            disabled={disabled}
            onClick={onDiscuss}
            sx={{ minWidth: 0, py: 0, px: 1 }}
            data-testid="task-monitor-follow-up-discuss"
          >
            Discuss
          </Button>
        ) : null}
        {open ? (
          <FollowUpActions disabled={disabled} actions={actions} />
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
      {!open && (
        <Stack alignItems="flex-start" spacing={0.5} sx={{ mt: 1 }}>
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
}: TaskMonitorFollowUpsPaneProps) {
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
  const groups = groupBy(open, (followUp) => followUp.sourceTaskId);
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
    const actions = WINDOW_ACTIONS.map((label): SelectionAction => {
      const openWindow = windowActions[label];
      return {
        label,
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
        taskName={sourceTaskName(nodes, followUp.sourceTaskId)}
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
      {followUps.length === 0 ? (
        <Typography
          color="text.secondary"
          data-testid="task-monitor-follow-ups-empty"
        >
          No follow-ups. Checks the monitor could not run and problems it found
          that did not block a task will appear here.
        </Typography>
      ) : open.length === 0 ? (
        <Typography
          color="text.secondary"
          data-testid="task-monitor-follow-ups-none-open"
        >
          Nothing is left open.
        </Typography>
      ) : null}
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
      {Object.entries(groups).map(([taskId, items]) => (
        <Stack key={taskId} spacing={1} component="section">
          <Typography component="h3" variant="subtitle2">
            {sourceTaskName(nodes, taskId) ?? "Source task unavailable"} ·{" "}
            {items.length} open
          </Typography>
          {items.map((item) => {
            const itemActions = actionsFor([item], { id: item.id });
            const discuss = itemActions.find(
              ({ label }) => label === "Discuss",
            );
            return card(
              item,
              [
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
