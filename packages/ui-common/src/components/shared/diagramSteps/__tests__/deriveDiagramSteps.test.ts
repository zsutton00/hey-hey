import { describe, expect, it } from "vitest";
import {
  AgentEdgeCategory,
  AgentEdgeType,
  type AgentEdgeResponseDto,
  type WorkflowTransitionRole,
} from "../../../../api";
import {
  deriveDiagramSteps,
  type DiagramStepsOutline,
  type StepsBranch,
  type StepsEntry,
} from "../deriveDiagramSteps";

const step = (
  id: string,
  name: string,
  metadata: Record<string, unknown> = { role: "GENERIC" },
) => ({
  id,
  name,
  sections: [
    {
      id: `${id}-metadata`,
      key: "diagramElementMetadata",
      order: 0,
      materializedMarkdown: JSON.stringify(metadata),
    },
  ],
});

const screen = (id: string, name: string, extra = {}) =>
  step(id, name, {
    role: "UI",
    canonicalReference: { entityType: "TASK", entityId: `mockup-${id}` },
    ...extra,
  });

const edge = (
  id: string,
  source: string,
  target: string,
  actionLabel: string | null,
  transitionRole?: WorkflowTransitionRole,
  extra: Partial<AgentEdgeResponseDto> = {},
): AgentEdgeResponseDto =>
  ({
    id,
    type: AgentEdgeType.Standard,
    category: AgentEdgeCategory.Flow,
    sourceNodeId: source,
    targetNodeId: target,
    actionLabel,
    transitionRole,
    ...extra,
  }) as AgentEdgeResponseDto;

const noPositions = new Map<string, { x: number; y: number }>();

const entriesOf = (outline: DiagramStepsOutline): StepsEntry[] => {
  const collect = (entries: readonly StepsEntry[]): StepsEntry[] =>
    entries.flatMap((entry) => [
      entry,
      ...collect(entry.choices.flatMap((branch) => branch.path)),
    ]);
  const branches = (entries: readonly StepsEntry[]): StepsBranch[] =>
    entries.flatMap((entry) => entry.choices);

  return outline.sections.flatMap((section) => {
    const main = collect(section.entries);
    const other = collect(section.otherPaths.flatMap((branch) => branch.path));
    return [
      ...main,
      ...other,
      ...collect(branches([...main, ...other]).flatMap((b) => b.path)),
    ];
  });
};

/** Every step and connection of the Diagram is in the outline or referenced by it. */
const expectEverythingShown = (
  outline: DiagramStepsOutline,
  stepIds: string[],
  edgeIds: string[],
) => {
  const seenEntries = new Map<string, StepsEntry>();
  const edgesShown = new Set<string>();
  const visit = (entry: StepsEntry) => {
    expect(seenEntries.has(entry.stepId)).toBe(false);
    seenEntries.set(entry.stepId, entry);
    if (entry.nextEdgeId) {
      edgesShown.add(entry.nextEdgeId);
    }
    entry.choices.forEach((branch) => {
      edgesShown.add(branch.edgeId);
      branch.path.forEach(visit);
    });
  };
  outline.sections.forEach((section) => {
    section.entries.forEach(visit);
    section.otherPaths.forEach((branch) => {
      edgesShown.add(branch.edgeId);
      branch.path.forEach(visit);
    });
  });

  expect([...seenEntries.keys()].sort()).toEqual([...stepIds].sort());
  expect([...edgesShown].sort()).toEqual([...edgeIds].sort());
  const numbers = [...seenEntries.values()].map(({ number }) => number);
  expect(new Set(numbers).size).toBe(numbers.length);
};

const checkout = () => ({
  steps: [
    screen("cart", "Cart", { role: "UI_START" }),
    screen("checkout", "Checkout"),
    screen("confirmation", "Order confirmation"),
    step("email", "Receives receipt email", { role: "GENERIC" }),
    step("keep", "Keep the order?", { role: "DECISION" }),
    step("parcel", "Parcel arrives", { role: "END" }),
    step("refund", "Gets a refund", { role: "END" }),
    step("declined", "Payment declined"),
  ],
  edges: [
    edge("e1", "cart", "checkout", "Clicks Checkout", "PRIMARY_PROGRESSION"),
    edge(
      "e2",
      "checkout",
      "confirmation",
      "Clicks Place order",
      "PRIMARY_PROGRESSION",
    ),
    edge(
      "e3",
      "confirmation",
      "email",
      "Order is accepted",
      "PRIMARY_PROGRESSION",
    ),
    edge("e4", "email", "keep", "Reads the receipt", "PRIMARY_PROGRESSION"),
    edge("e5", "keep", "parcel", "Keeps it", "PRIMARY_PROGRESSION"),
    edge("e6", "keep", "refund", "Cancels it", "PRIMARY_PROGRESSION"),
    edge("e7", "checkout", "declined", "Payment is declined", "ERROR_PATH"),
    edge("e8", "declined", "checkout", "Tries again", "RECOVERY"),
  ],
});

