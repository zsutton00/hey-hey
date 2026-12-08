import {
  AgentEdgeCategory,
  WorkflowTransitionRole,
  type AgentEdgeResponseDto,
  type DiagramGroup,
  type DiagramGroupColor,
} from "../../api";
import {
  resolveDiagramGroupColors,
  resolveDiagramGroupMemberNodeId,
} from "./diagramGroupBoundaries";
import {
  getDiagramElementMetadata,
  type GraphWorkItem,
} from "./diagramElementMetadata";

type Position = { x: number; y: number };

export interface SequenceParticipant {
  id: string;
  name: string;
  index: number;
  /** The element role key (PERSON, DATABASE…), or null when none is set. */
  role: string | null;
}

export interface SequenceMessage {
  id: string;
  /**
   * The stored `messageOrder`, shown as text on every drawing so it matches
   * what agents read. Positions may skip values (2, 4); a message without one
   * (mid-draft or older data) continues after the highest shown number.
   */
  number: number;
  /** Dense 1..N rank in the sorted order: the editor's position control. */
  rank: number;
  label: string;
  sourceId: string;
  targetId: string;
  sourceIndex: number;
  targetIndex: number;
  isReply: boolean;
  isSelf: boolean;
}

/** A group drawn as a band over a contiguous run of participants. */
export interface SequenceGroupBand {
  id: string;
  label: string;
  /** Authored palette color, or the stable default every Diagram view shares. */
  color: DiagramGroupColor;
  firstIndex: number;
  lastIndex: number;
}

export interface SequenceModel {
  participants: SequenceParticipant[];
  messages: SequenceMessage[];
  bands: SequenceGroupBand[];
  /** Nested, overlapping or split groups: shown by label only. */
  labeledGroups: { id: string; label: string; color: DiagramGroupColor }[];
}

/**
 * A participant's creation facts. Saved items carry `createdAt`; items a
 * change set creates carry the index of their create operation instead.
 */
export type SequenceParticipantSource = Pick<
  GraphWorkItem,
  "id" | "name" | "createdAt" | "sections"
> & { creationIndex?: number | null };

export interface SequenceModelInput {
  steps: readonly SequenceParticipantSource[];
  edges: readonly Pick<
    AgentEdgeResponseDto,
    | "id"
    | "category"
    | "sourceNodeId"
    | "targetNodeId"
    | "actionLabel"
    | "transitionRole"
    | "messageOrder"
  >[];
  /** Saved layout positions keyed by step id. Only x is used. */
  positions: ReadonlyMap<string, Position>;
  groups: readonly DiagramGroup[];
}

type CreationEntry = {
  createdAt?: string;
  creationIndex?: number | null;
  index: number;
};

/** Saved items by creation time, then new items by create-operation order. */
const compareCreation = (a: CreationEntry, b: CreationEntry) => {
  const aIsNew = a.creationIndex !== undefined && a.creationIndex !== null;
  const bIsNew = b.creationIndex !== undefined && b.creationIndex !== null;
  if (aIsNew !== bIsNew) {
    return aIsNew ? 1 : -1;
  }
  if (aIsNew && bIsNew && a.creationIndex !== b.creationIndex) {
    return a.creationIndex! - b.creationIndex!;
  }
  if (a.createdAt && b.createdAt && a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? -1 : 1;
  }
  return a.index - b.index;
};

/**
 * Participants left to right by saved x. Participants without a saved position
 * follow: saved ones in creation order, then new ones in the order their
 * create operations appear.
 */
export const orderSequenceParticipants = (
  steps: SequenceModelInput["steps"],
  positions: SequenceModelInput["positions"],
): SequenceParticipant[] => {
  const entries = steps.map((step, index) => ({
    id: step.id,
    name: step.name,
    role: getDiagramElementMetadata(step)?.role ?? null,
    createdAt: step.createdAt,
    creationIndex: step.creationIndex,
    index,
    x: positions.get(step.id)?.x,
  }));
  const positioned = entries
    .filter((entry) => entry.x !== undefined)
    .sort((a, b) => a.x! - b.x! || compareCreation(a, b));
  const unpositioned = entries
    .filter((entry) => entry.x === undefined)
    .sort(compareCreation);

  return [...positioned, ...unpositioned].map(({ id, name, role }, index) => ({
    id,
    name,
    index,
    role,
  }));
};

/**
 * Flow links between participants, by `messageOrder`. Links without an order
 * (only possible mid-draft or on data that predates Sequence) follow in their
 * listed order, so the display numbering is always complete.
 */
export const orderSequenceMessageEdges = <
  Edge extends Pick<
    AgentEdgeResponseDto,
    "category" | "sourceNodeId" | "targetNodeId" | "messageOrder"
  >,
