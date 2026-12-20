import React, { useId, type ComponentType } from "react";
import {
  Box,
  IconButton,
  Tooltip,
  Typography,
  useTheme,
  type SvgIconProps,
  type Theme,
} from "@mui/material";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import { Link as RouterLink } from "react-router-dom";
import { blue, green, orange, purple, red, teal } from "@mui/material/colors";
import sum from "lodash/sum.js";
import type { DiagramGroupColor } from "../../api";
import {
  DIAGRAM_DRAWING_ATTRIBUTES,
  diagramDrawingFontSx,
} from "./diagramDrawing";
import {
  formatDiagramSemanticLabel,
  WorkflowGraphDirectEntityLinkStrip,
  type WorkflowGraphRenderedEntityLink,
} from "./diagramElementDirectLinks";
import { getDiagramRoleIcon } from "./diagramElementRoles";
import {
  describeSequenceMessage,
  type SequenceMessage,
  type SequenceModel,
} from "./sequenceDiagram";

const PADDING = 16;
const COLUMN_WIDTH = 200;
const LABEL_LINE_HEIGHT = 20;
const LABEL_GAP = 4;
/** Horizontal padding and border around a group label's text. */
const LABEL_CHROME = 18;
/** No glyph of the label font is wider, so a label never needs more lines. */
const LABEL_CHAR_WIDTH = 13;
const BAND_HEIGHT = 26;
const BAND_GAP = 6;
const HEAD_INSET = 10;
const ICON_SIZE = 32;
const ICON_GAP = 4;
const NAME_FONT_SIZE = 14;
const NAME_LINE_HEIGHT = 18;
const ROLE_LINE_HEIGHT = 16;
const HEAD_BOTTOM_GAP = 10;
/** The row of linked-entity icons under a participant's role. */
const LINK_ICON_SIZE = 24;
const LINK_ICON_GAP = 2;
const LINK_ROW_HEIGHT = LINK_ICON_SIZE + 4;
const CAPTION_FONT_SIZE = 13;
const CAPTION_LINE_HEIGHT = 18;
/** Space either side of a caption, so it never touches a lifeline. */
const CAPTION_INSET = 4;
const ROW_TOP_GAP = 8;
const CAPTION_ARROW_GAP = 6;
const ROW_BOTTOM_GAP = 12;
const SELF_LOOP_WIDTH = 64;
const SELF_LOOP_HEIGHT = 14;
const TAIL = 20;

/**
 * Generous average glyph widths of the bold name and semibold caption fonts.
 * Overestimating only adds space; text is never cut to fit.
 */
const NAME_CHAR_WIDTH = 8;
const CAPTION_CHAR_WIDTH = 7.5;

/**
 * Lines `text` takes when wrapped at spaces in `width` pixels. A word longer
 * than a line breaks anywhere, as the drawing's `overflow-wrap` does.
 */
const estimateWrappedLines = (
  text: string,
  width: number,
  charWidth: number,
): number => {
  const perLine = Math.max(Math.floor(width / charWidth), 1);
  let lines = 1;
  let used = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const length = [...word].length;
    const needed = used === 0 ? length : used + 1 + length;
    if (needed <= perLine) {
      used = needed;
      continue;
    }
    if (used > 0) {
      lines += 1;
    }
    lines += Math.ceil(length / perLine) - 1;
    used = length % perLine || perLine;
  }
  return lines;
};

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
const LIFELINE_COLOR = { light: "#9cabb9", dark: "#6d7c91" };
const CALL_COLOR = { light: "#263d5b", dark: "#c3d0e2" };
const REPLY_COLOR = { light: "#526b81", dark: "#a3b3c6" };
/** The selected message's caption and arrow. */
const SELECTED_COLOR = { light: "#226c63", dark: "#7fcabd" };
/** A called-out participant or message: text and arrow, never a box. */
const HIGHLIGHT_COLOR = { light: "#2e7d32", dark: "#81c784" };
const NUMBER_COLOR = { light: "#526b84", dark: "#9fb0c4" };
const ROLE_COLOR = { light: "#52687e", dark: "#a3b3c6" };
/** The first participant's icon takes the accent; the rest share one color. */
const ICON_COLOR = {
  first: { light: "#286962", dark: "#7fcabd" },
  other: { light: "#456982", dark: "#9db8cc" },
};

