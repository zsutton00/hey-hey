import { z } from 'zod/v4';
import { ConversationsApi, ReportsApi } from '@hey-hey/contracts/api';
import {
  ExtendedUIFieldType,
  MessageType,
  ReportRelatedEntityType,
  ReportSortBy,
  ReportSortOrder,
  ReportType,
  RequirementTestsOutcome,
  type RequirementTestsReportPayload,
} from '@hey-hey/contracts/api/models';
import { restrictedConfiguration } from '../../shared/api/read-restriction';
import type { TestAuthoringDeps } from '../test-authoring/test-authoring-context';
import type { MockupRef } from './named-mockups';
import type { RequirementRef } from './named-requirements';

const MESSAGE_PAGE_SIZE = 100;
const REPORT_PAGE_SIZE = 50;

/**
 * The part of a posted message that says which card it is, which saved list it shows and what the
 * person put off. The rest is kept as posted, so the card can be written again unchanged.
 */
const postedCard = z.object({
  id: z.string(),
  createdAt: z.string(),
  data: z
    .looseObject({
      uiElements: z
        .array(
          z.looseObject({
            type: z.string(),
            payload: z
              .looseObject({
                requestId: z.string().optional(),
                reportId: z.string().optional(),
                notNowRequirements: z
                  .array(z.object({ featureId: z.string(), requirementId: z.string() }))
                  .optional(),
                notNowMockups: z
                  .array(z.object({ featureId: z.string(), mockupId: z.string() }))
                  .optional(),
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
  /** Whether the session saved a list of what its work delivers, not only drafting results. */
  listedWork: boolean;
}

/** The items a person answered Not now on a card. */
export interface NotNowItems {
  requirements: readonly RequirementRef[];
  mockups: readonly MockupRef[];
}

/** The message a Tests card is posted as. */
export interface TestsCardMessageData {
  uiElements?: readonly { type: string; payload?: object | undefined }[] | undefined;
}

/** A Tests card in the conversation, and the saved list it shows. */
export interface PostedTestsCard {
  messageId: string;
  reportId: string | null;
  notNow: NotNowItems;
  /** The whole message as posted. */
  data: TestsCardMessageData;
}

/** The same message, with its card remembering what the person put off. */
export const withNotNow = (
  data: TestsCardMessageData,
  { requirements, mockups }: NotNowItems,
): TestsCardMessageData => ({
  ...data,
  uiElements: (data.uiElements ?? []).map((element) =>
    element.type === ExtendedUIFieldType.TestsCard
      ? {
          ...element,
          payload: {
            ...element.payload,
            ...(requirements.length > 0 ? { notNowRequirements: requirements } : {}),
            ...(mockups.length > 0 ? { notNowMockups: mockups } : {}),
          },
        }
      : element,
  ),
});

export interface TestsCardHistoryScope {
  organizationId: string;
  projectId: string;
  agentSessionId: string;
  conversationId: string;
}

/**
 * What the platform holds about a session's Tests card: the newest list the session saved, and the
 * card already in the conversation. Lets a Run that restarted show the card its earlier process
 * held, or update the one it posted, without posting it twice.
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
      limit: REPORT_PAGE_SIZE,
    });
    const saved = response.data.data ?? [];
    const [newest] = saved;
    if (!newest) {
      return null;
    }
    if (newest.payload.reportType !== ReportType.RequirementTests) {
      throw new Error(`Report ${newest.id} is a ${newest.payload.reportType} report.`);
    }
    return {
      reportId: newest.id,
      payload: newest.payload,
      // A failed pass may have been either; only a finished drafting result is certainly not a list.
      listedWork: saved.some(
        ({ payload }) =>
          payload.reportType === ReportType.RequirementTests &&
          payload.outcome !== RequirementTestsOutcome.Drafted,
      ),
    };
  }

  /** The newest copy of the session's card in the conversation, or null when none was posted. */
  public async newestCard(requestId: string): Promise<PostedTestsCard | null> {
    let newest: (PostedTestsCard & { createdAt: number }) | null = null;
    for await (const { messageId, createdAt, payload, data } of this.postedCards()) {
      const postedAt = Date.parse(createdAt);
      if (payload.requestId === requestId && (!newest || postedAt > newest.createdAt)) {
        newest = {
          messageId,
          reportId: payload.reportId ?? null,
          notNow: {
            requirements: payload.notNowRequirements ?? [],
            mockups: payload.notNowMockups ?? [],
          },
          data,
          createdAt: postedAt,
        };
      }
    }
    if (!newest) {
      return null;
    }

    const { createdAt: _createdAt, ...card } = newest;
    return card;
  }

  /** Every Tests card posted in the conversation. */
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
        if (!card.success) {
          continue;
        }

        const { id, createdAt, data } = card.data;
        for (const { type, payload } of data?.uiElements ?? []) {
          if (type === ExtendedUIFieldType.TestsCard && data && payload) {
            yield { messageId: id, createdAt, payload, data };
          }
        }
      }
      if (!Array.isArray(data) || messages.length < MESSAGE_PAGE_SIZE) {
        return;
      }
    }
  }
}
