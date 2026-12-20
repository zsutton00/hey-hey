import React from "react";
import {
  Checkbox,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Typography,
} from "@mui/material";
import { useTranslation } from "react-i18next";
import { KEYS } from "../../../../i18n/keys";
import type { GitHubAppSetupState } from "../../../../api";

interface GitHubRepositorySelectorProps {
  repositories: GitHubAppSetupState["repositories"];
  selected: ReadonlySet<number>;
  onToggle: (repositoryId: number) => void;
}

export const GitHubRepositorySelector: React.FC<
  GitHubRepositorySelectorProps
> = ({ repositories, selected, onToggle }) => {
  const { t } = useTranslation();

  if (repositories.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary">
        {t(KEYS.integrations.github.noRepositoriesAvailable)}
      </Typography>
    );
  }

  return (
    <List dense sx={{ maxHeight: 320, overflowY: "auto" }}>
      {repositories.map(({ id, fullName }) => (
        <ListItemButton key={id} onClick={() => onToggle(id)}>
          <ListItemIcon>
            <Checkbox
              edge="start"
              checked={selected.has(id)}
              tabIndex={-1}
              disableRipple
              slotProps={{ input: { "aria-label": fullName } }}
            />
          </ListItemIcon>
          <ListItemText primary={fullName} />
        </ListItemButton>
      ))}
    </List>
  );
};
