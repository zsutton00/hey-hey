import React, { useId } from "react";
import { Box, Typography, useTheme, type Theme } from "@mui/material";
import { blue, green, orange, purple, red, teal } from "@mui/material/colors";
import sum from "lodash/sum.js";
import type { DiagramGroupColor } from "../../api";
import {
  DIAGRAM_DRAWING_ATTRIBUTES,
  diagramDrawingFontSx,
} from "./diagramDrawing";
import {
  describeSequenceMessage,
  type SequenceMessage,
  type SequenceModel,
} from "./sequenceDiagram";

const PADDING = 16;
const COLUMN_WIDTH = 176;
const LABEL_LINE_HEIGHT = 20;
const LABEL_GAP = 4;
/** Horizontal padding and border around a group label's text. */
const LABEL_CHROME = 18;
/** No glyph of the label font is wider, so a label never needs more lines. */
const LABEL_CHAR_WIDTH = 13;
const BAND_HEIGHT = 26;
const BAND_GAP = 6;
const HEAD_HEIGHT = 44;
const HEAD_INSET = 10;
const ROW_HEIGHT = 52;
const ROW_TOP_GAP = 8;
const ARROW_OFFSET = 32;
const SELF_LOOP_WIDTH = 36;
const SELF_LOOP_HEIGHT = 14;
const TAIL = 20;

/** Solid fills only: selection and highlight never rely on transparency. */
const SELECTED_ROW_COLOR = { light: "#dce9fb", dark: "#1f3047" };
/**
 * Solid light fills for each group color; the border and text take the theme's
 * group color, which reads at 4.5:1 or better on these fills.
 */
const GROUP_FILL_LIGHT: Record<DiagramGroupColor, string> = {
  blue: blue[50],
  green: green[50],
  orange: orange[50],
  purple: purple[50],
  red: red[50],
  teal: teal[50],
};

/** A group's band or label colors: its identity color on a solid fill. */
const getGroupColors = (theme: Theme, color: DiagramGroupColor) => {
  const identity = theme.palette.diagramGroups[color];
  return {
    border: identity,
    text: identity,
    fill:
      theme.palette.mode === "light"
        ? GROUP_FILL_LIGHT[color]
        : theme.palette.background.paper,
  };
};
const PARTICIPANT_COLOR = {
  light: { fill: "#f4f6fa", border: "#9cacbf" },
  dark: { fill: "#242a33", border: "#5b6878" },
};
const LIFELINE_COLOR = { light: "#899ab2", dark: "#6d7c91" };
const MESSAGE_COLOR = { light: "#263d5b", dark: "#c3d0e2" };

export const SEQUENCE_CANVAS_BACKGROUND = (theme: Theme): string =>
  theme.palette.background.paper;

export interface SequenceGeometry {
  width: number;
  height: number;
  headTop: number;
  rowsTop: number;
  /** One height per labeled group, in model order. */
  labelHeights: number[];
  centerX: (index: number) => number;
}

/** Where the canvas draws everything, from participant and message order alone. */
export const getSequenceGeometry = (model: SequenceModel): SequenceGeometry => {
  const columns = Math.max(model.participants.length, 1);
  const width = PADDING * 2 + columns * COLUMN_WIDTH;

  // Each labeled group takes its own row, wrapping within the drawing's width.
  const charsPerLine = Math.floor(
    (columns * COLUMN_WIDTH - LABEL_CHROME) / LABEL_CHAR_WIDTH,
  );
  const labelHeights = model.labeledGroups.map(({ label }) => {
    const lines = Math.max(Math.ceil([...label].length / charsPerLine), 1);
    return lines * LABEL_LINE_HEIGHT + 2;
  });
  const labelRows = sum(labelHeights.map((height) => height + LABEL_GAP));
  const bandRows = model.bands.length > 0 ? BAND_HEIGHT + BAND_GAP : 0;
  const headTop = PADDING + labelRows + bandRows;
  const rowsTop = headTop + HEAD_HEIGHT + ROW_TOP_GAP;

  return {
    width,
    height: rowsTop + model.messages.length * ROW_HEIGHT + TAIL,
    headTop,
    rowsTop,
    labelHeights,
    centerX: (index) => PADDING + index * COLUMN_WIDTH + COLUMN_WIDTH / 2,
  };
};

