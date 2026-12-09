import { Box, Typography } from "@mui/material";
import React from "react";

interface FactProps {
  label: string;
  testId: string;
  children: React.ReactNode;
}

export const ExternalRecordFact: React.FC<FactProps> = ({
  label,
  testId,
  children,
}) => (
  <Box data-testid={testId} sx={{ minWidth: 0 }}>
    <Typography color="text.secondary" variant="overline">
      {label}
    </Typography>
    <Typography sx={{ overflowWrap: "anywhere" }} variant="body2">
      {children}
    </Typography>
  </Box>
);
