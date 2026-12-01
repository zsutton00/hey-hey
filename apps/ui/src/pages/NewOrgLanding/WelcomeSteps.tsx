import type { ReactNode } from "react";
import { Box, Stack } from "@mui/material";
import {
  BRANDED_FADE_IN_SX,
  HeyHeyBranding,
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
    <Stack
      ref={containerRef}
      sx={{
        width: "100%",
        maxWidth: 1280,
        mx: "auto",
        height: height ?? "100dvh",
        px: { xs: 1.5, sm: 3 },
        overflow: "hidden",
      }}
    >
      <Box
        sx={{
          textAlign: "center",
          flexShrink: 0,
          pt: 1,
          "& > span": { color: "text.primary" },
        }}
      >
        <HeyHeyBranding variant="hero" fontSize="clamp(1.25rem, 4vw, 2rem)" />
      </Box>
      <Stack
        key={index}
        hidden={onFinalStep}
        sx={{
          display: onFinalStep ? "none" : "flex",
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          alignItems: "center",
          ...BRANDED_FADE_IN_SX,
        }}
      >
        {index === 0 ? (
          <WelcomeIntroduction heading={heading} />
        ) : (
          <Stack sx={{ width: "100%", flex: 1, minHeight: 0 }}>
            <Box sx={{ flex: 1, minHeight: 0 }}>
              <WelcomeExplanation index={index - 1} />
            </Box>
            {index === count - 1 && endingNotice}
          </Stack>
        )}
      </Stack>
      {visitedFinalStep && (
        <Stack
          hidden={!onFinalStep}
          sx={{
            display: onFinalStep ? "flex" : "none",
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            alignItems: "center",
            ...BRANDED_FADE_IN_SX,
          }}
        >
          <Box sx={{ width: "100%", maxWidth: 720, my: "auto", py: 2 }}>
            {finalStep}
          </Box>
        </Stack>
      )}
      <WelcomeStepFooter
        index={index}
        count={count}
        onBack={handleBack}
        onNext={handleNext}
        ending={cta}
      />
    </Stack>
  );
}
