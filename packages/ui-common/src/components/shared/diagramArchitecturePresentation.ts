import type { DiagramElementRoleDefinition, DiagramMetadata } from "../../api";
import {
  SAVED_POSITION_SCALE,
  type SavedPositionSizeMode,
} from "./workflowGraphSavedPositions";

/**
 * How a Diagram is drawn, chosen once from its kind and level. Only
 * Architecture Diagrams get their own presentation; every other kind keeps the
 * default square cards, so kind-specific styling for other kinds belongs in
 * the default branch.
 */
export type DiagramPresentation =
  { kind: "default" } | { kind: "architecture"; tier: ArchitectureTier };

/** C4 detail steps: system context and container, component, code. */
export type ArchitectureTier = "system" | "component" | "code";

export const DEFAULT_DIAGRAM_PRESENTATION: DiagramPresentation = {
  kind: "default",
};

const TIER_BY_LEVEL: Record<DiagramMetadata["level"], ArchitectureTier> = {
  // The approved design has no Overview level; it reads as the broadest tier.
  OVERVIEW: "system",
  SYSTEM_CONTEXT: "system",
  CONTAINER: "system",
  COMPONENT: "component",
  CODE: "code",
};

export const getDiagramPresentation = (
  metadata: DiagramMetadata | null,
): DiagramPresentation =>
  metadata?.kind === "ARCHITECTURE"
    ? { kind: "architecture", tier: TIER_BY_LEVEL[metadata.level] }
    : DEFAULT_DIAGRAM_PRESENTATION;

export interface DiagramCardSize {
  width: number;
  height: number;
}

/** The default card's edge length at medium size. */
const DEFAULT_MEDIUM_CARD_EDGE = 140;

/** Main block size per tier at medium size. */
const ARCHITECTURE_MEDIUM_CARD_SIZE: Record<ArchitectureTier, DiagramCardSize> =
  {
    system: { width: 224, height: 150 },
    component: { width: 168, height: 108 },
    code: { width: 158, height: 92 },
  };

/** People and agents sit beside system and container blocks, a step smaller. */
const ARCHITECTURE_MEDIUM_ACTOR_CARD_SIZE: DiagramCardSize = {
  width: 172,
  height: 118,
};
const ACTOR_ROLES = new Set(["PERSON", "AGENT"]);

const scaleCardSize = (
  size: DiagramCardSize,
  sizeMode: SavedPositionSizeMode,
): DiagramCardSize => {
  const scale = SAVED_POSITION_SCALE[sizeMode];
  return {
    width: Math.round(size.width * scale),
    height: Math.round(size.height * scale),
  };
};

/** A card's footprint at the given display size. */
export const getDiagramCardSize = (
  presentation: DiagramPresentation,
  roleKey: string | undefined,
  sizeMode: SavedPositionSizeMode,
  nodeSize: number,
): DiagramCardSize => {
  if (presentation.kind === "default") {
    return { width: nodeSize, height: nodeSize };
  }

  const usesActorSize =
    presentation.tier === "system" && ACTOR_ROLES.has(roleKey ?? "");
  return scaleCardSize(
    usesActorSize
      ? ARCHITECTURE_MEDIUM_ACTOR_CARD_SIZE
      : ARCHITECTURE_MEDIUM_CARD_SIZE[presentation.tier],
    sizeMode,
  );
};

/**
 * How far saved positions are spread apart when drawn. Positions were placed
 * for the default card, so spreading them by the largest block's ratio to it
 * keeps any layout that did not overlap at the default size from overlapping
 * now. The same factor for every element keeps the arrangement's shape.
 */
export const getDiagramPositionSpread = (
  presentation: DiagramPresentation,
): { x: number; y: number } => {
  if (presentation.kind === "default") {
    return { x: 1, y: 1 };
  }

  const size = ARCHITECTURE_MEDIUM_CARD_SIZE[presentation.tier];
  return {
    x: Math.max(1, size.width / DEFAULT_MEDIUM_CARD_EDGE),
    y: Math.max(1, size.height / DEFAULT_MEDIUM_CARD_EDGE),
  };
};

/** Solid surface colors from the approved Architecture design. */
export interface ArchitectureCardColors {
  fill: string;
  /** The lighter top of a database cylinder. */
  cap?: string;
  dashedBorder: boolean;
}

const BLUE = "#1D4ED8";
const TEAL = "#0F766E";
const DARK_SLATE = "#334155";
const UNCOVERED_ROLE_SLATE = "#475569";

