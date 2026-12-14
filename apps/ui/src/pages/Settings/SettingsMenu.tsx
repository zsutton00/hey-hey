import {
  List,
  ListItemButton,
  ListItemText,
  ListSubheader,
} from "@mui/material";
import { Link } from "react-router-dom";

export type SettingsItem = "password" | "passkeys" | "agent-bridges";

interface MenuGroup {
  label: string;
  items: { item: SettingsItem; label: string }[];
}

const MENU_GROUPS: MenuGroup[] = [
  {
    label: "Account",
    items: [
      { item: "password", label: "Password" },
      { item: "passkeys", label: "Passkeys" },
    ],
  },
  {
    label: "Machines",
    items: [{ item: "agent-bridges", label: "Agent Bridges" }],
  },
];

interface SettingsMenuProps {
  selected: SettingsItem;
  searchFor: (item: SettingsItem) => string;
}

export const SettingsMenu: React.FC<SettingsMenuProps> = ({
  selected,
  searchFor,
}) => (
  <nav aria-label="Settings" data-testid="settings-menu">
    {MENU_GROUPS.map((group) => (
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
