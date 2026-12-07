import type { ExternalRecordDto } from "@hey-hey/contracts/api";
import { useExternalRecordCurrentSource } from "@hey-hey/ui-common/data";
import { WebPathService } from "@hey-hey/ui-common/services";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  Paper,
  Stack,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import React from "react";
import { Link as RouterLink } from "react-router-dom";
import { ExternalRecordConversation } from "./ExternalRecordConversation";
import { ExternalRecordRelationships } from "./ExternalRecordRelationships";
import { GitHubIssueViewer } from "./GitHubIssueViewer";
import { GitHubPullRequestViewer } from "./GitHubPullRequestViewer";
import {
  PROVIDER_LABELS,
  RECORD_TYPE_LABELS,
  formatObservedAt,
  formatRecordLocator,
} from "./externalRecordLabels";

/** The one treatment for every current-source failure. */
export const CURRENT_SOURCE_ERROR_MESSAGE =
  "We encountered an error retrieving the data for this external record.";

export interface ExternalRecordViewerShellProps {
  organizationId: string;
  projectId: string;
  record: ExternalRecordDto;
}

/**
 * Current-source viewer beside the record's conversation: about two-thirds
 * and one-third on desktop, one column on smaller screens.
 */
export const ExternalRecordViewerShell: React.FC<
  ExternalRecordViewerShellProps
> = ({ organizationId, projectId, record }) => {
  const theme = useTheme();
  const isSplit = useMediaQuery(theme.breakpoints.up("md"));

  const source = useExternalRecordCurrentSource({
    organizationId,
    projectId,
    externalRecordId: record.id,
    revision: record.revision,
  });

  const sourceUrl = source.data?.htmlUrl ?? null;

  const handleRefresh = () => {
    void source.refetch();
  };

  return (
    <Stack
      data-testid="external-record-viewer-shell"
      spacing={2}
      sx={{ px: 3, pb: 3 }}
    >
      <Stack
        alignItems={{ xs: "flex-start", sm: "center" }}
        direction={{ xs: "column", sm: "row" }}
        justifyContent="space-between"
        spacing={1}
      >
        <Stack spacing={0.5}>
          <Typography color="text.secondary" variant="body2">
            {`${PROVIDER_LABELS[record.provider]} ${RECORD_TYPE_LABELS[record.recordType].toLowerCase()} · ${formatRecordLocator(record)}`}
          </Typography>
          {source.status === "success" && source.retrievedAt !== null ? (
            <Stack alignItems="center" direction="row" spacing={1}>
              <Chip
                data-testid="external-record-current-badge"
                label="Current provider data"
                size="small"
                variant="outlined"
              />
              <Typography
                color="text.secondary"
                data-testid="external-record-retrieved-at"
                variant="caption"
              >
                {`Retrieved ${formatObservedAt(new Date(source.retrievedAt).toISOString())}`}
              </Typography>
            </Stack>
          ) : null}
        </Stack>
        <Stack direction="row" flexWrap="wrap" gap={1}>
          <Button
            component={RouterLink}
            data-testid="external-record-back"
            size="small"
            to={WebPathService.externalRecords({ projectId })}
            variant="text"
          >
            Back to records
          </Button>
          <Button
            data-testid="external-record-source-refresh"
            disabled={source.isFetching}
            onClick={handleRefresh}
            size="small"
            variant="outlined"
          >
            Refresh
          </Button>
          {sourceUrl ? (
            <Button
              data-testid="external-record-source-link"
              endIcon={<OpenInNewIcon fontSize="small" />}
              href={sourceUrl}
              rel="noopener noreferrer"
              size="small"
              target="_blank"
              variant="contained"
            >
              Open in GitHub
            </Button>
          ) : null}
        </Stack>
      </Stack>

      <Box
        data-layout={isSplit ? "split" : "stacked"}
        data-testid="external-record-split"
        sx={{
          display: "grid",
          gap: 2,
          alignItems: "start",
          gridTemplateColumns: isSplit
            ? "minmax(0, 2fr) minmax(0, 1fr)"
            : "minmax(0, 1fr)",
        }}
      >
        <Paper
          data-testid="external-record-viewer"
          sx={{ p: 2, minWidth: 0 }}
          variant="outlined"
        >
          <Stack spacing={2}>
            {source.status === "loading" ? (
              <Box
                data-testid="external-record-source-loading"
                sx={{ display: "flex", justifyContent: "center", py: 4 }}
              >
                <CircularProgress size={24} />
              </Box>
            ) : null}

            {source.status === "error" ? (
              <Alert
                data-testid="external-record-source-error"
                severity="error"
              >
                {CURRENT_SOURCE_ERROR_MESSAGE}
              </Alert>
            ) : null}

            {source.data?.type === "GITHUB_PULL_REQUEST" ? (
              <GitHubPullRequestViewer source={source.data} />
            ) : null}
            {source.data?.type === "GITHUB_ISSUE" ? (
              <GitHubIssueViewer source={source.data} />
            ) : null}

            <Divider />

            <ExternalRecordRelationships
              externalRecordId={record.id}
              organizationId={organizationId}
              projectId={projectId}
            />
          </Stack>
        </Paper>

        <Paper
          data-testid="external-record-conversation-pane"
          sx={{ p: 2, minWidth: 0 }}
          variant="outlined"
        >
          <ExternalRecordConversation
            externalRecordId={record.id}
            organizationId={organizationId}
            projectId={projectId}
          />
        </Paper>
      </Box>
    </Stack>
  );
};
