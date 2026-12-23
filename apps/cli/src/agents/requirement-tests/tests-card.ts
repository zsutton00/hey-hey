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
import { DRAFT_REQUIREMENT_TESTS_TOOL_NAME, MAX_GUIDANCE_LENGTH } from './coding-session-tools';
import { mockupRefSchema, uniqueMockups, type MockupRef } from './named-mockups';
import {
  refKey,
  requirementRefSchema,
  uniqueRefs,
  type RequirementRef,
} from './named-requirements';
import { messageOf } from './requirement-coverage';
import { TestsCardHistory } from './tests-card-history';

export const TESTS_CARD_REQUEST_PREFIX = 'tests-card:';

/** A comma-separated list of `<featureId>:<itemId>` pairs; an incomplete pair fails as an ID. */
const refPairs = z.string().transform((refs) =>
  refs.split(',').map((ref) => {
    const [featureId = '', itemId = ''] = ref.trim().split(':');
    return { featureId, itemId };
  }),
);

/** The items one Submit names. */
const chosenItems = {
  requirements: refPairs
    .transform((pairs) =>
      pairs.map(({ featureId, itemId }) => ({ featureId, requirementId: itemId })),
    )
    .pipe(z.array(requirementRefSchema).min(1).max(100))
    .transform(uniqueRefs)
    .optional(),
  mockups: refPairs
    .transform((pairs) => pairs.map(({ featureId, itemId }) => ({ featureId, mockupId: itemId })))
    .pipe(z.array(mockupRefSchema).min(1).max(100))
    .transform(uniqueMockups)
    .optional(),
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
  .object({
    action: z.literal('add_tests'),
    ...chosenItems,
    guidance: z.string().trim().min(1).max(MAX_GUIDANCE_LENGTH).optional(),
  })
  .refine(namesAnItem, { path: ['requirements'] });

/** Submit with only Not wanted, already saved by the card, as a TestsCardNotWantedAnswer. */
const notWantedAnswer = z
  .object({ action: z.literal('not_wanted'), ...chosenItems })
  .refine(namesAnItem, { path: ['requirements'] });

const testsCardAnswer = z.discriminatedUnion('action', [addTestsAnswer, notWantedAnswer]);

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
const addTestsMessage = (
  requirements: readonly RequirementRef[],
  mockups: readonly MockupRef[],
  guidance: string | undefined,
): string =>
  [
    `Add Tests for ${countItems(requirements, mockups)} I chose on the Tests card.`,
    ...(guidance ? [`My guidance:\n\n${guidance}`] : []),
    `Call ${DRAFT_REQUIREMENT_TESTS_TOOL_NAME} once with ${describeItems(requirements, mockups)}${guidance ? ' and my guidance word for word' : ''}. Then tell me what was drafted, and why any of them still has no Test.`,
  ].join('\n\n');

/** What the coding agent receives when the person only chose Not wanted. */
const notWantedMessage = (
  requirements: readonly RequirementRef[],
  mockups: readonly MockupRef[],
): string =>
  `I chose Not wanted on the Tests card for ${countItems(requirements, mockups)}: ${describeItems(requirements, mockups)}. My choice is already submitted, so just acknowledge it briefly. Do not draft Tests or change anything.`;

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
 * The Tests card a coding session shows when its work finishes. It shows the newest list the
 * session saved. A newer list posts a new copy; the conversation shows only the newest copy of the
 * session's card in full.
 *
 * An ordinary session shows it at the end of the turn that saved the list. A Task Monitor session
 * waits for the monitor's decision: the card follows a completed Review turn, or the monitor's
 * acceptance when no Review ran. Once the monitor has accepted, later turns (such as drafting Tests)
 * show it at their end like an ordinary session.
 */
export class TestsCard {
  private latest: SavedList | null = null;
  /** The list the newest posted copy shows. */
  private shownReportId: string | null = null;
  private monitorAccepted = false;
  /** Posts one at a time, so a turn end and an acceptance never post the same list twice. */
  private showing: Promise<void> = Promise.resolve();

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

  /** Called whenever the session saves its Tests list. */
  public record(list: SavedList): void {
    this.latest = list;
  }

  /** Called at the end of every turn. */
  public async showAfterTurn(turn: SettledTurn): Promise<void> {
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
    return this.showLatest(reviewCompleted ? 'review_completed' : 'turn_end');
  }

  /** Called when a Task Monitor accepts this session's work. */
  public showAtAcceptance(): Promise<void> {
    this.monitorAccepted = true;
    return this.showLatest('task_accepted');
  }

  private showLatest(trigger: ShowTrigger): Promise<void> {
    this.showing = this.showing.then(() => this.showOnce(trigger));
    return this.showing;
  }

  /** Posts the newest list unless it is already shown. */
  private async showOnce(trigger: ShowTrigger): Promise<void> {
    // A Task Monitor decision can reach a Run that restarted after the coding turn, so it holds
    // no list: the session's saved list is read back instead.
    if (!this.latest && trigger !== 'turn_end') {
      await this.recoverSavedList(trigger);
    }
    const latest = this.latest;
    if (!latest || latest.reportId === this.shownReportId) {
      return;
    }
    if (!hasContent(latest)) {
      this.shownReportId = latest.reportId;
      return;
    }

    try {
      await this.post(latest);
      this.shownReportId = latest.reportId;
      this.logger.info('requirement_tests.card.shown', {
        runId: this.run.runId,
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
   * Reads the session's newest saved list into this Run, unless a card already shows it. Any read
   * that fails leaves nothing to post: posting without knowing could show the card twice.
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
      if (await history.isShown(saved.reportId)) {
        this.shownReportId = saved.reportId;
        this.logger.info('requirement_tests.card.recovery.already_shown', {
          ...context,
          reportId: saved.reportId,
        });
        return;
      }
      this.latest = { reportId: saved.reportId, taskId, payload: saved.payload };
      this.logger.info('requirement_tests.card.recovery.loaded', {
        ...context,
        reportId: saved.reportId,
      });
    } catch (error) {
      this.logger.error('requirement_tests.card.recovery.failed', {
        ...context,
        reason: messageOf(error),
      });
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
    const { action, requirements = [], mockups = [] } = answer.data;
    const guidance = answer.data.action === 'add_tests' ? answer.data.guidance : undefined;
    const context = {
      runId: this.run.runId,
      action,
      requirementIds: requirements.map(({ requirementId }) => requirementId),
      mockupIds: mockups.map(({ mockupId }) => mockupId),
      hasGuidance: guidance !== undefined,
    };
    const chosen = [...requirements.map(refKey), ...mockups.map(({ mockupId }) => mockupId)];
    try {
      await this.run.admitQuestionAnswer({
        requestId: input.requestId,
        userId: input.userId,
        round: `${chosen.sort().join(',')}:${input.idempotencyToken}`,
        userMessage:
          action === 'add_tests'
            ? addTestsMessage(requirements, mockups, guidance)
            : notWantedMessage(requirements, mockups),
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
    return { outcome: 'delivered' };
  }

  private async post({ reportId, taskId, payload }: SavedList): Promise<void> {
    const { organizationId, projectId, conversationId } = this.run;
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
    await this.poster.createOutOfBand({
      organizationId,
      projectId,
      conversationId,
      dto: {
        type: MessageType.System,
        status: MessageStatus.Completed,
        projectId: toOpenApiProjectId(projectId),
        data: {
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
        },
      },
      stamp: null,
    });
  }
}
