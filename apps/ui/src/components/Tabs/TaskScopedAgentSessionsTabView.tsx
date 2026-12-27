import type { AgentSessionDto } from "@hey-hey/contracts/api";
import {
  AgentSessionCurrentStateIndicator,
  EntityActionButton,
  EntityFilters,
  EntityGrid,
  EntityListItem,
  agentSessionAdapter,
  MINI_DEMO_TARGETS,
} from "@hey-hey/ui-common/components";
import type { FilterConfig } from "@hey-hey/ui-common/components";
import { TERMS } from "@hey-hey/ui-common/i18n";
import { Alert, Stack } from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import { TabContainer } from "./TabContainer";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

export interface TaskScopedAgentSessionsTabViewProps {
  // identifiers
  organizationId: string;
  projectId: string;
  taskId: string;

  // session list
  sessions: AgentSessionDto[];
  isLoading: boolean;
  emptyMessage?: string;
  sessionList?: React.ReactNode;

  // search/sort state
  searchTerm: string;
  onSearchTermChange: (value: string) => void;
  sortBy: string;
  onSortByChange: (value: string) => void;

  // filter visibility
  enableFilters: boolean;

  // create-session flow
  isCreatingNew: boolean;
  isUpdatingTaskStatus: boolean;
  error: string | null;
  onStartNewSession: () => void;

  // session-row actions
  buildSessionPath: (agentSessionId: string) => string;
  onDeleteSession: (sessionId: string) => () => Promise<void>;
}

export const TaskScopedAgentSessionsTabView: React.FC<
  TaskScopedAgentSessionsTabViewProps
> = ({
  organizationId,
  projectId,
  taskId,
  sessions,
  isLoading,
  emptyMessage,
  sessionList,
  searchTerm,
  onSearchTermChange,
  sortBy,
  onSortByChange,
  enableFilters,
  isCreatingNew,
  isUpdatingTaskStatus,
  error,
  onStartNewSession,
  buildSessionPath,
  onDeleteSession,
}) => {
  const { startAgentSessions } = useProjectAccess();
  const { t } = useTranslation();

  const defaultEmptyMessage = t(
    "codingSessions.emptyTask",
    "No coding sessions found for this task yet.",
  );

  const filters: FilterConfig[] = [
    {
      type: "search",
      key: "search",
      label: t(
        "codingSessions.filters.searchPlaceholder",
        "Search coding sessions...",
      ),
      placeholder: t(
        "codingSessions.filters.searchPlaceholder",
        "Search coding sessions...",
      ),
    },
  ];

  const sortOptions = [
    {
      value: "created-desc",
      label: t("common.sortCreatedDesc", "Newest first"),
    },
    {
      value: "created-asc",
      label: t("common.sortCreatedAsc", "Oldest first"),
    },
    {
      value: "name-asc",
      label: t("common.sortNameAsc", "Name (A-Z)"),
    },
    {
      value: "name-desc",
      label: t("common.sortNameDesc", "Name (Z-A)"),
    },
  ];

  return (
    <TabContainer>
      <Stack spacing={2}>
        <Stack direction="row" justifyContent="flex-end" sx={{ mb: 2 }}>
          {startAgentSessions && (
            <EntityActionButton
              data-testid="task-agent-sessions-start-new-session-button"
              data-demo-target={MINI_DEMO_TARGETS.startNewSessionButton}
              variant="contained"
              verb="start"
              noun={TERMS.AgentSession}
              entityType="agent_session"
              loading={isCreatingNew || isUpdatingTaskStatus}
              loadingLabel={
                isUpdatingTaskStatus
                  ? t("common.updating", "Updating...")
                  : t("common.creating", "Creating...")
              }
              onClick={onStartNewSession}
              disabled={
                isCreatingNew ||
                isUpdatingTaskStatus ||
                !organizationId ||
                !projectId ||
                !taskId
              }
            />
          )}
        </Stack>

        {error ? <Alert severity="error">{error}</Alert> : null}

        {enableFilters && (
          <EntityFilters
            filters={filters}
            values={{ search: searchTerm }}
            onChange={(key: string, value: unknown) => {
              if (key === "search") {
                onSearchTermChange(value as string);
              }
            }}
            sortOptions={sortOptions}
            sortBy={sortBy}
            onSortChange={onSortByChange}
            layout="row"
            spacing={2}
          />
        )}

        {sessionList ?? (
          <EntityGrid
            items={sessions}
            loading={isLoading}
            renderItem={(session: AgentSessionDto) => {
              const props = agentSessionAdapter.toEntityListItemProps(session, {
                projectId,
              });
              return (
                <EntityListItem
                  {...props}
                  href={buildSessionPath(session.id)}
                  statusLeadingAdornment={
                    <AgentSessionCurrentStateIndicator
                      currentState={session.currentState}
                      presentation="icon"
                    />
                  }
                  onDelete={
                    startAgentSessions ? onDeleteSession(session.id) : undefined
                  }
                />
              );
            }}
            keyExtractor={(session) => session.id}
            emptyMessage={emptyMessage || defaultEmptyMessage}
          />
        )}
      </Stack>
    </TabContainer>
  );
};
