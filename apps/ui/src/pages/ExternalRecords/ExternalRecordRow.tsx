import type { ExternalRecordDto } from "@hey-hey/contracts/api";
import { WebPathService } from "@hey-hey/ui-common/services";
import { Button, Chip, Stack, Typography } from "@mui/material";
import React from "react";
import { Link as RouterLink } from "react-router-dom";
import {
  PROVIDER_LABELS,
  RECORD_TYPE_LABELS,
  formatLastObserved,
  formatRecordLocator,
  formatSourceUpdated,
} from "./externalRecordLabels";

export const ExternalRecordRow: React.FC<{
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
