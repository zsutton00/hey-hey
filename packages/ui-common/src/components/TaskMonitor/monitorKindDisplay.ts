import partition from "lodash/partition.js";
import upperFirst from "lodash/upperFirst.js";
import {
  WorkItemTypeMonitorKindDisplayNodeContentEnum,
  WorkItemTypeMonitorNodeVerdict,
  WorkItemTypeMonitorVerdictMeaning,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorExecutionPlanNode,
  type WorkItemTypeMonitorKindDisplay,
  type WorkItemTypeMonitorVerdict,
} from "../../api";
export type MonitorPhase =
  "setup" | "running" | "paused" | "attention" | "done" | "halted" | "unknown";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

/** The words shared monitor screens use for a kind's nodes. */
export interface MonitorWords {
  /** One item, mid-sentence: "task", "Test". */
  item: string;
  items: string;
  /** Heading form: "Tasks", "Tests". */
  itemsTitle: string;
  /** "Task Monitor", "Test Monitor". */
  monitor: string;
}

export const monitorWords = (
  display: WorkItemTypeMonitorKindDisplay | undefined,
): MonitorWords => {
  // Until the monitor's type has loaded, screens read as they always have.
  const item = display?.itemName ?? "task";
  const items = display?.itemPluralName ?? "tasks";

  return {
    item,
    items,
    itemsTitle: upperFirst(items),
    monitor: `${upperFirst(item)} Monitor`,
  };
};

export const monitorShowsVerdicts = (
  display: WorkItemTypeMonitorKindDisplay | undefined,
): display is WorkItemTypeMonitorKindDisplay =>
  display?.nodeContent ===
  WorkItemTypeMonitorKindDisplayNodeContentEnum.Verdict;

/**
 * What the monitor has recorded about a node. A failure or block is stored on
 * the node. The monitor only moves past a node once it is accepted, so a node
 * with a session and no failure is accepted once the monitor has moved past it
 * or finished. A completed session alone says nothing: its result may be
 * missing, failed or not yet read.
 */
export const monitorNodeVerdict = ({
  entry,
  node,
  finished,
}: {
  entry: TaskMonitorExecutionPlanNode;
  node: Pick<TaskMonitorProjectedNode, "isCursor">;
  finished: boolean;
}): WorkItemTypeMonitorNodeVerdict | null => {
  if (entry.outcome) {
    return entry.outcome.status;
  }
  if (!entry.agentSessionId) {
    return null;
  }

  return !node.isCursor || finished
    ? WorkItemTypeMonitorNodeVerdict.Accepted
    : null;
};

/** What a node without a verdict is doing. */
export const monitorPendingLabel = (
  node: Pick<TaskMonitorProjectedNode, "isCursor" | "session">,
  phase: MonitorPhase,
):
  | "Not run"
  | "Waiting"
  | "Running"
  | "Paused"
  | "Needs attention"
  | "State unknown" => {
  if (phase === "done") {
    return "Not run";
  }
  if (!node.isCursor) {
    return "Waiting";
  }
  // A refused launch needs a person before the node ever has a session.
  if (phase === "attention" || phase === "halted") {
    return "Needs attention";
  }
  if (node.session.kind === "none") {
    return "Waiting";
  }
  // Without the machine's current state, a linked session may not be running.
  if (phase === "unknown") {
    return "State unknown";
  }
  if (phase === "paused") {
    return "Paused";
  }
  return "Running";
};

/** Every node with what it has come to, or what it is doing while it has not. */
export const monitorNodeStates = ({
  definition,
  nodes,
  phase,
  finished,
}: {
  definition: TaskMonitorExecutionDefinition;
  nodes: readonly TaskMonitorProjectedNode[];
  phase: MonitorPhase;
  finished: boolean;
}) =>
  nodes.map((node) => {
    const entry = definition.executionPlan[node.position];
    const verdict = monitorNodeVerdict({ entry, node, finished });

    return {
      node,
      entry,
      verdict,
      pending: verdict
        ? null
        : monitorPendingLabel(node, finished ? "done" : phase),
    };
  });

export type MonitorNodeState = ReturnType<typeof monitorNodeStates>[number];

const MEANING_ORDER: readonly WorkItemTypeMonitorVerdictMeaning[] = [
  WorkItemTypeMonitorVerdictMeaning.Success,
  WorkItemTypeMonitorVerdictMeaning.Failure,
  WorkItemTypeMonitorVerdictMeaning.NeedsAttention,
  WorkItemTypeMonitorVerdictMeaning.Blocked,
];

