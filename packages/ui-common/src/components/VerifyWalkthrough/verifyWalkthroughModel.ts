import type {
  TestRequirementCitation,
  TestReportPayload,
  ValidationAction,
  ValidationCheckRef,
  ValidationCheckVerdict,
  ValidationStep,
  ValidationWalkthroughReportPayload,
} from "../../api";

/** Query parameter on the validation session page naming the Test to open at. */
export const VERIFY_CHECK_PARAM = "check";

/**
 * One check in the walkthrough: a Test first, or a one-off step after them.
 * `hasInterface` says whether the person checks it in the app, which holds
 * even when no page (`appUrl`) is known.
 */
export type WalkthroughCheck =
  | {
      kind: "TEST";
      key: string;
      testId: string;
      appUrl: string | null;
      hasInterface: boolean;
      /** The request or command to run when the Test has no interface. */
      actions: ValidationAction[];
    }
  | {
      kind: "ONE_OFF";
      key: string;
      stepIndex: number;
      step: ValidationStep;
      hasInterface: boolean;
    };

/**
 * Older walkthroughs did not say whether a one-off step has an interface:
 * a step with a page, or with nothing to run, is checked in the app.
 */
const stepHasInterface = (step: ValidationStep): boolean =>
  step.hasInterface ?? (step.appUrl !== undefined || step.actions.length === 0);

export type CheckVerdict = ValidationCheckVerdict["verdict"];

export const checkKey = (ref: ValidationCheckRef): string =>
  ref.kind === "TEST"
    ? `test:${ref.testId ?? ""}`
    : `one-off:${String(ref.stepIndex ?? -1)}`;

export const checkRef = (check: WalkthroughCheck): ValidationCheckRef =>
  check.kind === "TEST"
    ? { kind: "TEST", testId: check.testId }
    : { kind: "ONE_OFF", stepIndex: check.stepIndex };

/** The Tests come first, then the one-off checks for this piece of work. */
export const walkthroughChecks = (
  payload: ValidationWalkthroughReportPayload,
): WalkthroughCheck[] => {
  const seen = new Set<string>();
  const tests = (payload.tests ?? []).flatMap(
    ({ testId, appUrl, hasInterface, actions }): WalkthroughCheck[] => {
      const key = checkKey({ kind: "TEST", testId });
      if (seen.has(key)) {
        return [];
      }
      seen.add(key);
      return [
        {
          kind: "TEST",
          key,
          testId,
          appUrl: appUrl ?? null,
          hasInterface: hasInterface ?? true,
          actions: actions ?? [],
        },
      ];
    },
  );
  const oneOffs = payload.validationSteps.map(
    (step, stepIndex): WalkthroughCheck => ({
      kind: "ONE_OFF",
      key: checkKey({ kind: "ONE_OFF", stepIndex }),
      stepIndex,
      step,
      hasInterface: stepHasInterface(step),
    }),
  );

  return [...tests, ...oneOffs];
};

export const verdictsByKey = (
  verdicts: readonly ValidationCheckVerdict[],
): Map<string, ValidationCheckVerdict> =>
  new Map(verdicts.map((verdict) => [checkKey(verdict.check), verdict]));

/**
 * Where to resume: the first check with no verdict, or the last check when
 * every one has a verdict. A skipped check counts as checked for resuming.
 */
export const resumeIndex = (
  checks: readonly WalkthroughCheck[],
  verdicts: ReadonlyMap<string, ValidationCheckVerdict>,
): number => {
  const next = checks.findIndex((check) => !verdicts.has(check.key));
  return next === -1 ? Math.max(checks.length - 1, 0) : next;
};

/** The next unchecked check after `from`, wrapping round; null when all are done. */
export const nextUncheckedIndex = (
  checks: readonly WalkthroughCheck[],
  verdicts: ReadonlyMap<string, ValidationCheckVerdict>,
  from: number,
): number | null => {
  for (let offset = 1; offset <= checks.length; offset += 1) {
    const index = (from + offset) % checks.length;
    if (!verdicts.has(checks[index]!.key)) {
      return index;
    }
  }

  return null;
};

/** Each check appears once, with its latest verdict. */
export const upsertVerdict = (
  verdicts: readonly ValidationCheckVerdict[],
  verdict: ValidationCheckVerdict,
): ValidationCheckVerdict[] => {
  const key = checkKey(verdict.check);
  return [
    ...verdicts.filter((existing) => checkKey(existing.check) !== key),
    verdict,
  ];
};

