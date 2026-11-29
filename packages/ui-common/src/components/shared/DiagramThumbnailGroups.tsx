import { Box } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { getDiagramBoundarySx } from "./diagramBoundaryStyle";
import type { DiagramRect } from "./diagramDrawingBounds";
import type { DiagramBoundaryBox } from "./diagramGroupBoundaries";

/** Where a group's name sits inside its boundary, in screen pixels. */
const NAME_INSET = { x: 8, y: 4 };
/** Keeps a name clear of the widest boundary border. */
const BORDER_CLEARANCE = 1.5;

interface NameSize {
  width: number;
  height: number;
}

const overlaps = (left: DiagramRect, right: DiagramRect): boolean =>
  left.x < right.x + right.width &&
  right.x < left.x + left.width &&
  left.y < right.y + right.height &&
  right.y < left.y + left.height;

/** Whether the rect lies wholly within the boundary's border. */
const isInside = (rect: DiagramRect, boundary: DiagramRect): boolean =>
  rect.x >= boundary.x + BORDER_CLEARANCE &&
  rect.y >= boundary.y + BORDER_CLEARANCE &&
  rect.x + rect.width <= boundary.x + boundary.width - BORDER_CLEARANCE &&
  rect.y + rect.height <= boundary.y + boundary.height - BORDER_CLEARANCE;

/**
 * The groups whose names can be read without covering anything: each fits
 * inside its own boundary, clear of elements, of names already shown and of
 * other boundaries' borders. Boxes are decided in order, outermost first.
 */
const getReadableGroupNames = (
  boxes: readonly DiagramBoundaryBox[],
  nameSizes: ReadonlyMap<string, NameSize>,
  elementRects: readonly DiagramRect[],
): ReadonlySet<string> => {
  const shown = new Map<string, DiagramRect>();
  boxes.forEach((box) => {
    const size = nameSizes.get(box.id);
    if (!size?.width) {
      return;
    }

    const name = {
      x: box.x + NAME_INSET.x,
      y: box.y + NAME_INSET.y,
      ...size,
    };
    const coversSomething = [...elementRects, ...shown.values()].some((rect) =>
      overlaps(name, rect),
    );
    const crossesBorder = boxes.some(
      (other) =>
        other.id !== box.id && overlaps(name, other) && !isInside(name, other),
    );
    if (isInside(name, box) && !coversSomething && !crossesBorder) {
      shown.set(box.id, name);
    }
  });
  return new Set(shown.keys());
};

/**
 * Group boundaries on a preview card. Boxes arrive in preview pixels, so their
 * borders stay visible however far the Diagram is scaled down.
 */
export const DiagramThumbnailBoundaries: React.FC<{
  boxes: readonly DiagramBoundaryBox[];
  scale: number;
  isArchitecture: boolean;
}> = ({ boxes, scale, isArchitecture }) => {
  const theme = useTheme();
  return boxes.map((box) => (
    <Box
      key={box.id}
      data-testid="diagram-thumbnail-boundary"
      data-group-id={box.id}
      data-meaning={box.meaning}
      data-depth={box.depth}
      data-color={box.color}
      sx={{
        position: "absolute",
        boxSizing: "border-box",
        left: box.x,
        top: box.y,
        width: box.width,
        height: box.height,
        // The opened Diagram's corner radius, scaled with the picture.
        borderRadius: 2 * scale,
        ...getDiagramBoundarySx(theme, box, isArchitecture),
      }}
    />
  ));
};

/** Reports its rendered size, which decides whether it can be shown. */
const DiagramThumbnailGroupName: React.FC<{
  box: DiagramBoundaryBox;
  isShown: boolean;
  onMeasure: (groupId: string, size: NameSize) => void;
}> = ({ box, isShown, onMeasure }) => {
  const theme = useTheme();
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }

    const report = () =>
      onMeasure(box.id, {
        width: element.offsetWidth,
        height: element.offsetHeight,
      });
    report();
    if (typeof ResizeObserver === "undefined") {
      return;
    }

    // Web fonts can load after the first measurement.
    const resizeObserver = new ResizeObserver(report);
    resizeObserver.observe(element);
    return () => resizeObserver.disconnect();
  }, [box.id, box.label, onMeasure]);

  return (
    <Box
      component="span"
      ref={ref}
      data-testid="diagram-thumbnail-group-name"
      data-group-id={box.id}
      sx={{
        position: "absolute",
        left: box.x + NAME_INSET.x,
        top: box.y + NAME_INSET.y,
        visibility: isShown ? "visible" : "hidden",
        color: theme.palette.diagramGroups[box.color],
        fontSize: 11,
        fontWeight: 600,
        lineHeight: "14px",
        whiteSpace: "nowrap",
      }}
    >
      {box.label}
    </Box>
  );
};

/** Group names on a preview card, each shown only where it can be read. */
export const DiagramThumbnailGroupNames: React.FC<{
  boxes: readonly DiagramBoundaryBox[];
  elementRects: readonly DiagramRect[];
}> = ({ boxes, elementRects }) => {
  const [nameSizes, setNameSizes] = useState<ReadonlyMap<string, NameSize>>(
    new Map(),
  );
  const handleMeasure = useCallback((groupId: string, size: NameSize) => {
    setNameSizes((current) => {
      const previous = current.get(groupId);
      return previous?.width === size.width && previous.height === size.height
        ? current
        : new Map(current).set(groupId, size);
    });
  }, []);
  const readable = getReadableGroupNames(boxes, nameSizes, elementRects);

  return boxes.map((box) => (
    <DiagramThumbnailGroupName
      key={box.id}
      box={box}
      isShown={readable.has(box.id)}
      onMeasure={handleMeasure}
    />
  ));
};