const ARCHITECTURE_ROLE_COLORS: Readonly<
  Record<string, ArchitectureCardColors>
> = {
  SOFTWARE_SYSTEM: { fill: BLUE, dashedBorder: false },
  CONTAINER: { fill: BLUE, dashedBorder: false },
  COMPONENT: { fill: TEAL, dashedBorder: false },
  CODE: { fill: DARK_SLATE, dashedBorder: false },
  PERSON: { fill: "#1E293B", dashedBorder: false },
  AGENT: { fill: "#5B21B6", dashedBorder: false },
  UI: { fill: "#2563EB", dashedBorder: false },
  EXTERNAL_SYSTEM: { fill: "#64748B", dashedBorder: true },
  DATABASE: { fill: "#1E40AF", cap: "#3B82F6", dashedBorder: false },
};

/** A Diagram reference takes the color of its level's main block. */
const TIER_MAIN_COLOR: Record<ArchitectureTier, string> = {
  system: BLUE,
  component: TEAL,
  code: DARK_SLATE,
};

/**
 * The color a role has of its own, on any Diagram kind. A role drawn as a
 * cylinder counts as a database. Diagram references and other roles have none.
 */
export const getDiagramRoleColors = (
  roleKey: string | undefined,
  notation: DiagramElementRoleDefinition["notation"] | undefined,
): ArchitectureCardColors | undefined => {
  const known = ARCHITECTURE_ROLE_COLORS[roleKey ?? ""];
  if (known) {
    return known;
  }
  if (notation === "cylinder" && roleKey !== "DIAGRAM_REFERENCE") {
    return ARCHITECTURE_ROLE_COLORS.DATABASE;
  }
  return undefined;
};

/** Architecture Diagrams color every element, covered by the palette or not. */
export const getArchitectureCardColors = (
  tier: ArchitectureTier,
  roleKey: string | undefined,
  notation: DiagramElementRoleDefinition["notation"] | undefined,
): ArchitectureCardColors => {
  const own = getDiagramRoleColors(roleKey, notation);
  if (own) {
    return own;
  }
  if (roleKey === "DIAGRAM_REFERENCE" || notation === "frame") {
    return { fill: TIER_MAIN_COLOR[tier], dashedBorder: false };
  }
  return { fill: UNCOVERED_ROLE_SLATE, dashedBorder: false };
};

/** A round role badge's tile and glyph colors. */
export interface DiagramMarkerBadgeColors {
  background: string;
  color: string;
}

/**
 * Start and End are marked by their badge alone, on every Diagram kind: a
 * green play and a red stop from the Diagram Element Card design. The card
 * itself stays ordinary, so the green never reads as a proposed change.
 */
const DIAGRAM_MARKER_BADGE_COLORS: Readonly<
  Record<string, Record<"light" | "dark", DiagramMarkerBadgeColors>>
> = {
  START: {
    light: { background: "#2E7D32", color: "#FFFFFF" },
    dark: { background: "#66BB6A", color: "#1B2B1C" },
  },
  END: {
    light: { background: "#C62828", color: "#FFFFFF" },
    dark: { background: "#EF5350", color: "#2B1414" },
  },
};

/** The Start or End badge colors, or undefined for every other role. */
export const getDiagramMarkerBadgeColors = (
  roleKey: string | undefined,
  mode: "light" | "dark",
): DiagramMarkerBadgeColors | undefined =>
  DIAGRAM_MARKER_BADGE_COLORS[roleKey ?? ""]?.[mode];

/** Edges an element without a role color on Diagram preview cards. */
export const DIAGRAM_NEUTRAL_OUTLINE = "#94A3B8";

/** Sharper corners than the default card, stepping with display size. */
export const ARCHITECTURE_CARD_RADIUS: Record<SavedPositionSizeMode, number> = {
  small: 5,
  medium: 6,
  large: 8,
};

export const ARCHITECTURE_TEXT_COLOR = "#FFFFFF";
/** A bright green stays distinct from white outlines on every block color. */
export const ARCHITECTURE_PROPOSED_RING_COLOR = "#86EFAC";
export const ARCHITECTURE_LIGHT_CANVAS = "#FFFFFF";
export const ARCHITECTURE_LIGHT_EDGE = "#64748B";
/** A lighter slate keeps connectors visible on the dark canvas. */
export const ARCHITECTURE_DARK_EDGE = "#94A3B8";
export const ARCHITECTURE_EDGE_WIDTH = 1.75;
export const ARCHITECTURE_MONOSPACE_FONT =
  "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
