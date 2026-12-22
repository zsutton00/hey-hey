import { Button } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import React from "react";
import { Link as RouterLink } from "react-router-dom";

/** Small blue text button that sits inline where a card's start icon was. */
export const openSessionButtonSx = (theme: Theme) => ({
  ml: 1,
  px: 0.5,
  py: 0,
  minWidth: 0,
  verticalAlign: "middle",
  color: theme.palette.actionable.main,
  fontWeight: 600,
  textTransform: "none",
});

export const OpenSessionControl: React.FC<{
  /** The started session's page. */
  to: string;
  testId: string;
  label?: string;
}> = ({ to, testId, label = "Open session" }) => (
  <Button
    component={RouterLink}
    data-testid={testId}
    size="small"
    sx={openSessionButtonSx}
    to={to}
  >
    {label}
  </Button>
);