const LIST_ITEM = /^\s*(?:\d+[.)]|[-*+])\s+(.*\S)\s*$/;

/**
 * A Test's steps, one per list item. Text outside a list continues the
 * previous step; steps written without a list are one step.
 */
export const readTestSteps = (markdown: string): string[] => {
  const steps: string[] = [];
  for (const line of markdown.split("\n")) {
    const item = LIST_ITEM.exec(line);
    if (item) {
      steps.push(item[1]!);
      continue;
    }

    const text = line.trim();
    if (!text) {
      continue;
    }
    if (steps.length === 0) {
      steps.push(text);
    } else {
      steps[steps.length - 1] = `${steps[steps.length - 1]!} ${text}`;
    }
  }

  return steps;
};

/** Word stems, so "rename" and "renamed" match. Short words carry no signal. */
const words = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 3)
      .map((word) => word.slice(0, 5)),
  );

/**
 * Requirements a failed step most likely puts in doubt: those that share words
 * with the step. When none do, every requirement the Test checks is suggested.
 * The person edits the suggestion before saving.
 */
export const suggestRequirementsInDoubt = (
  stepText: string,
  requirements: ReadonlyArray<{ key: string; statement: string }>,
): Set<string> => {
  const stepWords = words(stepText);
  const matching = requirements.filter(({ statement }) =>
    [...words(statement)].some((word) => stepWords.has(word)),
  );

  return new Set(
    (matching.length > 0 ? matching : requirements).map(({ key }) => key),
  );
};

export const requirementKey = ({
  featureId,
  requirementId,
}: Pick<TestRequirementCitation, "featureId" | "requirementId">): string =>
  `${featureId}:${requirementId}`;

export interface PersonTestVerdict {
  test: {
    id: string;
    /** The Test's last-updated time when the person read it. */
    version: string;
    steps: readonly string[];
    requirements: readonly TestRequirementCitation[];
  };
  userId: string;
  /** The app page the person was sent to, when there was one. */
  target: string | null;
  outcome:
    | { verdict: "PASSED" }
    | {
        verdict: "FAILED";
        stepIndex: number;
        note: string;
        requirementsInDoubt: readonly TestRequirementCitation[];
      };
}

const stepLabel = (steps: readonly string[], index: number): string =>
  `Step ${String(index + 1)}: ${steps[index] ?? "(no longer in the Test)"}`;

/**
 * The Test report a person's verdict saves. Steps before the failed one passed,
 * the failed one failed, and later steps were not run. The server credits the
 * report to the signed-in person.
 */
export const buildPersonTestReport = ({
  test,
  userId,
  target,
  outcome,
}: PersonTestVerdict): TestReportPayload => {
  const common = {
    reportType: "TEST_REPORT",
    testId: test.id,
    testVersion: test.version,
    requirements: [...test.requirements],
    guidance: null,
    target,
    evidence: [],
    checkedBy: { kind: "PERSON", userId },
  } satisfies Partial<TestReportPayload>;

  if (outcome.verdict === "PASSED") {
    return {
      ...common,
      summary: "Passed, checked by a person.",
      steps: test.steps.map((name) => ({
        name,
        outcome: "PASSED",
        detail: "Checked by a person.",
      })),
      outcome: "PASSED",
      failureReason: null,
    };
  }

  const { stepIndex, note, requirementsInDoubt } = outcome;
  const trimmedNote = note.trim();
  const failureReason = trimmedNote
    ? `${stepLabel(test.steps, stepIndex)}. ${trimmedNote}`
    : stepLabel(test.steps, stepIndex);

  return {
    ...common,
    summary: `Failed, checked by a person. ${failureReason}`,
    steps: test.steps.map((name, index) => {
      if (index < stepIndex) {
        return { name, outcome: "PASSED", detail: "Checked by a person." };
      }
      if (index === stepIndex) {
        return {
          name,
          outcome: "FAILED",
          detail: trimmedNote || "The person said this step went wrong.",
        };
      }
      return { name, outcome: "NOT_RUN", detail: "Not reached." };
    }),
    outcome: "FAILED",
    failureReason,
    failedStep: {
      index: stepIndex,
      ...(trimmedNote ? { note: trimmedNote } : {}),
    },
    requirementsInDoubt: [...requirementsInDoubt],
  };
};
