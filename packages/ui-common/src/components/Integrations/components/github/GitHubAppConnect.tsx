import React from "react";
import { Box, Button, Alert, CircularProgress } from "@mui/material";
import GitHubIcon from "@mui/icons-material/GitHub";
import { useTranslation } from "react-i18next";
import { KEYS } from "../../../../i18n/keys";
import { useStartGitHubAppSetup } from "./useStartGitHubAppSetup";
import { useProjectAccess } from "../../../ProjectAccess";

interface GitHubAppConnectProps {
  organizationId: string;
  projectId: string;
  integrationId?: string;
}

/** Starts connecting the project through the GitHub App. */
export const GitHubAppConnect: React.FC<GitHubAppConnectProps> = ({
  organizationId,
  projectId,
  integrationId,
}) => {
  const { changeContent } = useProjectAccess();
  const { t } = useTranslation();
  const { start, isStarting, error } = useStartGitHubAppSetup(
    organizationId,
    projectId,
    integrationId,
  );

  if (!changeContent) {
    return null;
  }

  return (
    <Box>
      <Button
        variant="contained"
        color="primary"
        size="large"
        startIcon={
          isStarting ? (
            <CircularProgress size={20} color="inherit" />
          ) : (
            <GitHubIcon />
          )
        }
        data-testid="github-app-connect"
        onClick={start}
        disabled={isStarting}
        fullWidth
        sx={{ py: 1.5 }}
      >
        {isStarting
          ? t(KEYS.integrations.github.connecting)
          : t(KEYS.integrations.github.connectGitHub)}
      </Button>

      {error && (
        <Alert severity="error" sx={{ mt: 2 }}>
          {error}
        </Alert>
      )}

      <Box sx={{ mt: 2 }}>
        <Alert severity="info">
          {t(KEYS.integrations.github.oauthRedirectInfo)}
        </Alert>
      </Box>
    </Box>
  );
};
