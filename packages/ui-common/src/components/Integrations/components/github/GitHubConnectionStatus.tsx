import React from "react";
import {
  Box,
  Typography,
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
import DateIcon from "@mui/icons-material/DateRange";
import { useTranslation } from "react-i18next";
import { KEYS } from "../../../../i18n/keys";
import type { GitHubIntegrationConfig } from "../../../../api";
import { IntegrationConnectionStatus } from "../../../../api";

interface GitHubConnectionStatusProps {
  config: GitHubIntegrationConfig;
  lastConnectionCheck?: string;
  connectionStatus: IntegrationConnectionStatus;
  healthMessage?: string;
}

/**
 * Displays GitHub App connection health and selected repositories.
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

  const isHealthy = connectionStatus === IntegrationConnectionStatus.Connected;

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
          {config.installationAccount && (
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

          {config.repositories && (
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
