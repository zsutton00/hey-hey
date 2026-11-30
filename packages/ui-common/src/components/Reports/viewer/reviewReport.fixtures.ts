import {
  ReportAudience,
  ReportType,
  type ReportDto,
  type ReviewReportPayload,
  type ReviewReportPayloadV2,
  type ReviewReportPayloadV3,
  type ReviewReportPayloadV4,
} from "../../../api";

/** A Review saved at version 2, rated by correctness, reachability and impact. */
export const reachabilityReviewPayload: ReviewReportPayloadV2 = {
  reportType: "REVIEW",
  summary:
    "Reviewed the paging change. It reduces diagnostic reads, but saving a filter after Load more discards loaded pages.",
  assessment: {
    taskOutcome: {
      criterion: "Reduce diagnostic reads and preserve paging behavior",
      result: "NOT_MET",
      evidence:
        "The two-page test shows fewer SQL reads. Saving the existing filter after Load more clears the loaded pages (finding 1).",
    },
    acceptanceCriteria: [
      {
        criterion:
          "Compare SQL reads, rows examined and diagnostic volume across two consecutive pages",
        result: "MET",
        evidence:
          "With 120 unreadable rows between matches, SQL reads fall from 10–126 to 5 and rows examined from 29,035–256,249 to 304.",
      },
      {
        criterion: "Verify ordering and final-page behavior",
        result: "MET",
        evidence:
          "The integration test follows consecutive cursors, checks record IDs in order, and requires a null cursor on the final page.",
      },
      {
        criterion: "Preserve item-specific diagnostic causes",
        result: "MET",
        evidence:
          "Tests check omitted record IDs, error code, record type and cause, and that each expected ID appears once across pages.",
      },
      {
        criterion: "Preserve filters, scope and current cursor semantics",
        result: "NOT_MET",
        evidence:
          "Filters and scope are preserved. Saving a filter after Load more discards loaded pages (finding 1).",
      },
    ],
  },
  findings: [
    {
      title: "Saving a filter clears records already loaded",
      correctness: {
        level: "HIGH",
        reason: "The save path replaces the list instead of merging it.",
      },
      reachability: {
        level: "HIGH",
        reason: "Every time someone saves a filter after loading more.",
      },
      productImpact: {
        level: "HIGH",
        reason: "Breaks paging, which the task set out to deliver.",
      },
      evidence:
        "`records/useRecordList.ts:88` calls `setRecords(page)` on save.",
      recommendation: "Keep loaded pages and re-apply the filter to them.",
    },
    {
      title: "Retrying Load more can show a duplicate record",
      correctness: {
        level: "HIGH",
        reason: "Two responses for the same cursor append the same page.",
      },
      reachability: {
        level: "LOW",
        reason:
          "After a slow request times out, the user retries and both responses arrive.",
      },
      productImpact: {
        level: "LOW",
        reason: "A duplicate row is visible until reload.",
      },
      evidence:
        "The timeout in `records/useRecordList.ts:112` enables Retry while the request is still running. Both responses reach the append at line 126.",
      recommendation:
        "Ignore the original response once the user retries that page.",
    },
  ],
  questions: [
    {
      unknown:
        "Does the list need to reflect an archive from the details panel immediately?",
      consequence:
        "The archived row stays visible until reload: `records/useRecordList.ts:154` keeps the current page after the archive succeeds.",
    },
  ],
};

/** The illustrative Review from the Review Finding Ratings mockup. */
export const pagingReviewPayload: ReviewReportPayloadV3 = {
  reportType: "REVIEW",
  summary: reachabilityReviewPayload.summary,
  assessment: reachabilityReviewPayload.assessment,
  findings: [
    {
      title: "Saving a filter clears records already loaded",
      behaviorMismatch: {
        level: "HIGH",
        reason:
          "Loaded pages are replaced by the first page instead of being kept and filtered.",
      },
      frequency: {
        level: "HIGH",
        reason: "Every time someone saves a filter after loading more.",
      },
      productImpact: {
        level: "HIGH",
        reason:
          "The person loses their place and must page again, which the task set out to prevent.",
      },
      evidence:
        "`records/useRecordList.ts:88` calls `setRecords(page)` on save.",
      recommendation: "Keep loaded pages and re-apply the filter to them.",
    },
    {
      title: "Retrying Load more can show a duplicate record",
      behaviorMismatch: {
        level: "LOW",
        reason: "One record appears twice; the rest of the list is correct.",
      },
      frequency: {
        level: "LOW",
        reason:
          "Only after a slow request times out, the user retries and both responses arrive.",
      },
      productImpact: {
        level: "LOW",
        reason: "A duplicate row is visible until reload.",
      },
      evidence:
        "The timeout in `records/useRecordList.ts:112` enables Retry while the request is still running. Both responses reach the append at line 126.",
      recommendation:
        "Ignore the original response once the user retries that page.",
    },
  ],
  questions: reachabilityReviewPayload.questions,
};

/** The mockup's Review with the requirements that name the task as a fulfiller. */
export const requirementReviewPayload: ReviewReportPayloadV4 = {
  ...pagingReviewPayload,
  assessment: {
    ...pagingReviewPayload.assessment,
    featureRequirements: [
      {
        featureId: "11111111-1111-4111-8111-111111111111",
        featureName: "External Records",
        requirementId: "22222222-2222-4222-8222-222222222222",
        requirement: "Preserve loaded records when a filter is saved",
        result: "NOT_MET",
        evidence:
          "Saving a filter after Load more clears the loaded pages (finding 1). This task covers the list update; other work supplies the filter controls.",
      },
      {
        featureId: "11111111-1111-4111-8111-111111111111",
        featureName: "External Records",
        requirementId: "33333333-3333-4333-8333-333333333333",
        requirement: "Keep paging in the expected order",
        result: "MET",
        evidence:
          "The consecutive-page integration test checks record order and the final cursor for this task’s paging changes.",
      },
      {
        featureId: "44444444-4444-4444-8444-444444444444",
        featureName: "Record Diagnostics",
        requirementId: "55555555-5555-4555-8555-555555555555",
        requirement:
          "Every record left out of a page is reported with its record ID, error code, record type and cause, and the report stays readable when many records are left out of the same page.",
        result: "NO_EVIDENCE",
        evidence:
          "This task supplies the cause for each omitted record; the report view comes from other work. No test or recorded check covers a page with many omissions.",
      },
    ],
  },
};

export const buildReviewReport = (
  payload: ReviewReportPayload,
  schemaVersion = 3,
): ReportDto => ({
  id: "review-report",
  organizationId: "org-1",
  reportType: ReportType.Review,
  audience: ReportAudience.ProjectVisible,
  title: "Reduce diagnostic reads when paging External Records",
  payload,
  version: 1,
  schemaVersion,
  sourceExecutionId: "exec-1",
  createdAt: "2026-05-15T00:00:00.000Z",
  expiresAt: "2026-06-15T00:00:00.000Z",
  entities: [],
});
