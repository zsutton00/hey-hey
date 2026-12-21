import { z } from 'zod/v4';
import { ConversationsApi, ReportsApi } from '@hey-hey/contracts/api';
import {
  ExtendedUIFieldType,
  MessageType,
  ReportRelatedEntityType,
  ReportSortBy,
  ReportSortOrder,
  ReportType,
  type RequirementTestsReportPayload,
} from '@hey-hey/contracts/api/models';
import { restrictedConfiguration } from '../../shared/api/read-restriction';
import type { TestAuthoringDeps } from '../test-authoring/test-authoring-context';

const MESSAGE_PAGE_SIZE = 100;

const failureSentBack = z.object({
  testId: z.string(),
  testReportId: z.string(),
  state: z.enum(['BEING_FIXED', 'READY_TO_CHECK_AGAIN']),
});
export type FailureSentBack = z.infer<typeof failureSentBack>;

/** A failed Test result, as the person recorded it in the walkthrough. */
export interface FailedTestResult {
  testReportId: string;
  testId: string;
  failedStep: { index: number; name: string | null; note: string | null } | null;
  requirementsInDoubt: { featureId: string; requirementId: string }[];
}

/** The part of a posted message that says which saved list a Tests card shows. */
const postedCard = z.object({
  data: z
    .object({
      uiElements: z
        .array(
          z.object({
            type: z.string(),
            payload: z
              .object({
                reportId: z.string().optional(),
                failuresSentBack: z.array(failureSentBack).optional(),
              })
              .optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

export interface SavedTestsList {
  reportId: string;
  payload: RequirementTestsReportPayload;
}

export interface TestsCardHistoryScope {
  organizationId: string;
  projectId: string;
  agentSessionId: string;
  conversationId: string;
}

/**
 * What the platform holds about a session's Tests card: the newest list the session saved, and
 * whether a card showing it was already posted. Lets a Run that restarted show the card its
 * earlier process held without posting it twice.
 */
export class TestsCardHistory {
  private readonly reports: ReportsApi;
  private readonly conversations: ConversationsApi;

  public constructor(
    private readonly scope: TestsCardHistoryScope,
    deps: TestAuthoringDeps,
  ) {
    const configuration = restrictedConfiguration(
      {
        accessToken: () => deps.auth.getAccessToken(),
        basePath: deps.apiBaseUrl,
        baseOptions: { adapter: 'fetch', env: { fetch: deps.fetchImpl } },
      },
      deps.readRestriction,
    );
    this.reports = new ReportsApi(configuration);
    this.conversations = new ConversationsApi(configuration);
  }

  /** The newest list the session saved, or null when it saved none. */
  public async newestList(): Promise<SavedTestsList | null> {
    const { organizationId, projectId, agentSessionId } = this.scope;
    const response = await this.reports.listReports({
      organizationId,
      projectId,
      reportType: ReportType.RequirementTests,
      entityType: ReportRelatedEntityType.AgentSession,
      entityId: agentSessionId,
      sortBy: ReportSortBy.CreatedAt,
      sortOrder: ReportSortOrder.Desc,
      limit: 1,
    });
    const newest = response.data.data?.[0];
    if (!newest) {
      return null;
    }
    if (newest.payload.reportType !== ReportType.RequirementTests) {
      throw new Error(`Report ${newest.id} is a ${newest.payload.reportType} report.`);
    }
    return { reportId: newest.id, payload: newest.payload };
  }

  /** Whether the conversation already has a Tests card showing this list. */
  public async isShown(reportId: string): Promise<boolean> {
    for await (const card of this.postedCards()) {
      if (card.reportId === reportId) {
        return true;
      }
    }
    return false;
  }

  /**
   * The failures already sent back from any posted copy of the card. A failure only moves from
   * being fixed to ready, so the furthest state wins, whatever order the messages come in.
   */
  public async sentBackFailures(): Promise<FailureSentBack[]> {
    const byResult = new Map<string, FailureSentBack>();
    for await (const card of this.postedCards()) {
      for (const failure of card.failuresSentBack ?? []) {
        const known = byResult.get(failure.testReportId);
        if (!known || failure.state === 'READY_TO_CHECK_AGAIN') {
          byResult.set(failure.testReportId, failure);
        }
      }
    }
    return [...byResult.values()];
  }

  /** A Test result, or null when it is not a failed Test result. */
  public async failedResult(testReportId: string): Promise<FailedTestResult | null> {
    const response = await this.reports.getReport({
      organizationId: this.scope.organizationId,
      reportId: testReportId,
    });
    const payload = response.data.data?.payload;
    if (payload?.reportType !== ReportType.TestReport || payload.outcome !== 'FAILED') {
      return null;
    }
    return {
      testReportId,
      testId: payload.testId,
      failedStep: payload.failedStep
        ? {
            index: payload.failedStep.index,
            name: payload.steps[payload.failedStep.index]?.name ?? null,
            note: payload.failedStep.note ?? null,
          }
        : null,
      requirementsInDoubt: (payload.requirementsInDoubt ?? []).map(
        ({ featureId, requirementId }) => ({ featureId, requirementId }),
      ),
    };
  }

  /** Every Tests card payload posted in the conversation. */
  private async *postedCards() {
    const { organizationId, projectId, conversationId } = this.scope;
    for (let page = 1; ; page += 1) {
      const response = await this.conversations.getMessages({
        organizationId,
        projectId,
        conversationId,
        type: MessageType.System,
        page,
        limit: MESSAGE_PAGE_SIZE,
      });
      const data = response.data.data;
      const messages = Array.isArray(data) ? data : (data?.messages ?? []);
      for (const message of messages) {
        const card = postedCard.safeParse(message);
        for (const { type, payload } of card.data?.data?.uiElements ?? []) {
          if (type === ExtendedUIFieldType.TestsCard && payload) {
            yield payload;
          }
        }
      }
      if (!Array.isArray(data) || messages.length < MESSAGE_PAGE_SIZE) {
        return;
      }
    }
  }
}
