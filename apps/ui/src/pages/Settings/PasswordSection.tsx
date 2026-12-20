import { CurrentPasswordChangeForm } from "@hey-hey/ui-common/components";
import { Box, Button, Typography } from "@mui/material";
import { useState } from "react";

interface PasswordSectionProps {
  onChangePassword: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<unknown>;
}

export const PasswordSection: React.FC<PasswordSectionProps> = ({
  onChangePassword,
}) => {
  const [showForm, setShowForm] = useState(false);

  return (
    <Box
      component="section"
      data-testid="settings-password-section"
      sx={{ mb: 4 }}
    >
      <Typography
        variant="h6"
        component="h2"
        data-testid="settings-password-heading"
        gutterBottom
      >
        Password
      </Typography>
      <Button
        type="button"
        variant="outlined"
        data-testid="settings-change-password-button"
        onClick={() => setShowForm(true)}
      >
        Change Password
      </Button>
      {showForm && (
        <Box sx={{ mt: 2 }}>
          <CurrentPasswordChangeForm
            onSubmit={({ currentPassword, newPassword }) =>
              onChangePassword(currentPassword, newPassword).then(
                () => undefined,
              )
            }
          />
        </Box>
      )}
    </Box>
  );
};
