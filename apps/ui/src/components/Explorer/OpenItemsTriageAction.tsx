import { IconButton, Tooltip } from "@mui/material";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import { useTranslation } from "react-i18next";
import { useModal } from "@hey-hey/ui-common/context";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

export function OpenItemsTriageAction({
  organizationId,
  projectId,
}: {
  organizationId: string;
  projectId: string;
}) {
  const { startAgentSessions } = useProjectAccess();
  const { t } = useTranslation();
  const modal = useModal();
  if (!startAgentSessions) {
    return null;
  }

  return (
    <Tooltip title={t("triage.open", "Open Items Cleanup")}>
      <IconButton
        size="small"
        data-testid="open-items-triage-action"
        aria-label={t("triage.open", "Open Items Cleanup")}
        disabled={!modal}
        onClick={(event) => {
          event.stopPropagation();
          modal?.openModal({ type: "triage", organizationId, projectId });
        }}
        sx={{ color: "text.secondary", height: 28, width: 28 }}
      >
        <AutoAwesomeOutlinedIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  );
}
