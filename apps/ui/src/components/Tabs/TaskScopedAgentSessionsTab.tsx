import type { TaskResponseDto } from "@hey-hey/contracts/api";
import type { ContextRelatedEntityDto } from "@hey-hey/contracts/api";
import { AgentSessionType, EntityType } from "@hey-hey/contracts/api";
import {
  StartItemSessionDialogs,
  useStartItemSession,
} from "@hey-hey/ui-common/components";
import { useAgentSessions } from "@hey-hey/ui-common/data";
import React, { useCallback, useMemo, useState } from "react";
import { TaskScopedAgentSessionsTabView } from "./TaskScopedAgentSessionsTabView";

interface TaskScopedAgentSessionsTabProps {
  organizationId: string;
  projectId: string;
  taskId: string;
  taskType: string;
  relatedEntities?: readonly ContextRelatedEntityDto[];
  initiativeId?: string;
  taskName?: string;
  taskStatus?: TaskResponseDto["status"];
  loading?: boolean;
  emptyMessage?: string;
  enableFilters?: boolean;
  sessionList?: React.ReactNode;
  buildSessionPath: (agentSessionId: string) => string;
  onTaskStatusChange?: (newStatus: TaskResponseDto["status"]) => Promise<void>;
}

export const TaskScopedAgentSessionsTab: React.FC<
  TaskScopedAgentSessionsTabProps
> = ({
  organizationId,
  projectId,
  taskId,
  taskType,
  relatedEntities = [],
  taskName,
  taskStatus,
  loading = false,
  emptyMessage,
  enableFilters = false,
  sessionList,
  buildSessionPath,
  onTaskStatusChange,
}) => {
  const [searchTerm, setSearchTerm] = useState("");
  const [sortBy, setSortBy] = useState("created-desc");
  const { agentSessions, isLoading, remove } = useAgentSessions(
    organizationId,
    projectId,
    {
      entityType: EntityType.Task,
      entityId: taskId,
      type: AgentSessionType.Coding,
      enabled: sessionList === undefined,
    },
  );
  const { start, isCreating, isActivating, error, dialogs } =
    useStartItemSession({
      organizationId,
      projectId,
      itemId: taskId,
      itemName: taskName,
      buildSessionPath,
      onActivate: onTaskStatusChange
        ? () => onTaskStatusChange("ACTIVE")
        : undefined,
    });

  const isLoadingState = isLoading || loading;

  const handleDelete = useCallback(
    (sessionId: string) => {
      return async () => {
        try {
          await remove(sessionId, {
            onError: (deleteError: Error) => {
              console.error("Failed to delete coding session:", deleteError);
            },
          });
        } catch (deleteError) {
          console.error("Delete failed:", deleteError);
        }
      };
    },
    [remove],
  );

  const filteredAndSortedSessions = useMemo(() => {
    const sessions = agentSessions ?? [];
    let filtered = [...sessions];

    if (searchTerm) {
      const searchLower = searchTerm.toLowerCase();
      filtered = filtered.filter((session) => {
        const title = session.title?.toLowerCase() || "";
        const sessionId = session.id?.toLowerCase() || "";
        return title.includes(searchLower) || sessionId.includes(searchLower);
      });
    }

    filtered.sort((a, b) => {
      switch (sortBy) {
        case "created-asc": {
          const aTime = new Date(a.sessionDate).getTime();
          const bTime = new Date(b.sessionDate).getTime();
          return aTime - bTime;
        }
        case "created-desc": {
          const aTime = new Date(a.sessionDate).getTime();
          const bTime = new Date(b.sessionDate).getTime();
          return bTime - aTime;
        }
        case "name-asc": {
          const aName = a.title || "";
          const bName = b.title || "";
          return aName.localeCompare(bName);
        }
        case "name-desc": {
          const aName = a.title || "";
          const bName = b.title || "";
          return bName.localeCompare(aName);
        }
        default: {
          const aTime = new Date(a.sessionDate).getTime();
          const bTime = new Date(b.sessionDate).getTime();
          return bTime - aTime;
        }
      }
    });

    return filtered;
  }, [agentSessions, searchTerm, sortBy]);

  const handleStartNewSession = (): void =>
    start({ type: taskType, status: taskStatus, relatedEntities });

  return (
    <>
      <TaskScopedAgentSessionsTabView
        organizationId={organizationId}
        projectId={projectId}
        taskId={taskId}
        sessionList={sessionList}
        sessions={filteredAndSortedSessions}
        isLoading={isLoadingState}
        emptyMessage={emptyMessage}
        searchTerm={searchTerm}
        onSearchTermChange={setSearchTerm}
        sortBy={sortBy}
        onSortByChange={setSortBy}
        enableFilters={enableFilters}
        isCreatingNew={isCreating}
        isUpdatingTaskStatus={isActivating}
        error={error}
        onStartNewSession={handleStartNewSession}
        buildSessionPath={buildSessionPath}
        onDeleteSession={handleDelete}
      />
      <StartItemSessionDialogs {...dialogs} />
    </>
  );
};
