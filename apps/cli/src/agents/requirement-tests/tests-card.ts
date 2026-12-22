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
import {
  refKey,
  requirementRefSchema,
  uniqueRefs,
  type RequirementRef,
} from './named-requirements';
import { messageOf } from './requirement-coverage';
import {
  TestsCardHistory,
  type FailedTestResult,
  type FailureSentBack,
} from './tests-card-history';

export const TESTS_CARD_REQUEST_PREFIX = 'tests-card:';

/** Requirements as `<featureId>:<requirementId>`, comma-separated. */
const requirementList = z
  .string()
  .transform((refs) =>
    refs.split(',').map((ref) => {
      const [featureId, requirementId] = ref.trim().split(':');
      return { featureId, requirementId };
    }),
  )
  .pipe(z.array(requirementRefSchema).min(1).max(100))
  .transform(uniqueRefs);

/** Submit: Tests for every requirement the person chose, as a TestsCardAddTestsAnswer. */
const addTestsAnswer = z.object({
  action: z.literal('add_tests'),
  requirements: requirementList,
  guidance: z.string().trim().min(1).max(MAX_GUIDANCE_LENGTH).optional(),
});

/** Submit with only Not wanted, already saved by the card, as a TestsCardNotWantedAnswer. */
const notWantedAnswer = z.object({
  action: z.literal('not_wanted'),
  requirements: requirementList,
});

/** Send back to be fixed: one or more failed Test results, by result ID, comma-separated. */
const sendBackAnswer = z.object({
  action: z.literal('send_back'),
  testReportIds: z
    .string()
    .transform((ids) => [...new Set(ids.split(',').map((id) => id.trim()))].sort())
    .pipe(z.array(z.uuid()).min(1).max(50)),
});

const testsCardAnswer = z.discriminatedUnion('action', [
  addTestsAnswer,
  notWantedAnswer,
  sendBackAnswer,
]);

/** Ends the message that sends failures back, so the turn that works on them can be recognised. */
const SENT_BACK_MARKER = 'Tests card results sent back:';
const sentBackMarker = new RegExp(`^${SENT_BACK_MARKER} (.+)$`, 'm');

