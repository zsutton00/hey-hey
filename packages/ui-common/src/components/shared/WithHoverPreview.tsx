import { Box } from "@mui/material";
import React, { useEffect, useRef, useState } from "react";
import { EntityHoverCard, type EntityHoverCardProps } from "./EntityHoverCard";

const OPEN_DELAY_MS = 300;
const CLOSE_DELAY_MS = 150;

export interface HoverPreviewTarget {
  entityId: string;
  entityType: "task" | "design_doc" | "service" | "agent_session";
  organizationId: string;
  projectId: string;
}

export interface WithHoverPreviewProps {
  /** Without it the row renders on its own. */
  target?: HoverPreviewTarget;
  /** Where the preview opens relative to the row. */
  placement?: EntityHoverCardProps["placement"];
  children: React.ReactNode;
}

/** A list row that shows the Entity Hover Preview when the mouse rests on it. */
export const WithHoverPreview: React.FC<WithHoverPreviewProps> = ({
  target,
  placement = "bottom-start",
  children,
}) => {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  if (!target) {
    return <>{children}</>;
  }

  const handlePointerEnter = (event: React.PointerEvent<HTMLElement>) => {
    window.clearTimeout(timer.current);
    // A tap opens the item, so only a mouse can rest on a row.
    if (event.pointerType === "touch") {
      return;
    }
    const row = event.currentTarget;
    timer.current = window.setTimeout(() => setAnchor(row), OPEN_DELAY_MS);
  };

  const handlePointerLeave = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setAnchor(null), CLOSE_DELAY_MS);
  };

  return (
    <Box
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      {children}
      {anchor && (
        <EntityHoverCard
          {...target}
          anchorEl={anchor}
          placement={placement}
          onPopoverMouseEnter={() => window.clearTimeout(timer.current)}
          onPopoverMouseLeave={handlePointerLeave}
        />
      )}
    </Box>
  );
};