>(
  edges: readonly Edge[],
  participantIds: ReadonlySet<string>,
): Edge[] =>
  edges
    .map((edge, index) => ({ edge, index }))
    .filter(
      ({ edge }) =>
        edge.category === AgentEdgeCategory.Flow &&
        participantIds.has(edge.sourceNodeId) &&
        participantIds.has(edge.targetNodeId),
    )
    .sort((a, b) => {
      const left = a.edge.messageOrder ?? Number.POSITIVE_INFINITY;
      const right = b.edge.messageOrder ?? Number.POSITIVE_INFINITY;
      return left === right ? a.index - b.index : left - right;
    })
    .map(({ edge }) => edge);

const bandOrLabel = (
  groups: readonly DiagramGroup[],
  participants: readonly SequenceParticipant[],
): Pick<SequenceModel, "bands" | "labeledGroups"> => {
  const nodeIds = new Set(participants.map(({ id }) => id));
  const colors = resolveDiagramGroupColors(groups);
  const indexById = new Map(participants.map(({ id, index }) => [id, index]));
  const parentIds = new Set(
    groups.flatMap((group) =>
      group.parentGroupId ? [group.parentGroupId] : [],
    ),
  );
  const resolved = groups.flatMap((group) => {
    const indexes = group.members
      .map((member) => resolveDiagramGroupMemberNodeId(member, nodeIds))
      .flatMap((id) => (id === undefined ? [] : [indexById.get(id)!]))
      .sort((a, b) => a - b);
    return indexes.length > 0 ? [{ group, indexes }] : [];
  });
  const overlaps = (
    a: (typeof resolved)[number],
    b: (typeof resolved)[number],
  ) =>
    a.indexes[0]! <= b.indexes[b.indexes.length - 1]! &&
    b.indexes[0]! <= a.indexes[a.indexes.length - 1]!;

  const bands: SequenceGroupBand[] = [];
  const labeledGroups: SequenceModel["labeledGroups"] = [];
  for (const entry of resolved) {
    const { group, indexes } = entry;
    const first = indexes[0]!;
    const last = indexes[indexes.length - 1]!;
    const isContiguous = last - first + 1 === indexes.length;
    const isNested = Boolean(group.parentGroupId) || parentIds.has(group.id);
    const isOverlapping = resolved.some(
      (other) => other !== entry && overlaps(entry, other),
    );
    if (isContiguous && !isNested && !isOverlapping) {
      bands.push({
        id: group.id,
        label: group.label,
        color: colors.get(group.id)!,
        firstIndex: first,
        lastIndex: last,
      });
    } else {
      labeledGroups.push({
        id: group.id,
        label: group.label,
        color: colors.get(group.id)!,
      });
    }
  }

  return { bands, labeledGroups };
};

export const buildSequenceModel = ({
  steps,
  edges,
  positions,
  groups,
}: SequenceModelInput): SequenceModel => {
  const participants = orderSequenceParticipants(steps, positions);
  const indexById = new Map(participants.map(({ id, index }) => [id, index]));
  let lastNumber = 0;
  const messages = orderSequenceMessageEdges(
    edges,
    new Set(indexById.keys()),
  ).map((edge, index): SequenceMessage => {
    lastNumber = edge.messageOrder ?? lastNumber + 1;
    return {
      id: edge.id,
      number: lastNumber,
      rank: index + 1,
      label: edge.actionLabel?.trim() ?? "",
      sourceId: edge.sourceNodeId,
      targetId: edge.targetNodeId,
      sourceIndex: indexById.get(edge.sourceNodeId)!,
      targetIndex: indexById.get(edge.targetNodeId)!,
      isReply: edge.transitionRole === WorkflowTransitionRole.Return,
      isSelf: edge.sourceNodeId === edge.targetNodeId,
    };
  });

  return { participants, messages, ...bandOrLabel(groups, participants) };
};

/** "1. Open report. Reviewer to Report service. Reply" */
export const describeSequenceMessage = (
  message: SequenceMessage,
  participants: readonly SequenceParticipant[],
): string => {
  const source = participants[message.sourceIndex]?.name ?? "";
  const target = message.isSelf
    ? "itself"
    : (participants[message.targetIndex]?.name ?? "");
  return [
    `${message.number}. ${message.label || "Unlabeled message"}`,
    `${source} to ${target}`,
    ...(message.isReply ? ["Reply"] : []),
  ].join(". ");
};

/**
 * Moves one message to `position` (1-based rank) and returns the complete
 * 1..N order as identity keys. Positions outside the range are clamped.
 */
export const moveInSequenceOrder = (
  order: readonly string[],
  messageId: string,
  position: number,
): string[] => {
  const without = order.filter((id) => id !== messageId);
  const index = Math.min(Math.max(position, 1), without.length + 1) - 1;
  return [...without.slice(0, index), messageId, ...without.slice(index)];
};
