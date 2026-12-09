import { useProjectChanges } from "@hey-hey/ui-common/data";
import { WebPathService } from "@hey-hey/ui-common/services";
import { Box, Chip, ListItemText } from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import { placeLabel } from "../../pages/Changes/changePlaces";
import { summarizeChangeRecord } from "../../pages/Changes/changeRecordSummary";
import { QuickAccessLinkRow } from "./QuickAccessLinkRow";
import { QuickAccessList } from "./QuickAccessList";
import { QuickAccessPageLink } from "./QuickAccessPageLink";

const RECENT_CHANGE_LIMIT = 10;

export interface ChangesTabProps {
  organizationId: string;
  projectId: string;
  onNavigated: () => void;
}

export const ChangesTab: React.FC<ChangesTabProps> = ({
  organizationId,
  projectId,
  onNavigated,
}) => {
  const { t } = useTranslation();
  const { page, isLoading, error } = useProjectChanges({
    organizationId,
    projectId,
    limit: RECENT_CHANGE_LIMIT,
  });
  const records = page?.records ?? [];

  return (
    <Box
      sx={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}
      data-testid="quick-access-changes"
    >
      <Box sx={{ flex: 1, overflow: "auto" }}>
        <QuickAccessList
          isLoading={isLoading}
          errorMessage={error ? t("changes.loadFailed") : null}
          emptyMessage={
            records.length === 0 ? t("quickAccess.noChanges") : null
          }
        >
          {records.map((record) => {
            const { report } = record;
            if (report.payload.reportType !== "IMPLEMENT") {
              return null;
            }

            const { session, service, focal, fileCount, places, committed } =
              summarizeChangeRecord(record, report.payload);
            const details = [
              service?.displayName,
              ...places.map((place) =>
                placeLabel(place, t("changes.placeDetached")),
              ),
              t("changes.fileCount", { count: fileCount }),
            ].filter(Boolean);
            const title = focal?.displayName ?? t("changes.contextUnavailable");
            const href = WebPathService.projectChanges(projectId, {
              ...(session && { agentSessionId: session.entityId }),
              reportId: report.id,
            });

            return (
              <QuickAccessLinkRow
                key={report.id}
                itemId={report.id}
                testId="quick-access-change-row"
                href={href}
                preview={
                  focal && {
                    entityId: focal.entityId,
                    entityType:
                      focal.entityType === "DESIGN_DOC" ? "design_doc" : "task",
                    organizationId,
                    projectId,
                  }
                }
                onNavigated={onNavigated}
              >
                <ListItemText
                  primary={title}
                  secondary={details.join(" · ")}
                  slotProps={{
                    primary: { variant: "body2", noWrap: true },
                    secondary: { variant: "caption", noWrap: true },
                  }}
                />
                <Chip
                  size="small"
                  color={committed ? "success" : "warning"}
                  label={
                    committed
                      ? t("changes.committed")
                      : t("changes.uncommitted")
                  }
                  sx={{ flexShrink: 0 }}
                />
              </QuickAccessLinkRow>
            );
          })}
        </QuickAccessList>
      </Box>
      <QuickAccessPageLink
        page={t("quickAccess.changes")}
        href={WebPathService.projectChanges(projectId)}
        onNavigated={onNavigated}
      />
    </Box>
  );
};