export const SEQUENCE_CANVAS_BACKGROUND = (theme: Theme): string =>
  theme.palette.background.paper;

export interface SequenceRow {
  top: number;
  height: number;
  /** The arrow's y, from the row's top. The caption sits above it. */
  arrowOffset: number;
}

export interface SequenceGeometry {
  width: number;
  height: number;
  headTop: number;
  headHeight: number;
  /** One height per labeled group, in model order. */
  labelHeights: number[];
  /** One row per message, in message order. */
  rows: SequenceRow[];
  centerX: (index: number) => number;
}

/** "3 Read report": what a caption shows, for estimating its lines. */
const captionText = (message: SequenceMessage) =>
  `${message.number} ${message.label}`;

/** The caption's box: over the span it connects, or beside a self loop. */
const captionBox = (
  message: SequenceMessage,
  centerX: SequenceGeometry["centerX"],
) => {
  if (message.isSelf) {
    return { left: centerX(message.sourceIndex), width: COLUMN_WIDTH };
  }
  const source = centerX(message.sourceIndex);
  const target = centerX(message.targetIndex);
  return { left: Math.min(source, target), width: Math.abs(target - source) };
};

/**
 * Where the canvas draws everything, from participant and message order and
 * the length of their text. Names and captions wrap; rows grow to hold them.
 */
export const getSequenceGeometry = (
  model: SequenceModel,
  hasLinkRow = false,
): SequenceGeometry => {
  const columns = Math.max(model.participants.length, 1);
  const centerX = (index: number) =>
    PADDING + index * COLUMN_WIDTH + COLUMN_WIDTH / 2;
  // A self message on the last participant draws its caption past the column.
  const lastIndex = columns - 1;
  const hasTrailingSelf = model.messages.some(
    (message) => message.isSelf && message.sourceIndex === lastIndex,
  );
  const width =
    PADDING * 2 +
    columns * COLUMN_WIDTH +
    (hasTrailingSelf ? COLUMN_WIDTH / 2 : 0);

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

  const nameLines = Math.max(
    ...model.participants.map(({ name }) =>
      estimateWrappedLines(
        name,
        COLUMN_WIDTH - HEAD_INSET * 2,
        NAME_CHAR_WIDTH,
      ),
    ),
    1,
  );
  const hasRoles = model.participants.some(({ role }) => role !== null);
  const headHeight =
    ICON_SIZE +
    ICON_GAP +
    nameLines * NAME_LINE_HEIGHT +
    (hasRoles ? ROLE_LINE_HEIGHT : 0) +
    (hasLinkRow ? LINK_ROW_HEIGHT : 0) +
    HEAD_BOTTOM_GAP;

  let top = headTop + headHeight + ROW_TOP_GAP;
  const rows = model.messages.map((message): SequenceRow => {
    const captionLines = estimateWrappedLines(
      captionText(message),
      captionBox(message, centerX).width - CAPTION_INSET * 2,
      CAPTION_CHAR_WIDTH,
    );
    const arrowOffset =
      ROW_TOP_GAP + captionLines * CAPTION_LINE_HEIGHT + CAPTION_ARROW_GAP;
    const height =
      arrowOffset + (message.isSelf ? SELF_LOOP_HEIGHT : 0) + ROW_BOTTOM_GAP;
    const row = { top, height, arrowOffset };
    top += height;
    return row;
  });

  return {
    width,
    height: top + TAIL,
    headTop,
    headHeight,
    labelHeights,
    rows,
    centerX,
  };
};

/** Participant columns, in canvas pixels, keyed by participant id. */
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

