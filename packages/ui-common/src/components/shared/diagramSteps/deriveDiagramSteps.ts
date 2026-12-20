import type {
  AgentEdgeResponseDto,
  WorkflowTransitionRole,
} from "../../../api";
import { orderFlowScreenIds } from "../../ProposalGroupReview/deriveScreenNextOptions";
import { isFlowEdge } from "../diagramElementDirectLinks";
import {
  findUxFlowStartScreenId,
  getDiagramElementMetadata,
  getUserFlowStepDescription,
  getUserFlowStepKind,
  type GraphWorkItem,
  type UserFlowStepKind,
} from "../diagramElementMetadata";

/** The Diagram kinds that can be read as Steps. */
export type StepsDiagramKind = "UX_FLOW" | "PROCESS";

export type DiagramStepsSource = Pick<
  GraphWorkItem,
  "id" | "name" | "sections"
>;

export interface DeriveDiagramStepsInput {
  kind: StepsDiagramKind;
  steps: readonly DiagramStepsSource[];
  edges: readonly AgentEdgeResponseDto[];
  /** Saved coordinates; they only decide reading order when no start is marked. */
  savedPositions: ReadonlyMap<string, { x: number; y: number }>;
}

/** Where a path stops. */
export type StepsPathEnd =
  /** Reaches a step that is already numbered. */
  | { kind: "rejoin"; number: number }
  /** Names the numbered step a connection leads to (Diagrams with no marked connections). */
  | { kind: "goto"; number: number }
  /** The path closes on an END step. */
  | { kind: "end" }
  /** The path has no further connection. */
  | { kind: "stops" };

export interface StepsBranch {
  /** The step's number plus a letter, unique within the outline: "5a". */
  key: string;
  /** Choices read under their step; other paths are collected in "Other paths". */
  group: "choice" | "other";
  edgeId: string;
  role: WorkflowTransitionRole | null;
  /** The action label, or the condition when the connection has no label. */
  action: string | null;
  fromStepId: string;
  targetStepId: string;
  targetName: string;
  /** Steps first reached through this branch, in order. */
  path: StepsEntry[];
  end: StepsPathEnd;
}

/** How the main path leaves a step. */
export type StepsContinuation =
  | { kind: "next" }
  | { kind: "back"; number: number }
  | { kind: "choices" }
  | { kind: "end" }
  | { kind: "none" };

export interface StepsEntry {
  number: number;
  stepId: string;
  name: string;
  /** Screens, described steps and decisions of user flows; Process Diagram steps are "item". */
  stepKind: UserFlowStepKind | "item";
  description: string | null;
  /** The action leading on to the next step of the path, when it continues. */
  action: string | null;
  /** The connection the main path follows from this step, when it has one. */
  nextEdgeId: string | null;
  continuation: StepsContinuation;
  /** Lettered choices (and, in unmarked Diagrams, every connection) under this step. */
  choices: StepsBranch[];
}

export interface StepsSection {
  title: string;
  entries: StepsEntry[];
  otherPaths: StepsBranch[];
}

export interface DiagramStepsOutline {
  /** False when no connection records a role: no main path is claimed. */
  hasMainPath: boolean;
  sections: StepsSection[];
}

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const letterKey = (index: number): string => {
  let rest = index;
  let letters = "";
  do {
    letters = String.fromCharCode(97 + (rest % 26)) + letters;
    rest = Math.floor(rest / 26) - 1;
  } while (rest >= 0);

  return letters;
};

type FlowEdge = AgentEdgeResponseDto;

const actionOf = (edge: FlowEdge): string | null =>
  edge.actionLabel ?? edge.predicate ?? null;

/**
 * A Diagram read as numbered steps. Pure: everything comes from the steps,
 * flow connections, their recorded roles and labels. A role is never
 * inferred; a Diagram with no marked connections claims no main path.
 */
