import {
  ConversationTranscriptSharingSettingsFamily,
  type ConversationTranscriptSharingSettingsValueV1,
} from "@hey-hey/ui-common/api";
import { useOptionalOrganization } from "@hey-hey/ui-common/context";
import { usePersonalProjectSetting } from "@hey-hey/ui-common/data";
import { useUserIdentity } from "@hey-hey/ui-common/hooks";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  FormControlLabel,
  Paper,
  Switch,
  Typography,
} from "@mui/material";
import type { ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";

export const ConversationsSection: React.FC = () => {
  const { t } = useTranslation();
  const { projectId = "" } = useParams<{ projectId: string }>();
  const organizationId =
    useOptionalOrganization()?.currentOrganization?.id ?? "";
  const userId = useUserIdentity()?.userId ?? "";
  const setting =
    usePersonalProjectSetting<ConversationTranscriptSharingSettingsValueV1>({
      userId,
      organizationId,
      projectId,
      family:
        ConversationTranscriptSharingSettingsFamily.ConversationTranscriptSharing,
    });

  const handleChange = (
    _event: ChangeEvent<HTMLInputElement>,
    checked: boolean,
  ): void => {
    setting.save({ shareNewTranscripts: checked });
  };

  return (
    <Paper
      component="section"
      variant="outlined"
      data-testid="settings-conversations-section"
      sx={{ p: 3 }}
    >
      <Typography variant="h6" component="h2" gutterBottom>
        {t("transcriptSharing.menuItem")}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {t("transcriptSharing.description")}
      </Typography>

      {setting.isLoading && (
        <Box
          sx={{ display: "flex", alignItems: "center", gap: 1 }}
          data-testid="settings-transcript-sharing-loading"
        >
          <CircularProgress size={18} />
          <Typography variant="body2">
            {t("transcriptSharing.loading")}
          </Typography>
        </Box>
      )}

      {setting.loadError && (
        <Alert
          severity="error"
          data-testid="settings-transcript-sharing-load-error"
          action={
            <Button
              type="button"
              color="inherit"
              onClick={setting.reload}
              data-testid="settings-transcript-sharing-retry"
            >
              {t("transcriptSharing.retry")}
            </Button>
          }
        >
          {t("transcriptSharing.loadError")}
        </Alert>
      )}

      {setting.value && (
        <FormControlLabel
          labelPlacement="start"
          label={t("transcriptSharing.label")}
          sx={{ justifyContent: "space-between", width: "100%", m: 0, gap: 2 }}
          control={
            <Switch
              checked={setting.value.shareNewTranscripts}
              disabled={setting.isSaving}
              onChange={handleChange}
              slotProps={{
                input: {
                  role: "switch",
                  "aria-describedby": "transcript-sharing-note",
                },
              }}
              data-testid="settings-transcript-sharing-switch"
            />
          }
        />
      )}

      {setting.saveError && (
        <Alert
          severity="error"
          sx={{ mt: 2 }}
          data-testid="settings-transcript-sharing-save-error"
        >
          {t(
            setting.saveError === "conflict"
              ? "transcriptSharing.conflict"
              : "transcriptSharing.saveError",
          )}
        </Alert>
      )}

      <Alert
        severity="info"
        id="transcript-sharing-note"
        sx={{ mt: 2 }}
        data-testid="settings-transcript-sharing-note"
      >
        {t("transcriptSharing.note")}
      </Alert>
    </Paper>
  );
};
