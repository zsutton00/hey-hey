import { Position } from "@xyflow/react";
import type { DiagramGroup } from "../../api";
import { computeBoundaryBoxes } from "./diagramGroupBoundaries";
import type {
  getWorkflowEdgeLabelPosition,
  WorkflowGraphModel,
} from "./WorkflowMentionInlineRenderer";

/** Space between a boundary's left edge and its label. */
export const DIAGRAM_BOUNDARY_LABEL_INSET = 10;
/** Tallest a connection label renders: two caption lines. */
export const DIAGRAM_EDGE_LABEL_HEIGHT = 36;
/** How far a stepped connection runs out from an element before it turns. */
const CONNECTION_STUB_LENGTH = 20;

export interface DiagramRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type DrawingNode = WorkflowGraphModel["nodes"][number];
type DrawingEdge = WorkflowGraphModel["edges"][number];

interface HandleAnchor {
  x: number;
  y: number;
  side: Position;
}

const pointRect = (x: number, y: number): DiagramRect => ({
  x,
  y,
  width: 0,
  height: 0,
});

export const getDiagramElementRect = ({
  position,
  data,
}: DrawingNode): DiagramRect => ({
  ...position,
  width: data.cardSize.width,
  height: data.cardSize.height,
});

/** The smallest rectangle holding every given one. */
export const unionDiagramRects = (
  rects: readonly DiagramRect[],
): DiagramRect | undefined => {
  if (rects.length === 0) {
    return undefined;
  }

  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
};

/**
 * Group boxes with their labels. Labels do not wrap, so they can only widen a
 * box to the right.
 */
export const getDiagramGroupRects = (
  boxes: ReturnType<typeof computeBoundaryBoxes>,
  groupLabelWidths: ReadonlyMap<string, number>,
): DiagramRect[] => [
  ...boxes,
  ...boxes.map((box) => ({
    x: box.x,
    y: box.y,
    width: DIAGRAM_BOUNDARY_LABEL_INSET + (groupLabelWidths.get(box.id) ?? 0),
    height: 0,
  })),
];

/** Where a connection meets an element, matching the element's handles. */
const getHandleAnchor = (node: DrawingNode, handleId: string): HandleAnchor => {
  const { x, y } = node.position;
  const { cardSize, handles } = node.data;
  const { width, height } = cardSize;
  const spread = (length: number, ids: readonly string[]) =>
    (length * (ids.indexOf(handleId) + 1)) / (ids.length + 1);

  if (handleId === "left") {
    return { x, y: y + height / 2, side: Position.Left };
  }
  if (handleId === "right") {
    return { x: x + width, y: y + height / 2, side: Position.Right };
  }
  if (handleId === "cross-band-target") {
    return { x: x + width / 2, y, side: Position.Top };
  }
  if (handles.forwardSourceHandleIds.includes(handleId)) {
    return {
      x: x + width,
      y: y + spread(height, handles.forwardSourceHandleIds),
      side: Position.Right,
    };
  }
  if (handles.returnSourceHandleIds.includes(handleId)) {
    return {
      x: x + spread(width, handles.returnSourceHandleIds),
      y: y + height,
      side: Position.Bottom,
    };
  }
  if (handles.returnTargetHandleIds.includes(handleId)) {
    return {
      x: x + spread(width, handles.returnTargetHandleIds),
      y: y + height,
      side: Position.Bottom,
    };
  }
  const loopOffset = handleId === "loop-source" ? 0.35 : 0.65;
  return { x: x + width * loopOffset, y: y + height, side: Position.Bottom };
};

const stubEnd = ({ x, y, side }: HandleAnchor): DiagramRect => {
  switch (side) {
    case Position.Left:
      return pointRect(x - CONNECTION_STUB_LENGTH, y);
    case Position.Right:
      return pointRect(x + CONNECTION_STUB_LENGTH, y);
    case Position.Top:
      return pointRect(x, y - CONNECTION_STUB_LENGTH);
    case Position.Bottom:
      return pointRect(x, y + CONNECTION_STUB_LENGTH);
  }
};

/** The outermost points of a connection's path, plus its label. */
export const getDiagramConnectionRects = (
  edge: DrawingEdge,
  nodesById: ReadonlyMap<string, DrawingNode>,
  getLabelPosition: typeof getWorkflowEdgeLabelPosition,
): DiagramRect[] => {
  const sourceNode = nodesById.get(edge.source);
  const targetNode = nodesById.get(edge.target);
  if (!edge.data || !sourceNode || !targetNode) {
    return [];
  }

  const { route, sizeConfig, label } = edge.data;
  const source = getHandleAnchor(sourceNode, edge.sourceHandle ?? "right");
  const target = getHandleAnchor(targetNode, edge.targetHandle ?? "left");

  const pathRects =
    route.kind === "return"
      ? [pointRect(source.x, route.gutterY)]
      : route.kind === "local-return"
        ? [pointRect(route.gutterX, source.y)]
        : route.kind === "cross-band"
          ? [pointRect(route.gutterX, route.gutterY)]
          : [stubEnd(source), stubEnd(target)];
  if (!label?.trim()) {
    return pathRects;
  }

  const [labelX, labelY] = getLabelPosition({
    route,
    sourceX: source.x,
    sourceY: source.y,
    sourcePosition: source.side,
    targetX: target.x,
    targetY: target.y,
    pathLabelX: (source.x + target.x) / 2,
    pathLabelY: (source.y + target.y) / 2,
    sizeConfig,
  });
  const labelRect = {
    x: labelX - sizeConfig.edgeLabelWidth / 2,
    y: labelY + sizeConfig.edgeLabelYOffset,
    width: sizeConfig.edgeLabelWidth,
    height: DIAGRAM_EDGE_LABEL_HEIGHT,
  };
  return [...pathRects, labelRect];
};

/**
 * Bounds of everything a Diagram draws: element squares, group boxes and their
 * labels, and routed connections with their labels. It reads only the graph
 * model, so the result is known before the canvas has measured anything.
 * Group labels do not wrap, so their rendered widths are passed in once known;
 * they can only widen the drawing to the right.
 */
export function computeDiagramDrawingBounds({
  model,
  groups,
  groupLabelWidths,
  getLabelPosition,
}: {
  model: Pick<WorkflowGraphModel, "nodes" | "edges" | "canvasHeight">;
  groups: readonly DiagramGroup[];
  groupLabelWidths: ReadonlyMap<string, number>;
  getLabelPosition: typeof getWorkflowEdgeLabelPosition;
}): DiagramRect | undefined {
  if (model.nodes.length === 0) {
    return undefined;
  }

  const nodesById = new Map(model.nodes.map((node) => [node.id, node]));
  const elements = model.nodes.map((node) => ({
    id: node.id,
    ...getDiagramElementRect(node),
  }));
  const boxes = computeBoundaryBoxes(groups, elements);
  const connections = model.edges.flatMap((edge) =>
    getDiagramConnectionRects(edge, nodesById, getLabelPosition),
  );
  // The model reserves room below the elements for return and loop gutters.
  const usesBottomGutter = model.edges.some(
    ({ data }) => data?.route.kind === "return" || data?.route.kind === "loop",
  );

  const bounds = unionDiagramRects([
    ...elements,
    ...getDiagramGroupRects(boxes, groupLabelWidths),
    ...connections,
  ])!;
  const bottom = Math.max(
    bounds.y + bounds.height,
    ...(usesBottomGutter ? [model.canvasHeight] : []),
  );
  return { ...bounds, height: bottom - bounds.y };
}
