import { describe, expect, it } from "vitest";
import type { ReportDto, TestReportPayload } from "../api";
import { buildTestHistory, deriveSuiteTestResult } from "./testResults";

/**
 * A Test report as a run stores it: linked to the Test as its primary entity
 * and to the run's agent session as context. A single-Test run and a Test
 * monitor node record the same shape; only the session differs.
 */
const testReportFixture = ({
  id,
  testId,
  sessionId,
  createdAt,
  testVersion,
  outcome,
  target = "https://staging.example.com",
  checkedBy,
}: {
  id: string;
  testId: string;
  sessionId: string;
  createdAt: string;
  testVersion: string;
  outcome: TestReportPayload["outcome"];
  target?: string | null;
  checkedBy?: TestReportPayload["checkedBy"];
}): ReportDto => {
  const failureReason =
    outcome === "FAILED"
      ? "Place order: the confirmation did not appear within 10 seconds."
      : null;
  const payload = {
    reportType: "TEST_REPORT",
    summary: failureReason ?? "All Test steps and the expected outcome passed.",
    testId,
    testVersion,
    requirements: [
      {
        featureId: "8c7f3d36-1b6f-4d55-9f11-0b2f0b0f3a11",
        requirementId: "2f0d0e1c-7a7b-4f6e-8a55-5a2c0c7d9e21",
      },
    ],
    guidance: null,
    target,
    steps: [
      {
        name: "Add an item to the cart",
        outcome: "PASSED",
        detail: "The cart shows one item.",
      },
      {
        name: "Place order",
        outcome,
        detail:
          outcome === "PASSED"
            ? "The confirmation page shows the order number."
            : "The confirmation did not appear within 10 seconds.",
      },
    ],
    outcome,
    failureReason,
    evidence: [
      {
        label: "Playwright trace",
        url: `https://evidence.example.com/${id}/trace.zip`,
      },
    ],
    ...(checkedBy ? { checkedBy } : {}),
  } satisfies TestReportPayload;

  return {
    id,
    organizationId: "organization",
    projectId: "project",
    reportType: "TEST_REPORT",
    audience: "PROJECT_VISIBLE",
    title: "Test Report",
    payload,
    version: 1,
    schemaVersion: 1,
    sourceExecutionId: sessionId,
    createdAt,
    expiresAt: null,
    entities: [
      {
        entityType: "TASK",
        entityId: testId,
        relation: "PRIMARY",
        createdAt,
      },
      {
        entityType: "AGENT_SESSION",
        entityId: sessionId,
        relation: "CONTEXT",
        createdAt,
      },
    ],
  } satisfies ReportDto;
};

const CHECKOUT = "3b2f6a52-7f3e-4c1a-9d0e-6f1b2a3c4d5e";
const CURRENT_VERSION = "2026-11-28T10:00:00.000Z";
const OLDER_VERSION = "2026-11-20T09:00:00.000Z";
const PERSON = "5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

