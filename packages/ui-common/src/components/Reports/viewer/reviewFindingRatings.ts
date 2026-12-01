import {
  ReviewReportRatingLevel,
  type ReviewReportDefectFinding,
  type ReviewReportFinding,
  type ReviewReportRating,
} from "../../../api";

/** The fields of a finding that hold a rating. */
export type RatingField<F> = {
  [K in keyof F]: F[K] extends ReviewReportRating ? K : never;
}[keyof F];

export interface RatingDimension<F> {
  field: RatingField<F>;
  labelKey: string;
}

export interface RatedFinding {
  title: string;
  evidence: string;
  recommendation: string;
}

/** Ratings saved since V3: how far behavior departs, how often, what one occurrence costs. */
export const DEFECT_RATING_DIMENSIONS: ReadonlyArray<
  RatingDimension<ReviewReportDefectFinding>
> = [
  {
    field: "behaviorMismatch",
    labelKey: "reviewReport.rating.behaviorMismatch",
  },
  { field: "frequency", labelKey: "reviewReport.rating.frequency" },
  { field: "productImpact", labelKey: "reviewReport.rating.productImpact" },
];

/** V2 ratings keep the labels, and so the meaning, they were saved with. */
export const HISTORICAL_RATING_DIMENSIONS: ReadonlyArray<
  RatingDimension<ReviewReportFinding>
> = [
  { field: "correctness", labelKey: "reviewReport.rating.correctness" },
  { field: "reachability", labelKey: "reviewReport.rating.reachability" },
  { field: "productImpact", labelKey: "reviewReport.rating.impact" },
];

export const LEVEL_LABEL_KEYS: Record<ReviewReportRatingLevel, string> = {
  [ReviewReportRatingLevel.Low]: "reviewReport.level.low",
  [ReviewReportRatingLevel.Medium]: "reviewReport.level.medium",
  [ReviewReportRatingLevel.High]: "reviewReport.level.high",
};

export const ratingOf = <F>(
  finding: F,
  field: RatingField<F>,
): ReviewReportRating => finding[field] as ReviewReportRating;

/**
 * One whole finding as Markdown: its title, each rating with its reason under
 * the name the report was saved with, the evidence and the correction.
 */
export const formatReviewFinding = <F extends RatedFinding>(
  finding: F,
  dimensions: ReadonlyArray<RatingDimension<F>>,
  t: (key: string) => string,
): string => {
  const ratings = dimensions.map(({ field, labelKey }) => {
    const { level, reason } = ratingOf(finding, field);

    return `- **${t(labelKey)}** (${t(LEVEL_LABEL_KEYS[level])}): ${reason}`;
  });

  return [
    `### ${finding.title}`,
    ratings.join("\n"),
    `**${t("reviewReport.evidence")}**`,
    finding.evidence,
    `**${t("reviewReport.correction")}**`,
    finding.recommendation,
  ].join("\n\n");
};
