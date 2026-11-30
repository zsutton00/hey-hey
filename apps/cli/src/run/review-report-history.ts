import type { ReportType } from '@hey-hey/contracts/api/models';
import { REVIEW_FOLLOW_UP_REPORT_TYPES } from '../agents/prompts/report-chain';
import type { ServerLogger } from '../server/logger';
import type { SessionReviewReportReader } from '../server/services/session-review-report-reader';
import type { ReportChainEntry } from './types';

/**
 * Review and walkthrough references saved on one Agent Session before this
 * Run started. Held apart from the Run's report chain, so they never become
 * child inputs or part of a Turn's attachments. Each report type loads on its
 * own: a type whose read failed is tried again on the next reply that asks.
 */
export class ReviewReportHistory {
  private readonly loaded = new Map<string, readonly ReportChainEntry[]>();

  public constructor(
    private readonly reader: Pick<SessionReviewReportReader, 'read'>,
    private readonly scope: { agentSessionId: string; projectId: string },
    private readonly logger: ServerLogger,
  ) {}

  public async read(): Promise<readonly ReportChainEntry[]> {
    const pending = [...REVIEW_FOLLOW_UP_REPORT_TYPES].filter((type) => !this.loaded.has(type));
    await Promise.all(pending.map((reportType) => this.load(reportType as ReportType)));

    return [...this.loaded.values()].flat();
  }

  private async load(reportType: ReportType): Promise<void> {
    try {
      const entries = await this.reader.read({ ...this.scope, reportType });
      this.loaded.set(reportType, entries);
      this.logger.info('local.run.review_report_history.loaded', {
        runId: this.scope.agentSessionId,
        reportType,
        count: entries.length,
      });
    } catch (error) {
      this.logger.warn('local.run.review_report_history.load_failed', {
        runId: this.scope.agentSessionId,
        reportType,
        error: error instanceof Error ? error.message : String(error),
        ...(error instanceof Error && 'code' in error ? { code: String(error.code) } : {}),
      });
    }
  }
}
