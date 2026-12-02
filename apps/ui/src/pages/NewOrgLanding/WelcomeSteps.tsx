import type { ReactNode } from "react";
import { Box, Stack } from "@mui/material";
import { useTranslation } from "react-i18next";
import {
  BRANDED_FADE_IN_SX,
  BrandedCard,
  BrandedHeadline,
  BrandedPage,
  BrandedWordmark,
} from "@hey-hey/ui-common/components";

import { useSuppressLayoutMainBottomSpacing } from "../../components/Layout/LayoutMainBottomSpacingContext";
import { useRemainingViewportHeight } from "../../hooks/useRemainingViewportHeight";
import { useWelcomeStep } from "./useWelcomeStep";
import { WelcomeExplanation } from "./WelcomeExplanation";
import { WelcomeIntroduction } from "./WelcomeIntroduction";
import { WelcomeStepFooter } from "./WelcomeStepFooter";

interface WelcomeStepsProps {
  cta?: ReactNode;
  endingNotice?: ReactNode;
  finalStep?: ReactNode;
  heading?: ReactNode;
  bottomInset?: number;
}

/** The welcome screens are shared. Each route owns how onboarding starts. */
export function WelcomeSteps({
  cta,
  endingNotice,
  finalStep,
  heading,
  bottomInset = 0,
}: WelcomeStepsProps) {
  const { t } = useTranslation();
  const title =
    heading ?? t("newOrgLanding.header", "Creating your first project");
  const { index, count, onFinalStep, visitedFinalStep, goTo } = useWelcomeStep(
    finalStep != null,
  );
  useSuppressLayoutMainBottomSpacing(true);
  const { containerRef, height } = useRemainingViewportHeight(
    true,
    bottomInset,
  );
  const handleBack = () => goTo(index - 1);
  const handleNext = () => goTo(index + 1);

  return (
    <Box ref={containerRef}>
      <BrandedPage
        as="div"
        appearance="theme"
        sx={{
          display: "flex",
          flexDirection: "column",
          maxWidth: 1280,
          mx: "auto",
          minHeight: 0,
          height: height ?? "100dvh",
          pt: { xs: 1, sm: 2 },
          pb: 0,
          px: { xs: 1.5, sm: 3 },
          overflow: "hidden",
          "& > footer": { animation: "none" },
        }}
      >
        <BrandedWordmark sx={{ flexShrink: 0 }}>HEY HEY</BrandedWordmark>
        <Stack sx={{ flex: 1, minHeight: 0, "&&": { animation: "none" } }}>
          {!onFinalStep && (
            <Stack
              key={index}
              sx={{
                flex: 1,
                minHeight: 0,
                overflowY: "auto",
                pb: 2,
                ...BRANDED_FADE_IN_SX,
              }}
            >
              {index === 0 ? (
                <>
                  <BrandedHeadline>{title}</BrandedHeadline>
                  <BrandedCard
                    aria-label={t("newOrgLanding.intro.heading")}
                    data-testid="welcome-introduction-card"
                    sx={{ width: "100%", maxWidth: 560 }}
                  >
                    <WelcomeIntroduction />
                  </BrandedCard>
                </>
              ) : (
                <WelcomeExplanation
                  index={index - 1}
                  heading={title}
                  notice={index === count - 1 ? endingNotice : undefined}
                />
              )}
            </Stack>
          )}
          {visitedFinalStep && (
            <Stack
              hidden={!onFinalStep}
              sx={{
                display: onFinalStep ? "flex" : "none",
                flex: 1,
                minHeight: 0,
                overflowY: "auto",
                pb: 2,
                ...BRANDED_FADE_IN_SX,
              }}
            >
              <BrandedHeadline>{title}</BrandedHeadline>
              <BrandedCard sx={{ width: "100%", maxWidth: 720 }}>
                {finalStep}
              </BrandedCard>
            </Stack>
          )}
        </Stack>
        <WelcomeStepFooter
          index={index}
          count={count}
          onBack={handleBack}
          onNext={handleNext}
          ending={cta}
        />
      </BrandedPage>
    </Box>
  );
}