/** The platform's own words, for a verdict the kind doesn't declare. */
const PLATFORM_VERDICTS: Record<
  WorkItemTypeMonitorNodeVerdict,
  Pick<WorkItemTypeMonitorVerdict, "label" | "meaning">
> = {
  ACCEPTED: {
    label: "accepted",
    meaning: WorkItemTypeMonitorVerdictMeaning.Success,
  },
  FAILED: {
    label: "failed",
    meaning: WorkItemTypeMonitorVerdictMeaning.Failure,
  },
  SETUP_NEEDED: {
    label: "setup needed",
    meaning: WorkItemTypeMonitorVerdictMeaning.NeedsAttention,
  },
  NOT_RUN: {
    label: "not run",
    meaning: WorkItemTypeMonitorVerdictMeaning.Blocked,
  },
  BLOCKED: {
    label: "blocked",
    meaning: WorkItemTypeMonitorVerdictMeaning.Blocked,
  },
};

/** How a recorded verdict reads: the kind's declaration, or the platform's own words. */
export const monitorVerdictDisplay = (
  display: WorkItemTypeMonitorKindDisplay | undefined,
  verdict: WorkItemTypeMonitorNodeVerdict,
): WorkItemTypeMonitorVerdict =>
  display?.verdicts.find((declared) => declared.verdict === verdict) ?? {
    verdict,
    ...PLATFORM_VERDICTS[verdict],
  };

/**
 * The declared verdicts in meaning order, with any the run recorded but the
 * kind doesn't declare, such as in a project whose own monitor definition
 * predates the verdict.
 */
const shownVerdicts = (
  declared: readonly WorkItemTypeMonitorVerdict[],
  recorded: readonly (WorkItemTypeMonitorNodeVerdict | null)[],
): WorkItemTypeMonitorVerdict[] => {
  const known = new Set(declared.map(({ verdict }) => verdict));
  const undeclared = [...new Set(recorded)].flatMap((verdict) =>
    verdict && !known.has(verdict)
      ? [monitorVerdictDisplay(undefined, verdict)]
      : [],
  );

  return MEANING_ORDER.flatMap((meaning) =>
    [...undeclared, ...declared].filter((entry) => entry.meaning === meaning),
  );
};

const countedVerdicts = (
  display: WorkItemTypeMonitorKindDisplay,
  verdicts: readonly (WorkItemTypeMonitorNodeVerdict | null)[],
): Array<WorkItemTypeMonitorVerdict & { count: number }> =>
  shownVerdicts(display.verdicts, verdicts).map((declared) => ({
    ...declared,
    count: verdicts.filter((verdict) => verdict === declared.verdict).length,
  }));

/** Counts with a verdict worth naming: successes always, others when present. */
const namedCounts = (
  counted: ReadonlyArray<WorkItemTypeMonitorVerdict & { count: number }>,
): string[] =>
  counted
    .filter(
      ({ meaning, count }) =>
        count > 0 || meaning === WorkItemTypeMonitorVerdictMeaning.Success,
    )
    .map(({ count, label }) => `${count} ${label}`);

/** "7 run, 6 passed, 1 failed". Blocked nodes never ran. */
export const monitorRunSummary = (
  display: WorkItemTypeMonitorKindDisplay,
  verdicts: readonly (WorkItemTypeMonitorNodeVerdict | null)[],
): string => {
  const counted = countedVerdicts(display, verdicts);
  const run = counted
    .filter(
      ({ meaning }) => meaning !== WorkItemTypeMonitorVerdictMeaning.Blocked,
    )
    .reduce((total, { count }) => total + count, 0);

  return [`${run} run`, ...namedCounts(counted)].join(", ");
};

/**
 * "5 of 6 passed · 1 not run", counting the verdicts the kind declares as
 * success and naming what fell short. A kind that declares no success gets the
 * same counts as the whole run.
 */
