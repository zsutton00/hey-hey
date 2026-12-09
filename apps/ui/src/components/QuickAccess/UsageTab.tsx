import { useUserIdentity } from "@hey-hey/ui-common/hooks";
import { Box, CircularProgress } from "@mui/material";
import React from "react";
import { UsageView } from "../../pages/Project/views/UsageView";

export interface UsageTabProps {
  organizationId: string;
  projectId: string;
}

/** The account-wide usage view. It reads provider usage only while mounted. */
export const UsageTab: React.FC<UsageTabProps> = ({
  organizationId,
  projectId,
}) => {
  const userId = useUserIdentity()?.userId;

  return (
    <Box
      sx={{ flex: 1, minHeight: 0, overflow: "auto" }}
      data-testid="quick-access-usage"
    >
      {userId ? (
        <UsageView
          organizationId={organizationId}
          projectId={projectId}
          userId={userId}
        />
      ) : (
        <Box sx={{ display: "flex", justifyContent: "center", p: 2 }}>
          <CircularProgress size={20} />
        </Box>
      )}
    </Box>
  );
};
