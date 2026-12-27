import {
  Button,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Stack,
} from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import type { ContextRelatedEntityDto } from "../../api";
import { FunctionalDialog as Dialog } from "../Modals/FunctionalDialog";

export interface StartItemSessionDialogsProps {
  unfinishedDependencies: readonly ContextRelatedEntityDto[];
  isBacklogDialogOpen: boolean;
  isActivating: boolean;
  onContinue: () => void;
  onActivate: () => void;
  onCancel: () => void;
}

/** The questions asked before a coding session for an item is set up. */
export const StartItemSessionDialogs: React.FC<
  StartItemSessionDialogsProps
> = ({
  unfinishedDependencies,
  isBacklogDialogOpen,
  isActivating,
  onContinue,
  onActivate,
  onCancel,
}) => {
  const { t } = useTranslation();

  return (
    <>
      <Dialog
        data-testid="task-session-dependency-warning-dialog"
        open={unfinishedDependencies.length > 0}
        onClose={onCancel}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>
          {t(
            "codingSessions.dependencyWarning.title",
            "Unfinished dependencies",
          )}
        </DialogTitle>
        <DialogContent>
          <DialogContentText>
            {t(
              "codingSessions.dependencyWarning.message",
              "This task depends on unfinished work. You can continue anyway or cancel the launch.",
            )}
          </DialogContentText>
          <Stack component="ul" spacing={0.5} sx={{ mb: 0, pl: 3 }}>
            {unfinishedDependencies.map((dependency) => (
              <li key={dependency.entityId}>{dependency.displayName}</li>
            ))}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button
            data-testid="task-session-dependency-warning-cancel-button"
            onClick={onCancel}
          >
            {t("common.cancel", "Cancel")}
          </Button>
          <Button
            data-testid="task-session-dependency-warning-continue-button"
            onClick={onContinue}
            color="warning"
            variant="contained"
          >
            {t("common.continue", "Continue")}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog
        data-testid="task-session-backlog-dialog"
        open={isBacklogDialogOpen}
        onClose={onCancel}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>
          {t("codingSessions.backlogDialog.title", "Task is in backlog")}
        </DialogTitle>
        <DialogContent>
          {t(
            "codingSessions.backlogDialog.message",
            "Do you want to set this task to Active before starting a coding session?",
          )}
        </DialogContent>
        <DialogActions>
          <Button
            data-testid="task-session-backlog-cancel-button"
            onClick={onCancel}
            disabled={isActivating}
          >
            {t("common.cancel", "Cancel")}
          </Button>
          <Button
            data-testid="task-session-backlog-activate-button"
            onClick={onActivate}
            variant="contained"
            disabled={isActivating}
          >
            {isActivating
              ? t("common.updating", "Updating...")
              : t("codingSessions.backlogDialog.confirm", "Set to Active")}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};
