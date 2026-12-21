import { useTranslation } from "react-i18next";
import { Chip, Stack, Typography } from "@mui/material";
import {
  CommitLeftUncommittedItemKindEnum,
  type CommitLeftUncommittedItem,
} from "@hey-hey/ui-common/api";

export interface CommitLeftUncommittedListProps {
  items: readonly CommitLeftUncommittedItem[];
}

/** The records and files a commit request left uncommitted, with its reasons. */
export function CommitLeftUncommittedList({
  items,
}: CommitLeftUncommittedListProps) {
  const { t } = useTranslation();
  if (items.length === 0) {
    return null;
  }

  return (
    <Stack spacing={1} data-testid="commit-left-uncommitted">
      <Typography variant="subtitle2">
        {t("changes.commitAgent.leftHeading")}
      </Typography>
      {items.map((item, index) => {
        const isFile = item.kind === CommitLeftUncommittedItemKindEnum.File;
        return (
          <Stack
            key={`${item.kind}:${item.path ?? item.implementReportId ?? index}`}
            direction="row"
            spacing={1.25}
            alignItems="center"
            sx={{
              border: 1,
              borderColor: "warning.light",
              bgcolor: "warning.50",
              borderRadius: 1,
              px: 1.25,
              py: 1,
            }}
            data-testid="commit-left-item"
          >
            <Chip
              size="small"
              color="warning"
              label={t(
                isFile
                  ? "changes.commitAgent.left.file"
                  : "changes.commitAgent.left.record",
              )}
            />
            <Stack sx={{ minWidth: 0 }}>
              <Typography
                variant="body2"
                fontWeight={600}
                sx={isFile ? { fontFamily: "monospace" } : undefined}
              >
                {isFile
                  ? item.path
                  : (item.title ??
                    t("changes.commitAgent.left.recordUntitled", {
                      id: item.implementReportId?.slice(0, 8) ?? "",
                    }))}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {item.reason}
              </Typography>
            </Stack>
          </Stack>
        );
      })}
    </Stack>
  );
}
