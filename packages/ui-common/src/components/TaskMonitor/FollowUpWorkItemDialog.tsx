import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  EntityType,
  ProposalAction,
  ProposalType,
  TargetEntityType,
  type TaskMonitorFollowUp,
} from "../../api";
import { proposalsClient } from "../../clients";
import { usePathService } from "../../contexts";
import { invalidateProposalLists } from "../../data/collections/proposals";
import { useFocalFeatureIds } from "../../data/hooks/useFocalFeatureIds";
import { extractErrorCode, getErrorMessage } from "../../utils/errorUtils";
import { FeaturePicker } from "../Features/FeaturePicker";
import { buildFollowUpWorkItemDraft } from "./followUpWorkItemDraft";
import { isSelectableFollowUp } from "./resolveTaskMonitorFollowUp";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

const NEW_ENTITY_ID = "00000000-0000-0000-0000-000000000000";

const TYPE_LABELS = { BUG: "Bug", STANDARD: "Task" } as const;

export interface FollowUpWorkItemRequest {
  type: keyof typeof TYPE_LABELS;
  followUps: readonly TaskMonitorFollowUp[];
}

interface FollowUpWorkItemDialogProps {
  organizationId: string;
  projectId: string;
  monitorId: string;
  request: FollowUpWorkItemRequest;
  /** The follow-ups as saved now, which may have moved on since opening. */
  followUps: readonly TaskMonitorFollowUp[];
  nodes: readonly TaskMonitorProjectedNode[];
  onLink: (ids: readonly string[], proposalId: string) => Promise<void>;
  onClose: () => void;
}

/**
 * Proposes one Bug or Task from the selected follow-ups, then points each of
 * them at that proposal. Once the proposal exists a retry only links, so a
 * failed link can't create a second item.
 */
