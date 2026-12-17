import {
  Alert,
  AlertTitle,
  Button,
  CircularProgress,
  Stack,
  Typography,
} from "@mui/material";
import { useTranslation } from "react-i18next";
import type { TriageCloseGate } from "./openItemsTriageReview";

/**
 * The close gate shown in place of the review body, under the modal header.
 * Render-only: the review owner decides what Keep and Confirm do.
 */
export function OpenItemsTriageCloseConfirmation({
  gate,
  onKeep,
  onConfirm,
}: {
  gate: Exclude<TriageCloseGate, { kind: "none" }>;
  onKeep: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  if (gate.kind === "stopping")
    return (
      <Stack
        direction="row"
        spacing={1}
        alignItems="center"
        role="status"
        data-testid="triage-stopping"
        sx={{ py: 2 }}
      >
        <CircularProgress size={16} />
        <Typography>
          {t("triage.cancel.stopping", "Cancelling the run…")}
        </Typography>
      </Stack>
    );
  const failed = gate.kind === "stopFailed";
  return (
    <Stack
      spacing={2}
      data-testid={failed ? "triage-stop-failed" : "triage-confirm-close"}
    >
      <Alert
        severity={failed ? "error" : "warning"}
        role={failed ? "alert" : undefined}
      >
        {failed && (
          <AlertTitle>
            {t("triage.cancel.failed", "The run could not be cancelled")}
          </AlertTitle>
        )}
        {failed
          ? gate.message
          : t(
              "triage.closeWarning.message",
              "This session will close and cannot be recovered. You can start a new session at any time",
            )}
      </Alert>
      <Stack direction="row" justifyContent="flex-end" spacing={1}>
        <Button autoFocus data-testid="triage-close-keep" onClick={onKeep}>
          {t("triage.closeWarning.cancel", "Cancel")}
        </Button>
        <Button
          data-testid="triage-close-confirm"
          variant="contained"
          color={failed ? "error" : "primary"}
          onClick={onConfirm}
        >
          {failed
            ? t("triage.cancel.retry", "Try again")
            : t("triage.closeWarning.confirm", "Close")}
        </Button>
      </Stack>
    </Stack>
  );
}
