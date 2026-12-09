import { AgentSessionListSort, AgentSessionType } from "@hey-hey/ui-common/api";
import { getAgentSessionCurrentStatePresentation } from "@hey-hey/ui-common/components";
import { usePaginatedAgentSessions } from "@hey-hey/ui-common/data";
import { useUserIdentity } from "@hey-hey/ui-common/hooks";
import { WebPathService } from "@hey-hey/ui-common/services";
import { Box, Chip, ListItemText, Typography } from "@mui/material";
import { formatDistanceToNow } from "date-fns";
import React, { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { QuickAccessLinkRow } from "./QuickAccessLinkRow";
import { QuickAccessList } from "./QuickAccessList";
import { QuickAccessPageLink } from "./QuickAccessPageLink";

const RECENT_SESSION_LIMIT = 10;

export interface SessionsTabProps {
  organizationId: string;
  projectId: string;
  onNavigated: () => void;
}

export const SessionsTab: React.FC<SessionsTabProps> = ({
  organizationId,
  projectId,
  onNavigated,
}) => {
  const { t } = useTranslation();
  const userId = useUserIdentity()?.userId;
  const { items, isLoading, error, refetch } = usePaginatedAgentSessions(
    organizationId,
    projectId,
    {
      userId,
      sort: AgentSessionListSort.LastMessage,
      limit: RECENT_SESSION_LIMIT,
      enabled: Boolean(userId),
    },
  );

  // The session list holds its order for readers, so a cached copy from an
  // earlier open has to be replaced explicitly to show the newest activity.
  useEffect(() => {
    if (!userId) {
      return;
    }
    refetch().catch((refetchError: unknown) => {
      console.error("Quick access could not refresh sessions:", refetchError);
    });
  }, [refetch, userId]);

  const typeLabel = (type: AgentSessionType): string => {
    if (type === AgentSessionType.EntityConversation) {
      return t("quickAccess.conversation");
    }
    // "TASK_REFINING" reads as "Task refining".
    const words = type.replace(/_/g, " ").toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
  };

  return (
    <Box
      sx={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}
      data-testid="quick-access-sessions"
    >
      <Box sx={{ flex: 1, overflow: "auto" }}>
        <QuickAccessList
          isLoading={!userId || isLoading}
          errorMessage={
            error && items.length === 0
              ? t("quickAccess.sessionsLoadFailed")
              : null
          }
          emptyMessage={items.length === 0 ? t("quickAccess.noSessions") : null}
        >
          {items.map(({ agentSession, parentEntity, lastMessage }) => {
            const activityAt = lastMessage?.createdAt ?? agentSession.createdAt;
            const isRunning = getAgentSessionCurrentStatePresentation(
              agentSession.currentState,
            ).isActive;
            const href = WebPathService.agentSession({
              projectId,
              agentSessionId: agentSession.id,
            });

            return (
              <QuickAccessLinkRow
                key={agentSession.id}
                itemId={agentSession.id}
                testId="quick-access-session-row"
                href={href}
                preview={{
                  entityId: agentSession.id,
                  entityType: "agent_session",
                  organizationId,
                  projectId,
                }}
                onNavigated={onNavigated}
              >
                <ListItemText
                  primary={agentSession.title}
                  secondary={[typeLabel(agentSession.type), parentEntity?.name]
                    .filter(Boolean)
                    .join(" · ")}
                  slotProps={{
                    primary: { variant: "body2", noWrap: true },
                    secondary: { variant: "caption", noWrap: true },
                  }}
                />
                {isRunning ? (
                  <Chip
                    size="small"
                    color="info"
                    label={t("quickAccess.running")}
                    sx={{ flexShrink: 0 }}
                  />
                ) : activityAt ? (
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ flexShrink: 0, whiteSpace: "nowrap" }}
                  >
                    {formatDistanceToNow(new Date(activityAt), {
                      addSuffix: true,
                    })}
                  </Typography>
                ) : null}
              </QuickAccessLinkRow>
            );
          })}
        </QuickAccessList>
      </Box>
      <QuickAccessPageLink
        page={t("quickAccess.sessions")}
        href={WebPathService.projectAgentsCoding({ projectId })}
        onNavigated={onNavigated}
      />
    </Box>
  );
};
