import React, { useId, useState } from "react";
import {
  alpha,
  Box,
  Button,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Typography,
} from "@mui/material";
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

const ModeIcon: React.FC<{
  config: MethodConfig | null;
  sx?: { fontSize: number };
}> = ({ config, sx }) => {
  const Icon =
    config === null
      ? ChatBubbleOutlineIcon
      : SESSION_METHOD_ICONS[config.iconKey];
  return sx ? <Icon sx={sx} /> : <Icon fontSize="small" />;
};

export interface DiscussModeMenuProps {
  /** Configured modes Discuss offers for this subject, after Conversation. */
  methods: readonly SessionMethod[];
  /** The chosen mode; null is Conversation. */
  selected: SessionMethod | null;
  onSelect: (method: SessionMethod | null) => void;
  disabled: boolean;
}

/**
 * The menu button beside Start Conversation. It shows the current mode's icon
 * and a small arrow, and lists Conversation followed by each configured mode
 * with its name, icon and description.
 */
export const DiscussModeMenu: React.FC<DiscussModeMenuProps> = ({
  methods,
  selected,
  onSelect,
  disabled,
}) => {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const selectedConfig = selected === null ? null : getMethodConfig(selected);
  const selectedLabel = selectedConfig?.label ?? TERMS.Conversation;
  const isOpen = anchor !== null;

  const choose = (method: SessionMethod | null) => {
    onSelect(method);
    setAnchor(null);
  };

  return (
    <>
      <Button
        variant="outlined"
        color={selectedConfig ? "primary" : "inherit"}
        aria-label={`Mode: ${selectedLabel}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        title={`Mode: ${selectedLabel}`}
        data-testid="discuss-mode-button"
        data-mode={selected ?? "conversation"}
        disabled={disabled}
        onClick={(event) => setAnchor(event.currentTarget)}
        sx={(theme) => ({
          minWidth: 0,
          px: 0.5,
          gap: 0,
          flexShrink: 0,
          borderColor: selectedConfig ? "primary.main" : "divider",
          ...(selectedConfig
            ? { bgcolor: alpha(theme.palette.primary.main, 0.12) }
            : {}),
        })}
      >
        <ModeIcon config={selectedConfig} sx={BUTTON_ICON_SX} />
        <ArrowDropDownIcon sx={{ fontSize: 18, mr: -0.25 }} />
      </Button>
      <Menu
        id={menuId}
        anchorEl={anchor}
        open={isOpen}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "top", horizontal: "right" }}
        transformOrigin={{ vertical: "bottom", horizontal: "right" }}
        slotProps={{
          paper: { sx: { maxWidth: 440 } },
          list: { "aria-label": "Choose a mode" },
        }}
        data-testid="discuss-mode-menu"
      >
        <MenuItem
          selected={selected === null}
          onClick={() => choose(null)}
          data-testid="discuss-mode-option"
          data-mode="conversation"
        >
          <ListItemIcon>
            <ModeIcon config={null} />
          </ListItemIcon>
          <ListItemText
            primary={TERMS.Conversation}
            secondary={CONVERSATION_DESCRIPTION}
          />
        </MenuItem>
        {methods.map((method) => {
          const config = getMethodConfig(method);
          return (
            <MenuItem
              key={method}
              selected={selected === method}
              onClick={() => choose(method)}
              data-testid="discuss-mode-option"
              data-mode={method}
            >
              <ListItemIcon>
                <ModeIcon config={config} />
              </ListItemIcon>
              <ListItemText
                primary={config.label}
                secondary={config.description}
                slotProps={{ secondary: { sx: { whiteSpace: "normal" } } }}
              />
            </MenuItem>
          );
        })}
      </Menu>
    </>
  );
};

/** The short line above the footer naming the selected mode. */
export const DiscussModeName: React.FC<{ method: SessionMethod }> = ({
  method,
}) => {
  const config = getMethodConfig(method);
  return (
    <Box
      data-testid="discuss-mode-name"
      sx={{
        display: "flex",
        justifyContent: "flex-end",
        alignItems: "center",
        gap: 0.75,
        px: { xs: 2, sm: 3 },
        pt: 1,
        color: "primary.main",
      }}
    >
      <ModeIcon config={config} />
      <Typography variant="body2" component="span">
        {config.label}
      </Typography>
    </Box>
  );
};
