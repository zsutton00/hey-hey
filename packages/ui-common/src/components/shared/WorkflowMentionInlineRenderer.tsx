import {
  getDiagramRoleDefinitions,
  getDiagramRoleIcon,
} from "./diagramElementRoles";
import {
  SEQUENCE_CANVAS_BACKGROUND,
  SequenceCanvas,
  SequenceLegend,
  getSequenceGeometry,
  getSequenceGeometryFor,
  getSequenceParticipantRects,
  type SequenceParticipantsAccess,
} from "./SequenceCanvas";
import {
  buildSequenceModel,
  type SequenceModel,
  type SequenceParticipantSource,
} from "./sequenceDiagram";
import { findProjectedRootAuthoredLayout } from "./workItemGraphDraft";
import {
  estimateJourneyScreenBoxes,
  JOURNEY_CANVAS_COLOR,
  JourneyCanvas,
  type JourneyChangeState,
} from "../ProposalGroupReview/JourneyCanvas";
import type { ScreenBox } from "../ProposalGroupReview/routeJourneyConnectors";
import { useTranslation } from "react-i18next";
import {
  countHiddenConnections,
  DIAGRAM_CLOSEUP_MIN_HEIGHT,
  DIAGRAM_CLOSEUP_MIN_ZOOM,
  frameDiagramCloseup,
  getDiagramCloseupRegions,
} from "./diagramCloseupFraming";
import { useElementWidth } from "./useElementWidth";
import {
  DIAGRAM_DRAWING_ATTRIBUTES,
  diagramDrawingFontSx,
} from "./diagramDrawing";
import {
  toOpenApiOrganizationId,
  toOpenApiProjectId,
} from "../../clients/contractIdentifierAdapters";
import { SavedJourneyScreen } from "../ProposalGroupReview/SavedJourneyScreen";
import { UxFlowScreenWalkthrough } from "../ProposalGroupReview/UxFlowScreenWalkthrough";
import { UserFlowStepCard } from "../ProposalGroupReview/UserFlowStepCard";
import { JourneyScreenPlaceholder } from "../ProposalGroupReview/JourneyScreen";
import { useModalState } from "../Modals/useModalState";
import { ModalWorkOwner } from "../Modals/ModalWorkOwner";
import { FunctionalDialog as Dialog } from "../Modals/FunctionalDialog";
import { DiagramReferenceActions } from "./DiagramReferenceActions";
import { DiagramElementCardFace } from "./DiagramElementCardFace";
import { DiagramElementChangedSummary } from "./DiagramElementChangedSummary";
import { DiagramRoleIconBadge } from "./DiagramRoleIconBadge";
import {
  DIAGRAM_CARD_ICON_BUTTON_SIZE,
  type DiagramCardGeometry,
  getDiagramCardGeometry,
  getDiagramCardText,
  getDiagramCardLinkStripWidth,
  getDiagramCardRowReserve,
} from "./diagramElementCardGeometry";
import { useMentionExpansion } from "./MentionExpansionContext";
import { useAutomaticDiagramLayout } from "./useAutomaticDiagramLayout";
import {
  computeAutomaticDiagramLayout,
  type DiagramLayoutInput,
} from "./automaticDiagramLayout";
import {
  VISUAL_ARTIFACT_PREVIEW_HEIGHT,
  VisualArtifactPreviewContent,
  VisualArtifactPreviewLoading,
} from "./VisualArtifactPreview";
import {
  buildDiagramLayoutGroupHints,
  computeBoundaryBoxes,
  DIAGRAM_GROUPS_SECTION_KEY,
  parseDiagramGroups,
  type DiagramBoundaryBox,
} from "./diagramGroupBoundaries";
import AccountTreeIcon from "@mui/icons-material/AccountTree";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import CloseIcon from "@mui/icons-material/Close";
import FitScreenIcon from "@mui/icons-material/FitScreen";
import OpenInFullIcon from "@mui/icons-material/OpenInFull";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import LoginIcon from "@mui/icons-material/Login";
import ZoomInIcon from "@mui/icons-material/ZoomIn";
import ZoomOutIcon from "@mui/icons-material/ZoomOut";
import {
  AgentEdgeDirection,
  AgentEdgeType,
  DiagramKind,
  DiagramLevel,
  TargetEntityType,
  type AgentEdgeResponseDto,
  type ProjectedWorkItem,
  type ProjectedWorkItemRelationship,
  type WorkItemChangeSetIdentity,
  type WorkItemChangeSetPosition,
  type WorkItemChangeSetRelationshipIdentity,
  type WorkItemGraphParticipationResponseDto,
  type WorkItemGraphLayoutValue,
  type WorkItemTypeDefinitionDto,
  type DiagramElementMetadata,
  type DiagramGroup,
  type DiagramMetadata,
  type DiagramElementRoleDefinition,
} from "../../api";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import {
  getDiagramElementMetadata,
  getUserFlowStepDescription,
  getUserFlowStepKind,
  parseJsonSection,
  type GraphWorkItem,
} from "./diagramElementMetadata";
import {
  displayToSavedPosition,
  savedToDisplayPosition,
  type SavedPositionSpread,
} from "./workflowGraphSavedPositions";
import {
  ARCHITECTURE_CARD_RADIUS,
  ARCHITECTURE_DARK_EDGE,
  ARCHITECTURE_EDGE_WIDTH,
  ARCHITECTURE_LIGHT_CANVAS,
  ARCHITECTURE_LIGHT_EDGE,
  ARCHITECTURE_MONOSPACE_FONT,
  ARCHITECTURE_TEXT_COLOR,
  type ArchitectureCardColors,
  type ArchitectureTier,
  DEFAULT_DIAGRAM_PRESENTATION,
  DIAGRAM_NEUTRAL_OUTLINE,
  type DiagramCardSize,
  type DiagramPresentation,
  getArchitectureCardColors,
  getDiagramCardSize,
  getDiagramMarkerBadgeColors,
  getDiagramPositionSpread,
  getDiagramPresentation,
  getDiagramRoleColors,
} from "./diagramArchitecturePresentation";
import { getDiagramBoundarySx } from "./diagramBoundaryStyle";
import {
  DiagramThumbnailBoundaries,
  DiagramThumbnailGroupNames,
} from "./DiagramThumbnailGroups";
import {
  Box,
  Alert,
  Button,
  ButtonBase,
  Link,
  CircularProgress,
  DialogContent,
  DialogTitle,
  IconButton,
  Skeleton,
  Stack,
  Tooltip,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  type SxProps,
  type Theme,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import React, {
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ComponentType } from "react";
import type { SvgIconProps } from "@mui/material";
import {
  Link as RouterLink,
  MemoryRouter,
  useInRouterContext,
} from "react-router-dom";
import {
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  getViewportForBounds,
  getSmoothStepPath,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
  type Connection,
  type HandleType,
  useNodesInitialized,
  useReactFlow,
  useStore,
  useUpdateNodeInternals,
  ViewportPortal,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useProjectContext } from "../../contexts";
import { useOptionalConversationScrollPolicy } from "../Conversation/hooks/useConversationScrolling";
import { useWorkItemGraph } from "../../data/hooks/useWorkItemGraph";
import { logger } from "../../utils/logger";
import { useWorkItemTypeByKey } from "../../data/hooks/useWorkItemTypes";
import { getTaskContentFromSections } from "../../utils/workItemSections";
import {
  formatWorkflowCompactDescription,
  formatWorkflowMentionDescription,
} from "../../utils/workflowDescriptionFormatting";
import {
  MentionBadgeInner,
  type MentionMode,
} from "../SmarterTextAreaCard/MentionBadge";
import { MentionEditorContext } from "../SmarterTextAreaCard/EditorContext";
import { renderInlineMentions } from "../SmarterTextAreaCard/renderInlineMentions";
import type { EntityMention } from "../SmarterTextAreaCard/types";
import { InteractionComponent } from "../InteractionComponent";
import {
  DiagramStepsView,
  DiagramViewToggle,
  type DiagramView,
} from "./diagramSteps/DiagramStepsView";
import { deriveDiagramSteps } from "./diagramSteps/deriveDiagramSteps";
import { getPathService } from "../../services/webPathService";
import { resolveWorkItemIcon } from "../../utils/entityIcons";
import {
  arrangeCardEntityLinks,
  getDirectEntityLinksByNodeId,
  getEdgeNodeName,
  isFlowEdge,
  type FlowEdgeType,
  WorkflowGraphDirectEntityLinkStrip,
  formatDiagramSemanticLabel,
  type WorkflowGraphDirectEntityLink,
  type WorkflowGraphRenderedEntityLink,
} from "./diagramElementDirectLinks";
export type { WorkflowGraphDirectEntityLink } from "./diagramElementDirectLinks";
import {
  ReportMentionInlineRenderer,
  REPORT_MENTION_ENTITY_TYPE,
} from "./ReportMentionInlineRenderer";
import {
  isWorkItemMention,
  WorkItemMentionInlineRenderer,
} from "./WorkItemMentionInlineRenderer";
import {
  getVisibleCanvasCenter,
  resolveDiagramExplorationTarget,
  resolveEmptyCanvasContextMenu,
  resolveConnectionCompletion,
  resolveNodeContextMenu,
  resolveNodeDragCompletion,
  resolveReconnectCompletion,
  type WorkItemGraphEmptyCanvasContextMenu,
  type WorkItemGraphNodeContextMenu,
} from "./workflowGraphInteractions";
import {
  computeDiagramDrawingBounds,
  DIAGRAM_BOUNDARY_LABEL_INSET,
  DIAGRAM_EDGE_LABEL_HEIGHT,
  getDiagramElementRect,
  unionDiagramRects,
  type DiagramRect,
} from "./diagramDrawingBounds";
import { useDiagramCanvasOffset } from "./useDiagramCanvasOffset";
import { getAuthoredWorkflowStepColor } from "./workflowGraphNodePresentation";
import { DiagramElementScreenBody } from "./DiagramElementScreen";
import {
  type DiagramElementScreenState,
  getDiagramScreenPlacement,
  type ProjectedReferenceTarget,
  useDiagramElementScreen,
  useDiagramScreenLayout,
} from "./diagramScreenResolution";
import {
  normalizeWorkItemGraphLayout,
  type PreferredLayoutDeparture,
  type PreferredWorkItemGraphShape,
} from "./workItemGraphLayout";

const WORKFLOW_MENTION_ENTITY_TYPE = "workflow" as const;
const DIAGRAM_MENTION_ENTITY_TYPE = "diagram" as const;

const WORKFLOW_STEP_NODE_TYPE = "workflowStep" as const;
const WORKFLOW_FLOW_EDGE_TYPE = "workflowFlow" as const;
const WORKFLOW_GRAPH_INTERACTION_SCOPE = "workflow-graph" as const;
const PROJECTED_EDGE_TIMESTAMP = "1970-01-01T00:00:00.000Z";
const WORKFLOW_GRAPH_NODE_SIZE = 140;
const WORKFLOW_GRAPH_PADDING = 24;
const WORKFLOW_GRAPH_X_GAP = 264;
const WORKFLOW_GRAPH_Y_GAP = 216;
const WORKFLOW_GRAPH_RETURN_EDGE_GUTTER_RATIO = 0.5;
const WORKFLOW_GRAPH_CROSS_BAND_LANE_GAP = 8;
const WORKFLOW_GRAPH_CONDITIONAL_MARKER_LENGTH = 18;
const WORKFLOW_GRAPH_CONDITIONAL_MARKER_HALF_WIDTH = 8;
const WORKFLOW_GRAPH_CONDITIONAL_MARKER_OUTLINE_WIDTH = 2;
const WORKFLOW_GRAPH_LOCAL_RETURN_CLEARANCE = 12;
const WORKFLOW_GRAPH_MIN_GROUPS_PER_BAND = 2;
const WORKFLOW_GRAPH_MAX_BANDS = 3;
const WORKFLOW_GRAPH_SCROLLBAR_ALLOWANCE = 20;
const WORKFLOW_GRAPH_MAX_HEIGHT = 760;
const WORKFLOW_GRAPH_MIN_VIEWPORT_HEIGHT = 220;
const WORKFLOW_MENTION_PRELOAD_ROOT_MARGIN = "1500px 0px";
const WORKFLOW_GRAPH_EDGE_LABEL_WIDTH = 72;
const WORKFLOW_GRAPH_EDGE_LABEL_MAX_LINES = 2;
const WORKFLOW_GRAPH_FIT_VIEW_PADDING = 0.2;
const WORKFLOW_GRAPH_MIN_ZOOM = 0.3;
const WORKFLOW_GRAPH_MAX_ZOOM = 1.75;
const WORKFLOW_GRAPH_DIALOG_HEIGHT = "92vh";
const WORKFLOW_FULFILLED_COUNT_SIZE = 28;
/** Enough text to fill the largest card; the card cuts it to whole lines. */
const DIAGRAM_CARD_SUMMARY_MAX_LENGTH = 800;

// React Flow disables pointer events for non-selectable edges unless it receives a click handler.
const enableReadOnlyWorkflowEdgeHover = (): void => {};

type WorkflowGraphSizeMode = "small" | "medium" | "large";

interface WorkflowGraphSizeConfig {
  nodeSize: number;
  padding: number;
  xGap: number;
  yGap: number;
  edgeLabelWidth: number;
  edgeLabelYOffset: number;
  titleLineClamp: number;
  summaryLineClamp: number;
  titleFontSize: string;
  titleMinHeight: string;
  summaryFontSize: string;
  cardPadding: number;
  tooltipMinWidth: number;
  tooltipMaxWidth: number;
}

const DEFAULT_WORKFLOW_GRAPH_SIZE_MODE: WorkflowGraphSizeMode = "medium";

const WORKFLOW_GRAPH_SIZE_CONFIGS: Record<
  WorkflowGraphSizeMode,
  WorkflowGraphSizeConfig
> = {
  small: {
    nodeSize: 104,
    padding: 20,
    xGap: 216,
    yGap: 180,
    edgeLabelWidth: 64,
    edgeLabelYOffset: 8,
    titleLineClamp: 2,
    summaryLineClamp: 2,
    titleFontSize: "0.75rem",
    titleMinHeight: "1.875rem",
    summaryFontSize: "0.6875rem",
    cardPadding: 1,
    tooltipMinWidth: 220,
    tooltipMaxWidth: 360,
  },
  medium: {
    nodeSize: WORKFLOW_GRAPH_NODE_SIZE,
    padding: WORKFLOW_GRAPH_PADDING,
    xGap: WORKFLOW_GRAPH_X_GAP,
    yGap: WORKFLOW_GRAPH_Y_GAP,
    edgeLabelWidth: WORKFLOW_GRAPH_EDGE_LABEL_WIDTH,
    edgeLabelYOffset: 10,
    titleLineClamp: 2,
    summaryLineClamp: 2,
    titleFontSize: "0.875rem",
    titleMinHeight: "2.1875rem",
    summaryFontSize: "0.875rem",
    cardPadding: 1.5,
    tooltipMinWidth: 220,
    tooltipMaxWidth: 380,
  },
  large: {
    nodeSize: WORKFLOW_GRAPH_NODE_SIZE * 2,
    padding: 32,
    xGap: 504,
    yGap: 396,
    edgeLabelWidth: WORKFLOW_GRAPH_EDGE_LABEL_WIDTH * 2,
    edgeLabelYOffset: 18,
    titleLineClamp: 5,
    summaryLineClamp: 6,
    titleFontSize: "0.875rem",
    titleMinHeight: "2.1875rem",
    summaryFontSize: "0.875rem",
    cardPadding: 2,
    tooltipMinWidth: 300,
    tooltipMaxWidth: 520,
  },
};

const WORKFLOW_GRAPH_SIZE_LABELS: Record<WorkflowGraphSizeMode, string> = {
  small: "S",
  medium: "M",
  large: "L",
};

const WORKFLOW_GRAPH_SIZE_MODES: WorkflowGraphSizeMode[] = [
  "small",
  "medium",
  "large",
];

type WorkflowGraphNode = Node<
  WorkflowStepNodeData,
  typeof WORKFLOW_STEP_NODE_TYPE
>;
type WorkflowGraphFlowEdge = Edge<
  WorkflowFlowEdgeData,
  typeof WORKFLOW_FLOW_EDGE_TYPE
>;
type WorkflowGraphEdge = WorkflowGraphFlowEdge;
type WorkflowGraphFlowInstance = ReactFlowInstance<
  WorkflowGraphNode,
  WorkflowGraphEdge
>;
type WorkflowGraphSurfaceVariant = "inline" | "fullscreen" | "container";

export type WorkflowGraphPresentationState = "added" | "authored";

const DEFAULT_WORKFLOW_GRAPH_PRESENTATION_STATE: WorkflowGraphPresentationState =
  "added";

interface WorkflowMentionInlineRendererProps {
  mention: EntityMention;
  mode?: MentionMode;
}

export { getDiagramElementMetadata };

export interface WorkflowGraphSurfaceData {
  referenceReviewControls?: Readonly<Record<string, React.ReactNode>>;
  projectedReferenceTargets?: Readonly<
    Record<string, ProjectedReferenceTarget>
  >;
  workflow: GraphWorkItem;
  steps: GraphWorkItem[];
  edges: AgentEdgeResponseDto[];
  participation: WorkItemGraphParticipationResponseDto | null;
  workflowTypeDefinition?: WorkItemTypeDefinitionDto;
  nodeTypeDefinition?: WorkItemTypeDefinitionDto;
  layout?: WorkItemGraphLayoutValue | null;
}

interface WorkflowFulfillmentTargetData {
  id: string;
  title: string;
}

interface WorkflowStepNodeData extends Record<string, unknown> {
  referenceIcon?: ComponentType<SvgIconProps>;
  referenceSelected?: boolean;
  onSelectReference?: () => void;
  canonicalReference?: DiagramElementMetadata["canonicalReference"];
  /** The canonical target's content when the displayed graph contains it. */
  projectedReferenceTarget?: ProjectedReferenceTarget;
  referenceReviewControl?: React.ReactNode;
  onExpandReference?: () => void;
  entityId: string;
  entityType: typeof TargetEntityType.Task;
  entitySubtype: string;
  entityTitle: string;
  organizationId: string;
  projectId: string;
  href: string;
  disableLinks: boolean;
  isEditable: boolean;
  canStartConnection: boolean;
  title: string;
  summary: string;
  /**
   * The summary an update preview replaces. Set only on an existing Diagram
   * element the update edits, once the current Diagram has loaded.
   */
  replacedSummary?: string;
  description: string;
  handles: WorkflowStepHandleState;
  onNodeHover?: (nodeId: string | undefined) => void;
  isDropTarget: boolean;
  isHighlighted: boolean;
  isCreated: boolean;
  presentationState: WorkflowGraphPresentationState;
  isDiagram: boolean;
  diffStatus?: WorkflowGraphDiffStatus;
  authoredColor?: string;
  diagramRole?: string;
  diagramRoleKey?: DiagramElementRoleDefinition["key"];
  diagramRoleIcon?: ComponentType<SvgIconProps>;
  diagramNotation?: DiagramElementRoleDefinition["notation"];
  directEntityLinks: WorkflowGraphRenderedEntityLink[];
  fulfilledByTargets: WorkflowFulfillmentTargetData[];
  sizeConfig: WorkflowGraphSizeConfig;
  sizeMode: WorkflowGraphSizeMode;
  /** The card's footprint; square except on Architecture Diagrams. */
  cardSize: DiagramCardSize;
  /** Set only on Architecture Diagrams: the solid block's look. */
  architecture?: ArchitectureCardStyle;
}

interface ArchitectureCardStyle {
  tier: ArchitectureTier;
  colors: ArchitectureCardColors;
}

interface WorkflowStepHandleState {
  hasLeftSourceHandle: boolean;
  hasLeftTargetHandle: boolean;
  hasRightSourceHandle: boolean;
  hasRightTargetHandle: boolean;
  forwardSourceHandleIds: string[];
  hasLoopSourceHandle: boolean;
  hasLoopTargetHandle: boolean;
  hasCrossBandTargetHandle: boolean;
  returnSourceHandleIds: string[];
  returnTargetHandleIds: string[];
}

type WorkflowFlowEdgeRoute =
  | { kind: "mainline"; lane: null; labelAnchor: "edge" }
  | {
      kind: "forward-branch";
      lane: number;
      siblingCount: number;
      labelAnchor: "between-nodes";
    }
  | {
      kind: "return";
      lane: number;
      gutterY: number;
      labelAnchor: "gutter-lane";
    }
  | {
      kind: "local-return";
      side: "left" | "right";
      lane: number;
      gutterX: number;
      labelAnchor: "side-lane";
    }
  | {
      kind: "cross-band";
      lane: number;
      gutterX: number;
      gutterY: number;
      labelAnchor: "outer-gutter";
    }
  | { kind: "loop"; lane: null; labelAnchor: "edge" };

interface WorkflowFlowEdgeData extends Record<string, unknown> {
  isTooltipOpen: boolean;
  edgeType: FlowEdgeType;
  label?: string;
  route: WorkflowFlowEdgeRoute;
  isHighlighted: boolean;
  onHoverStart?: () => void;
  onHoverEnd?: () => void;
  isCreated: boolean;
  presentationState: WorkflowGraphPresentationState;
  diffStatus?: WorkflowGraphDiffStatus;
  sizeConfig: WorkflowGraphSizeConfig;
  sizeMode: WorkflowGraphSizeMode;
  /** Architecture connectors turn at right angles and use the slate stroke. */
  isArchitecture: boolean;
}

type WorkflowLayoutEdge = AgentEdgeResponseDto & {
  type: typeof AgentEdgeType.Standard | typeof AgentEdgeType.Conditional;
  direction: typeof AgentEdgeDirection.Forward;
};

export interface WorkflowGraphModel {
  nodes: WorkflowGraphNode[];
  edges: WorkflowGraphEdge[];
  /** Height the elements and the gutters below them take from the origin. */
  canvasHeight: number;
  layoutMode: "horizontal" | "wrapped";
  preferredLayout?: WorkflowGraphPreferredLayoutSummary;
}

export interface WorkflowGraphPreferredLayoutSummary {
  requested: PreferredWorkItemGraphShape;
  actual: PreferredWorkItemGraphShape;
  departures: readonly PreferredLayoutDeparture[];
}

/** The element id, or ids, a Diagram draws highlighted. */
export type DiagramHighlight = string | readonly string[];

const toHighlightedIds = (
  highlight: DiagramHighlight | undefined,
): ReadonlySet<string> =>
  new Set(typeof highlight === "string" ? [highlight] : highlight);

interface WorkflowGraphModelOptions {
  disableLinks: boolean;
  highlightedStepId?: DiagramHighlight;
  highlightedEdgeId?: string;
  hoveredNodeId?: string;
  sizeMode?: WorkflowGraphSizeMode;
  viewportWidth?: number;
  authoredPositions?: ReadonlyMap<string, WorkItemChangeSetPosition>;
  preferredLayout?: PreferredWorkItemGraphShape;
  editable?: boolean;
  reconnectableEdgeIds?: ReadonlySet<string>;
  createdNodeIds?: ReadonlySet<string>;
  createdEdgeIds?: ReadonlySet<string>;
  createdEdgeColor?: string;
  presentationState?: WorkflowGraphPresentationState;
  diffStatusByNodeId?: ReadonlyMap<string, WorkflowGraphDiffStatus>;
  diffStatusByEdgeId?: ReadonlyMap<string, WorkflowGraphDiffStatus>;
  diffEdgeColors?: Readonly<Record<WorkflowGraphDiffStatus, string>>;
  onExpandReference?: (entityId: string) => void;
  directEntityLinks?: readonly WorkflowGraphDirectEntityLink[];
  /** The current Diagram's elements, when previewing an update to it. */
  currentElements?: readonly GraphWorkItem[];
  /** Views that do not pass one draw the default presentation. */
  presentation?: DiagramPresentation;
  /** Connector color for the Architecture presentation in the current theme. */
  architectureEdgeColor?: string;
}

const DEFAULT_WORKFLOW_GRAPH_MODEL_OPTIONS: WorkflowGraphModelOptions = {
  disableLinks: false,
};

export interface WorkItemGraphProjectionData {
  referenceReviewControls?: Readonly<Record<string, React.ReactNode>>;
  projectedReferenceTargets?: Readonly<
    Record<string, ProjectedReferenceTarget>
  >;
  layoutSource: "authored" | "canonical";
  projectedRoot: ProjectedWorkItem;
  children: readonly ProjectedWorkItem[];
  incidentRelationships: readonly ProjectedWorkItemRelationship[];
  identityLabels?: Readonly<Record<string, string>>;
  externalEntities?: readonly WorkItemGraphExternalEntity[];
  effectiveLayout: {
    nodes: ReadonlyArray<{
      node: WorkItemChangeSetIdentity;
      position: WorkItemChangeSetPosition;
    }>;
  };
}

export interface WorkItemGraphExternalEntity {
  identity: WorkItemChangeSetIdentity;
  name: string;
  type: string;
}

export interface WorkflowGraphCreatedElements {
  children: readonly WorkItemChangeSetIdentity[];
  relationships: readonly WorkItemChangeSetRelationshipIdentity[];
}

export type WorkflowGraphDiffStatus = "added" | "changed" | "deleted";

const isWorkflowGraphAddedPresentation = ({
  isCreated,
  diffStatus,
  presentationState,
}: {
  isCreated: boolean;
  diffStatus: WorkflowGraphDiffStatus | undefined;
  presentationState: WorkflowGraphPresentationState;
}): boolean =>
  presentationState === "added" && (isCreated || diffStatus === "added");

const isWorkflowGraphDiffPresentation = (
  diffStatus: WorkflowGraphDiffStatus | undefined,
  presentationState: WorkflowGraphPresentationState,
): boolean =>
  Boolean(diffStatus) &&
  !(presentationState === "authored" && diffStatus === "added");

export interface WorkflowGraphDiffElements {
  added: WorkflowGraphCreatedElements;
  changed: WorkflowGraphCreatedElements;
  deleted: WorkflowGraphCreatedElements;
}

export type WorkflowGraphChangeState =
  "added" | "changed" | "removed" | "unchanged";

/**
 * How one screen or transition differs from the current graph, from the
 * proposal's own change identities. An all-new (authored) preview has nothing
 * to compare against, so everything is unchanged.
 */
export const resolveWorkflowGraphChangeState = ({
  isCreated,
  diffStatus,
  presentationState,
}: {
  isCreated: boolean;
  diffStatus: WorkflowGraphDiffStatus | undefined;
  presentationState: WorkflowGraphPresentationState;
}): WorkflowGraphChangeState => {
  if (presentationState === "authored") {
    return "unchanged";
  }
  if (diffStatus === "deleted") {
    return "removed";
  }
  if (diffStatus) {
    return diffStatus;
  }

  return isCreated ? "added" : "unchanged";
};

export interface UxFlowChangeLookup {
  steps: ReadonlyMap<string, WorkflowGraphChangeState>;
  edges: ReadonlyMap<string, WorkflowGraphChangeState>;
}

/**
 * The ids a proposal's change identities refer to, in the key space of the
 * projected graph's step and edge ids. The one place that decides which
 * elements were created and what diff status each has.
 */
const collectGraphChangeIdentities = (
  createdElements: WorkflowGraphCreatedElements | undefined,
  diffElements: WorkflowGraphDiffElements | undefined,
) => {
  const diffStatusByNodeId = new Map<string, WorkflowGraphDiffStatus>();
  const diffStatusByEdgeId = new Map<string, WorkflowGraphDiffStatus>();
  (["changed", "added", "deleted"] as const).forEach((status) => {
    diffElements?.[status].children.forEach((identity) => {
      diffStatusByNodeId.set(workItemIdentityKey(identity), status);
    });
    diffElements?.[status].relationships.forEach((identity) => {
      diffStatusByEdgeId.set(relationshipIdentityKey(identity), status);
    });
  });

  return {
    createdNodeIds: new Set(
      (createdElements?.children ?? []).map((identity) =>
        workItemIdentityKey(identity),
      ),
    ),
    createdEdgeIds: new Set(
      (createdElements?.relationships ?? []).map((identity) =>
        relationshipIdentityKey(identity),
      ),
    ),
    diffStatusByNodeId,
    diffStatusByEdgeId,
  };
};

/** Change state per screen and transition id of a UX-flow proposal preview. */
const buildUxFlowChangeLookup = (
  graphData: WorkflowGraphSurfaceData,
  createdElements: WorkflowGraphCreatedElements | undefined,
  diffElements: WorkflowGraphDiffElements | undefined,
  presentationState: WorkflowGraphPresentationState,
): UxFlowChangeLookup => {
  const identities = collectGraphChangeIdentities(
    createdElements,
    diffElements,
  );

  return {
    steps: new Map(
      graphData.steps.map(({ id }) => [
        id,
        resolveWorkflowGraphChangeState({
          isCreated: identities.createdNodeIds.has(id),
          diffStatus: identities.diffStatusByNodeId.get(id),
          presentationState,
        }),
      ]),
    ),
    edges: new Map(
      graphData.edges.map(({ id }) => [
        id,
        resolveWorkflowGraphChangeState({
          isCreated: identities.createdEdgeIds.has(id),
          diffStatus: identities.diffStatusByEdgeId.get(id),
          presentationState,
        }),
      ]),
    ),
  };
};

export interface WorkItemGraphConnectionGesture {
  source: WorkItemChangeSetIdentity;
  target: WorkItemChangeSetIdentity;
}

export interface WorkItemGraphReconnectGesture extends WorkItemGraphConnectionGesture {
  relationship: WorkItemChangeSetRelationshipIdentity;
}

export interface WorkItemGraphSelection {
  children: readonly WorkItemChangeSetIdentity[];
  relationships: readonly WorkItemChangeSetRelationshipIdentity[];
}

export interface WorkItemGraphEmptyCanvasDrop {
  source: WorkItemChangeSetIdentity;
  position: WorkItemChangeSetPosition;
}

interface WorkflowGraphSurfaceProps {
  graphData?: WorkflowGraphSurfaceData;
  sizing?: "container";
  projection?: WorkItemGraphProjectionData;
  allowFullscreen?: boolean;
  disableLinks?: boolean;
  highlightedStepId?: DiagramHighlight;
  createdElements?: WorkflowGraphCreatedElements;
  diffElements?: WorkflowGraphDiffElements;
  presentationState?: WorkflowGraphPresentationState;
  organizationId?: string;
  projectId?: string;
  mode?: "view" | "edit";
  allowNodeDragging?: boolean;
  allowConnections?: boolean;
  allowReconnection?: boolean;
  reconnectableRelationships?: readonly WorkItemChangeSetRelationshipIdentity[];
  onNodeDragStop?: (
    child: WorkItemChangeSetIdentity,
    position: WorkItemChangeSetPosition,
    displayedLayout: WorkItemGraphProjectionData["effectiveLayout"]["nodes"],
  ) => void;
  onConnect?: (gesture: WorkItemGraphConnectionGesture) => void;
  onReconnect?: (gesture: WorkItemGraphReconnectGesture) => void;
  onNodeContextMenu?: (menu: WorkItemGraphNodeContextMenu) => void;
  onEmptyCanvasContextMenu?: (
    menu: WorkItemGraphEmptyCanvasContextMenu,
  ) => void;
  onSelectionChange?: (selection: WorkItemGraphSelection) => void;
  onEmptyCanvasDrop?: (drop: WorkItemGraphEmptyCanvasDrop) => void;
  onVisibleCanvasPositionChange?: (position: WorkItemChangeSetPosition) => void;
  explorationAncestors?: readonly string[];
  participation?: WorkItemGraphParticipationResponseDto | null;
  directEntityLinks?: readonly WorkflowGraphDirectEntityLink[];
  /** The current Diagram's elements, when previewing an update to it. */
  currentElements?: readonly GraphWorkItem[];
  /** For a saved UX flow: the screen marked "You are here"; the flow stays in grid view. */
  currentUxFlowStepId?: string;
}

interface WorkflowGraphViewportSurfaceProps {
  graphData: WorkflowGraphSurfaceData;
  projection?: WorkItemGraphProjectionData;
  graphSizeMode: WorkflowGraphSizeMode;
  disableLinks: boolean;
  highlightedStepId?: DiagramHighlight;
  highlightedEdgeId?: string;
  hoveredNodeId?: string;
  onNodeHover?: (nodeId: string | undefined) => void;
  onEdgeMouseEnter?: (edgeId: string) => void;
  onEdgeMouseLeave?: (edgeId: string) => void;
  onViewportPointerLeave?: () => void;
  createdElements?: WorkflowGraphCreatedElements;
  diffElements?: WorkflowGraphDiffElements;
  presentationState?: WorkflowGraphPresentationState;
  workflowHref?: string;
  variant: WorkflowGraphSurfaceVariant;
  allowFullscreen?: boolean;
  onOpenFullscreen?: () => void;
  onSizeModeChange: (sizeMode: WorkflowGraphSizeMode) => void;
  open?: boolean;
  onExpandReference?: (entityId: string) => void;
  directEntityLinks?: readonly WorkflowGraphDirectEntityLink[];
  currentElements?: readonly GraphWorkItem[];
  interaction?: Pick<
    WorkflowGraphSurfaceProps,
    | "mode"
    | "allowNodeDragging"
    | "allowConnections"
    | "allowReconnection"
    | "reconnectableRelationships"
    | "onNodeDragStop"
    | "onConnect"
    | "onReconnect"
    | "onNodeContextMenu"
    | "onEmptyCanvasContextMenu"
    | "onSelectionChange"
    | "onEmptyCanvasDrop"
    | "onVisibleCanvasPositionChange"
  >;
}

interface WorkflowGraphViewportControllerProps {
  /** Keep the drawing fitted to the canvas as `fitKey` or its size change. */
  fitsDrawing: boolean;
  fitKey: string;
  hasGraphNodes: boolean;
  onFit: (instance: WorkflowGraphFlowInstance) => void;
  onReady: (instance: WorkflowGraphFlowInstance) => void;
  onShowTopLeft: (instance: WorkflowGraphFlowInstance) => void;
  open: boolean;
  /** A change returns a mounted canvas to the drawing's top-left. */
  topLeftKey: string;
}

interface WorkflowGraphTitleProps {
  graphData: WorkflowGraphSurfaceData;
  testId:
    | "workflow-inline-diagram-title-link"
    | "workflow-fullscreen-diagram-title-link"
    | "workflow-fullscreen-dialog-title-link";
  workflowHref?: string;
}

interface WorkflowEdgeLabelProps {
  edgeId?: string;
  label: string;
  labelX: number;
  labelY: number;
  sizeConfig?: WorkflowGraphSizeConfig;
  sizeMode?: WorkflowGraphSizeMode;
  isHighlighted?: boolean;
  isTooltipOpen?: boolean;
  diffStatus?: WorkflowGraphDiffStatus;
  presentationState?: WorkflowGraphPresentationState;
  /** Sits on a paper chip, as Architecture connector labels do. */
  onChip?: boolean;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}

const isWorkflowMention = (mention: EntityMention): boolean =>
  mention.entityType === WORKFLOW_MENTION_ENTITY_TYPE;

const isDiagramMention = (mention: EntityMention): boolean =>
  mention.entityType.toLowerCase() === DIAGRAM_MENTION_ENTITY_TYPE;

export const getDiagramMetadata = (
  workItem: Pick<GraphWorkItem, "sections">,
): DiagramMetadata | null => {
  const value = parseJsonSection(workItem.sections, "diagramMetadata");
  if (
    typeof value !== "object" ||
    value === null ||
    !("kind" in value) ||
    !("level" in value) ||
    !Object.values(DiagramKind).includes(
      value.kind as DiagramMetadata["kind"],
    ) ||
    !Object.values(DiagramLevel).includes(
      value.level as DiagramMetadata["level"],
    )
  ) {
    return null;
  }
  return {
    kind: value.kind as DiagramMetadata["kind"],
    level: value.level as DiagramMetadata["level"],
  };
};

/**
 * Authored groups from the type-declared groups section. Proposal and draft
 * projections carry the same section, so every rendering reads one value.
 */
export const getDiagramGroups = (
  graphData: Pick<
    WorkflowGraphSurfaceData,
    "workflow" | "workflowTypeDefinition"
  >,
): DiagramGroup[] =>
  parseDiagramGroups(
    parseJsonSection(
      graphData.workflow.sections,
      graphData.workflowTypeDefinition?.capabilities?.graph?.groups
        ?.sectionKey ?? DIAGRAM_GROUPS_SECTION_KEY,
    ),
  );

/** Group hints for automatic layout, keyed by rendered step node ids. */
const diagramLayoutGroupsFor = (
  groups: readonly DiagramGroup[],
  stepNodeIds: readonly string[],
) => {
  const hints = buildDiagramLayoutGroupHints(groups, new Set(stepNodeIds));
  return hints ? { groups: hints } : {};
};

/** Saved element positions, as stored: in medium-size pixels. */
const getSavedNodePositions = (
  layout: WorkflowGraphSurfaceData["layout"],
): (readonly [string, WorkItemChangeSetPosition])[] =>
  (layout?.nodes ?? []).flatMap(({ node, position }) =>
    node.kind === "persistedWorkItem"
      ? [[node.workItemId, position] as const]
      : [],
  );

const getSavedDisplayPositions = (
  layout: WorkflowGraphSurfaceData["layout"],
  sizeMode: WorkflowGraphSizeMode,
  spread?: SavedPositionSpread,
): Map<string, WorkItemChangeSetPosition> | undefined =>
  layout
    ? new Map(
        getSavedNodePositions(layout).map(([id, position]) => [
          id,
          savedToDisplayPosition(position, sizeMode, spread),
        ]),
      )
    : undefined;

/** What the automatic layout arranges for a Diagram without saved positions. */
const getDiagramLayoutInput = (
  model: Pick<WorkflowGraphModel, "nodes" | "edges">,
  groups: readonly DiagramGroup[],
): DiagramLayoutInput => ({
  ...diagramLayoutGroupsFor(
    groups,
    model.nodes.map((node) => node.id),
  ),
  nodes: model.nodes.map((node) => ({
    id: node.id,
    title: node.data.title,
    width: node.data.cardSize.width,
    height: node.data.cardSize.height,
  })),
  edges: model.edges.map((edge) => ({
    source: edge.source,
    target: edge.target,
    label: edge.data?.label ?? "",
  })),
});

const getDiagramCanvasColor = (theme: Theme): string =>
  theme.palette.mode === "dark"
    ? theme.palette.grey[900]
    : theme.palette.grey[100];

/** Architecture Diagrams draw on white in light theme, the dark canvas in dark. */
const getPresentationCanvasColor =
  (presentation: DiagramPresentation) =>
  (theme: Theme): string =>
    presentation.kind === "architecture" && theme.palette.mode === "light"
      ? ARCHITECTURE_LIGHT_CANVAS
      : getDiagramCanvasColor(theme);

interface ArchitectureLegendRole {
  key: string;
  label: string;
  colors: ArchitectureCardColors;
  isCylinder: boolean;
}

/** One entry per role drawn on an Architecture Diagram, in first-seen order. */
const getArchitectureLegendRoles = (
  nodes: readonly WorkflowGraphNode[],
): ArchitectureLegendRole[] => {
  const byKey = new Map<string, ArchitectureLegendRole>();
  nodes.forEach(({ data }) => {
    const key = data.diagramRoleKey;
    if (!data.architecture || !key || !data.diagramRole || byKey.has(key)) {
      return;
    }
    byKey.set(key, {
      key,
      label: data.diagramRole,
      colors: data.architecture.colors,
      isCylinder: data.diagramNotation === "cylinder",
    });
  });
  return [...byKey.values()];
};

const getArchitectureEdgeColor = (theme: Theme): string =>
  theme.palette.mode === "dark"
    ? ARCHITECTURE_DARK_EDGE
    : ARCHITECTURE_LIGHT_EDGE;

/**
 * How a Diagram is drawn, from its kind and level. Every view of a Diagram
 * (full surface, inline preview card, walkthrough close-up) reads it here so
 * they show the same footprint, spacing and colors.
 */
const useDiagramPresentationStyle = (
  workflow: Pick<GraphWorkItem, "sections">,
) => {
  const theme = useTheme();
  const { sections } = workflow;
  const presentation = useMemo(
    () => getDiagramPresentation(getDiagramMetadata({ sections })),
    [sections],
  );
  const positionSpread = useMemo(
    () => getDiagramPositionSpread(presentation),
    [presentation],
  );
  const canvasColor = useMemo(
    () => getPresentationCanvasColor(presentation),
    [presentation],
  );
  return {
    presentation,
    positionSpread,
    canvasColor,
    isArchitecture: presentation.kind === "architecture",
    architectureEdgeColor: getArchitectureEdgeColor(theme),
  };
};

const DIAGRAM_BOUNDARY_INTRUSION_SIZE = 20;

/** Reports its rendered width, which can run past the boundary it names. */
const DiagramBoundaryLabel: React.FC<{
  groupId: string;
  label: string;
  color: string;
  onWidthChange: (groupId: string, width: number) => void;
}> = ({ groupId, label, color, onWidthChange }) => {
  const theme = useTheme();
  const labelRef = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    const element = labelRef.current;
    if (!element) {
      return;
    }
    const report = () => onWidthChange(groupId, element.offsetWidth);
    report();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    // Web fonts can load after the first measurement.
    const resizeObserver = new ResizeObserver(report);
    resizeObserver.observe(element);
    return () => resizeObserver.disconnect();
  }, [groupId, label, onWidthChange]);

  return (
    <Typography
      ref={labelRef}
      variant="caption"
      sx={{
        position: "absolute",
        top: 4,
        left: DIAGRAM_BOUNDARY_LABEL_INSET,
        color,
        backgroundColor: theme.palette.background.paper,
        border: `1px solid ${alpha(color, 0.5)}`,
        borderRadius: 1,
        px: 0.75,
        fontWeight: 600,
        fontStyle: "normal",
        whiteSpace: "nowrap",
      }}
    >
      {label}
    </Typography>
  );
};

/**
 * Boundaries are painted beneath nodes inside the flow viewport, so they pan
 * and zoom with the graph and follow dragged nodes without reflowing them.
 */
const DiagramBoundaryLayer: React.FC<{
  boxes: readonly DiagramBoundaryBox[];
  nodeRects: ReadonlyMap<
    string,
    { x: number; y: number; width: number; height: number }
  >;
  testIdPrefix: string;
  onLabelWidthChange: (groupId: string, width: number) => void;
  /** Architecture groups take a faint tint so solid blocks keep contrast. */
  isArchitecture: boolean;
}> = ({
  boxes,
  nodeRects,
  testIdPrefix,
  onLabelWidthChange,
  isArchitecture,
}) => {
  const theme = useTheme();
  const intrusions = boxes.flatMap((box) =>
    box.intrudingNodeIds.map((nodeId) => ({ box, nodeId })),
  );
  return (
    <ViewportPortal>
      <Box
        data-testid={`${testIdPrefix}-boundaries`}
        sx={{
          position: "absolute",
          inset: 0,
          zIndex: -1,
          pointerEvents: "none",
        }}
      >
        {boxes.map((box) => {
          const color = theme.palette.diagramGroups[box.color];
          return (
            <Box
              key={box.id}
              data-testid={`${testIdPrefix}-boundary-${box.id}`}
              data-meaning={box.meaning}
              data-depth={box.depth}
              data-color={box.color}
              sx={{
                position: "absolute",
                left: box.x,
                top: box.y,
                width: box.width,
                height: box.height,
                borderRadius: 2,
                ...getDiagramBoundarySx(theme, box, isArchitecture),
              }}
            >
              <DiagramBoundaryLabel
                groupId={box.id}
                label={box.label}
                color={color}
                onWidthChange={onLabelWidthChange}
              />
            </Box>
          );
        })}
        {intrusions.map(({ box, nodeId }) => {
          const rect = nodeRects.get(nodeId);
          if (!rect) return null;
          return (
            <Tooltip
              key={`${box.id}:${nodeId}`}
              title={`Shown inside ${box.label} but not a member. Re-run automatic layout or update the group.`}
            >
              <Box
                data-testid={`${testIdPrefix}-boundary-intrusion-${nodeId}`}
                sx={{
                  position: "absolute",
                  left:
                    rect.x + rect.width - DIAGRAM_BOUNDARY_INTRUSION_SIZE / 2,
                  top: rect.y - DIAGRAM_BOUNDARY_INTRUSION_SIZE / 2,
                  width: DIAGRAM_BOUNDARY_INTRUSION_SIZE,
                  height: DIAGRAM_BOUNDARY_INTRUSION_SIZE,
                  pointerEvents: "auto",
                  color: theme.palette.warning.main,
                  display: "flex",
                }}
              >
                <WarningAmberIcon
                  sx={{ fontSize: DIAGRAM_BOUNDARY_INTRUSION_SIZE }}
                />
              </Box>
            </Tooltip>
          );
        })}
      </Box>
    </ViewportPortal>
  );
};

const isReportMention = (mention: EntityMention): boolean =>
  mention.entityType === REPORT_MENTION_ENTITY_TYPE;

const isWorkflow = (
  workItem: WorkItemResponseDto | null,
): workItem is WorkItemResponseDto & { type: "workflow" } =>
  workItem?.type === "workflow";

const isWorkflowStep = (
  workItem: WorkItemResponseDto,
): workItem is WorkItemResponseDto & { type: "workflow_step" } =>
  workItem.type === "workflow_step";

const buildWorkflowStepHref = (
  step: WorkflowGraphSurfaceData["steps"][number],
): string =>
  getPathService().task({
    projectId: step.projectId,
    taskId: step.id,
  });

const hasWorkflowIdentity = (
  workflow: WorkflowGraphSurfaceData["workflow"],
): boolean =>
  typeof workflow.id === "string" &&
  workflow.id.trim().length > 0 &&
  typeof workflow.name === "string" &&
  workflow.name.trim().length > 0 &&
  typeof workflow.organizationId === "string" &&
  workflow.organizationId.trim().length > 0 &&
  typeof workflow.projectId === "string" &&
  workflow.projectId.trim().length > 0;

// Projections may legitimately lack scope; they still render, with links and
// previews disabled.
const hasProjectedWorkflowIdentity = (
  workflow: WorkflowGraphSurfaceData["workflow"],
): boolean =>
  typeof workflow.id === "string" &&
  workflow.id.trim().length > 0 &&
  typeof workflow.name === "string" &&
  workflow.name.trim().length > 0;

const buildWorkflowHref = (
  workflow: WorkflowGraphSurfaceData["workflow"],
): string | undefined => {
  if (!hasWorkflowIdentity(workflow)) {
    return undefined;
  }

  const href = getPathService().task({
    projectId: workflow.projectId,
    taskId: workflow.id,
  });

  return typeof href === "string" && href.trim().length > 0 ? href : undefined;
};

/** The node id a projected work item is drawn under: a bare id when it exists. */
export const surfaceWorkItemId = (
  identity: WorkItemChangeSetIdentity,
): string =>
  identity.refType === "existing"
    ? identity.id
    : `temporary:${identity.tempId}`;

const workItemIdentityKey = surfaceWorkItemId;

const draftIdentityKey = (identity: WorkItemChangeSetIdentity): string =>
  identity.refType === "existing"
    ? `existing:${identity.id}`
    : `temporary:${identity.tempId}`;

const relationshipIdentityKey = (
  identity: WorkItemChangeSetRelationshipIdentity,
): string =>
  identity.refType === "existing"
    ? `existing:${identity.id}`
    : `temporary:${identity.tempId}`;

export interface WorkflowGraphScope {
  organizationId: string;
  projectId: string;
}

// A projection without scope omits organizationId/projectId so every
// downstream fetch (hover previews, type lookups) stays disabled; never
// substitute a placeholder, which would be sent to the API as a path id.
const projectedWorkItemToSurfaceWorkItem = (
  workItem: ProjectedWorkItem,
  type: string,
  root: ProjectedWorkItem | undefined,
  scope: WorkflowGraphScope | null,
): GraphWorkItem =>
  ({
    id: workItemIdentityKey(workItem.identity),
    name: workItem.name,
    type,
    ...(scope
      ? { organizationId: scope.organizationId, projectId: scope.projectId }
      : {}),
    source: "agent",
    status: workItem.status,
    priority: workItem.priority,
    dueDate: workItem.dueDate,
    assigneeId: workItem.assigneeId,
    tag: workItem.tag,
    parentTaskId: root ? workItemIdentityKey(root.identity) : undefined,
    sections: workItem.sections,
  }) as GraphWorkItem;

const projectedRelationshipMetadataValue = (
  relationship: ProjectedWorkItemRelationship,
  keys: readonly string[],
): string | null => {
  const metadata = relationship.metadata;
  if (typeof metadata !== "object" || metadata === null) return null;

  for (const key of keys) {
    const value = (metadata as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim()) return value;
  }

  return null;
};

const projectedEndpointMetadata = ({
  identity,
  projectedNodes,
  identityLabels,
  externalEntities,
}: {
  identity: WorkItemChangeSetIdentity;
  projectedNodes: readonly ProjectedWorkItem[];
  identityLabels: Readonly<Record<string, string>>;
  externalEntities: readonly WorkItemGraphExternalEntity[];
}): { name: string | null; type: string | null } => {
  const identityKey = workItemIdentityKey(identity);
  const projectedNode = projectedNodes.find(
    (node) => workItemIdentityKey(node.identity) === identityKey,
  );
  if (projectedNode) {
    return { name: projectedNode.name, type: projectedNode.type };
  }

  const externalEntity = externalEntities.find(
    (entity) => workItemIdentityKey(entity.identity) === identityKey,
  );
  if (externalEntity) {
    return { name: externalEntity.name, type: externalEntity.type };
  }

  return {
    // The API keys existing items as `existing:<id>`; accept bare ids too.
    name:
      identityLabels[draftIdentityKey(identity)] ??
      identityLabels[identityKey] ??
      null,
    type: null,
  };
};

const projectedRelationshipToSurfaceEdge = (
  relationship: ProjectedWorkItemRelationship,
  projectedNodes: readonly ProjectedWorkItem[],
  identityLabels: Readonly<Record<string, string>>,
  externalEntities: readonly WorkItemGraphExternalEntity[],
): AgentEdgeResponseDto => {
  const source = projectedEndpointMetadata({
    identity: relationship.source,
    projectedNodes,
    identityLabels,
    externalEntities,
  });
  const target = projectedEndpointMetadata({
    identity: relationship.target,
    projectedNodes,
    identityLabels,
    externalEntities,
  });
  const targetNodeName =
    projectedRelationshipMetadataValue(relationship, [
      "targetNodeName",
      "targetName",
    ]) ?? target.name;
  const targetNodeType =
    projectedRelationshipMetadataValue(relationship, [
      "targetNodeType",
      "targetWorkItemTypeKey",
      "targetType",
    ]) ?? target.type;

  return {
    id: relationshipIdentityKey(relationship.identity),
    type: relationship.edgeType,
    category: relationship.category,
    sourceNodeId: workItemIdentityKey(relationship.source),
    sourceEntityType: relationship.sourceEntityType,
    sourceNodeName: source.name,
    targetNodeId: workItemIdentityKey(relationship.target),
    targetEntityType: relationship.targetEntityType,
    targetNodeName,
    targetNodeType,
    direction: relationship.direction,
    predicate: relationship.predicate,
    actionLabel: relationship.actionLabel,
    transitionRole: relationship.transitionRole,
    messageOrder: relationship.messageOrder,
    reasoning: relationship.reasoning ?? "",
    metadata: relationship.metadata,
    createdAt: PROJECTED_EDGE_TIMESTAMP,
    updatedAt: PROJECTED_EDGE_TIMESTAMP,
  };
};

type ProjectableWorkItemGraph = Pick<
  WorkItemGraphProjectionData,
  | "projectedRoot"
  | "children"
  | "incidentRelationships"
  | "identityLabels"
  | "externalEntities"
  | "projectedReferenceTargets"
  | "referenceReviewControls"
>;

export const projectWorkItemGraphForWorkflowSurface = (
  projection: ProjectableWorkItemGraph,
  scope: WorkflowGraphScope,
  options?: { includeDeleted?: boolean },
): WorkflowGraphSurfaceData => projectWorkItemGraph(projection, scope, options);

const projectWorkItemGraph = (
  projection: ProjectableWorkItemGraph,
  scope: WorkflowGraphScope | null,
  options?: { includeDeleted?: boolean },
): WorkflowGraphSurfaceData => {
  const projectedNodes = [projection.projectedRoot, ...projection.children];
  const identityLabels = projection.identityLabels ?? {};
  const externalEntities = projection.externalEntities ?? [];

  return {
    workflow: projectedWorkItemToSurfaceWorkItem(
      projection.projectedRoot,
      projection.projectedRoot.type,
      undefined,
      scope,
    ) as WorkflowGraphSurfaceData["workflow"],
    steps: projection.children
      .filter((child) => options?.includeDeleted || !child.deleted)
      .map(
        (child) =>
          projectedWorkItemToSurfaceWorkItem(
            child,
            child.type,
            projection.projectedRoot,
            scope,
          ) as WorkflowGraphSurfaceData["steps"][number],
      ),
    edges: projection.incidentRelationships
      .filter(
        (relationship) => options?.includeDeleted || !relationship.deleted,
      )
      .map((relationship) =>
        projectedRelationshipToSurfaceEdge(
          relationship,
          projectedNodes,
          identityLabels,
          externalEntities,
        ),
      ),
    participation: null,
    projectedReferenceTargets: projection.projectedReferenceTargets,
    referenceReviewControls: projection.referenceReviewControls,
  };
};

const pointerEventPoint = (
  event: MouseEvent | TouchEvent,
): { x: number; y: number } => {
  if ("changedTouches" in event) {
    const touch = event.changedTouches[0];
    return { x: touch?.clientX ?? 0, y: touch?.clientY ?? 0 };
  }
  return { x: event.clientX, y: event.clientY };
};

const isFulfilledByEdge = (
  edge: AgentEdgeResponseDto,
): edge is AgentEdgeResponseDto & { type: typeof AgentEdgeType.FulfilledBy } =>
  edge.type === AgentEdgeType.FulfilledBy;

const dedupeEdges = (
  edgeLists: Array<AgentEdgeResponseDto[] | undefined>,
): AgentEdgeResponseDto[] => {
  const byId = new Map<string, AgentEdgeResponseDto>();

  edgeLists
    .flatMap((edges) => edges ?? [])
    .forEach((edge) => {
      byId.set(edge.id, edge);
    });

  return Array.from(byId.values());
};

export const hydrateWorkflowGraphEdges = (
  graphData: WorkflowGraphSurfaceData,
): WorkflowGraphSurfaceData => ({
  ...graphData,
  edges: dedupeEdges([
    graphData.edges,
    graphData.workflow.edges,
    ...graphData.steps.map((step) => step.edges),
  ]),
});

const getStepSummary = (step: GraphWorkItem, maxLength?: number): string =>
  formatWorkflowCompactDescription(
    getTaskContentFromSections(step.sections).description,
    maxLength,
  );

const getStepDescription = (step: GraphWorkItem): string =>
  formatWorkflowMentionDescription(
    getTaskContentFromSections(step.sections).description,
  );

const getFulfilledByTargetsByStepId = ({
  steps,
  edges,
}: Pick<WorkflowGraphSurfaceData, "steps" | "edges">): Map<
  string,
  WorkflowFulfillmentTargetData[]
> => {
  const stepIds = new Set(steps.map((step) => step.id));
  const targetsByStepId = new Map<string, WorkflowFulfillmentTargetData[]>();

  edges.filter(isFulfilledByEdge).forEach((edge) => {
    if (!stepIds.has(edge.sourceNodeId)) {
      return;
    }

    const existingTargets = targetsByStepId.get(edge.sourceNodeId) ?? [];
    if (existingTargets.some((target) => target.id === edge.targetNodeId)) {
      return;
    }

    const title = getEdgeNodeName(edge, "targetNodeName");
    if (!title) {
      return;
    }
    targetsByStepId.set(edge.sourceNodeId, [
      ...existingTargets,
      {
        id: edge.targetNodeId,
        title,
      },
    ]);
  });

  return targetsByStepId;
};

const getEdgeLabel = (edge: AgentEdgeResponseDto): string | undefined => {
  const actionLabel = edge.actionLabel?.trim();
  const predicate =
    edge.type === AgentEdgeType.Conditional
      ? edge.predicate?.trim()
      : undefined;
  const labels = [actionLabel, predicate].filter((label): label is string =>
    Boolean(label),
  );
  return labels.length > 0 ? labels.join(" · ") : undefined;
};

const getEdgeStyle = (edge: AgentEdgeResponseDto): Edge["style"] => {
  if (edge.type === AgentEdgeType.Loop) {
    return { strokeDasharray: "6 4", strokeWidth: 2 };
  }

  if (edge.type === AgentEdgeType.Conditional) {
    return { strokeDasharray: "1 6", strokeLinecap: "round", strokeWidth: 2 };
  }

  return { strokeWidth: 2 };
};

const getWorkflowGraphHighlightTextColor = (theme: Theme): string =>
  theme.palette.primary.main;

const CONDITIONAL_MARKER_BASE_DIRECTION: Record<
  Position,
  { x: number; y: number }
> = {
  [Position.Left]: { x: -1, y: 0 },
  [Position.Right]: { x: 1, y: 0 },
  [Position.Top]: { x: 0, y: -1 },
  [Position.Bottom]: { x: 0, y: 1 },
};

const getConditionalTargetMarkerPoints = ({
  targetPosition,
  targetX,
  targetY,
}: {
  targetPosition: Position;
  targetX: number;
  targetY: number;
}): string => {
  const direction = CONDITIONAL_MARKER_BASE_DIRECTION[targetPosition];
  const baseX =
    targetX + direction.x * WORKFLOW_GRAPH_CONDITIONAL_MARKER_LENGTH;
  const baseY =
    targetY + direction.y * WORKFLOW_GRAPH_CONDITIONAL_MARKER_LENGTH;
  const perpendicularX = -direction.y;
  const perpendicularY = direction.x;

  return [
    `${targetX},${targetY}`,
    `${baseX + perpendicularX * WORKFLOW_GRAPH_CONDITIONAL_MARKER_HALF_WIDTH},${
      baseY + perpendicularY * WORKFLOW_GRAPH_CONDITIONAL_MARKER_HALF_WIDTH
    }`,
    `${baseX - perpendicularX * WORKFLOW_GRAPH_CONDITIONAL_MARKER_HALF_WIDTH},${
      baseY - perpendicularY * WORKFLOW_GRAPH_CONDITIONAL_MARKER_HALF_WIDTH
    }`,
  ].join(" ");
};

interface WorkflowConditionalTargetMarkerProps {
  edgeId: string;
  isHighlighted: boolean;
  strokeColor: string;
  targetPosition: Position;
  targetX: number;
  targetY: number;
}

export const WorkflowConditionalTargetMarker: React.FC<
  WorkflowConditionalTargetMarkerProps
> = ({
  edgeId,
  isHighlighted,
  strokeColor,
  targetPosition,
  targetX,
  targetY,
}) => {
  const theme = useTheme();

  return (
    <polygon
      data-testid="workflow-conditional-target-marker"
      data-edge-id={edgeId}
      data-edge-highlighted={String(isHighlighted)}
      points={getConditionalTargetMarkerPoints({
        targetPosition,
        targetX,
        targetY,
      })}
      fill={strokeColor}
      stroke={theme.palette.background.paper}
      strokeWidth={WORKFLOW_GRAPH_CONDITIONAL_MARKER_OUTLINE_WIDTH}
      strokeLinejoin="round"
      pointerEvents="none"
    />
  );
};

export const WorkflowEdgeLabel: React.FC<WorkflowEdgeLabelProps> = ({
  edgeId,
  label,
  labelX,
  labelY,
  sizeConfig,
  sizeMode = DEFAULT_WORKFLOW_GRAPH_SIZE_MODE,
  isHighlighted = false,
  isTooltipOpen,
  diffStatus,
  presentationState = DEFAULT_WORKFLOW_GRAPH_PRESENTATION_STATE,
  onChip = false,
  onMouseEnter,
  onMouseLeave,
}) => {
  const theme = useTheme();
  const resolvedSizeConfig =
    sizeConfig ?? WORKFLOW_GRAPH_SIZE_CONFIGS[sizeMode];
  const tooltipFontSize = sizeMode === "small" ? "0.8125rem" : "0.875rem";
  const highlightTextColor = getWorkflowGraphHighlightTextColor(theme);
  const diffColor =
    diffStatus === "deleted"
      ? theme.palette.error.main
      : isWorkflowGraphDiffPresentation(diffStatus, presentationState)
        ? theme.palette.success.main
        : undefined;

  return (
    <Tooltip
      arrow
      // The full label is read-only. Let the pointer keep hitting the edge
      // underneath it so opening the tooltip cannot end its own hover.
      disableInteractive
      open={isTooltipOpen}
      placement="top"
      slotProps={{
        tooltip: {
          sx: {
            maxWidth: resolvedSizeConfig.tooltipMaxWidth,
            p: 1.25,
          },
        },
      }}
      title={
        <Typography
          data-testid="workflow-inline-edge-label-tooltip"
          variant="body2"
          sx={{ fontSize: tooltipFontSize, lineHeight: 1.45 }}
        >
          {label}
        </Typography>
      }
    >
      <Box
        className="nodrag nopan"
        data-testid="workflow-inline-edge-label"
        data-workflow-hover-edge-id={edgeId}
        data-workflow-graph-size={sizeMode}
        data-workflow-edge-highlighted={String(isHighlighted)}
        data-workflow-edge-diff={diffStatus ?? "unchanged"}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        sx={{
          position: "absolute",
          transform: `translate(-50%, 0) translate(${labelX}px, ${
            labelY + resolvedSizeConfig.edgeLabelYOffset
          }px)`,
          pointerEvents: "all",
          width: resolvedSizeConfig.edgeLabelWidth,
          zIndex: isHighlighted ? 1 : 0,
          bgcolor: diffColor
            ? alpha(diffColor, theme.palette.mode === "dark" ? 0.22 : 0.1)
            : isHighlighted || onChip
              ? "background.paper"
              : "transparent",
          border: diffColor ? `1px solid ${diffColor}` : undefined,
          borderRadius: 0.5,
          boxShadow: isHighlighted ? 2 : 0,
        }}
      >
        <Typography
          variant="caption"
          sx={{
            color: diffColor
              ? diffColor
              : isHighlighted
                ? highlightTextColor
                : "text.secondary",
            display: "-webkit-box",
            fontWeight: isHighlighted ? 700 : 600,
            lineHeight: 1.2,
            overflow: "hidden",
            overflowWrap: "anywhere",
            textAlign: "center",
            WebkitBoxOrient: "vertical",
            WebkitLineClamp: WORKFLOW_GRAPH_EDGE_LABEL_MAX_LINES,
            whiteSpace: "normal",
          }}
        >
          {label}
        </Typography>
      </Box>
    </Tooltip>
  );
};

const WorkflowFlowEdge = memo(
  ({
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    markerEnd,
    style,
    data,
  }: EdgeProps<Edge<WorkflowFlowEdgeData, typeof WORKFLOW_FLOW_EDGE_TYPE>>) => {
    const theme = useTheme();
    const pathOptions = {
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
    };
    const [smoothPath, pathLabelX, pathLabelY] = getSmoothStepPath({
      ...pathOptions,
      ...(data?.isArchitecture ? { borderRadius: 0 } : {}),
    });
    const edgePath =
      data?.route.kind === "return"
        ? getReturnEdgePath({
            sourceX,
            sourceY,
            targetX,
            targetY,
            gutterY: data.route.gutterY,
          })
        : data?.route.kind === "local-return"
          ? getLocalReturnEdgePath({
              sourceX,
              sourceY,
              targetX,
              targetY,
              gutterX: data.route.gutterX,
            })
          : data?.route.kind === "cross-band"
            ? getCrossBandEdgePath({
                sourceX,
                sourceY,
                targetX,
                targetY,
                gutterX: data.route.gutterX,
                gutterY: data.route.gutterY,
              })
            : smoothPath;
    const [labelX, labelY] = getWorkflowEdgeLabelPosition({
      route: data?.route,
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      pathLabelX,
      pathLabelY,
      sizeConfig: data?.sizeConfig,
    });
    const label = data?.label?.trim();
    const isEdgeHighlighted = data?.isHighlighted === true;
    const diffColor =
      data?.diffStatus === "deleted"
        ? theme.palette.error.main
        : isWorkflowGraphDiffPresentation(
              data?.diffStatus,
              data?.presentationState ??
                DEFAULT_WORKFLOW_GRAPH_PRESENTATION_STATE,
            )
          ? theme.palette.success.main
          : undefined;
    const isAddedPresentation = isWorkflowGraphAddedPresentation({
      isCreated: data?.isCreated === true,
      diffStatus: data?.diffStatus,
      presentationState:
        data?.presentationState ?? DEFAULT_WORKFLOW_GRAPH_PRESENTATION_STATE,
    });
    const edgeStyle = isEdgeHighlighted
      ? {
          ...style,
          opacity: 1,
          stroke:
            diffColor ??
            (isAddedPresentation
              ? theme.palette.success.main
              : theme.palette.primary.main),
          strokeWidth: 3,
        }
      : diffColor
        ? { ...style, stroke: diffColor, opacity: 1 }
        : isAddedPresentation
          ? { ...style, stroke: theme.palette.success.main, opacity: 1 }
          : style;
    const edgeStrokeColor =
      typeof edgeStyle?.stroke === "string"
        ? edgeStyle.stroke
        : theme.palette.text.secondary;
    const isConditional = data?.edgeType === AgentEdgeType.Conditional;

    return (
      <g data-workflow-hover-edge-id={id}>
        <BaseEdge
          id={id}
          path={edgePath}
          markerEnd={isConditional ? undefined : markerEnd}
          style={edgeStyle}
        />
        {isConditional && (
          <WorkflowConditionalTargetMarker
            edgeId={id}
            isHighlighted={isEdgeHighlighted}
            strokeColor={edgeStrokeColor}
            targetPosition={targetPosition}
            targetX={targetX}
            targetY={targetY}
          />
        )}
        <path
          className="react-flow__edge-interaction"
          data-testid="workflow-inline-edge-hit-area"
          data-edge-id={id}
          data-edge-highlighted={String(isEdgeHighlighted)}
          data-edge-created={String(data?.isCreated === true)}
          data-edge-diff={data?.diffStatus ?? "unchanged"}
          d={edgePath}
          fill="none"
          stroke="transparent"
          strokeWidth={24}
          onMouseEnter={() => {
            data?.onHoverStart?.();
          }}
          onMouseLeave={() => {
            data?.onHoverEnd?.();
          }}
        />
        {label && (
          <EdgeLabelRenderer>
            <WorkflowEdgeLabel
              edgeId={id}
              label={label}
              labelX={labelX}
              labelY={labelY}
              sizeConfig={data?.sizeConfig}
              sizeMode={data?.sizeMode}
              isHighlighted={isEdgeHighlighted}
              isTooltipOpen={data?.isTooltipOpen === true}
              diffStatus={data?.diffStatus}
              presentationState={data?.presentationState}
              onChip={data?.isArchitecture === true}
              onMouseEnter={() => {
                data?.onHoverStart?.();
              }}
              onMouseLeave={() => {
                data?.onHoverEnd?.();
              }}
            />
          </EdgeLabelRenderer>
        )}
      </g>
    );
  },
);

WorkflowFlowEdge.displayName = "WorkflowFlowEdge";

const getReturnEdgePath = ({
  sourceX,
  sourceY,
  targetX,
  targetY,
  gutterY,
}: {
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  gutterY: number;
}): string =>
  `M ${sourceX},${sourceY} L ${sourceX},${gutterY} L ${targetX},${gutterY} L ${targetX},${targetY}`;

const getLocalReturnEdgePath = ({
  sourceX,
  sourceY,
  targetX,
  targetY,
  gutterX,
}: {
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  gutterX: number;
}): string =>
  `M ${sourceX},${sourceY} L ${gutterX},${sourceY} L ${gutterX},${targetY} L ${targetX},${targetY}`;

const getCrossBandEdgePath = ({
  sourceX,
  sourceY,
  targetX,
  targetY,
  gutterX,
  gutterY,
}: {
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  gutterX: number;
  gutterY: number;
}): string =>
  `M ${sourceX},${sourceY} L ${gutterX},${sourceY} L ${gutterX},${gutterY} L ${targetX},${gutterY} L ${targetX},${targetY}`;

export const getWorkflowEdgeLabelPosition = ({
  route,
  sourceX,
  sourceY,
  sourcePosition,
  targetX,
  targetY,
  pathLabelX,
  pathLabelY,
  sizeConfig,
}: {
  route: WorkflowFlowEdgeRoute | undefined;
  sourceX: number;
  sourceY: number;
  sourcePosition: Position;
  targetX: number;
  targetY: number;
  pathLabelX: number;
  pathLabelY: number;
  sizeConfig?: WorkflowGraphSizeConfig;
}): [number, number] => {
  if (route?.labelAnchor === "between-nodes") {
    return getForwardBranchEdgeLabelPosition({
      route,
      sourceX,
      sourceY,
      targetX,
      targetY,
      sizeConfig,
    });
  }

  if (route?.labelAnchor === "edge") {
    return getForwardEdgeLabelPosition({
      sourceX,
      sourceY,
      sourcePosition,
      sizeConfig,
    });
  }

  if (route?.labelAnchor === "gutter-lane" && route.kind === "return") {
    return [(sourceX + targetX) / 2, route.gutterY];
  }

  if (route?.labelAnchor === "side-lane" && route.kind === "local-return") {
    return [route.gutterX, (sourceY + targetY) / 2];
  }

  if (route?.labelAnchor === "outer-gutter" && route.kind === "cross-band") {
    return [(route.gutterX + targetX) / 2, route.gutterY];
  }

  return [pathLabelX, pathLabelY];
};

const getForwardBranchEdgeLabelPosition = ({
  route,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sizeConfig = WORKFLOW_GRAPH_SIZE_CONFIGS[DEFAULT_WORKFLOW_GRAPH_SIZE_MODE],
}: {
  route: Extract<WorkflowFlowEdgeRoute, { kind: "forward-branch" }>;
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  sizeConfig?: WorkflowGraphSizeConfig;
}): [number, number] => {
  const horizontalSpan = Math.abs(targetX - sourceX);
  const minimumBetweenNodeSpan =
    sizeConfig.nodeSize + sizeConfig.edgeLabelWidth;
  const centeredLane = route.lane - (route.siblingCount - 1) / 2;
  const laneOffset = centeredLane * Math.min(28, sizeConfig.nodeSize * 0.18);
  if (horizontalSpan < minimumBetweenNodeSpan) {
    const direction = targetX >= sourceX ? 1 : -1;
    return [
      targetX - direction * (sizeConfig.edgeLabelWidth / 2 + 12),
      targetY + laneOffset * 0.2,
    ];
  }

  const sourceToTargetProgress = 0.4;
  return [
    sourceX + (targetX - sourceX) * sourceToTargetProgress,
    sourceY + (targetY - sourceY) * sourceToTargetProgress + laneOffset,
  ];
};

const getForwardEdgeLabelPosition = ({
  sourceX,
  sourceY,
  sourcePosition,
  sizeConfig = WORKFLOW_GRAPH_SIZE_CONFIGS[DEFAULT_WORKFLOW_GRAPH_SIZE_MODE],
}: {
  sourceX: number;
  sourceY: number;
  sourcePosition: Position;
  sizeConfig?: WorkflowGraphSizeConfig;
}): [number, number] => {
  const horizontalOffset = sizeConfig.edgeLabelWidth / 2 + 8;

  switch (sourcePosition) {
    case Position.Left:
      return [sourceX - horizontalOffset, sourceY];
    case Position.Right:
      return [sourceX + horizontalOffset, sourceY];
    case Position.Top:
      return [sourceX, sourceY - horizontalOffset];
    case Position.Bottom:
      return [sourceX, sourceY + horizontalOffset];
  }
};

const getSourceHandle = (edge: AgentEdgeResponseDto): string => {
  if (edge.type === AgentEdgeType.Loop) {
    return "loop";
  }

  return edge.direction === AgentEdgeDirection.Backward ? "left" : "right";
};

const getTargetHandle = (edge: AgentEdgeResponseDto): string => {
  if (edge.type === AgentEdgeType.Loop) {
    return "loop";
  }

  return edge.direction === AgentEdgeDirection.Backward ? "right" : "left";
};

const createEmptyHandleState = (): WorkflowStepHandleState => ({
  hasLeftSourceHandle: false,
  hasLeftTargetHandle: false,
  hasRightSourceHandle: false,
  hasRightTargetHandle: false,
  forwardSourceHandleIds: [],
  hasLoopSourceHandle: false,
  hasLoopTargetHandle: false,
  hasCrossBandTargetHandle: false,
  returnSourceHandleIds: [],
  returnTargetHandleIds: [],
});

const isReturnEdge = (
  edge: AgentEdgeResponseDto,
  depthByStepId: Map<string, number>,
): boolean =>
  edge.type === AgentEdgeType.Loop ||
  (depthByStepId.get(edge.sourceNodeId) ?? 0) >
    (depthByStepId.get(edge.targetNodeId) ?? 0);

const markSourceHandle = (
  handleState: WorkflowStepHandleState,
  edge: AgentEdgeResponseDto,
): void => {
  if (edge.type === AgentEdgeType.Loop) {
    handleState.hasLoopSourceHandle = true;
    return;
  }

  if (edge.direction === AgentEdgeDirection.Backward) {
    handleState.hasLeftSourceHandle = true;
    return;
  }

  handleState.hasRightSourceHandle = true;
};

const markTargetHandle = (
  handleState: WorkflowStepHandleState,
  edge: AgentEdgeResponseDto,
): void => {
  if (edge.type === AgentEdgeType.Loop) {
    handleState.hasLoopTargetHandle = true;
    return;
  }

  if (edge.direction === AgentEdgeDirection.Backward) {
    handleState.hasRightTargetHandle = true;
    return;
  }

  handleState.hasLeftTargetHandle = true;
};

const getRequiredHandlesByStepId = (
  steps: WorkflowGraphSurfaceData["steps"],
  flowEdges: AgentEdgeResponseDto[],
): Map<string, WorkflowStepHandleState> => {
  const handlesByStepId = new Map(
    steps.map((step) => [step.id, createEmptyHandleState()]),
  );

  flowEdges.forEach((edge) => {
    const sourceHandles = handlesByStepId.get(edge.sourceNodeId);
    const targetHandles = handlesByStepId.get(edge.targetNodeId);
    if (!sourceHandles || !targetHandles) {
      return;
    }

    markSourceHandle(sourceHandles, edge);
    markTargetHandle(targetHandles, edge);
  });

  return handlesByStepId;
};

interface WorkflowForwardSourceHandleAssignment {
  handleIdByEdgeId: Map<string, string>;
  siblingCountByEdgeId: Map<string, number>;
  handleIdsByStepId: Map<string, string[]>;
}

interface WorkflowReturnHandleAssignment {
  laneByEdgeId: Map<string, number>;
  sourceHandleIdByEdgeId: Map<string, string>;
  targetHandleIdByEdgeId: Map<string, string>;
  laneCount: number;
}

interface WorkflowCrossBandRouteAssignment {
  gutterXByEdgeId: Map<string, number>;
  gutterYByEdgeId: Map<string, number>;
  laneByEdgeId: Map<string, number>;
  targetStepIds: Set<string>;
}

type WorkflowLocalReturnRoute = Extract<
  WorkflowFlowEdgeRoute,
  { kind: "local-return" }
>;

interface WorkflowLocalReturnRouteAssignment {
  routeByEdgeId: Map<string, WorkflowLocalReturnRoute>;
}

interface WorkflowGraphPosition {
  x: number;
  y: number;
}

interface WorkflowGraphRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface WorkflowGraphSegment {
  start: WorkflowGraphPosition;
  end: WorkflowGraphPosition;
}

interface WorkflowLocalReturnCandidate {
  route: WorkflowLocalReturnRoute;
  segments: WorkflowGraphSegment[];
  labelRect?: WorkflowGraphRect;
  length: number;
}

const getCrossBandGutterWidth = (sizeConfig: WorkflowGraphSizeConfig): number =>
  Math.max(
    sizeConfig.nodeSize * WORKFLOW_GRAPH_RETURN_EDGE_GUTTER_RATIO,
    sizeConfig.edgeLabelWidth + WORKFLOW_GRAPH_CROSS_BAND_LANE_GAP * 6,
  );

const getReturnEdges = (
  flowEdges: AgentEdgeResponseDto[],
  depthByStepId: Map<string, number>,
  stepById: Map<string, WorkflowGraphSurfaceData["steps"][number]>,
): AgentEdgeResponseDto[] =>
  flowEdges
    .filter(
      (edge) =>
        edge.type !== AgentEdgeType.Loop && isReturnEdge(edge, depthByStepId),
    )
    .sort(compareLayoutEdges(stepById));

const getExpandedNodeRect = (
  position: WorkflowGraphPosition,
  nodeSize: number,
  clearance: number,
): WorkflowGraphRect => ({
  left: position.x - clearance,
  right: position.x + nodeSize + clearance,
  top: position.y - clearance,
  bottom: position.y + nodeSize + clearance,
});

const segmentIntersectsRect = (
  segment: WorkflowGraphSegment,
  rect: WorkflowGraphRect,
): boolean => {
  if (segment.start.x === segment.end.x) {
    const minY = Math.min(segment.start.y, segment.end.y);
    const maxY = Math.max(segment.start.y, segment.end.y);
    return (
      segment.start.x >= rect.left &&
      segment.start.x <= rect.right &&
      maxY >= rect.top &&
      minY <= rect.bottom
    );
  }

  const minX = Math.min(segment.start.x, segment.end.x);
  const maxX = Math.max(segment.start.x, segment.end.x);
  return (
    segment.start.y >= rect.top &&
    segment.start.y <= rect.bottom &&
    maxX >= rect.left &&
    minX <= rect.right
  );
};

const rectsIntersect = (
  left: WorkflowGraphRect,
  right: WorkflowGraphRect,
): boolean =>
  left.left <= right.right &&
  left.right >= right.left &&
  left.top <= right.bottom &&
  left.bottom >= right.top;

const candidateIntersectsNode = (
  candidate: WorkflowLocalReturnCandidate,
  rect: WorkflowGraphRect,
): boolean =>
  candidate.segments.some((segment) => segmentIntersectsRect(segment, rect)) ||
  (candidate.labelRect !== undefined &&
    rectsIntersect(candidate.labelRect, rect));

const getLocalReturnCandidate = ({
  edge,
  lane,
  side,
  sizeConfig,
  sourcePosition,
  targetPosition,
}: {
  edge: AgentEdgeResponseDto;
  lane: number;
  side: WorkflowLocalReturnRoute["side"];
  sizeConfig: WorkflowGraphSizeConfig;
  sourcePosition: WorkflowGraphPosition;
  targetPosition: WorkflowGraphPosition;
}): WorkflowLocalReturnCandidate | null => {
  const sourceY = sourcePosition.y + sizeConfig.nodeSize / 2;
  const targetY = targetPosition.y + sizeConfig.nodeSize / 2;
  const verticalDistance = Math.abs(sourceY - targetY);
  if (
    verticalDistance <
    sizeConfig.nodeSize + WORKFLOW_GRAPH_LOCAL_RETURN_CLEARANCE
  ) {
    return null;
  }

  const label = getEdgeLabel(edge);
  const labelHalfWidth = label ? sizeConfig.edgeLabelWidth / 2 : 0;
  const laneOffset = lane * WORKFLOW_GRAPH_CROSS_BAND_LANE_GAP;
  const gutterOffset =
    WORKFLOW_GRAPH_LOCAL_RETURN_CLEARANCE + labelHalfWidth + laneOffset;
  const sourceX =
    side === "left" ? sourcePosition.x : sourcePosition.x + sizeConfig.nodeSize;
  const targetX =
    side === "left" ? targetPosition.x : targetPosition.x + sizeConfig.nodeSize;
  const gutterX =
    side === "left"
      ? Math.min(sourceX, targetX) - gutterOffset
      : Math.max(sourceX, targetX) + gutterOffset;
  if (side === "left" && gutterX - labelHalfWidth < 0) {
    return null;
  }

  const labelY = (sourceY + targetY) / 2;
  const route: WorkflowLocalReturnRoute = {
    kind: "local-return",
    side,
    lane,
    gutterX,
    labelAnchor: "side-lane",
  };
  return {
    route,
    segments: [
      { start: { x: sourceX, y: sourceY }, end: { x: gutterX, y: sourceY } },
      { start: { x: gutterX, y: sourceY }, end: { x: gutterX, y: targetY } },
      { start: { x: gutterX, y: targetY }, end: { x: targetX, y: targetY } },
    ],
    labelRect: label
      ? {
          left: gutterX - labelHalfWidth,
          right: gutterX + labelHalfWidth,
          top: labelY + sizeConfig.edgeLabelYOffset,
          bottom:
            labelY + sizeConfig.edgeLabelYOffset + DIAGRAM_EDGE_LABEL_HEIGHT,
        }
      : undefined,
    length:
      Math.abs(sourceX - gutterX) +
      verticalDistance +
      Math.abs(targetX - gutterX),
  };
};

const getLocalReturnObstacleRects = (
  positionByStepId: Map<string, WorkflowGraphPosition>,
  edge: AgentEdgeResponseDto,
  sizeConfig: WorkflowGraphSizeConfig,
): WorkflowGraphRect[] =>
  Array.from(positionByStepId.entries())
    .filter(
      ([stepId]) =>
        stepId !== edge.sourceNodeId && stepId !== edge.targetNodeId,
    )
    .map(([, position]) =>
      getExpandedNodeRect(
        position,
        sizeConfig.nodeSize,
        Math.max(6, sizeConfig.padding / 4),
      ),
    );

const getClearLocalReturnCandidates = ({
  edge,
  nextLaneBySide,
  obstacleRects,
  sizeConfig,
  sourcePosition,
  targetPosition,
}: {
  edge: AgentEdgeResponseDto;
  nextLaneBySide: Record<WorkflowLocalReturnRoute["side"], number>;
  obstacleRects: WorkflowGraphRect[];
  sizeConfig: WorkflowGraphSizeConfig;
  sourcePosition: WorkflowGraphPosition;
  targetPosition: WorkflowGraphPosition;
}): WorkflowLocalReturnCandidate[] =>
  (["left", "right"] as const)
    .map((side) =>
      getLocalReturnCandidate({
        edge,
        lane: nextLaneBySide[side],
        side,
        sizeConfig,
        sourcePosition,
        targetPosition,
      }),
    )
    .filter(
      (candidate): candidate is WorkflowLocalReturnCandidate =>
        candidate !== null &&
        obstacleRects.every(
          (rect) => !candidateIntersectsNode(candidate, rect),
        ),
    )
    .sort(
      (left, right) =>
        left.length - right.length ||
        left.route.side.localeCompare(right.route.side),
    );

const getLocalReturnRouteAssignments = ({
  positionByStepId,
  returnEdges,
  sizeConfig,
}: {
  positionByStepId: Map<string, WorkflowGraphPosition>;
  returnEdges: AgentEdgeResponseDto[];
  sizeConfig: WorkflowGraphSizeConfig;
}): WorkflowLocalReturnRouteAssignment => {
  const routeByEdgeId = new Map<string, WorkflowLocalReturnRoute>();
  const nextLaneBySide: Record<WorkflowLocalReturnRoute["side"], number> = {
    left: 0,
    right: 0,
  };

  returnEdges.forEach((edge) => {
    const sourcePosition = positionByStepId.get(edge.sourceNodeId);
    const targetPosition = positionByStepId.get(edge.targetNodeId);
    if (!sourcePosition || !targetPosition) {
      return;
    }

    const obstacleRects = getLocalReturnObstacleRects(
      positionByStepId,
      edge,
      sizeConfig,
    );
    const candidates = getClearLocalReturnCandidates({
      edge,
      nextLaneBySide,
      obstacleRects,
      sizeConfig,
      sourcePosition,
      targetPosition,
    });
    const selectedCandidate = candidates[0];
    if (!selectedCandidate) {
      return;
    }

    routeByEdgeId.set(edge.id, selectedCandidate.route);
    nextLaneBySide[selectedCandidate.route.side] += 1;
  });

  return { routeByEdgeId };
};

const getReturnHandleAssignments = (
  flowEdges: AgentEdgeResponseDto[],
  depthByStepId: Map<string, number>,
  stepById: Map<string, WorkflowGraphSurfaceData["steps"][number]>,
  localReturnRouteAssignments: WorkflowLocalReturnRouteAssignment,
): WorkflowReturnHandleAssignment => {
  const returnEdges = getReturnEdges(flowEdges, depthByStepId, stepById).filter(
    (edge) => !localReturnRouteAssignments.routeByEdgeId.has(edge.id),
  );
  const laneByEdgeId = new Map<string, number>();
  const sourceHandleIdByEdgeId = new Map<string, string>();
  const targetHandleIdByEdgeId = new Map<string, string>();

  returnEdges.forEach((edge, lane) => {
    laneByEdgeId.set(edge.id, lane);
    sourceHandleIdByEdgeId.set(edge.id, `return-source-${lane}`);
    targetHandleIdByEdgeId.set(edge.id, `return-target-${lane}`);
  });

  return {
    laneByEdgeId,
    sourceHandleIdByEdgeId,
    targetHandleIdByEdgeId,
    laneCount: returnEdges.length,
  };
};

const applyReturnHandleAssignments = (
  handlesByStepId: Map<string, WorkflowStepHandleState>,
  flowEdges: AgentEdgeResponseDto[],
  assignments: WorkflowReturnHandleAssignment,
): void => {
  flowEdges
    .filter((edge) => assignments.laneByEdgeId.has(edge.id))
    .sort(
      (left, right) =>
        (assignments.laneByEdgeId.get(left.id) ?? 0) -
        (assignments.laneByEdgeId.get(right.id) ?? 0),
    )
    .forEach((edge) => {
      const sourceHandleId = assignments.sourceHandleIdByEdgeId.get(edge.id);
      const targetHandleId = assignments.targetHandleIdByEdgeId.get(edge.id);
      if (!sourceHandleId || !targetHandleId) {
        return;
      }
      const sourceHandles = handlesByStepId.get(edge.sourceNodeId);
      const targetHandles = handlesByStepId.get(edge.targetNodeId);
      if (sourceHandles)
        sourceHandles.returnSourceHandleIds.push(sourceHandleId);
      if (targetHandles)
        targetHandles.returnTargetHandleIds.push(targetHandleId);
    });
};

const applyLocalReturnHandleAssignments = (
  handlesByStepId: Map<string, WorkflowStepHandleState>,
  returnEdges: AgentEdgeResponseDto[],
  assignments: WorkflowLocalReturnRouteAssignment,
): void => {
  returnEdges.forEach((edge) => {
    const route = assignments.routeByEdgeId.get(edge.id);
    if (!route) {
      return;
    }

    const sourceHandles = handlesByStepId.get(edge.sourceNodeId);
    const targetHandles = handlesByStepId.get(edge.targetNodeId);
    if (route.side === "left") {
      if (sourceHandles) {
        sourceHandles.hasLeftSourceHandle = true;
      }
      if (targetHandles) {
        targetHandles.hasLeftTargetHandle = true;
      }
      return;
    }

    if (sourceHandles) {
      sourceHandles.hasRightSourceHandle = true;
    }
    if (targetHandles) {
      targetHandles.hasRightTargetHandle = true;
    }
  });
};

const isForwardNonReturnEdge = (
  edge: AgentEdgeResponseDto,
  depthByStepId: Map<string, number>,
): edge is WorkflowLayoutEdge =>
  (edge.type === AgentEdgeType.Standard ||
    edge.type === AgentEdgeType.Conditional) &&
  edge.direction === AgentEdgeDirection.Forward &&
  !isReturnEdge(edge, depthByStepId);

const getForwardSourceHandleAssignments = (
  flowEdges: AgentEdgeResponseDto[],
  depthByStepId: Map<string, number>,
  stepById: Map<string, WorkflowGraphSurfaceData["steps"][number]>,
): WorkflowForwardSourceHandleAssignment => {
  const handleIdByEdgeId = new Map<string, string>();
  const siblingCountByEdgeId = new Map<string, number>();
  const handleIdsByStepId = new Map<string, string[]>();
  const forwardEdgesBySourceId = new Map<string, WorkflowLayoutEdge[]>();

  flowEdges.forEach((edge) => {
    if (!isForwardNonReturnEdge(edge, depthByStepId)) {
      return;
    }

    forwardEdgesBySourceId.set(edge.sourceNodeId, [
      ...(forwardEdgesBySourceId.get(edge.sourceNodeId) ?? []),
      edge,
    ]);
  });

  forwardEdgesBySourceId.forEach((edges, sourceNodeId) => {
    edges.forEach((edge) => {
      siblingCountByEdgeId.set(edge.id, edges.length);
    });

    if (edges.length < 2) {
      return;
    }

    const handleIds = [...edges]
      .sort(compareLayoutEdges(stepById))
      .map((edge, index) => {
        const handleId = `forward-${index}`;
        handleIdByEdgeId.set(edge.id, handleId);
        return handleId;
      });
    handleIdsByStepId.set(sourceNodeId, handleIds);
  });

  return { handleIdByEdgeId, siblingCountByEdgeId, handleIdsByStepId };
};

const getCrossBandRouteAssignments = ({
  bandByStepId,
  layoutEdges,
  routingYBeforeBand,
  returnEdgeIds,
  sizeConfig,
  stepById,
  positionByStepId,
}: {
  bandByStepId: Map<string, number> | undefined;
  layoutEdges: WorkflowLayoutEdge[];
  routingYBeforeBand: Map<number, number> | undefined;
  returnEdgeIds: Set<string>;
  sizeConfig: WorkflowGraphSizeConfig;
  stepById: Map<string, WorkflowGraphSurfaceData["steps"][number]>;
  positionByStepId: Map<string, WorkflowGraphPosition>;
}): WorkflowCrossBandRouteAssignment => {
  const gutterXByEdgeId = new Map<string, number>();
  const gutterYByEdgeId = new Map<string, number>();
  const laneByEdgeId = new Map<string, number>();
  const targetStepIds = new Set<string>();
  if (!bandByStepId || !routingYBeforeBand) {
    return { gutterXByEdgeId, gutterYByEdgeId, laneByEdgeId, targetStepIds };
  }

  const edgesByBandTransition = new Map<string, WorkflowLayoutEdge[]>();
  layoutEdges.forEach((edge) => {
    const sourceBand = bandByStepId.get(edge.sourceNodeId);
    const targetBand = bandByStepId.get(edge.targetNodeId);
    const sourcePosition = positionByStepId.get(edge.sourceNodeId);
    const targetPosition = positionByStepId.get(edge.targetNodeId);
    if (
      !sourcePosition ||
      !targetPosition ||
      targetPosition.y < sourcePosition.y + sizeConfig.nodeSize ||
      targetPosition.x >= sourcePosition.x + sizeConfig.nodeSize ||
      sourceBand === undefined ||
      targetBand === undefined ||
      sourceBand === targetBand ||
      returnEdgeIds.has(edge.id)
    ) {
      return;
    }
    const transitionKey = String(targetBand);
    edgesByBandTransition.set(transitionKey, [
      ...(edgesByBandTransition.get(transitionKey) ?? []),
      edge,
    ]);
  });

  edgesByBandTransition.forEach((transitionEdges) => {
    const spannedBands = new Set(
      transitionEdges.flatMap((edge) => [
        bandByStepId.get(edge.sourceNodeId),
        bandByStepId.get(edge.targetNodeId),
      ]),
    );
    const contentRight = Math.max(
      ...Array.from(positionByStepId.entries()).flatMap(([stepId, position]) =>
        spannedBands.has(bandByStepId.get(stepId))
          ? [position.x + sizeConfig.nodeSize]
          : [],
      ),
    );
    const gutterCenterX =
      contentRight + getCrossBandGutterWidth(sizeConfig) / 2;
    transitionEdges.sort(compareLayoutEdges(stepById)).forEach((edge, lane) => {
      const centeredLane = lane - (transitionEdges.length - 1) / 2;
      laneByEdgeId.set(edge.id, lane);
      targetStepIds.add(edge.targetNodeId);
      gutterXByEdgeId.set(
        edge.id,
        gutterCenterX + centeredLane * WORKFLOW_GRAPH_CROSS_BAND_LANE_GAP,
      );
      const targetBand = bandByStepId.get(edge.targetNodeId);
      const gutterY =
        targetBand === undefined
          ? undefined
          : routingYBeforeBand.get(targetBand);
      if (gutterY !== undefined) {
        gutterYByEdgeId.set(
          edge.id,
          gutterY + centeredLane * WORKFLOW_GRAPH_CROSS_BAND_LANE_GAP,
        );
      }
    });
  });

  return { gutterXByEdgeId, gutterYByEdgeId, laneByEdgeId, targetStepIds };
};

const applyCrossBandTargetHandles = (
  handlesByStepId: Map<string, WorkflowStepHandleState>,
  assignments: WorkflowCrossBandRouteAssignment,
): void => {
  assignments.targetStepIds.forEach((stepId) => {
    const handleState = handlesByStepId.get(stepId);
    if (handleState) {
      handleState.hasCrossBandTargetHandle = true;
    }
  });
};

const applyForwardSourceHandleAssignments = (
  handlesByStepId: Map<string, WorkflowStepHandleState>,
  assignments: WorkflowForwardSourceHandleAssignment,
): void => {
  assignments.handleIdsByStepId.forEach((handleIds, stepId) => {
    const handleState = handlesByStepId.get(stepId);
    if (handleState) {
      handleState.forwardSourceHandleIds = handleIds;
    }
  });
};

const getWorkflowEdgeRoute = ({
  crossBandRouteAssignments,
  edge,
  forwardSourceHandleAssignments,
  localReturnRouteAssignments,
  returnHandleAssignments,
  returnGutterStartY,
  returnLaneSpacing,
}: {
  crossBandRouteAssignments: WorkflowCrossBandRouteAssignment;
  edge: AgentEdgeResponseDto;
  forwardSourceHandleAssignments: WorkflowForwardSourceHandleAssignment;
  localReturnRouteAssignments: WorkflowLocalReturnRouteAssignment;
  returnHandleAssignments: WorkflowReturnHandleAssignment;
  returnGutterStartY: number;
  returnLaneSpacing: number;
}): WorkflowFlowEdgeRoute => {
  if (edge.type === AgentEdgeType.Loop) {
    return { kind: "loop", lane: null, labelAnchor: "edge" };
  }

  const localReturnRoute = localReturnRouteAssignments.routeByEdgeId.get(
    edge.id,
  );
  if (localReturnRoute) {
    return localReturnRoute;
  }

  const returnLane = returnHandleAssignments.laneByEdgeId.get(edge.id);
  if (returnLane !== undefined) {
    return {
      kind: "return",
      lane: returnLane,
      gutterY: returnGutterStartY + (returnLane + 0.5) * returnLaneSpacing,
      labelAnchor: "gutter-lane",
    };
  }

  const crossBandLane = crossBandRouteAssignments.laneByEdgeId.get(edge.id);
  const crossBandGutterX = crossBandRouteAssignments.gutterXByEdgeId.get(
    edge.id,
  );
  const crossBandGutterY = crossBandRouteAssignments.gutterYByEdgeId.get(
    edge.id,
  );
  if (
    crossBandLane !== undefined &&
    crossBandGutterX !== undefined &&
    crossBandGutterY !== undefined
  ) {
    return {
      kind: "cross-band",
      lane: crossBandLane,
      gutterX: crossBandGutterX,
      gutterY: crossBandGutterY,
      labelAnchor: "outer-gutter",
    };
  }

  const forwardHandleId = forwardSourceHandleAssignments.handleIdByEdgeId.get(
    edge.id,
  );
  if (edge.type === AgentEdgeType.Conditional || forwardHandleId) {
    const lane = forwardHandleId
      ? Number.parseInt(forwardHandleId.replace("forward-", ""), 10)
      : 0;
    return {
      kind: "forward-branch",
      lane,
      siblingCount:
        forwardSourceHandleAssignments.siblingCountByEdgeId.get(edge.id) ?? 1,
      labelAnchor: "between-nodes",
    };
  }

  return { kind: "mainline", lane: null, labelAnchor: "edge" };
};

const shouldUseEdgeForLayout = (
  edge: AgentEdgeResponseDto,
  stepIds: Set<string>,
): edge is WorkflowLayoutEdge =>
  (edge.type === AgentEdgeType.Standard ||
    edge.type === AgentEdgeType.Conditional) &&
  edge.direction === AgentEdgeDirection.Forward &&
  stepIds.has(edge.sourceNodeId) &&
  stepIds.has(edge.targetNodeId);

const normalizeLayoutText = (value: string | null | undefined): string =>
  value?.trim().replace(/\s+/g, " ").toLocaleLowerCase() ?? "";

const getSortedValues = (values: Iterable<string>): string[] =>
  Array.from(values).sort((left, right) => left.localeCompare(right));

const compareStrings = (left: string, right: string): number =>
  left.localeCompare(right);

const compareNumbers = (left: number, right: number): number => left - right;

const compareLayoutValues = (
  comparisons: Array<number | (() => number)>,
): number => {
  for (const comparison of comparisons) {
    const result = typeof comparison === "function" ? comparison() : comparison;
    if (result !== 0) {
      return result;
    }
  }

  return 0;
};

const getWorkflowStepName = (
  stepById: Map<string, WorkflowGraphSurfaceData["steps"][number]>,
  stepId: string,
): string => normalizeLayoutText(stepById.get(stepId)?.name);

const getLayoutEdgePredicate = (edge: AgentEdgeResponseDto): string =>
  normalizeLayoutText(edge.predicate);

const compareLayoutEdges =
  (stepById: Map<string, WorkflowGraphSurfaceData["steps"][number]>) =>
  (left: AgentEdgeResponseDto, right: AgentEdgeResponseDto): number =>
    compareLayoutValues([
      () =>
        compareStrings(
          getWorkflowStepName(stepById, left.sourceNodeId),
          getWorkflowStepName(stepById, right.sourceNodeId),
        ),
      () =>
        compareStrings(
          getLayoutEdgePredicate(left),
          getLayoutEdgePredicate(right),
        ),
      () =>
        compareStrings(
          getWorkflowStepName(stepById, left.targetNodeId),
          getWorkflowStepName(stepById, right.targetNodeId),
        ),
      () => compareStrings(left.type, right.type),
      () => compareStrings(left.sourceNodeId, right.sourceNodeId),
      () => compareStrings(left.targetNodeId, right.targetNodeId),
      () => compareStrings(left.id, right.id),
    ]);

const getLayoutEdges = (
  flowEdges: AgentEdgeResponseDto[],
  stepIds: Set<string>,
  stepById: Map<string, WorkflowGraphSurfaceData["steps"][number]>,
): WorkflowLayoutEdge[] =>
  flowEdges
    .filter((edge): edge is WorkflowLayoutEdge =>
      shouldUseEdgeForLayout(edge, stepIds),
    )
    .sort(compareLayoutEdges(stepById));

const buildIncomingPredicateSignatures = (
  layoutEdges: WorkflowLayoutEdge[],
): Map<string, string> => {
  const predicatesByStepId = new Map<string, Set<string>>();
  layoutEdges.forEach((edge) => {
    const predicate = getLayoutEdgePredicate(edge);
    if (!predicate) {
      return;
    }

    const predicates = predicatesByStepId.get(edge.targetNodeId) ?? new Set();
    predicates.add(predicate);
    predicatesByStepId.set(edge.targetNodeId, predicates);
  });

  return new Map(
    Array.from(predicatesByStepId.entries()).map(([stepId, predicates]) => [
      stepId,
      getSortedValues(predicates).join("|"),
    ]),
  );
};

const buildOutgoingEdgeSignatures = (
  layoutEdges: WorkflowLayoutEdge[],
  stepById: Map<string, WorkflowGraphSurfaceData["steps"][number]>,
): Map<string, string> => {
  const signaturesByStepId = new Map<string, Set<string>>();
  layoutEdges.forEach((edge) => {
    const signature = [
      edge.type,
      getLayoutEdgePredicate(edge),
      getWorkflowStepName(stepById, edge.targetNodeId),
    ].join(":");
    const signatures = signaturesByStepId.get(edge.sourceNodeId) ?? new Set();
    signatures.add(signature);
    signaturesByStepId.set(edge.sourceNodeId, signatures);
  });

  return new Map(
    Array.from(signaturesByStepId.entries()).map(([stepId, signatures]) => [
      stepId,
      getSortedValues(signatures).join("|"),
    ]),
  );
};

const compareStepIdsBySemanticSignature =
  ({
    incomingPredicateSignatureByStepId,
    outgoingEdgeSignatureByStepId,
    stepById,
  }: {
    incomingPredicateSignatureByStepId: Map<string, string>;
    outgoingEdgeSignatureByStepId: Map<string, string>;
    stepById: Map<string, WorkflowGraphSurfaceData["steps"][number]>;
  }) =>
  (leftStepId: string, rightStepId: string): number =>
    compareLayoutValues([
      () =>
        compareStrings(
          incomingPredicateSignatureByStepId.get(leftStepId) ?? "",
          incomingPredicateSignatureByStepId.get(rightStepId) ?? "",
        ),
      () =>
        compareStrings(
          getWorkflowStepName(stepById, leftStepId),
          getWorkflowStepName(stepById, rightStepId),
        ),
      () =>
        compareStrings(
          outgoingEdgeSignatureByStepId.get(leftStepId) ?? "",
          outgoingEdgeSignatureByStepId.get(rightStepId) ?? "",
        ),
      () => compareStrings(leftStepId, rightStepId),
    ]);

const getStepIdSemanticComparator = (
  stepById: Map<string, WorkflowGraphSurfaceData["steps"][number]>,
  layoutEdges: WorkflowLayoutEdge[],
) =>
  compareStepIdsBySemanticSignature({
    incomingPredicateSignatureByStepId:
      buildIncomingPredicateSignatures(layoutEdges),
    outgoingEdgeSignatureByStepId: buildOutgoingEdgeSignatures(
      layoutEdges,
      stepById,
    ),
    stepById,
  });

interface WorkflowLayoutComponent {
  stepIds: string[];
  depth: number;
  width: number;
}

interface WorkflowCycleAwareLayout {
  components: WorkflowLayoutComponent[];
  depthByStepId: Map<string, number>;
  layoutEdgesForLanes: WorkflowLayoutEdge[];
}

const getStronglyConnectedComponents = (
  orderedStepIds: string[],
  layoutEdges: WorkflowLayoutEdge[],
  compareStepIds: (leftStepId: string, rightStepId: string) => number,
): string[][] => {
  const outgoing = buildNeighborStepIds(
    layoutEdges,
    "sourceNodeId",
    "targetNodeId",
  );
  const indexByStepId = new Map<string, number>();
  const lowLinkByStepId = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];
  let nextIndex = 0;

  const visit = (stepId: string): void => {
    const index = nextIndex;
    nextIndex += 1;
    indexByStepId.set(stepId, index);
    lowLinkByStepId.set(stepId, index);
    stack.push(stepId);
    onStack.add(stepId);

    [...(outgoing.get(stepId) ?? [])]
      .sort(compareStepIds)
      .forEach((targetId) => {
        if (!indexByStepId.has(targetId)) {
          visit(targetId);
          lowLinkByStepId.set(
            stepId,
            Math.min(
              lowLinkByStepId.get(stepId) ?? index,
              lowLinkByStepId.get(targetId) ?? index,
            ),
          );
        } else if (onStack.has(targetId)) {
          lowLinkByStepId.set(
            stepId,
            Math.min(
              lowLinkByStepId.get(stepId) ?? index,
              indexByStepId.get(targetId) ?? index,
            ),
          );
        }
      });

    if (lowLinkByStepId.get(stepId) !== indexByStepId.get(stepId)) {
      return;
    }

    const component: string[] = [];
    let member: string | undefined;
    do {
      member = stack.pop();
      if (member) {
        onStack.delete(member);
        component.push(member);
      }
    } while (member !== stepId);
    components.push(component.sort(compareStepIds));
  };

  orderedStepIds.forEach((stepId) => {
    if (!indexByStepId.has(stepId)) {
      visit(stepId);
    }
  });

  return components;
};

const getCycleAwareStepDepths = (
  orderedStepIds: string[],
  layoutEdges: WorkflowLayoutEdge[],
  compareStepIds: (leftStepId: string, rightStepId: string) => number,
): WorkflowCycleAwareLayout => {
  const components: WorkflowLayoutComponent[] = getStronglyConnectedComponents(
    orderedStepIds,
    layoutEdges,
    compareStepIds,
  ).map((stepIds) => ({
    stepIds,
    depth: 0,
    width: Math.ceil(stepIds.length / 2),
  }));
  const componentIndexByStepId = new Map(
    components.flatMap((component, componentIndex) =>
      component.stepIds.map((stepId) => [stepId, componentIndex] as const),
    ),
  );
  const componentEdges = new Set<string>();
  layoutEdges.forEach((edge) => {
    const sourceComponent = componentIndexByStepId.get(edge.sourceNodeId);
    const targetComponent = componentIndexByStepId.get(edge.targetNodeId);
    if (
      sourceComponent !== undefined &&
      targetComponent !== undefined &&
      sourceComponent !== targetComponent
    ) {
      componentEdges.add(`${sourceComponent}:${targetComponent}`);
    }
  });
  const componentStepIds = components.map((_, index) => String(index));
  const normalizedEdges = Array.from(componentEdges).map((key) => {
    const [sourceNodeId, targetNodeId] = key.split(":");
    return { sourceNodeId, targetNodeId };
  });
  const incomingCount = new Map(componentStepIds.map((id) => [id, 0]));
  const outgoing = new Map<string, string[]>();
  normalizedEdges.forEach(({ sourceNodeId, targetNodeId }) => {
    outgoing.set(sourceNodeId, [
      ...(outgoing.get(sourceNodeId) ?? []),
      targetNodeId,
    ]);
    incomingCount.set(targetNodeId, (incomingCount.get(targetNodeId) ?? 0) + 1);
  });
  const componentDepth = new Map(componentStepIds.map((id) => [id, 0]));
  const queue = componentStepIds.filter((id) => incomingCount.get(id) === 0);
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const sourceId = queue[cursor];
    const sourceIndex = Number(sourceId);
    const nextDepth =
      (componentDepth.get(sourceId) ?? 0) + components[sourceIndex].width;
    [...(outgoing.get(sourceId) ?? [])]
      .sort(compareStrings)
      .forEach((targetId) => {
        componentDepth.set(
          targetId,
          Math.max(componentDepth.get(targetId) ?? 0, nextDepth),
        );
        const nextIncomingCount = (incomingCount.get(targetId) ?? 0) - 1;
        incomingCount.set(targetId, nextIncomingCount);
        if (nextIncomingCount === 0) queue.push(targetId);
      });
  }

  const depthByStepId = new Map<string, number>();
  components.forEach((component, componentIndex) => {
    const baseDepth = componentDepth.get(String(componentIndex)) ?? 0;
    component.depth = baseDepth;
    component.stepIds.forEach((stepId, memberIndex) => {
      depthByStepId.set(stepId, baseDepth + Math.floor(memberIndex / 2));
    });
  });

  const layoutEdgesForLanes = layoutEdges.filter(
    (edge) =>
      componentIndexByStepId.get(edge.sourceNodeId) !==
      componentIndexByStepId.get(edge.targetNodeId),
  );
  return { components, depthByStepId, layoutEdgesForLanes };
};

interface WorkflowLayoutGroup {
  stepIds: string[];
  minDepth: number;
  maxDepth: number;
}

interface WorkflowWrappedLayout {
  bandByStepId: Map<string, number>;
  positionByStepId: Map<string, { x: number; y: number }>;
  routingYBeforeBand: Map<number, number>;
}

const getAtomicLayoutGroups = (
  components: WorkflowLayoutComponent[],
  compareStepIds: (leftStepId: string, rightStepId: string) => number,
): WorkflowLayoutGroup[] => {
  const orderedComponents = [...components].sort((left, right) =>
    compareLayoutValues([
      left.depth - right.depth,
      left.depth + left.width - (right.depth + right.width),
      () => compareStepIds(left.stepIds[0], right.stepIds[0]),
    ]),
  );
  const groups: WorkflowLayoutGroup[] = [];

  orderedComponents.forEach((component) => {
    const componentMaxDepth = component.depth + component.width - 1;
    const currentGroup = groups.at(-1);
    if (currentGroup && component.depth <= currentGroup.maxDepth) {
      currentGroup.stepIds.push(...component.stepIds);
      currentGroup.maxDepth = Math.max(
        currentGroup.maxDepth,
        componentMaxDepth,
      );
      return;
    }

    groups.push({
      stepIds: [...component.stepIds],
      minDepth: component.depth,
      maxDepth: componentMaxDepth,
    });
  });

  return groups.map((group) => ({
    ...group,
    stepIds: group.stepIds.sort(compareStepIds),
  }));
};

const getLayoutGroupWidth = (
  group: WorkflowLayoutGroup,
  sizeConfig: WorkflowGraphSizeConfig,
): number =>
  sizeConfig.nodeSize + (group.maxDepth - group.minDepth) * sizeConfig.xGap;

const packLayoutGroupsIntoBands = (
  groups: WorkflowLayoutGroup[],
  availableBandWidth: number,
  sizeConfig: WorkflowGraphSizeConfig,
): WorkflowLayoutGroup[][] | null => {
  const interGroupGap = sizeConfig.xGap - sizeConfig.nodeSize;
  const bands: WorkflowLayoutGroup[][] = [];
  let currentBand: WorkflowLayoutGroup[] = [];
  let currentBandWidth = 0;

  groups.forEach((group) => {
    const groupWidth = getLayoutGroupWidth(group, sizeConfig);
    const nextBandWidth =
      currentBandWidth +
      (currentBand.length > 0 ? interGroupGap : 0) +
      groupWidth;
    if (currentBand.length > 0 && nextBandWidth > availableBandWidth) {
      bands.push(currentBand);
      currentBand = [group];
      currentBandWidth = groupWidth;
      return;
    }

    currentBand.push(group);
    currentBandWidth = nextBandWidth;
  });
  if (currentBand.length > 0) {
    bands.push(currentBand);
  }

  const firstBandGroupCount = bands[0]?.length ?? 0;
  return firstBandGroupCount >= WORKFLOW_GRAPH_MIN_GROUPS_PER_BAND &&
    bands.length <= WORKFLOW_GRAPH_MAX_BANDS
    ? bands
    : null;
};

const getWrappedLayout = ({
  components,
  depthByStepId,
  groups,
  laneByStepId,
  sizeConfig,
  viewportWidth,
}: {
  components: WorkflowLayoutComponent[];
  depthByStepId: Map<string, number>;
  groups: WorkflowLayoutGroup[];
  laneByStepId: Map<string, number>;
  sizeConfig: WorkflowGraphSizeConfig;
  viewportWidth: number | undefined;
}): WorkflowWrappedLayout | null => {
  if (!viewportWidth || groups.length < WORKFLOW_GRAPH_MIN_GROUPS_PER_BAND) {
    return null;
  }

  const canonicalMaxDepth = components.reduce(
    (maxDepth, component) =>
      Math.max(maxDepth, component.depth + component.width - 1),
    0,
  );
  const canonicalWidth =
    sizeConfig.padding * 2 +
    sizeConfig.nodeSize +
    canonicalMaxDepth * sizeConfig.xGap;
  if (canonicalWidth <= viewportWidth) {
    return null;
  }

  const outerGutterWidth = getCrossBandGutterWidth(sizeConfig);
  const availableBandWidth =
    viewportWidth - sizeConfig.padding * 2 - outerGutterWidth;
  const bands = packLayoutGroupsIntoBands(
    groups,
    availableBandWidth,
    sizeConfig,
  );
  if (!bands || bands.length < 2) {
    return null;
  }

  const interGroupGap = sizeConfig.xGap - sizeConfig.nodeSize;
  const bandByStepId = new Map<string, number>();
  const positionByStepId = new Map<string, { x: number; y: number }>();
  const routingYBeforeBand = new Map<number, number>();
  let bandTop = 0;

  bands.forEach((band, bandIndex) => {
    let groupLeft = 0;
    let maxBandLane = 0;
    band.forEach((group) => {
      group.stepIds.forEach((stepId) => {
        const depth = depthByStepId.get(stepId) ?? group.minDepth;
        const lane = laneByStepId.get(stepId) ?? 0;
        maxBandLane = Math.max(maxBandLane, lane);
        bandByStepId.set(stepId, bandIndex);
        positionByStepId.set(stepId, {
          x:
            sizeConfig.padding +
            groupLeft +
            (depth - group.minDepth) * sizeConfig.xGap,
          y: sizeConfig.padding + bandTop + lane * sizeConfig.yGap,
        });
      });
      groupLeft += getLayoutGroupWidth(group, sizeConfig) + interGroupGap;
    });
    const bandBottom =
      sizeConfig.padding +
      bandTop +
      maxBandLane * sizeConfig.yGap +
      sizeConfig.nodeSize;
    const nextBandTop =
      sizeConfig.padding +
      bandTop +
      sizeConfig.nodeSize +
      (maxBandLane + 1) * sizeConfig.yGap;
    if (bandIndex < bands.length - 1) {
      routingYBeforeBand.set(bandIndex + 1, (bandBottom + nextBandTop) / 2);
    }
    bandTop += sizeConfig.nodeSize + (maxBandLane + 1) * sizeConfig.yGap;
  });

  return {
    bandByStepId,
    positionByStepId,
    routingYBeforeBand,
  };
};

interface PreferredWorkflowLayout {
  layout: WorkflowWrappedLayout;
  actual: PreferredWorkItemGraphShape;
  departures: readonly PreferredLayoutDeparture[];
}

interface WorkflowGroupPartitionPlan {
  cost: number;
  cuts: number[];
}

const getLayoutGroupColumnSpan = (group: WorkflowLayoutGroup): number =>
  group.maxDepth - group.minDepth + 1;

const compareNumberArrays = (
  left: readonly number[],
  right: readonly number[],
): number => {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
};

const getPreferredGroupPartition = (
  groups: WorkflowLayoutGroup[],
  bandCount: number,
  targetColumns: number,
): WorkflowLayoutGroup[][] | null => {
  if (groups.length === 0) return [];

  const requestedBandCount = Math.max(
    1,
    Math.min(groups.length, Math.trunc(bandCount)),
  );
  const prefixWidths = [0];
  groups.forEach((group, index) => {
    prefixWidths.push(
      (prefixWidths[index] ?? 0) + getLayoutGroupColumnSpan(group),
    );
  });
  const planCache = new Map<string, WorkflowGroupPartitionPlan | null>();

  const getSegmentWidth = (start: number, end: number): number =>
    (prefixWidths[end] ?? 0) - (prefixWidths[start] ?? 0);

  const getSegmentCost = (width: number): number => {
    const delta = width - targetColumns;
    return delta * delta + (delta > 0 ? delta * 4 : 0);
  };

  const findPlan = (
    start: number,
    remainingBands: number,
  ): WorkflowGroupPartitionPlan | null => {
    const cacheKey = `${start}:${remainingBands}`;
    const cached = planCache.get(cacheKey);
    if (cached !== undefined) return cached;

    if (remainingBands === 1) {
      const plan = {
        cost: getSegmentCost(getSegmentWidth(start, groups.length)),
        cuts: [groups.length],
      } satisfies WorkflowGroupPartitionPlan;
      planCache.set(cacheKey, plan);
      return plan;
    }

    const latestEnd = groups.length - (remainingBands - 1);
    let best: WorkflowGroupPartitionPlan | null = null;
    for (let end = start + 1; end <= latestEnd; end += 1) {
      const next = findPlan(end, remainingBands - 1);
      if (!next) continue;
      const candidate: WorkflowGroupPartitionPlan = {
        cost: getSegmentCost(getSegmentWidth(start, end)) + next.cost,
        cuts: [end, ...next.cuts],
      };
      if (
        !best ||
        candidate.cost < best.cost ||
        (candidate.cost === best.cost &&
          compareNumberArrays(candidate.cuts, best.cuts) < 0)
      ) {
        best = candidate;
      }
    }
    planCache.set(cacheKey, best);
    return best;
  };

  const plan = findPlan(0, requestedBandCount);
  if (!plan) return null;
  return plan.cuts.map((end, index) =>
    groups.slice(index === 0 ? 0 : plan.cuts[index - 1], end),
  );
};

const createPreferredWorkflowLayout = ({
  bands,
  depthByStepId,
  laneByStepId,
  sizeConfig,
}: {
  bands: WorkflowLayoutGroup[][];
  depthByStepId: Map<string, number>;
  laneByStepId: Map<string, number>;
  sizeConfig: WorkflowGraphSizeConfig;
}): {
  layout: WorkflowWrappedLayout;
  actual: PreferredWorkItemGraphShape;
} => {
  const bandByStepId = new Map<string, number>();
  const positionByStepId = new Map<string, { x: number; y: number }>();
  const routingYBeforeBand = new Map<number, number>();
  let bandTop = 0;
  let maxColumns = 0;

  bands.forEach((band, bandIndex) => {
    let groupLeft = 0;
    const bandLanes = band.flatMap((group) =>
      group.stepIds.map((stepId) => laneByStepId.get(stepId) ?? 0),
    );
    const firstLane = Math.min(...bandLanes, 0);
    const normalizedLanes = bandLanes.map((lane) => lane - firstLane);
    const maxBandLane = Math.max(...normalizedLanes, 0);

    band.forEach((group) => {
      group.stepIds.forEach((stepId) => {
        const depth = depthByStepId.get(stepId) ?? group.minDepth;
        const lane = (laneByStepId.get(stepId) ?? 0) - firstLane;
        bandByStepId.set(stepId, bandIndex);
        positionByStepId.set(stepId, {
          x:
            sizeConfig.padding +
            groupLeft +
            (depth - group.minDepth) * sizeConfig.xGap,
          y: sizeConfig.padding + bandTop + lane * sizeConfig.yGap,
        });
      });
      groupLeft +=
        getLayoutGroupWidth(group, sizeConfig) +
        (sizeConfig.xGap - sizeConfig.nodeSize);
    });

    maxColumns = Math.max(
      maxColumns,
      band.reduce((total, group) => total + getLayoutGroupColumnSpan(group), 0),
    );
    const bandBottom =
      sizeConfig.padding +
      bandTop +
      maxBandLane * sizeConfig.yGap +
      sizeConfig.nodeSize;
    const nextBandTop =
      sizeConfig.padding +
      bandTop +
      sizeConfig.nodeSize +
      (maxBandLane + 1) * sizeConfig.yGap;
    if (bandIndex < bands.length - 1) {
      routingYBeforeBand.set(bandIndex + 1, (bandBottom + nextBandTop) / 2);
    }
    bandTop += sizeConfig.nodeSize + (maxBandLane + 1) * sizeConfig.yGap;
  });

  return {
    layout: { bandByStepId, positionByStepId, routingYBeforeBand },
    actual: { rows: bands.length, columns: maxColumns },
  };
};

const getAuthoredPlacementLayout = ({
  groups,
  positionByStepId,
  sizeConfig,
}: {
  groups: WorkflowLayoutGroup[];
  positionByStepId: Map<string, WorkflowGraphPosition>;
  sizeConfig: WorkflowGraphSizeConfig;
}): WorkflowWrappedLayout | null => {
  const groupsWithPosition = groups.flatMap((group) => {
    const positions = group.stepIds.flatMap((stepId) => {
      const position = positionByStepId.get(stepId);
      return position ? [position] : [];
    });
    if (positions.length === 0) return [];
    return [
      {
        group,
        representative: {
          x: Math.min(...positions.map((position) => position.x)),
          y: Math.min(...positions.map((position) => position.y)),
        },
      },
    ];
  });
  if (groupsWithPosition.length !== groups.length) return null;

  const ordered = [...groupsWithPosition].sort(
    (left, right) =>
      left.representative.y - right.representative.y ||
      left.representative.x - right.representative.x ||
      left.group.stepIds[0].localeCompare(right.group.stepIds[0]),
  );
  const bands: Array<typeof ordered> = [];
  ordered.forEach((entry) => {
    const currentBand = bands.at(-1);
    const previous = currentBand?.[0];
    if (
      currentBand &&
      previous &&
      entry.representative.y - previous.representative.y <= sizeConfig.yGap
    ) {
      currentBand.push(entry);
      return;
    }
    bands.push([entry]);
  });

  const bandByStepId = new Map<string, number>();
  bands.forEach((band, bandIndex) => {
    band.forEach(({ group }) =>
      group.stepIds.forEach((stepId) => bandByStepId.set(stepId, bandIndex)),
    );
  });
  const routingYBeforeBand = new Map<number, number>();
  bands.slice(0, -1).forEach((band, bandIndex) => {
    const currentBottom = Math.max(
      ...band.flatMap(({ group }) =>
        group.stepIds.flatMap((stepId) => {
          const position = positionByStepId.get(stepId);
          return position ? [position.y + sizeConfig.nodeSize] : [];
        }),
      ),
    );
    const nextTop = Math.min(
      ...bands[bandIndex + 1].flatMap(({ group }) =>
        group.stepIds.flatMap((stepId) => {
          const position = positionByStepId.get(stepId);
          return position ? [position.y] : [];
        }),
      ),
    );
    routingYBeforeBand.set(bandIndex + 1, (currentBottom + nextTop) / 2);
  });

  return {
    bandByStepId,
    positionByStepId,
    routingYBeforeBand,
  };
};

interface PreferredWorkflowLayoutCandidate {
  layout: WorkflowWrappedLayout;
  actual: PreferredWorkItemGraphShape;
  bandCount: number;
}

const getLayoutGroupIndexByStepId = (
  groups: WorkflowLayoutGroup[],
): Map<string, number> =>
  new Map(
    groups.flatMap((group, groupIndex) =>
      group.stepIds.map((stepId) => [stepId, groupIndex] as const),
    ),
  );

const hasSameBandReversal = (
  layout: WorkflowWrappedLayout,
  layoutEdges: WorkflowLayoutEdge[],
  groupIndexByStepId: ReadonlyMap<string, number>,
): boolean =>
  layoutEdges.some((edge) => {
    const sourceGroup = groupIndexByStepId.get(edge.sourceNodeId);
    const targetGroup = groupIndexByStepId.get(edge.targetNodeId);
    const sourceBand = layout.bandByStepId.get(edge.sourceNodeId);
    const targetBand = layout.bandByStepId.get(edge.targetNodeId);
    const sourcePosition = layout.positionByStepId.get(edge.sourceNodeId);
    const targetPosition = layout.positionByStepId.get(edge.targetNodeId);
    return (
      sourceGroup !== undefined &&
      targetGroup !== undefined &&
      sourceGroup !== targetGroup &&
      sourceBand === targetBand &&
      sourcePosition !== undefined &&
      targetPosition !== undefined &&
      targetPosition.x < sourcePosition.x
    );
  });

const getPreferredWorkflowLayoutCandidates = ({
  depthByStepId,
  groups,
  laneByStepId,
  layoutEdges,
  preference,
  sizeConfig,
}: {
  depthByStepId: Map<string, number>;
  groups: WorkflowLayoutGroup[];
  laneByStepId: Map<string, number>;
  layoutEdges: WorkflowLayoutEdge[];
  preference: PreferredWorkItemGraphShape;
  sizeConfig: WorkflowGraphSizeConfig;
}): PreferredWorkflowLayoutCandidate[] => {
  const groupIndexByStepId = getLayoutGroupIndexByStepId(groups);
  return Array.from({ length: groups.length }, (_, index) => index + 1).flatMap(
    (bandCount) => {
      const bands = getPreferredGroupPartition(
        groups,
        bandCount,
        preference.columns,
      );
      if (!bands) return [];
      const built = createPreferredWorkflowLayout({
        bands,
        depthByStepId,
        laneByStepId,
        sizeConfig,
      });
      if (
        hasGraphSpanningBandTransition(built.layout, layoutEdges) ||
        hasSameBandReversal(built.layout, layoutEdges, groupIndexByStepId)
      ) {
        return [];
      }
      return [{ ...built, bandCount }];
    },
  );
};

const selectPreferredWorkflowLayout = ({
  candidates,
  depthByStepId,
  groups,
  laneByStepId,
  preference,
  sizeConfig,
}: {
  candidates: PreferredWorkflowLayoutCandidate[];
  depthByStepId: Map<string, number>;
  groups: WorkflowLayoutGroup[];
  laneByStepId: Map<string, number>;
  preference: PreferredWorkItemGraphShape;
  sizeConfig: WorkflowGraphSizeConfig;
}): PreferredWorkflowLayoutCandidate | null => {
  const fallbackBands = getPreferredGroupPartition(
    groups,
    1,
    preference.columns,
  );
  const fallback = fallbackBands
    ? {
        ...createPreferredWorkflowLayout({
          bands: fallbackBands,
          depthByStepId,
          laneByStepId,
          sizeConfig,
        }),
        bandCount: 1,
      }
    : null;
  const readableCandidates =
    candidates.length > 0 ? candidates : fallback ? [fallback] : [];
  return (
    [...readableCandidates].sort((left, right) => {
      const leftRowDistance = Math.abs(left.actual.rows - preference.rows);
      const rightRowDistance = Math.abs(right.actual.rows - preference.rows);
      const leftColumnDistance = Math.abs(
        left.actual.columns - preference.columns,
      );
      const rightColumnDistance = Math.abs(
        right.actual.columns - preference.columns,
      );
      return (
        leftRowDistance +
          leftColumnDistance -
          rightRowDistance -
          rightColumnDistance ||
        leftRowDistance - rightRowDistance ||
        leftColumnDistance - rightColumnDistance ||
        left.actual.rows - right.actual.rows ||
        left.actual.columns - right.actual.columns ||
        left.bandCount - right.bandCount
      );
    })[0] ?? null
  );
};

const getPreferredLayoutDepartures = ({
  components,
  flowEdges,
  groups,
  laneByStepId,
  preference,
  selected,
}: {
  components: WorkflowLayoutComponent[];
  flowEdges: AgentEdgeResponseDto[];
  groups: WorkflowLayoutGroup[];
  laneByStepId: Map<string, number>;
  preference: PreferredWorkItemGraphShape;
  selected: PreferredWorkflowLayoutCandidate;
}): PreferredLayoutDeparture[] => {
  const shapeDiffers =
    selected.actual.rows !== preference.rows ||
    selected.actual.columns !== preference.columns;
  if (!shapeDiffers) return [];

  const componentIndexByStepId = new Map(
    components.flatMap((component, componentIndex) =>
      component.stepIds.map((stepId) => [stepId, componentIndex] as const),
    ),
  );
  const hasBranchGroup = groups.some((group) => {
    const componentIndexes = new Set(
      group.stepIds.flatMap((stepId) => {
        const componentIndex = componentIndexByStepId.get(stepId);
        return componentIndex === undefined ? [] : [componentIndex];
      }),
    );
    const lanes = new Set(
      group.stepIds.map((stepId) => laneByStepId.get(stepId) ?? 0),
    );
    return componentIndexes.size > 1 && lanes.size > 1;
  });
  const hasCycle =
    components.some((component) => component.stepIds.length > 1) ||
    flowEdges.some(
      (edge) =>
        edge.type === AgentEdgeType.Loop &&
        edge.sourceNodeId === edge.targetNodeId,
    );
  const departures: PreferredLayoutDeparture[] = [];
  if (
    groups.some((group) => getLayoutGroupColumnSpan(group) > preference.columns)
  ) {
    departures.push("atomic-group-preserved");
  }
  if (hasBranchGroup) departures.push("branch-lanes-preserved");
  if (hasCycle) departures.push("cycle-routing-preserved");
  departures.push("requested-shape-unattainable");
  return departures;
};

const getPreferredWorkflowLayout = ({
  components,
  depthByStepId,
  flowEdges,
  groups,
  laneByStepId,
  layoutEdges,
  preference,
  sizeConfig,
}: {
  components: WorkflowLayoutComponent[];
  depthByStepId: Map<string, number>;
  flowEdges: AgentEdgeResponseDto[];
  groups: WorkflowLayoutGroup[];
  laneByStepId: Map<string, number>;
  layoutEdges: WorkflowLayoutEdge[];
  preference: PreferredWorkItemGraphShape;
  sizeConfig: WorkflowGraphSizeConfig;
}): PreferredWorkflowLayout | null => {
  if (
    !Number.isInteger(preference.rows) ||
    preference.rows < 1 ||
    !Number.isInteger(preference.columns) ||
    preference.columns < 1
  ) {
    return null;
  }

  if (groups.length === 0) {
    return {
      layout: {
        bandByStepId: new Map(),
        positionByStepId: new Map(),
        routingYBeforeBand: new Map(),
      },
      actual: { rows: 0, columns: 0 },
      departures: ["requested-shape-unattainable"],
    };
  }

  const selected = selectPreferredWorkflowLayout({
    candidates: getPreferredWorkflowLayoutCandidates({
      depthByStepId,
      groups,
      laneByStepId,
      layoutEdges,
      preference,
      sizeConfig,
    }),
    depthByStepId,
    groups,
    laneByStepId,
    preference,
    sizeConfig,
  });
  if (!selected) return null;

  const departures = getPreferredLayoutDepartures({
    components,
    flowEdges,
    groups,
    laneByStepId,
    preference,
    selected,
  });

  return {
    layout: selected.layout,
    actual: selected.actual,
    departures,
  };
};

const hasGraphSpanningBandTransition = (
  layout: WorkflowWrappedLayout,
  layoutEdges: WorkflowLayoutEdge[],
): boolean =>
  layoutEdges.some((edge) => {
    const sourceBand = layout.bandByStepId.get(edge.sourceNodeId);
    const targetBand = layout.bandByStepId.get(edge.targetNodeId);
    return (
      sourceBand !== undefined &&
      targetBand !== undefined &&
      Math.abs(targetBand - sourceBand) > 1
    );
  });

const groupStepIdsByDepth = (
  orderedStepIds: string[],
  depthByStepId: Map<string, number>,
): Map<number, string[]> => {
  const stepIdsByDepth = new Map<number, string[]>();
  orderedStepIds.forEach((stepId) => {
    const depth = depthByStepId.get(stepId) ?? 0;
    stepIdsByDepth.set(depth, [...(stepIdsByDepth.get(depth) ?? []), stepId]);
  });

  return stepIdsByDepth;
};

const getMedian = (values: number[]): number | null => {
  if (values.length === 0) {
    return null;
  }

  const sortedValues = [...values].sort(compareNumbers);
  const middleIndex = Math.floor(sortedValues.length / 2);
  if (sortedValues.length % 2 === 1) {
    return sortedValues[middleIndex];
  }

  return (sortedValues[middleIndex - 1] + sortedValues[middleIndex]) / 2;
};

const getDepthOrderByStepId = (
  stepIdsByDepth: Map<number, string[]>,
): Map<string, number> =>
  new Map(
    Array.from(stepIdsByDepth.values()).flatMap((stepIds) =>
      stepIds.map((stepId, index) => [stepId, index] as const),
    ),
  );

const buildNeighborStepIds = (
  layoutEdges: WorkflowLayoutEdge[],
  key: "sourceNodeId" | "targetNodeId",
  neighborKey: "sourceNodeId" | "targetNodeId",
): Map<string, string[]> => {
  const neighborsByStepId = new Map<string, Set<string>>();
  layoutEdges.forEach((edge) => {
    const neighbors = neighborsByStepId.get(edge[key]) ?? new Set<string>();
    neighbors.add(edge[neighborKey]);
    neighborsByStepId.set(edge[key], neighbors);
  });

  return new Map(
    Array.from(neighborsByStepId.entries()).map(([stepId, neighbors]) => [
      stepId,
      Array.from(neighbors),
    ]),
  );
};

const sortDepthByNeighborMedian = ({
  compareStepIds,
  neighborIdsByStepId,
  neighborOrderByStepId,
  stepIds,
}: {
  compareStepIds: (leftStepId: string, rightStepId: string) => number;
  neighborIdsByStepId: Map<string, string[]>;
  neighborOrderByStepId: Map<string, number>;
  stepIds: string[];
}): string[] =>
  [...stepIds].sort((leftStepId, rightStepId) => {
    const leftMedian = getMedian(
      (neighborIdsByStepId.get(leftStepId) ?? []).flatMap((neighborId) => {
        const order = neighborOrderByStepId.get(neighborId);
        return order === undefined ? [] : [order];
      }),
    );
    const rightMedian = getMedian(
      (neighborIdsByStepId.get(rightStepId) ?? []).flatMap((neighborId) => {
        const order = neighborOrderByStepId.get(neighborId);
        return order === undefined ? [] : [order];
      }),
    );

    return compareLayoutValues([
      leftMedian === null && rightMedian === null
        ? 0
        : leftMedian === null
          ? 1
          : rightMedian === null
            ? -1
            : leftMedian - rightMedian,
      () => compareStepIds(leftStepId, rightStepId),
    ]);
  });

const getStepLanes = (
  orderedStepIds: string[],
  depthByStepId: Map<string, number>,
  layoutEdges: WorkflowLayoutEdge[],
  compareStepIds: (leftStepId: string, rightStepId: string) => number,
): Map<string, number> => {
  const stepIdsByDepth = groupStepIdsByDepth(orderedStepIds, depthByStepId);
  const depths = Array.from(stepIdsByDepth.keys()).sort(compareNumbers);
  const parentIdsByStepId = buildNeighborStepIds(
    layoutEdges,
    "targetNodeId",
    "sourceNodeId",
  );
  const childIdsByStepId = buildNeighborStepIds(
    layoutEdges,
    "sourceNodeId",
    "targetNodeId",
  );

  depths.forEach((depth) => {
    stepIdsByDepth.set(
      depth,
      [...(stepIdsByDepth.get(depth) ?? [])].sort(compareStepIds),
    );
  });

  const sweepCount = Math.max(2, depths.length * 2);
  for (let sweep = 0; sweep < sweepCount; sweep += 1) {
    let orderByStepId = getDepthOrderByStepId(stepIdsByDepth);
    depths.slice(1).forEach((depth) => {
      stepIdsByDepth.set(
        depth,
        sortDepthByNeighborMedian({
          compareStepIds,
          neighborIdsByStepId: parentIdsByStepId,
          neighborOrderByStepId: orderByStepId,
          stepIds: stepIdsByDepth.get(depth) ?? [],
        }),
      );
    });

    orderByStepId = getDepthOrderByStepId(stepIdsByDepth);
    depths
      .slice(0, -1)
      .reverse()
      .forEach((depth) => {
        stepIdsByDepth.set(
          depth,
          sortDepthByNeighborMedian({
            compareStepIds,
            neighborIdsByStepId: childIdsByStepId,
            neighborOrderByStepId: orderByStepId,
            stepIds: stepIdsByDepth.get(depth) ?? [],
          }),
        );
      });
  }

  return getDepthOrderByStepId(stepIdsByDepth);
};

export const buildWorkflowGraphModel = (
  {
    projectedReferenceTargets,
    referenceReviewControls,
    workflow,
    steps,
    edges,
    workflowTypeDefinition,
    nodeTypeDefinition,
  }: WorkflowGraphSurfaceData,
  options: WorkflowGraphModelOptions = DEFAULT_WORKFLOW_GRAPH_MODEL_OPTIONS,
): WorkflowGraphModel => {
  const sizeMode = options.sizeMode ?? DEFAULT_WORKFLOW_GRAPH_SIZE_MODE;
  const presentationState =
    options.presentationState ?? DEFAULT_WORKFLOW_GRAPH_PRESENTATION_STATE;
  const sizeConfig = WORKFLOW_GRAPH_SIZE_CONFIGS[sizeMode];
  const presentation = options.presentation ?? DEFAULT_DIAGRAM_PRESENTATION;
  const isArchitecture = presentation.kind === "architecture";
  const diagramRoleByKey = new Map(
    getDiagramRoleDefinitions(nodeTypeDefinition).map((role) => [
      role.key,
      role,
    ]),
  );
  const isDiagram = workflow.type.toUpperCase() === "DIAGRAM";
  const flowEdges = edges.filter(isFlowEdge);
  const stepById = new Map(steps.map((step) => [step.id, step]));
  const stepIds = new Set(stepById.keys());
  const currentElementById = new Map(
    options.currentElements?.map((element) => [element.id, element]),
  );
  const summaryMaxLength = isDiagram
    ? DIAGRAM_CARD_SUMMARY_MAX_LENGTH
    : undefined;
  // Canonical targets present in the displayed graph keep their displayed
  // (projected) content; only targets outside it are read from the server.
  const projectedReferenceTargetById = new Map<
    string,
    ProjectedReferenceTarget
  >([
    ...Object.entries(projectedReferenceTargets ?? {}),
    ...[workflow, ...steps].map(
      (item) =>
        [
          item.id,
          { type: item.type, name: item.name, sections: item.sections },
        ] as const,
    ),
  ]);
  const directEntityLinksByStepId = isDiagram
    ? getDirectEntityLinksByNodeId(
        steps,
        edges,
        options.directEntityLinks ?? [],
        workflow.projectId,
        options.diffStatusByEdgeId,
      )
    : new Map<string, WorkflowGraphRenderedEntityLink[]>();
  const highlightedStepIds = toHighlightedIds(options.highlightedStepId);
  const highlightedEndpointIds = new Set<string>();
  const highlightedFlowEdge = flowEdges.find(
    (edge) => edge.id === options.highlightedEdgeId,
  );
  if (highlightedFlowEdge) {
    if (stepIds.has(highlightedFlowEdge.sourceNodeId)) {
      highlightedEndpointIds.add(highlightedFlowEdge.sourceNodeId);
    }
    if (stepIds.has(highlightedFlowEdge.targetNodeId)) {
      highlightedEndpointIds.add(highlightedFlowEdge.targetNodeId);
    }
  }
  const layoutEdges = getLayoutEdges(flowEdges, stepIds, stepById);
  const compareStepIds = getStepIdSemanticComparator(stepById, layoutEdges);
  const orderedStepIds = Array.from(stepIds).sort(compareStepIds);
  const fulfilledByTargetsByStepId = getFulfilledByTargetsByStepId({
    steps,
    edges,
  });
  const { components, depthByStepId, layoutEdgesForLanes } =
    getCycleAwareStepDepths(orderedStepIds, layoutEdges, compareStepIds);
  const laneByStepId = getStepLanes(
    orderedStepIds,
    depthByStepId,
    layoutEdgesForLanes,
    compareStepIds,
  );
  const layoutGroups = getAtomicLayoutGroups(components, compareStepIds);
  const preferredLayout = options.preferredLayout
    ? getPreferredWorkflowLayout({
        components,
        depthByStepId,
        flowEdges,
        groups: layoutGroups,
        laneByStepId,
        layoutEdges,
        preference: options.preferredLayout,
        sizeConfig,
      })
    : null;
  const wrappedLayoutCandidate = getWrappedLayout({
    components,
    depthByStepId,
    groups: layoutGroups,
    laneByStepId,
    sizeConfig,
    viewportWidth: options.viewportWidth,
  });
  const wrappedLayout =
    preferredLayout?.layout ??
    (wrappedLayoutCandidate &&
    !hasGraphSpanningBandTransition(wrappedLayoutCandidate, layoutEdges)
      ? wrappedLayoutCandidate
      : null);
  const positionByStepId = new Map<string, WorkflowGraphPosition>(
    orderedStepIds.map((stepId) => {
      const depth = depthByStepId.get(stepId) ?? 0;
      const lane = laneByStepId.get(stepId) ?? 0;
      const canonicalPosition = wrappedLayout?.positionByStepId.get(stepId) ?? {
        x: sizeConfig.padding + depth * sizeConfig.xGap,
        y: sizeConfig.padding + lane * sizeConfig.yGap,
      };
      return [
        stepId,
        options.authoredPositions?.get(stepId) ?? canonicalPosition,
      ];
    }),
  );
  const selectedPlacementLayout = options.authoredPositions
    ? (getAuthoredPlacementLayout({
        groups: layoutGroups,
        positionByStepId,
        sizeConfig,
      }) ?? wrappedLayout)
    : wrappedLayout;
  const returnEdges = getReturnEdges(flowEdges, depthByStepId, stepById);
  const returnEdgeIds = new Set(returnEdges.map((edge) => edge.id));
  const localReturnRouteAssignments = getLocalReturnRouteAssignments({
    positionByStepId,
    returnEdges,
    sizeConfig,
  });
  const requiredHandlesByStepId = getRequiredHandlesByStepId(steps, flowEdges);
  const forwardSourceHandleAssignments = getForwardSourceHandleAssignments(
    flowEdges,
    depthByStepId,
    stepById,
  );
  applyForwardSourceHandleAssignments(
    requiredHandlesByStepId,
    forwardSourceHandleAssignments,
  );
  const returnHandleAssignments = getReturnHandleAssignments(
    flowEdges,
    depthByStepId,
    stepById,
    localReturnRouteAssignments,
  );
  applyReturnHandleAssignments(
    requiredHandlesByStepId,
    flowEdges,
    returnHandleAssignments,
  );
  applyLocalReturnHandleAssignments(
    requiredHandlesByStepId,
    returnEdges,
    localReturnRouteAssignments,
  );
  const crossBandRouteAssignments = getCrossBandRouteAssignments({
    bandByStepId: selectedPlacementLayout?.bandByStepId,
    layoutEdges,
    routingYBeforeBand: selectedPlacementLayout?.routingYBeforeBand,
    returnEdgeIds,
    sizeConfig,
    stepById,
    positionByStepId,
  });
  applyCrossBandTargetHandles(
    requiredHandlesByStepId,
    crossBandRouteAssignments,
  );

  const nodes: WorkflowGraphModel["nodes"] = orderedStepIds
    .map((stepId) => ({
      position: positionByStepId.get(stepId),
      step: stepById.get(stepId),
    }))
    .filter(
      (
        entry,
      ): entry is {
        position: WorkflowGraphPosition;
        step: WorkflowGraphSurfaceData["steps"][number];
      } => Boolean(entry.position) && Boolean(entry.step),
    )
    .map(({ position, step }) => {
      const diffStatus = options.diffStatusByNodeId?.get(step.id);
      const isCreated =
        diffStatus === "added" ||
        (options.createdNodeIds?.has(step.id) ?? false);
      // An update preview emphasizes what changed on an element that stays.
      const isUpdatedElement =
        isDiagram &&
        presentationState === "added" &&
        !isCreated &&
        diffStatus !== "deleted";
      const currentElement =
        isUpdatedElement && diffStatus === "changed"
          ? currentElementById.get(step.id)
          : undefined;
      const diagramElementMetadata = getDiagramElementMetadata(step);
      const explorationTargetId = resolveDiagramExplorationTarget(
        diagramElementMetadata,
        step.id,
        options.disableLinks,
      );
      const diagramRole = diagramElementMetadata
        ? diagramRoleByKey.get(diagramElementMetadata.role)
        : undefined;
      const diagramRoleKey = diagramRole?.key ?? diagramElementMetadata?.role;
      const cardSize = getDiagramCardSize(
        presentation,
        diagramRoleKey,
        sizeMode,
        sizeConfig.nodeSize,
      );
      return {
        id: step.id,
        type: WORKFLOW_STEP_NODE_TYPE,
        position,
        initialWidth: cardSize.width,
        initialHeight: cardSize.height,
        data: {
          entityId: step.id,
          entityType: TargetEntityType.Task,
          entitySubtype: step.type,
          entityTitle: step.name,
          organizationId: step.organizationId,
          projectId: step.projectId,
          href: buildWorkflowStepHref(step),
          referenceIcon:
            workflowTypeDefinition?.key === "DIAGRAM"
              ? resolveWorkItemIcon(
                  workflowTypeDefinition.key,
                  workflowTypeDefinition,
                )
              : undefined,
          referenceReviewControl:
            referenceReviewControls?.[
              diagramElementMetadata?.canonicalReference?.entityId ?? ""
            ],
          canonicalReference: diagramElementMetadata?.canonicalReference,
          projectedReferenceTarget: isDiagram
            ? projectedReferenceTargetById.get(
                diagramElementMetadata?.canonicalReference?.entityId ?? "",
              )
            : undefined,
          onExpandReference:
            explorationTargetId && options.onExpandReference
              ? () => options.onExpandReference?.(explorationTargetId)
              : undefined,
          disableLinks:
            options.disableLinks ||
            Boolean(options.editable) ||
            step.id.startsWith("temporary:"),
          isEditable: Boolean(options.editable),
          canStartConnection: false,
          title: step.name,
          summary: getStepSummary(step, summaryMaxLength),
          replacedSummary: currentElement
            ? getStepSummary(currentElement, summaryMaxLength)
            : undefined,
          description: getStepDescription(step),
          handles:
            requiredHandlesByStepId.get(step.id) ?? createEmptyHandleState(),
          isDropTarget: false,
          isHighlighted:
            highlightedStepIds.has(step.id) ||
            options.hoveredNodeId === step.id ||
            highlightedEndpointIds.has(step.id),
          isCreated,
          presentationState,
          diffStatus,
          authoredColor: getAuthoredWorkflowStepColor(step.sections),
          isDiagram,
          diagramRole:
            diagramRole?.label ??
            (diagramElementMetadata
              ? formatDiagramSemanticLabel(diagramElementMetadata.role)
              : undefined),
          diagramRoleKey,
          diagramRoleIcon: diagramElementMetadata
            ? getDiagramRoleIcon(
                diagramElementMetadata.role,
                diagramRole?.notation,
              )
            : undefined,
          diagramNotation: diagramRole?.notation,
          directEntityLinks: arrangeCardEntityLinks(
            directEntityLinksByStepId.get(step.id) ?? [],
            isUpdatedElement,
          ),
          fulfilledByTargets: isDiagram
            ? []
            : (fulfilledByTargetsByStepId.get(step.id) ?? []),
          sizeConfig,
          sizeMode,
          cardSize,
          ...(presentation.kind === "architecture"
            ? {
                architecture: {
                  tier: presentation.tier,
                  colors: getArchitectureCardColors(
                    presentation.tier,
                    diagramRoleKey,
                    diagramRole?.notation,
                  ),
                },
              }
            : {}),
        },
        zIndex:
          highlightedStepIds.has(step.id) ||
          options.hoveredNodeId === step.id ||
          highlightedEndpointIds.has(step.id)
            ? 2
            : 1,
        draggable: options.editable ?? false,
        selectable: options.editable ?? false,
      };
    });

  const maxNodeBottom = nodes.reduce(
    (currentMax, node) =>
      Math.max(currentMax, node.position.y + node.data.cardSize.height),
    sizeConfig.padding + sizeConfig.nodeSize,
  );
  const baseCanvasHeight = maxNodeBottom + sizeConfig.padding;
  const returnLaneSpacing =
    sizeConfig.nodeSize * WORKFLOW_GRAPH_RETURN_EDGE_GUTTER_RATIO;
  const loopEdgeGutter = flowEdges.some(
    (edge) =>
      edge.type === AgentEdgeType.Loop &&
      stepIds.has(edge.sourceNodeId) &&
      stepIds.has(edge.targetNodeId),
  )
    ? returnLaneSpacing
    : 0;
  const flowEdgeGutterHeight =
    returnHandleAssignments.laneCount * returnLaneSpacing + loopEdgeGutter;
  const canvasHeight = baseCanvasHeight + flowEdgeGutterHeight;

  const nodeIds = new Set(nodes.map((node) => node.id));
  const graphEdges: WorkflowGraphModel["edges"] = flowEdges
    .filter(
      (edge) =>
        nodeIds.has(edge.sourceNodeId) && nodeIds.has(edge.targetNodeId),
    )
    .sort(compareLayoutEdges(stepById))
    .map((edge) => {
      const diffStatus = options.diffStatusByEdgeId?.get(edge.id);
      const isCreated =
        diffStatus === "added" ||
        (options.createdEdgeIds?.has(edge.id) ?? false);
      const diffColor =
        diffStatus &&
        isWorkflowGraphDiffPresentation(diffStatus, presentationState)
          ? options.diffEdgeColors?.[diffStatus]
          : undefined;
      const isAddedPresentation = isWorkflowGraphAddedPresentation({
        isCreated,
        diffStatus,
        presentationState,
      });
      const route = getWorkflowEdgeRoute({
        crossBandRouteAssignments,
        edge,
        forwardSourceHandleAssignments,
        localReturnRouteAssignments,
        returnHandleAssignments,
        returnGutterStartY: baseCanvasHeight,
        returnLaneSpacing,
      });
      return {
        id: edge.id,
        source: edge.sourceNodeId,
        target: edge.targetNodeId,
        sourceHandle:
          edge.type === AgentEdgeType.Loop
            ? "loop-source"
            : route.kind === "local-return"
              ? route.side
              : route.kind === "return"
                ? returnHandleAssignments.sourceHandleIdByEdgeId.get(edge.id)
                : (forwardSourceHandleAssignments.handleIdByEdgeId.get(
                    edge.id,
                  ) ?? getSourceHandle(edge)),
        targetHandle:
          edge.type === AgentEdgeType.Loop
            ? "loop-target"
            : route.kind === "local-return"
              ? route.side
              : route.kind === "return"
                ? returnHandleAssignments.targetHandleIdByEdgeId.get(edge.id)
                : route.kind === "cross-band"
                  ? "cross-band-target"
                  : getTargetHandle(edge),
        type: WORKFLOW_FLOW_EDGE_TYPE,
        data: {
          edgeType: edge.type,
          label: getEdgeLabel(edge),
          route,
          isHighlighted:
            edge.id === options.highlightedEdgeId ||
            (options.hoveredNodeId !== undefined &&
              (edge.sourceNodeId === options.hoveredNodeId ||
                edge.targetNodeId === options.hoveredNodeId)),
          isTooltipOpen: edge.id === options.highlightedEdgeId,
          isCreated,
          presentationState,
          diffStatus,
          sizeConfig,
          sizeMode,
          isArchitecture,
        },
        animated: false,
        selectable: options.editable ?? false,
        reconnectable:
          options.editable &&
          (options.reconnectableEdgeIds?.has(edge.id) ?? false),
        markerEnd:
          edge.type === AgentEdgeType.Conditional
            ? undefined
            : {
                type: MarkerType.ArrowClosed,
                width: 16,
                height: 16,
                ...(diffColor
                  ? { color: diffColor }
                  : isAddedPresentation && options.createdEdgeColor
                    ? { color: options.createdEdgeColor }
                    : isArchitecture && options.architectureEdgeColor
                      ? { color: options.architectureEdgeColor }
                      : {}),
              },
        style: {
          ...getEdgeStyle(edge),
          ...(isArchitecture
            ? {
                strokeWidth: ARCHITECTURE_EDGE_WIDTH,
                strokeLinejoin: "miter" as const,
                ...(options.architectureEdgeColor
                  ? { stroke: options.architectureEdgeColor }
                  : {}),
              }
            : {}),
          ...(diffColor ? { stroke: diffColor, opacity: 1 } : {}),
          ...(diffStatus === "deleted" ? { strokeDasharray: "6 4" } : {}),
        },
      };
    });

  return {
    nodes,
    edges: graphEdges,
    canvasHeight,
    layoutMode: wrappedLayout ? "wrapped" : "horizontal",
    ...(preferredLayout && options.preferredLayout
      ? {
          preferredLayout: {
            requested: options.preferredLayout,
            actual: preferredLayout.actual,
            departures: preferredLayout.departures,
          },
        }
      : {}),
  };
};

export const buildCanonicalProjectedGraphPositions = (
  children: readonly ProjectedWorkItem[],
  relationships: readonly ProjectedWorkItemRelationship[],
): ReadonlyMap<string, WorkItemChangeSetPosition> => {
  const seed = children[0] ?? ({} as ProjectedWorkItem);
  const root = {
    ...seed,
    identity: { refType: "temporary", tempId: "__graph_root__" },
    name: "Graph",
    type: "graph",
    sections: [],
    deleted: false,
  } as ProjectedWorkItem;
  // Layout-only: positions never need scope.
  const graphData = projectWorkItemGraph(
    { projectedRoot: root, children, incidentRelationships: relationships },
    null,
  );
  const positionBySurfaceId = new Map(
    buildWorkflowGraphModel(graphData, {
      disableLinks: true,
      sizeMode: DEFAULT_WORKFLOW_GRAPH_SIZE_MODE,
    }).nodes.map((node) => [node.id, node.position]),
  );
  return new Map(
    children.flatMap((child) => {
      const position = positionBySurfaceId.get(
        workItemIdentityKey(child.identity),
      );
      return position ? [[draftIdentityKey(child.identity), position]] : [];
    }),
  );
};

export interface PreferredProjectedGraphPositionResult {
  positions: ReadonlyMap<string, WorkItemChangeSetPosition>;
  actual: PreferredWorkItemGraphShape;
  departures: readonly PreferredLayoutDeparture[];
}

export const buildPreferredProjectedGraphPositionResult = (
  children: readonly ProjectedWorkItem[],
  relationships: readonly ProjectedWorkItemRelationship[],
  preference: PreferredWorkItemGraphShape,
): PreferredProjectedGraphPositionResult => {
  const seed = children[0] ?? ({} as ProjectedWorkItem);
  const root = {
    ...seed,
    identity: { refType: "temporary", tempId: "__graph_root__" },
    name: "Graph",
    type: "graph",
    sections: [],
    deleted: false,
  } as ProjectedWorkItem;
  // Layout-only: positions never need scope.
  const graphData = projectWorkItemGraph(
    { projectedRoot: root, children, incidentRelationships: relationships },
    null,
  );
  const model = buildWorkflowGraphModel(graphData, {
    disableLinks: true,
    sizeMode: DEFAULT_WORKFLOW_GRAPH_SIZE_MODE,
    preferredLayout: preference,
  });
  const positionBySurfaceId = new Map(
    model.nodes
      .filter((node) => node.type === WORKFLOW_STEP_NODE_TYPE)
      .map((node) => [node.id, node.position]),
  );
  const positions = new Map(
    children.flatMap((child) => {
      const position = positionBySurfaceId.get(
        workItemIdentityKey(child.identity),
      );
      return position
        ? [[draftIdentityKey(child.identity), position] as const]
        : [];
    }),
  );
  return {
    positions,
    actual: model.preferredLayout?.actual ?? { rows: 0, columns: 0 },
    departures:
      model.preferredLayout?.departures ??
      (["requested-shape-unattainable"] as const),
  };
};

const WorkflowMentionSkeleton: React.FC<{ mention: EntityMention }> = ({
  mention,
}) => (
  <Box
    data-testid="workflow-inline-diagram-loading"
    data-workflow-id={mention.entityId}
    sx={{
      display: "block",
      border: (theme) => `1px solid ${theme.palette.divider}`,
      borderRadius: 1,
      p: 1.5,
      my: 1,
      bgcolor: "background.paper",
    }}
  >
    <Stack
      direction="row"
      spacing={1}
      alignItems="center"
      sx={{ mb: 1, display: "flex" }}
    >
      <Skeleton variant="circular" width={22} height={22} />
      <Skeleton variant="text" width={180} />
    </Stack>
    <Stack spacing={1} sx={{ display: "flex" }}>
      <Skeleton variant="rounded" height={56} />
      <Skeleton variant="rounded" height={56} width="82%" />
    </Stack>
  </Box>
);

const WorkflowMentionPlaceholder: React.FC<{ mention: EntityMention }> = ({
  mention,
}) => (
  <Box
    data-testid="workflow-inline-diagram-placeholder"
    data-workflow-id={mention.entityId}
    aria-hidden="true"
    sx={{
      display: "block",
      width: "100%",
      height: WORKFLOW_GRAPH_MIN_VIEWPORT_HEIGHT,
      minHeight: WORKFLOW_GRAPH_MIN_VIEWPORT_HEIGHT,
      maxHeight: WORKFLOW_GRAPH_MIN_VIEWPORT_HEIGHT,
      border: (theme) => `1px solid ${theme.palette.divider}`,
      borderRadius: 1,
      my: 1,
      bgcolor: "background.paper",
    }}
  />
);

const WorkflowMentionUnavailable: React.FC<{ mention: EntityMention }> = ({
  mention,
}) => (
  <Box
    data-testid="workflow-inline-diagram-unavailable"
    data-workflow-id={mention.entityId}
    sx={{
      display: "block",
      border: (theme) => `1px solid ${theme.palette.divider}`,
      borderRadius: 1,
      p: 1.5,
      my: 1,
      bgcolor: "background.paper",
    }}
  >
    <Stack
      direction="row"
      spacing={1}
      alignItems="center"
      sx={{ display: "flex" }}
    >
      <AccountTreeIcon color="disabled" sx={{ fontSize: 20 }} />
      <Stack spacing={0.25}>
        <Typography component="span" variant="subtitle2" fontWeight={700}>
          {mention.entityName}
        </Typography>
        <Typography component="span" variant="body2" color="text.secondary">
          Workflow graph unavailable
        </Typography>
      </Stack>
    </Stack>
  </Box>
);

const WorkflowGraphUnavailable: React.FC = () => (
  <Box
    data-testid="workflow-inline-diagram-unavailable"
    sx={{
      display: "block",
      border: (theme) => `1px solid ${theme.palette.divider}`,
      borderRadius: 1,
      p: 1.5,
      my: 1,
      bgcolor: "background.paper",
    }}
  >
    <Stack direction="row" spacing={1} alignItems="center">
      <AccountTreeIcon color="disabled" sx={{ fontSize: 20 }} />
      <Typography variant="body2" color="text.secondary">
        Workflow graph unavailable
      </Typography>
    </Stack>
  </Box>
);

const WorkflowFulfillmentTargetRow: React.FC<{
  target: WorkflowFulfillmentTargetData;
  disableLinks: boolean;
}> = ({ target, disableLinks }) => (
  <Box
    data-testid="workflow-inline-fulfilled-target"
    data-target-id={target.id}
    sx={{ minWidth: 0 }}
  >
    {disableLinks ? (
      <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
        {target.title}
      </Typography>
    ) : (
      <MentionBadgeInner
        mention={{
          entityType: "task",
          entityId: target.id,
          entityName: target.title,
        }}
      />
    )}
  </Box>
);

const WorkflowFulfillmentTooltipContent: React.FC<{
  disableLinks: boolean;
  description: string;
  sizeConfig: WorkflowGraphSizeConfig;
  sizeMode: WorkflowGraphSizeMode;
  title: string;
  targets: WorkflowFulfillmentTargetData[];
}> = ({ description, disableLinks, sizeConfig, sizeMode, title, targets }) => (
  <Stack
    data-testid="workflow-inline-fulfilled-details"
    data-workflow-graph-size={sizeMode}
    spacing={1}
    sx={{
      minWidth: sizeConfig.tooltipMinWidth,
      maxWidth: sizeConfig.tooltipMaxWidth,
      py: 0.5,
    }}
  >
    <Typography variant="body2" sx={{ fontWeight: 700, lineHeight: 1.35 }}>
      {title}
    </Typography>
    {description ? (
      <Typography
        variant="body2"
        sx={{
          fontSize: sizeMode === "small" ? "0.8125rem" : "0.875rem",
          lineHeight: 1.45,
          overflowWrap: "anywhere",
          whiteSpace: "pre-wrap",
        }}
      >
        {renderInlineMentions(description, "minimal", { disableLinks })}
      </Typography>
    ) : null}
    {targets.length > 0 ? (
      <>
        <Typography variant="caption" sx={{ fontWeight: 700 }}>
          Fulfilled by
        </Typography>
        {targets.map((target) => (
          <WorkflowFulfillmentTargetRow
            key={target.id}
            target={target}
            disableLinks={disableLinks}
          />
        ))}
      </>
    ) : null}
  </Stack>
);

const getWorkflowStepCardSx = (
  disableLinks: boolean,
  isDropTarget: boolean,
  isHighlighted: boolean,
  isCreated: boolean,
  diffStatus: WorkflowGraphDiffStatus | undefined,
  presentationState: WorkflowGraphPresentationState,
  authoredColor: string | undefined,
  sizeConfig: WorkflowGraphSizeConfig,
  notation: DiagramElementRoleDefinition["notation"] | undefined,
  contentInsets: DiagramCardGeometry["content"] | undefined,
  architecture: ArchitectureCardStyle | undefined,
  sizeMode: WorkflowGraphSizeMode,
): SxProps<Theme> => {
  if (architecture) {
    return getArchitectureCardSx({
      disableLinks,
      isDropTarget,
      isHighlighted,
      isCreated,
      diffStatus,
      presentationState,
      notation,
      contentInsets,
      colors: architecture.colors,
      sizeMode,
    });
  }
  const hasCreatedPresentation = isWorkflowGraphAddedPresentation({
    isCreated,
    diffStatus,
    presentationState,
  });
  const hasDiffPresentation = isWorkflowGraphDiffPresentation(
    diffStatus,
    presentationState,
  );
  const hasSuccessPresentation =
    hasCreatedPresentation || (hasDiffPresentation && diffStatus !== "deleted");
  const isFrame = notation === "frame";
  const hasThickBorder =
    isHighlighted ||
    isDropTarget ||
    hasCreatedPresentation ||
    hasDiffPresentation;
  // A double border needs three pixels before it reads as two lines.
  const borderWidth = (isFrame ? 2 : 0) + (hasThickBorder ? 2 : 1);
  const padding = contentInsets
    ? [
        contentInsets.top,
        contentInsets.side,
        contentInsets.bottom,
        contentInsets.side,
      ]
        .map((inset) => `${inset - borderWidth}px`)
        .join(" ")
    : sizeConfig.cardPadding;
  return {
    display: "block",
    position: "relative",
    zIndex: isHighlighted ? 1 : 0,
    width: "100%",
    height: "100%",
    boxSizing: "border-box",
    border: (theme) =>
      `${borderWidth}px solid ${
        isHighlighted || isDropTarget
          ? theme.palette.primary.main
          : diffStatus === "deleted"
            ? theme.palette.error.main
            : hasSuccessPresentation
              ? theme.palette.success.main
              : authoredColor
                ? authoredColor
                : isFrame
                  ? theme.palette.grey[500]
                  : theme.palette.mode === "dark"
                    ? theme.palette.grey[700]
                    : theme.palette.grey[300]
      }`,
    borderRadius: notation === "cylinder" ? "45% / 12%" : 1,
    borderStyle: isFrame ? "double" : "solid",
    bgcolor: (theme) =>
      isHighlighted
        ? theme.palette.background.paper
        : isDropTarget
          ? alpha(
              theme.palette.primary.main,
              theme.palette.mode === "dark" ? 0.22 : 0.1,
            )
          : diffStatus === "deleted"
            ? alpha(
                theme.palette.error.main,
                theme.palette.mode === "dark" ? 0.22 : 0.1,
              )
            : hasSuccessPresentation
              ? alpha(
                  theme.palette.success.main,
                  theme.palette.mode === "dark" ? 0.22 : 0.1,
                )
              : authoredColor
                ? alpha(
                    authoredColor,
                    theme.palette.mode === "dark" ? 0.22 : 0.1,
                  )
                : theme.palette.mode === "dark"
                  ? theme.palette.grey[800]
                  : theme.palette.common.white,
    boxShadow: (theme) =>
      isHighlighted || isDropTarget
        ? `0 0 0 2px ${alpha(theme.palette.primary.main, 0.24)}, ${
            theme.shadows[1]
          }`
        : diffStatus === "deleted"
          ? `0 0 0 2px ${alpha(theme.palette.error.main, 0.2)}, ${
              theme.shadows[1]
            }`
          : hasSuccessPresentation
            ? `0 0 0 2px ${alpha(theme.palette.success.main, 0.2)}, ${
                theme.shadows[1]
              }`
            : "none",
    color: "text.primary",
    p: padding,
    overflow: "hidden",
    cursor: disableLinks ? "default" : "pointer",
    pointerEvents: "all",
    textDecoration: "none",
    ...(disableLinks
      ? {}
      : {
          transition:
            "border-color 120ms ease, box-shadow 120ms ease, background-color 120ms ease",
          "&:hover": {
            borderColor: isHighlighted ? "primary.dark" : "primary.main",
            boxShadow: (theme) =>
              isHighlighted
                ? `0 0 0 2px ${alpha(theme.palette.primary.main, 0.32)}, ${
                    theme.shadows[2]
                  }`
                : theme.shadows[1],
            textDecoration: "none",
          },
          "&:focus-visible": {
            outline: "none",
            borderColor: isHighlighted ? "primary.dark" : "primary.main",
            boxShadow: (theme) => `0 0 0 2px ${theme.palette.primary.main}`,
          },
          "[data-interaction-state='hovering'] &": {
            borderColor: isHighlighted ? "primary.dark" : "primary.main",
            boxShadow: (theme) =>
              isHighlighted
                ? `0 0 0 2px ${alpha(theme.palette.primary.main, 0.32)}, ${
                    theme.shadows[2]
                  }`
                : theme.shadows[1],
          },
          "[data-interaction-state='menuOpen'] &": {
            borderColor: "primary.dark",
            boxShadow: (theme) => `0 0 0 2px ${theme.palette.primary.main}`,
          },
        }),
  };
};

/**
 * A solid, role-colored Architecture block. A highlight border would vanish on
 * a blue block, so highlight, selection and hover draw an offset outer ring.
 */
const getArchitectureCardSx = ({
  disableLinks,
  isDropTarget,
  isHighlighted,
  isCreated,
  diffStatus,
  presentationState,
  notation,
  contentInsets,
  colors,
  sizeMode,
}: {
  disableLinks: boolean;
  isDropTarget: boolean;
  isHighlighted: boolean;
  isCreated: boolean;
  diffStatus: WorkflowGraphDiffStatus | undefined;
  presentationState: WorkflowGraphPresentationState;
  notation: DiagramElementRoleDefinition["notation"] | undefined;
  contentInsets: DiagramCardGeometry["content"] | undefined;
  colors: ArchitectureCardColors;
  sizeMode: WorkflowGraphSizeMode;
}): SxProps<Theme> => {
  const hasSuccessPresentation =
    isWorkflowGraphAddedPresentation({
      isCreated,
      diffStatus,
      presentationState,
    }) ||
    (isWorkflowGraphDiffPresentation(diffStatus, presentationState) &&
      diffStatus !== "deleted");
  const isFrame = notation === "frame";
  const isCylinder = notation === "cylinder";
  const hasDiffBorder = diffStatus === "deleted" || hasSuccessPresentation;
  const borderWidth = isFrame ? 3 : hasDiffBorder ? 2 : 1;
  const padding = contentInsets
    ? [
        contentInsets.top,
        contentInsets.side,
        contentInsets.bottom,
        contentInsets.side,
      ]
        .map((inset) => `${inset - borderWidth}px`)
        .join(" ")
    : 0;
  const ring = (color: string) => ({
    outline: `2px solid ${color}`,
    outlineOffset: "2px",
  });

  return {
    display: "block",
    position: "relative",
    zIndex: isHighlighted ? 1 : 0,
    width: "100%",
    height: "100%",
    boxSizing: "border-box",
    border: (theme) =>
      `${borderWidth}px ${
        isFrame ? "double" : colors.dashedBorder ? "dashed" : "solid"
      } ${
        diffStatus === "deleted"
          ? theme.palette.error.main
          : hasSuccessPresentation
            ? theme.palette.success.main
            : isFrame || colors.dashedBorder
              ? alpha(ARCHITECTURE_TEXT_COLOR, 0.8)
              : colors.fill
      }`,
    borderRadius: isCylinder
      ? "45% / 12%"
      : `${ARCHITECTURE_CARD_RADIUS[sizeMode]}px`,
    // The cap is the cylinder's top ellipse, drawn in the lighter blue.
    background:
      isCylinder && colors.cap
        ? `radial-gradient(ellipse 50% 12% at 50% 12%, ${colors.cap} 98%, ${colors.fill} 100%)`
        : colors.fill,
    ...(isHighlighted || isDropTarget
      ? {
          outline: "2px solid",
          outlineColor: "primary.main",
          outlineOffset: "2px",
        }
      : {}),
    color: ARCHITECTURE_TEXT_COLOR,
    p: padding,
    overflow: "hidden",
    cursor: disableLinks ? "default" : "pointer",
    pointerEvents: "all",
    textDecoration: "none",
    ...(disableLinks
      ? {}
      : {
          transition: "outline-color 120ms ease",
          "&:hover": {
            textDecoration: "none",
            ...(isHighlighted || isDropTarget ? {} : ring("transparent")),
            outlineColor: (theme: Theme) =>
              alpha(theme.palette.primary.main, 0.6),
          },
          "&:focus-visible": {
            ...ring("transparent"),
            outlineColor: "primary.main",
          },
          "[data-interaction-state='hovering'] &": {
            ...ring("transparent"),
            outlineColor: (theme: Theme) =>
              alpha(theme.palette.primary.main, 0.6),
          },
          "[data-interaction-state='menuOpen'] &": {
            ...ring("transparent"),
            outlineColor: "primary.dark",
          },
        }),
  };
};

const WorkflowStepCardContent: React.FC<{
  data: WorkflowStepNodeData;
  screen: DiagramElementScreenState;
  screenLayout: ReturnType<typeof useDiagramScreenLayout>;
  /** Height the plain Diagram card keeps clear for its bottom icon row. */
  rowReserve: number;
}> = ({ data, screen, screenLayout, rowReserve }) => {
  const theme = useTheme();
  const {
    hasLeftSourceHandle,
    hasLeftTargetHandle,
    hasRightSourceHandle,
    hasRightTargetHandle,
    forwardSourceHandleIds,
    hasLoopSourceHandle,
    hasLoopTargetHandle,
    hasCrossBandTargetHandle,
    returnSourceHandleIds,
    returnTargetHandleIds,
  } = data.handles;
  const fulfilledByCount = data.fulfilledByTargets.length;
  const { sizeConfig } = data;
  const DiagramRoleIcon = data.diagramRoleIcon;
  const diagramRoleIconTestId =
    data.diagramRoleKey === "PERSON"
      ? "diagram-element-person-icon"
      : data.diagramRoleKey === "AGENT"
        ? "diagram-element-agent-icon"
        : data.diagramRoleKey === "START"
          ? "diagram-element-start-icon"
          : data.diagramRoleKey === "END"
            ? "diagram-element-end-icon"
            : data.diagramRoleKey === "UI_START"
              ? "diagram-element-ui-start-icon"
              : undefined;
  const highlightTextColor = getWorkflowGraphHighlightTextColor(theme);
  const showsScreen = screen.kind === "loading" || screen.kind === "ready";
  // The role icon sits at the screen's own upper-left corner, not the card's.
  // Offsets are relative to the card's padding box, inside its 1px border.
  const roleIconOffset =
    screen.kind === "ready"
      ? (() => {
          const placement = getDiagramScreenPlacement(
            data.cardSize.width,
            screen,
          );
          return { top: placement.top - 1 + 6, left: placement.left - 1 + 6 };
        })()
      : { top: 6, left: 6 };
  // A reference's open control covers its icon and carries the tooltip.
  const isCoveredByReferenceControl =
    data.diagramRoleKey === "DIAGRAM_REFERENCE" && Boolean(data.referenceIcon);
  const roleIcon =
    data.isDiagram && DiagramRoleIcon ? (
      <Tooltip
        title={data.diagramRole ?? "Diagram element"}
        arrow
        disableHoverListener={isCoveredByReferenceControl}
      >
        <Box
          component="span"
          role="img"
          aria-label={`${data.diagramRole ?? "Generic"} role`}
          data-testid="diagram-element-role-icon"
          sx={{
            display: "inline-flex",
            flexShrink: 0,
            opacity: isCoveredByReferenceControl ? 0 : 1,
            // Over a screen the icon floats; on the plain card it starts the
            // title row.
            ...(showsScreen
              ? {
                  position: "absolute",
                  top: roleIconOffset.top,
                  left: roleIconOffset.left,
                  zIndex: 1,
                }
              : {}),
          }}
        >
          <DiagramRoleIconBadge
            Icon={DiagramRoleIcon}
            iconTestId={diagramRoleIconTestId}
            onSolid={Boolean(data.architecture) && !showsScreen}
            roleKey={data.diagramRoleKey}
          />
        </Box>
      </Tooltip>
    ) : null;
  // Architecture connectors start at the block's outer edge with no stub. Both
  // React Flow stylesheets can be loaded, so the offset and transform are set
  // here rather than left to whichever loads last.
  const forwardSourceHandleStyle = data.architecture
    ? { right: -1, transform: "translate(0, -50%)", opacity: 0 }
    : {
        right: -7,
        width: 14,
        height: 2,
        border: 0,
        borderRadius: 0,
        background: theme.palette.divider,
      };

  return (
    <>
      {data.canStartConnection && (
        <Box
          role="button"
          aria-label={`Start connection from ${data.title}`}
          tabIndex={0}
          data-testid="workflow-step-start-connection"
          sx={{
            position: "absolute",
            right: -12,
            top: "50%",
            transform: "translateY(-50%)",
            width: 24,
            height: 24,
            zIndex: 1,
          }}
        >
          <Handle
            id="new-connection"
            type="source"
            position={Position.Right}
            isConnectable
            style={{
              inset: 0,
              transform: "none",
              width: 24,
              height: 24,
              borderRadius: "25%",
              border: `2px solid ${theme.palette.background.paper}`,
              background: theme.palette.primary.main,
            }}
          />
        </Box>
      )}
      {hasLeftSourceHandle && (
        <Handle
          id="left"
          type="source"
          position={Position.Left}
          isConnectable={false}
        />
      )}
      {hasLeftTargetHandle && (
        <Handle
          id="left"
          type="target"
          position={Position.Left}
          isConnectable={false}
        />
      )}
      {forwardSourceHandleIds.length > 0
        ? forwardSourceHandleIds.map((handleId, index) => (
            <Handle
              key={handleId}
              id={handleId}
              type="source"
              position={Position.Right}
              isConnectable={false}
              style={{
                top: `${
                  ((index + 1) / (forwardSourceHandleIds.length + 1)) * 100
                }%`,
                ...forwardSourceHandleStyle,
              }}
            />
          ))
        : hasRightSourceHandle && (
            <Handle
              id="right"
              type="source"
              position={Position.Right}
              isConnectable={false}
              style={forwardSourceHandleStyle}
            />
          )}
      {hasRightTargetHandle && (
        <Handle
          id="right"
          type="target"
          position={Position.Right}
          isConnectable={false}
        />
      )}
      {hasLoopSourceHandle && (
        <Handle
          id="loop-source"
          type="source"
          position={Position.Bottom}
          isConnectable={false}
          style={{ left: "35%" }}
        />
      )}
      {hasLoopTargetHandle && (
        <Handle
          id="loop-target"
          type="target"
          position={Position.Bottom}
          isConnectable={false}
          style={{ left: "65%" }}
        />
      )}
      {hasCrossBandTargetHandle && (
        <Handle
          id="cross-band-target"
          type="target"
          position={Position.Top}
          isConnectable={false}
        />
      )}
      {returnSourceHandleIds.map((handleId, index) => (
        <Handle
          key={handleId}
          id={handleId}
          type="source"
          position={Position.Bottom}
          isConnectable={false}
          style={{
            left: `${
              ((index + 1) / (returnSourceHandleIds.length + 1)) * 100
            }%`,
          }}
        />
      ))}
      {returnTargetHandleIds.map((handleId, index) => (
        <Handle
          key={handleId}
          id={handleId}
          type="target"
          position={Position.Bottom}
          isConnectable={false}
          style={{
            left: `${
              ((index + 1) / (returnTargetHandleIds.length + 1)) * 100
            }%`,
          }}
        />
      ))}
      {showsScreen ? roleIcon : null}
      {showsScreen ? (
        <DiagramElementScreenBody
          state={screen}
          layout={screenLayout}
          title={data.title}
          titleFontSize={sizeConfig.titleFontSize}
          titleColor={
            data.isHighlighted ? highlightTextColor : theme.palette.text.primary
          }
          organizationId={data.organizationId}
          projectId={data.projectId}
        />
      ) : data.isDiagram ? (
        <DiagramElementCardFace
          roleIcon={roleIcon}
          title={data.title}
          summary={
            data.replacedSummary === undefined ? (
              renderInlineMentions(data.summary, "minimal", {
                disableLinks: data.disableLinks,
              })
            ) : (
              <DiagramElementChangedSummary
                replacedSummary={data.replacedSummary}
                summary={data.summary}
                disableLinks={data.disableLinks}
                onSolid={Boolean(data.architecture)}
              />
            )
          }
          textColor={
            data.architecture
              ? ARCHITECTURE_TEXT_COLOR
              : data.isHighlighted
                ? highlightTextColor
                : undefined
          }
          titleFontFamily={
            data.architecture?.tier === "code"
              ? ARCHITECTURE_MONOSPACE_FONT
              : undefined
          }
          text={getDiagramCardText(data.sizeMode, data.architecture?.tier)}
          isSmall={data.sizeMode === "small"}
          isScreenUnavailable={screen.kind === "unavailable"}
          bottomReserve={rowReserve}
        />
      ) : (
        <Stack
          spacing={0.5}
          sx={{
            height: "100%",
            minHeight: 0,
            boxSizing: "border-box",
            // The link strip (24px icons, 4px inset from the frame) overlays
            // the card bottom, so reserve its full height regardless of the
            // card's own padding.
            pb:
              data.directEntityLinks.length > 0
                ? "28px"
                : fulfilledByCount > 0
                  ? 3
                  : 0,
          }}
        >
          {data.diagramRole ? (
            <Typography
              variant="caption"
              data-testid="diagram-element-role"
              sx={{
                color: "text.secondary",
                fontSize: "0.625rem",
                lineHeight: 1,
              }}
            >
              {data.diagramRole}
            </Typography>
          ) : null}
          <Typography
            data-testid="workflow-inline-step-title"
            variant="body2"
            fontWeight={700}
            sx={{
              color: data.isHighlighted ? highlightTextColor : "text.primary",
              fontSize: sizeConfig.titleFontSize,
              lineHeight: 1.25,
              minHeight: sizeConfig.titleMinHeight,
              flexShrink: 0,
              overflow: "hidden",
              whiteSpace: "normal",
              display: "-webkit-box",
              overflowWrap: "anywhere",
              WebkitLineClamp: sizeConfig.titleLineClamp,
              WebkitBoxOrient: "vertical",
            }}
          >
            {data.title}
          </Typography>
          {data.summary && (
            <Typography
              data-testid="workflow-inline-step-summary"
              variant="body2"
              color={data.isHighlighted ? highlightTextColor : "text.secondary"}
              sx={{
                fontSize: sizeConfig.summaryFontSize,
                lineHeight: 1.35,
                minHeight: 0,
                overflow: "hidden",
                whiteSpace: "normal",
                display: "-webkit-box",
                overflowWrap: "anywhere",
                WebkitLineClamp: sizeConfig.summaryLineClamp,
                WebkitBoxOrient: "vertical",
              }}
            >
              {renderInlineMentions(data.summary, "minimal", {
                disableLinks: data.disableLinks,
              })}
            </Typography>
          )}
        </Stack>
      )}
      {fulfilledByCount > 0 ? (
        <Box
          data-testid="workflow-inline-fulfilled-count"
          data-fulfilled-count={fulfilledByCount}
          sx={{
            position: "absolute",
            left: 8,
            bottom: 8,
            width: WORKFLOW_FULFILLED_COUNT_SIZE,
            height: WORKFLOW_FULFILLED_COUNT_SIZE,
            borderRadius: "50%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            border: (theme) => `1px solid ${theme.palette.info.dark}`,
            bgcolor: (theme) => theme.palette.info.main,
            color: (theme) => theme.palette.info.contrastText,
            boxShadow: (theme) => theme.shadows[1],
            fontSize: 12,
            fontWeight: 700,
            lineHeight: 1,
          }}
        >
          {fulfilledByCount}
        </Box>
      ) : null}
    </>
  );
};

const WorkflowStepNode = memo(
  ({
    id,
    data,
  }: NodeProps<Node<WorkflowStepNodeData, typeof WORKFLOW_STEP_NODE_TYPE>>) => {
    const hasTooltipContent =
      Boolean(data.description) || data.fulfilledByTargets.length > 0;
    // React Flow measures handles only on mount; edges attached to handles
    // added later (layout or routing changes) are otherwise silently dropped.
    const updateNodeInternals = useUpdateNodeInternals();
    const handleSignature = JSON.stringify(data.handles);
    useEffect(() => {
      updateNodeInternals(id);
    }, [handleSignature, id, updateNodeInternals]);
    // Content arriving later fills the fixed card footprint; it never feeds
    // back into node data, layout, or positions.
    // Screens fit the card's shorter side, so a wide Architecture block keeps
    // the screen's proportions.
    const screenLayout = useDiagramScreenLayout({
      ...data.sizeConfig,
      nodeSize: Math.min(data.cardSize.width, data.cardSize.height),
    });
    const screen = useDiagramElementScreen({
      canonicalReference: data.isDiagram ? data.canonicalReference : undefined,
      organizationId: data.organizationId,
      projectId: data.projectId,
      projectedTarget: data.projectedReferenceTarget,
      layout: screenLayout,
    });
    const screenPlacement =
      screen.kind === "ready"
        ? getDiagramScreenPlacement(data.cardSize.width, screen)
        : undefined;
    const screenInset = screenPlacement
      ? {
          left: screenPlacement.left + 4,
          bottom:
            data.cardSize.height -
            (screenPlacement.top + screenPlacement.height) +
            4,
        }
      : undefined;
    const showsScreen = screen.kind === "loading" || screen.kind === "ready";
    const diagramGeometry = data.isDiagram
      ? getDiagramCardGeometry(
          data.sizeMode,
          data.cardSize,
          data.diagramNotation,
          data.architecture?.tier,
        )
      : undefined;
    // A changed Diagram element keeps its ordinary colors; only what changed
    // on it is emphasized. Workflow steps still mark the whole card.
    const cardDiffStatus =
      data.isDiagram && data.diffStatus === "changed"
        ? undefined
        : data.diffStatus;
    // Mockup screens keep their own surface; only plain blocks are solid.
    const architecture = showsScreen ? undefined : data.architecture;
    // Layout of the plain Diagram card; screens and workflow steps keep their
    // own.
    const cardGeometry = showsScreen ? undefined : diagramGeometry;
    const isDiagramReference = data.diagramRoleKey === "DIAGRAM_REFERENCE";
    const openableReference =
      !isDiagramReference && !data.disableLinks
        ? data.canonicalReference
        : undefined;
    const hasBottomRow =
      data.directEntityLinks.length > 0 || Boolean(openableReference);
    const rowReserve =
      cardGeometry && hasBottomRow ? getDiagramCardRowReserve(cardGeometry) : 0;

    return (
      <Box>
        <Tooltip
          title={
            <WorkflowFulfillmentTooltipContent
              disableLinks={data.disableLinks}
              sizeConfig={data.sizeConfig}
              sizeMode={data.sizeMode}
              title={data.title}
              description={data.description}
              targets={data.fulfilledByTargets}
            />
          }
          arrow
          placement="top"
          disableHoverListener={!hasTooltipContent}
          slotProps={{
            tooltip: {
              sx: {
                maxWidth: data.sizeConfig.tooltipMaxWidth,
                p: 1.25,
              },
            },
          }}
        >
          <Box
            className={data.isEditable ? undefined : "nodrag nopan"}
            tabIndex={
              data.disableLinks && data.onExpandReference ? 0 : undefined
            }
            onFocus={data.onSelectReference}
            onContextMenuCapture={
              data.onExpandReference
                ? (event) => {
                    event.preventDefault();
                    data.onSelectReference?.();
                  }
                : undefined
            }
            onKeyDown={(event) => {
              if (
                event.key === "ContextMenu" ||
                (event.shiftKey && event.key === "F10")
              ) {
                event.preventDefault();
                data.onSelectReference?.();
              }
            }}
            onMouseEnter={() => data.onNodeHover?.(id)}
            onMouseLeave={() => data.onNodeHover?.(undefined)}
            data-testid="workflow-inline-step-frame"
            data-workflow-graph-size={data.sizeMode}
            data-diagram-role={data.diagramRole}
            data-diagram-notation={data.diagramNotation}
            data-diagram-presentation={
              data.architecture ? "architecture" : "default"
            }
            sx={{
              width: data.cardSize.width,
              height: data.cardSize.height,
              pointerEvents: "all",
              "& > [data-testid='interaction-component']": {
                display: "block",
                width: "100%",
                height: "100%",
              },
              position: "relative",
            }}
          >
            {data.disableLinks ? (
              <Box
                className={data.isEditable ? undefined : "nodrag nopan"}
                data-testid="workflow-inline-step"
                data-step-id={data.entityId}
                data-step-drop-target={String(data.isDropTarget)}
                data-step-highlighted={String(data.isHighlighted)}
                data-step-created={String(data.isCreated)}
                data-step-diff={data.diffStatus ?? "unchanged"}
                data-step-presentation={data.presentationState}
                data-links-disabled="true"
                data-diagram-role={data.diagramRole}
                data-diagram-notation={data.diagramNotation}
                sx={getWorkflowStepCardSx(
                  true,
                  data.isDropTarget,
                  data.isHighlighted,
                  data.isCreated,
                  cardDiffStatus,
                  data.presentationState,
                  data.authoredColor,
                  data.sizeConfig,
                  data.diagramNotation,
                  cardGeometry?.content,
                  architecture,
                  data.sizeMode,
                )}
              >
                <WorkflowStepCardContent
                  data={data}
                  screen={screen}
                  screenLayout={screenLayout}
                  rowReserve={rowReserve}
                />
              </Box>
            ) : (
              <InteractionComponent
                entityId={data.entityId}
                entityType={data.entityType}
                entitySubtype={data.entitySubtype}
                entityTitle={data.entityTitle}
                organizationId={data.organizationId}
                projectId={data.projectId}
                hasProposalSupport
                draggable={false}
                showIndicator={false}
                idScope={WORKFLOW_GRAPH_INTERACTION_SCOPE}
              >
                <Box
                  className="nodrag nopan"
                  component={RouterLink}
                  to={data.href}
                  data-testid="workflow-inline-step"
                  data-step-id={data.entityId}
                  data-step-drop-target={String(data.isDropTarget)}
                  data-step-highlighted={String(data.isHighlighted)}
                  data-step-created={String(data.isCreated)}
                  data-step-diff={data.diffStatus ?? "unchanged"}
                  data-step-presentation={data.presentationState}
                  data-links-disabled="false"
                  data-diagram-role={data.diagramRole}
                  data-diagram-notation={data.diagramNotation}
                  sx={getWorkflowStepCardSx(
                    false,
                    data.isDropTarget,
                    data.isHighlighted,
                    data.isCreated,
                    cardDiffStatus,
                    data.presentationState,
                    data.authoredColor,
                    data.sizeConfig,
                    data.diagramNotation,
                    cardGeometry?.content,
                    architecture,
                    data.sizeMode,
                  )}
                >
                  <WorkflowStepCardContent
                    data={data}
                    screen={screen}
                    screenLayout={screenLayout}
                    rowReserve={rowReserve}
                  />
                </Box>
              </InteractionComponent>
            )}
            <WorkflowGraphDirectEntityLinkStrip
              links={data.directEntityLinks}
              organizationId={data.organizationId}
              projectId={data.projectId}
              inset={
                cardGeometry
                  ? {
                      left: cardGeometry.row.side,
                      bottom: cardGeometry.row.bottom,
                    }
                  : screenInset
              }
              buttonSize={
                cardGeometry ? DIAGRAM_CARD_ICON_BUTTON_SIZE : undefined
              }
              onSolid={Boolean(architecture)}
              maxWidth={
                cardGeometry
                  ? getDiagramCardLinkStripWidth(
                      cardGeometry,
                      data.cardSize.width,
                      Boolean(openableReference),
                    )
                  : undefined
              }
            />
            {isDiagramReference && data.referenceIcon && diagramGeometry ? (
              <DiagramReferenceActions
                Icon={data.referenceIcon}
                roleLabel={data.diagramRole ?? "Diagram reference"}
                position={{
                  top: diagramGeometry.content.top,
                  left: diagramGeometry.content.side,
                }}
                href={
                  !data.disableLinks &&
                  data.canonicalReference?.entityType ===
                    TargetEntityType.Task &&
                  !data.canonicalReference.entityId.startsWith("temporary:")
                    ? getPathService().task({
                        projectId: data.projectId,
                        taskId: data.canonicalReference.entityId,
                      })
                    : undefined
                }
                selected={Boolean(data.referenceSelected)}
                onExplore={data.onExpandReference}
              />
            ) : null}
            {openableReference ? (
              <Box
                className="nodrag nopan"
                sx={
                  screenPlacement
                    ? {
                        // Over the screen's upper-right corner, so the name
                        // below it stays readable.
                        position: "absolute",
                        top: screenPlacement.top + 4,
                        right:
                          data.cardSize.width -
                          (screenPlacement.left + screenPlacement.width) +
                          4,
                        zIndex: 3,
                        bgcolor: "background.paper",
                        border: (theme) => `1px solid ${theme.palette.divider}`,
                        borderRadius: 1,
                      }
                    : {
                        position: "absolute",
                        right: cardGeometry?.row.side,
                        bottom: cardGeometry?.row.bottom,
                        zIndex: 3,
                        lineHeight: 0,
                      }
                }
              >
                <Tooltip title="Open reference">
                  <IconButton
                    size="small"
                    component={RouterLink}
                    to={
                      openableReference.entityType === TargetEntityType.Task
                        ? getPathService().task({
                            projectId: data.projectId,
                            taskId: openableReference.entityId,
                          })
                        : getPathService().service({
                            projectId: data.projectId,
                            serviceId: openableReference.entityId,
                          })
                    }
                    aria-label="Open reference"
                    data-testid="diagram-reference-open"
                    sx={
                      cardGeometry
                        ? {
                            width: DIAGRAM_CARD_ICON_BUTTON_SIZE,
                            height: DIAGRAM_CARD_ICON_BUTTON_SIZE,
                            p: 0,
                            ...(architecture
                              ? { color: ARCHITECTURE_TEXT_COLOR }
                              : {}),
                          }
                        : undefined
                    }
                  >
                    <OpenInNewIcon sx={{ fontSize: "1rem" }} />
                  </IconButton>
                </Tooltip>
              </Box>
            ) : null}
          </Box>
        </Tooltip>
        {data.referenceReviewControl ? (
          <Box
            className="nodrag nopan"
            data-testid="journey-screen-review-controls"
            sx={{ width: data.cardSize.width, pt: 1 }}
          >
            {data.referenceReviewControl}
          </Box>
        ) : null}
      </Box>
    );
  },
);

WorkflowStepNode.displayName = "WorkflowStepNode";

const workflowNodeTypes = {
  [WORKFLOW_STEP_NODE_TYPE]: WorkflowStepNode,
} as const;

const workflowEdgeTypes = {
  [WORKFLOW_FLOW_EDGE_TYPE]: WorkflowFlowEdge,
} as const;

const getGraphTestIdPrefix = (
  variant: WorkflowGraphSurfaceVariant,
): "workflow-inline-diagram" | "workflow-fullscreen-diagram" =>
  variant === "fullscreen"
    ? "workflow-fullscreen-diagram"
    : "workflow-inline-diagram";

const WorkflowGraphTitle: React.FC<WorkflowGraphTitleProps> = ({
  graphData,
  testId,
  workflowHref,
}) => (
  <Typography
    variant="subtitle2"
    fontWeight={700}
    component={workflowHref ? RouterLink : "span"}
    to={workflowHref}
    data-testid={testId}
    data-entity-id={graphData.workflow.id}
    data-entity-type="workflow"
    data-entity-subtype={graphData.workflow.type}
    className="nodrag nopan"
    sx={{
      minWidth: 0,
      color: workflowHref ? "primary.main" : "text.primary",
      textDecoration: "none",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
      ...(workflowHref
        ? {
            "&:hover": { textDecoration: "underline" },
            "&:focus-visible": {
              outline: (theme) => `2px solid ${theme.palette.primary.main}`,
              outlineOffset: 2,
            },
          }
        : {}),
    }}
  >
    {graphData.workflow.name}
  </Typography>
);

const WorkflowGraphControls: React.FC<{
  disabled: boolean;
  graphSizeMode: WorkflowGraphSizeMode;
  /** Off where node size and spacing are fixed, as in a Sequence. */
  showSizeModes: boolean;
  showFullscreenToggle: boolean;
  testIdPrefix: "workflow-inline-diagram" | "workflow-fullscreen-diagram";
  onFitToView: () => void;
  onSizeModeChange: (sizeMode: WorkflowGraphSizeMode) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onOpenFullscreen?: () => void;
}> = ({
  disabled,
  graphSizeMode,
  showSizeModes,
  showFullscreenToggle,
  testIdPrefix,
  onFitToView,
  onSizeModeChange,
  onZoomIn,
  onZoomOut,
  onOpenFullscreen,
}) => (
  <Stack
    direction="row"
    spacing={0.5}
    alignItems="center"
    sx={{ display: "flex" }}
  >
    {showSizeModes ? (
      <ToggleButtonGroup
        exclusive
        size="small"
        value={graphSizeMode}
        onChange={(_event, nextMode: WorkflowGraphSizeMode | null) => {
          if (nextMode) {
            onSizeModeChange(nextMode);
          }
        }}
        aria-label="Workflow graph display size"
        data-testid={`${testIdPrefix}-size-controls`}
        sx={{
          mr: 0.5,
          "& .MuiToggleButton-root": {
            minWidth: 30,
            px: 0.75,
            py: 0.25,
            typography: "caption",
            fontWeight: 700,
          },
        }}
      >
        {WORKFLOW_GRAPH_SIZE_MODES.map((sizeMode) => (
          <ToggleButton
            key={sizeMode}
            value={sizeMode}
            disabled={disabled}
            aria-label={`${sizeMode} workflow graph display size`}
            data-testid={`${testIdPrefix}-size-${sizeMode}`}
          >
            {WORKFLOW_GRAPH_SIZE_LABELS[sizeMode]}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    ) : null}
    <Tooltip title="Zoom out">
      <span>
        <IconButton
          size="small"
          onClick={onZoomOut}
          disabled={disabled}
          data-testid={`${testIdPrefix}-zoom-out`}
        >
          <ZoomOutIcon fontSize="small" />
        </IconButton>
      </span>
    </Tooltip>
    <Tooltip title="Zoom in">
      <span>
        <IconButton
          size="small"
          onClick={onZoomIn}
          disabled={disabled}
          data-testid={`${testIdPrefix}-zoom-in`}
        >
          <ZoomInIcon fontSize="small" />
        </IconButton>
      </span>
    </Tooltip>
    <Tooltip title="Fit to view">
      <span>
        <IconButton
          size="small"
          onClick={onFitToView}
          disabled={disabled}
          data-testid={`${testIdPrefix}-fit-to-view`}
          aria-label="Fit to view"
        >
          <FitScreenIcon fontSize="small" />
        </IconButton>
      </span>
    </Tooltip>
    {showFullscreenToggle && onOpenFullscreen ? (
      <Tooltip title="Open fullscreen">
        <span>
          <IconButton
            size="small"
            onClick={onOpenFullscreen}
            disabled={disabled}
            data-testid={`${testIdPrefix}-open-fullscreen`}
          >
            <OpenInFullIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
    ) : null}
  </Stack>
);

const WorkflowGraphViewportController: React.FC<
  WorkflowGraphViewportControllerProps
> = ({
  fitsDrawing,
  fitKey,
  hasGraphNodes,
  onFit,
  onReady,
  onShowTopLeft,
  open,
  topLeftKey,
}) => {
  const reactFlow = useReactFlow<WorkflowGraphNode, WorkflowGraphEdge>();
  const canvasWidth = useStore((state) => state.width);
  const canvasHeight = useStore((state) => state.height);
  const nodesInitialized = useNodesInitialized({
    includeHiddenNodes: false,
  });
  const viewportInitialized = reactFlow.viewportInitialized;
  const readyInstanceRef = useRef<WorkflowGraphFlowInstance | null>(null);
  const fittedKeyRef = useRef<string | null>(null);
  const shownTopLeftKeyRef = useRef(topLeftKey);
  // The fit callback changes with every presentation update, such as a hover.
  // Only the keys below may move the view.
  const onFitRef = useRef(onFit);
  useLayoutEffect(() => {
    onFitRef.current = onFit;
  }, [onFit]);

  useEffect(() => {
    if (readyInstanceRef.current === reactFlow) {
      return;
    }
    readyInstanceRef.current = reactFlow;
    onReady(reactFlow);
  }, [onReady, reactFlow]);

  useEffect(() => {
    if (!open) {
      fittedKeyRef.current = null;
      return;
    }
    if (
      !fitsDrawing ||
      !hasGraphNodes ||
      !nodesInitialized ||
      !viewportInitialized ||
      canvasWidth <= 0 ||
      canvasHeight <= 0
    ) {
      return;
    }
    const nextKey = `${canvasWidth}x${canvasHeight}:${fitKey}`;
    if (fittedKeyRef.current === nextKey) {
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      fittedKeyRef.current = nextKey;
      onFitRef.current(reactFlow);
    });

    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [
    canvasHeight,
    canvasWidth,
    fitKey,
    fitsDrawing,
    hasGraphNodes,
    nodesInitialized,
    open,
    reactFlow,
    viewportInitialized,
  ]);

  useEffect(() => {
    if (!viewportInitialized || shownTopLeftKeyRef.current === topLeftKey) {
      return;
    }
    shownTopLeftKeyRef.current = topLeftKey;
    if (!fitsDrawing) {
      onShowTopLeft(reactFlow);
    }
  }, [fitsDrawing, onShowTopLeft, reactFlow, topLeftKey, viewportInitialized]);

  return null;
};

const resetScroll = (element: HTMLElement | null): void => {
  if (element) {
    element.scrollLeft = 0;
    element.scrollTop = 0;
  }
};

/** The inline canvas runs from its origin past the drawing, plus a margin. */
const getInlineCanvasSize = (
  bounds: DiagramRect | undefined,
  offset: WorkflowGraphPosition,
  margin: number,
): { width: number; height: number } =>
  bounds
    ? {
        width: offset.x + bounds.x + bounds.width + margin,
        height: offset.y + bounds.y + bounds.height + margin,
      }
    : { width: 0, height: 0 };

interface DiagramExplorationTarget {
  diagramId: string;
  displayedAnchorId: string;
}

const WorkflowGraphViewportSurface: React.FC<
  WorkflowGraphViewportSurfaceProps
> = ({
  graphData,
  projection,
  graphSizeMode,
  disableLinks,
  highlightedStepId,
  highlightedEdgeId,
  hoveredNodeId,
  onNodeHover,
  onEdgeMouseEnter,
  onEdgeMouseLeave,
  onViewportPointerLeave,
  createdElements,
  diffElements,
  presentationState = DEFAULT_WORKFLOW_GRAPH_PRESENTATION_STATE,
  workflowHref,
  variant,
  allowFullscreen = false,
  onOpenFullscreen,
  onSizeModeChange,
  open = true,
  onExpandReference,
  interaction,
  directEntityLinks,
  currentElements,
}) => {
  const reactFlowId = `workflow-graph-${useId().replace(/:/g, "")}`;
  const theme = useTheme();
  const [reactFlowInstance, setReactFlowInstance] =
    useState<WorkflowGraphFlowInstance | null>(null);
  const viewportElementRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>();
  const canEdit = interaction?.mode === "edit";
  const [selectedReferenceId, setSelectedReferenceId] = useState<string>();
  const {
    presentation,
    positionSpread,
    canvasColor,
    isArchitecture,
    architectureEdgeColor,
  } = useDiagramPresentationStyle(graphData.workflow);
  const authoredPositions = useMemo(() => {
    if (projection) {
      if (projection.layoutSource === "canonical") return undefined;
      return new Map(
        projection.effectiveLayout.nodes.map(({ node, position }) => [
          workItemIdentityKey(node),
          savedToDisplayPosition(position, graphSizeMode, positionSpread),
        ]),
      );
    }
    return getSavedDisplayPositions(
      graphData.layout,
      graphSizeMode,
      positionSpread,
    );
  }, [graphData.layout, graphSizeMode, positionSpread, projection]);
  const reconnectableEdgeIds = useMemo(
    () =>
      new Set(
        (interaction?.reconnectableRelationships ?? []).map(
          relationshipIdentityKey,
        ),
      ),
    [interaction?.reconnectableRelationships],
  );
  const {
    createdNodeIds,
    createdEdgeIds,
    diffStatusByNodeId,
    diffStatusByEdgeId,
  } = useMemo(
    () => collectGraphChangeIdentities(createdElements, diffElements),
    [createdElements, diffElements],
  );
  const buildModel = useCallback(
    (
      positions: WorkflowGraphModelOptions["authoredPositions"],
      editable: boolean,
    ) =>
      buildWorkflowGraphModel(graphData, {
        authoredPositions: positions,
        disableLinks,
        editable,
        highlightedStepId,
        highlightedEdgeId,
        hoveredNodeId,
        sizeMode: graphSizeMode,
        viewportWidth,
        reconnectableEdgeIds,
        createdNodeIds,
        createdEdgeIds,
        createdEdgeColor: theme.palette.success.main,
        presentationState,
        diffStatusByNodeId,
        diffStatusByEdgeId,
        diffEdgeColors: {
          added: theme.palette.success.main,
          changed: theme.palette.success.main,
          deleted: theme.palette.error.main,
        },
        onExpandReference,
        directEntityLinks,
        currentElements,
        presentation,
        architectureEdgeColor,
      }),
    [
      architectureEdgeColor,
      disableLinks,
      graphData,
      graphSizeMode,
      presentation,
      highlightedEdgeId,
      hoveredNodeId,
      highlightedStepId,
      reconnectableEdgeIds,
      createdNodeIds,
      createdEdgeIds,
      presentationState,
      diffStatusByEdgeId,
      diffStatusByNodeId,
      directEntityLinks,
      currentElements,
      theme.palette.success.main,
      theme.palette.error.main,
      viewportWidth,
      onExpandReference,
    ],
  );
  const baseGraphModel = useMemo(
    () => buildModel(authoredPositions, canEdit),
    [authoredPositions, buildModel, canEdit],
  );
  const hasSavedPositions = Boolean(authoredPositions?.size);
  const diagramGroups = useMemo(() => getDiagramGroups(graphData), [graphData]);
  const comparison = useAutomaticDiagramLayout(
    getDiagramLayoutInput(baseGraphModel, diagramGroups),
    !hasSavedPositions,
  );
  const isEditing = canEdit;
  // Only saved positions or the automatic arrangement are displayed.
  // Without saved positions, nothing renders until the arrangement is ready.
  const isArranging = comparison.active && !comparison.positions;
  const graphModel = useMemo(
    () =>
      comparison.positions
        ? buildModel(comparison.positions, isEditing)
        : isArranging
          ? { ...baseGraphModel, nodes: [], edges: [] }
          : comparison.active
            ? buildModel(authoredPositions, isEditing)
            : baseGraphModel,
    [
      authoredPositions,
      baseGraphModel,
      buildModel,
      comparison.active,
      comparison.positions,
      isArranging,
      isEditing,
    ],
  );
  const testIdPrefix = getGraphTestIdPrefix(variant);
  const hasGraphNodes = graphModel.nodes.length > 0;
  const fillsViewport = variant !== "inline";
  const canCreateEmptyCanvas =
    isEditing && Boolean(interaction?.onEmptyCanvasContextMenu);
  const startsFitToView = fillsViewport;
  const [groupLabelWidths, setGroupLabelWidths] = useState<
    ReadonlyMap<string, number>
  >(() => new Map());
  const handleGroupLabelWidthChange = useCallback(
    (groupId: string, width: number) => {
      setGroupLabelWidths((current) =>
        current.get(groupId) === width
          ? current
          : new Map(current).set(groupId, width),
      );
    },
    [],
  );
  const drawingBounds = useMemo(
    () =>
      computeDiagramDrawingBounds({
        model: graphModel,
        groups: diagramGroups,
        groupLabelWidths,
        getLabelPosition: getWorkflowEdgeLabelPosition,
      }),
    [diagramGroups, graphModel, groupLabelWidths],
  );
  const showsCanvas = !isArranging && (hasGraphNodes || canCreateEmptyCanvas);
  const canvasId = `${variant}-${graphSizeMode}`;
  const drawingMargin = WORKFLOW_GRAPH_SIZE_CONFIGS[graphSizeMode].padding;
  const { offset: canvasOffset, resetKey: topLeftKey } = useDiagramCanvasOffset(
    {
      topLeft: drawingBounds
        ? {
            x: drawingMargin - drawingBounds.x,
            y: drawingMargin - drawingBounds.y,
          }
        : { x: 0, y: 0 },
      isEditing,
      canvasId: showsCanvas ? canvasId : null,
      arrangement: comparison.positions,
    },
  );
  const { width: canvasWidth, height: canvasHeight } = getInlineCanvasSize(
    drawingBounds,
    canvasOffset,
    drawingMargin,
  );
  const inlineWindowHeight = Math.min(
    WORKFLOW_GRAPH_MAX_HEIGHT,
    Math.max(
      WORKFLOW_GRAPH_MIN_VIEWPORT_HEIGHT,
      canvasHeight + WORKFLOW_GRAPH_SCROLLBAR_ALLOWANCE,
    ),
  );
  // An editor refits only when its canvas opens or changes size.
  const fitKey =
    isEditing || !drawingBounds ? "" : Object.values(drawingBounds).join(",");
  // Fitting a very large drawing needs to zoom out past the usual limit.
  const [fittedZoom, setFittedZoom] = useState<number>();
  const minZoom = Math.min(
    WORKFLOW_GRAPH_MIN_ZOOM,
    fittedZoom ?? WORKFLOW_GRAPH_MIN_ZOOM,
  );
  const [dragTargetStepId, setDragTargetStepId] = useState<
    string | undefined
  >();
  const [blockingConnectionGesture, setBlockingConnectionGesture] = useState<
    "movement" | "reconnection" | undefined
  >();
  const allowConnections = Boolean(interaction?.allowConnections);
  const connectingSourceIdRef = useRef<string | null>(null);
  const reconnectingRef = useRef(false);
  const reconnectSucceededRef = useRef(false);
  const draggingNodeRef = useRef(false);
  const [surfaceNodes, setSurfaceNodes] = useState(graphModel.nodes);
  // Nodes first appear once the engine arranges them; adopt them in the same
  // render so the canvas never commits an empty frame.
  if (surfaceNodes.length === 0 && graphModel.nodes.length > 0) {
    setSurfaceNodes(graphModel.nodes);
  }
  useEffect(() => {
    if (!draggingNodeRef.current) {
      setSurfaceNodes((currentNodes) => {
        const currentById = new Map(
          currentNodes.map((node) => [node.id, node]),
        );
        return graphModel.nodes.map((node) => {
          const current = currentById.get(node.id);
          if (
            !current ||
            current.type !== node.type ||
            current.data.sizeMode !== node.data.sizeMode
          ) {
            return node;
          }
          // Presentation updates must retain React Flow's measured dimensions.
          // Dropping them removes the edge paths until nodes are remeasured,
          // exposing the pane beneath the pointer and ending edge hover.
          return { ...node, measured: current.measured };
        });
      });
    }
  }, [graphModel.nodes]);
  const identitiesByNodeId = useMemo(
    () =>
      new Map(
        (projection?.children ?? []).map((child) => [
          workItemIdentityKey(child.identity),
          child.identity,
        ]),
      ),
    [projection],
  );
  const relationshipIdentitiesByEdgeId = useMemo(
    () =>
      new Map(
        (projection?.incidentRelationships ?? []).map((relationship) => [
          relationshipIdentityKey(relationship.identity),
          relationship.identity,
        ]),
      ),
    [projection],
  );
  const interactiveEdges = useMemo(
    () =>
      graphModel.edges.map((edge) => ({
        ...edge,
        ...(edge.type !== WORKFLOW_FLOW_EDGE_TYPE
          ? {}
          : {
              data: {
                ...edge.data,
                onHoverStart: () => onEdgeMouseEnter?.(edge.id),
                onHoverEnd: () => onEdgeMouseLeave?.(edge.id),
              },
            }),
      })),
    [graphModel.edges, onEdgeMouseEnter, onEdgeMouseLeave],
  );
  const boundaryNodeRects = useMemo(
    () =>
      new Map(
        surfaceNodes.flatMap((node) =>
          node.type === WORKFLOW_STEP_NODE_TYPE && !node.hidden
            ? [
                [
                  node.id,
                  {
                    x: node.position.x,
                    y: node.position.y,
                    width:
                      node.measured?.width ??
                      node.width ??
                      node.data.cardSize.width,
                    height:
                      node.measured?.height ??
                      node.height ??
                      node.data.cardSize.height,
                  },
                ] as const,
              ]
            : [],
        ),
      ),
    [surfaceNodes],
  );
  const boundaryBoxes = useMemo(
    () =>
      diagramGroups.length === 0
        ? []
        : computeBoundaryBoxes(
            diagramGroups,
            [...boundaryNodeRects].map(([id, rect]) => ({ id, ...rect })),
          ),
    [boundaryNodeRects, diagramGroups],
  );
  const interactiveNodes = useMemo(
    () =>
      surfaceNodes.map((node) => {
        if (node.type !== WORKFLOW_STEP_NODE_TYPE) {
          return node;
        }
        const isDropTarget = node.id === dragTargetStepId;
        const canStartConnection =
          allowConnections && blockingConnectionGesture === undefined;
        return {
          ...node,
          data: {
            ...node.data,
            isDropTarget,
            onNodeHover,
            canStartConnection,
            referenceSelected:
              node.id === selectedReferenceId || Boolean(node.selected),
            onSelectReference: () => setSelectedReferenceId(node.id),
          },
        };
      }),
    [
      allowConnections,
      blockingConnectionGesture,
      dragTargetStepId,
      surfaceNodes,
      onNodeHover,
      selectedReferenceId,
    ],
  );

  useEffect(() => {
    const viewportElement = viewportElementRef.current;
    if (!viewportElement) {
      return;
    }

    const updateViewportWidth = (width: number): void => {
      if (width > 0) {
        setViewportWidth((currentWidth) =>
          currentWidth === width ? currentWidth : width,
        );
      }
    };
    updateViewportWidth(viewportElement.clientWidth);

    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const resizeObserver = new ResizeObserver(([entry]) => {
      if (entry) {
        updateViewportWidth(entry.contentRect.width);
      }
    });
    resizeObserver.observe(viewportElement);
    return () => {
      resizeObserver.disconnect();
    };
  }, [open]);

  const toSavedPosition = useCallback(
    (position: WorkItemChangeSetPosition) =>
      displayToSavedPosition(position, graphSizeMode, positionSpread),
    [graphSizeMode, positionSpread],
  );
  const onVisibleCanvasPositionChange =
    interaction?.onVisibleCanvasPositionChange;
  const publishVisibleCanvasPosition = useCallback(() => {
    const viewportElement = viewportElementRef.current;
    if (!viewportElement || !reactFlowInstance) {
      return;
    }
    const position = getVisibleCanvasCenter(
      viewportElement,
      reactFlowInstance.screenToFlowPosition,
    );
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) {
      return;
    }
    onVisibleCanvasPositionChange?.(toSavedPosition(position));
  }, [onVisibleCanvasPositionChange, reactFlowInstance, toSavedPosition]);

  useEffect(() => {
    publishVisibleCanvasPosition();
  }, [open, publishVisibleCanvasPosition, viewportWidth]);

  const resolveGestureTarget = useCallback(
    (point: { x: number; y: number }): WorkflowGraphNode | undefined => {
      if (!reactFlowInstance) {
        return undefined;
      }
      const position = reactFlowInstance.screenToFlowPosition(point);
      return reactFlowInstance.getIntersectingNodes({
        x: position.x,
        y: position.y,
        width: 1,
        height: 1,
      })[0];
    },
    [reactFlowInstance],
  );

  const handleNodeContextMenu = useCallback(
    (event: React.MouseEvent, node: WorkflowGraphNode) => {
      if (
        node.type === WORKFLOW_STEP_NODE_TYPE &&
        node.data.onExpandReference
      ) {
        event.preventDefault();
        setSelectedReferenceId(node.id);
      }
      const onNodeContextMenu = interaction?.onNodeContextMenu;
      if (
        !isEditing ||
        !reactFlowInstance ||
        !onNodeContextMenu ||
        node.type !== WORKFLOW_STEP_NODE_TYPE
      ) {
        return;
      }
      const child = identitiesByNodeId.get(node.id);
      if (!child) {
        return;
      }
      const menu = resolveNodeContextMenu({
        child,
        position: toSavedPosition(
          reactFlowInstance.screenToFlowPosition({
            x: event.clientX,
            y: event.clientY,
          }),
        ),
        menuPosition: { x: event.clientX, y: event.clientY },
        allowContextMenu: true,
      });
      if (!menu) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onNodeContextMenu(menu);
    },
    [
      identitiesByNodeId,
      interaction,
      isEditing,
      reactFlowInstance,
      toSavedPosition,
    ],
  );

  const handlePaneContextMenu = useCallback(
    (event: MouseEvent | React.MouseEvent) => {
      const onEmptyCanvasContextMenu = interaction?.onEmptyCanvasContextMenu;
      if (!isEditing || !reactFlowInstance || !onEmptyCanvasContextMenu) {
        return;
      }
      const menu = resolveEmptyCanvasContextMenu({
        position: toSavedPosition(
          reactFlowInstance.screenToFlowPosition({
            x: event.clientX,
            y: event.clientY,
          }),
        ),
        menuPosition: { x: event.clientX, y: event.clientY },
        allowContextMenu: true,
      });
      if (!menu) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onEmptyCanvasContextMenu(menu);
    },
    [interaction, isEditing, reactFlowInstance, toSavedPosition],
  );

  const updateGestureTarget = useCallback(
    (point: { x: number; y: number }) => {
      if (!reconnectingRef.current && connectingSourceIdRef.current === null) {
        return;
      }
      const targetId = resolveGestureTarget(point)?.id;
      setDragTargetStepId((current) =>
        current === targetId ? current : targetId,
      );
    },
    [resolveGestureTarget],
  );

  const fitDrawing = useCallback(
    (instance: WorkflowGraphFlowInstance) => {
      const viewportElement = viewportElementRef.current;
      const width = viewportElement?.clientWidth ?? 0;
      const height = viewportElement?.clientHeight ?? 0;
      if (!viewportElement || !drawingBounds || width <= 0 || height <= 0) {
        return;
      }

      const viewport = getViewportForBounds(
        drawingBounds,
        width,
        height,
        0,
        WORKFLOW_GRAPH_MAX_ZOOM,
        WORKFLOW_GRAPH_FIT_VIEW_PADDING,
      );
      setFittedZoom(viewport.zoom);
      void instance.setViewport(viewport, { duration: 0 });
      resetScroll(viewportElement);
    },
    [drawingBounds],
  );

  const showTopLeft = useCallback(
    (instance: WorkflowGraphFlowInstance) => {
      void instance.setViewport(
        { x: canvasOffset.x, y: canvasOffset.y, zoom: 1 },
        { duration: 0 },
      );
      resetScroll(viewportElementRef.current);
    },
    [canvasOffset.x, canvasOffset.y],
  );

  // Each new canvas starts at the top-left with the usual zoom limit.
  const handleCanvasReady = useCallback(
    (instance: WorkflowGraphFlowInstance) => {
      setReactFlowInstance(instance);
      setFittedZoom(undefined);
      resetScroll(viewportElementRef.current);
    },
    [],
  );

  const fitGraphToViewport = useCallback(() => {
    if (reactFlowInstance) {
      fitDrawing(reactFlowInstance);
    }
  }, [fitDrawing, reactFlowInstance]);

  const zoomIn = useCallback(() => {
    if (!reactFlowInstance) {
      return;
    }

    void reactFlowInstance.zoomIn({ duration: 150 });
  }, [reactFlowInstance]);

  const zoomOut = useCallback(() => {
    if (!reactFlowInstance) {
      return;
    }

    void reactFlowInstance.zoomOut({ duration: 150 });
  }, [reactFlowInstance]);

  return (
    <Box
      {...DIAGRAM_DRAWING_ATTRIBUTES}
      data-testid={testIdPrefix}
      data-workflow-id={graphData.workflow.id}
      data-workflow-graph-size={graphSizeMode}
      data-workflow-layout={graphModel.layoutMode}
      data-workflow-view-mode={
        isArranging
          ? "arranging"
          : hasGraphNodes
            ? startsFitToView
              ? "fit-to-view"
              : "natural-size"
            : "empty"
      }
      sx={{
        ...diagramDrawingFontSx,
        display: "flex",
        flexDirection: "column",
        border: (theme) =>
          variant === "container" ? 0 : `1px solid ${theme.palette.divider}`,
        borderRadius: variant === "container" ? 0 : 1,
        my: fillsViewport ? 0 : 1,
        bgcolor: canvasColor,
        overflow: "hidden",
        width: "100%",
        height: fillsViewport ? "100%" : "auto",
        maxWidth: "none",
      }}
    >
      <Stack
        direction="row"
        spacing={1}
        useFlexGap
        alignItems="center"
        sx={{
          display: "flex",
          px: 1.5,
          py: 1,
        }}
      >
        {variant !== "container" && (
          <WorkflowGraphTitle
            graphData={graphData}
            testId={`${testIdPrefix}-title-link`}
            workflowHref={workflowHref}
          />
        )}
        <Stack
          direction="row"
          spacing={0.5}
          alignItems="center"
          sx={{ display: "flex", ml: "auto" }}
        >
          <WorkflowGraphControls
            disabled={!hasGraphNodes}
            graphSizeMode={graphSizeMode}
            showSizeModes
            showFullscreenToggle={allowFullscreen && !fillsViewport}
            testIdPrefix={testIdPrefix}
            onFitToView={fitGraphToViewport}
            onSizeModeChange={onSizeModeChange}
            onZoomIn={zoomIn}
            onZoomOut={zoomOut}
            onOpenFullscreen={onOpenFullscreen}
          />
        </Stack>
      </Stack>
      {comparison.pending ? (
        <Typography role="status" variant="caption" sx={{ px: 1.5, py: 1 }}>
          Arranging…
        </Typography>
      ) : null}
      {(() => {
        const hasRole = (...keys: string[]) =>
          graphModel.nodes.some((node) =>
            keys.includes(node.data.diagramRoleKey ?? ""),
          );
        const showsProcessMarkers = hasRole("START", "END");
        const showsUiStart = hasRole("UI_START");
        const architectureRoles = getArchitectureLegendRoles(graphModel.nodes);
        if (
          !showsProcessMarkers &&
          !showsUiStart &&
          architectureRoles.length === 0
        ) {
          return null;
        }

        return (
          <Stack
            direction="row"
            spacing={2}
            useFlexGap
            sx={{ px: 1.5, py: 1, flexWrap: "wrap", rowGap: 0.5 }}
            data-testid="diagram-legend"
          >
            {architectureRoles.map((role) => (
              <Stack
                key={role.key}
                direction="row"
                spacing={0.5}
                alignItems="center"
                data-testid="diagram-legend-role"
                data-role-key={role.key}
              >
                <Box
                  component="span"
                  sx={{
                    width: 12,
                    height: 12,
                    borderRadius: role.isCylinder ? "50% / 25%" : "2px",
                    bgcolor: role.colors.fill,
                    border: role.colors.dashedBorder
                      ? `1px dashed ${ARCHITECTURE_TEXT_COLOR}`
                      : "none",
                    flexShrink: 0,
                  }}
                />
                <Typography variant="caption">{role.label}</Typography>
              </Stack>
            ))}
            {showsProcessMarkers ? (
              <>
                <Stack direction="row" spacing={0.5} alignItems="center">
                  <DiagramRoleIconBadge
                    Icon={getDiagramRoleIcon("START")}
                    roleKey="START"
                  />
                  <Typography variant="caption">
                    Start: trigger entering the depicted process
                  </Typography>
                </Stack>
                <Stack direction="row" spacing={0.5} alignItems="center">
                  <DiagramRoleIconBadge
                    Icon={getDiagramRoleIcon("END")}
                    roleKey="END"
                  />
                  <Typography variant="caption">
                    End: outcome of one path; parallel paths may continue
                  </Typography>
                </Stack>
              </>
            ) : null}
            {showsUiStart ? (
              <Stack direction="row" spacing={0.5} alignItems="center">
                <LoginIcon fontSize="small" />
                <Typography variant="caption">
                  UI Start: entrance or primary screen of a user flow
                </Typography>
              </Stack>
            ) : null}
          </Stack>
        );
      })()}
      {comparison.error ? (
        <Alert severity="error" data-testid="diagram-layout-error">
          {comparison.error}
        </Alert>
      ) : null}
      <Box
        ref={viewportElementRef}
        data-testid={`${testIdPrefix}-viewport`}
        onPointerLeave={onViewportPointerLeave}
        onPointerCancel={onViewportPointerLeave}
        onPointerMoveCapture={(event) => {
          // Labels live outside the SVG. Reconcile their current hit target as
          // well as paths, even if the previous edge's leave event was missed.
          const target = event.target;
          const edgeId =
            target instanceof Element
              ? target
                  .closest("[data-workflow-hover-edge-id]")
                  ?.getAttribute("data-workflow-hover-edge-id")
              : undefined;
          const hoveredEdge = graphModel.edges.find(
            (edge) =>
              edge.id === edgeId && edge.type === WORKFLOW_FLOW_EDGE_TYPE,
          );
          if (hoveredEdge) {
            onEdgeMouseEnter?.(hoveredEdge.id);
          } else {
            onEdgeMouseLeave?.(highlightedEdgeId ?? "");
          }
          const nodeId =
            target instanceof Element
              ? target.closest(".react-flow__node")?.getAttribute("data-id")
              : undefined;
          onNodeHover?.(nodeId ?? undefined);
        }}
        onScroll={publishVisibleCanvasPosition}
        onPointerMove={(event) => {
          updateGestureTarget({ x: event.clientX, y: event.clientY });
        }}
        sx={{
          display: "block",
          // A flexible basis would size the inline window to its content and
          // ignore the height limit.
          flex: fillsViewport ? 1 : "none",
          height: fillsViewport ? "100%" : inlineWindowHeight,
          minHeight: fillsViewport ? 0 : WORKFLOW_GRAPH_MIN_VIEWPORT_HEIGHT,
          bgcolor: canvasColor,
          overflowX: fillsViewport ? "hidden" : "auto",
          overflowY: fillsViewport
            ? "hidden"
            : canvasHeight + WORKFLOW_GRAPH_SCROLLBAR_ALLOWANCE >
                inlineWindowHeight
              ? "auto"
              : "hidden",
          cursor: hasGraphNodes ? "grab" : "default",
          "&:active": {
            cursor: hasGraphNodes ? "grabbing" : "default",
          },
        }}
      >
        {showsCanvas ? (
          <Box
            data-testid={`${testIdPrefix}-canvas`}
            sx={{
              position: "relative",
              width: "100%",
              minWidth: fillsViewport ? "100%" : canvasWidth,
              height: fillsViewport ? "100%" : canvasHeight,
              minHeight: "100%",
            }}
          >
            <ReactFlowProvider>
              <ReactFlow
                id={reactFlowId}
                key={canvasId}
                nodes={interactiveNodes}
                edges={interactiveEdges}
                nodeTypes={workflowNodeTypes}
                edgeTypes={workflowEdgeTypes}
                defaultViewport={
                  fillsViewport ? undefined : { ...canvasOffset, zoom: 1 }
                }
                minZoom={minZoom}
                maxZoom={WORKFLOW_GRAPH_MAX_ZOOM}
                nodesDraggable={
                  isEditing && Boolean(interaction?.allowNodeDragging)
                }
                nodesConnectable={isEditing && allowConnections}
                edgesReconnectable={
                  isEditing && Boolean(interaction?.allowReconnection)
                }
                elementsSelectable={isEditing}
                deleteKeyCode={null}
                onNodesChange={(changes) => {
                  setSurfaceNodes((nodes) => applyNodeChanges(changes, nodes));
                }}
                onNodeDragStart={() => {
                  draggingNodeRef.current = true;
                  setBlockingConnectionGesture("movement");
                }}
                onNodeDragStop={(_event, node) => {
                  const completion = resolveNodeDragCompletion({
                    child: identitiesByNodeId.get(node.id),
                    position: toSavedPosition(node.position),
                    allowNodeDragging: Boolean(interaction?.allowNodeDragging),
                    isConnecting: connectingSourceIdRef.current !== null,
                    isReconnecting: reconnectingRef.current,
                  });
                  if (completion) {
                    interaction?.onNodeDragStop?.(
                      completion.child,
                      completion.position,
                      surfaceNodes.flatMap(({ id, position }) => {
                        const identity = identitiesByNodeId.get(id);
                        return identity
                          ? [
                              {
                                node: identity,
                                position: toSavedPosition(position),
                              },
                            ]
                          : [];
                      }),
                    );
                  } else {
                    setSurfaceNodes(graphModel.nodes);
                  }
                  draggingNodeRef.current = false;
                  setBlockingConnectionGesture(undefined);
                }}
                onConnect={(connection: Connection) => {
                  const source = connection.source
                    ? identitiesByNodeId.get(connection.source)
                    : undefined;
                  const target = connection.target
                    ? identitiesByNodeId.get(connection.target)
                    : undefined;
                  if (source && target) {
                    interaction?.onConnect?.({ source, target });
                  }
                }}
                onReconnect={(edge, connection: Connection) => {
                  reconnectSucceededRef.current = true;
                  const relationship = relationshipIdentitiesByEdgeId.get(
                    edge.id,
                  );
                  const source = connection.source
                    ? identitiesByNodeId.get(connection.source)
                    : undefined;
                  const target = connection.target
                    ? identitiesByNodeId.get(connection.target)
                    : undefined;
                  if (relationship && source && target) {
                    interaction?.onReconnect?.({
                      relationship,
                      source,
                      target,
                    });
                  }
                }}
                onReconnectStart={() => {
                  reconnectingRef.current = true;
                  reconnectSucceededRef.current = false;
                  setBlockingConnectionGesture("reconnection");
                  setDragTargetStepId(undefined);
                }}
                onReconnectEnd={(
                  event,
                  edge,
                  stationaryEndpoint: HandleType,
                ) => {
                  const dropTargetNode = resolveGestureTarget(
                    pointerEventPoint(event),
                  );
                  reconnectingRef.current = false;
                  setBlockingConnectionGesture(undefined);
                  setDragTargetStepId(undefined);
                  if (reconnectSucceededRef.current) {
                    reconnectSucceededRef.current = false;
                    return;
                  }
                  const completion = resolveReconnectCompletion({
                    relationship: relationshipIdentitiesByEdgeId.get(edge.id),
                    currentSource: identitiesByNodeId.get(edge.source),
                    currentTarget: identitiesByNodeId.get(edge.target),
                    stationaryEndpoint,
                    dropTarget: dropTargetNode
                      ? identitiesByNodeId.get(dropTargetNode.id)
                      : undefined,
                  });
                  if (completion.kind === "reconnect") {
                    interaction?.onReconnect?.(completion.gesture);
                  }
                }}
                onSelectionChange={({ nodes, edges }) => {
                  interaction?.onSelectionChange?.({
                    children: nodes.flatMap((node) => {
                      const identity = identitiesByNodeId.get(node.id);
                      return identity ? [identity] : [];
                    }),
                    relationships: edges.flatMap((edge) => {
                      const identity = relationshipIdentitiesByEdgeId.get(
                        edge.id,
                      );
                      return identity ? [identity] : [];
                    }),
                  });
                }}
                onConnectStart={(_event, params) => {
                  connectingSourceIdRef.current = reconnectingRef.current
                    ? null
                    : params.nodeId;
                  setDragTargetStepId(undefined);
                }}
                onConnectEnd={(event, connectionState) => {
                  const sourceId = connectingSourceIdRef.current;
                  connectingSourceIdRef.current = null;
                  const dropTargetNode = resolveGestureTarget(
                    pointerEventPoint(event),
                  );
                  setDragTargetStepId(undefined);
                  const source = sourceId
                    ? identitiesByNodeId.get(sourceId)
                    : undefined;
                  const target = dropTargetNode
                    ? identitiesByNodeId.get(dropTargetNode.id)
                    : connectionState.toNode
                      ? identitiesByNodeId.get(connectionState.toNode.id)
                      : undefined;
                  const completion = resolveConnectionCompletion({
                    source,
                    target,
                    isValid: connectionState.isValid === true,
                    isReconnecting: reconnectingRef.current,
                    emptyCanvasPosition:
                      !target && reactFlowInstance
                        ? toSavedPosition(
                            reactFlowInstance.screenToFlowPosition(
                              pointerEventPoint(event),
                            ),
                          )
                        : undefined,
                  });
                  if (completion.kind === "connect") {
                    interaction?.onConnect?.(completion.gesture);
                  } else if (completion.kind === "empty-canvas") {
                    interaction?.onEmptyCanvasDrop?.(completion.drop);
                  }
                }}
                onNodeContextMenu={handleNodeContextMenu}
                onPaneContextMenu={handlePaneContextMenu}
                onPaneClick={() => setSelectedReferenceId(undefined)}
                onMoveEnd={publishVisibleCanvasPosition}
                onEdgeClick={enableReadOnlyWorkflowEdgeHover}
                onEdgeMouseEnter={(_event, edge) => {
                  if (edge.type === WORKFLOW_FLOW_EDGE_TYPE) {
                    onEdgeMouseEnter?.(edge.id);
                  }
                }}
                onEdgeMouseLeave={(_event, edge) => {
                  if (edge.type === WORKFLOW_FLOW_EDGE_TYPE) {
                    onEdgeMouseLeave?.(edge.id);
                  }
                }}
                panOnDrag
                zoomOnScroll={fillsViewport}
                zoomOnPinch={false}
                zoomOnDoubleClick={false}
                preventScrolling={fillsViewport}
                proOptions={{ hideAttribution: true }}
              >
                {boundaryBoxes.length > 0 && (
                  <DiagramBoundaryLayer
                    boxes={boundaryBoxes}
                    nodeRects={boundaryNodeRects}
                    testIdPrefix={testIdPrefix}
                    onLabelWidthChange={handleGroupLabelWidthChange}
                    isArchitecture={isArchitecture}
                  />
                )}
                <WorkflowGraphViewportController
                  fitsDrawing={startsFitToView}
                  fitKey={fitKey}
                  hasGraphNodes={hasGraphNodes}
                  onFit={fitDrawing}
                  onReady={handleCanvasReady}
                  onShowTopLeft={showTopLeft}
                  open={open}
                  topLeftKey={topLeftKey}
                />
              </ReactFlow>
            </ReactFlowProvider>
            {!hasGraphNodes && (
              <Stack
                alignItems="center"
                justifyContent="center"
                sx={{
                  position: "absolute",
                  inset: 0,
                  color: "text.secondary",
                  pointerEvents: "none",
                }}
              >
                <Typography component="span" variant="body2">
                  No workflow steps
                </Typography>
              </Stack>
            )}
          </Box>
        ) : (
          <Stack
            alignItems="center"
            justifyContent="center"
            sx={{
              display: "flex",
              height: "100%",
              color: "text.secondary",
            }}
          >
            <Typography
              component="span"
              variant="body2"
              data-testid={
                isArranging ? `${testIdPrefix}-arranging` : undefined
              }
            >
              {!isArranging
                ? "No workflow steps"
                : comparison.error
                  ? "Layout unavailable"
                  : "Arranging…"}
            </Typography>
          </Stack>
        )}
      </Box>
    </Box>
  );
};

interface WorkflowGraphFullscreenDialogProps {
  graphData: WorkflowGraphSurfaceData;
  projection?: WorkItemGraphProjectionData;
  graphSizeMode: WorkflowGraphSizeMode;
  disableLinks: boolean;
  highlightedStepId?: DiagramHighlight;
  highlightedEdgeId?: string;
  hoveredNodeId?: string;
  onNodeHover?: (nodeId: string | undefined) => void;
  onEdgeMouseEnter?: (edgeId: string) => void;
  onEdgeMouseLeave?: (edgeId: string) => void;
  onViewportPointerLeave?: () => void;
  createdElements?: WorkflowGraphCreatedElements;
  diffElements?: WorkflowGraphDiffElements;
  presentationState?: WorkflowGraphPresentationState;
  workflowHref?: string;
  onSizeModeChange: (sizeMode: WorkflowGraphSizeMode) => void;
  open: boolean;
  onClose: () => void;
  onExpandReference: (entityId: string) => void;
  directEntityLinks?: readonly WorkflowGraphDirectEntityLink[];
  currentElements?: readonly GraphWorkItem[];
  interaction?: WorkflowGraphViewportSurfaceProps["interaction"];
}

/** The fullscreen viewer frame every Diagram kind opens into. */
const WorkflowGraphFullscreenShell: React.FC<{
  title: React.ReactNode;
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ title, open, onClose, children }) => (
  <Dialog
    open={open}
    onClose={onClose}
    fullScreen
    slotProps={{
      paper: {
        sx: {
          m: 1,
          height: WORKFLOW_GRAPH_DIALOG_HEIGHT,
          maxHeight: WORKFLOW_GRAPH_DIALOG_HEIGHT,
          display: "flex",
          flexDirection: "column",
        },
      },
    }}
    closeControl={
      <IconButton
        size="small"
        onClick={onClose}
        aria-label="Close workflow viewer"
        data-testid="workflow-fullscreen-dialog-close"
      >
        <CloseIcon fontSize="small" />
      </IconButton>
    }
  >
    <DialogTitle
      data-testid="workflow-fullscreen-dialog-title"
      sx={{
        py: 1,
        px: 2,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 1,
      }}
    >
      {title}
    </DialogTitle>
    <DialogContent
      dividers
      sx={{
        p: 1,
        overflow: "hidden",
        flex: 1,
        minHeight: 0,
      }}
    >
      {children}
    </DialogContent>
  </Dialog>
);

const WorkflowGraphFullscreenDialog: React.FC<
  WorkflowGraphFullscreenDialogProps
> = ({
  graphData,
  projection,
  graphSizeMode,
  disableLinks,
  highlightedStepId,
  highlightedEdgeId,
  hoveredNodeId,
  onNodeHover,
  onEdgeMouseEnter,
  onEdgeMouseLeave,
  onViewportPointerLeave,
  createdElements,
  diffElements,
  presentationState = DEFAULT_WORKFLOW_GRAPH_PRESENTATION_STATE,
  workflowHref,
  onSizeModeChange,
  open,
  onClose,
  onExpandReference,
  directEntityLinks,
  currentElements,
  interaction,
}) => (
  <WorkflowGraphFullscreenShell
    open={open}
    onClose={onClose}
    title={
      <WorkflowGraphTitle
        graphData={graphData}
        testId="workflow-fullscreen-dialog-title-link"
        workflowHref={workflowHref}
      />
    }
  >
    <WorkflowGraphViewportSurface
      graphData={graphData}
      projection={projection}
      graphSizeMode={graphSizeMode}
      disableLinks={disableLinks}
      highlightedStepId={highlightedStepId}
      highlightedEdgeId={highlightedEdgeId}
      hoveredNodeId={hoveredNodeId}
      onNodeHover={onNodeHover}
      onEdgeMouseEnter={onEdgeMouseEnter}
      onEdgeMouseLeave={onEdgeMouseLeave}
      onViewportPointerLeave={onViewportPointerLeave}
      createdElements={createdElements}
      diffElements={diffElements}
      presentationState={presentationState}
      workflowHref={workflowHref}
      variant="fullscreen"
      interaction={interaction}
      onSizeModeChange={onSizeModeChange}
      open={open}
      onExpandReference={onExpandReference}
      directEntityLinks={directEntityLinks}
      currentElements={currentElements}
    />
  </WorkflowGraphFullscreenShell>
);

const DiagramExplorationDialog: React.FC<{
  organizationId: string;
  projectId: string;
  target: DiagramExplorationTarget | null;
  ancestors: readonly string[];
  onClose: () => void;
}> = ({ organizationId, projectId, target, ancestors, onClose }) => {
  const diagramId = target?.diagramId ?? null;
  const repeated = diagramId !== null && ancestors.includes(diagramId);
  const graph = useWorkItemGraph(
    organizationId,
    projectId,
    diagramId ?? undefined,
    {
      enabled: diagramId !== null && !repeated,
      incidentRelationshipTypes: ["GUARANTEES", "IMPLEMENTS", "CONSUMES"],
    },
  );
  const workflowType = useWorkItemTypeByKey(
    organizationId,
    projectId,
    graph.data?.root.type,
  );
  const elementType = useWorkItemTypeByKey(
    organizationId,
    projectId,
    workflowType.workItemTypeDefinition?.capabilities?.graph?.nodeChildType,
  );
  const aggregate = graph.data;
  const graphData = aggregate
    ? {
        workflow: aggregate.root,
        steps: aggregate.children.filter(
          (child) => child.type.toUpperCase() === "DIAGRAM_ELEMENT",
        ),
        edges: aggregate.relationships,
        participation: aggregate.participation,
        layout: aggregate.layout,
        workflowTypeDefinition: workflowType.workItemTypeDefinition,
        nodeTypeDefinition: elementType.workItemTypeDefinition,
      }
    : null;
  return (
    <Dialog open={diagramId !== null} onClose={onClose} fullScreen>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <Button onClick={onClose} data-testid="diagram-exploration-return">
          Return
        </Button>
        <Typography component="span" variant="h6">
          Explore Diagram
        </Typography>
      </DialogTitle>
      <DialogContent dividers>
        {repeated ? (
          <Alert severity="warning" data-testid="diagram-exploration-cycle">
            This Diagram is already in the exploration path and cannot be
            expanded again.
          </Alert>
        ) : graph.error ||
          workflowType.error ||
          elementType.error ||
          (graph.isFetched &&
            !graph.isFetching &&
            (!graphData ||
              graphData.workflow.type.toUpperCase() !== "DIAGRAM")) ? (
          <Alert severity="error" data-testid="diagram-exploration-unavailable">
            The referenced Diagram is unavailable.
          </Alert>
        ) : !graph.isFetched ||
          graph.isFetching ||
          (graph.data &&
            (!workflowType.isFetched || !elementType.isFetched)) ? (
          <Skeleton height={240} data-testid="diagram-exploration-loading" />
        ) : graph.error ||
          workflowType.error ||
          elementType.error ||
          !graphData ||
          graphData.workflow.type.toUpperCase() !== "DIAGRAM" ? (
          <Alert severity="error" data-testid="diagram-exploration-unavailable">
            The referenced Diagram is unavailable.
          </Alert>
        ) : (
          <WorkflowGraphSurface
            graphData={graphData}
            allowFullscreen
            highlightedStepId={target?.displayedAnchorId}
            explorationAncestors={[...ancestors, graphData.workflow.id]}
          />
        )}
      </DialogContent>
    </Dialog>
  );
};

/** Outlines a screen the reader is pointed at. */
const UX_FLOW_SCREEN_OUTLINE_SX = {
  outline: "3px solid",
  outlineColor: "primary.main",
  outlineOffset: 4,
  borderRadius: 1,
} as const;

const getUxFlowScreenScope = (workflow: GraphWorkItem) => ({
  organizationId: toOpenApiOrganizationId(workflow.organizationId),
  projectId: toOpenApiProjectId(workflow.projectId),
});

/**
 * What a user flow step shows on the map: a screen shows its Mockup, read
 * live; a described step or decision shows its card.
 */
const renderLinkedScreen = ({
  step,
  scope,
  fullSize = false,
  onOpenFullSize,
}: {
  step: GraphWorkItem;
  scope: ReturnType<typeof getUxFlowScreenScope>;
  fullSize?: boolean;
  onOpenFullSize?: () => void;
}): React.ReactElement => {
  const kind = getUserFlowStepKind(step);
  if (kind !== "screen") {
    const card = (
      <UserFlowStepCard
        kind={kind}
        name={step.name}
        description={getUserFlowStepDescription(step)}
        size="map"
      />
    );

    return onOpenFullSize ? (
      <ButtonBase
        onClick={onOpenFullSize}
        aria-label={`Open ${step.name}`}
        data-testid="user-flow-step-open"
        sx={{ display: "block", width: "100%", textAlign: "inherit" }}
      >
        {card}
      </ButtonBase>
    ) : (
      card
    );
  }

  const reference = getDiagramElementMetadata(step)?.canonicalReference;
  if (reference?.entityType !== "TASK") {
    return <JourneyScreenPlaceholder name={step.name} />;
  }

  return (
    <SavedJourneyScreen
      id={reference.entityId}
      name={step.name}
      group={scope}
      fullSize={fullSize}
      onOpenFullSize={onOpenFullSize}
    />
  );
};

const renderHighlightedScreen = (
  screen: React.ReactElement,
): React.ReactElement => (
  <Box data-testid="ux-flow-highlighted-screen" sx={UX_FLOW_SCREEN_OUTLINE_SX}>
    {screen}
  </Box>
);

/** The Diagram as it will be: elements a proposal removes are left out. */
const withoutRemovedElements = (
  graphData: WorkflowGraphSurfaceData,
  changes: UxFlowChangeLookup | undefined,
): WorkflowGraphSurfaceData => {
  if (!changes) {
    return graphData;
  }
  const steps = graphData.steps.filter(
    ({ id }) => changes.steps.get(id) !== "removed",
  );
  const stepIds = new Set(steps.map(({ id }) => id));

  return {
    ...graphData,
    steps,
    edges: graphData.edges.filter(
      (edge) =>
        changes.edges.get(edge.id) !== "removed" &&
        stepIds.has(edge.sourceNodeId) &&
        stepIds.has(edge.targetNodeId),
    ),
  };
};

/** A saved user flow as a map of steps; any step opens in the one-at-a-time walkthrough. */
const UxFlowSavedView: React.FC<{
  graphData: WorkflowGraphSurfaceData;
  savedPositions: ReadonlyMap<string, { x: number; y: number }>;
  walkthroughPositions: ReadonlyMap<string, { x: number; y: number }>;
  currentStepId: string | null;
  sizing?: "container";
  highlightedStepId?: DiagramHighlight;
  /** Set only when reviewing a proposal; a saved flow has no change state. */
  createdElements?: WorkflowGraphCreatedElements;
  diffElements?: WorkflowGraphDiffElements;
  presentationState: WorkflowGraphPresentationState;
  directEntityLinks: readonly WorkflowGraphDirectEntityLink[];
}> = ({
  graphData: fullGraphData,
  savedPositions,
  walkthroughPositions,
  currentStepId,
  sizing,
  highlightedStepId,
  createdElements,
  diffElements,
  presentationState,
  directEntityLinks,
}) => {
  const highlightedStepIds = toHighlightedIds(highlightedStepId);
  const changes = useMemo(
    () =>
      createdElements || diffElements
        ? buildUxFlowChangeLookup(
            fullGraphData,
            createdElements,
            diffElements,
            presentationState,
          )
        : undefined,
    [fullGraphData, createdElements, diffElements, presentationState],
  );
  // The grid shows the flow as it will be; removals are inspected in the
  // proposal's Proposed changes list.
  const graphData = useMemo(
    () => withoutRemovedElements(fullGraphData, changes),
    [changes, fullGraphData],
  );
  const journeyChangeStates = useMemo(() => {
    if (!changes) {
      return undefined;
    }
    const toJourney = (states: UxFlowChangeLookup["steps"]) =>
      new Map(
        [...states].flatMap(([id, state]) =>
          state === "removed"
            ? []
            : [[id, state satisfies JourneyChangeState] as const],
        ),
      );

    return {
      steps: toJourney(changes.steps),
      edges: toJourney(changes.edges),
    };
  }, [changes]);
  const [walkthroughStepId, setWalkthroughStepId] = useState<string | null>(
    null,
  );
  const scope = getUxFlowScreenScope(graphData.workflow);
  const linkedItemsByStepId = useMemo(() => {
    const stepIds = new Set(graphData.steps.map(({ id }) => id));
    const linksByStepId = getDirectEntityLinksByNodeId(
      graphData.steps,
      graphData.edges,
      directEntityLinks,
      scope.projectId,
      undefined,
    );

    // A link to another step of this flow is a move, not a linked item.
    return new Map(
      [...linksByStepId].map(([stepId, links]) => [
        stepId,
        links
          .filter(({ targetEntityId }) => !stepIds.has(targetEntityId))
          .map((link) => ({
            key: `${link.relationshipType}:${link.targetEntityId}`,
            title: link.targetTitle,
            href: link.href,
            Icon: link.Icon,
          })),
      ]),
    );
  }, [directEntityLinks, graphData.edges, graphData.steps, scope.projectId]);
  const [view, setView] = useState<DiagramView>("map");
  const outline = useMemo(
    () =>
      deriveDiagramSteps({
        kind: "UX_FLOW",
        steps: graphData.steps,
        edges: graphData.edges,
        savedPositions: walkthroughPositions,
      }),
    [graphData.edges, graphData.steps, walkthroughPositions],
  );
  const renderScreen = (step: GraphWorkItem, fullSize = false) => {
    const savedScreen = renderLinkedScreen({
      step,
      scope,
      fullSize,
      onOpenFullSize: () => setWalkthroughStepId(step.id),
    });
    const changeState = journeyChangeStates?.steps.get(step.id);
    // The grid marks changed screens on its own wrapper; the walkthrough does it here.
    const screen =
      fullSize && (changeState === "added" || changeState === "changed") ? (
        <Box
          data-testid="journey-screen"
          data-step-id={step.id}
          data-change-state={changeState}
          sx={{
            outline: "3px solid",
            outlineColor: "success.main",
            outlineOffset: 4,
            borderRadius: 1,
          }}
        >
          {savedScreen}
        </Box>
      ) : (
        savedScreen
      );

    if (!fullSize && highlightedStepIds.has(step.id)) {
      return renderHighlightedScreen(screen);
    }

    return !fullSize && step.id === currentStepId ? (
      <Box data-testid="ux-flow-current-screen" sx={UX_FLOW_SCREEN_OUTLINE_SX}>
        <Typography
          variant="caption"
          fontWeight={700}
          color="primary"
          data-testid="ux-flow-you-are-here"
          sx={{ display: "block", mb: 0.5 }}
        >
          You are here
        </Typography>
        {screen}
      </Box>
    ) : (
      screen
    );
  };

  return (
    <>
      {sizing === "container" ? null : (
        <DiagramViewToggle view={view} onChange={setView} />
      )}
      {view === "steps" && sizing !== "container" ? (
        <DiagramStepsView
          outline={outline}
          changeStates={journeyChangeStates?.steps}
          renderStepTitle={({ stepId, name }) => (
            <ButtonBase
              data-testid="diagram-steps-open"
              data-step-id={stepId}
              onClick={() => setWalkthroughStepId(stepId)}
              sx={{ font: "inherit", fontWeight: "inherit", textAlign: "left" }}
            >
              {name}
            </ButtonBase>
          )}
        />
      ) : (
        <JourneyCanvas
          steps={graphData.steps}
          edges={graphData.edges}
          savedPositions={savedPositions}
          sizing={sizing}
          changeStates={journeyChangeStates}
          renderScreen={(step) => renderScreen(step)}
        />
      )}
      <Dialog
        open={walkthroughStepId !== null}
        onClose={() => setWalkthroughStepId(null)}
        fullWidth
        maxWidth="xl"
      >
        {walkthroughStepId === null ? null : (
          <DialogContent sx={{ p: 0, height: "85vh" }}>
            <UxFlowScreenWalkthrough
              flow={graphData}
              savedPositions={walkthroughPositions}
              initialScreenId={walkthroughStepId}
              renderScreen={(screenId) => {
                const step = graphData.steps.find(({ id }) => id === screenId);

                return step ? renderScreen(step, true) : null;
              }}
              stepDetails={(stepId) => {
                const step = graphData.steps.find(({ id }) => id === stepId);

                return step
                  ? {
                      kind: getUserFlowStepKind(step),
                      description: getUserFlowStepDescription(step),
                    }
                  : { kind: "described", description: null };
              }}
              linkedItems={(stepId) => linkedItemsByStepId.get(stepId) ?? []}
              screenHref={(screenId) => {
                const step = graphData.steps.find(({ id }) => id === screenId);
                const reference = step
                  ? getDiagramElementMetadata(step)?.canonicalReference
                  : undefined;

                return reference?.entityType === "TASK"
                  ? getPathService().task({
                      projectId: scope.projectId,
                      taskId: reference.entityId,
                    })
                  : null;
              }}
              onFollowScreenLink={() => setWalkthroughStepId(null)}
            />
          </DialogContent>
        )}
      </Dialog>
    </>
  );
};

export const isSequenceDiagram = (
  graphData: Pick<WorkflowGraphSurfaceData, "workflow">,
): boolean =>
  getDiagramMetadata(graphData.workflow)?.kind === DiagramKind.Sequence;

/** A saved participant's identity and creation time, read from the saved Diagram. */
export type SequenceSavedElement = Pick<GraphWorkItem, "id" | "createdAt">;

/**
 * Participant positions keyed by step id. A projection reads the coordinates
 * authored on its root even when they do not cover every participant: the
 * generic graph layout falls back to a computed layout then, but a Sequence
 * orders by the saved x of the participants that have one, as the saved view
 * does.
 */
const getSequencePositions = (
  graphData: WorkflowGraphSurfaceData,
  projection: WorkItemGraphProjectionData | undefined,
): ReadonlyMap<string, WorkItemChangeSetPosition> => {
  if (!projection) {
    return new Map(getSavedNodePositions(graphData.layout));
  }
  return getProjectionAuthoredPositions(projection);
};

/** Positions authored on a projection's root, keyed by surface node id. */
const getProjectionAuthoredPositions = (
  projection: Pick<WorkItemGraphProjectionData, "projectedRoot" | "children">,
): ReadonlyMap<string, WorkItemChangeSetPosition> => {
  const authored = findProjectedRootAuthoredLayout(projection.projectedRoot);
  if (!authored) {
    return new Map();
  }
  return new Map(
    normalizeWorkItemGraphLayout(
      authored.layout,
      projection.children,
    ).nodes.map(({ node, position }) => [workItemIdentityKey(node), position]),
  );
};

/**
 * Participants with the creation facts that order the unpositioned ones.
 * Projected items carry no creation time: saved ones take it from the saved
 * Diagram, and items the change set creates keep their create-operation index.
 */
const getSequenceSteps = (
  graphData: WorkflowGraphSurfaceData,
  projection: WorkItemGraphProjectionData | undefined,
  savedElements: readonly SequenceSavedElement[],
): SequenceParticipantSource[] => {
  if (!projection) {
    return graphData.steps;
  }
  const createdAtById = new Map(
    savedElements.map(({ id, createdAt }) => [id, createdAt]),
  );
  const creationIndexById = new Map(
    projection.children.map((child) => [
      workItemIdentityKey(child.identity),
      child.creationIndex,
    ]),
  );
  return graphData.steps.map(({ id, name, sections }) => ({
    id,
    name,
    sections,
    createdAt: createdAtById.get(id),
    creationIndex: creationIndexById.get(id),
  }));
};

const buildSequenceModelFor = (
  graphData: WorkflowGraphSurfaceData,
  projection: WorkItemGraphProjectionData | undefined,
  savedElements: readonly SequenceSavedElement[],
): SequenceModel =>
  buildSequenceModel({
    steps: getSequenceSteps(graphData, projection, savedElements),
    edges: graphData.edges,
    positions: getSequencePositions(graphData, projection),
    groups: getDiagramGroups(graphData),
  });

/**
 * What each participant opens and shows, as other Diagram elements do: its
 * element page, its direct links, and the Diagram a linked-Diagram
 * participant stands for. Unsaved participants and disabled links have no
 * page to open.
 */
const buildSequenceParticipantsAccess = (
  graphData: WorkflowGraphSurfaceData,
  directEntityLinks: readonly WorkflowGraphDirectEntityLink[],
  disableLinks: boolean,
): SequenceParticipantsAccess => {
  const { workflow, steps, edges, workflowTypeDefinition } = graphData;
  const linksByStepId = getDirectEntityLinksByNodeId(
    steps,
    edges,
    directEntityLinks,
    workflow.projectId,
    undefined,
  );
  const byParticipantId = new Map(
    steps.map((step) => {
      const canOpen = !disableLinks && !step.id.startsWith("temporary:");
      const reference = getDiagramElementMetadata(step);
      const isDiagramReference = reference?.role === "DIAGRAM_REFERENCE";
      const target = reference?.canonicalReference;
      const linkedDiagramHref =
        canOpen &&
        isDiagramReference &&
        target?.entityType === TargetEntityType.Task &&
        !target.entityId.startsWith("temporary:")
          ? getPathService().task({
              projectId: step.projectId,
              taskId: target.entityId,
            })
          : undefined;
      return [
        step.id,
        {
          href: canOpen ? buildWorkflowStepHref(step) : undefined,
          linkedDiagramHref,
          links: arrangeCardEntityLinks(
            linksByStepId.get(step.id) ?? [],
            false,
          ),
        },
      ] as const;
    }),
  );

  return {
    organizationId: workflow.organizationId,
    projectId: workflow.projectId,
    byParticipantId,
    DiagramIcon: resolveWorkItemIcon("DIAGRAM", workflowTypeDefinition),
  };
};

/** The Sequence model of a saved Diagram. */
export const buildSurfaceSequenceModel = (
  graphData: WorkflowGraphSurfaceData,
): SequenceModel => buildSequenceModelFor(graphData, undefined, []);

/**
 * The Sequence model of a draft or proposal projection, keyed by identity
 * keys. `savedElements` are the saved Diagram's elements, which supply the
 * creation order of saved participants that have no position.
 */
export const buildProjectionSequenceModel = (
  projection: WorkItemGraphProjectionData,
  savedElements: readonly SequenceSavedElement[],
): SequenceModel =>
  buildSequenceModelFor(
    projectWorkItemGraph(projection, null),
    projection,
    savedElements,
  );

export type SequenceSavedElementsState =
  | { status: "ready"; elements: readonly SequenceSavedElement[] }
  | { status: "loading" }
  | { status: "unavailable"; retry: () => void };

/**
 * Whether a projection's participant order depends on saved creation times:
 * only two or more saved participants without a position are ordered by them.
 * Positioned participants follow x, and new ones their create operations.
 */
const sequenceOrderNeedsCreationTimes = (
  projection: Pick<WorkItemGraphProjectionData, "projectedRoot" | "children">,
): boolean => {
  const positioned = getProjectionAuthoredPositions(projection);
  const unpositionedSaved = projection.children.filter(
    (child) =>
      !child.deleted &&
      child.identity.refType === "existing" &&
      !positioned.has(workItemIdentityKey(child.identity)),
  );
  return unpositionedSaved.length > 1;
};

/**
 * The saved Diagram's elements that order a Sequence projection's unpositioned
 * participants. `loaded` is used when the caller already read them; otherwise
 * an existing Diagram is read through the Diagram read. Creation times never
 * change, so this live read cannot alter captured review content, and a
 * cached result is used even when a later read fails. With no result the
 * state is unavailable, with a retry: drawing without creation times could
 * show a different order from the saved Diagram. A Diagram the change set
 * creates has no saved version; its participants keep their create-operation
 * order.
 */
export const useSequenceSavedElements = (
  organizationId: string | undefined,
  projectId: string | undefined,
  projection:
    Pick<WorkItemGraphProjectionData, "projectedRoot" | "children"> | undefined,
  loaded: readonly SequenceSavedElement[] | undefined,
): SequenceSavedElementsState => {
  const root = projection?.projectedRoot;
  const savedDiagramId =
    !loaded &&
    organizationId &&
    projectId &&
    projection &&
    root?.identity.refType === "existing" &&
    getDiagramMetadata(root)?.kind === DiagramKind.Sequence &&
    sequenceOrderNeedsCreationTimes(projection)
      ? root.identity.id
      : undefined;
  const savedRead = useWorkItemGraph(
    organizationId,
    projectId,
    savedDiagramId,
    {
      enabled: Boolean(savedDiagramId),
    },
  );
  const readError = savedDiagramId ? savedRead.error : null;
  const { refetch } = savedRead;

  useEffect(() => {
    if (readError) {
      logger.warn(
        "api",
        "Sequence participant order unavailable: saved Diagram read failed",
        {
          diagramId: savedDiagramId,
          hasCachedResult: Boolean(savedRead.data),
          error: readError.message,
        },
      );
    }
  }, [readError, savedDiagramId, savedRead.data]);

  const retry = useCallback(() => {
    void refetch().catch(() => null);
  }, [refetch]);

  if (loaded) {
    return { status: "ready", elements: loaded };
  }
  if (!savedDiagramId) {
    return { status: "ready", elements: [] };
  }
  if (savedRead.data) {
    return { status: "ready", elements: savedRead.data.children };
  }
  if (readError) {
    return { status: "unavailable", retry };
  }
  return { status: "loading" };
};

/**
 * Shown when the saved Diagram that orders a Sequence's participants cannot be
 * read. Only this Diagram is affected; the rest of the page keeps working.
 */
export const SequenceDiagramUnavailable: React.FC<{ onRetry: () => void }> = ({
  onRetry,
}) => (
  <Alert
    severity="warning"
    data-testid="sequence-diagram-unavailable"
    action={
      <Button
        color="inherit"
        size="small"
        onClick={onRetry}
        data-testid="sequence-diagram-retry"
      >
        Retry
      </Button>
    }
  >
    The saved Diagram could not be loaded, so this Sequence cannot show its
    participants in their saved order.
  </Alert>
);

/** The Sequence state for a loading or unavailable saved read, or null when ready. */
export const renderSequenceSavedElementsState = (
  state: SequenceSavedElementsState,
): React.ReactElement | null => {
  if (state.status === "loading") {
    return <SequenceDiagramLoading />;
  }
  if (state.status === "unavailable") {
    return <SequenceDiagramUnavailable onRetry={state.retry} />;
  }
  return null;
};

/** Shown while the saved Diagram that orders a Sequence's participants loads. */
export const SequenceDiagramLoading: React.FC = () => (
  <Stack
    alignItems="center"
    justifyContent="center"
    data-testid="sequence-diagram-loading"
    sx={{
      minHeight: 160,
      border: (theme) => `1px solid ${theme.palette.divider}`,
      borderRadius: 1,
      bgcolor: SEQUENCE_CANVAS_BACKGROUND,
    }}
  >
    <CircularProgress size={24} aria-label="Loading Sequence Diagram" />
  </Stack>
);

type SequenceFlowNodeData = {
  model: SequenceModel;
  participantAccess?: SequenceParticipantsAccess;
  highlightedIds: ReadonlySet<string>;
  selectedMessageId: string | null;
  onSelectMessage?: (messageId: string) => void;
};

/** The whole lifeline drawing as one fixed node: it is never dragged or placed. */
const SequenceFlowNode: React.FC<
  NodeProps<Node<SequenceFlowNodeData, "sequence">>
> = ({ data }) => (
  <SequenceCanvas
    model={data.model}
    participantAccess={data.participantAccess}
    highlightedIds={data.highlightedIds}
    selectedMessageId={data.selectedMessageId}
    onSelectMessage={data.onSelectMessage}
  />
);

const SEQUENCE_NODE_TYPES = { sequence: SequenceFlowNode };
/** Low enough that a wide Sequence fits a narrow window. */
const SEQUENCE_MIN_ZOOM = 0.1;
/** Fitting never enlarges a small Sequence past its natural size. */
const SEQUENCE_FIT_VIEW_OPTIONS = { padding: 0.04, maxZoom: 1 };

/**
 * A Sequence in the shared Diagram viewport: the same pan, zoom and fit
 * controls, sized like other inline Diagrams or filling a fullscreen view. Its
 * geometry comes only from participant and message order, so there is no
 * dragging, free placement, size mode or arrangement control.
 */
const SequenceViewportPane: React.FC<
  SequenceFlowNodeData & {
    title: React.ReactNode;
    variant: "inline" | "fill";
    testIdPrefix: "workflow-inline-diagram" | "workflow-fullscreen-diagram";
    onOpenFullscreen?: () => void;
  }
> = ({
  title,
  variant,
  testIdPrefix,
  onOpenFullscreen,
  model,
  participantAccess,
  highlightedIds,
  selectedMessageId,
  onSelectMessage,
}) => {
  const [flow, setFlow] = useState<ReactFlowInstance | null>(null);
  const geometry = getSequenceGeometryFor(model, participantAccess);
  const hasParticipants = model.participants.length > 0;
  const nodes = useMemo(
    (): Node<SequenceFlowNodeData, "sequence">[] => [
      {
        id: "sequence",
        type: "sequence",
        position: { x: 0, y: 0 },
        width: geometry.width,
        height: geometry.height,
        draggable: false,
        selectable: false,
        // Message rows stay clickable inside a node that is neither dragged
        // nor selected.
        style: { pointerEvents: "all" },
        data: {
          model,
          participantAccess,
          highlightedIds,
          selectedMessageId,
          onSelectMessage,
        },
      },
    ],
    [
      geometry.width,
      geometry.height,
      model,
      participantAccess,
      highlightedIds,
      selectedMessageId,
      onSelectMessage,
    ],
  );
  const fills = variant === "fill";
  const windowRef = useRef<HTMLDivElement | null>(null);
  // Inline, like other Diagrams, the drawing opens at its natural size at the
  // top-left of a window that grows to hold it up to the height limit; the
  // rest is reached by scrolling, panning or reset-to-fit.
  const margin = WORKFLOW_GRAPH_PADDING;
  const canvasWidth = geometry.width + 2 * margin;
  const canvasHeight = geometry.height + 2 * margin;
  const inlineHeight = Math.min(
    WORKFLOW_GRAPH_MAX_HEIGHT,
    Math.max(
      WORKFLOW_GRAPH_MIN_VIEWPORT_HEIGHT,
      canvasHeight + WORKFLOW_GRAPH_SCROLLBAR_ALLOWANCE,
    ),
  );

  const fitToWindow = () => {
    if (!flow) {
      return;
    }
    if (fills) {
      void flow.fitView({ ...SEQUENCE_FIT_VIEW_OPTIONS, duration: 150 });
      return;
    }

    const windowElement = windowRef.current;
    if (!windowElement) {
      return;
    }
    const viewport = getViewportForBounds(
      { x: 0, y: 0, width: geometry.width, height: geometry.height },
      windowElement.clientWidth,
      windowElement.clientHeight,
      SEQUENCE_MIN_ZOOM,
      SEQUENCE_FIT_VIEW_OPTIONS.maxZoom,
      SEQUENCE_FIT_VIEW_OPTIONS.padding,
    );
    void flow.setViewport(viewport, { duration: 150 });
    resetScroll(windowElement);
  };

  return (
    <Box
      data-testid={`${testIdPrefix}-viewport`}
      data-diagram-kind="sequence"
      data-viewport-variant={variant}
      sx={{
        display: "flex",
        flexDirection: "column",
        height: variant === "fill" ? "100%" : "auto",
        minWidth: 0,
        border: (theme) => `1px solid ${theme.palette.divider}`,
        borderRadius: 1,
        bgcolor: SEQUENCE_CANVAS_BACKGROUND,
        overflow: "hidden",
      }}
    >
      <Stack
        direction="row"
        spacing={1}
        useFlexGap
        alignItems="center"
        sx={{
          px: 1.5,
          py: 1,
          borderBottom: (theme) => `1px solid ${theme.palette.divider}`,
        }}
      >
        {title}
        <Stack
          direction="row"
          spacing={1.5}
          alignItems="center"
          sx={{ ml: "auto" }}
        >
          <SequenceLegend />
          <WorkflowGraphControls
            disabled={!hasParticipants || !flow}
            graphSizeMode={DEFAULT_WORKFLOW_GRAPH_SIZE_MODE}
            showSizeModes={false}
            showFullscreenToggle={Boolean(onOpenFullscreen)}
            testIdPrefix={testIdPrefix}
            onFitToView={fitToWindow}
            onSizeModeChange={() => undefined}
            onZoomIn={() => void flow?.zoomIn({ duration: 150 })}
            onZoomOut={() => void flow?.zoomOut({ duration: 150 })}
            onOpenFullscreen={onOpenFullscreen}
          />
        </Stack>
      </Stack>
      <Box
        ref={windowRef}
        data-testid={`${testIdPrefix}-window`}
        sx={{
          flex: fills ? 1 : "none",
          height: fills ? "100%" : inlineHeight,
          minHeight: 0,
          overflowX: fills ? "hidden" : "auto",
          overflowY:
            fills ||
            canvasHeight + WORKFLOW_GRAPH_SCROLLBAR_ALLOWANCE <= inlineHeight
              ? "hidden"
              : "auto",
          cursor: hasParticipants ? "grab" : "default",
          "&:active": { cursor: hasParticipants ? "grabbing" : "default" },
        }}
      >
        <Box
          data-testid={`${testIdPrefix}-canvas`}
          sx={{
            position: "relative",
            width: "100%",
            minWidth: fills ? "100%" : canvasWidth,
            height: fills ? "100%" : canvasHeight,
            minHeight: "100%",
          }}
        >
          <ReactFlowProvider>
            <ReactFlow
              nodes={nodes}
              edges={[]}
              nodeTypes={SEQUENCE_NODE_TYPES}
              onInit={setFlow}
              fitView={fills}
              fitViewOptions={fills ? SEQUENCE_FIT_VIEW_OPTIONS : undefined}
              defaultViewport={
                fills ? undefined : { x: margin, y: margin, zoom: 1 }
              }
              minZoom={SEQUENCE_MIN_ZOOM}
              maxZoom={WORKFLOW_GRAPH_MAX_ZOOM}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable={false}
              deleteKeyCode={null}
              panOnDrag
              zoomOnScroll={fills}
              zoomOnPinch={false}
              zoomOnDoubleClick={false}
              preventScrolling={fills}
              proOptions={{ hideAttribution: true }}
            />
          </ReactFlowProvider>
        </Box>
      </Box>
    </Box>
  );
};

/**
 * A whole Sequence Diagram with pan, zoom, fit and a fitted fullscreen view.
 * The editor passes `onSelectMessage`; selection works at any zoom or pan.
 */
export const SequenceDiagramViewport: React.FC<
  SequenceFlowNodeData & {
    title: React.ReactNode;
    /** The title shown in the fullscreen frame. */
    fullscreenTitle: React.ReactNode;
    variant: "inline" | "fill";
    allowFullscreen: boolean;
  }
> = ({ title, fullscreenTitle, variant, allowFullscreen, ...drawing }) => {
  const [isFullscreenOpen, setIsFullscreenOpen, ownerKey] =
    useModalState(false);

  return (
    <Box
      data-testid="sequence-diagram-view"
      sx={{ minWidth: 0, height: variant === "fill" ? "100%" : "auto" }}
    >
      <SequenceViewportPane
        {...drawing}
        title={title}
        variant={variant}
        testIdPrefix="workflow-inline-diagram"
        onOpenFullscreen={
          allowFullscreen ? () => setIsFullscreenOpen(true) : undefined
        }
      />
      <ModalWorkOwner.Provider value={ownerKey}>
        <WorkflowGraphFullscreenShell
          title={fullscreenTitle}
          open={isFullscreenOpen}
          onClose={() => setIsFullscreenOpen(false)}
        >
          <SequenceViewportPane
            {...drawing}
            title={null}
            variant="fill"
            testIdPrefix="workflow-fullscreen-diagram"
          />
        </WorkflowGraphFullscreenShell>
      </ModalWorkOwner.Provider>
    </Box>
  );
};

/**
 * Graph data as the surface draws it: Diagram type definitions filled in where
 * the caller did not supply them, and connection endpoints named.
 */
const useHydratedDiagramData = (
  resolvedGraphData: WorkflowGraphSurfaceData | undefined,
  participation?: WorkItemGraphParticipationResponseDto | null,
): WorkflowGraphSurfaceData | undefined => {
  const needsDiagramDefinitions =
    resolvedGraphData?.workflow.type.toUpperCase() === "DIAGRAM";
  const rootDefinition = useWorkItemTypeByKey(
    needsDiagramDefinitions
      ? resolvedGraphData?.workflow.organizationId
      : undefined,
    needsDiagramDefinitions ? resolvedGraphData?.workflow.projectId : undefined,
    needsDiagramDefinitions && !resolvedGraphData?.workflowTypeDefinition
      ? resolvedGraphData?.workflow.type
      : undefined,
  );
  const elementDefinition = useWorkItemTypeByKey(
    needsDiagramDefinitions
      ? resolvedGraphData?.workflow.organizationId
      : undefined,
    needsDiagramDefinitions ? resolvedGraphData?.workflow.projectId : undefined,
    needsDiagramDefinitions && !resolvedGraphData?.nodeTypeDefinition
      ? ((
          resolvedGraphData?.workflowTypeDefinition ??
          rootDefinition.workItemTypeDefinition
        )?.capabilities?.graph?.nodeChildType ??
          resolvedGraphData?.steps[0]?.type)
      : undefined,
  );
  const graphDataWithParticipation = useMemo(
    () =>
      resolvedGraphData
        ? {
            ...resolvedGraphData,
            workflowTypeDefinition:
              resolvedGraphData.workflowTypeDefinition ??
              rootDefinition.workItemTypeDefinition,
            nodeTypeDefinition:
              resolvedGraphData.nodeTypeDefinition ??
              elementDefinition.workItemTypeDefinition,
            ...(participation !== undefined ? { participation } : {}),
          }
        : undefined,
    [
      participation,
      resolvedGraphData,
      rootDefinition.workItemTypeDefinition,
      elementDefinition.workItemTypeDefinition,
    ],
  );

  const hydratedGraphData = useMemo(
    () =>
      graphDataWithParticipation
        ? hydrateWorkflowGraphEdges(graphDataWithParticipation)
        : undefined,
    [graphDataWithParticipation],
  );
  return hydratedGraphData;
};

/** A Process Diagram read as numbered steps; each step opens as it does on the graph. */
const ProcessStepsView: React.FC<{
  graphData: WorkflowGraphSurfaceData;
  savedPositions: ReadonlyMap<string, { x: number; y: number }>;
  disableLinks: boolean;
  createdElements?: WorkflowGraphCreatedElements;
  diffElements?: WorkflowGraphDiffElements;
  presentationState: WorkflowGraphPresentationState;
  directEntityLinks: readonly WorkflowGraphDirectEntityLink[];
}> = ({
  graphData: fullGraphData,
  savedPositions,
  disableLinks,
  createdElements,
  diffElements,
  presentationState,
  directEntityLinks,
}) => {
  const changes = useMemo(
    () =>
      createdElements || diffElements
        ? buildUxFlowChangeLookup(
            fullGraphData,
            createdElements,
            diffElements,
            presentationState,
          )
        : undefined,
    [fullGraphData, createdElements, diffElements, presentationState],
  );
  const graphData = useMemo(
    () => withoutRemovedElements(fullGraphData, changes),
    [changes, fullGraphData],
  );
  const outline = useMemo(
    () =>
      deriveDiagramSteps({
        kind: "PROCESS",
        steps: graphData.steps,
        edges: graphData.edges,
        savedPositions,
      }),
    [graphData.edges, graphData.steps, savedPositions],
  );
  const stepById = useMemo(
    () => new Map(graphData.steps.map((step) => [step.id, step])),
    [graphData.steps],
  );
  const linksByStepId = useMemo(
    () =>
      getDirectEntityLinksByNodeId(
        graphData.steps,
        graphData.edges,
        directEntityLinks,
        graphData.workflow.projectId,
        undefined,
      ),
    [
      directEntityLinks,
      graphData.edges,
      graphData.steps,
      graphData.workflow.projectId,
    ],
  );

  return (
    <DiagramStepsView
      outline={outline}
      changeStates={changes?.steps}
      renderStepTitle={({ stepId, name }) => {
        const step = stepById.get(stepId);
        if (!step || disableLinks || step.id.startsWith("temporary:")) {
          return name;
        }

        return (
          <InteractionComponent
            entityId={step.id}
            entityType={TargetEntityType.Task}
            entitySubtype={step.type}
            entityTitle={step.name}
            organizationId={step.organizationId}
            projectId={step.projectId}
            hasProposalSupport
            draggable={false}
            showIndicator={false}
            idScope={WORKFLOW_GRAPH_INTERACTION_SCOPE}
          >
            <Link
              component={RouterLink}
              to={buildWorkflowStepHref(step)}
              data-testid="diagram-steps-open"
              data-step-id={step.id}
              underline="hover"
              color="inherit"
            >
              {name}
            </Link>
          </InteractionComponent>
        );
      }}
      renderStepLinks={(stepId) => {
        const step = stepById.get(stepId);
        const links = arrangeCardEntityLinks(
          linksByStepId.get(stepId) ?? [],
          false,
        );
        if (!step || links.length === 0) {
          return null;
        }

        return (
          <WorkflowGraphDirectEntityLinkStrip
            links={links}
            organizationId={step.organizationId}
            projectId={step.projectId}
            inset={{ left: 0, bottom: 0 }}
          />
        );
      }}
    />
  );
};

export const WorkflowGraphSurface: React.FC<WorkflowGraphSurfaceProps> = ({
  graphData,
  sizing,
  projection,
  allowFullscreen = false,
  disableLinks = false,
  highlightedStepId,
  createdElements,
  diffElements,
  presentationState = DEFAULT_WORKFLOW_GRAPH_PRESENTATION_STATE,
  organizationId,
  projectId,
  mode = "view",
  explorationAncestors,
  participation,
  directEntityLinks,
  currentElements,
  currentUxFlowStepId,
  ...interaction
}) => {
  const hasRouter = useInRouterContext();
  const [isFullscreenOpen, setIsFullscreenOpen, isFullscreenOpenOwnerKey] =
    useModalState(false);
  const [graphSizeMode, setGraphSizeMode] = useState<WorkflowGraphSizeMode>(
    DEFAULT_WORKFLOW_GRAPH_SIZE_MODE,
  );
  const [diagramView, setDiagramView] = useState<DiagramView>("map");
  const [highlightedEdgeId, setHighlightedEdgeId] = useState<string>();
  const [hoveredNodeId, setHoveredNodeId] = useState<string>();
  const explorationReturnFocus = useRef<HTMLElement | null>(null);
  const openExploration = useCallback((diagramId: string) => {
    explorationReturnFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setExplorationTarget({ diagramId, displayedAnchorId: diagramId });
  }, []);
  const [explorationTarget, setExplorationTarget] =
    useState<DiagramExplorationTarget | null>(null);
  useEffect(() => {
    if (explorationTarget) return;
    explorationReturnFocus.current?.focus();
    explorationReturnFocus.current = null;
  }, [explorationTarget]);
  const handleEdgeMouseEnter = useCallback((edgeId: string) => {
    setHighlightedEdgeId(edgeId);
    setHoveredNodeId(undefined);
  }, []);
  const handleEdgeMouseLeave = useCallback((edgeId: string) => {
    setHighlightedEdgeId((current) =>
      current === edgeId ? undefined : current,
    );
  }, []);
  const handleViewportPointerLeave = useCallback(() => {
    setHighlightedEdgeId(undefined);
    setHoveredNodeId(undefined);
  }, []);
  const resolvedGraphData = useMemo(
    () =>
      graphData ??
      (projection
        ? projectWorkItemGraph(
            projection,
            organizationId && projectId ? { organizationId, projectId } : null,
            {
              includeDeleted: Boolean(diffElements),
            },
          )
        : undefined),
    [diffElements, graphData, organizationId, projectId, projection],
  );

  const hydratedGraphData = useHydratedDiagramData(
    resolvedGraphData,
    participation,
  );
  const sequenceSavedElements = useSequenceSavedElements(
    organizationId,
    projectId,
    projection,
    currentElements,
  );
  if (
    !hydratedGraphData ||
    !(projection
      ? hasProjectedWorkflowIdentity(hydratedGraphData.workflow)
      : hasWorkflowIdentity(hydratedGraphData.workflow))
  ) {
    return <WorkflowGraphUnavailable />;
  }
  if (
    mode === "view" &&
    getDiagramMetadata(hydratedGraphData.workflow)?.kind === "UX_FLOW"
  ) {
    const positions = projection
      ? projection.effectiveLayout.nodes.map(
          ({ node, position }) =>
            [workItemIdentityKey(node), position] as const,
        )
      : (hydratedGraphData.layout?.nodes ?? []).flatMap(({ node, position }) =>
          node.kind === "persistedWorkItem"
            ? [[node.workItemId, position] as const]
            : [],
        );
    const walkthroughPositions = new Map(positions);
    // Canonical projection coordinates retain the legacy walkthrough order,
    // while only authored coordinates constrain automatic grid placement.
    const savedPositions =
      projection && projection.layoutSource !== "authored"
        ? new Map<string, { x: number; y: number }>()
        : walkthroughPositions;
    return (
      <UxFlowSavedView
        graphData={hydratedGraphData}
        savedPositions={savedPositions}
        walkthroughPositions={walkthroughPositions}
        currentStepId={currentUxFlowStepId ?? null}
        sizing={sizing}
        highlightedStepId={highlightedStepId}
        createdElements={createdElements}
        diffElements={diffElements}
        presentationState={presentationState}
        directEntityLinks={directEntityLinks ?? []}
      />
    );
  }
  if (isSequenceDiagram(hydratedGraphData)) {
    if (sequenceSavedElements.status !== "ready") {
      return renderSequenceSavedElementsState(sequenceSavedElements);
    }
    const changes = collectGraphChangeIdentities(undefined, diffElements);
    const deletedIds = new Set(
      [...changes.diffStatusByNodeId, ...changes.diffStatusByEdgeId].flatMap(
        ([id, status]) => (status === "deleted" ? [id] : []),
      ),
    );
    // A new Diagram's elements are all added, so they are drawn as authored.
    const changedIds = [
      ...changes.diffStatusByNodeId,
      ...changes.diffStatusByEdgeId,
    ].flatMap(([id, status]) =>
      status !== "deleted" &&
      isWorkflowGraphDiffPresentation(status, presentationState)
        ? [id]
        : [],
    );

    const sequenceHref = projection
      ? undefined
      : buildWorkflowHref(hydratedGraphData.workflow);
    const sequenceTitle = (testId: WorkflowGraphTitleProps["testId"]) => (
      <WorkflowGraphTitle
        graphData={hydratedGraphData}
        testId={testId}
        workflowHref={disableLinks ? undefined : sequenceHref}
      />
    );
    const sequenceView = (
      <SequenceDiagramViewport
        title={
          sizing === "container"
            ? null
            : sequenceTitle("workflow-inline-diagram-title-link")
        }
        fullscreenTitle={sequenceTitle("workflow-fullscreen-dialog-title-link")}
        variant={sizing === "container" ? "fill" : "inline"}
        allowFullscreen={allowFullscreen && sizing !== "container"}
        selectedMessageId={null}
        participantAccess={buildSequenceParticipantsAccess(
          hydratedGraphData,
          directEntityLinks ?? [],
          disableLinks,
        )}
        model={buildSequenceModelFor(
          {
            ...hydratedGraphData,
            steps: hydratedGraphData.steps.filter(
              ({ id }) => !deletedIds.has(id),
            ),
            edges: hydratedGraphData.edges.filter(
              ({ id }) => !deletedIds.has(id),
            ),
          },
          projection,
          sequenceSavedElements.elements,
        )}
        highlightedIds={
          new Set([...toHighlightedIds(highlightedStepId), ...changedIds])
        }
      />
    );
    return hasRouter ? (
      sequenceView
    ) : (
      <MemoryRouter>{sequenceView}</MemoryRouter>
    );
  }
  const workflowHref = projection
    ? undefined
    : buildWorkflowHref(hydratedGraphData.workflow);
  const resolvedDisableLinks =
    disableLinks || (Boolean(projection) && (!organizationId || !projectId));

  const content = (
    <>
      <WorkflowGraphViewportSurface
        graphData={hydratedGraphData}
        projection={projection}
        graphSizeMode={graphSizeMode}
        disableLinks={resolvedDisableLinks}
        highlightedStepId={highlightedStepId}
        highlightedEdgeId={highlightedEdgeId}
        hoveredNodeId={hoveredNodeId}
        onNodeHover={setHoveredNodeId}
        onEdgeMouseEnter={handleEdgeMouseEnter}
        onEdgeMouseLeave={handleEdgeMouseLeave}
        onViewportPointerLeave={handleViewportPointerLeave}
        createdElements={createdElements}
        diffElements={diffElements}
        presentationState={presentationState}
        workflowHref={resolvedDisableLinks ? undefined : workflowHref}
        variant={sizing ?? "inline"}
        allowFullscreen={allowFullscreen}
        interaction={{ mode, ...interaction }}
        directEntityLinks={directEntityLinks}
        currentElements={currentElements}
        onSizeModeChange={setGraphSizeMode}
        onOpenFullscreen={() => {
          setHighlightedEdgeId(undefined);
          setHoveredNodeId(undefined);
          setIsFullscreenOpen(true);
        }}
        onExpandReference={openExploration}
      />
      <ModalWorkOwner.Provider value={isFullscreenOpenOwnerKey}>
        <WorkflowGraphFullscreenDialog
          graphData={hydratedGraphData}
          projection={projection}
          graphSizeMode={graphSizeMode}
          disableLinks={resolvedDisableLinks}
          highlightedStepId={highlightedStepId}
          highlightedEdgeId={highlightedEdgeId}
          hoveredNodeId={hoveredNodeId}
          onNodeHover={setHoveredNodeId}
          onEdgeMouseEnter={handleEdgeMouseEnter}
          onEdgeMouseLeave={handleEdgeMouseLeave}
          onViewportPointerLeave={handleViewportPointerLeave}
          createdElements={createdElements}
          diffElements={diffElements}
          presentationState={presentationState}
          workflowHref={resolvedDisableLinks ? undefined : workflowHref}
          interaction={{ mode, ...interaction }}
          directEntityLinks={directEntityLinks}
          currentElements={currentElements}
          onSizeModeChange={setGraphSizeMode}
          onExpandReference={openExploration}
          open={isFullscreenOpen}
          onClose={() => {
            setIsFullscreenOpen(false);
            setHighlightedEdgeId(undefined);
            setHoveredNodeId(undefined);
          }}
        />
      </ModalWorkOwner.Provider>
      {explorationTarget ? (
        <DiagramExplorationDialog
          organizationId={hydratedGraphData.workflow.organizationId}
          projectId={hydratedGraphData.workflow.projectId}
          target={explorationTarget}
          ancestors={explorationAncestors ?? [hydratedGraphData.workflow.id]}
          onClose={() => setExplorationTarget(null)}
        />
      ) : null}
    </>
  );

  const offersSteps =
    mode === "view" &&
    sizing !== "container" &&
    getDiagramMetadata(hydratedGraphData.workflow)?.kind ===
      DiagramKind.Process;
  const surface = offersSteps ? (
    <>
      <DiagramViewToggle view={diagramView} onChange={setDiagramView} />
      {diagramView === "steps" ? (
        <ProcessStepsView
          graphData={hydratedGraphData}
          savedPositions={
            new Map(
              (hydratedGraphData.layout?.nodes ?? []).flatMap(
                ({ node, position }) =>
                  node.kind === "persistedWorkItem"
                    ? [[node.workItemId, position] as const]
                    : [],
              ),
            )
          }
          disableLinks={resolvedDisableLinks}
          createdElements={createdElements}
          diffElements={diffElements}
          presentationState={presentationState}
          directEntityLinks={directEntityLinks ?? []}
        />
      ) : (
        content
      )}
    </>
  ) : (
    content
  );

  return hasRouter ? surface : <MemoryRouter>{surface}</MemoryRouter>;
};

interface DiagramCloseupProps {
  graphData: WorkflowGraphSurfaceData;
  highlightedStepIds: readonly string[];
}

const DiagramCloseupPlaceholder: React.FC<{ children?: React.ReactNode }> = ({
  children,
}) => (
  <Stack
    alignItems="center"
    justifyContent="center"
    data-testid="diagram-closeup-placeholder"
    sx={{
      height: DIAGRAM_CLOSEUP_MIN_HEIGHT,
      border: (theme) => `1px solid ${theme.palette.divider}`,
      borderRadius: 1,
      bgcolor: getDiagramCanvasColor,
      color: "text.secondary",
      typography: "body2",
    }}
  >
    {children}
  </Stack>
);

/** The clipped window of a close-up, with its count of out-of-view connections. */
const DiagramCloseupWindow: React.FC<{
  diagramId: string;
  height: number;
  hiddenConnectionCount: number;
  background: (theme: Theme) => string;
  children: React.ReactNode;
}> = ({ diagramId, height, hiddenConnectionCount, background, children }) => {
  const { t } = useTranslation();

  return (
    <Box
      data-testid="diagram-closeup"
      data-workflow-id={diagramId}
      sx={{
        position: "relative",
        overflow: "hidden",
        height,
        border: (theme) => `1px solid ${theme.palette.divider}`,
        borderRadius: 1,
        bgcolor: background,
        "& .react-flow__pane, & [data-testid='workflow-inline-step']": {
          cursor: "pointer",
        },
      }}
    >
      {children}
      {hiddenConnectionCount > 0 ? (
        <Box
          data-testid="diagram-closeup-more-connections"
          sx={{
            position: "absolute",
            right: 10,
            bottom: 10,
            zIndex: 5,
            px: 1.5,
            py: 0.25,
            border: (theme) => `1px solid ${theme.palette.divider}`,
            borderRadius: 999,
            bgcolor: "background.paper",
            typography: "caption",
          }}
        >
          {t("diagramCloseup.moreConnections", {
            count: hiddenConnectionCount,
          })}
        </Box>
      ) : null}
    </Box>
  );
};

/** Flow and structure Diagrams: the canvas's own elements and connections. */
const DiagramGraphCloseup: React.FC<
  DiagramCloseupProps & { width: number }
> = ({ graphData, highlightedStepIds, width }) => {
  const reactFlowId = `diagram-closeup-${useId().replace(/:/g, "")}`;
  // The close-up shows the elements as the opened Diagram draws them.
  const {
    presentation,
    positionSpread,
    canvasColor,
    isArchitecture,
    architectureEdgeColor,
  } = useDiagramPresentationStyle(graphData.workflow);
  const authoredPositions = useMemo(
    () =>
      getSavedDisplayPositions(
        graphData.layout,
        DEFAULT_WORKFLOW_GRAPH_SIZE_MODE,
        positionSpread,
      ),
    [graphData.layout, positionSpread],
  );
  const buildModel = useCallback(
    (positions: WorkflowGraphModelOptions["authoredPositions"]) => {
      const model = buildWorkflowGraphModel(graphData, {
        authoredPositions: positions,
        // Selecting anywhere opens the Diagram, so elements never navigate.
        disableLinks: true,
        highlightedStepId: highlightedStepIds,
        presentation,
        architectureEdgeColor,
      });
      return {
        ...model,
        nodes: model.nodes.map((node) => ({
          ...node,
          // Without it, a reference element shows its plain role icon.
          data: { ...node.data, referenceIcon: undefined },
        })),
      };
    },
    [architectureEdgeColor, graphData, highlightedStepIds, presentation],
  );
  const baseModel = useMemo(
    () => buildModel(authoredPositions),
    [authoredPositions, buildModel],
  );
  const groups = useMemo(() => getDiagramGroups(graphData), [graphData]);
  const arrangement = useAutomaticDiagramLayout(
    getDiagramLayoutInput(baseModel, groups),
    !authoredPositions?.size,
  );
  const model = useMemo(
    () =>
      arrangement.positions ? buildModel(arrangement.positions) : baseModel,
    [arrangement.positions, baseModel, buildModel],
  );
  const [groupLabelWidths, setGroupLabelWidths] = useState<
    ReadonlyMap<string, number>
  >(() => new Map());
  const handleGroupLabelWidthChange = useCallback(
    (groupId: string, labelWidth: number) => {
      setGroupLabelWidths((current) =>
        current.get(groupId) === labelWidth
          ? current
          : new Map(current).set(groupId, labelWidth),
      );
    },
    [],
  );

  if (arrangement.error) {
    return (
      <Alert severity="error" data-testid="diagram-layout-error">
        {arrangement.error}
      </Alert>
    );
  }
  if (arrangement.pending) {
    return <DiagramCloseupPlaceholder>Arranging…</DiagramCloseupPlaceholder>;
  }

  const highlightedIds = new Set(highlightedStepIds);
  const regions = getDiagramCloseupRegions({
    model,
    groups,
    groupLabelWidths,
    highlightedIds,
    getLabelPosition: getWorkflowEdgeLabelPosition,
  });
  if (!regions) {
    return null;
  }

  const frame = frameDiagramCloseup({ width, ...regions });
  const boundaryBoxes = computeBoundaryBoxes(
    groups,
    [...regions.elementRects].map(([id, rect]) => ({ id, ...rect })),
  );

  return (
    <DiagramCloseupWindow
      diagramId={graphData.workflow.id}
      height={frame.height}
      hiddenConnectionCount={countHiddenConnections({
        connections: model.edges,
        highlightedIds,
        elementRects: regions.elementRects,
        frame,
        width,
      })}
      background={canvasColor}
    >
      <Box sx={{ position: "absolute", inset: 0 }}>
        <ReactFlowProvider>
          <ReactFlow
            id={reactFlowId}
            nodes={model.nodes}
            edges={model.edges}
            nodeTypes={workflowNodeTypes}
            edgeTypes={workflowEdgeTypes}
            viewport={frame.viewport}
            minZoom={DIAGRAM_CLOSEUP_MIN_ZOOM}
            maxZoom={1}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable={false}
            edgesFocusable={false}
            elementsSelectable={false}
            disableKeyboardA11y
            deleteKeyCode={null}
            // Wheel and touch gestures belong to the page around the close-up.
            panOnDrag={false}
            panOnScroll={false}
            zoomOnScroll={false}
            zoomOnPinch={false}
            zoomOnDoubleClick={false}
            preventScrolling={false}
            proOptions={{ hideAttribution: true }}
          >
            {boundaryBoxes.length > 0 && (
              <DiagramBoundaryLayer
                boxes={boundaryBoxes}
                nodeRects={regions.elementRects}
                testIdPrefix="diagram-closeup"
                onLabelWidthChange={handleGroupLabelWidthChange}
                isArchitecture={isArchitecture}
              />
            )}
          </ReactFlow>
        </ReactFlowProvider>
      </Box>
    </DiagramCloseupWindow>
  );
};

/** The screen canvas as a close-up draws it: static, at natural size. */
const ScreenFlowStill: React.FC<{
  graphData: WorkflowGraphSurfaceData;
  highlightedIds: ReadonlySet<string>;
  onLayout: React.ComponentProps<typeof JourneyCanvas>["onLayout"];
}> = ({ graphData, highlightedIds, onLayout }) => {
  const savedPositions = useMemo(
    () => new Map(getSavedNodePositions(graphData.layout)),
    [graphData.layout],
  );
  const scope = getUxFlowScreenScope(graphData.workflow);

  return (
    <Box
      sx={{
        width: "max-content",
        "& [data-testid='html-css-open-in-browser']": { display: "none" },
      }}
    >
      <JourneyCanvas
        readOnly
        steps={graphData.steps}
        edges={graphData.edges}
        savedPositions={savedPositions}
        onLayout={onLayout}
        renderScreen={(step) => {
          const screen = renderLinkedScreen({ step, scope });
          return highlightedIds.has(step.id)
            ? renderHighlightedScreen(screen)
            : screen;
        }}
      />
    </Box>
  );
};

const NO_HIGHLIGHT: ReadonlySet<string> = new Set();

/**
 * Draws a screen flow out of sight and reports where its screens land, again
 * whenever their measured sizes change. Screen sizes are only known once drawn.
 */
export const DiagramScreenFlowMeasure: React.FC<{
  graphData: WorkflowGraphSurfaceData;
  onMeasure: (
    diagramId: string,
    screens: ReadonlyMap<string, DiagramRect>,
  ) => void;
}> = ({ graphData, onMeasure }) => {
  const diagramId = graphData.workflow.id;
  const handleLayout = useCallback(
    (screens: ReadonlyMap<string, ScreenBox>, isMeasured: boolean) => {
      if (isMeasured) {
        onMeasure(diagramId, screens);
      }
    },
    [diagramId, onMeasure],
  );

  return (
    <Box
      inert
      aria-hidden
      data-testid="diagram-screen-flow-measure"
      sx={{
        position: "absolute",
        width: 0,
        height: 0,
        overflow: "hidden",
        visibility: "hidden",
      }}
    >
      <ScreenFlowStill
        graphData={graphData}
        highlightedIds={NO_HIGHLIGHT}
        onLayout={handleLayout}
      />
    </Box>
  );
};

/** Screen flows: the same screen canvas, cropped around the highlighted screens. */
const DiagramScreenFlowCloseup: React.FC<
  DiagramCloseupProps & { width: number }
> = ({ graphData, highlightedStepIds, width }) => {
  // Known once the canvas has placed its screens; it reports again as they load.
  const [screens, setScreens] = useState<ReadonlyMap<string, ScreenBox>>();
  const highlightedIds = new Set(highlightedStepIds);
  const connections = graphData.edges.map((edge) => ({
    source: edge.sourceNodeId,
    target: edge.targetNodeId,
  }));
  const focusIds = new Set([
    ...highlightedIds,
    ...connections
      .filter(
        ({ source, target }) =>
          highlightedIds.has(source) || highlightedIds.has(target),
      )
      .flatMap(({ source, target }) => [source, target]),
  ]);
  const unionScreens = (ids: ReadonlySet<string>) =>
    unionDiagramRects(
      [...(screens ?? [])].flatMap(([id, box]) => (ids.has(id) ? [box] : [])),
    );
  const focus = unionScreens(focusIds);
  const highlight = unionScreens(highlightedIds);
  const frame =
    focus && highlight
      ? frameDiagramCloseup({ width, focus, highlight })
      : undefined;

  return (
    <DiagramCloseupWindow
      diagramId={graphData.workflow.id}
      height={frame?.height ?? DIAGRAM_CLOSEUP_MIN_HEIGHT}
      hiddenConnectionCount={
        frame && screens
          ? countHiddenConnections({
              connections,
              highlightedIds,
              elementRects: screens,
              frame,
              width,
            })
          : 0
      }
      background={(theme) => JOURNEY_CANVAS_COLOR[theme.palette.mode]}
    >
      <Box
        inert
        sx={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "max-content",
          pointerEvents: "none",
          visibility: frame ? "visible" : "hidden",
          transformOrigin: "0 0",
          transform: frame
            ? `translate(${frame.viewport.x}px, ${frame.viewport.y}px) scale(${frame.viewport.zoom})`
            : undefined,
        }}
      >
        <ScreenFlowStill
          graphData={graphData}
          highlightedIds={highlightedIds}
          onLayout={setScreens}
        />
      </Box>
    </DiagramCloseupWindow>
  );
};

/** Sequence Diagrams: the whole lifeline drawing, fit to the close-up width. */
const DiagramSequenceCloseup: React.FC<
  DiagramCloseupProps & { width: number }
> = ({ graphData, highlightedStepIds, width }) => {
  const model = buildSurfaceSequenceModel(graphData);
  const geometry = getSequenceGeometry(model);
  const zoom = Math.min(1, width / geometry.width);

  return (
    <DiagramCloseupWindow
      diagramId={graphData.workflow.id}
      height={Math.ceil(geometry.height * zoom)}
      hiddenConnectionCount={0}
      background={SEQUENCE_CANVAS_BACKGROUND}
    >
      <Box
        inert
        sx={{
          position: "absolute",
          top: 0,
          left: 0,
          pointerEvents: "none",
          transformOrigin: "0 0",
          transform: `scale(${zoom})`,
        }}
      >
        <SequenceCanvas
          model={model}
          highlightedIds={new Set(highlightedStepIds)}
          selectedMessageId={null}
        />
      </Box>
    </DiagramCloseupWindow>
  );
};

export const isScreenFlow = (graphData: WorkflowGraphSurfaceData): boolean =>
  getDiagramMetadata(graphData.workflow)?.kind === "UX_FLOW";

/**
 * Where a close-up would place each element, in the pixels it draws them in.
 * A screen flow's rows are estimated until `DiagramScreenFlowMeasure` reports
 * them.
 */
export const resolveDiagramCloseupRects = async (
  graphData: WorkflowGraphSurfaceData,
): Promise<ReadonlyMap<string, DiagramRect>> => {
  const hydrated = hydrateWorkflowGraphEdges(graphData);
  if (isSequenceDiagram(hydrated)) {
    return getSequenceParticipantRects(buildSurfaceSequenceModel(hydrated));
  }
  if (isScreenFlow(hydrated)) {
    return estimateJourneyScreenBoxes(
      hydrated.steps,
      hydrated.edges,
      new Map(getSavedNodePositions(hydrated.layout)),
    );
  }

  const authoredPositions = getSavedDisplayPositions(
    hydrated.layout,
    DEFAULT_WORKFLOW_GRAPH_SIZE_MODE,
  );
  const buildModel = (
    positions: WorkflowGraphModelOptions["authoredPositions"],
  ) =>
    buildWorkflowGraphModel(hydrated, {
      authoredPositions: positions,
      disableLinks: true,
    });
  let model = buildModel(authoredPositions);
  if (!authoredPositions?.size) {
    const arranged = await computeAutomaticDiagramLayout(
      getDiagramLayoutInput(model, getDiagramGroups(hydrated)),
    );
    model = buildModel(arranged);
  }

  return new Map(
    model.nodes.map((node) => [node.id, getDiagramElementRect(node)]),
  );
};

/**
 * A static close-up of a Diagram, zoomed to the highlighted elements and what
 * connects directly to them. It draws what the full Diagram draws, and neither
 * pans nor zooms.
 */
export const DiagramCloseup: React.FC<DiagramCloseupProps> = ({
  graphData,
  highlightedStepIds,
}) => {
  const [measureRef, width] = useElementWidth();
  const hydrated = useHydratedDiagramData(graphData);
  const Closeup = !hydrated
    ? DiagramGraphCloseup
    : isSequenceDiagram(hydrated)
      ? DiagramSequenceCloseup
      : isScreenFlow(hydrated)
        ? DiagramScreenFlowCloseup
        : DiagramGraphCloseup;

  return (
    <Box
      {...DIAGRAM_DRAWING_ATTRIBUTES}
      ref={measureRef}
      sx={{ ...diagramDrawingFontSx, width: "100%", minWidth: 0 }}
    >
      {hydrated && width > 0 ? (
        <Closeup
          graphData={hydrated}
          highlightedStepIds={highlightedStepIds}
          width={width}
        />
      ) : (
        <DiagramCloseupPlaceholder />
      )}
    </Box>
  );
};

export const WorkflowMentionInlineRenderer: React.FC<
  WorkflowMentionInlineRendererProps
> = (props) => {
  const { presentation } = useMentionExpansion();
  // Badge-only hosts skip the graph surface and its hydration reads.
  if (presentation === "badge") {
    return <MentionBadgeInner mention={props.mention} mode={props.mode} />;
  }
  // The shared card draws Diagram graphs only; legacy workflow tokens keep the
  // inline graph surface.
  if (presentation === "card" && isDiagramMention(props.mention)) {
    return <WorkItemMentionInlineRenderer {...props} />;
  }
  return <ExpandedWorkflowMention {...props} />;
};

const ExpandedWorkflowMention: React.FC<WorkflowMentionInlineRendererProps> = ({
  mention,
  mode,
}) => {
  const editorContext = useContext(MentionEditorContext);
  const projectContext = useProjectContext();
  const context = editorContext ?? projectContext;
  const organizationId = context?.organizationId ?? "";
  const projectId = context?.projectId ?? "";
  const isDiagram = isDiagramMention(mention);
  const canLoadWorkflow =
    (isWorkflowMention(mention) || isDiagram) && !!context;
  const workflowMentionRef = useRef<HTMLDivElement | null>(null);
  const scrollPolicy = useOptionalConversationScrollPolicy();
  const scrollOwnerRef =
    scrollPolicy?.mode === "owned" ? scrollPolicy.ownerRef : null;
  const [isHydrationEligible, setIsHydrationEligible] = useState(
    () => typeof IntersectionObserver === "undefined",
  );

  useEffect(() => {
    if (!canLoadWorkflow || isHydrationEligible) {
      return;
    }

    const element = workflowMentionRef.current;
    if (!element) {
      return;
    }

    if (typeof IntersectionObserver === "undefined") {
      setIsHydrationEligible(true);
      return;
    }

    let observer: IntersectionObserver | null = null;
    const owner = scrollOwnerRef?.current;
    try {
      observer = new IntersectionObserver(
        (entries) => {
          if (
            entries.some(
              (entry) => entry.target === element && entry.isIntersecting,
            )
          ) {
            setIsHydrationEligible(true);
            observer?.disconnect();
          }
        },
        {
          root: owner?.contains(element) ? owner : null,
          rootMargin: WORKFLOW_MENTION_PRELOAD_ROOT_MARGIN,
        },
      );
      observer.observe(element);
    } catch {
      setIsHydrationEligible(true);
    }

    return () => {
      observer?.disconnect();
    };
  }, [canLoadWorkflow, isHydrationEligible, scrollOwnerRef]);

  const graphQuery = useWorkItemGraph(
    organizationId,
    projectId,
    mention.entityId,
    {
      enabled: canLoadWorkflow && isHydrationEligible,
      incidentRelationshipTypes: isDiagram
        ? ["GUARANTEES", "IMPLEMENTS", "CONSUMES"]
        : undefined,
    },
  );
  const nodeTypeQuery = useWorkItemTypeByKey(
    canLoadWorkflow && isHydrationEligible ? organizationId : undefined,
    canLoadWorkflow && isHydrationEligible ? projectId : undefined,
    canLoadWorkflow && isHydrationEligible && isDiagram
      ? "DIAGRAM_ELEMENT"
      : undefined,
  );
  const workflowTypeQuery = useWorkItemTypeByKey(
    canLoadWorkflow && isHydrationEligible ? organizationId : undefined,
    canLoadWorkflow && isHydrationEligible ? projectId : undefined,
    canLoadWorkflow && isHydrationEligible
      ? isDiagram
        ? "DIAGRAM"
        : "workflow"
      : undefined,
  );
  const graphAggregate = graphQuery.data;
  const workflow = graphAggregate?.root ?? null;

  if (!canLoadWorkflow) {
    return <MentionBadgeInner mention={mention} mode={mode} />;
  }

  const content = !isHydrationEligible ? (
    <WorkflowMentionPlaceholder mention={mention} />
  ) : !graphQuery.isFetched ||
    !workflowTypeQuery.isFetched ||
    (isDiagram && !nodeTypeQuery.isFetched) ? (
    <WorkflowMentionSkeleton mention={mention} />
  ) : graphQuery.error ||
    workflowTypeQuery.error ||
    (isDiagram && nodeTypeQuery.error) ||
    !graphAggregate ||
    !(isWorkflow(workflow) || workflow?.type.toUpperCase() === "DIAGRAM") ||
    !workflowTypeQuery.workItemTypeDefinition ? (
    <WorkflowMentionUnavailable mention={mention} />
  ) : (
    <WorkflowGraphSurface
      graphData={{
        workflow,
        steps: graphAggregate.children.filter((step) =>
          isDiagram
            ? step.type.toUpperCase() === "DIAGRAM_ELEMENT"
            : isWorkflowStep(step),
        ),
        edges: graphAggregate.relationships,
        participation: graphAggregate.participation,
        workflowTypeDefinition: workflowTypeQuery.workItemTypeDefinition,
        nodeTypeDefinition: nodeTypeQuery.workItemTypeDefinition,
        layout: graphAggregate.layout,
      }}
      allowFullscreen
    />
  );

  return (
    <Box
      ref={workflowMentionRef}
      data-testid="workflow-inline-mention"
      data-workflow-id={mention.entityId}
      data-workflow-hydration-state={
        isHydrationEligible ? "eligible" : "deferred"
      }
      sx={{ display: "block", width: "100%" }}
    >
      {content}
    </Box>
  );
};

export const renderMentionNode = (
  mention: EntityMention,
  mode?: MentionMode,
): React.ReactNode =>
  isWorkflowMention(mention) || isDiagramMention(mention) ? (
    <WorkflowMentionInlineRenderer mention={mention} mode={mode} />
  ) : isReportMention(mention) ? (
    <ReportMentionInlineRenderer mention={mention} mode={mode} />
  ) : isWorkItemMention(mention) ? (
    <WorkItemMentionInlineRenderer
      mention={mention}
      mode={mode}
      renderDiagram={renderMentionNode}
    />
  ) : (
    <MentionBadgeInner mention={mention} mode={mode} />
  );

const WORKFLOW_GRAPH_THUMBNAIL_PADDING = 24;

const getThumbnailNodeSize = (
  node: WorkflowGraphNode,
): { width: number; height: number } => ({
  width: node.width ?? node.measured?.width ?? node.data.cardSize.width,
  height: node.height ?? node.measured?.height ?? node.data.cardSize.height,
});

/** The element's role color; without one it is drawn as a neutral box. */
const getThumbnailElementColors = ({
  data,
}: WorkflowGraphNode): ArchitectureCardColors | undefined =>
  data.architecture?.colors ??
  getDiagramRoleColors(data.diagramRoleKey, data.diagramNotation);

function DiagramThumbnailName({
  name,
  width,
}: {
  name: string;
  width: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(false);

  useLayoutEffect(() => {
    const label = ref.current;
    if (label) {
      setFits(
        label.scrollHeight <= 28 && label.scrollWidth <= label.clientWidth,
      );
    }
  }, [name, width]);

  return (
    <Box
      component="span"
      ref={ref}
      data-testid="diagram-thumbnail-name"
      sx={{
        position: fits ? "static" : "absolute",
        visibility: fits ? "visible" : "hidden",
        width,
        flexShrink: 0,
        fontSize: 12,
        lineHeight: "14px",
        overflowWrap: "anywhere",
      }}
    >
      {name}
    </Box>
  );
}

/**
 * Read-only miniature of a Sequence Diagram: the lifeline drawing scaled to
 * fit a fixed-height box. The host card owns clicks.
 */
export const SequenceThumbnail: React.FC<{
  graphData: WorkflowGraphSurfaceData;
  height: number;
}> = ({ graphData, height }) => {
  const [measureRef, width] = useElementWidth();
  const model = buildSurfaceSequenceModel(graphData);
  const geometry = getSequenceGeometry(model);
  const scale =
    width > 0
      ? Math.min(1, width / geometry.width, height / geometry.height)
      : 1;

  return (
    <Box
      ref={measureRef}
      inert
      data-testid="sequence-thumbnail"
      sx={{
        height,
        overflow: "hidden",
        pointerEvents: "none",
        borderRadius: 1,
        position: "relative",
        bgcolor: SEQUENCE_CANVAS_BACKGROUND,
      }}
    >
      <Box
        sx={{
          position: "absolute",
          top: 0,
          left: "50%",
          transform: `translateX(-50%) scale(${scale})`,
          transformOrigin: "top center",
          visibility: width > 0 ? "visible" : "hidden",
        }}
      >
        <SequenceCanvas
          model={model}
          highlightedIds={new Set()}
          selectedMessageId={null}
        />
      </Box>
    </Box>
  );
};

export interface WorkflowGraphThumbnailProps {
  graphData: WorkflowGraphSurfaceData;
}

/**
 * Read-only miniature of a whole Diagram or workflow graph. Saved authored
 * positions win; otherwise the remembered layout engine arranges the graph.
 * The entire graph fits proportionally, with role colors and icons, group
 * boundaries and readable names.
 */
export const WorkflowGraphThumbnail: React.FC<WorkflowGraphThumbnailProps> = ({
  graphData,
}) => {
  const hydratedGraphData = useMemo(
    () => hydrateWorkflowGraphEdges(graphData),
    [graphData],
  );
  // The miniature keeps the opened Diagram's footprints, spacing and colors.
  const { presentation, positionSpread, canvasColor, architectureEdgeColor } =
    useDiagramPresentationStyle(hydratedGraphData.workflow);
  const authoredPositions = useMemo(
    () =>
      getSavedDisplayPositions(
        hydratedGraphData.layout,
        DEFAULT_WORKFLOW_GRAPH_SIZE_MODE,
        positionSpread,
      ),
    [hydratedGraphData.layout, positionSpread],
  );
  const baseModel = useMemo(
    () =>
      buildWorkflowGraphModel(hydratedGraphData, {
        disableLinks: true,
        authoredPositions,
        presentation,
      }),
    [authoredPositions, hydratedGraphData, presentation],
  );
  const hasAuthoredLayout = Boolean(authoredPositions?.size);
  const thumbnailGroups = useMemo(
    () => getDiagramGroups(hydratedGraphData),
    [hydratedGraphData],
  );
  const comparison = useAutomaticDiagramLayout(
    {
      ...diagramLayoutGroupsFor(
        thumbnailGroups,
        baseModel.nodes.flatMap((node) =>
          node.type === WORKFLOW_STEP_NODE_TYPE ? [node.id] : [],
        ),
      ),
      nodes: baseModel.nodes.flatMap((node) =>
        node.type === WORKFLOW_STEP_NODE_TYPE
          ? [
              {
                id: node.id,
                title: node.data.title,
                width: node.data.cardSize.width,
                height: node.data.cardSize.height,
              },
            ]
          : [],
      ),
      edges: baseModel.edges.map((edge) => ({
        source: edge.source,
        target: edge.target,
        label:
          edge.type === WORKFLOW_FLOW_EDGE_TYPE ? (edge.data?.label ?? "") : "",
      })),
    },
    !hasAuthoredLayout,
  );
  const graphModel = useMemo(
    () =>
      comparison.positions
        ? buildWorkflowGraphModel(hydratedGraphData, {
            disableLinks: true,
            authoredPositions: comparison.positions,
            presentation,
          })
        : baseModel,
    [baseModel, comparison.positions, hydratedGraphData, presentation],
  );
  const theme = useTheme();
  const [measureRef, width] = useElementWidth();
  const shapes = useMemo(() => {
    const boxes = new Map(
      graphModel.nodes.map((node) => {
        const size = getThumbnailNodeSize(node);
        return [
          node.id,
          {
            x: node.position.x,
            y: node.position.y,
            ...size,
            round: node.type === WORKFLOW_STEP_NODE_TYPE,
            architecture:
              node.type === WORKFLOW_STEP_NODE_TYPE
                ? node.data.architecture
                : undefined,
            colors: getThumbnailElementColors(node),
          },
        ] as const;
      }),
    );
    if (boxes.size === 0) return null;
    const boundaryBoxes = computeBoundaryBoxes(
      thumbnailGroups,
      Array.from(boxes, ([id, box]) => ({ id, ...box })),
    );
    const bounds = unionDiagramRects([...boxes.values(), ...boundaryBoxes])!;
    const pad = WORKFLOW_GRAPH_THUMBNAIL_PADDING;
    const lines = graphModel.edges.flatMap((edge) => {
      const source = boxes.get(edge.source);
      const target = boxes.get(edge.target);
      return source && target
        ? [
            {
              id: edge.id,
              x1: source.x + source.width / 2,
              y1: source.y + source.height / 2,
              x2: target.x + target.width / 2,
              y2: target.y + target.height / 2,
            },
          ]
        : [];
    });
    return {
      x: bounds.x - pad,
      y: bounds.y - pad,
      width: bounds.width + pad * 2,
      height: bounds.height + pad * 2,
      boxes: Array.from(boxes.entries()),
      boundaryBoxes,
      lines,
      strokeScale: Math.max(bounds.width, bounds.height) / 300,
    };
  }, [graphModel.edges, graphModel.nodes, thumbnailGroups]);

  if (comparison.pending) {
    return <VisualArtifactPreviewLoading testId="diagram-thumbnail-loading" />;
  }

  const scale = shapes
    ? Math.min(
        width / shapes.width,
        VISUAL_ARTIFACT_PREVIEW_HEIGHT / shapes.height,
      )
    : 0;
  // Everything drawn over the picture is placed in the card's own pixels.
  const toPreviewRect = (rect: DiagramRect): DiagramRect => {
    const origin = shapes ?? { x: 0, y: 0, width: 0, height: 0 };
    return {
      x: (width - origin.width * scale) / 2 + (rect.x - origin.x) * scale,
      y:
        (VISUAL_ARTIFACT_PREVIEW_HEIGHT - origin.height * scale) / 2 +
        (rect.y - origin.y) * scale,
      width: rect.width * scale,
      height: rect.height * scale,
    };
  };
  const strokeWidth = Math.max(2, (shapes?.strokeScale ?? 0) * 2);
  const previewBoundaries =
    scale > 0
      ? (shapes?.boundaryBoxes ?? []).map((box) => ({
          ...box,
          ...toPreviewRect(box),
        }))
      : [];
  // An element's outline reaches half its width past the element.
  const previewElementRects = (shapes?.boxes ?? []).map(([, box]) =>
    toPreviewRect({
      x: box.x - strokeWidth / 2,
      y: box.y - strokeWidth / 2,
      width: box.width + strokeWidth,
      height: box.height + strokeWidth,
    }),
  );

  return (
    <VisualArtifactPreviewContent>
      <Box
        {...DIAGRAM_DRAWING_ATTRIBUTES}
        ref={measureRef}
        data-diagram-preview
        data-testid="workflow-graph-thumbnail"
        aria-hidden
        sx={{
          ...diagramDrawingFontSx,
          position: "relative",
          width: "100%",
          height: "100%",
          overflow: "hidden",
          borderRadius: 1,
          pointerEvents: "none",
          bgcolor: canvasColor,
        }}
      >
        <DiagramThumbnailBoundaries
          boxes={previewBoundaries}
          scale={scale}
          isArchitecture={presentation.kind === "architecture"}
        />
        {shapes && (
          <svg
            // Positioned so connections and elements paint above boundaries.
            style={{ position: "relative" }}
            width="100%"
            height="100%"
            viewBox={`${shapes.x} ${shapes.y} ${shapes.width} ${shapes.height}`}
            preserveAspectRatio="xMidYMid meet"
          >
            {shapes.lines.map((line) => (
              <line
                key={line.id}
                {...{ x1: line.x1, y1: line.y1, x2: line.x2, y2: line.y2 }}
                stroke={
                  presentation.kind === "architecture"
                    ? architectureEdgeColor
                    : theme.palette.text.secondary
                }
                strokeWidth={Math.max(2, shapes.strokeScale * 1.5)}
              />
            ))}
            {shapes.boxes.map(([id, box]) => (
              <rect
                key={id}
                data-testid="workflow-graph-thumbnail-node"
                x={box.x}
                y={box.y}
                width={box.width}
                height={box.height}
                data-diagram-presentation={
                  box.architecture ? "architecture" : "default"
                }
                rx={
                  Math.min(box.width, box.height) /
                  (box.architecture ? 24 : box.round ? 6 : 10)
                }
                fill={box.colors?.fill ?? theme.palette.background.paper}
                stroke={box.colors?.fill ?? DIAGRAM_NEUTRAL_OUTLINE}
                strokeWidth={strokeWidth}
              />
            ))}
          </svg>
        )}
        {shapes &&
          scale > 0 &&
          graphModel.nodes.map((node) => {
            if (node.type !== WORKFLOW_STEP_NODE_TYPE) {
              return null;
            }

            const size = getThumbnailNodeSize(node);
            const {
              x: left,
              y: top,
              width: boxWidth,
              height: boxHeight,
            } = toPreviewRect({ ...node.position, ...size });
            const iconSize = Math.min(18, boxWidth * 0.65, boxHeight * 0.65);
            const labelWidth = boxWidth - iconSize - 12;
            const labelLeft = node.position.x + (iconSize + 6) / scale;
            const canShowName =
              labelWidth >= 40 &&
              boxHeight >= 32 &&
              !shapes.boxes.some(
                ([id, box]) =>
                  id !== node.id &&
                  box.round &&
                  box.x < node.position.x + size.width &&
                  box.x + box.width > labelLeft &&
                  box.y < node.position.y + size.height &&
                  box.y + box.height > node.position.y,
              );
            const Icon =
              node.data.diagramRoleIcon ?? getDiagramRoleIcon("GENERIC");
            // Start and End sit on their round badge, sized to the icon so
            // the card keeps its height; the element itself stays neutral.
            const markerColors = getDiagramMarkerBadgeColors(
              node.data.diagramRoleKey,
              theme.palette.mode,
            );
            const roleIcon = markerColors ? (
              <Box
                component="span"
                data-testid="diagram-thumbnail-marker-badge"
                data-diagram-marker={node.data.diagramRoleKey}
                sx={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                  width: iconSize,
                  height: iconSize,
                  borderRadius: "50%",
                  bgcolor: markerColors.background,
                  color: markerColors.color,
                }}
              >
                <Icon
                  data-testid="diagram-thumbnail-role-icon"
                  sx={{ fontSize: iconSize * 0.8 }}
                />
              </Box>
            ) : (
              <Icon
                data-testid="diagram-thumbnail-role-icon"
                sx={{ fontSize: iconSize, flexShrink: 0 }}
              />
            );

            return (
              <Box
                key={node.id}
                sx={{
                  position: "absolute",
                  left,
                  top,
                  width: boxWidth,
                  height: boxHeight,
                  display: "flex",
                  justifyContent: "center",
                  alignItems: "center",
                  gap: "4px",
                  color: getThumbnailElementColors(node)
                    ? ARCHITECTURE_TEXT_COLOR
                    : "text.primary",
                }}
              >
                {roleIcon}
                {canShowName && (
                  <DiagramThumbnailName
                    name={node.data.title}
                    width={labelWidth}
                  />
                )}
              </Box>
            );
          })}
        <DiagramThumbnailGroupNames
          boxes={previewBoundaries}
          elementRects={previewElementRects}
        />
      </Box>
    </VisualArtifactPreviewContent>
  );
};
