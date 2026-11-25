import {
  ExternalRecordProvider,
  ExternalRecordType,
} from "@hey-hey/contracts/api";
import {
  isMissing,
  useExternalRecords,
  useProject,
} from "@hey-hey/ui-common/data";
import { useUserIdentity } from "@hey-hey/ui-common/hooks";
import { compose } from "@hey-hey/ui-common/i18n";
import { WebPathService } from "@hey-hey/ui-common/services";
import {
  Alert,
  Box,
  Button,
  Chip,
  MenuItem,
  Paper,
  Skeleton,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import React, { useState } from "react";
import { Link as RouterLink, useParams } from "react-router-dom";
import type { ExternalRecordDto } from "@hey-hey/contracts/api";
import {
  DetailPageContainer,
  DetailPageHeader,
  PageBreadcrumbs,
} from "../../components/Layout";
import {
  PROVIDER_LABELS,
  RECORD_TYPE_LABELS,
  formatLastObserved,
  formatRecordLocator,
  formatSourceUpdated,
} from "./externalRecordLabels";

const SKELETON_ROWS = 3;

const formatRecordCount = (count: number, hasMore: boolean): string => {
  if (hasMore) {
    return `${count} shown · more available`;
  }
  return count === 1 ? "1 record" : `${count} records`;
};

const ExternalRecordRow: React.FC<{
  projectId: string;
  record: ExternalRecordDto;
}> = ({ projectId, record }) => {
  const recordPath = WebPathService.externalRecord({
    projectId,
    externalRecordId: record.id,
  });
  return (
    <Stack
      alignItems={{ xs: "stretch", md: "center" }}
      component="li"
      data-external-record-id={record.id}
      data-testid="external-record-row"
      direction={{ xs: "column", md: "row" }}
      spacing={1.5}
      sx={{
        px: 2,
        py: 1.5,
        borderBottom: 1,
        borderColor: "divider",
        "&:last-of-type": { borderBottom: 0 },
      }}
    >
      <Stack spacing={0.75} sx={{ flex: 1, minWidth: 0 }}>
        <Stack direction="row" spacing={1}>
          <Chip
            label={PROVIDER_LABELS[record.provider]}
            size="small"
            variant="outlined"
          />
          <Chip
            label={RECORD_TYPE_LABELS[record.recordType]}
            size="small"
            variant="outlined"
          />
        </Stack>
        <Typography sx={{ fontWeight: 600 }} variant="body1">
          {record.displayLabel}
        </Typography>
        <Typography color="text.secondary" variant="body2">
          {formatRecordLocator(record)}
        </Typography>
        <Typography
          color="text.secondary"
          data-testid="external-record-row-observed"
          variant="body2"
        >
          {formatLastObserved(record.observedAt)}
          {record.sourceUpdatedAt
            ? ` · ${formatSourceUpdated(record.sourceUpdatedAt)}`
            : ""}
        </Typography>
      </Stack>
      <Button
        component={RouterLink}
        data-testid="external-record-row-link"
        size="small"
        to={recordPath}
        variant="outlined"
      >
        Open record
      </Button>
    </Stack>
  );
};

const ANY = "";

const PROVIDERS = Object.values(ExternalRecordProvider);
const RECORD_TYPES = Object.values(ExternalRecordType);

const isProvider = (value: string): value is ExternalRecordProvider =>
  PROVIDERS.some((provider) => provider === value);

const isRecordType = (value: string): value is ExternalRecordType =>
  RECORD_TYPES.some((recordType) => recordType === value);

/** A date input's day, as the inclusive start or end of that local day. */
const toDayBoundary = (day: string, edge: "start" | "end"): string | null => {
  if (!day) {
    return null;
  }
  const time = edge === "start" ? "T00:00:00.000" : "T23:59:59.999";
  const parsed = new Date(`${day}${time}`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
};

export const ExternalRecordsPage: React.FC = () => {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const organizationId = useUserIdentity()?.currentOrgId ?? "";

  const [provider, setProvider] = useState<ExternalRecordProvider | null>(null);
  const [recordType, setRecordType] = useState<ExternalRecordType | null>(null);
  const [startDay, setStartDay] = useState("");
  const [endDay, setEndDay] = useState("");
  const [query, setQuery] = useState("");

  const { data: project } = useProject(organizationId, projectId, {
    enabled: !!organizationId && !!projectId,
    preferStale: true,
  });

  const records = useExternalRecords(organizationId, projectId, {
    provider,
    recordType,
    startDate: toDayBoundary(startDay, "start"),
    endDate: toDayBoundary(endDay, "end"),
    query,
  });

  const showLoading = records.isLoading;
  const showNotFound = !records.isLoading && isMissing(records.error);
  const showError =
    !records.isLoading && records.error !== null && !showNotFound;
  const showEmpty = !showError && !showNotFound && records.isEmpty;
  const showRows = !showError && !showNotFound && records.data.length > 0;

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
          { label: "External records", isCurrent: true },
        ]}
      />

      <DetailPageContainer>
        <DetailPageHeader title="External records" />

        <Stack
          alignItems="center"
          direction="row"
          justifyContent="space-between"
          spacing={2}
          sx={{ px: 3, pb: 2 }}
        >
          <Typography color="text.secondary" variant="body2">
            Durable pointers to information from connected tools.
          </Typography>
          <Stack alignItems="center" direction="row" spacing={1}>
            {records.isReady ? (
              <Chip
                data-testid="external-records-count"
                label={formatRecordCount(records.data.length, records.hasMore)}
                size="small"
              />
            ) : null}
            {showRows || showEmpty ? (
              <Button
                data-testid="external-records-refresh"
                disabled={records.isFetching}
                onClick={() => void records.refetch()}
                size="small"
                variant="outlined"
              >
                Refresh
              </Button>
            ) : null}
          </Stack>
        </Stack>

        <Stack spacing={2} sx={{ px: 3, pb: 3 }}>
          <Stack
            data-testid="external-records-filters"
            direction={{ xs: "column", md: "row" }}
            spacing={2}
          >
            <TextField
              label="Provider"
              onChange={(event) =>
                setProvider(
                  isProvider(event.target.value) ? event.target.value : null,
                )
              }
              select
              size="small"
              slotProps={{
                htmlInput: {
                  "data-testid": "external-records-provider-filter",
                },
              }}
              sx={{ minWidth: 160 }}
              value={provider ?? ANY}
            >
              <MenuItem value={ANY}>Any provider</MenuItem>
              {PROVIDERS.map((value) => (
                <MenuItem key={value} value={value}>
                  {PROVIDER_LABELS[value]}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              label="Type"
              onChange={(event) =>
                setRecordType(
                  isRecordType(event.target.value) ? event.target.value : null,
                )
              }
              select
              size="small"
              slotProps={{
                htmlInput: { "data-testid": "external-records-type-filter" },
              }}
              sx={{ minWidth: 160 }}
              value={recordType ?? ANY}
            >
              <MenuItem value={ANY}>Any type</MenuItem>
              {RECORD_TYPES.map((value) => (
                <MenuItem key={value} value={value}>
                  {RECORD_TYPE_LABELS[value]}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              label="Observed from"
              onChange={(event) => setStartDay(event.target.value)}
              size="small"
              slotProps={{
                inputLabel: { shrink: true },
                htmlInput: {
                  "data-testid": "external-records-start-date-filter",
                },
              }}
              type="date"
              value={startDay}
            />
            <TextField
              label="Observed to"
              onChange={(event) => setEndDay(event.target.value)}
              size="small"
              slotProps={{
                inputLabel: { shrink: true },
                htmlInput: {
                  "data-testid": "external-records-end-date-filter",
                },
              }}
              type="date"
              value={endDay}
            />
            <TextField
              label="Search"
              placeholder="Title or owner/repo #314"
              onChange={(event) => setQuery(event.target.value)}
              size="small"
              slotProps={{
                htmlInput: { "data-testid": "external-records-search" },
              }}
              sx={{ flex: 1 }}
              value={query}
            />
          </Stack>

          {showLoading ? (
            <Paper data-testid="external-records-loading" variant="outlined">
              {Array.from({ length: SKELETON_ROWS }, (_, index) => (
                <Box key={index} sx={{ px: 2, py: 1.5 }}>
                  <Skeleton variant="text" width="30%" />
                  <Skeleton variant="text" width="60%" />
                  <Skeleton variant="text" width="40%" />
                </Box>
              ))}
            </Paper>
          ) : null}

          {showNotFound ? (
            <Alert
              action={
                <Button
                  color="inherit"
                  data-testid="external-records-not-found-retry"
                  onClick={() => void records.refetch()}
                  size="small"
                >
                  Retry
                </Button>
              }
              data-testid="external-records-not-found"
              severity="info"
            >
              External records for this project could not be found.
            </Alert>
          ) : null}

          {showError ? (
            <Alert
              action={
                <Button
                  color="inherit"
                  data-testid="external-records-retry"
                  onClick={() => void records.refetch()}
                  size="small"
                >
                  Retry
                </Button>
              }
              data-testid="external-records-error"
              severity="error"
            >
              External records could not be loaded.
            </Alert>
          ) : null}

          {showEmpty ? (
            <Paper
              data-testid="external-records-empty"
              sx={{ p: 3, textAlign: "center" }}
              variant="outlined"
            >
              <Typography color="text.secondary" variant="body2">
                No external records match these filters.
              </Typography>
            </Paper>
          ) : null}

          {showRows ? (
            <Paper data-testid="external-records-list" variant="outlined">
              <Stack component="ul" sx={{ listStyle: "none", m: 0, p: 0 }}>
                {records.data.map((record) => (
                  <ExternalRecordRow
                    key={record.id}
                    projectId={projectId}
                    record={record}
                  />
                ))}
              </Stack>
            </Paper>
          ) : null}

          {(showRows || showEmpty) && records.refreshError ? (
            <Alert
              action={
                <Button
                  color="inherit"
                  data-testid="external-records-refresh-retry"
                  onClick={() => void records.refetch()}
                  size="small"
                >
                  Retry
                </Button>
              }
              data-testid="external-records-refresh-error"
              severity="warning"
            >
              External records could not be refreshed. Showing the last loaded
              results.
            </Alert>
          ) : null}

          {showRows && records.nextPageError ? (
            <Alert
              action={
                <Button
                  color="inherit"
                  data-testid="external-records-next-page-retry"
                  onClick={records.fetchNextPage}
                  size="small"
                >
                  Retry
                </Button>
              }
              data-testid="external-records-next-page-error"
              severity="error"
            >
              More external records could not be loaded.
            </Alert>
          ) : null}

          {showRows && records.hasMore && !records.nextPageError ? (
            <Box sx={{ display: "flex", justifyContent: "center" }}>
              <Button
                data-testid="external-records-load-more"
                disabled={records.isFetchingNextPage}
                onClick={records.fetchNextPage}
                variant="outlined"
              >
                {records.isFetchingNextPage ? "Loading…" : "Load more"}
              </Button>
            </Box>
          ) : null}
        </Stack>
      </DetailPageContainer>
    </>
  );
};
