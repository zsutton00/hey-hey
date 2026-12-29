import { z } from 'zod/v4';
import { LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import {
  ExtendedUIFieldType,
  RequirementTestsOutcome,
  type RequirementTestsReportPayload,
  type TestsCardPayload,
} from '@hey-hey/contracts/api/models';
import type { MessagePoster } from '../../run/message-poster';
import type { Run } from '../../run/run';
import type { QuestionAcceptance, QuestionAnswerInput } from '../../run/pending-question-store';
import type { ManagedTurnTerminalOutcome } from '../../turn/turn';
import { MessageStatus, MessageType, SystemMessageDataTypeEnum } from '../../shared/api/index';
import { toOpenApiProjectId } from '../../shared/api/identifierAdapters';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import {
  DRAFT_REQUIREMENT_TESTS_TOOL_NAME,
  LIST_REQUIREMENT_TESTS_TOOL_NAME,
  MAX_GUIDANCE_LENGTH,
} from './coding-session-tools';
import { mockupRefSchema, uniqueMockups, type MockupRef } from './named-mockups';
import {
  refKey,
  requirementRefSchema,
  uniqueRefs,
  type RequirementRef,
} from './named-requirements';
import { messageOf } from './requirement-coverage';
import {
  TestsCardHistory,
  withNotNow,
  type NotNowItems,
  type PostedTestsCard,
} from './tests-card-history';

export const TESTS_CARD_REQUEST_PREFIX = 'tests-card:';

/** A comma-separated list of `<featureId>:<itemId>` pairs; an incomplete pair fails as an ID. */
const refPairs = z.string().transform((refs) =>
  refs.split(',').map((ref) => {
    const [featureId = '', itemId = ''] = ref.trim().split(':');
    return { featureId, itemId };
  }),
);

const requirementList = refPairs
  .transform((pairs) =>
    pairs.map(({ featureId, itemId }) => ({ featureId, requirementId: itemId })),
  )
  .pipe(z.array(requirementRefSchema).min(1).max(100))
  .transform(uniqueRefs)
  .optional();
const mockupList = refPairs
  .transform((pairs) => pairs.map(({ featureId, itemId }) => ({ featureId, mockupId: itemId })))
  .pipe(z.array(mockupRefSchema).min(1).max(100))
  .transform(uniqueMockups)
  .optional();

/** The items one Submit acts on. */
const chosenItems = { requirements: requirementList, mockups: mockupList };

/** What any Submit can carry: the items put off with Not now, and the guidance. */
const alongside = {
  notNowRequirements: requirementList,
  notNowMockups: mockupList,
  guidance: z.string().trim().min(1).max(MAX_GUIDANCE_LENGTH).optional(),
};

const namesAnItem = ({
  requirements,
  mockups,
}: {
  requirements?: unknown[] | undefined;
  mockups?: unknown[] | undefined;
}): boolean => Boolean(requirements?.length || mockups?.length);

/** Submit: Tests for every item the person chose, as a TestsCardAddTestsAnswer. */
const addTestsAnswer = z
  .object({ action: z.literal('add_tests'), ...chosenItems, ...alongside })
  .refine(namesAnItem, { path: ['requirements'] });

/** Submit with Don't offer again and no Test, already saved by the card, as a TestsCardNotWantedAnswer. */
const notWantedAnswer = z
  .object({ action: z.literal('not_wanted'), ...chosenItems, ...alongside })
  .refine(namesAnItem, { path: ['requirements'] });

/** Submit with nothing but Not now, as a TestsCardNotNowAnswer. */
const notNowAnswer = z
  .object({ action: z.literal('not_now'), ...alongside })
  .refine(
    ({ notNowRequirements, notNowMockups }) =>
      namesAnItem({ requirements: notNowRequirements, mockups: notNowMockups }),
    { path: ['notNowRequirements'] },
  );

const testsCardAnswer = z.discriminatedUnion('action', [
  addTestsAnswer,
  notWantedAnswer,
  notNowAnswer,
]);

/** What one Submit asks for, whichever answer carried it. */
interface Submission {
  action: z.infer<typeof testsCardAnswer>['action'];
  requirements: readonly RequirementRef[];
  mockups: readonly MockupRef[];
  notNow: NotNowItems;
  guidance: string | undefined;
}

const submissionOf = (answer: z.infer<typeof testsCardAnswer>): Submission => ({
  action: answer.action,
  requirements: answer.action === 'not_now' ? [] : (answer.requirements ?? []),
  mockups: answer.action === 'not_now' ? [] : (answer.mockups ?? []),
  notNow: {
    requirements: answer.notNowRequirements ?? [],
    mockups: answer.notNowMockups ?? [],
  },
  guidance: answer.guidance,
});

const hasItems = ({ requirements, mockups }: NotNowItems): boolean =>
  requirements.length > 0 || mockups.length > 0;

const countItems = (
  requirements: readonly RequirementRef[],
  mockups: readonly MockupRef[],
): string =>
  [
    requirements.length === 1 ? 'one requirement' : `${String(requirements.length)} requirements`,
    mockups.length === 1 ? 'one Mockup' : `${String(mockups.length)} Mockups`,
  ]
    .filter((_, index) => [requirements, mockups][index]?.length)
    .join(' and ');

/** The chosen items as the arguments of the drafting tool. */
const describeItems = (
  requirements: readonly RequirementRef[],
  mockups: readonly MockupRef[],
): string =>
  [
    ...(requirements.length > 0 ? [`requirements ${JSON.stringify(requirements)}`] : []),
    ...(mockups.length > 0 ? [`mockups ${JSON.stringify(mockups)}`] : []),
  ].join(' and ');

/** What the coding agent receives when the person submits their choices. */
const submissionMessage = ({
  action,
  requirements,
  mockups,
  notNow,
  guidance,
}: Submission): string => {
  const chosen = describeItems(requirements, mockups);
  const putOff = hasItems(notNow)
    ? [
        `I chose Not now for ${countItems(notNow.requirements, notNow.mockups)}: ${describeItems(notNow.requirements, notNow.mockups)}. I put them off for now, so do not draft Tests for them or offer them again in your reply.`,
      ]
    : [];
  const guidanceGiven = guidance ? [`My guidance:\n\n${guidance}`] : [];

  switch (action) {
    case 'add_tests':
      return [
        `Add Tests for ${countItems(requirements, mockups)} I chose on the Tests card.`,
        ...guidanceGiven,
        ...putOff,
        `Call ${DRAFT_REQUIREMENT_TESTS_TOOL_NAME} once with ${chosen}${guidance ? ' and my guidance word for word' : ''}. The proposed Tests appear under your reply for me to review. Tell me what was drafted, and why any of them still has no Test. Do not call ${LIST_REQUIREMENT_TESTS_TOOL_NAME} again: my card is updated for you.`,
      ].join('\n\n');
    case 'not_wanted':
      return [
        `I chose Don't offer again on the Tests card for ${countItems(requirements, mockups)}: ${chosen}. My choice is already submitted.`,
        ...guidanceGiven,
        ...putOff,
        'Just acknowledge my choices briefly. Do not draft Tests or change anything.',
      ].join('\n\n');
    case 'not_now':
      return [
        'I submitted the Tests card without asking for any Test.',
        ...guidanceGiven,
        ...putOff,
        `Just acknowledge this briefly. Do not draft Tests or change anything, and do not call ${LIST_REQUIREMENT_TESTS_TOOL_NAME} again.`,
      ].join('\n\n');
  }
};

interface SavedList {
  reportId: string;
  taskId: string;
  payload: RequirementTestsReportPayload;
}

/** Whether the list has anything for the person to see or act on. */
const hasContent = ({ payload }: SavedList): boolean =>
  payload.testsAdded.length > 0 ||
  payload.testsUpdated.length > 0 ||
  (payload.requirementsWithTests ?? []).length > 0 ||
  payload.requirementsWithoutTests.length > 0 ||
  (payload.mockupsWithTests ?? []).length > 0 ||
  (payload.mockupsWithoutTests ?? []).length > 0 ||
  payload.unreadableFeatureIds.length > 0 ||
  payload.outcome === RequirementTestsOutcome.Failed;

type ShowTrigger = 'turn_end' | 'review_completed' | 'task_accepted';

/** The settled turn the card is asked to follow. */
export interface SettledTurn {
  readonly promptType: string;
  readonly terminalOutcome: ManagedTurnTerminalOutcome;
}

/**
 * The Tests card a coding session shows when its work finishes, for choosing what to test. Only a
 * list of what the work delivers makes a card due. Drafting never posts one: the drafted Tests are
 * reviewed as proposals, and the card already in the conversation is updated in place.
 *
 * An ordinary session shows it at the end of the turn that saved the list. A Task Monitor session
 * waits for the monitor's decision: the card follows a completed Review turn, or the monitor's
 * acceptance when no Review ran. Once the monitor has accepted, later turns show theirs at their
 * end like an ordinary session.
 */
export class TestsCard {
  private latest: SavedList | null = null;
  /** Whether a list of finished work still waits for its card. */
  private due = false;
  /** A list whose turn has not ended, so that turn may still draft. */
  private unsettledList: { turnId: string | null } | null = null;
  private draftedTurnId: string | null = null;
  /** The newest copy in the conversation; null until this process posts or finds one. */
  private shown: PostedTestsCard | null = null;
  private monitorAccepted = false;
  /** Card writes run one at a time, so two triggers never post the same list twice. */
  private writing: Promise<unknown> = Promise.resolve();

  public constructor(
    private readonly run: Run,
    private readonly poster: MessagePoster,
    private readonly deps: PromptTypeHandlerDeps,
  ) {}

  private get logger(): PromptTypeHandlerDeps['logger'] {
    return this.deps.logger;
  }

  public get requestId(): string {
    return `${TESTS_CARD_REQUEST_PREFIX}${this.run.runId}`;
  }

  /** Called when the session saves the list of what its work delivers. */
  public recordList(list: SavedList, turnId: string | null): void {
    this.latest = list;
    this.unsettledList = { turnId };
  }

  /** Called when the session saves what drafting produced. Updates the posted card, if any. */
  public async recordDrafted(list: SavedList, turnId: string | null): Promise<void> {
    this.latest = list;
    this.draftedTurnId = turnId;
    await this.enqueue(() => this.updateShownCard());
  }

  /** Called at the end of every turn. */
  public async showAfterTurn(turn: SettledTurn): Promise<void> {
    await this.enqueue(() => this.settleList());
    const taskMonitorId = this.run.taskMonitorId;
    const reviewCompleted =
      turn.promptType === LocalPromptType.CodeReview && turn.terminalOutcome === 'COMPLETED';
    if (taskMonitorId !== null && !this.monitorAccepted && !reviewCompleted) {
      this.logger.debug('requirement_tests.card.held_for_task_monitor', {
        runId: this.run.runId,
        taskMonitorId,
        promptType: turn.promptType,
        terminalOutcome: turn.terminalOutcome,
        reportId: this.latest?.reportId ?? null,
      });
      return;
    }
    return this.enqueue(() => this.showIfDue(reviewCompleted ? 'review_completed' : 'turn_end'));
  }

  /** Called when a Task Monitor accepts this session's work. */
  public showAtAcceptance(): Promise<void> {
    this.monitorAccepted = true;
    return this.enqueue(() => this.showIfDue('task_accepted'));
  }

  private enqueue<Result>(write: () => Promise<Result>): Promise<Result> {
    const result = this.writing.then(write);
    this.writing = result.catch(() => undefined);
    return result;
  }

  /**
   * Decides what a list saved in the turn that just ended is for. Beside drafting, it repeats the
   * list the person already answered, so it updates their card; otherwise it needs its own.
   */
  private async settleList(): Promise<void> {
    const list = this.unsettledList;
    this.unsettledList = null;
    if (!list) {
      return;
    }

    const alsoDrafted = list.turnId !== null && list.turnId === this.draftedTurnId;
    if (!alsoDrafted) {
      this.due = true;
      return;
    }

    const card = await this.updateShownCard();
    if (card === 'none') {
      this.due = true;
    }
  }

  /** Posts the newest list when a card for it is due. */
  private async showIfDue(trigger: ShowTrigger): Promise<void> {
    await this.settleList();
    // A Task Monitor decision can reach a Run that restarted after the coding turn, so it does not
    // know a card is due: the session's saved list is read back instead.
    if (!this.due && !this.shown && trigger !== 'turn_end') {
      await this.recoverSavedList(trigger);
    }
    const latest = this.latest;
    if (!this.due || !latest) {
      return;
    }
    if (!hasContent(latest)) {
      this.due = false;
      return;
    }

    try {
      const data = this.messageData(latest);
      const messageId = await this.post(data);
      // A card for later work starts with nothing put off, so it offers every untested item.
      this.shown = {
        messageId,
        reportId: latest.reportId,
        notNow: { requirements: [], mockups: [] },
        data,
      };
      this.due = false;
      this.logger.info('requirement_tests.card.shown', {
        runId: this.run.runId,
        messageId,
        reportId: latest.reportId,
        trigger,
        tests: latest.payload.testsAdded.length + latest.payload.testsUpdated.length,
        tested: latest.payload.requirementsWithTests?.length ?? 0,
        gaps: latest.payload.requirementsWithoutTests.length,
        mockupGaps: latest.payload.mockupsWithoutTests?.length ?? 0,
      });
    } catch (error) {
      this.logger.error('requirement_tests.card.post_failed', {
        runId: this.run.runId,
        reportId: latest.reportId,
        trigger,
        reason: messageOf(error),
      });
    }
  }

  /**
   * Writes the newest list over the card in the conversation, so it keeps telling the truth after a
   * reload. Never posts. Says whether the conversation has a card, or that it could not be read.
   */
  private async updateShownCard(): Promise<'present' | 'none' | 'unreadable'> {
    const latest = this.latest;
    if (!latest) {
      return 'none';
    }

    const context = { runId: this.run.runId, reportId: latest.reportId };
    const shown = await this.findShownCard('update', context);
    if (shown === 'none' || shown === 'unreadable') {
      return shown;
    }
    if (shown.reportId === latest.reportId) {
      return 'present';
    }

    await this.rewriteShownCard(
      {
        ...shown,
        reportId: latest.reportId,
        data: withNotNow(this.messageData(latest), shown.notNow),
      },
      context,
    );
    return 'present';
  }

  /**
   * Keeps the items a person put off on the card they answered, so it does not ask again after a
   * reload. Only that card changes: it still shows the list it was posted with, even when a newer
   * one is saved, and nothing is saved on the items.
   */
  private async rememberNotNow({ requirements, mockups }: NotNowItems): Promise<void> {
    const context = {
      runId: this.run.runId,
      notNowRequirementIds: requirements.map(({ requirementId }) => requirementId),
      notNowMockupIds: mockups.map(({ mockupId }) => mockupId),
    };
    const shown = await this.findShownCard('not_now', context);
    if (shown === 'none' || shown === 'unreadable') {
      return;
    }

    const notNow = {
      requirements: uniqueRefs([...shown.notNow.requirements, ...requirements]),
      mockups: uniqueMockups([...shown.notNow.mockups, ...mockups]),
    };
    await this.rewriteShownCard(
      { ...shown, notNow, data: withNotNow(shown.data, notNow) },
      { ...context, reportId: shown.reportId },
    );
  }

  /** The newest card in the conversation, read back when this process has not posted one. */
  private async findShownCard(
    reason: string,
    context: Record<string, unknown>,
  ): Promise<PostedTestsCard | 'none' | 'unreadable'> {
    if (!this.shown) {
      const history = this.history(reason);
      if (!history) {
        return 'unreadable';
      }
      try {
        this.shown = await history.newestCard(this.requestId);
      } catch (error) {
        this.logger.error('requirement_tests.card.lookup_failed', {
          ...context,
          reason: messageOf(error),
        });
        return 'unreadable';
      }
    }
    if (!this.shown) {
      this.logger.info('requirement_tests.card.nothing_to_update', context);
      return 'none';
    }
    return this.shown;
  }

  /** Writes over the card in the conversation. A failed write leaves the card as it was. */
  private async rewriteShownCard(
    card: PostedTestsCard,
    context: Record<string, unknown>,
  ): Promise<void> {
    const { messageId, data } = card;
    try {
      await this.poster.completeConfirmed(this.run.organizationId, this.run.projectId, messageId, {
        data,
      });
      this.shown = card;
      this.logger.info('requirement_tests.card.updated', { ...context, messageId });
    } catch (error) {
      this.logger.error('requirement_tests.card.update_failed', {
        ...context,
        messageId,
        reason: messageOf(error),
      });
    }
  }

  /**
   * Reads the session's newest saved list and posted card into this Run. A list of finished work
   * with no card is due; a drafting result only updates the card. Any read that fails leaves
   * nothing to post: posting without knowing could show the card twice.
   */
  private async recoverSavedList(trigger: ShowTrigger): Promise<void> {
    const { agentSessionId } = this.run;
    const context = { runId: this.run.runId, agentSessionId, trigger };
    this.logger.info('requirement_tests.card.recovery.started', context);
    const history = this.history(trigger);
    const taskId = this.run.taskId;
    if (!history || !taskId) {
      return;
    }

    try {
      const saved = await history.newestList();
      if (!saved) {
        this.logger.info('requirement_tests.card.recovery.no_saved_list', context);
        return;
      }
      const { reportId, payload, listedWork } = saved;
      this.shown = await history.newestCard(this.requestId);
      if (this.shown?.reportId === reportId) {
        this.logger.info('requirement_tests.card.recovery.already_shown', { ...context, reportId });
        return;
      }

      this.latest = { reportId, taskId, payload };
      this.due = this.shown ? payload.outcome === RequirementTestsOutcome.Listed : listedWork;
      this.logger.info('requirement_tests.card.recovery.loaded', {
        ...context,
        reportId,
        cardMessageId: this.shown?.messageId ?? null,
        due: this.due,
      });
    } catch (error) {
      this.logger.error('requirement_tests.card.recovery.failed', {
        ...context,
        reason: messageOf(error),
      });
      return;
    }

    if (this.shown && !this.due) {
      await this.updateShownCard();
    }
  }

  /** Reads the platform's copy of this session's card, or null when the session lacks scope. */
  private history(reason: string): TestsCardHistory | null {
    const { organizationId, projectId, conversationId, agentSessionId, taskId } = this.run;
    if (!organizationId || !projectId || !conversationId || !taskId) {
      this.logger.warn('requirement_tests.card.history.unavailable', {
        runId: this.run.runId,
        agentSessionId,
        reason,
        cause: 'session_scope_incomplete',
        hasOrganization: Boolean(organizationId),
        hasProject: Boolean(projectId),
        hasConversation: Boolean(conversationId),
        hasTask: Boolean(taskId),
      });
      return null;
    }
    return new TestsCardHistory(
      { organizationId, projectId, conversationId, agentSessionId },
      this.deps,
    );
  }

  /** Submitted choices, answered on the card; they start one new turn. */
  public async accept(input: QuestionAnswerInput): Promise<QuestionAcceptance> {
    if (input.requestId !== this.requestId) {
      return { outcome: 'stale', reason: 'tests_card_from_another_run' };
    }
    const answer = testsCardAnswer.safeParse(input.answers);
    if (!answer.success) {
      this.logger.warn('requirement_tests.card.answer_invalid', {
        runId: this.run.runId,
        requestId: input.requestId,
        issues: answer.error.issues.map(({ path, code }) => `${path.join('.')}:${code}`),
      });
      return { outcome: 'failed', reason: 'invalid_tests_card_answer' };
    }
    const submission = submissionOf(answer.data);
    const { action, requirements, mockups, notNow, guidance } = submission;
    const context = {
      runId: this.run.runId,
      action,
      requirementIds: requirements.map(({ requirementId }) => requirementId),
      mockupIds: mockups.map(({ mockupId }) => mockupId),
      notNowRequirementIds: notNow.requirements.map(({ requirementId }) => requirementId),
      notNowMockupIds: notNow.mockups.map(({ mockupId }) => mockupId),
      hasGuidance: guidance !== undefined,
    };
    const named = [
      ...requirements.map(refKey),
      ...mockups.map(({ mockupId }) => mockupId),
      ...notNow.requirements.map((ref) => `not-now=${refKey(ref)}`),
      ...notNow.mockups.map(({ mockupId }) => `not-now=${mockupId}`),
    ];
    try {
      await this.run.admitQuestionAnswer({
        requestId: input.requestId,
        userId: input.userId,
        round: `${named.sort().join(',')}:${input.idempotencyToken}`,
        userMessage: submissionMessage(submission),
      });
    } catch (error) {
      this.logger.error('requirement_tests.card.choices_failed', {
        ...context,
        reason: messageOf(error),
      });
      return { outcome: 'failed', reason: 'tests_card_choices_not_admitted' };
    }

    this.logger.info('requirement_tests.card.choices_admitted', context);
    // The card was shown, since the person answered it: a Task Monitor no longer holds it.
    this.monitorAccepted = true;
    if (hasItems(notNow)) {
      // The answer already counts, so it does not wait for the card.
      void this.enqueue(() => this.rememberNotNow(notNow));
    }
    return { outcome: 'delivered' };
  }

  /** The card's message, the same whether it is posted or updated. */
  private messageData({ reportId, taskId, payload }: SavedList) {
    const card: TestsCardPayload = {
      requestId: this.requestId,
      sessionId: this.run.providerSessionId ?? this.run.agentSessionId,
      agentType: this.run.provider,
      taskId,
      reportId,
      outcome: payload.outcome,
      testsAdded: payload.testsAdded,
      testsUpdated: payload.testsUpdated,
      ...(payload.requirementsWithTests
        ? { requirementsWithTests: payload.requirementsWithTests }
        : {}),
      requirementsWithoutTests: payload.requirementsWithoutTests,
      ...(payload.mockupsWithTests ? { mockupsWithTests: payload.mockupsWithTests } : {}),
      ...(payload.mockupsWithoutTests ? { mockupsWithoutTests: payload.mockupsWithoutTests } : {}),
      unreadableFeatureIds: payload.unreadableFeatureIds,
    };
    return {
      type: SystemMessageDataTypeEnum.Agent,
      response: payload.summary,
      ragEnabled: false,
      uiElements: [
        {
          id: this.requestId,
          type: ExtendedUIFieldType.TestsCard,
          label: 'Tests',
          payload: card,
        },
      ],
    };
  }

  private post(data: ReturnType<TestsCard['messageData']>): Promise<string> {
    const { organizationId, projectId, conversationId } = this.run;
    return this.poster.createOutOfBand({
      organizationId,
      projectId,
      conversationId,
      dto: {
        type: MessageType.System,
        status: MessageStatus.Completed,
        projectId: toOpenApiProjectId(projectId),
        data,
      },
      stamp: null,
    });
  }
}
