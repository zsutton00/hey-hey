/** A Review Turn ran to the end without a REVIEW report being saved. The message is user-facing. */
export class ReviewReportMissingError extends Error {
  readonly code = 'REVIEW_REPORT_MISSING';

  constructor() {
    super(
      'This Review did not succeed because it finished without saving its Review report. Run Review again.',
    );
    this.name = 'ReviewReportMissingError';
  }
}
