import { Alert, LinearProgress, Stack, Typography } from "@mui/material";
import type { ReactNode } from "react";
import type { TaskResponseDto } from "../../api";
import { usePathService } from "../../contexts";
import { MonitorHeldPermissions } from "../AgentSession/MonitorHeldPermissions";
import { useAgentSessionMetadata } from "../AgentSession/useAgentSessionMetadata";
import { TaskMonitorConversationPane } from "./TaskMonitorConversationPane";
import { TaskMonitorSessionActivityIndicator } from "./TaskMonitorSessionActivityIndicator";
import { resolveTaskMonitorInspectorPresentation } from "./taskMonitorInspectorState";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";
import { useTaskMonitorConversation } from "./useTaskMonitorSessionReports";

export const ActiveSessionHeading = () => (
  <Typography variant="h6" sx={{ px: 2, pt: 1 }}>
    Active Session
  </Typography>
);

const underHeading = (content: ReactNode) => (
  <>
    <ActiveSessionHeading />
    {content}
  </>
);

export interface TaskMonitorInspectorViewProps {
  organizationId: string;
  projectId: string;
  monitorId: string;
  monitorStatus: TaskResponseDto["status"];
  node: TaskMonitorProjectedNode;
}

export const TaskMonitorInspectorView = ({
  organizationId,
  projectId,
  monitorId,
  monitorStatus,
  node,
}: TaskMonitorInspectorViewProps) => {
  const pathService = usePathService();
  const session = node.session.kind === "loaded" ? node.session.session : null;
  const agentSessionMetadata = useAgentSessionMetadata(session);
  const conversation = useTaskMonitorConversation({
    organizationId,
    projectId,
    session,
  });
  if (node.task.kind === "missing") {
    return underHeading(
      <Alert severity="error" data-testid="task-monitor-inspector-missing-task">
        The canonical task could not be loaded.
      </Alert>,
    );
  }

  if (node.session.kind === "loading") {
    return underHeading(
      <Stack
        spacing={2}
        data-testid="task-monitor-inspector-loading-session"
        sx={{ p: 2 }}
      >
        <LinearProgress aria-label="Loading linked session" />
        <Typography color="text.secondary">Loading linked session…</Typography>
      </Stack>,
    );
  }

  if (node.session.kind === "failed") {
    return underHeading(
      <Alert
        severity="error"
        data-testid="task-monitor-inspector-session-read-failed"
      >
        The linked session could not be read. It will be read again on the next
        update.
      </Alert>,
    );
  }

  if (node.session.kind === "missing") {
    return underHeading(
      <Alert
        severity="error"
        data-testid="task-monitor-inspector-missing-session"
      >
        The canonical linked session could not be loaded.
      </Alert>,
    );
  }

  const presentation = resolveTaskMonitorInspectorPresentation({
    monitorStatus,
    node,
  });
  if (presentation.kind === "waiting-for-session") {
    return underHeading(
      <Stack
        spacing={2}
        data-testid="task-monitor-waiting-for-session"
        sx={{ p: 2 }}
      >
        <LinearProgress aria-label="Waiting for session to start" />
        <Typography color="text.secondary">
          Waiting for session to start
        </Typography>
      </Stack>,
    );
  }

  return (
    <Stack sx={{ height: "100%", minHeight: 0 }}>
      <TaskMonitorConversationPane
        heading="Active Session"
        title={session?.title ?? "Current session"}
        conversation={conversation.conversation}
        project={conversation.project}
        readOnly
        loading={conversation.loading}
        fetched={conversation.fetched}
        errorMessage={conversation.errorMessage}
        emptyMessage={
          session
            ? "This session does not have a conversation."
            : "No session has been linked to this task."
        }
        sessionHref={
          session
            ? pathService.agentSession({
                projectId,
                agentSessionId: session.id,
              })
            : undefined
        }
        agentSessionMetadata={agentSessionMetadata}
        contentAfter={
          <TaskMonitorSessionActivityIndicator
            organizationId={organizationId}
            projectId={projectId}
            agentSessionId={session?.id ?? null}
          />
        }
        monitorId={monitorId}
        sessionPermissions={
          session && conversation.conversation ? (
            <MonitorHeldPermissions
              organizationId={organizationId}
              projectId={projectId}
              monitorId={monitorId}
              conversationId={conversation.conversation.id}
              agentSessionId={session.id}
              taskTitle={node.task.task.name}
            />
          ) : null
        }
        testId="task-monitor-current-session"
      />
    </Stack>
  );
};
