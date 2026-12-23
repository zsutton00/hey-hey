import type { TaskResponseDto } from "@hey-hey/contracts/api";
import type { ContextRelatedEntityDto } from "@hey-hey/contracts/api";
import { unifiedApiClient } from "@hey-hey/ui-common/clients";
import { useRelatedWorkItemRecords } from "@hey-hey/ui-common/data";
import React, { useCallback } from "react";
import { PaginatedCodingSessionsFeed } from "../../components/Activity/PaginatedCodingSessionsFeed";
import { TaskScopedAgentSessionsTab } from "../../components/Tabs/TaskScopedAgentSessionsTab";
import { buildTaskAgentSessionPath } from "./taskSessionRoutes";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

interface TaskAgentSessionsTabProps {
  organizationId: string;
  projectId: string;
  initiativeId: string;
  taskId: string;
  taskType: string;
  relatedEntities: readonly ContextRelatedEntityDto[];
  taskName?: string;
  taskStatus?: TaskResponseDto["status"];
  loading?: boolean;
  emptyMessage?: string;
  enableFilters?: boolean;
  onTaskStatusChange?: (newStatus: TaskResponseDto["status"]) => Promise<void>;
}

export const TaskAgentSessionsTab: React.FC<TaskAgentSessionsTabProps> = ({
  organizationId,
  projectId,
  initiativeId,
  taskId,
  taskType,
  relatedEntities,
  taskName,
  taskStatus,
  loading = false,
  emptyMessage,
  enableFilters = false,
  onTaskStatusChange,
}) => {
  const { startAgentSessions } = useProjectAccess();
  // The dependency preflight reads statuses, so they come from the cache.
  const currentRelatedEntities = useRelatedWorkItemRecords(
    organizationId,
    projectId,
    relatedEntities,
  );
  const buildSessionPath = useCallback(
    (agentSessionId: string): string =>
      buildTaskAgentSessionPath(
        projectId,
        initiativeId,
        taskId,
        agentSessionId,
      ),
    [initiativeId, projectId, taskId],
  );

  const handleDeleteSession = useCallback(
    async (agentSessionId: string): Promise<void> => {
      await unifiedApiClient.deleteAgentSession(
        organizationId,
        projectId,
        agentSessionId,
      );
    },
    [organizationId, projectId],
  );

  return (
    <TaskScopedAgentSessionsTab
      organizationId={organizationId}
      projectId={projectId}
      taskId={taskId}
      taskType={taskType}
      relatedEntities={currentRelatedEntities}
      initiativeId={initiativeId}
      taskName={taskName}
      taskStatus={taskStatus}
      loading={loading}
      emptyMessage={emptyMessage}
      enableFilters={enableFilters}
      sessionList={
        <PaginatedCodingSessionsFeed
          buildSessionPath={buildSessionPath}
          emptyMessage={emptyMessage}
          loading={loading}
          organizationId={organizationId}
          projectId={projectId}
          taskId={taskId}
          onSessionDelete={startAgentSessions ? handleDeleteSession : undefined}
        />
      }
      buildSessionPath={buildSessionPath}
      onTaskStatusChange={onTaskStatusChange}
    />
  );
};
