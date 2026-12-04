import { Configuration, ReportsApi } from '@hey-hey/contracts/api';
import {
  ReportRelatedEntityType,
  ReportSortBy,
  ReportSortOrder,
  type ReportType,
} from '@hey-hey/contracts/api/models';
import type { LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import type { ReportChainEntry } from '../../run/types';
import type { PlatformAuthContext } from '../platform-auth-context';
import type { ServerLogger } from '../logger';

/** Sentinel phase for references read back from the platform, as in the task seed. */
const SEEDED_PHASE = 'seeded' as LocalPromptType;

/** The list endpoint's maximum page size. */
const PAGE_SIZE = 200;

export type ReportListClient = Pick<ReportsApi, 'listReports'>;

export interface SessionReviewReportReaderDependencies {
  authContext: Pick<PlatformAuthContext, 'resolve'>;
  apiBaseUrl: string;
  logger: ServerLogger;
  /** Builds the platform client for one read; production uses the generated ReportsApi. */
  createClient?: (accessToken: string) => ReportListClient;
}

export class SessionReportReadUnavailableError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SessionReportReadUnavailableError';
  }
}

/**
 * Reads one report type saved on an Agent Session, every page, as compact
 * references. The Agent Session association also covers reports written by
 * CLI versions that kept no local record of them.
 */
export class SessionReviewReportReader {
  public constructor(private readonly dependencies: SessionReviewReportReaderDependencies) {}

  public async read(input: {
    agentSessionId: string;
    projectId: string;
    reportType: ReportType;
  }): Promise<ReportChainEntry[]> {
    const auth = await this.dependencies.authContext.resolve(input.projectId);
    if (!auth) {
      throw new SessionReportReadUnavailableError('platform identity is unavailable');
    }

    const client =
      this.dependencies.createClient?.(auth.accessToken) ??
      new ReportsApi(
        new Configuration({
          accessToken: auth.accessToken,
          basePath: this.dependencies.apiBaseUrl,
        }),
      );
    const entries: ReportChainEntry[] = [];
    let after: { createdAt: string; id: string } | undefined;

    for (;;) {
      const response = await client.listReports({
        organizationId: auth.organizationId,
        projectId: input.projectId,
        reportType: input.reportType,
        entityType: ReportRelatedEntityType.AgentSession,
        entityId: input.agentSessionId,
        sortBy: ReportSortBy.CreatedAt,
        sortOrder: ReportSortOrder.Asc,
        limit: PAGE_SIZE,
        ...(after ? { afterCreatedAt: after.createdAt, afterId: after.id } : {}),
      });
      const page = response.data.data ?? [];
      for (const report of page) {
        entries.push({
          createdAt: report.createdAt,
          phase: SEEDED_PHASE,
          reportId: report.id,
          reportType: report.reportType,
          summary: 'summary' in report.payload ? (report.payload.summary ?? '') : '',
          audience: report.audience === 'WORKFLOW_ONLY' ? 'INTERNAL' : 'EXTERNAL',
        });
      }

      const last = page.at(-1);
      if (page.length < PAGE_SIZE || !last) {
        break;
      }
      after = { createdAt: last.createdAt, id: last.id };
    }

    this.dependencies.logger.debug('report-chain.session_history.read', {
      agentSessionId: input.agentSessionId,
      reportType: input.reportType,
      count: entries.length,
    });
    return entries;
  }
}
