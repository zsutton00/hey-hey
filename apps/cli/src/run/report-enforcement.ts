/**
 * Pure report-emission contract evaluator.
 *
 * Run uses this to decide whether the declared reports contract
 * was satisfied across a *handler span* — the contiguous sequence of turns
 * driven by a single prompt-type handler. The evaluator is invoked when the
 * span ends (handler swap or run cleanup), not per-turn, because conversational
 * handlers (e.g. feature_sync_analyze) may legitimately span many turns before
 * the agent writes its terminal reports.
 *
 * Two branches:
 *   (a) the span's Turns declared at least one `required: true` entry — every
 *       required reportType must appear in the span's reports.
 *   (b) the span declared no reports AND `madeChanges` is true — at least one
 *       entry of any type must appear in the span's reports.
 *
 * Returns the missing variant descriptors (or `null` when satisfied).
 */

import type { ReportType } from '../shared/api/index';
import type { ReportSpec } from '../agents/prompt-type-handler';
import type { ReportChainEntry } from './types';

type ReportEnforcementMode = 'required-variants' | 'any-on-changes';

export interface ReportEnforcementMiss {
  /** Which branch produced the miss — useful for log lines. */
  mode: ReportEnforcementMode;
  /**
   * Required reportTypes that did not land. Populated for `required-variants`.
   * Empty for `any-on-changes` (any type would have satisfied that branch).
   */
  missingReportTypes: readonly ReportType[];
}

export function evaluateDeclaredReports(
  declaredReports: ReadonlyArray<ReportSpec>,
  spanReports: ReadonlyArray<Readonly<ReportChainEntry>>,
  madeChanges: boolean,
): ReportEnforcementMiss | null {
  const required = new Set(
    declaredReports.filter((spec) => spec.required).map((spec) => spec.reportType),
  );

  if (required.size > 0) {
    const emittedTypes = new Set(spanReports.map((entry) => entry.reportType));
    const missing = [...required].filter((reportType) => !emittedTypes.has(reportType));
    if (missing.length === 0) return null;
    return { mode: 'required-variants', missingReportTypes: missing };
  }

  if (declaredReports.length === 0 && madeChanges && spanReports.length === 0) {
    return { mode: 'any-on-changes', missingReportTypes: [] };
  }

  return null;
}
