import { useMemo } from "react";
import { Alert, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { Navigate, useSearchParams } from "react-router-dom";
import { Local } from "@hey-hey/ui-common/components";
import { useOrganization } from "@hey-hey/ui-common/context";
import {
  useAgentSessions,
  useConversationByWorkflow,
  useProjects,
} from "@hey-hey/ui-common/data";
import {
  AgentSessionStatus,
  AgentSessionType,
  ConversationStatus,
  ProjectStatus,
} from "@hey-hey/ui-common/api";

import { WebPathService } from "@hey-hey/ui-common/services";

import { LocalOnboardingStart } from "./LocalOnboardingStart";
import { WelcomeSteps } from "./WelcomeSteps";

const ONBOARDING_STATUSES = Object.values(ConversationStatus);

/**
 * Local `/welcome`: explains onboarding and starts it for the project created
 * when the name was saved. It never creates a project.
 */
export function LocalWelcome() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const { currentOrganization } = useOrganization();
  const organizationId = currentOrganization?.id;

  const projects = useProjects(organizationId, { enabled: !!organizationId });
  const requestedProjectId = searchParams.get("projectId");
  const project = requestedProjectId
    ? projects.projects.find((item) => item.id === requestedProjectId)
    : projects.projects.find(
        (item) => item.status === ProjectStatus.Onboarding,
      );
  const conversation = useConversationByWorkflow(
    organizationId,
    project?.id,
    "onboarding",
    {
      enabled: project?.status === ProjectStatus.Onboarding,
      workflowAboutId: project?.id,
      workflowAboutType: "project",
      statuses: ONBOARDING_STATUSES,
    },
  );

  const conversationId = conversation.data?.id;
  const sessions = useAgentSessions(organizationId, project?.id, {
    enabled: !!conversationId,
    conversationId,
    type: AgentSessionType.Coding,
  });
  const savedSession = sessions.agentSessions[0];
  const workflowId = conversation.data?.workflowId;
  const target = useMemo(
    () =>
      project && conversationId && workflowId
        ? {
            organizationId: project.organizationId,
            projectId: project.id,
            conversationId,
            workflowId,
          }
        : null,
    [project, conversationId, workflowId],
  );

  const hasNoSetupProject =
    !requestedProjectId &&
    projects.isReady &&
    projects.projects.length > 0 &&
    !project;
  if (project?.status === ProjectStatus.Active || hasNoSetupProject) {
    return <Navigate to="/projects" replace />;
  }

  if (
    project &&
    savedSession &&
    savedSession.status !== AgentSessionStatus.NotStarted
  ) {
    return (
      <Navigate
        to={WebPathService.onboarding({ projectId: project.id })}
        replace
      />
    );
  }

  const failure =
    projects.error ?? conversation.error?.message ?? sessions.error?.message;
  const checking =
    !projects.isReady ||
    (project &&
      (conversation.isLoading || (conversationId && sessions.isLoading)));
  if (!failure && checking) {
    return (
      <Typography role="status">{t("onboarding.runtime.loading")}</Typography>
    );
  }

  return (
    <Stack data-testid="local-onboarding-welcome">
      <WelcomeSteps
        finalStep={
          <Stack spacing={2} sx={{ width: "100%", maxWidth: 720 }}>
            <Local>
              <Typography
                data-testid="onboarding-model-guidance"
                color="text.secondary"
              >
                {t("onboarding.runtime.ownPlanGuidance")}
              </Typography>
            </Local>
            {failure && <Alert severity="error">{failure}</Alert>}
            {projects.isReady && !project ? (
              <Alert severity="error">
                {t("onboarding.runtime.projectUnavailable")}
              </Alert>
            ) : target && !failure ? (
              <LocalOnboardingStart
                key={target.conversationId}
                target={target}
                savedSession={savedSession}
              />
            ) : (
              !failure && (
                <Typography role="status">
                  {t("onboarding.runtime.loading")}
                </Typography>
              )
            )}
          </Stack>
        }
      />
    </Stack>
  );
}
