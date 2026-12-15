import {
  WithHoverPreview,
  type HoverPreviewTarget,
} from "@hey-hey/ui-common/components";
import { ListItemButton, type SxProps, type Theme } from "@mui/material";
import React from "react";
import { useNavigate } from "react-router-dom";

const MIN_ROW_HEIGHT = 44;

export interface QuickAccessLinkRowProps {
  href: string;
  onNavigated: () => void;
  testId: string;
  itemId?: string;
  sx?: SxProps<Theme>;
  preview?: HoverPreviewTarget;
  children: React.ReactNode;
}

/** A real link, so modified clicks still open a new tab; a plain click also closes the modal. */
export const QuickAccessLinkRow: React.FC<QuickAccessLinkRowProps> = ({
  href,
  onNavigated,
  testId,
  itemId,
  sx,
  preview,
  children,
}) => {
  const navigate = useNavigate();

  const handleClick = (event: React.MouseEvent): void => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigate(href);
    onNavigated();
  };

  return (
    <WithHoverPreview target={preview} placement="right-start">
      <ListItemButton
        component="a"
        href={href}
        onClick={handleClick}
        data-testid={testId}
        data-item-id={itemId}
        sx={{ minHeight: MIN_ROW_HEIGHT, gap: 1.5, ...sx }}
      >
        {children}
      </ListItemButton>
    </WithHoverPreview>
  );
};