/** Participant head boxes, in canvas pixels, keyed by participant id. */
export const getSequenceParticipantRects = (
  model: SequenceModel,
): Map<string, { x: number; y: number; width: number; height: number }> => {
  const geometry = getSequenceGeometry(model);
  return new Map(
    model.participants.map((participant) => [
      participant.id,
      {
        x: PADDING + participant.index * COLUMN_WIDTH + HEAD_INSET,
        y: geometry.headTop,
        width: COLUMN_WIDTH - HEAD_INSET * 2,
        height: geometry.height - geometry.headTop,
      },
    ]),
  );
};

export const SequenceLegend: React.FC = () => {
  const theme = useTheme();
  const color = MESSAGE_COLOR[theme.palette.mode];
  const sample = (dashed: boolean) => (
    <Box
      component="svg"
      aria-hidden
      width={22}
      height={8}
      sx={{ display: "block" }}
    >
      <line
        x1={0}
        y1={4}
        x2={22}
        y2={4}
        stroke={color}
        strokeWidth={2}
        strokeDasharray={dashed ? "5 3" : undefined}
      />
    </Box>
  );

  return (
    <Box
      data-testid="sequence-legend"
      sx={{ display: "flex", gap: 2, alignItems: "center" }}
    >
      {[
        { key: "call", label: "Call", dashed: false },
        { key: "reply", label: "Reply", dashed: true },
      ].map(({ key, label, dashed }) => (
        <Box
          key={key}
          data-testid={`sequence-legend-${key}`}
          sx={{ display: "flex", alignItems: "center", gap: 0.75 }}
        >
          {sample(dashed)}
          <Typography variant="caption" color="text.secondary">
            {label}
          </Typography>
        </Box>
      ))}
    </Box>
  );
};

const messagePath = (
  message: SequenceMessage,
  geometry: SequenceGeometry,
  index: number,
): string => {
  const y = geometry.rowsTop + index * ROW_HEIGHT + ARROW_OFFSET;
  const x1 = geometry.centerX(message.sourceIndex);
  if (message.isSelf) {
    const right = x1 + SELF_LOOP_WIDTH;
    const bottom = y + SELF_LOOP_HEIGHT;
    return `M ${x1} ${y} H ${right} V ${bottom} H ${x1 + 2}`;
  }
  const x2 = geometry.centerX(message.targetIndex);
  const end = x2 > x1 ? x2 - 2 : x2 + 2;
  return `M ${x1} ${y} H ${end}`;
};

export interface SequenceCanvasProps {
  model: SequenceModel;
  /** Participants and messages a review or close-up calls out. */
  highlightedIds: ReadonlySet<string>;
  selectedMessageId: string | null;
  /** Makes each message a button. Omitted where messages are read-only. */
  onSelectMessage?: (messageId: string) => void;
}

/**
 * The lifeline presentation of a Sequence Diagram: participants across the
 * top in order, messages top to bottom by position. Layout comes only from
 * participant and message order, never from saved coordinates.
 */