describe("a Test's result history", () => {
  const singleRun = testReportFixture({
    id: "single-run-report",
    testId: CHECKOUT,
    sessionId: "single-test-session",
    createdAt: "2026-11-29T09:14:00.000Z",
    testVersion: CURRENT_VERSION,
    outcome: "PASSED",
  });
  const monitorRun = testReportFixture({
    id: "monitor-run-report",
    testId: CHECKOUT,
    sessionId: "monitor-node-session",
    createdAt: "2026-11-30T08:00:00.000Z",
    testVersion: CURRENT_VERSION,
    outcome: "FAILED",
    target: null,
  });
  const personVerdict = testReportFixture({
    id: "person-verdict-report",
    testId: CHECKOUT,
    sessionId: "validation-session",
    createdAt: "2026-12-01T10:00:00.000Z",
    testVersion: CURRENT_VERSION,
    outcome: "PASSED",
    target: null,
    checkedBy: { kind: "PERSON", userId: PERSON },
  });
  const olderRun = testReportFixture({
    id: "older-version-report",
    testId: CHECKOUT,
    sessionId: "earlier-session",
    createdAt: "2026-11-21T12:00:00.000Z",
    testVersion: OLDER_VERSION,
    outcome: "PASSED",
    target: "http://localhost:5173",
  });

  it("lists every result from people, single runs and monitors, newest first, with who checked and what each ran against", () => {
    const history = buildTestHistory(
      [olderRun, singleRun, personVerdict, monitorRun],
      CURRENT_VERSION,
    );

    expect(history).toEqual([
      {
        reportId: "person-verdict-report",
        ranAt: "2026-12-01T10:00:00.000Z",
        target: null,
        testVersion: CURRENT_VERSION,
        outcome: "PASSED",
        isOlderVersion: false,
        checkedByUserId: PERSON,
      },
      {
        reportId: "monitor-run-report",
        ranAt: "2026-11-30T08:00:00.000Z",
        target: null,
        testVersion: CURRENT_VERSION,
        outcome: "FAILED",
        isOlderVersion: false,
        checkedByUserId: null,
      },
      {
        reportId: "single-run-report",
        ranAt: "2026-11-29T09:14:00.000Z",
        target: "https://staging.example.com",
        testVersion: CURRENT_VERSION,
        outcome: "PASSED",
        isOlderVersion: false,
        checkedByUserId: null,
      },
      {
        reportId: "older-version-report",
        ranAt: "2026-11-21T12:00:00.000Z",
        target: "http://localhost:5173",
        testVersion: OLDER_VERSION,
        outcome: "PASSED",
        isOlderVersion: true,
        checkedByUserId: null,
      },
    ]);
  });

  it("reads only Test reports", () => {
    const verdict = {
      ...singleRun,
      id: "verdict",
      reportType: "MONITOR_NODE_RESULT",
      payload: {
        reportType: "MONITOR_NODE_RESULT",
        summary: "All Test steps and the expected outcome passed.",
        nodeId: CHECKOUT,
        outcome: "ACCEPTED",
        reason: "All Test steps and the expected outcome passed.",
      },
    } satisfies ReportDto;

    expect(
      buildTestHistory([verdict, singleRun], CURRENT_VERSION).map(
        (entry) => entry.reportId,
      ),
    ).toEqual(["single-run-report"]);
  });
});

describe("a suite's result", () => {
  const leaves = ["login", "checkout", "refund"];

  it("fails when any leaf's latest result failed, even with leaves not yet run", () => {
    const result = deriveSuiteTestResult(
      leaves,
      new Map([
        ["login", "PASSED"],
        ["checkout", "FAILED"],
      ]),
    );

    expect(result).toEqual({
      outcome: "FAILED",
      total: 3,
      passed: 1,
      failed: 1,
      setupNeeded: 0,
      notRun: 1,
    });
  });

  it("passes only when every leaf's latest result passed", () => {
    const result = deriveSuiteTestResult(
      leaves,
      new Map([
        ["login", "PASSED"],
        ["checkout", "PASSED"],
        ["refund", "PASSED"],
      ]),
    );

    expect(result.outcome).toBe("PASSED");
  });

  it("otherwise says how many leaves have no result", () => {
    const result = deriveSuiteTestResult(
      leaves,
      new Map([["login", "PASSED"]]),
    );

    expect(result).toMatchObject({
      outcome: "INCOMPLETE",
      notRun: 2,
      total: 3,
    });
  });

  it("needs setup, never passes, when a leaf needs setup and none failed", () => {
    const result = deriveSuiteTestResult(
      leaves,
      new Map([
        ["login", "PASSED"],
        ["checkout", "SETUP_NEEDED"],
      ]),
    );

    expect(result).toMatchObject({
      outcome: "SETUP_NEEDED",
      setupNeeded: 1,
      notRun: 1,
    });
  });

  it("fails when any leaf failed, even with leaves that need setup", () => {
    const result = deriveSuiteTestResult(
      leaves,
      new Map([
        ["login", "SETUP_NEEDED"],
        ["checkout", "FAILED"],
      ]),
    );

    expect(result.outcome).toBe("FAILED");
  });

  it("has no result to show when it has no leaves", () => {
    expect(deriveSuiteTestResult([], new Map()).outcome).toBe("EMPTY");
  });
});
