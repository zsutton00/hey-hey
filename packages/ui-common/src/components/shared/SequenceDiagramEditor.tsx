import { useEffect, useState, type FC } from "react";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import {
  Box,
  Button,
  IconButton,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  WorkflowTransitionRole,
  type ProjectedWorkItem,
  type ProjectedWorkItemRelationship,
  type WorkItemChangeSetIdentity,
  type WorkItemChangeSetRelationshipIdentity,
} from "../../api";
import type { UseWorkItemGraphDraftReturn } from "../../data/hooks/useWorkItemGraphDraft";
import { moveInSequenceOrder, type SequenceModel } from "./sequenceDiagram";
import {
  SequenceDiagramViewport,
  surfaceWorkItemId,
} from "./WorkflowMentionInlineRenderer";

const NO_HIGHLIGHTS: ReadonlySet<string> = new Set();

/** Horizontal spacing written into the layout when participants are reordered. */
const SEQUENCE_PARTICIPANT_SPACING = 240;

const TRANSITION_ROLE_LABELS: Record<WorkflowTransitionRole, string> = {
  [WorkflowTransitionRole.PrimaryProgression]: "Primary progression",
  [WorkflowTransitionRole.ErrorPath]: "Error path",
  [WorkflowTransitionRole.Recovery]: "Recovery",
  [WorkflowTransitionRole.Return]: "Reply (return)",
};

export const relationshipKey = (
  identity: WorkItemChangeSetRelationshipIdentity,
): string =>
  identity.refType === "existing"
    ? `existing:${identity.id}`
    : `temporary:${identity.tempId}`;

interface MoveFeedback {
  messageKey: string;
  from: number;
  to: number;
}

export interface SequenceDiagramEditorProps {
  draft: UseWorkItemGraphDraftReturn;
  model: SequenceModel;
  participants: readonly ProjectedWorkItem[];
  relationships: readonly ProjectedWorkItemRelationship[];
  selectedRelationship: ProjectedWorkItemRelationship | undefined;
  canCreateRelationship: boolean;
  canUpdateRelationship: boolean;
  canReorderParticipants: boolean;
  onSelectMessage: (
    relationship: WorkItemChangeSetRelationshipIdentity,
  ) => void;
  onAddMessage: (
    source: WorkItemChangeSetIdentity,
    target: WorkItemChangeSetIdentity,
  ) => void;
}

/**
 * The Sequence editing workspace: the live lifeline preview beside the
 * selected message's panel. Every order change writes the complete 1..N
 * message order in one draft action and keeps selection on the
 * relationship's identity.
 */