/** The participant's Diagram-open control and linked-entity icons, centered. */
const ParticipantLinkRow: React.FC<{
  access: SequenceParticipantAccess;
  context: SequenceParticipantsAccess;
  participantName: string;
}> = ({ access, context, participantName }) => {
  const { links, linkedDiagramHref } = access;
  if (links.length === 0 && linkedDiagramHref === undefined) {
    return null;
  }

  const DiagramIcon = context.DiagramIcon ?? OpenInNewIcon;
  const available =
    COLUMN_WIDTH -
    HEAD_INSET * 2 -
    (linkedDiagramHref ? LINK_ICON_SIZE + LINK_ICON_GAP : 0);
  const stripWidth = Math.min(
    links.length * (LINK_ICON_SIZE + LINK_ICON_GAP) - LINK_ICON_GAP,
    available,
  );

  return (
    <Box
      data-testid="sequence-participant-links"
      sx={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: HEAD_BOTTOM_GAP,
        height: LINK_ICON_SIZE,
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        gap: `${LINK_ICON_GAP}px`,
      }}
    >
      {linkedDiagramHref ? (
        <Tooltip title={`Open linked Diagram: ${participantName}`}>
          <IconButton
            component={RouterLink}
            to={linkedDiagramHref}
            className="nodrag nopan"
            aria-label={`Open linked Diagram: ${participantName}`}
            data-testid="sequence-participant-open-diagram"
            sx={{ width: LINK_ICON_SIZE, height: LINK_ICON_SIZE, p: 0 }}
          >
            <DiagramIcon sx={{ fontSize: "1rem" }} />
          </IconButton>
        </Tooltip>
      ) : null}
      {links.length > 0 ? (
        <Box
          sx={{
            position: "relative",
            width: stripWidth,
            height: LINK_ICON_SIZE,
          }}
        >
          <WorkflowGraphDirectEntityLinkStrip
            links={links}
            organizationId={context.organizationId}
            projectId={context.projectId}
            inset={{ left: 0, bottom: 0 }}
            maxWidth={available}
            buttonSize={LINK_ICON_SIZE}
          />
        </Box>
      ) : null}
    </Box>
  );
};

