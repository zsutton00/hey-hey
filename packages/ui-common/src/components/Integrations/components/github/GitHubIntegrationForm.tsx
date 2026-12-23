import React, { useCallback, useEffect, useState } from "react";
import { Box, Button, Typography, Alert } from "@mui/material";
import { useTranslation } from "react-i18next";
import { KEYS } from "../../../../i18n/keys";
import { GitHubAppConnect } from "./GitHubAppConnect";
import { GitHubConnectionStatus } from "./GitHubConnectionStatus";
import { GitHubAccountControls } from "./GitHubAccountControls";
import type { IntegrationResponseDto } from "../../../../api";
import { IntegrationConnectionStatus } from "../../../../api";
import type { GitHubIntegrationConfig } from "../../../../api";

interface GitHubIntegrationFormProps {
  integration: IntegrationResponseDto;
  organizationId: string;
  projectId: string;
  onConnectionChange?: () => void;
}
import { GitHubAppSetupDialog } from "./GitHubAppSetupDialog";
import { apiClient } from "../../../../clients";
import { extractErrorMessage } from "../../../../utils/errorUtils";
import { useProjectAccess } from "../../../ProjectAccess";

/**
 * The GitHub connection of one project: connect through the GitHub App, see its health, and
 * disconnect or reconnect.
 */
export const GitHubIntegrationForm: React.FC<GitHubIntegrationFormProps> = ({
  integration,
  organizationId,
  projectId,
  onConnectionChange,
}) => {
  const { changeContent } = useProjectAccess();
  const { t } = useTranslation();

  const config = (integration.config ?? {}) as GitHubIntegrationConfig;
  const isApp = config.connectionKind === "github_app";
  const isPending = isApp && Boolean(config.pendingReason);

  const [health, setHealth] = useState<{
    connectionStatus: IntegrationConnectionStatus;
    message?: string;
  }>({
    connectionStatus: integration.connectionStatus,
    message: integration.errorMessage ?? undefined,
  });
  const [setupAttempt, setSetupAttempt] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  const checkConnection = useCallback(async () => {
    setCheckError(null);

    try {
      const response = await apiClient.testIntegrationConnection({
        organizationId,
        projectId,
        integrationId: integration.id,
      });
      const result = response.data.data!;
      const details = result.details as { setupAttemptId?: string } | undefined;
      if (result.connectionStatus) {
        setHealth({
          connectionStatus: result.connectionStatus,
          message: result.message,
        });
      }
      setSetupAttempt(details?.setupAttemptId ?? null);
    } catch (error: unknown) {
      setCheckError(extractErrorMessage(error) ?? String(error));
    }
  }, [organizationId, projectId, integration.id]);

  // Until GitHub pushes access changes, opening the screen is what refreshes health.
  // The check saves its result, so someone who can only read sees the saved health.
  useEffect(() => {
    if (isApp && changeContent) {
      void checkConnection();
    }
  }, [isApp, changeContent, checkConnection]);

  const organization = config.installationAccount?.login;

  return (
    <Box>
      <Typography variant="h6" sx={{ mb: 2 }}>
        {t(KEYS.integrations.github.configuration)}
      </Typography>

      {checkError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {checkError}
        </Alert>
      )}

      {!isApp && (
        <Box>
          <Alert severity="info" sx={{ mb: 2 }}>
            {t(KEYS.integrations.github.oauthFlowDescription)}
          </Alert>
          <GitHubAppConnect
            organizationId={organizationId}
            projectId={projectId}
            integrationId={integration.id}
          />
        </Box>
      )}

      {isPending && (
        <Box>
          <Alert
            severity="info"
            action={
              changeContent ? (
                <Button onClick={checkConnection}>
                  {t(KEYS.integrations.github.checkAgain)}
                </Button>
              ) : undefined
            }
          >
            {organization
              ? t(KEYS.integrations.github.pendingApproval, { organization })
              : t(KEYS.integrations.github.pendingApprovalUnnamed)}
          </Alert>
          <Box sx={{ mt: 3 }}>
            <GitHubAccountControls
              organizationId={organizationId}
              projectId={projectId}
              integrationId={integration.id}
              isConnected
              onDisconnectSuccess={onConnectionChange}
            />
          </Box>
        </Box>
      )}

      {isApp && !isPending && (
        <Box>
          <GitHubConnectionStatus
            config={config}
            lastConnectionCheck={integration.lastConnectionCheck ?? undefined}
            connectionStatus={health.connectionStatus}
            healthMessage={health.message}
          />

          <Box sx={{ mt: 3 }}>
            <GitHubAccountControls
              organizationId={organizationId}
              projectId={projectId}
              integrationId={integration.id}
              isConnected
              onDisconnectSuccess={onConnectionChange}
            />
          </Box>
        </Box>
      )}

      {setupAttempt && (
        <GitHubAppSetupDialog
          organizationId={organizationId}
          projectId={projectId}
          setup={setupAttempt}
          onClose={() => setSetupAttempt(null)}
          onConnected={() => {
            setSetupAttempt(null);
            onConnectionChange?.();
          }}
        />
      )}
    </Box>
  );
};
