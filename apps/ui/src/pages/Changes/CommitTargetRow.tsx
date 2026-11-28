import { useTranslation } from "react-i18next";
import { Box, Chip, Stack, Typography } from "@mui/material";
import AssignmentOutlinedIcon from "@mui/icons-material/AssignmentOutlined";
import ChatBubbleOutlineIcon from "@mui/icons-material/ChatBubbleOutline";
import type { ProjectChangeCommitTarget } from "@hey-hey/ui-common/api";

/** One session and Service in the preview; External work rows are muted with their reason. */
export function CommitTargetRow({
  target,
  externalReason,
  children,
}: {
  target: ProjectChangeCommitTarget;
  /** Present for External work: why this target is not part of the request. */
  externalReason?: string;
  /** Status or actions shown at the end of the row. */
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const isConversation = target.subject === "CONVERSATION";
  const title = target.title ?? t("changes.bulkCommit.entityConversation");
  const detail = [
    ...(isConversation && target.title
      ? [t("changes.bulkCommit.entityConversation")]
      : []),
    t("changes.bulkCommit.fileCount", { count: target.fileCount }),
    ...(externalReason ? [externalReason] : []),
  ].join(" · ");
  const Icon = isConversation ? ChatBubbleOutlineIcon : AssignmentOutlinedIcon;

  return (
    <Stack
      direction="row"
      spacing={1.25}
      alignItems="center"
      data-testid={externalReason ? "commit-external-row" : "commit-target-row"}
      data-session-id={target.agentSessionId}
      data-service-id={target.serviceId}
      aria-disabled={externalReason ? true : undefined}
      sx={{
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        px: 1.25,
        py: 1,
        ...(externalReason
          ? { bgcolor: "action.hover", color: "text.disabled" }
          : {}),
      }}
    >
      <Icon fontSize="small" color={externalReason ? "disabled" : "action"} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" fontWeight={600} noWrap>
          {title}
        </Typography>
        <Typography
          variant="caption"
          color={externalReason ? "text.disabled" : "text.secondary"}
          data-testid="commit-target-detail"
        >
          {detail}
        </Typography>
      </Box>
      <Chip size="small" label={target.serviceName} />
      {children}
    </Stack>
  );
}
