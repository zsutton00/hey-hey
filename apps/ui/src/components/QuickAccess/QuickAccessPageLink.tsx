import { Box, Typography } from "@mui/material";
import React from "react";
import { useTranslation } from "react-i18next";
import { QuickAccessLinkRow } from "./QuickAccessLinkRow";

export interface QuickAccessPageLinkProps {
  /** What the page lists, such as "Features". */
  page: string;
  href: string;
  onNavigated: () => void;
}

/** The footer of a tab, leading to the full page behind its short list. */
export const QuickAccessPageLink: React.FC<QuickAccessPageLinkProps> = ({
  page,
  href,
  onNavigated,
}) => {
  const { t } = useTranslation();

  return (
    <Box sx={{ pt: 1 }}>
      <QuickAccessLinkRow
        testId="quick-access-page-link"
        href={href}
        onNavigated={onNavigated}
        sx={{ display: "inline-flex", color: "primary.main" }}
      >
        <Typography variant="body2">
          {t("quickAccess.openPage", { page })}
        </Typography>
      </QuickAccessLinkRow>
    </Box>
  );
};