export const monitorSuiteSummary = (
  display: WorkItemTypeMonitorKindDisplay,
  verdicts: readonly (WorkItemTypeMonitorNodeVerdict | null)[],
): string => {
  const [successes, shortfalls] = partition(
    countedVerdicts(display, verdicts),
    ({ meaning }) => meaning === WorkItemTypeMonitorVerdictMeaning.Success,
  );
  if (successes.length === 0) {
    return monitorRunSummary(display, verdicts);
  }

  const succeeded = successes
    .map(({ count, label }) => `${count} of ${verdicts.length} ${label}`)
    .join(", ");

  return [succeeded, ...namedCounts(shortfalls)].join(" · ");
};

/** "3 passed · 1 running · 3 waiting", for a run still under way. */
export const monitorProgressSummary = (
  display: WorkItemTypeMonitorKindDisplay,
  verdicts: readonly (WorkItemTypeMonitorNodeVerdict | null)[],
  pending: readonly string[],
): string => {
  const pendingCounts = [...new Set(pending)].map(
    (label) =>
      `${pending.filter((entry) => entry === label).length} ${label.toLowerCase()}`,
  );

  return [
    ...namedCounts(countedVerdicts(display, verdicts)),
    ...pendingCounts,
  ].join(" · ");
};

/** The verdict's declared word, or the platform's own while none is loaded. */
export const monitorVerdictLabel = (
  display: WorkItemTypeMonitorKindDisplay | undefined,
  verdict: WorkItemTypeMonitorNodeVerdict,
): string => monitorVerdictDisplay(display, verdict).label;

/** Verdicts the work-item layout always counts, even at zero. */
const ALWAYS_COUNTED: readonly WorkItemTypeMonitorNodeVerdict[] = [
  WorkItemTypeMonitorNodeVerdict.Failed,
  WorkItemTypeMonitorNodeVerdict.Blocked,
];

/**
 * The verdicts a finished run names when it fell short, in meaning order
 * (failure, needs attention, blocked). Before the kind has loaded, the
 * platform's own words stand in.
 */
const shortfallVerdicts = (
  display: WorkItemTypeMonitorKindDisplay | undefined,
  outcomes: readonly (WorkItemTypeMonitorNodeVerdict | null)[],
): WorkItemTypeMonitorVerdict[] =>
  shownVerdicts(
    display?.verdicts ??
      ALWAYS_COUNTED.map((verdict) =>
        monitorVerdictDisplay(undefined, verdict),
      ),
    outcomes,
  ).filter(
    ({ meaning }) => meaning !== WorkItemTypeMonitorVerdictMeaning.Success,
  );

/**
 * How a run that did not fully succeed is described when it finishes:
 * "Done with 1 setup needed and 1 not run and 1 blocked".
 */
export const monitorShortfallSummary = (
  display: WorkItemTypeMonitorKindDisplay | undefined,
  outcomes: readonly (WorkItemTypeMonitorNodeVerdict | null)[],
): string => {
  const parts = shortfallVerdicts(display, outcomes)
    .map(({ verdict, label }) => ({
      verdict,
      label,
      count: outcomes.filter((outcome) => outcome === verdict).length,
    }))
    // A verdict list names only what happened; the work-item layout always
    // keeps failed and blocked.
    .filter(
      ({ count, verdict }) =>
        count > 0 ||
        (!monitorShowsVerdicts(display) && ALWAYS_COUNTED.includes(verdict)),
    )
    .map(({ label, count }) => `${count} ${label}`);

  return `Done with ${parts.join(" and ")}`;
};

/** Whether a finished run has any node whose verdict is not a success. */
export const monitorFellShort = (
  display: WorkItemTypeMonitorKindDisplay,
  verdicts: readonly (WorkItemTypeMonitorNodeVerdict | null)[],
): boolean =>
  countedVerdicts(display, verdicts).some(
    ({ meaning, count }) =>
      count > 0 && meaning !== WorkItemTypeMonitorVerdictMeaning.Success,
  );

/**
 * Every declared verdict with its count, for a finished run:
 * "8 Tests: 5 passed, 0 failed, 1 setup needed, 1 not run, 1 blocked".
 */
export const monitorRunCounts = (
  display: WorkItemTypeMonitorKindDisplay,
  verdicts: readonly (WorkItemTypeMonitorNodeVerdict | null)[],
): string => {
  const counts = countedVerdicts(display, verdicts).map(
    ({ count, label }) => `${count} ${label}`,
  );
  const items = upperFirst(
    verdicts.length === 1 ? display.itemName : display.itemPluralName,
  );

  return `${verdicts.length} ${items}: ${counts.join(", ")}`;
};