export const SequenceLegend: React.FC = () => {
  const theme = useTheme();
  const mode = theme.palette.mode;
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
        stroke={dashed ? REPLY_COLOR[mode] : CALL_COLOR[mode]}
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
  row: SequenceRow,
): string => {
  const y = row.top + row.arrowOffset;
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

type MessageTone = "call" | "reply" | "selected" | "highlighted";

const messageTone = (
  message: SequenceMessage,
  isSelected: boolean,
  isHighlighted: boolean,
): MessageTone => {
  if (isSelected) {
    return "selected";
  }
  if (isHighlighted) {
    return "highlighted";
  }
  return message.isReply ? "reply" : "call";
};

const TONE_COLORS: Record<MessageTone, { light: string; dark: string }> = {
  call: CALL_COLOR,
  reply: REPLY_COLOR,
  selected: SELECTED_COLOR,
  highlighted: HIGHLIGHT_COLOR,
};

/** What a participant offers beyond its drawing: its page, links and Diagram. */
export interface SequenceParticipantAccess {
  /** The element page; absent where links are disabled or it is unsaved. */
  href?: string;
  /** The Diagram a linked-Diagram participant stands for. */
  linkedDiagramHref?: string;
  links: readonly WorkflowGraphRenderedEntityLink[];
}

export interface SequenceParticipantsAccess {
  organizationId: string;
  projectId: string;
  byParticipantId: ReadonlyMap<string, SequenceParticipantAccess>;
  /** The Diagram work-item icon, for the open-linked-Diagram control. */
  DiagramIcon: ComponentType<SvgIconProps> | undefined;
}

const hasParticipantLinkRow = (
  access: SequenceParticipantsAccess | undefined,
): boolean =>
  access !== undefined &&
  [...access.byParticipantId.values()].some(
    ({ links, linkedDiagramHref }) =>
      links.length > 0 || linkedDiagramHref !== undefined,
  );

/** Geometry with room for the link row exactly when a participant needs it. */
export const getSequenceGeometryFor = (
  model: SequenceModel,
  access: SequenceParticipantsAccess | undefined,
): SequenceGeometry =>
  getSequenceGeometry(model, hasParticipantLinkRow(access));

export interface SequenceCanvasProps {
  model: SequenceModel;
  /** Makes participants open their page and show their linked items. */
  participantAccess?: SequenceParticipantsAccess;
  /** Participants and messages a review or close-up calls out. */
  highlightedIds: ReadonlySet<string>;
  selectedMessageId: string | null;
  /** Makes each message a button. Omitted where messages are read-only. */
  onSelectMessage?: (messageId: string) => void;
}

/**
 * The lifeline presentation of a Sequence Diagram: participants across the
 * top in order, messages top to bottom by position. Layout comes only from
 * participant and message order, never from saved coordinates. Names and
 * captions wrap in full; the drawing grows rather than cutting them short.
 */
export const SequenceCanvas: React.FC<SequenceCanvasProps> = ({
  model,
  highlightedIds,
  selectedMessageId,
  onSelectMessage,
  participantAccess,
}) => {
  const theme = useTheme();
  const mode = theme.palette.mode;
  const markerPrefix = `sequence-arrow-${useId().replace(/:/g, "")}`;
  const geometry = getSequenceGeometryFor(model, participantAccess);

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
            title={group.label}
            sx={{
              boxSizing: "border-box",
              position: "absolute",
              top: geometry.headTop - BAND_HEIGHT - BAND_GAP,
              left: PADDING + group.firstIndex * COLUMN_WIDTH + HEAD_INSET / 2,
              width:
                (group.lastIndex - group.firstIndex + 1) * COLUMN_WIDTH -
                HEAD_INSET,
              height: BAND_HEIGHT,
              // A label over its participants with a rule beneath, not a box.
              borderBottom: `1px solid ${colors.border}`,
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
        sx={{
          position: "absolute",
          inset: 0,
          pointerEvents: "none",
          zIndex: 1,
        }}
      >
        <defs>
          {(Object.keys(TONE_COLORS) as MessageTone[]).map((tone) => (
            <marker
              key={tone}
              id={`${markerPrefix}-${tone}`}
              viewBox="0 0 10 10"
              refX={9}
              refY={5}
              markerWidth={7}
              markerHeight={7}
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill={TONE_COLORS[tone][mode]} />
            </marker>
          ))}
        </defs>
        {model.participants.map((participant) => (
          <line
            key={participant.id}
            data-testid="sequence-lifeline"
            x1={geometry.centerX(participant.index)}
            x2={geometry.centerX(participant.index)}
            y1={geometry.headTop + geometry.headHeight}
            y2={geometry.height - PADDING / 2}
            stroke={LIFELINE_COLOR[mode]}
            strokeWidth={1}
            strokeDasharray="4 4"
          />
        ))}
        {model.messages.map((message, index) => {
          const tone = messageTone(
            message,
            message.id === selectedMessageId,
            highlightedIds.has(message.id),
          );
          return (
            <path
              key={message.id}
              data-testid="sequence-message-arrow"
              data-message-id={message.id}
              data-reply={message.isReply ? "true" : "false"}
              d={messagePath(message, geometry, geometry.rows[index]!)}
              fill="none"
              stroke={TONE_COLORS[tone][mode]}
              strokeWidth={2}
              strokeDasharray={message.isReply ? "6 4" : undefined}
              markerEnd={`url(#${markerPrefix}-${tone})`}
            />
          );
        })}
      </Box>
      <Box
        component="ol"
        aria-label="Participants"
        sx={{ listStyle: "none", m: 0, p: 0 }}
      >
        {model.participants.map((participant) => {
          const RoleIcon = getDiagramRoleIcon(participant.role ?? "GENERIC");
          const iconColor =
            participant.index === 0 ? ICON_COLOR.first : ICON_COLOR.other;
          const access = participantAccess?.byParticipantId.get(participant.id);
          return (
            <Box
              component="li"
              key={participant.id}
              data-testid="sequence-participant"
              data-participant-id={participant.id}
              data-highlighted={
                highlightedIds.has(participant.id) ? "true" : "false"
              }
              sx={{
                boxSizing: "border-box",
                position: "absolute",
                top: geometry.headTop,
                left: PADDING + participant.index * COLUMN_WIDTH + HEAD_INSET,
                width: COLUMN_WIDTH - HEAD_INSET * 2,
                height: geometry.headHeight,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                textAlign: "center",
                color: highlightedIds.has(participant.id)
                  ? HIGHLIGHT_COLOR[mode]
                  : undefined,
              }}
            >
              <RoleIcon
                aria-hidden
                data-testid="sequence-participant-icon"
                sx={{
                  width: ICON_SIZE,
                  height: ICON_SIZE,
                  flexShrink: 0,
                  mb: `${ICON_GAP}px`,
                  color: iconColor[mode],
                }}
              />
              <Box
                component={access?.href ? RouterLink : "span"}
                {...(access?.href
                  ? { to: access.href, className: "nodrag nopan" }
                  : {})}
                data-testid="sequence-participant-name"
                sx={{
                  maxWidth: "100%",
                  fontSize: NAME_FONT_SIZE,
                  fontWeight: 700,
                  lineHeight: `${NAME_LINE_HEIGHT}px`,
                  overflowWrap: "anywhere",
                  color: "inherit",
                  ...(access?.href
                    ? {
                        textDecoration: "none",
                        borderRadius: 0.5,
                        "&:hover": { textDecoration: "underline" },
                        "&:focus-visible": {
                          outline: `2px solid ${theme.palette.primary.main}`,
                        },
                      }
                    : {}),
                }}
              >
                {participant.name}
              </Box>
              {participant.role ? (
                <Box
                  component="span"
                  data-testid="sequence-participant-role"
                  sx={{
                    fontSize: 12,
                    fontWeight: 500,
                    lineHeight: `${ROLE_LINE_HEIGHT}px`,
                    color: ROLE_COLOR[mode],
                  }}
                >
                  {formatDiagramSemanticLabel(participant.role)}
                </Box>
              ) : null}
              {participantAccess && access ? (
                <ParticipantLinkRow
                  access={access}
                  context={participantAccess}
                  participantName={participant.name}
                />
              ) : null}
            </Box>
          );
        })}
      </Box>
      <Box
        component="ol"
        aria-label="Messages"
        data-testid="sequence-messages"
        sx={{ listStyle: "none", m: 0, p: 0 }}
      >
        {model.messages.map((message, index) => {
          const row = geometry.rows[index]!;
          const description = describeSequenceMessage(
            message,
            model.participants,
          );
          const isSelected = message.id === selectedMessageId;
          const tone = messageTone(
            message,
            isSelected,
            highlightedIds.has(message.id),
          );
          const box = captionBox(message, geometry.centerX);
          // Anchored to its arrow: a caption that wraps further grows upward
          // into its own row's space, never over the arrow below it.
          const caption = (
            <Box
              component="span"
              data-testid="sequence-message-caption"
              sx={{
                boxSizing: "border-box",
                position: "absolute",
                bottom: row.height - row.arrowOffset + CAPTION_ARROW_GAP,
                left: box.left,
                width: box.width,
                px: `${CAPTION_INSET}px`,
                textAlign: "center",
                fontSize: CAPTION_FONT_SIZE,
                fontWeight: 600,
                lineHeight: `${CAPTION_LINE_HEIGHT}px`,
                color: TONE_COLORS[tone][mode],
                whiteSpace: "normal",
                overflowWrap: "anywhere",
              }}
            >
              <Box
                component="span"
                data-testid="sequence-message-number"
                sx={{
                  display: "inline-block",
                  mr: 0.5,
                  fontWeight: 750,
                  fontVariantNumeric: "tabular-nums",
                  color:
                    tone === "call" || tone === "reply"
                      ? NUMBER_COLOR[mode]
                      : "inherit",
                }}
              >
                {message.number}
              </Box>
              {message.label}
            </Box>
          );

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
                top: row.top,
                left: 0,
                width: geometry.width,
                height: row.height,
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
