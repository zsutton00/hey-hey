import { ThemeProvider } from "@mui/material/styles";
import { render, screen, within } from "@testing-library/react";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { ReportDto, ReviewReportPayload } from "../../../api";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import "../../../i18n";
import { ReportViewer } from "../ReportViewer";
import {
  buildReviewReport,
  pagingReviewPayload,
  reachabilityReviewPayload,
  requirementReviewPayload,
} from "./reviewReport.fixtures";

const open = (report: ReportDto, mode: "light" | "dark" = "light") =>
  render(
    <MemoryRouter>
      <ThemeProvider theme={createHeyTheme(mode)}>
        <ReportViewer report={report} />
      </ThemeProvider>
    </MemoryRouter>,
  );

const textOf = (elements: HTMLElement[]) =>
  elements.map((element) => element.textContent);

describe("REVIEW report", () => {
  it("shows one assessment row for the task outcome and each criterion", () => {
    open(buildReviewReport(pagingReviewPayload));

    const table = screen.getByTestId("review-assessment-table");
    expect(textOf(within(table).getAllByRole("columnheader"))).toEqual([
      "Criterion",
      "Result",
      "Evidence",
    ]);

    const rows = screen.getAllByTestId("review-assessment-row");
    const cells = rows.map((row) => textOf(within(row).getAllByRole("cell")));
    expect(cells.map(([, result]) => result)).toEqual([
      "Not met",
      "Met",
      "Met",
      "Met",
      "Not met",
    ]);
    expect(cells[0][0]).toBe(
      "Task outcome: Reduce diagnostic reads and preserve paging behavior",
    );
    expect(cells[2]).toEqual([
      "Verify ordering and final-page behavior",
      "Met",
      pagingReviewPayload.assessment.acceptanceCriteria[1].evidence,
    ]);
  });

  it("lists each cited Feature requirement after the criteria", () => {
    open(buildReviewReport(requirementReviewPayload, 4));

    const criteria = screen.getByTestId("review-assessment-table");
    const requirements = screen.getByTestId("review-requirements-table");
    expect(
      criteria.compareDocumentPosition(requirements) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", {
        name: "Feature requirements fulfilled by this task",
      }),
    ).toBeInTheDocument();
    expect(textOf(within(requirements).getAllByRole("columnheader"))).toEqual([
      "Requirement",
      "Result",
      "Evidence",
    ]);

    const cells = screen
      .getAllByTestId("review-requirement-row")
      .map((row) => textOf(within(row).getAllByRole("cell")));
    const saved = requirementReviewPayload.assessment.featureRequirements;
    expect(cells).toEqual(
      ["Not met", "Met", "No evidence"].map((result, index) => [
        `${saved[index].featureName}: ${saved[index].requirement}`,
        result,
        saved[index].evidence,
      ]),
    );
    // The newest version keeps the defect ratings.
    expect(
      screen.getAllByRole("img", { name: "Behavior Mismatch · High" }),
    ).toHaveLength(1);
  });

  it("shows where the work fits above the assessment, leaving out unrecorded lines", () => {
    open(
      buildReviewReport(
        {
          ...requirementReviewPayload,
          placement: {
            plan: "Stage 2 of 3 of the Faster paging plan, which cuts the cost of each page. Stage 3 relies on this.",
            connectsTo: "The record list screen, which shows the pages.",
          },
        },
        4,
      ),
    );

    const section = screen.getByTestId(
      "report-viewer-review-report-review-placement",
    );
    expect(
      within(section).getByRole("heading", { name: "Where this fits" }),
    ).toBeInTheDocument();
    expect(
      within(section)
        .getAllByTestId("review-placement-line")
        .map((line) => [
          line.previousElementSibling?.textContent,
          line.textContent,
        ]),
    ).toEqual([
      [
        "Plan",
        "Stage 2 of 3 of the Faster paging plan, which cuts the cost of each page. Stage 3 relies on this.",
      ],
      ["Connects to", "The record list screen, which shows the pages."],
    ]);
    expect(
      section.compareDocumentPosition(
        screen.getByTestId("review-assessment-table"),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows no placement for a report saved without one", () => {
    open(buildReviewReport(requirementReviewPayload, 4));

    expect(screen.getByTestId("review-assessment-table")).toBeInTheDocument();
    expect(
      screen.queryByTestId("report-viewer-review-report-review-placement"),
    ).not.toBeInTheDocument();
  });

  it.each([
    [
      "a report naming no requirements",
      buildReviewReport(
        {
          ...requirementReviewPayload,
          assessment: {
            ...requirementReviewPayload.assessment,
            featureRequirements: [],
          },
        },
        4,
      ),
    ],
    ["a version 3 report", buildReviewReport(pagingReviewPayload)],
    ["a version 2 report", buildReviewReport(reachabilityReviewPayload, 2)],
  ])("shows no requirement checks for %s", (_name, report) => {
    open(report);

    expect(screen.getByTestId("review-assessment-table")).toBeInTheDocument();
    expect(
      screen.queryByTestId("review-requirements-table"),
    ).not.toBeInTheDocument();
  });

  it.each(["light", "dark"] as const)(
    "shows each finding's three ratings in saved order in %s mode",
    (mode) => {
      const [allHigh, rare] = pagingReviewPayload.findings;
      // Lower first, so any ordering by rating would move it. Distinct levels
      // prove which field each label reads.
      const lowestFirst = {
        ...rare,
        behaviorMismatch: { ...rare.behaviorMismatch, level: "HIGH" as const },
        productImpact: { ...rare.productImpact, level: "MEDIUM" as const },
      };
      open(
        buildReviewReport({
          ...pagingReviewPayload,
          findings: [lowestFirst, allHigh],
        }),
        mode,
      );

      const [first, second] = screen.getAllByTestId("review-finding");
      expect(first).toHaveTextContent(rare.title);
      expect(second).toHaveTextContent(allHigh.title);
      const chips = within(first).getAllByTestId("review-finding-rating");
      expect(textOf(chips)).toEqual([
        "Behavior Mismatch",
        "Frequency",
        "Product Impact",
      ]);

      const { severities } = createHeyTheme(mode).palette.conversationCard;
      const ratings = [
        { name: "Behavior Mismatch · High", tone: severities.high },
        { name: "Frequency · Low", tone: severities.low },
        { name: "Product Impact · Medium", tone: severities.medium },
      ];
      for (const { name, tone } of ratings) {
        expect(within(first).getByRole("img", { name })).toHaveStyle({
          backgroundColor: tone.main,
          color: tone.contrastText,
        });
      }
      for (const text of [
        rare.behaviorMismatch.reason,
        rare.frequency.reason,
        rare.productImpact.reason,
        "enables Retry while the request is still running",
        rare.recommendation,
      ]) {
        expect(first).toHaveTextContent(text);
      }
      expect(
        screen.getByTestId("report-viewer-review-report"),
      ).not.toHaveTextContent(/severity|verdict|overall/i);
    },
  );

  it("keeps a version 2 report's original rating labels and reasons", () => {
    open(buildReviewReport(reachabilityReviewPayload, 2));

    const [first] = screen.getAllByTestId("review-finding");
    const [finding] = reachabilityReviewPayload.findings;
    expect(
      textOf(within(first).getAllByTestId("review-finding-rating")),
    ).toEqual(["Correctness", "Reachability", "Impact"]);
    expect(
      within(first).getByRole("img", { name: "Correctness · High" }),
    ).toBeInTheDocument();
    for (const text of [
      finding.correctness.reason,
      finding.reachability.reason,
      finding.productImpact.reason,
    ]) {
      expect(first).toHaveTextContent(text);
    }
    expect(first).not.toHaveTextContent(/Behavior Mismatch|Frequency/);
  });

  it("lists questions separately as unrated", () => {
    open(buildReviewReport(pagingReviewPayload));

    const question = screen.getByTestId("review-question");
    expect(question).toHaveTextContent("Unrated");
    expect(question).toHaveTextContent("archive from the details panel");
    expect(question).toHaveTextContent("stays visible until reload");
    expect(
      within(question).queryByTestId("review-finding-rating"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("report-viewer-review-report-review-findings"),
    ).not.toContainElement(question);
  });

  it("says so when there are no findings, questions or criteria", () => {
    const { taskOutcome } = pagingReviewPayload.assessment;
    open(
      buildReviewReport({
        ...pagingReviewPayload,
        assessment: {
          taskOutcome: { ...taskOutcome, result: "NO_EVIDENCE" },
          acceptanceCriteria: [],
        },
        findings: [],
        questions: [],
      }),
    );

    expect(screen.getByText("No findings.")).toBeInTheDocument();
    expect(screen.getByText("No questions.")).toBeInTheDocument();
    expect(screen.getByTestId("review-assessment-row")).toHaveTextContent(
      "No evidence",
    );
    expect(
      screen.getByTestId("report-viewer-review-report-review-counts"),
    ).toHaveTextContent("No acceptance criteria recorded · 0 findings");
  });

  it("opens an older report that holds only a disposition", () => {
    // Saved before payloads were validated, so it lacks the summary V1 requires.
    const payload = {
      reportType: "REVIEW",
      disposition: "FIX_REQUIRED",
    } as ReviewReportPayload;

    open(buildReviewReport(payload, 1));

    expect(
      screen.getByTestId("report-viewer-review-report-review-verdict"),
    ).toHaveTextContent("Fix required");
    expect(
      screen.queryByTestId("report-viewer-review-report-review-summary"),
    ).not.toBeInTheDocument();
  });
});
