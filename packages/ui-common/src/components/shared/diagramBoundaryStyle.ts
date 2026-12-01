import { alpha, type Theme } from "@mui/material/styles";
import type { DiagramBoundaryBox } from "./diagramGroupBoundaries";

/**
 * A group boundary's border and tint, shared by every drawing of a Diagram.
 * The group's color is its identity; its meaning sets only the border style.
 * Architecture groups take a fainter tint so solid blocks keep contrast.
 */
export const getDiagramBoundarySx = (
  theme: Theme,
  box: Pick<DiagramBoundaryBox, "color" | "factual" | "depth">,
  isArchitecture: boolean,
) => {
  const color = theme.palette.diagramGroups[box.color];
  const tint =
    isArchitecture && theme.palette.mode === "light"
      ? Math.min(0.045 + box.depth * 0.015, 0.09)
      : Math.min(0.08 + box.depth * 0.025, 0.18);

  return {
    borderWidth: box.factual ? 1.5 : 1,
    borderStyle: box.factual ? "solid" : "dashed",
    borderColor: alpha(color, 0.8),
    backgroundColor: alpha(color, tint),
  };
};
