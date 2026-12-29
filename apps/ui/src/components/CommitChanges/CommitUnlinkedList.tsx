import { useTranslation } from "react-i18next";
import { Chip, Stack, Typography } from "@mui/material";
import type { ProjectChangeCommitUnlinkedRecord } from "@hey-hey/ui-common/api";

/** Old records can pile up, so the list scrolls inside this height. */
const LIST_MAX_HEIGHT = 160;

export interface CommitUnlinkedListProps {
  records: readonly ProjectChangeCommitUnlinkedRecord[];
}

/** The records a commit request marked committed without a commit link. */
export function CommitUnlinkedList({ records }: CommitUnlinkedListProps) {
  const { t } = useTranslation();
  if (records.length === 0) {
    return null;
  }

  return (
    <Stack spacing={1}>
      <Typography variant="subtitle2">
        {t("changes.commitAgent.unlinkedHeading")}
      </Typography>
      <Stack
        spacing={0.75}
        data-testid="commit-unlinked"
        sx={{ maxHeight: LIST_MAX_HEIGHT, overflowY: "auto", flexShrink: 0 }}
      >
        {records.map((record) => (
          <Stack
            key={record.implementReportId}
            direction="row"
            spacing={1.25}
            alignItems="center"
            sx={{
              flexShrink: 0,
              border: 1,
              borderColor: "divider",
              borderRadius: 1,
              px: 1.25,
              py: 1,
            }}
            data-testid="commit-unlinked-record"
          >
            <Chip
              size="small"
              color="success"
              label={t("changes.commitAgent.left.record")}
            />
            <Stack sx={{ minWidth: 0 }}>
              <Typography variant="body2" fontWeight={600}>
                {record.title ??
                  t("changes.commitAgent.left.recordUntitled", {
                    id: record.implementReportId.slice(0, 8),
                  })}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {t("changes.commitAgent.unlinkedReason")}
              </Typography>
            </Stack>
          </Stack>
        ))}
      </Stack>
    </Stack>
  );
}
