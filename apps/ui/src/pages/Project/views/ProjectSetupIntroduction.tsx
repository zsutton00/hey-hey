import { useAuth } from "@hey-hey/ui-common/context";
import { WebPathService } from "@hey-hey/ui-common/services";
import { Box, Button } from "@mui/material";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { WelcomeSteps } from "../../NewOrgLanding/WelcomeSteps";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

export interface ProjectSetupIntroductionProps {
  projectId: string;
  projectName: string;
}

export function ProjectSetupIntroduction({
  projectId,
  projectName,
}: ProjectSetupIntroductionProps) {
  const { startAgentSessions } = useProjectAccess();
  const { t } = useTranslation();
  const { user } = useAuth();
  const destination = user?.isLocalAccount
    ? `/welcome?${new URLSearchParams({ projectId, welcomeStep: "start" })}`
    : WebPathService.onboarding({ projectId, isNew: true });

  return (
    <Box data-testid="project-setup-introduction">
      <WelcomeSteps
        heading={t("newOrgLanding.projectHeading", { project: projectName })}
        bottomInset={37}
        cta={
          startAgentSessions ? (
            <Button
              component={Link}
              to={destination}
              variant="contained"
              data-testid="project-setup-start"
            >
              {t("newOrgLanding.advance.start")}
            </Button>
          ) : undefined
        }
      />
    </Box>
  );
}
