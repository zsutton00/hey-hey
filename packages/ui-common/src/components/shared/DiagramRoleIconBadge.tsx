import type { ComponentType } from "react";
import { Box, type SvgIconProps } from "@mui/material";
import { getFallbackEntityColors } from "../../utils/entityIcons";

export const DIAGRAM_ROLE_BADGE_SIZE = 20;

/** A translucent white tile that stays legible on a solid colored card. */
const ON_SOLID_BADGE_COLORS = {
  background: "rgba(255, 255, 255, 0.2)",
  color: "#FFFFFF",
};

export const getDiagramRoleBadgeSx = (onSolid = false) => ({
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  flexShrink: 0,
  width: DIAGRAM_ROLE_BADGE_SIZE,
  height: DIAGRAM_ROLE_BADGE_SIZE,
  borderRadius: "2px",
  bgcolor: onSolid
    ? ON_SOLID_BADGE_COLORS.background
    : getFallbackEntityColors().background,
  color: onSolid
    ? ON_SOLID_BADGE_COLORS.color
    : getFallbackEntityColors().color,
  lineHeight: 0,
});

/** The role icon on its tile, as Diagram Element cards show it. */
export function DiagramRoleIconBadge({
  Icon,
  iconTestId,
  onSolid = false,
}: {
  Icon: ComponentType<SvgIconProps>;
  iconTestId?: string;
  /** Drawn on a solid Architecture block. */
  onSolid?: boolean;
}) {
  return (
    <Box component="span" sx={getDiagramRoleBadgeSx(onSolid)}>
      <Icon aria-hidden data-testid={iconTestId} sx={{ fontSize: "1rem" }} />
    </Box>
  );
}
