import {
  WorkflowName,
  type ConversationResponseDto,
} from "@hey-hey/contracts/api";
import { useUserIdentity } from "@hey-hey/ui-common/hooks";
import ArchiveOutlinedIcon from "@mui/icons-material/ArchiveOutlined";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import {
  Box,
  CircularProgress,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemText,
  Popover,
  Tab,
  Tabs,
} from "@mui/material";
import React, { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { GoalConversationArchiveDialog } from "./GoalConversationArchiveDialog";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

export interface GoalConversationPickerProps {
  organizationId: string;
  projectId: string;
  conversations: ConversationResponseDto[];
  activeConversationId: string | null;
  isGoalPmActive: boolean;
  isLoading: boolean;
  onGoalPmSelect: () => void;
  onConversationSelect: (conversationId: string) => void;
  onConversationArchived: (conversationId: string) => void;
}

export const GoalConversationPicker: React.FC<GoalConversationPickerProps> = ({
  organizationId,
  projectId,
  conversations,
  activeConversationId,
  isGoalPmActive,
  isLoading,
  onGoalPmSelect,
  onConversationSelect,
  onConversationArchived,
}) => {
  const { startAgentSessions } = useProjectAccess();
  const { t } = useTranslation();
  const currentUserId = useUserIdentity()?.userId;
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [conversationToArchive, setConversationToArchive] =
    useState<ConversationResponseDto | null>(null);

  const otherConversations = useMemo(
    () =>
      conversations
        .filter(
          (conversation) => conversation.workflowName !== WorkflowName.GoalPm,
        )
        .sort(
          (left, right) =>
            new Date(right.updatedAt).getTime() -
            new Date(left.updatedAt).getTime(),
        ),
    [conversations],
  );

  const conversationLabel = (conversation: ConversationResponseDto): string =>
    conversation.title?.trim() ||
    t("goals.conversations.fromDate", {
      date: new Date(conversation.updatedAt).toLocaleDateString(),
      defaultValue: "Conversation from {{date}}",
    });

  const activeOther = isGoalPmActive
    ? undefined
    : otherConversations.find(
        (conversation) => conversation.id === activeConversationId,
      );

  const handleSelect = (conversationId: string) => {
    setMenuAnchor(null);
    onConversationSelect(conversationId);
  };

  const handleArchiveRequest = (conversation: ConversationResponseDto) => {
    setMenuAnchor(null);
    setConversationToArchive(conversation);
  };

  return (
    <Box
      data-testid="goal-conversation-picker"
      sx={{ borderBottom: 1, borderColor: "divider", minWidth: 0 }}
    >
      <Tabs
        value={isGoalPmActive ? "goal-pm" : "other"}
        aria-label={t("goals.conversations.list", "Goal conversations")}
      >
        <Tab
          value="goal-pm"
          label={t("goals.conversations.goalPm", "Goal PM")}
          onClick={onGoalPmSelect}
          data-testid="goal-pm-button"
          sx={{ flexShrink: 0, textTransform: "none" }}
        />
        <Tab
          value="other"
          label={
            <Box
              component="span"
              sx={{
                maxWidth: "100%",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {activeOther
                ? conversationLabel(activeOther)
                : t("goals.conversations.others", {
                    total: otherConversations.length,
                    defaultValue: "Other conversations ({{total}})",
                  })}
            </Box>
          }
          icon={
            isLoading ? <CircularProgress size={16} /> : <ArrowDropDownIcon />
          }
          iconPosition="end"
          aria-haspopup="true"
          aria-expanded={Boolean(menuAnchor)}
          disabled={otherConversations.length === 0}
          onClick={(event) => setMenuAnchor(event.currentTarget)}
          data-testid="goal-conversation-dropdown"
          sx={{ minWidth: 0, flexShrink: 1, textTransform: "none" }}
        />
      </Tabs>

      <Popover
        open={Boolean(menuAnchor)}
        anchorEl={menuAnchor}
        onClose={() => setMenuAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        slotProps={{
          paper: { sx: { width: 320, maxHeight: 360 } },
        }}
      >
        <List
          dense
          aria-label={t("goals.conversations.list", "Goal conversations")}
        >
          {otherConversations.map((conversation) => {
            const isActive = conversation.id === activeOther?.id;
            const canArchive = Boolean(
              startAgentSessions &&
              currentUserId &&
              conversation.createdBy === currentUserId,
            );
            return (
              <ListItem
                key={conversation.id}
                disablePadding
                secondaryAction={
                  canArchive ? (
                    <IconButton
                      edge="end"
                      size="small"
                      aria-label={t("goals.conversations.archiveNamed", {
                        title: conversationLabel(conversation),
                        defaultValue: "Archive {{title}}",
                      })}
                      title={t(
                        "goals.conversations.archiveTooltip",
                        "Archive conversation",
                      )}
                      onClick={() => handleArchiveRequest(conversation)}
                    >
                      <ArchiveOutlinedIcon fontSize="small" />
                    </IconButton>
                  ) : undefined
                }
              >
                <ListItemButton
                  selected={isActive}
                  aria-current={isActive ? "true" : undefined}
                  onClick={() => handleSelect(conversation.id)}
                  data-testid="goal-conversation-option"
                  data-conversation-id={conversation.id}
                >
                  <ListItemText
                    primary={conversationLabel(conversation)}
                    secondary={new Date(
                      conversation.updatedAt,
                    ).toLocaleString()}
                    slotProps={{
                      primary: { noWrap: true },
                      secondary: { noWrap: true },
                    }}
                  />
                </ListItemButton>
              </ListItem>
            );
          })}
        </List>
      </Popover>

      {conversationToArchive && (
        <GoalConversationArchiveDialog
          organizationId={organizationId}
          projectId={projectId}
          conversation={conversationToArchive}
          onClose={() => setConversationToArchive(null)}
          onArchived={onConversationArchived}
        />
      )}
    </Box>
  );
};
