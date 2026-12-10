import React from "react";
import {
  Box,
  Typography,
  Chip,
  Alert,
  Card,
  CardContent,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
} from "@mui/material";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import WarningIcon from "@mui/icons-material/Warning";
import ScheduleIcon from "@mui/icons-material/Schedule";
import TokenIcon from "@mui/icons-material/VpnKey";
import DateIcon from "@mui/icons-material/DateRange";
import { useTranslation } from "react-i18next";
import { KEYS } from "../../../../i18n/keys";
import type { GitHubIntegrationConfig } from "../../../../api";
import { IntegrationConnectionStatus } from "../../../../api";

interface GitHubConnectionStatusProps {
  config: GitHubIntegrationConfig;
  lastConnectionCheck?: string;
  connectionStatus?: IntegrationConnectionStatus;
  healthMessage?: string;
}

/**
 * Displays the current GitHub OAuth connection status including
 * connected account, granted scopes, and token information.
 */
export const GitHubConnectionStatus: React.FC<GitHubConnectionStatusProps> = ({
  config,
  lastConnectionCheck,
  connectionStatus,
  healthMessage,
}) => {
  const { t } = useTranslation();

  const formatDate = (dateString: string | undefined): string => {
    if (!dateString) return t(KEYS.common.notAvailable);
    return new Date(dateString).toLocaleString();
  };

  const isTokenExpired = (expiresAt: string | undefined): boolean => {
    if (!expiresAt) return false;
    return new Date(expiresAt) < new Date();
  };

  const hasValidToken = config.token && !isTokenExpired(config.tokenExpiresAt);
  // The app reads with its own short-lived credentials, so the user token says nothing.
  const isApp = config.connectionKind === "github_app";
  const isHealthy =
    !connectionStatus ||
    connectionStatus === IntegrationConnectionStatus.Connected;

  return (
    <Card variant="outlined">
      <CardContent>
        <Box display="flex" alignItems="center" gap={1} mb={2}>
          {isHealthy ? (
            <CheckCircleIcon color="success" />
          ) : (
            <WarningIcon color="warning" />
          )}
          <Typography variant="h6">
            {t(KEYS.integrations.github.connectionStatus)}
          </Typography>
        </Box>

        {!isHealthy && healthMessage && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            {healthMessage}
          </Alert>
        )}

        <List dense>
          {isApp && config.installationAccount && (
            <ListItem>
              <ListItemIcon>
                <CheckCircleIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary={t(KEYS.integrations.github.installationAccount)}
                secondary={config.installationAccount.login}
              />
            </ListItem>
          )}

          {isApp && config.repositories && (
            <ListItem>
              <ListItemIcon>
                <ScheduleIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary={t(KEYS.integrations.github.connectedRepositories)}
                secondary={config.repositories
                  .map(({ fullName }) => fullName)
                  .join(", ")}
              />
            </ListItem>
          )}

          {/* Connected Account */}
          {config.organization && (
            <ListItem>
              <ListItemIcon>
                <CheckCircleIcon fontSize="small" color="success" />
              </ListItemIcon>
              <ListItemText
                primary={t(KEYS.integrations.github.connectedOrganization)}
                secondary={config.organization}
              />
            </ListItem>
          )}

          {/* OAuth Scopes */}
          {config.scope && (
            <ListItem>
              <ListItemIcon>
                <TokenIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary={t(KEYS.integrations.github.grantedScopes)}
                secondary={
                  <Box sx={{ mt: 0.5 }}>
                    {config.scope.split(" ").map((scope) => (
                      <Chip
                        key={scope}
                        label={scope}
                        size="small"
                        variant="outlined"
                        sx={{ mr: 0.5, mb: 0.5 }}
                      />
                    ))}
                  </Box>
                }
              />
            </ListItem>
          )}

          {/* Token Status */}
          {!isApp && (
            <ListItem>
              <ListItemIcon>
                <TokenIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary={t(KEYS.integrations.github.accessToken)}
                secondary={
                  <Box
                    display="flex"
                    alignItems="center"
                    gap={1}
                    sx={{ mt: 0.5 }}
                  >
                    {hasValidToken ? (
                      <>
                        <Chip
                          label={t(KEYS.common.active)}
                          size="small"
                          color="success"
                        />
                        {config.tokenExpiresAt && (
                          <Typography variant="caption" color="text.secondary">
                            {t(KEYS.integrations.github.expiresAt, {
                              date: formatDate(config.tokenExpiresAt),
                            })}
                          </Typography>
                        )}
                      </>
                    ) : (
                      <Chip
                        label={t(KEYS.integrations.github.expired)}
                        size="small"
                        color="error"
                      />
                    )}
                  </Box>
                }
              />
            </ListItem>
          )}

          {/* Last Sync */}
          {lastConnectionCheck && (
            <ListItem>
              <ListItemIcon>
                <DateIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary={t(KEYS.integrations.github.lastSync)}
                secondary={formatDate(lastConnectionCheck)}
              />
            </ListItem>
          )}

          {/* Primary Repository */}
          {config.primaryRepository && (
            <ListItem>
              <ListItemIcon>
                <ScheduleIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary={t(KEYS.integrations.github.primaryRepository)}
                secondary={config.primaryRepository.fullName}
              />
            </ListItem>
          )}
        </List>
      </CardContent>
    </Card>
  );
};