export const deriveDiagramSteps = ({
  kind,
  steps,
  edges,
  savedPositions,
}: DeriveDiagramStepsInput): DiagramStepsOutline => {
  const stepById = new Map(steps.map((step) => [step.id, step]));
  const flowEdges = edges.filter(
    (edge) =>
      isFlowEdge(edge) &&
      stepById.has(edge.sourceNodeId) &&
      stepById.has(edge.targetNodeId),
  );
  const outgoing = new Map<string, FlowEdge[]>();
  const incomingIds = new Set<string>();
  flowEdges.forEach((edge) => {
    outgoing.set(edge.sourceNodeId, [
      ...(outgoing.get(edge.sourceNodeId) ?? []),
      edge,
    ]);
    incomingIds.add(edge.targetNodeId);
  });
  const hasMainPath = flowEdges.some(
    (edge) => edge.transitionRole === "PRIMARY_PROGRESSION",
  );
  const hasAnyRole = flowEdges.some((edge) => Boolean(edge.transitionRole));
  const readingOrder = orderFlowScreenIds(
    {
      steps: steps.map(({ id, name }) => ({ id, name })),
      edges: flowEdges,
    },
    savedPositions,
  );

  const numbers = new Map<string, number>();
  const nameOf = (stepId: string) => stepById.get(stepId)?.name ?? stepId;
  const roleOf = (stepId: string) => {
    const step = stepById.get(stepId);

    return step ? getDiagramElementMetadata(step)?.role : undefined;
  };
  const isEnd = (stepId: string) => roleOf(stepId) === "END";

  // Without any recorded role the numbers are only reading order, so they are
  // assigned up front and every connection names the step it goes to.
  const flat = !hasAnyRole;

  const startIds = ((): string[] => {
    if (kind === "UX_FLOW") {
      const start = findUxFlowStartScreenId(steps);
      if (start) {
        return [start];
      }
    } else {
      const starts = steps
        .filter((step) => roleOf(step.id) === "START")
        .sort(
          (left, right) =>
            compareText(left.name, right.name) ||
            compareText(left.id, right.id),
        );
      if (starts.length > 0) {
        return starts.map(({ id }) => id);
      }
    }
    const roots = readingOrder.filter((id) => !incomingIds.has(id));

    return roots.length > 0 ? roots : readingOrder.slice(0, 1);
  })();

  const buildEntry = (stepId: string, number: number): StepsEntry => {
    const step = stepById.get(stepId)!;

    return {
      number,
      stepId,
      name: step.name,
      stepKind: kind === "UX_FLOW" ? getUserFlowStepKind(step) : "item",
      description: kind === "UX_FLOW" ? getUserFlowStepDescription(step) : null,
      action: null,
      nextEdgeId: null,
      continuation: { kind: "none" },
      choices: [],
    };
  };

  const buildSection = (title: string, roots: readonly string[]) => {
    const section: StepsSection = { title, entries: [], otherPaths: [] };
    let counter = numbers.size;
    const queue: StepsBranch[] = [];

    const newBranch = (
      entry: StepsEntry,
      edge: FlowEdge,
      group: StepsBranch["group"],
      letterIndex: number,
    ): StepsBranch => ({
      key: `${entry.number}${letterKey(letterIndex)}`,
      group,
      edgeId: edge.id,
      role: edge.transitionRole ?? null,
      action: actionOf(edge),
      fromStepId: entry.stepId,
      targetStepId: edge.targetNodeId,
      targetName: nameOf(edge.targetNodeId),
      path: [],
      end: { kind: "stops" },
    });

    // Numbers a step and describes how it leaves; branches resolve later.
    const visit = (stepId: string, inBranch: boolean): StepsEntry => {
      counter += 1;
      numbers.set(stepId, counter);
      const entry = buildEntry(stepId, counter);
      const leaving = outgoing.get(stepId) ?? [];
      let letterIndex = 0;

      if (flat) {
        leaving.forEach((edge) => {
          const branch = newBranch(entry, edge, "choice", letterIndex);
          letterIndex += 1;
          entry.choices.push(branch);
        });
        entry.continuation = isEnd(stepId) ? { kind: "end" } : { kind: "none" };

        return entry;
      }

      const forward = leaving.filter(
        (edge) => edge.transitionRole === "PRIMARY_PROGRESSION",
      );
      const others = leaving.filter(
        (edge) => edge.transitionRole !== "PRIMARY_PROGRESSION",
      );
      // Inside a branch, a step whose only way on is one recorded path reads
      // on through it ("Payment declined, tries again, back to step 2").
      const onward =
        forward.length === 1
          ? forward[0]
          : inBranch && forward.length === 0 && others.length === 1
            ? others.splice(0, 1)[0]
            : undefined;
      if (forward.length >= 2) {
        entry.continuation = { kind: "choices" };
        forward.forEach((edge) => {
          const branch = newBranch(entry, edge, "choice", letterIndex);
          letterIndex += 1;
          entry.choices.push(branch);
          queue.push(branch);
        });
      }
      others.forEach((edge) => {
        const branch = newBranch(entry, edge, "other", letterIndex);
        letterIndex += 1;
        section.otherPaths.push(branch);
        queue.push(branch);
      });
      if (onward) {
        entry.action = actionOf(onward);
        entry.nextEdgeId = onward.id;
        const targetNumber = numbers.get(onward.targetNodeId);
        entry.continuation =
          targetNumber === undefined
            ? { kind: "next" }
            : { kind: "back", number: targetNumber };
      } else if (forward.length === 0) {
        entry.continuation = isEnd(stepId) ? { kind: "end" } : { kind: "none" };
      }

      return entry;
    };

    // Follows single forward connections to steps not yet numbered.
    const walkChain = (
      firstStepId: string,
      inBranch: boolean,
    ): StepsEntry[] => {
      const entries: StepsEntry[] = [];
      let current: string | null = firstStepId;
      while (current !== null && !numbers.has(current)) {
        const entry = visit(current, inBranch);
        entries.push(entry);
        const nextEdge: FlowEdge | undefined =
          entry.continuation.kind === "next"
            ? flowEdges.find(({ id }) => id === entry.nextEdgeId)
            : undefined;
        current = nextEdge ? nextEdge.targetNodeId : null;
      }

      return entries;
    };

    const endOf = (entries: readonly StepsEntry[]): StepsPathEnd => {
      const last = entries[entries.length - 1];
      if (last?.continuation.kind === "end") {
        return { kind: "end" };
      }
      if (last?.continuation.kind === "back") {
        return { kind: "rejoin", number: last.continuation.number };
      }

      return { kind: "stops" };
    };

    roots.forEach((rootId) => {
      if (numbers.has(rootId)) {
        return;
      }
      const mainEntries = walkChain(rootId, false);
      section.entries.push(...mainEntries);
      let pending = queue.shift();
      while (pending) {
        const branch = pending;
        const targetNumber = numbers.get(branch.targetStepId);
        if (targetNumber !== undefined) {
          branch.end = { kind: "rejoin", number: targetNumber };
        } else {
          branch.path = walkChain(branch.targetStepId, true);
          branch.end = endOf(branch.path);
        }
        pending = queue.shift();
      }
    });

    return section;
  };

  const sections: StepsSection[] = [];

  if (flat) {
    // Reading order: a walk from each start, following connections in order.
    const orderIds: string[] = [];
    const seen = new Set<string>();
    const reach = (rootId: string) => {
      const stack = [rootId];
      while (stack.length > 0) {
        const id = stack.shift()!;
        if (seen.has(id)) {
          continue;
        }
        seen.add(id);
        orderIds.push(id);
        stack.push(...(outgoing.get(id) ?? []).map((e) => e.targetNodeId));
      }
    };
    startIds.forEach(reach);
    const reachedCount = orderIds.length;
    readingOrder.forEach(reach);
    orderIds.forEach((id, index) => numbers.set(id, index + 1));
    const entryOf = (id: string, index: number): StepsEntry => {
      const entry = buildEntry(id, index + 1);
      (outgoing.get(id) ?? []).forEach((edge, letterIndex) => {
        const target = numbers.get(edge.targetNodeId)!;
        entry.choices.push({
          key: `${entry.number}${letterKey(letterIndex)}`,
          group: "choice",
          edgeId: edge.id,
          role: null,
          action: actionOf(edge),
          fromStepId: id,
          targetStepId: edge.targetNodeId,
          targetName: nameOf(edge.targetNodeId),
          path: [],
          end: { kind: "goto", number: target },
        });
      });
      entry.continuation = isEnd(id) ? { kind: "end" } : { kind: "none" };

      return entry;
    };
    const entries = orderIds.map(entryOf);
    sections.push({
      title: "Steps",
      entries: entries.slice(0, reachedCount),
      otherPaths: [],
    });
    if (reachedCount < entries.length) {
      sections.push({
        title: "Not reached from the start",
        entries: entries.slice(reachedCount),
        otherPaths: [],
      });
    }

    return { hasMainPath: false, sections };
  }

  const startSections = startIds.map((startId) => ({
    startId,
    section: null as StepsSection | null,
  }));
  startSections.forEach((slot) => {
    if (numbers.has(slot.startId)) {
      return;
    }
    slot.section = buildSection("", [slot.startId]);
  });
  const filled = startSections.flatMap(({ startId, section }) =>
    section ? [{ startId, section }] : [],
  );
  filled.forEach(({ startId, section }) => {
    section.title =
      filled.length > 1
        ? `From ${nameOf(startId)}`
        : hasMainPath
          ? "Main path"
          : "Steps";
    sections.push(section);
  });

  const leftovers = readingOrder.filter((id) => !numbers.has(id));
  if (leftovers.length > 0) {
    sections.push(buildSection("Not reached from the start", leftovers));
  }

  return { hasMainPath, sections };
};
