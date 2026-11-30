/**
 * Shared rendering of the Run's append-only report chain. Used by both the
 * provider-session prompt resolver and the subagent spawner boundary so the
 * same rendered shape reaches every prompt downstream.
 *
 * Entries combine task-scoped seeds (reports persisted on this task by prior
 * Runs) and live in-Run appends, so the block reads as "every report on this
 * task so far," not just the current Run's. The body shown for each entry is
 * the report's `summary` field — a short phase handoff written by the agent
 * that produced the report. The full structured payload is reachable via the
 * `get_report_body` MCP tool keyed on the printed `reportId`.
 */

import type { ReportChainEntry } from '../../run/types';

export const CODING_AGENT_REPORT_TYPES: ReadonlySet<string> = new Set([
  'PLAN',
  'IMPLEMENT',
  'FEATURE_SYNC',
  'FEATURE_SYNC_HANDOFF',
  'CODING_RESEARCH',
]);

/**
 * Reports shown in the appended handoff block. CODING_RESEARCH is excluded
 * because its frame already reaches the prompt as a Run memo.
 */
export const isLegacyHandoffReport = (entry: Readonly<ReportChainEntry>): boolean =>
  CODING_AGENT_REPORT_TYPES.has(entry.reportType) && entry.reportType !== 'CODING_RESEARCH';

/**
 * Review answers in its own context and replies with Verification only, so a
 * later reply in the session reaches its findings only through these reports.
 */
export const REVIEW_FOLLOW_UP_REPORT_TYPES: ReadonlySet<string> = new Set([
  'REVIEW',
  'CHANGE_WALKTHROUGH',
]);

export const isReviewFollowUpReportType = (reportType: unknown): boolean =>
  typeof reportType === 'string' && REVIEW_FOLLOW_UP_REPORT_TYPES.has(reportType);

/**
 * Reports listed for an ordinary (non-subagent) reply. Subagents keep the
 * legacy set. A Review report counts only when this Run saved it: the Task
 * seed also returns Reviews other sessions on the same Task linked to it, and
 * their findings describe a different change.
 */
export const isFollowUpReport = (entry: Readonly<ReportChainEntry>, runId: string): boolean =>
  isLegacyHandoffReport(entry) ||
  (isReviewFollowUpReportType(entry.reportType) && entry.sourceRunId === runId);

const createdAtMillis = (entry: Readonly<ReportChainEntry>): number => {
  const millis = Date.parse(entry.createdAt);
  return Number.isNaN(millis) ? 0 : millis;
};

const byCreationThenId = (
  left: Readonly<ReportChainEntry>,
  right: Readonly<ReportChainEntry>,
): number =>
  createdAtMillis(left) - createdAtMillis(right) || left.reportId.localeCompare(right.reportId);

/**
 * Combine the Run's chain with Review references recovered from the Agent
 * Session's saved history. One entry per report: the platform's creation
 * time, summary and audience win, the Run keeps its phase. Ordered by creation
 * time, then report ID.
 */
export const mergeFollowUpReports = (
  chain: ReadonlyArray<Readonly<ReportChainEntry>>,
  recovered: ReadonlyArray<Readonly<ReportChainEntry>>,
): ReadonlyArray<Readonly<ReportChainEntry>> => {
  const byId = new Map<string, Readonly<ReportChainEntry>>();
  for (const entry of chain) {
    byId.set(entry.reportId, entry);
  }

  for (const saved of recovered) {
    const local = byId.get(saved.reportId);
    byId.set(
      saved.reportId,
      local
        ? {
            ...local,
            createdAt: saved.createdAt,
            summary: saved.summary,
            audience: saved.audience,
          }
        : saved,
    );
  }

  return [...byId.values()].sort(byCreationThenId);
};

const HEADER = `## Prior reports on this task

The entries below are reports that prior turns or runs persisted on this task. Each shows the report's \`summary\` field — a 50–100 word handoff to the next phase. To read the full structured payload (file lists, decisions, discrepancies, plan steps, etc.) call the \`get_report_body\` MCP tool with the listed \`reportId\`.`;

const REVIEW_GUIDANCE = `Review ran in its own context, so its findings are only in its saved reports. When the user refers to a Review, one of its findings or a change walkthrough, call \`get_report_body\` with that report's \`reportId\` and answer from the body. A report or Review the user names takes precedence. An unqualified finding reference, such as "finding 1", means the REVIEW report marked latest, even when a walkthrough was saved after it. If the report cannot be read, say which report was unavailable.`;

const LATEST_REVIEW_MARK = ' (latest Review)';

const NO_SUMMARY_PLACEHOLDER =
  '_(no summary recorded — older report types do not carry one yet; use `get_report_body` with the reportId above to read the payload)_';

export const renderReportChainBlock = (
  entries: ReadonlyArray<Readonly<ReportChainEntry>>,
): string => {
  const reviews = entries.filter((entry) => entry.reportType === 'REVIEW');
  const latestReview = reviews.reduce<Readonly<ReportChainEntry> | undefined>(
    (latest, entry) => (latest && byCreationThenId(latest, entry) > 0 ? latest : entry),
    undefined,
  );
  const header = latestReview ? `${HEADER}\n\n${REVIEW_GUIDANCE}` : HEADER;

  const sections = entries.map((entry) => {
    const summaryBody = entry.summary.trim().length > 0 ? entry.summary : NO_SUMMARY_PLACEHOLDER;
    const mark = entry === latestReview ? LATEST_REVIEW_MARK : '';
    return [
      `### ${entry.reportType} report — ${entry.createdAt}${mark}`,
      `- reportId: \`${entry.reportId}\``,
      `- phase: ${entry.phase}`,
      `- audience: ${entry.audience}`,
      '',
      summaryBody,
    ].join('\n');
  });
  return `${header}\n\n${sections.join('\n\n')}`;
};

/**
 * Prepend the rendered report-chain block to a prompt body. No-op when the
 * chain is empty so callers can call this unconditionally without having to
 * branch themselves.
 */
export const prependPriorReports = (
  body: string,
  entries: ReadonlyArray<Readonly<ReportChainEntry>>,
): string => {
  if (entries.length === 0) return body;
  return `${renderReportChainBlock(entries)}\n\n---\n\n${body}`;
};
