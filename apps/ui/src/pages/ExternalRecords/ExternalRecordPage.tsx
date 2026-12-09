import {
  isExternalRecordRetrievalError,
  isMissing,
  useExternalRecord,
  useProject,
} from "@hey-hey/ui-common/data";
import { useUserIdentity } from "@hey-hey/ui-common/hooks";
import { compose } from "@hey-hey/ui-common/i18n";
import { WebPathService } from "@hey-hey/ui-common/services";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Stack,
  Typography,
} from "@mui/material";
import React from "react";
import { useParams } from "react-router-dom";
import {
  DetailPageContainer,
  DetailPageHeader,
  PageBreadcrumbs,
} from "../../components/Layout";
import {
  CURRENT_SOURCE_ERROR_MESSAGE,
  ExternalRecordViewerShell,
} from "./ExternalRecordViewerShell";
import { formatLastObserved } from "./externalRecordLabels";

/**
 * Canonical record-scoped page. The durable External Record envelope gates
 * everything else: while it is hidden (loading, refused, missing or failed)
 * no provider content, relationships or conversation is shown or requested.
 */
export const ExternalRecordPage: React.FC = () => {
  const { projectId = "", externalRecordId = "" } = useParams<{
    projectId: string;
    externalRecordId: string;
  }>();
  const organizationId = useUserIdentity()?.currentOrgId ?? "";

  const { data: project } = useProject(organizationId, projectId, {
    enabled: !!organizationId && !!projectId,
    preferStale: true,
  });

  const record = useExternalRecord(organizationId, projectId, externalRecordId);

  // A failed refresh keeps the record already loaded on screen.
  const hasRecord = record.data !== null;
  const showNotFound = !hasRecord && isMissing(record.error);
  const showUnreadable =
    !hasRecord && isExternalRecordRetrievalError(record.error);
  const showError =
    !hasRecord && record.error !== null && !showNotFound && !showUnreadable;
  const showRefreshError = hasRecord && record.error !== null;

  return (
    <>
      <PageBreadcrumbs
        sx={{ mb: 2 }}
        items={[
          { label: "Projects", to: "/projects" },
          {
            label: project?.name ?? compose("{{term.Project}}"),
            to: `/projects/${projectId}`,
            type: project?.name ? "project" : undefined,
          },
          {
            label: "External records",
            to: WebPathService.externalRecords({ projectId }),
          },
          ...(record.data
            ? [{ label: record.data.displayLabel, isCurrent: true }]
            : []),
        ]}
      />

      <DetailPageContainer>
        {record.isLoading ? (
          <Box
            data-testid="external-record-loading"
            sx={{ display: "flex", justifyContent: "center", py: 6 }}
          >
            <CircularProgress size={28} />
          </Box>
        ) : null}

        {showNotFound ? (
          <Alert
            action={
              <Button
                color="inherit"
                data-testid="external-record-not-found-retry"
                onClick={() => void record.refetch()}
                size="small"
              >
                Retry
              </Button>
            }
            data-testid="external-record-not-found"
            severity="info"
            sx={{ m: 3 }}
          >
            This external record does not exist in this project.
          </Alert>
        ) : null}

        {showUnreadable ? (
          <Alert
            data-testid="external-record-unreadable"
            severity="error"
            sx={{ m: 3 }}
          >
            {CURRENT_SOURCE_ERROR_MESSAGE}
          </Alert>
        ) : null}

        {showError ? (
          <Alert
            action={
              <Button
                color="inherit"
                data-testid="external-record-retry"
                onClick={() => void record.refetch()}
                size="small"
              >
                Retry
              </Button>
            }
            data-testid="external-record-error"
            severity="error"
            sx={{ m: 3 }}
          >
            This external record could not be loaded.
          </Alert>
        ) : null}

        {record.data ? (
          <>
            <DetailPageHeader title={record.data.displayLabel} />
            {showRefreshError ? (
              <Alert
                action={
                  <Button
                    color="inherit"
                    data-testid="external-record-refresh-retry"
                    onClick={() => void record.refetch()}
                    size="small"
                  >
                    Retry
                  </Button>
                }
                data-testid="external-record-refresh-error"
                severity="warning"
                sx={{ mx: 3, mb: 2 }}
              >
                This external record could not be refreshed. Showing the last
                loaded details.
              </Alert>
            ) : null}
            <Stack
              data-external-record-id={record.data.id}
              data-testid="external-record-envelope"
              spacing={0.5}
              sx={{ px: 3, pb: 2 }}
            >
              <Typography color="text.secondary" variant="body2">
                {formatLastObserved(record.data.observedAt)}
              </Typography>
            </Stack>
            <ExternalRecordViewerShell
              organizationId={organizationId}
              projectId={projectId}
              record={record.data}
            />
          </>
        ) : null}
      </DetailPageContainer>
    </>
  );
};
