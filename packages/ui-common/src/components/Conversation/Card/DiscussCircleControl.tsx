import { ButtonBase, CircularProgress, type SvgIconProps } from "@mui/material";
import React from "react";
import { StartDiscussionIcon } from "../../../utils/icons/StartDiscussion";

export interface DiscussCircleControlProps {
  /** Accessible name and tooltip. */
  label: string;
  testId: string;
  onDiscuss: () => void;
  /** What the control starts, when it is not a discussion. */
  Icon?: React.ComponentType<SvgIconProps>;
  disabled?: boolean;
  /** Shows progress in place of the icon and blocks a second start. */
  isStarting?: boolean;
}

/** Inline blue new-discussion icon, placed right after a card's lead text. */
export const DiscussCircleControl: React.FC<DiscussCircleControlProps> = ({
  label,
  testId,
  onDiscuss,
  Icon = StartDiscussionIcon,
  disabled = false,
  isStarting = false,
}) => (
  <ButtonBase
    aria-busy={isStarting}
    aria-label={label}
    title={label}
    data-testid={testId}
    disabled={disabled || isStarting}
    onClick={onDiscuss}
    sx={(theme) => ({
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: 24,
      height: 24,
      ml: 1,
      verticalAlign: "middle",
      borderRadius: "50%",
      color: theme.palette.actionable.main,
      "&:hover, &:focus-visible": {
        backgroundColor: theme.palette.action.hover,
      },
      "&:focus-visible": {
        outline: `2px solid ${theme.palette.actionable.main}`,
        outlineOffset: 2,
      },
      "&.Mui-disabled:not([aria-busy='true'])": {
        color: theme.palette.action.disabled,
      },
    })}
  >
    {isStarting ? (
      <CircularProgress
        aria-label="Starting discussion"
        color="inherit"
        size={14}
      />
    ) : (
      <Icon sx={{ fontSize: 24 }} />
    )}
  </ButtonBase>
);