describe("deriveDiagramSteps", () => {
  it("numbers the main path from the start, letters forward choices and lists other paths by the step they leave", () => {
    const { steps, edges } = checkout();
    const outline = deriveDiagramSteps({
      kind: "UX_FLOW",
      steps,
      edges,
      savedPositions: noPositions,
    });

    expect(outline.hasMainPath).toBe(true);
    const [main] = outline.sections;
    expect(main.title).toBe("Main path");
    expect(main.entries.map(({ name, number }) => [number, name])).toEqual([
      [1, "Cart"],
      [2, "Checkout"],
      [3, "Order confirmation"],
      [4, "Receives receipt email"],
      [5, "Keep the order?"],
    ]);
    expect(main.entries[0].action).toBe("Clicks Checkout");
    expect(main.entries[4].stepKind).toBe("decision");

    // A decision's forward choices are lettered branches; none is the main path.
    const decision = main.entries[4];
    expect(decision.continuation.kind).toBe("choices");
    expect(
      decision.choices.map(({ key, action, end }) => [key, action, end]),
    ).toEqual([
      ["5a", "Keeps it", { kind: "end" }],
      ["5b", "Cancels it", { kind: "end" }],
    ]);

    // The declined payment leaves step 2 and comes back to it.
    expect(
      main.otherPaths.map(({ key, action, end }) => [key, action, end]),
    ).toEqual([["2a", "Payment is declined", { kind: "rejoin", number: 2 }]]);
    expect(main.otherPaths[0].path.map(({ name }) => name)).toEqual([
      "Payment declined",
    ]);
    expect(main.otherPaths[0].path[0]).toMatchObject({
      action: "Tries again",
      continuation: { kind: "back", number: 2 },
    });

    expectEverythingShown(
      outline,
      steps.map(({ id }) => id),
      edges.map(({ id }) => id),
    );
  });

  it("reads a forward loop as a reference to the earlier step", () => {
    const steps = [
      step("a", "Draft", { role: "START" }),
      step("b", "Review"),
      step("c", "Publish", { role: "END" }),
    ];
    const edges = [
      edge("e1", "a", "b", "Submits", "PRIMARY_PROGRESSION"),
      edge("e2", "b", "a", "Asks for changes", "PRIMARY_PROGRESSION"),
      edge("e3", "b", "c", "Approves", "PRIMARY_PROGRESSION"),
    ];
    const outline = deriveDiagramSteps({
      kind: "PROCESS",
      steps,
      edges,
      savedPositions: noPositions,
    });

    const review = outline.sections[0].entries[1];
    expect(review.choices.map(({ key, end }) => [key, end])).toEqual([
      ["2a", { kind: "rejoin", number: 1 }],
      ["2b", { kind: "end" }],
    ]);
    expect(review.choices[1].path.map(({ name }) => name)).toEqual(["Publish"]);
    expectEverythingShown(outline, ["a", "b", "c"], ["e1", "e2", "e3"]);
  });

  it("claims no main path for a Process Diagram whose connections record no role", () => {
    const steps = [
      step("s", "Receive request", { role: "START" }),
      step("t", "Triage"),
      step("u", "Fix"),
      step("v", "Close", { role: "END" }),
    ];
    const edges = [
      edge("e1", "s", "t", "Logged"),
      edge("e2", "t", "u", null, undefined, {
        type: AgentEdgeType.Conditional,
        predicate: "is a bug",
      }),
      edge("e3", "t", "v", "Not a bug"),
      edge("e4", "u", "v", "Done"),
    ];
    const outline = deriveDiagramSteps({
      kind: "PROCESS",
      steps,
      edges,
      savedPositions: noPositions,
    });

    expect(outline.hasMainPath).toBe(false);
    expect(outline.sections.map(({ title }) => title)).toEqual(["Steps"]);
    const [first, triage] = outline.sections[0].entries;
    expect(first.continuation.kind).not.toBe("next");
    expect(
      triage.choices.map(({ key, action, end }) => [key, action, end]),
    ).toEqual([
      ["2a", "is a bug", { kind: "goto", number: 3 }],
      ["2b", "Not a bug", { kind: "goto", number: 4 }],
    ]);
    expectEverythingShown(
      outline,
      ["s", "t", "u", "v"],
      ["e1", "e2", "e3", "e4"],
    );
  });

  it("lists connections without a role as other paths in a mixed Diagram", () => {
    const steps = [
      step("a", "Start", { role: "START" }),
      step("b", "Next"),
      step("c", "Side"),
    ];
    const edges = [
      edge("e1", "a", "b", "Goes", "PRIMARY_PROGRESSION"),
      edge("e2", "a", "c", "Maybe"),
    ];
    const outline = deriveDiagramSteps({
      kind: "PROCESS",
      steps,
      edges,
      savedPositions: noPositions,
    });

    expect(outline.sections[0].entries.map(({ name }) => name)).toEqual([
      "Start",
      "Next",
    ]);
    expect(
      outline.sections[0].otherPaths.map(({ key, role }) => [key, role]),
    ).toEqual([["1a", null]]);
    expectEverythingShown(outline, ["a", "b", "c"], ["e1", "e2"]);
  });

  it("gives each of several START steps its own section with numbering that runs on", () => {
    const steps = [
      step("a", "Web order", { role: "START" }),
      step("b", "Phone order", { role: "START" }),
      step("c", "Ship", { role: "END" }),
    ];
    const edges = [
      edge("e1", "a", "c", "Pays", "PRIMARY_PROGRESSION"),
      edge("e2", "b", "c", "Pays", "PRIMARY_PROGRESSION"),
    ];
    const outline = deriveDiagramSteps({
      kind: "PROCESS",
      steps,
      edges,
      savedPositions: noPositions,
    });

    expect(outline.sections.map(({ title }) => title)).toEqual([
      "From Phone order",
      "From Web order",
    ]);
    expect(
      entriesOf(outline).map(({ number, name }) => [number, name]),
    ).toEqual([
      [1, "Phone order"],
      [2, "Ship"],
      [3, "Web order"],
    ]);
    expect(outline.sections[1].entries[0].continuation).toEqual({
      kind: "back",
      number: 2,
    });
    expectEverythingShown(outline, ["a", "b", "c"], ["e1", "e2"]);
  });

  it("begins at the steps nothing leads to when no start is marked", () => {
    const steps = [step("z", "Last"), step("m", "Middle"), step("f", "First")];
    const edges = [
      edge("e1", "f", "m", "Then", "PRIMARY_PROGRESSION"),
      edge("e2", "m", "z", "Then", "PRIMARY_PROGRESSION"),
    ];
    const outline = deriveDiagramSteps({
      kind: "PROCESS",
      steps,
      edges,
      savedPositions: noPositions,
    });

    expect(outline.sections[0].entries.map(({ name }) => name)).toEqual([
      "First",
      "Middle",
      "Last",
    ]);
    expectEverythingShown(outline, ["z", "m", "f"], ["e1", "e2"]);
  });

  it("puts steps the start cannot reach in a final section", () => {
    const steps = [
      step("a", "Start", { role: "START" }),
      step("b", "Done", { role: "END" }),
      step("x", "Orphan"),
      step("y", "Orphan follow-up"),
    ];
    const edges = [
      edge("e1", "a", "b", "Finishes", "PRIMARY_PROGRESSION"),
      edge("e2", "x", "y", "Continues", "PRIMARY_PROGRESSION"),
      edge("e3", "y", "x", "Loops", "RETURN"),
    ];
    const outline = deriveDiagramSteps({
      kind: "PROCESS",
      steps,
      edges,
      savedPositions: noPositions,
    });

    expect(outline.sections.map(({ title }) => title)).toEqual([
      "Main path",
      "Not reached from the start",
    ]);
    expect(outline.sections[1].entries.map(({ name }) => name)).toEqual([
      "Orphan",
      "Orphan follow-up",
    ]);
    expectEverythingShown(outline, ["a", "b", "x", "y"], ["e1", "e2", "e3"]);
  });

  it("ignores non-flow links between steps", () => {
    const steps = [step("a", "A", { role: "START" }), step("b", "B")];
    const edges = [
      edge("e1", "a", "b", "Goes", "PRIMARY_PROGRESSION"),
      edge("meta", "a", "b", null, undefined, {
        category: AgentEdgeCategory.Meta,
        type: AgentEdgeType.RelatedTo,
      }),
    ];
    const outline = deriveDiagramSteps({
      kind: "PROCESS",
      steps,
      edges,
      savedPositions: noPositions,
    });

    expectEverythingShown(outline, ["a", "b"], ["e1"]);
  });
});
