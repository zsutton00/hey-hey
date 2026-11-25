import type { ConversationStatus } from "@hey-hey/contracts/api";
import { ConversationStatus as ConversationStatusEnum } from "@hey-hey/contracts/api";
import { useConversations } from "@hey-hey/ui-common/data";
import { WebPathService } from "@hey-hey/ui-common/services";
import {
  Alert,
  Button,
  Link,
  List,
  ListItem,
  Skeleton,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import React, { useMemo } from "react";
import { Link as RouterLink } from "react-router-dom";
import { formatObservedAt } from "./externalRecordLabels";

export interface ExternalRecordConversationProps {
  organizationId: string;
  projectId: string;
  externalRecordId: string;
}

/** Conversation scope key for External Records (workflow-about spelling). */
export const EXTERNAL_RECORD_WORKFLOW_ABOUT_TYPE = "external-record";

/** Every persisted conversation; deleted ones are not history. */
const HISTORY_STATUSES: ConversationStatus[] = [
  ConversationStatusEnum.NotStarted,
  ConversationStatusEnum.Started,
  ConversationStatusEnum.InProgress,
  ConversationStatusEnum.GeneratingResponse,
  ConversationStatusEnum.Completed,
  ConversationStatusEnum.Failed,
  ConversationStatusEnum.Recoverable,
];

/**
 * The External Record's durable conversation history. Starting a new agent
 * session stays disabled until the External Record agent runtime exists.
 */
export const ExternalRecordConversation: React.FC<
  ExternalRecordConversationProps
> = ({ organizationId, projectId, externalRecordId }) => {
  const conversations = useConversations(organizationId, projectId, {
    workflowAboutType: EXTERNAL_RECORD_WORKFLOW_ABOUT_TYPE,
    workflowAboutId: externalRecordId,
    statuses: HISTORY_STATUSES,
  });

  // The server filters by about type and id; never show another scope's rows.
  const history = useMemo(
    () =>
      (conversations.data ?? [])
        .filter(
          (conversation) =>
            conversation.workflowAboutId === externalRecordId &&
            conversation.workflowAboutType ===
              EXTERNAL_RECORD_WORKFLOW_ABOUT_TYPE,
        )
        .sort(
          (a, b) =>
            new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
        ),
    [conversations.data, externalRecordId],
  );

  return (
    <Stack
      data-external-record-id={externalRecordId}
      data-testid="external-record-conversation"
      spacing={2}
    >
      <Stack spacing={0.5}>
        <Typography component="h2" variant="h6">
          Discuss this record
        </Typography>
        <Typography color="text.secondary" variant="caption">
          Durable conversation scoped to this External Record
        </Typography>
      </Stack>

      {conversations.isLoading ? (
        <Stack data-testid="external-record-conversation-loading" spacing={1}>
          <Skeleton height={40} variant="rounded" />
          <Skeleton height={40} variant="rounded" />
        </Stack>
      ) : null}

      {conversations.error ? (
        <Alert
          action={
            <Button
              color="inherit"
              data-testid="external-record-conversation-retry"
              onClick={() => void conversations.refetch()}
              size="small"
            >
              Retry
            </Button>
          }
          data-testid="external-record-conversation-error"
          severity="warning"
        >
          Conversation history could not be loaded.
        </Alert>
      ) : null}

      {conversations.isReady && history.length === 0 ? (
        <Typography
          color="text.secondary"
          data-testid="external-record-conversation-empty"
          variant="body2"
        >
          No conversations about this record yet.
        </Typography>
      ) : null}

      {conversations.isReady && history.length > 0 ? (
        <List dense disablePadding>
          {history.map((conversation) => (
            <ListItem
              data-conversation-id={conversation.id}
              data-testid="external-record-conversation-item"
              disableGutters
              key={conversation.id}
              sx={{ display: "block" }}
            >
              <Link
                component={RouterLink}
                sx={{ overflowWrap: "anywhere" }}
                to={WebPathService.conversation({
                  projectId,
                  conversationId: conversation.id,
                })}
              >
                {conversation.title || "Conversation"}
              </Link>
              <Typography color="text.secondary" variant="caption">
                {` · Updated ${formatObservedAt(conversation.updatedAt)}`}
              </Typography>
            </ListItem>
          ))}
        </List>
      ) : null}

      <TextField
        disabled
        fullWidth
        helperText="Starting a discussion with an agent is not available yet."
        label="Message"
        minRows={2}
        multiline
        placeholder="Ask about this External Record…"
        slotProps={{
          htmlInput: { "data-testid": "external-record-conversation-input" },
        }}
      />
      <Typography color="text.secondary" variant="caption">
        Current GitHub content is treated as untrusted source material.
      </Typography>
      <Button
        data-testid="external-record-conversation-send"
        disabled
        fullWidth
        variant="contained"
      >
        Send
      </Button>
    </Stack>
  );
};
