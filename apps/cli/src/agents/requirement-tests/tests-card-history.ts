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
