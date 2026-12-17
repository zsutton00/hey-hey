import {
  List,
  ListItemButton,
  ListItemText,
  ListSubheader,
} from "@mui/material";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

export type SettingsItem =
  "password" | "passkeys" | "conversations" | "agent-bridges";

interface MenuGroup {
  label: string;
  items: { item: SettingsItem; label: string }[];
}

interface SettingsMenuProps {
  selected: SettingsItem;
  searchFor: (item: SettingsItem) => string;
}

export const SettingsMenu: React.FC<SettingsMenuProps> = ({
  selected,
  searchFor,
}) => {
  const { t } = useTranslation();
  const menuGroups: MenuGroup[] = [
    {
      label: "Account",
      items: [
        { item: "password", label: "Password" },
        { item: "passkeys", label: "Passkeys" },
      ],
    },
    {
      label: t("transcriptSharing.menuGroup"),
      items: [
        { item: "conversations", label: t("transcriptSharing.menuItem") },
      ],
    },
    {
      label: "Machines",
      items: [{ item: "agent-bridges", label: "Agent Bridges" }],
    },
  ];

  return (
    <nav aria-label="Settings" data-testid="settings-menu">
      {menuGroups.map((group) => (
        <List
          key={group.label}
          dense
          aria-label={group.label}
          subheader={
            <ListSubheader
              disableSticky
              sx={(theme) => ({
                ...theme.typography.label,
                lineHeight: "2.5",
              })}
            >
              {group.label}
            </ListSubheader>
          }
        >
          {group.items.map(({ item, label }) => (
            <ListItemButton
              key={item}
              component={Link}
              to={{ search: searchFor(item) }}
              selected={item === selected}
              aria-current={item === selected ? "page" : undefined}
              data-testid={`settings-menu-${item}`}
            >
              <ListItemText primary={label} />
            </ListItemButton>
          ))}
        </List>
      ))}
    </nav>
  );
};
