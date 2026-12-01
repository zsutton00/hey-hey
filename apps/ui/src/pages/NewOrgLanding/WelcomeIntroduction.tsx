import type { ReactNode } from "react";
import { Box, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import welcomeMascot from "../../assets/welcome.gif";

export function WelcomeIntroduction({ heading }: { heading?: ReactNode }) {
  const { t } = useTranslation();

  return (
    <Stack
      spacing={2}
      alignItems="center"
      sx={{ width: "100%", py: 2, my: "auto" }}
    >
      <Typography component="h1" variant="h4" textAlign="center">
        {heading ?? t("newOrgLanding.header", "Creating your first project")}
      </Typography>
      <Stack
        spacing={2}
        alignItems="center"
        data-testid="new-org-landing-intro"
      >
        <Box
          component="img"
          src={welcomeMascot}
          alt={t(
            "newOrgLanding.intro.mascotAlt",
            "Hey Hey mascot waving hello",
          )}
          data-testid="new-org-landing-intro-mascot"
          sx={{
            width: { xs: 140, md: 180 },
            height: { xs: 140, md: 180 },
          }}
        />
        <Typography
          variant="h5"
          textAlign="center"
          data-testid="new-org-landing-intro-heading"
        >
          {t("newOrgLanding.intro.heading", "Welcome to Hey Hey!")}
        </Typography>
        <Typography
          variant="body1"
          color="text.secondary"
          textAlign="center"
          data-testid="new-org-landing-intro-body"
          sx={{ maxWidth: 560, lineHeight: 1.6 }}
        >
          {t(
            "newOrgLanding.intro.body",
            "Here's how it works: tell Hey Hey about your project, answer a few follow-up questions, and we'll turn it into a new structured project. See each step, then start when you're ready.",
          )}
        </Typography>
      </Stack>
    </Stack>
  );
}
