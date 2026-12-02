import React, { useId, useMemo, useState } from "react";
import {
  alpha,
  Button,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  TextField,
} from "@mui/material";
import TuneIcon from "@mui/icons-material/Tune";
import type { ProjectModeCatalogEntry } from "../../agents/coordination/projectModeCatalog";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import {
  getMethodConfig,
  type MethodConfig,
} from "../../agents/coordination/sessionMethodRegistry";
import type { SessionMethod } from "../../agents/coordination/types";
import { SESSION_METHOD_ICONS } from "../AgentSession/sessionMethodIcons";
import ChatBubbleOutlineIcon from "@mui/icons-material/ChatBubbleOutline";
import { TERMS } from "../../i18n/terminology";

const CONVERSATION_DESCRIPTION = "A normal discussion.";

/** The menu button's icon, 20% smaller than the small icon size. */
const BUTTON_ICON_SX = { fontSize: 16 } as const;

/**
 * A Discuss mode choice: null is Conversation, a string is a built-in mode,
 * and a catalog entry is one of the project's Agent Modes.
 */
export type DiscussModeChoice = SessionMethod | ProjectModeCatalogEntry | null;

export const isProjectModeChoice = (
  choice: DiscussModeChoice,
): choice is ProjectModeCatalogEntry =>
  choice !== null && typeof choice !== "string";

/** The name a choice shows in the menu and the start button. */
export const discussModeLabel = (choice: DiscussModeChoice): string | null => {
  if (choice === null) return null;
  return isProjectModeChoice(choice)
    ? choice.name
    : getMethodConfig(choice).label;
};

const discussModeKey = (choice: DiscussModeChoice): string =>
  choice === null
    ? "conversation"
    : isProjectModeChoice(choice)
      ? choice.selection.modeId
      : choice;

/** Every Agent Mode shares one icon; built-in modes keep their own. */
const ModeIcon: React.FC<{
  choice: DiscussModeChoice;
  sx?: { fontSize: number };
}> = ({ choice, sx }) => {
  const Icon =
    choice === null
      ? ChatBubbleOutlineIcon
      : isProjectModeChoice(choice)
        ? TuneIcon
        : SESSION_METHOD_ICONS[getMethodConfig(choice).iconKey];
  return sx ? <Icon sx={sx} /> : <Icon fontSize="small" />;
};

export interface DiscussModeMenuProps {
  /** Configured modes Discuss offers for this subject, after Conversation. */
  methods: readonly SessionMethod[];
  /** The project's Agent Modes available in Discuss for this subject. */
  projectModes: readonly ProjectModeCatalogEntry[];
  selected: DiscussModeChoice;
  onSelect: (choice: DiscussModeChoice) => void;
  disabled: boolean;
}

const matchesSearch = (query: string, ...texts: string[]): boolean =>
  texts.some((text) => text.toLowerCase().includes(query));

/**
 * The menu button beside Start Conversation. It shows the current mode's icon
 * and a small arrow, and lists Conversation followed by each configured mode
 * with its name, icon and description.
 */
export const DiscussModeMenu: React.FC<DiscussModeMenuProps> = ({
  methods,
  projectModes,
  selected,
  onSelect,
  disabled,
}) => {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [search, setSearch] = useState("");
  const menuId = useId();
  const hasSelection = selected !== null;
  const selectedLabel = discussModeLabel(selected) ?? TERMS.Conversation;
  const selectedKey = discussModeKey(selected);
  const isOpen = anchor !== null;
  const query = search.trim().toLowerCase();

  const choices = useMemo(() => {
    const options: {
      choice: DiscussModeChoice;
      label: string;
      description: string;
    }[] = [
      {
        choice: null,
        label: TERMS.Conversation,
        description: CONVERSATION_DESCRIPTION,
      },
      ...methods.map((method) => {
        const config: MethodConfig = getMethodConfig(method);
        return {
          choice: method,
          label: config.label,
          description: config.description,
        };
      }),
      ...projectModes.map((entry) => ({
        choice: entry,
        label: entry.name,
        description: entry.description,
      })),
    ];
    return query
      ? options.filter((option) =>
          matchesSearch(query, option.label, option.description),
        )
      : options;
  }, [methods, projectModes, query]);

  const close = () => {
    setAnchor(null);
    setSearch("");
  };
  const choose = (choice: DiscussModeChoice) => {
    onSelect(choice);
    close();
  };

  return (
    <>
      <Button
        variant="outlined"
        color={hasSelection ? "primary" : "inherit"}
        aria-label={`Mode: ${selectedLabel}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        title={`Mode: ${selectedLabel}`}
        data-testid="discuss-mode-button"
        data-mode={selectedKey}
        disabled={disabled}
        onClick={(event) => setAnchor(event.currentTarget)}
        sx={(theme) => ({
          minWidth: 0,
          px: 0.5,
          gap: 0,
          flexShrink: 0,
          borderColor: hasSelection ? "primary.main" : "divider",
          ...(hasSelection
            ? { bgcolor: alpha(theme.palette.primary.main, 0.12) }
            : {}),
        })}
      >
        <ModeIcon choice={selected} sx={BUTTON_ICON_SX} />
        <ArrowDropDownIcon sx={{ fontSize: 18, mr: -0.25 }} />
      </Button>
      <Menu
        id={menuId}
        anchorEl={anchor}
        open={isOpen}
        onClose={close}
        anchorOrigin={{ vertical: "top", horizontal: "right" }}
        transformOrigin={{ vertical: "bottom", horizontal: "right" }}
        slotProps={{
          paper: { sx: { maxWidth: 440 } },
          list: { "aria-label": "Choose a mode" },
        }}
        data-testid="discuss-mode-menu"
      >
        <MenuItem
          disableRipple
          // Typing in the field must not jump focus to a matching item.
          onKeyDown={(event) => event.stopPropagation()}
          sx={{ "&:hover": { bgcolor: "transparent" }, cursor: "default" }}
        >
          <TextField
            size="small"
            fullWidth
            autoFocus
            placeholder="Search modes"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            slotProps={{ htmlInput: { "aria-label": "Search modes" } }}
            data-testid="discuss-mode-search"
          />
        </MenuItem>
        {choices.map(({ choice, label, description }) => {
          const key = discussModeKey(choice);
          return (
            <MenuItem
              key={key}
              selected={selectedKey === key}
              onClick={() => choose(choice)}
              data-testid="discuss-mode-option"
              data-mode={key}
            >
              <ListItemIcon>
                <ModeIcon choice={choice} />
              </ListItemIcon>
              <ListItemText
                primary={label}
                secondary={description}
                slotProps={{ secondary: { sx: { whiteSpace: "normal" } } }}
              />
            </MenuItem>
          );
        })}
      </Menu>
    </>
  );
};
