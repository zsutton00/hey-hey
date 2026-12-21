import { describe, expect, it } from "vitest";
import type { ValidationWalkthroughReportPayload } from "../../api";
import {
  buildPersonTestReport,
  nextUncheckedIndex,
  readTestSteps,
  resumeIndex,
  suggestRequirementsInDoubt,
  upsertVerdict,
  verdictsByKey,
  walkthroughChecks,
} from "./verifyWalkthroughModel";

const TEST_A = "11111111-1111-4111-8111-111111111111";
const TEST_B = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const FEATURE = "44444444-4444-4444-8444-444444444444";
const REQ = "55555555-5555-4555-8555-555555555555";

const walkthrough: ValidationWalkthroughReportPayload = {
  reportType: "VALIDATION_WALKTHROUGH",
  summary: "Check saved filters.",
  tests: [
    { testId: TEST_A, appUrl: "http://localhost:5173/tasks" },
    { testId: TEST_B },
  ],
  validationSteps: [
    {
      title: "Old filters were carried over",
      description: "Open a project that had filters before.",
      actions: [],
    },
  ],
};

describe("the verify walkthrough", () => {
  it("lists the Tests first, then the one-off checks", () => {
    const checks = walkthroughChecks(walkthrough);

    expect(checks.map(({ kind }) => kind)).toEqual(["TEST", "TEST", "ONE_OFF"]);
    expect(checks[0]).toMatchObject({
      testId: TEST_A,
      appUrl: "http://localhost:5173/tasks",
    });
  });

  it("opens an older walkthrough without Tests as one-off checks only", () => {
    const { tests: _tests, ...older } = walkthrough;

    expect(walkthroughChecks(older).map(({ kind }) => kind)).toEqual([
      "ONE_OFF",
    ]);
  });

  it("resumes at the next unchecked item, keeping every verdict given so far", () => {
    const checks = walkthroughChecks(walkthrough);
    const decidedAt = "2026-12-21T00:00:00.000Z";
    let verdicts = upsertVerdict([], {
      check: { kind: "TEST", testId: TEST_A },
      verdict: "PASSED",
      decidedAt,
    });
    verdicts = upsertVerdict(verdicts, {
      check: { kind: "TEST", testId: TEST_B },
      verdict: "SKIPPED",
      decidedAt,
    });
    // A later verdict on the same check replaces the earlier one.
    verdicts = upsertVerdict(verdicts, {
      check: { kind: "TEST", testId: TEST_A },
      verdict: "FAILED",
      decidedAt,
    });

    const byKey = verdictsByKey(verdicts);
    expect(verdicts).toHaveLength(2);
    expect(byKey.get(checks[0]!.key)?.verdict).toBe("FAILED");
    expect(resumeIndex(checks, byKey)).toBe(2);
    expect(nextUncheckedIndex(checks, byKey, 2)).toBe(2);
  });

  it("reads a Test's numbered steps", () => {
    expect(
      readTestSteps(
        "1. Open Tasks and filter.\n2. Save the filter\n   as Urgent.\n3. Reload.",
      ),
    ).toEqual([
      "Open Tasks and filter.",
      "Save the filter as Urgent.",
      "Reload.",
    ]);
  });

  it("suggests the requirements a failed step touches, and all of them when none match", () => {
    const requirements = [
      { key: "a", statement: "Saved filters stay applied after a reload" },
      { key: "b", statement: "A saved filter can be renamed" },
    ];

    expect([
      ...suggestRequirementsInDoubt("Rename it to This week", requirements),
    ]).toEqual(["b"]);
    expect([...suggestRequirementsInDoubt("Click OK", requirements)]).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("a person's verdict on a Test", () => {
  const test = {
    id: TEST_A,
    version: "2026-12-20T00:00:00.000Z",
    steps: ["Open Tasks", "Rename it", "Reload"],
    requirements: [{ featureId: FEATURE, requirementId: REQ }],
  };

  it("records a pass as checked by the person, for the version they saw", () => {
    const report = buildPersonTestReport({
      test,
      userId: USER,
      target: null,
      outcome: { verdict: "PASSED" },
    });

    expect(report).toMatchObject({
      testId: TEST_A,
      testVersion: test.version,
      outcome: "PASSED",
      failureReason: null,
      checkedBy: { kind: "PERSON", userId: USER },
    });
    expect(report.steps.every(({ outcome }) => outcome === "PASSED")).toBe(
      true,
    );
  });

  it("keeps the failed step, the note and the requirements in doubt; later steps were not run", () => {
    const report = buildPersonTestReport({
      test,
      userId: USER,
      target: "http://localhost:5173/tasks",
      outcome: {
        verdict: "FAILED",
        stepIndex: 1,
        note: "  It went back to its old name. ",
        requirementsInDoubt: test.requirements,
      },
    });

    expect(report.outcome).toBe("FAILED");
    expect(report.steps.map(({ outcome }) => outcome)).toEqual([
      "PASSED",
      "FAILED",
      "NOT_RUN",
    ]);
    expect(report.failedStep).toEqual({
      index: 1,
      note: "It went back to its old name.",
    });
    expect(report.requirementsInDoubt).toEqual(test.requirements);
    expect(report.failureReason).toContain("Step 2: Rename it");
  });
});
