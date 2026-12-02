import { useMemo, type CSSProperties } from "react";
import { Alert, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { Navigate, useSearchParams } from "react-router-dom";
import {
  BrandedPage,
  BrandedWordmark,
  Local,
} from "@hey-hey/ui-common/components";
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

import { SETUP_FADE_MS } from "../../localSetup/setupFade";
import { LocalOnboardingStart } from "./LocalOnboardingStart";
import { WelcomeSteps } from "./WelcomeSteps";

const ONBOARDING_STATUSES = Object.values(ConversationStatus);

/**
 * The arrival from setup fades for the same length as setup's own fade, so the
 * handoff reads as one fade rather than two timings.
 */
const WELCOME_FADE_STYLE: CSSProperties & Record<`--${string}`, string> = {
  "--branded-fade-ms": `${SETUP_FADE_MS}ms`,
};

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
      <BrandedPage appearance="theme" className="local-welcome">
        <BrandedWordmark>HEY HEY</BrandedWordmark>
        <p role="status">{t("onboarding.runtime.loading")}</p>
      </BrandedPage>
    );
  }

  return (
    <Stack
      className="local-welcome"
      data-testid="local-onboarding-welcome"
      style={WELCOME_FADE_STYLE}
    >
      <WelcomeSteps
        finalStep={
          <Stack spacing={2} sx={{ width: "100%", maxWidth: 720 }}>
            <Local>
              <Typography
                data-testid="onboarding-model-guidance"
                sx={{ color: "var(--branded-line)" }}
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