export function FollowUpWorkItemDialog({
  organizationId,
  projectId,
  monitorId,
  request,
  followUps,
  nodes,
  onLink,
  onClose,
}: FollowUpWorkItemDialogProps) {
  const queryClient = useQueryClient();
  const pathService = usePathService();
  const label = TYPE_LABELS[request.type];
  const ids = request.followUps.map(({ id }) => id);

  const sourceTask = (taskId: string) => {
    const node = nodes.find((candidate) => candidate.taskId === taskId);
    return node?.task.kind === "loaded" ? node.task.task : null;
  };

  const [draft, setDraft] = useState(() =>
    buildFollowUpWorkItemDraft(
      request.followUps,
      (taskId) => sourceTask(taskId)?.name ?? null,
    ),
  );
  const [pickedParentId, setPickedParentId] = useState<string | null>();
  const [proposalId, setProposalId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const { nearestFeature, error: parentError } = useFocalFeatureIds({
    organizationId,
    projectId,
    workItem: sourceTask(request.followUps[0]?.sourceTaskId ?? ""),
  });
  // undefined means the user hasn't chosen, so the source Task's Feature applies.
  const parentId =
    pickedParentId === undefined
      ? (nearestFeature?.id ?? null)
      : pickedParentId;

  const noLongerOpen =
    !proposalId &&
    ids.some(
      (id) =>
        !followUps.some((item) => item.id === id && isSelectableFollowUp(item)),
    );

  async function propose(parentTaskId: string) {
    const name = draft.name.trim();
    const response = await proposalsClient.createProposal({
      organizationId,
      projectId,
      createProposalRequestDto: {
        type: ProposalType.Single,
        action: ProposalAction.Create,
        targetEntityType: TargetEntityType.Task,
        targetEntityId: NEW_ENTITY_ID,
        title: name,
        eli5: `Create a ${label} from ${String(ids.length)} Task Monitor follow-up${ids.length === 1 ? "" : "s"}.`,
        updates: {
          type: request.type,
          name,
          parentTaskId,
          sections: [{ key: "description", content: draft.description }],
        },
        // Approval and rejection find the follow-ups through this influence.
        influences: [
          {
            entityId: monitorId,
            entityType: EntityType.Task,
            reasonType: "derived",
            reasoning: "Created from this Task Monitor's follow-ups.",
          },
        ],
      },
    });
    const proposal = response.data.data;
    if (!proposal) {
      throw new Error("The server did not return the new proposal.");
    }
    return proposal.id;
  }

  async function submit() {
    if (!parentId) {
      return;
    }
    setSaving(true);
    setErrorMessage(null);

    let createdId = proposalId;
    try {
      if (!createdId) {
        createdId = await propose(parentId);
        setProposalId(createdId);
        void invalidateProposalLists(queryClient, organizationId, projectId);
      }
      await onLink(ids, createdId);
      onClose();
    } catch (error) {
      const message = getErrorMessage(error, "The request failed.");
      const step = createdId
        ? `linking proposal ${createdId}`
        : `proposing a ${label}`;
      console.error(
        `Task Monitor ${monitorId}: ${step} for follow-ups ${ids.join(", ")} failed (${extractErrorCode(error) ?? "no error code"}): ${message}`,
      );
      setErrorMessage(
        createdId
          ? `The ${label} was proposed, but its follow-ups weren't linked: ${message}`
          : message,
      );
    } finally {
      setSaving(false);
    }
  }

  const locked = saving || proposalId !== null;

  return (
    <Dialog
      open
      onClose={saving ? undefined : onClose}
      fullWidth
      maxWidth="sm"
      aria-labelledby="follow-up-work-item-title"
      data-testid="follow-up-work-item-dialog"
    >
      <DialogTitle id="follow-up-work-item-title">Create {label}</DialogTitle>
      <Box
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        sx={{ display: "flex", flexDirection: "column", minHeight: 0 }}
      >
        <DialogContent>
          <Stack spacing={2}>
            <Stack
              direction="row"
              useFlexGap
              gap={0.5}
              flexWrap="wrap"
              alignItems="center"
            >
              <Typography variant="body2" color="text.secondary">
                From
              </Typography>
              {request.followUps.map((item) => (
                <Chip
                  key={item.id}
                  size="small"
                  label={item.summary}
                  sx={{ maxWidth: 240 }}
                />
              ))}
            </Stack>
            {errorMessage && (
              <Alert severity="error" data-testid="follow-up-work-item-error">
                {errorMessage}
                {proposalId && (
                  <>
                    {" "}
                    <Link
                      href={pathService.proposal({ projectId, proposalId })}
                    >
                      Open the proposal
                    </Link>
                  </>
                )}
              </Alert>
            )}
            {noLongerOpen && (
              <Alert severity="warning">
                A selected follow-up is no longer open. Close this form and
                select again.
              </Alert>
            )}
            <TextField
              fullWidth
              size="small"
              label="Title"
              value={draft.name}
              disabled={locked}
              onChange={(event) =>
                setDraft({ ...draft, name: event.target.value })
              }
              slotProps={{
                htmlInput: { "data-testid": "follow-up-work-item-name" },
              }}
            />
            <Box data-testid="follow-up-work-item-parent">
              <FeaturePicker
                organizationId={organizationId}
                projectId={projectId}
                label="Parent Feature"
                searchable
                disabled={locked}
                value={parentId}
                onChange={(featureId) => setPickedParentId(featureId)}
                helperText={
                  parentError
                    ? `The source Task's Feature could not be read: ${parentError}`
                    : undefined
                }
              />
            </Box>
            <TextField
              fullWidth
              multiline
              minRows={6}
              maxRows={16}
              size="small"
              label="Description"
              value={draft.description}
              disabled={locked}
              onChange={(event) =>
                setDraft({ ...draft, description: event.target.value })
              }
              slotProps={{
                htmlInput: { "data-testid": "follow-up-work-item-description" },
              }}
            />
            <Typography variant="body2" color="text.secondary">
              {ids.length === 1
                ? "The follow-up closes"
                : "The follow-ups close"}{" "}
              when the {label} is approved.
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={onClose}
            disabled={saving}
            data-testid="follow-up-work-item-cancel"
          >
            {proposalId ? "Close" : "Cancel"}
          </Button>
          <Button
            type="submit"
            variant="contained"
            disabled={saving || noLongerOpen || !draft.name.trim() || !parentId}
            data-testid="follow-up-work-item-propose"
          >
            {proposalId ? "Retry linking" : `Propose ${label}`}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