/** The failed results a turn's message sent back, or none when it is not such a turn. */
const sentBackIn = (userMessage: string | null): string[] =>
  (userMessage?.match(sentBackMarker)?.[1] ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

const describeFailure = (failure: FailedTestResult, position: number): string => {
  const { failedStep, requirementsInDoubt } = failure;
  const lines = [
    `${String(position)}. Test \`${failure.testId}\` (result \`${failure.testReportId}\`)`,
  ];
  if (failedStep) {
    const step = `step ${String(failedStep.index + 1)}${failedStep.name ? `: “${failedStep.name}”` : ''}`;
    lines.push(`   Went wrong at ${step}`);
    if (failedStep.note) {
      lines.push(`   Their note: “${failedStep.note}”`);
    }
  }
  if (requirementsInDoubt.length > 0) {
    const cited = requirementsInDoubt.map(
      ({ featureId, requirementId }) =>
        `requirement \`${requirementId}\` of Feature \`${featureId}\``,
    );
    lines.push(`   Requirements in doubt: ${cited.join('; ')}`);
  }
  return lines.join('\n');
};

/** What the coding agent receives, so the person never has to describe the failure again. */
const sendBackMessage = (failures: readonly FailedTestResult[]): string =>
  [
    `A person checked this work and ${failures.length === 1 ? 'a Test' : `${String(failures.length)} Tests`} failed. Fix the product so ${failures.length === 1 ? 'it passes' : 'each one passes'}, then say what you changed so they can check it again.`,
    failures.map((failure, index) => describeFailure(failure, index + 1)).join('\n\n'),
    'Read each Test with get_full_entity before changing code: its steps and expected outcome are what the person ran. Read a result with get_report_body if you need more. Do not change a Test to make it pass. If you believe a Test is wrong, say why and propose an edit to it for the person to review.',
    `${SENT_BACK_MARKER} ${failures.map(({ testReportId }) => testReportId).join(', ')}`,
  ].join('\n\n');

/** What the coding agent receives when the person submits their choices. */
const addTestsMessage = (
  requirements: readonly RequirementRef[],
  guidance: string | undefined,
): string =>
  [
    `Add Tests for ${requirements.length === 1 ? 'the requirement' : `the ${String(requirements.length)} requirements`} I chose on the Tests card.`,
    ...(guidance ? [`My guidance:\n\n${guidance}`] : []),
    `Call ${DRAFT_REQUIREMENT_TESTS_TOOL_NAME} once with requirements ${JSON.stringify(requirements)}${guidance ? ' and my guidance word for word' : ''}. Then tell me what was drafted, and why any of them still has no Test.`,
  ].join('\n\n');

/** What the coding agent receives when the person only chose Not wanted. */
const notWantedMessage = (requirements: readonly RequirementRef[]): string =>
  `I chose Not wanted on the Tests card for ${requirements.length === 1 ? 'one requirement' : `${String(requirements.length)} requirements`}: ${JSON.stringify(requirements)}. My choice is already submitted, so just acknowledge it briefly. Do not draft Tests or change anything.`;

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
  payload.unreadableFeatureIds.length > 0 ||
  payload.outcome === RequirementTestsOutcome.Failed;

type ShowTrigger = 'turn_end' | 'review_completed' | 'task_accepted' | 'sent_back';

/** The settled turn the card is asked to follow. */
export interface SettledTurn {
  readonly promptType: string;
  readonly terminalOutcome: ManagedTurnTerminalOutcome;
  /** The message that started the turn, when it had one. */
  readonly userMessage: string | null;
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
  /** The list and failure states the newest posted copy shows. */
  private shownSignature: string | null = null;
  private monitorAccepted = false;
  /** Failed results sent back to this session, by result ID. */
  private readonly sentBack = new Map<string, FailureSentBack>();
  /** Whether failures sent back before this process started have been read. */
  private sentBackLoaded = false;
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
    const worked = sentBackIn(turn.userMessage);
    if (worked.length > 0) {
      await this.settleSentBack(worked, turn);
    }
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

  /**
   * The turn that worked on sent-back failures has ended. Finished work makes them ready to check
   * again; a turn that did not finish lets the person send them back again.
   */
  private async settleSentBack(testReportIds: readonly string[], turn: SettledTurn): Promise<void> {
    await this.loadSentBack();
    // The card was shown, since the person answered it: a Task Monitor no longer holds it.
    this.monitorAccepted = true;
    const finished = turn.terminalOutcome === 'COMPLETED';
    for (const testReportId of testReportIds) {
      const failure = this.sentBack.get(testReportId);
      if (!failure) {
        this.logger.warn('requirement_tests.card.send_back.unknown_result', {
          runId: this.run.runId,
          testReportId,
        });
        continue;
      }
      if (finished) {
        this.sentBack.set(testReportId, { ...failure, state: 'READY_TO_CHECK_AGAIN' });
      } else {
        this.sentBack.delete(testReportId);
      }
    }
    this.logger.info('requirement_tests.card.send_back.turn_settled', {
      runId: this.run.runId,
      testReportIds,
      terminalOutcome: turn.terminalOutcome,
      readyToCheckAgain: finished,
    });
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
    if (!this.latest && (trigger !== 'turn_end' || this.sentBack.size > 0)) {
      await this.recoverSavedList(trigger);
    }
    const latest = this.latest;
    if (!latest || this.signatureOf(latest) === this.shownSignature) {
      return;
    }
    if (!hasContent(latest)) {
      this.shownSignature = this.signatureOf(latest);
      return;
    }

    try {
      await this.post(latest);
      this.shownSignature = this.signatureOf(latest);
      this.logger.info('requirement_tests.card.shown', {
        runId: this.run.runId,
        reportId: latest.reportId,
        trigger,
        tests: latest.payload.testsAdded.length + latest.payload.testsUpdated.length,
        tested: latest.payload.requirementsWithTests?.length ?? 0,
        gaps: latest.payload.requirementsWithoutTests.length,
        failuresSentBack: this.sentBack.size,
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
      await this.loadSentBack();
      if (await history.isShown(saved.reportId)) {
        this.shownSignature = this.signatureOf({ reportId: saved.reportId });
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

  /** Reads failures sent back before this process started, once. A failed read retries later. */
  private async loadSentBack(): Promise<void> {
    if (this.sentBackLoaded) {
      return;
    }
    const history = this.history('load_sent_back');
    if (!history) {
      return;
    }
    const earlier = await history.sentBackFailures();
    for (const failure of earlier) {
      if (!this.sentBack.has(failure.testReportId)) {
        this.sentBack.set(failure.testReportId, failure);
      }
    }
    this.sentBackLoaded = true;
    this.logger.debug('requirement_tests.card.send_back.history_loaded', {
      runId: this.run.runId,
      earlier: earlier.length,
    });
  }

  private signatureOf({ reportId }: Pick<SavedList, 'reportId'>): string {
    const states = [...this.sentBack.values()]
      .map(({ testReportId, state }) => `${testReportId}:${state}`)
      .sort();
    return [reportId, ...states].join('|');
  }

  /** Submitted choices or Send back to be fixed, answered on the card; each starts one new turn. */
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
    if (answer.data.action === 'send_back') {
      return this.sendBack(input, answer.data.testReportIds);
    }

    const { requirements } = answer.data;
    const guidance = answer.data.action === 'add_tests' ? answer.data.guidance : undefined;
    const context = {
      runId: this.run.runId,
      action: answer.data.action,
      requirementIds: requirements.map(({ requirementId }) => requirementId),
      hasGuidance: guidance !== undefined,
    };
    try {
      await this.run.admitQuestionAnswer({
        requestId: input.requestId,
        userId: input.userId,
        round: `${requirements.map(refKey).sort().join(',')}:${input.idempotencyToken}`,
        userMessage:
          answer.data.action === 'add_tests'
            ? addTestsMessage(requirements, guidance)
            : notWantedMessage(requirements),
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

  /**
   * Hands failed Test results back to this session in a new turn. A result already sent back is
   * never sent again, so a repeated click starts no second fix.
   */
  private async sendBack(
    input: QuestionAnswerInput,
    testReportIds: readonly string[],
  ): Promise<QuestionAcceptance> {
    const context = { runId: this.run.runId, requestId: input.requestId, testReportIds };
    this.logger.info('requirement_tests.card.send_back.received', context);
    const history = this.history('send_back');
    if (!history) {
      return { outcome: 'failed', reason: 'session_scope_incomplete' };
    }
    try {
      await this.loadSentBack();
    } catch (error) {
      this.logger.error('requirement_tests.card.send_back.history_failed', {
        ...context,
        reason: messageOf(error),
      });
      return { outcome: 'failed', reason: 'tests_card_history_unreadable' };
    }

    const reads = await Promise.all(
      testReportIds
        .filter((id) => !this.sentBack.has(id))
        .map((id) =>
          history.failedResult(id).catch((error: unknown) => {
            this.logger.error('requirement_tests.card.send_back.result_unreadable', {
              ...context,
              testReportId: id,
              reason: messageOf(error),
            });
            return null;
          }),
        ),
    );
    // Checked again after the reads, so two clicks at once still send each result only once.
    const failures = reads.filter(
      (read): read is FailedTestResult => read !== null && !this.sentBack.has(read.testReportId),
    );
    if (failures.length === 0) {
      const alreadySent = testReportIds.every((id) => this.sentBack.has(id));
      this.logger.info('requirement_tests.card.send_back.nothing_to_send', {
        ...context,
        alreadySent,
      });
      return alreadySent
        ? { outcome: 'duplicate' }
        : { outcome: 'failed', reason: 'no_failed_test_results' };
    }
    for (const { testId, testReportId } of failures) {
      this.sentBack.set(testReportId, { testId, testReportId, state: 'BEING_FIXED' });
    }

    const sent = failures.map(({ testReportId }) => testReportId);
    try {
      await this.run.admitQuestionAnswer({
        requestId: input.requestId,
        userId: input.userId,
        round: `send-back:${sent.join(',')}`,
        userMessage: sendBackMessage(failures),
      });
    } catch (error) {
      for (const id of sent) {
        this.sentBack.delete(id);
      }
      this.logger.error('requirement_tests.card.send_back.not_admitted', {
        ...context,
        sent,
        reason: messageOf(error),
      });
      return { outcome: 'failed', reason: 'tests_card_send_back_not_admitted' };
    }

    this.logger.info('requirement_tests.card.send_back.admitted', { ...context, sent });
    // The card was shown, since the person answered it: a Task Monitor no longer holds it.
    this.monitorAccepted = true;
    await this.showLatest('sent_back');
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
      unreadableFeatureIds: payload.unreadableFeatureIds,
      ...(this.sentBack.size > 0 ? { failuresSentBack: [...this.sentBack.values()] } : {}),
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