export const SequenceDiagramEditor: FC<SequenceDiagramEditorProps> = ({
  draft,
  model,
  participants,
  relationships,
  selectedRelationship,
  canCreateRelationship,
  canUpdateRelationship,
  canReorderParticipants,
  onSelectMessage,
  onAddMessage,
}) => {
  const participantByKey = new Map(
    participants.map((participant) => [
      surfaceWorkItemId(participant.identity),
      participant,
    ]),
  );
  const relationshipByKey = new Map(
    relationships.map((relationship) => [
      relationshipKey(relationship.identity),
      relationship,
    ]),
  );
  const orderedParticipants = model.participants.flatMap(({ id }) => {
    const participant = participantByKey.get(id);
    return participant ? [participant] : [];
  });
  const messageOrder = model.messages.map(({ id }) => id);
  const selectedKey = selectedRelationship
    ? relationshipKey(selectedRelationship.identity)
    : null;
  const selectedMessage = model.messages.find(({ id }) => id === selectedKey);

  const [feedback, setFeedback] = useState<MoveFeedback | null>(null);
  const [labelDraft, setLabelDraft] = useState("");
  const [newSource, setNewSource] = useState("");
  const [newTarget, setNewTarget] = useState("");
  useEffect(() => {
    setLabelDraft(selectedRelationship?.actionLabel ?? "");
  }, [selectedRelationship?.actionLabel, selectedKey]);
  useEffect(() => {
    setFeedback((current) =>
      current && current.messageKey === selectedKey ? current : null,
    );
  }, [selectedKey]);

  const identitiesFor = (keys: readonly string[]) =>
    keys.flatMap((key) => {
      const relationship = relationshipByKey.get(key);
      return relationship ? [relationship.identity] : [];
    });

  const selectMessageByKey = (key: string) => {
    const relationship = relationshipByKey.get(key);
    if (relationship) {
      onSelectMessage(relationship.identity);
    }
  };

  const handleMove = (position: number) => {
    if (!selectedRelationship || !selectedMessage) {
      return;
    }
    const from = selectedMessage.rank;
    draft.writeMessageOrder({
      order: () =>
        identitiesFor(
          moveInSequenceOrder(messageOrder, selectedMessage.id, position),
        ),
    });
    setFeedback({ messageKey: selectedMessage.id, from, to: position });
  };

  const handleLabelCommit = () => {
    if (
      !selectedRelationship ||
      labelDraft.trim() === (selectedRelationship.actionLabel ?? "")
    ) {
      return;
    }
    draft.reconnect({
      ref: selectedRelationship.identity,
      actionLabel: labelDraft.trim() || null,
    });
  };

  const handleEndpointChange = (
    endpoint: "source" | "target",
    participantKey: string,
  ) => {
    const participant = participantByKey.get(participantKey);
    if (!selectedRelationship || !participant) {
      return;
    }
    draft.reconnect({
      ref: selectedRelationship.identity,
      source:
        endpoint === "source"
          ? participant.identity
          : selectedRelationship.source,
      target:
        endpoint === "target"
          ? participant.identity
          : selectedRelationship.target,
    });
  };

  const handleRoleChange = (value: string) => {
    if (!selectedRelationship) {
      return;
    }
    draft.reconnect({
      ref: selectedRelationship.identity,
      transitionRole: value === "" ? null : (value as WorkflowTransitionRole),
    });
  };

  const handleParticipantShift = (index: number, offset: -1 | 1) => {
    const next = [...orderedParticipants];
    const [moved] = next.splice(index, 1);
    if (!moved) {
      return;
    }
    next.splice(index + offset, 0, moved);
    const layout = next.map((participant, position) => ({
      node: participant.identity,
      position: { x: position * SEQUENCE_PARTICIPANT_SPACING, y: 0 },
    }));
    const entry = layout.find(
      ({ node }) =>
        surfaceWorkItemId(node) === surfaceWorkItemId(moved.identity),
    );
    if (entry) {
      draft.move(moved.identity, entry.position, layout);
    }
  };

  const total = model.messages.length;

  return (
    <Box
      data-testid="sequence-diagram-editor"
      sx={{
        display: "grid",
        gridTemplateColumns: {
          xs: "minmax(0, 1fr)",
          md: "minmax(0, 1fr) minmax(15rem, 25%)",
        },
        gap: 2,
        alignItems: "start",
      }}
    >
      <Box data-testid="sequence-editor-preview" sx={{ minWidth: 0 }}>
        <SequenceDiagramViewport
          title={<Typography variant="subtitle2">Preview</Typography>}
          fullscreenTitle="Sequence preview"
          variant="inline"
          allowFullscreen
          model={model}
          highlightedIds={NO_HIGHLIGHTS}
          selectedMessageId={selectedKey}
          onSelectMessage={selectMessageByKey}
        />
      </Box>
      <Stack spacing={2}>
        <Box
          component="aside"
          data-testid="sequence-message-panel"
          aria-label="Message"
          sx={{
            p: 2,
            border: (theme) => `1px solid ${theme.palette.divider}`,
            borderRadius: 1,
            bgcolor: "background.paper",
          }}
        >
          <Typography variant="subtitle2" sx={{ mb: 1.5 }}>
            Message
          </Typography>
          {selectedRelationship && selectedMessage ? (
            <Stack spacing={2}>
              <TextField
                size="small"
                label="Label"
                value={labelDraft}
                disabled={!canUpdateRelationship}
                onChange={(event) => setLabelDraft(event.target.value)}
                onBlur={handleLabelCommit}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    handleLabelCommit();
                  }
                }}
                data-testid="sequence-message-label"
              />
              <TextField
                select
                size="small"
                label="From"
                value={surfaceWorkItemId(selectedRelationship.source)}
                disabled={!canUpdateRelationship}
                onChange={(event) =>
                  handleEndpointChange("source", event.target.value)
                }
                data-testid="sequence-message-from"
              >
                {orderedParticipants.map((participant) => (
                  <MenuItem
                    key={surfaceWorkItemId(participant.identity)}
                    value={surfaceWorkItemId(participant.identity)}
                  >
                    {participant.name}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                select
                size="small"
                label="To"
                value={surfaceWorkItemId(selectedRelationship.target)}
                disabled={!canUpdateRelationship}
                onChange={(event) =>
                  handleEndpointChange("target", event.target.value)
                }
                data-testid="sequence-message-to"
              >
                {orderedParticipants.map((participant) => (
                  <MenuItem
                    key={surfaceWorkItemId(participant.identity)}
                    value={surfaceWorkItemId(participant.identity)}
                  >
                    {participant.name}
                  </MenuItem>
                ))}
              </TextField>
              <Box>
                <TextField
                  select
                  fullWidth
                  size="small"
                  label="Position"
                  value={selectedMessage.rank}
                  disabled={!canUpdateRelationship}
                  onChange={(event) => handleMove(Number(event.target.value))}
                  slotProps={{
                    select: {
                      renderValue: (value) => `${String(value)} of ${total}`,
                    },
                  }}
                  data-testid="sequence-message-position"
                >
                  {model.messages.map((_, index) => (
                    <MenuItem key={index + 1} value={index + 1}>
                      {index + 1} of {total}
                    </MenuItem>
                  ))}
                </TextField>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ display: "block", mt: 0.5 }}
                >
                  Moving a message renumbers the messages it passes.
                </Typography>
              </Box>
              <TextField
                select
                size="small"
                label="Transition role"
                value={selectedRelationship.transitionRole ?? ""}
                disabled={!canUpdateRelationship}
                onChange={(event) => handleRoleChange(event.target.value)}
                slotProps={{
                  select: { displayEmpty: true },
                  inputLabel: { shrink: true },
                }}
                data-testid="sequence-message-role"
              >
                <MenuItem value="">No role</MenuItem>
                {Object.values(WorkflowTransitionRole).map((role) => (
                  <MenuItem key={role} value={role}>
                    {TRANSITION_ROLE_LABELS[role]}
                  </MenuItem>
                ))}
              </TextField>
              {feedback && feedback.messageKey === selectedKey ? (
                <Box
                  role="status"
                  data-testid="sequence-move-feedback"
                  sx={{
                    p: 1,
                    borderRadius: 1,
                    bgcolor: "action.selected",
                    typography: "body2",
                  }}
                >
                  Moved from position {feedback.from} to {feedback.to}.
                </Box>
              ) : null}
            </Stack>
          ) : (
            <Typography
              variant="body2"
              color="text.secondary"
              data-testid="sequence-message-panel-empty"
            >
              Select a message in the preview to edit it.
            </Typography>
          )}
        </Box>
        {canCreateRelationship && orderedParticipants.length > 0 ? (
          <Stack
            spacing={1.5}
            data-testid="sequence-add-message"
            sx={{
              p: 2,
              border: (theme) => `1px solid ${theme.palette.divider}`,
              borderRadius: 1,
              bgcolor: "background.paper",
            }}
          >
            <Typography variant="subtitle2">Add message</Typography>
            {(
              [
                ["From", newSource, setNewSource, "sequence-add-message-from"],
                ["To", newTarget, setNewTarget, "sequence-add-message-to"],
              ] as const
            ).map(([label, value, setValue, testId]) => (
              <TextField
                key={label}
                select
                size="small"
                label={label}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                data-testid={testId}
              >
                {orderedParticipants.map((participant) => (
                  <MenuItem
                    key={surfaceWorkItemId(participant.identity)}
                    value={surfaceWorkItemId(participant.identity)}
                  >
                    {participant.name}
                  </MenuItem>
                ))}
              </TextField>
            ))}
            <Button
              variant="outlined"
              disabled={
                !participantByKey.has(newSource) ||
                !participantByKey.has(newTarget)
              }
              onClick={() => {
                const source = participantByKey.get(newSource);
                const target = participantByKey.get(newTarget);
                if (source && target) {
                  onAddMessage(source.identity, target.identity);
                }
              }}
              data-testid="sequence-add-message-submit"
            >
              Add message
            </Button>
          </Stack>
        ) : null}
        <Box
          data-testid="sequence-participant-order"
          sx={{
            p: 2,
            border: (theme) => `1px solid ${theme.palette.divider}`,
            borderRadius: 1,
            bgcolor: "background.paper",
          }}
        >
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            Participant order
          </Typography>
          <Stack component="ol" spacing={0.5} sx={{ m: 0, pl: 2.5 }}>
            {orderedParticipants.map((participant, index) => (
              <Stack
                component="li"
                key={surfaceWorkItemId(participant.identity)}
                direction="row"
                alignItems="center"
                justifyContent="space-between"
                data-testid="sequence-participant-order-item"
                data-participant-id={surfaceWorkItemId(participant.identity)}
              >
                <Typography variant="body2" noWrap>
                  {participant.name}
                </Typography>
                <Stack direction="row">
                  <Tooltip title="Move left">
                    <span>
                      <IconButton
                        size="small"
                        aria-label={`Move ${participant.name} left`}
                        disabled={!canReorderParticipants || index === 0}
                        onClick={() => handleParticipantShift(index, -1)}
                        data-testid="sequence-participant-move-left"
                      >
                        <ArrowBackIcon fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                  <Tooltip title="Move right">
                    <span>
                      <IconButton
                        size="small"
                        aria-label={`Move ${participant.name} right`}
                        disabled={
                          !canReorderParticipants ||
                          index === orderedParticipants.length - 1
                        }
                        onClick={() => handleParticipantShift(index, 1)}
                        data-testid="sequence-participant-move-right"
                      >
                        <ArrowForwardIcon fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                </Stack>
              </Stack>
            ))}
          </Stack>
        </Box>
      </Stack>
    </Box>
  );
};
