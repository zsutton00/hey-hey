import { Alert, Box, CircularProgress, List, Typography } from "@mui/material";
import React from "react";

export interface QuickAccessListProps {
  isLoading: boolean;
  /** Shown in place of the rows when the read failed. */
  errorMessage: string | null;
  /** Shown in place of the rows when there are none. */
  emptyMessage: string | null;
  children: React.ReactNode;
}

export const QuickAccessList: React.FC<QuickAccessListProps> = ({
  isLoading,
  errorMessage,
  emptyMessage,
  children,
}) => {
  if (errorMessage) {
    return (
      <Alert severity="error" data-testid="search-browse-error">
        {errorMessage}
      </Alert>
    );
  }

  if (isLoading) {
    return (
      <Box sx={{ display: "flex", justifyContent: "center", p: 2 }}>
        <CircularProgress size={20} />
      </Box>
    );
  }

  if (emptyMessage) {
    return (
      <Typography
        variant="body2"
        color="text.secondary"
        sx={{ p: 2 }}
        data-testid="search-browse-empty"
      >
        {emptyMessage}
      </Typography>
    );
  }

  return <List disablePadding>{children}</List>;
};
