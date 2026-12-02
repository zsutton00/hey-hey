import type { ReactNode } from "react";
import { Box, Button, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";

interface WelcomeStepFooterProps {
  index: number;
  count: number;
  onBack: () => void;
  onNext: () => void;
  ending?: ReactNode;
}

export function WelcomeStepFooter({
  index,
  count,
  onBack,
  onNext,
  ending,
}: WelcomeStepFooterProps) {
  const { t } = useTranslation();

  return (
    <Box
      component="footer"
      data-testid="welcome-step-footer"
      sx={{
        flexShrink: 0,
        display: "grid",
        gridTemplateColumns: "1fr auto 1fr",
        alignItems: "center",
        gap: 1,
        py: 1.5,
        borderTop: 1,
        borderColor: "divider",
      }}
    >
      <Box>
        {index > 0 && (
          <Button
            variant="outlined"
            onClick={onBack}
            data-testid="welcome-step-back"
          >
            {t("newOrgLanding.stepper.back")}
          </Button>
        )}
      </Box>
      <Stack spacing={0.5} alignItems="center" role="status">
        <Stack direction="row" spacing={0.5} aria-hidden="true">
          {Array.from({ length: count }, (_, dot) => (
            <Box
              key={dot}
              sx={{
                bgcolor: dot === index ? "secondary.main" : "action.disabled",
                width: dot === index ? 19 : 7,
                height: 7,
                borderRadius: 9,
              }}
            />
          ))}
        </Stack>
        <Typography variant="caption" sx={{ color: "var(--branded-line)" }}>
          {t("newOrgLanding.stepper.count", { step: index + 1, total: count })}
        </Typography>
      </Stack>
      <Box sx={{ justifySelf: "end" }}>
        {index < count - 1 ? (
          <Button
            variant="contained"
            onClick={onNext}
            data-testid="welcome-step-next"
          >
            {t("newOrgLanding.stepper.next")}
          </Button>
        ) : (
          ending
        )}
      </Box>
    </Box>
  );
}
