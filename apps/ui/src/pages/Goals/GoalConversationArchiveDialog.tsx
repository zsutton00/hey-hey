import type { ConversationResponseDto } from "@hey-hey/contracts/api";
import { FunctionalDialog as Dialog } from "@hey-hey/ui-common/components/Modals";
import { useDeleteConversation } from "@hey-hey/ui-common/data";
import {
  Alert,
  Button,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";

export interface GoalConversationArchiveDialogProps {
  organizationId: string;
  projectId: string;
  conversation: ConversationResponseDto;
  onClose: () => void;
  onArchived: (conversationId: string) => void;
}

export const GoalConversationArchiveDialog: React.FC<
  GoalConversationArchiveDialogProps
> = ({ organizationId, projectId, conversation, onClose, onArchived }) => {
  const { t } = useTranslation();
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const deleteConversation = useDeleteConversation();
  const title =
    conversation.title?.trim() ||
    t("goals.conversations.untitled", "Untitled Conversation");

  const handleClose = () => {
    if (!deleteConversation.isPending) {
      onClose();
    }
  };

  const handleConfirm = async () => {
    if (deleteConversation.isPending) {
      return;
    }

    try {
      await deleteConversation.mutate({
        organizationId,
        projectId,
        conversationId: conversation.id,
        deleteRequest: { hardDelete: false },
      });
      onClose();
      onArchived(conversation.id);
    } catch (error) {
      console.error("Failed to archive goal conversation:", error);
      setArchiveError(
        error instanceof Error
          ? error.message
          : t(
              "goals.conversations.archiveFailed",
              "Could not archive conversation.",
            ),
      );
    }
  };

  return (
    <Dialog
      open
      onClose={handleClose}
      aria-labelledby="goal-archive-conversation-title"
    >
      <DialogTitle id="goal-archive-conversation-title">
        {t("goals.conversations.archiveTitle", "Archive conversation?")}
      </DialogTitle>
      <DialogContent>
        <Typography>
          {t("goals.conversations.archiveBody", {
            title,
            defaultValue:
              "“{{title}}” will be removed from this goal’s conversation list. You can restore it later. No messages will be deleted.",
          })}
        </Typography>
        {archiveError && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {archiveError}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose} disabled={deleteConversation.isPending}>
          {t("goals.conversations.cancel", "Cancel")}
        </Button>
        <Button
          onClick={() => void handleConfirm()}
          disabled={deleteConversation.isPending}
          variant="contained"
        >
          {deleteConversation.isPending
            ? t("goals.conversations.archiving", "Archiving…")
            : t("goals.conversations.archive", "Archive")}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