export const SequenceCanvas: React.FC<SequenceCanvasProps> = ({
  model,
  highlightedIds,
  selectedMessageId,
  onSelectMessage,
}) => {
  const theme = useTheme();
  const mode = theme.palette.mode;
  const markerId = `sequence-arrow-${useId().replace(/:/g, "")}`;
  const geometry = getSequenceGeometry(model);
  const messageColor = MESSAGE_COLOR[mode];
  const participantColor = PARTICIPANT_COLOR[mode];
  const highlightOutline = `2px solid ${theme.palette.success.main}`;

  if (model.participants.length === 0) {
    return (
      <Box
        data-testid="sequence-canvas-empty"
        sx={{ p: 3, color: "text.secondary", typography: "body2" }}
      >
        This Sequence Diagram has no participants yet.
      </Box>
    );
  }

  return (
    <Box
      {...DIAGRAM_DRAWING_ATTRIBUTES}
      data-testid="sequence-canvas"
      sx={{
        ...diagramDrawingFontSx,
        position: "relative",
        width: geometry.width,
        height: geometry.height,
        bgcolor: SEQUENCE_CANVAS_BACKGROUND,
        color: "text.primary",
      }}
    >
      {model.labeledGroups.length > 0 ? (
        <Box
          data-testid="sequence-group-labels"
          sx={{
            position: "absolute",
            top: PADDING,
            left: PADDING,
            right: PADDING,
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            gap: `${LABEL_GAP}px`,
          }}
        >
          {model.labeledGroups.map((group, index) => {
            const colors = getGroupColors(theme, group.color);
            return (
              <Box
                key={group.id}
                data-testid="sequence-group-label"
                data-group-id={group.id}
                data-group-color={group.color}
                sx={{
                  boxSizing: "border-box",
                  maxWidth: "100%",
                  height: geometry.labelHeights[index],
                  px: 1,
                  border: `1px solid ${colors.border}`,
                  borderRadius: 1,
                  bgcolor: colors.fill,
                  color: colors.text,
                  fontSize: 12,
                  fontWeight: 650,
                  wordBreak: "break-all",
                  lineHeight: `${LABEL_LINE_HEIGHT}px`,
                }}
              >
                {group.label}
              </Box>
            );
          })}
        </Box>
      ) : null}
      {model.bands.map((group) => {
        const colors = getGroupColors(theme, group.color);
        return (
          <Box
            key={group.id}
            data-testid="sequence-group-band"
            data-group-id={group.id}
            data-group-color={group.color}
            data-first-participant={model.participants[group.firstIndex]?.id}
            data-last-participant={model.participants[group.lastIndex]?.id}
            sx={{
              position: "absolute",
              top: geometry.headTop - BAND_HEIGHT - BAND_GAP,
              left: PADDING + group.firstIndex * COLUMN_WIDTH + HEAD_INSET / 2,
              width:
                (group.lastIndex - group.firstIndex + 1) * COLUMN_WIDTH -
                HEAD_INSET,
              height: BAND_HEIGHT,
              border: `1px solid ${colors.border}`,
              borderRadius: 1,
              bgcolor: colors.fill,
              color: colors.text,
              fontSize: 12,
              fontWeight: 650,
              lineHeight: `${BAND_HEIGHT - 2}px`,
              textAlign: "center",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {group.label}
          </Box>
        );
      })}
      <Box
        component="svg"
        aria-hidden
        width={geometry.width}
        height={geometry.height}
        // Above the message rows so a selected row's fill never hides its arrow.
        sx={{
          position: "absolute",
          inset: 0,
          pointerEvents: "none",
          zIndex: 1,
        }}
      >
        <defs>
          <marker
            id={markerId}
            viewBox="0 0 10 10"
            refX={9}
            refY={5}
            markerWidth={7}
            markerHeight={7}
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill={messageColor} />
          </marker>
        </defs>
        {model.participants.map((participant) => (
          <line
            key={participant.id}
            data-testid="sequence-lifeline"
            x1={geometry.centerX(participant.index)}
            x2={geometry.centerX(participant.index)}
            y1={geometry.headTop + HEAD_HEIGHT}
            y2={geometry.height - PADDING / 2}
            stroke={LIFELINE_COLOR[mode]}
            strokeWidth={1}
            strokeDasharray="4 4"
          />
        ))}
        {model.messages.map((message, index) => (
          <path
            key={message.id}
            data-testid="sequence-message-arrow"
            data-message-id={message.id}
            data-reply={message.isReply ? "true" : "false"}
            d={messagePath(message, geometry, index)}
            fill="none"
            stroke={messageColor}
            strokeWidth={2}
            strokeDasharray={message.isReply ? "6 4" : undefined}
            markerEnd={`url(#${markerId})`}
          />
        ))}
      </Box>
      <Box
        component="ol"
        aria-label="Participants"
        sx={{ listStyle: "none", m: 0, p: 0 }}
      >
        {model.participants.map((participant) => (
          <Box
            component="li"
            key={participant.id}
            data-testid="sequence-participant"
            data-participant-id={participant.id}
            data-highlighted={
              highlightedIds.has(participant.id) ? "true" : "false"
            }
            sx={{
              position: "absolute",
              top: geometry.headTop,
              left: PADDING + participant.index * COLUMN_WIDTH + HEAD_INSET,
              width: COLUMN_WIDTH - HEAD_INSET * 2,
              height: HEAD_HEIGHT,
              display: "grid",
              placeItems: "center",
              px: 1,
              border: `1px solid ${participantColor.border}`,
              borderRadius: 1,
              bgcolor: participantColor.fill,
              fontSize: 13,
              fontWeight: 650,
              textAlign: "center",
              overflow: "hidden",
              outline: highlightedIds.has(participant.id)
                ? highlightOutline
                : undefined,
              outlineOffset: 2,
            }}
          >
            <Box
              component="span"
              sx={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                maxWidth: "100%",
              }}
            >
              {participant.name}
            </Box>
          </Box>
        ))}
      </Box>
      <Box
        component="ol"
        aria-label="Messages"
        data-testid="sequence-messages"
        sx={{ listStyle: "none", m: 0, p: 0 }}
      >
        {model.messages.map((message, index) => {
          const description = describeSequenceMessage(
            message,
            model.participants,
          );
          const left = Math.min(
            geometry.centerX(message.sourceIndex),
            geometry.centerX(message.targetIndex),
          );
          const span = Math.abs(
            geometry.centerX(message.targetIndex) -
              geometry.centerX(message.sourceIndex),
          );
          const caption = (
            <Box
              component="span"
              data-testid="sequence-message-caption"
              sx={{
                position: "absolute",
                top: 6,
                left: message.isSelf ? left + 8 : left,
                width: message.isSelf ? COLUMN_WIDTH - 12 : span,
                textAlign: message.isSelf ? "left" : "center",
                fontSize: 13,
                fontWeight: 600,
                color: messageColor,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              <Box
                component="span"
                data-testid="sequence-message-number"
                sx={{
                  mr: 0.5,
                  fontWeight: 750,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {message.number}
              </Box>
              {message.label}
            </Box>
          );
          const isSelected = message.id === selectedMessageId;

          return (
            <Box
              component="li"
              key={message.id}
              data-testid="sequence-message"
              data-message-id={message.id}
              data-message-number={message.number}
              data-reply={message.isReply ? "true" : "false"}
              data-selected={isSelected ? "true" : "false"}
              data-highlighted={
                highlightedIds.has(message.id) ? "true" : "false"
              }
              aria-label={description}
              sx={{
                position: "absolute",
                top: geometry.rowsTop + index * ROW_HEIGHT,
                left: 0,
                width: geometry.width,
                height: ROW_HEIGHT,
                borderRadius: 1,
                bgcolor: isSelected ? SELECTED_ROW_COLOR[mode] : undefined,
                outline: highlightedIds.has(message.id)
                  ? highlightOutline
                  : undefined,
                outlineOffset: -2,
              }}
            >
              {onSelectMessage ? (
                <Box
                  component="button"
                  type="button"
                  data-testid="sequence-message-select"
                  aria-label={description}
                  aria-pressed={isSelected}
                  onClick={() => onSelectMessage(message.id)}
                  sx={{
                    all: "unset",
                    position: "absolute",
                    inset: 0,
                    cursor: "pointer",
                    borderRadius: 1,
                    "&:focus-visible": {
                      outline: `2px solid ${theme.palette.primary.main}`,
                    },
                  }}
                >
                  {caption}
                </Box>
              ) : (
                caption
              )}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
};
