/**
 * `monitor_event`: the monitor agent's one tool for acting on its Task Monitor state machine.
 *
 * LIST shows the events the machine accepts in its committed state, each with who may send it.
 * SEND admits one agent decision through the same machine runtime that admits the user's
 * commands; the decision then reaches the supervision effect waiting for it. A decision the
 * machine does not accept now is a correctable rejection carrying the current legal set.
 *
 * RECORD_FOLLOW_UP and UPDATE_FOLLOW_UP are not decisions: while a supervision decision is open
 * they save or update a follow-up on the monitor, any number of times, and leave the machine state
 * as it is.
 *
 * The machine and follow-up owners are bound late by the local server, which owns them.
 */

import { createHash } from 'node:crypto';
import {
  taskMonitorCoordinatorDecisionJsonSchema,
  taskMonitorEventToolInputJsonSchema,
} from '@hey-hey/contracts/agent-bridge/custom/task-monitor-contract.schema';
import type {
  LocalTaskMonitorCoordinatorDecision,
  LocalTaskMonitorLegalEvents,
  LocalTaskMonitorRecordFollowUpEvent,
  LocalTaskMonitorUpdateFollowUpEvent,
} from '@hey-hey/contracts/agent-bridge';

import { NOOP_LOGGER, type ServerLogger } from '../../server/logger';
import { validateToolArgs } from '../submission-tools/argument-validation';
import {
  SubmissionToolCorrectableError,
  type SubmissionToolCorrectableFinding,
  type PassThroughSubmissionToolDeclaration,
  type SubmissionToolExecuteContext,
  type SubmissionToolInputSchema,
  type SubmissionToolPassThroughResult,
} from '../submission-tools/types';
import type { TaskMonitorDecisionStore } from './task-monitor-decision-store';
import type { TaskMonitorCanonicalEvidence } from './task-monitor-evidence';
import {
  RECORD_FOLLOW_UP,
  UPDATE_FOLLOW_UP,
  checksLeftByReviews,
  followUpCoverage,
  isTaskMonitorRecordFollowUpEvent,
  isTaskMonitorUpdateFollowUpEvent,
  republishFollowUpActivity,
  unsavedFollowUpRefusal,
  recordTaskMonitorFollowUp,
  releasedReviewIds,
  taskMonitorFollowUpEventJsonSchemas,
  updateTaskMonitorFollowUp,
  type TaskMonitorFollowUpCoverage,
  type TaskMonitorFollowUpOwners,
} from './task-monitor-follow-up';
import type { TaskMonitorFollowUp } from '@hey-hey/contracts/api/models';
import {
  decisionActionAllowedForCause,
  isTaskMonitorCoordinatorDecision,
} from './task-monitor-permission-decision';
import {
  taskMonitorCoordinatorTurn,
  type TaskMonitorCoordinatorTurn,
  type TaskMonitorDecisionPromptInput,
  type TaskMonitorPromptInput,
} from './task-monitor-turn-payload';
import {
  isAgentRequestOpen,
  legalTaskMonitorEvents,
  taskMonitorStatePaths,
} from './state-machine/legal-events';
import type { TaskMonitorMachineRegistry, TaskMonitorStateStore } from './state-machine/machine';

export const MONITOR_EVENT_TOOL_NAME = 'monitor_event';

type RejectionCode =
  | 'MONITOR_MACHINE_UNAVAILABLE'
  | 'MONITOR_NOT_FOUND'
  | 'EVENT_MISSING'
  | 'EVENT_INVALID'
  | 'REQUEST_CLOSED'
  | 'NO_PENDING_COORDINATION'
  | 'WRONG_DECISION_KIND'
  | 'DECISION_ALREADY_RECORDED'
  | 'EVENT_NOT_ACCEPTED_NOW'
  | 'FOLLOW_UP_UNAVAILABLE'
  | 'FOLLOW_UP_NOT_SAVED'
  | 'FOLLOW_UP_NOT_UPDATABLE'
  | 'FOLLOW_UP_MISSING'
  | 'FOLLOW_UP_NOT_VERIFIED'
  | 'REVIEW_UNREADABLE'
  | 'identity_mismatch'
  | 'ingress_identity_mismatch'
  | 'input_rejected'
  | 'unknown_machine_type'
  | 'unsupported_initial_event'
  | 'transition_rejected';

/** SEND's input with `event` narrowed to one schema, so a rejection reports only that shape. */
const sendSchemaFor = (event: SubmissionToolInputSchema): SubmissionToolInputSchema => ({
  ...taskMonitorEventToolInputJsonSchema,
  required: ['operation', 'event'],
  properties: { ...taskMonitorEventToolInputJsonSchema.properties, event },
});

const eventBranches = new Map<unknown, SubmissionToolInputSchema>(
  [...taskMonitorCoordinatorDecisionJsonSchema.oneOf, ...taskMonitorFollowUpEventJsonSchemas].map(
    (branch) => [branch.properties.action.enum[0], sendSchemaFor(branch)],
  ),
);

/** For an event naming no known action, only the action is wrong. */
const unknownActionSchema = sendSchemaFor({
  type: 'object',
  required: ['action'],
  properties: { action: { type: 'string', enum: [...eventBranches.keys()] } },
});

/** Why a SEND's event is not valid: the problems with the one action it names. */
const eventFindings = (
  args: Record<string, unknown>,
): { action: string | null; findings: readonly SubmissionToolCorrectableFinding[] } => {
  const named = (args['event'] as { action?: unknown } | undefined)?.action;
  const branch = eventBranches.get(named);
  const findings = validateToolArgs({ inputSchema: branch ?? unknownActionSchema }, args) ?? [];

  return { action: branch ? String(named) : null, findings };
};

interface BoundMachine {
  readonly registry: TaskMonitorMachineRegistry;
  readonly store: TaskMonitorStateStore;
}

interface ListedState {
  readonly legal: LocalTaskMonitorLegalEvents;
  readonly sendable: readonly string[];
  readonly recordedForAttempt: boolean;
  /** The machine no longer asks what this turn was opened to answer. */
  readonly requestClosed: boolean;
}

const REQUEST_CLOSED_INSTRUCTION =
  'The monitor no longer asks for the decision this turn was opened for. End your turn without sending.';

const describeLegalSet = (legal: LocalTaskMonitorLegalEvents): string => {
  const sendable = legal.events.filter((event) => event.sendable).map((event) => event.event);
  const others = legal.events
    .filter((event) => !event.sendable)
    .map((event) => `${event.event} (${event.actor})`);

  return [
    `You may send now: ${sendable.length > 0 ? sendable.join(', ') : 'nothing'}.`,
    `Others accepted now, not sendable by you: ${others.length > 0 ? others.join(', ') : 'none'}.`,
  ].join(' ');
};

export class TaskMonitorEventTool implements PassThroughSubmissionToolDeclaration {
  public readonly kind = 'pass_through' as const;
  public readonly name = MONITOR_EVENT_TOOL_NAME;
  public readonly description =
    'Act on this Task Monitor. LIST shows the events the monitor accepts now and who may send each. SEND submits one event; only events marked sendable are accepted. RECORD_FOLLOW_UP saves a follow-up and may be sent several times before your decision. A rejected event returns the reason and the current legal set so you can correct it. End your turn after one accepted decision.';
  public readonly inputSchema: SubmissionToolInputSchema = taskMonitorEventToolInputJsonSchema;
  /** The decision is checked here, where a rejection can name the monitor and the chosen action. */
  public readonly boundarySchema: SubmissionToolInputSchema = {
    ...taskMonitorEventToolInputJsonSchema,
    properties: {
      ...taskMonitorEventToolInputJsonSchema.properties,
      event: { type: 'object' },
    },
  };
  private machine: BoundMachine | null = null;
  private followUps: TaskMonitorFollowUpOwners | null = null;

  public constructor(
    private readonly decisionStore: TaskMonitorDecisionStore,
    private readonly logger: ServerLogger = NOOP_LOGGER,
  ) {}

  public bindMachine(registry: TaskMonitorMachineRegistry, store: TaskMonitorStateStore): void {
    if (this.machine) throw new Error('Task Monitor event tool is already bound to its machine.');
    this.machine = { registry, store };
  }

  public bindFollowUps(owners: TaskMonitorFollowUpOwners): void {
    if (this.followUps) {
      throw new Error('Task Monitor event tool is already bound to its follow-up owners.');
    }
    this.followUps = owners;
  }

  /** Posts the activity entries of the monitor's saved follow-ups, without waiting for them. */
  public publishFollowUpActivity(
    target: Parameters<typeof republishFollowUpActivity>[1],
    followUps: readonly TaskMonitorFollowUp[],
  ): void {
    if (followUps.length === 0) {
      return;
    }
    if (!this.followUps) {
      target.logger.error('task_monitor.follow_up.activity_post_failed', {
        taskMonitorId: target.monitorId,
        reason: 'This CLI has no follow-up owners bound.',
      });
      return;
    }

    republishFollowUpActivity(this.followUps.messagePoster, target, followUps);
  }

  public readonly execute = async (
    ctx: SubmissionToolExecuteContext,
  ): Promise<SubmissionToolPassThroughResult> => {
    const turnPayload = ctx.run?.activeTurn?.payload;
    if (turnPayload === undefined) {
      throw new Error(`${MONITOR_EVENT_TOOL_NAME}: an active Turn is required`);
    }
    // Mounted only on the Task Monitor coordinator, so the Turn carries its prepared payload.
    const turn = taskMonitorCoordinatorTurn(turnPayload as TaskMonitorPromptInput);
    const machine = this.machine;
    if (!machine) {
      return this.reject(ctx, turn, null, 'MONITOR_MACHINE_UNAVAILABLE', null);
    }

    const listed = await this.list(ctx, machine, turn);
    if (!listed) {
      return this.reject(ctx, turn, null, 'MONITOR_NOT_FOUND', null);
    }

    if (ctx.args['operation'] === 'LIST') {
      this.logger.debug('task_monitor.monitor_event.listed', {
        taskMonitorId: turn.monitorId,
        runId: ctx.runId,
        coordinatorAttemptId: turn.coordinatorAttemptId,
        revision: listed.legal.revision,
        sendable: listed.sendable,
        requestClosed: listed.requestClosed,
      });
      const content = [{ type: 'text', text: JSON.stringify(listed.legal, null, 2) }];
      if (listed.requestClosed) {
        content.push({ type: 'text', text: REQUEST_CLOSED_INSTRUCTION });
      }

      return { content };
    }

    const event = ctx.args['event'];
    if (isTaskMonitorRecordFollowUpEvent(event) || isTaskMonitorUpdateFollowUpEvent(event)) {
      return this.saveFollowUp(ctx, turn, turnPayload as TaskMonitorPromptInput, event, listed);
    }
    if (!isTaskMonitorCoordinatorDecision(event)) {
      if (event === undefined) {
        return this.reject(ctx, turn, null, 'EVENT_MISSING', listed.legal);
      }
      const { action, findings } = eventFindings(ctx.args);
      return this.reject(ctx, turn, action, 'EVENT_INVALID', listed.legal, { findings });
    }

    return this.send(ctx, machine, turn, turnPayload as TaskMonitorPromptInput, event, listed);
  };

  /** What the released Reviews left for the user; one that cannot be read rejects the decision. */
  private async readReleasedChecks(
    ctx: SubmissionToolExecuteContext,
    turn: TaskMonitorCoordinatorTurn,
    evidence: TaskMonitorCanonicalEvidence,
    action: string,
    legal: LocalTaskMonitorLegalEvents,
  ): Promise<ReturnType<typeof checksLeftByReviews>> {
    const reviews = [];
    for (const reportId of releasedReviewIds(evidence)) {
      try {
        if (!this.followUps || !ctx.run) {
          throw new Error('This CLI cannot read Reports.');
        }
        const { organizationId, projectId } = ctx.run;
        reviews.push(await this.followUps.readReview({ organizationId, projectId, reportId }));
      } catch (error) {
        const cause = error instanceof Error ? error.message : String(error);
        this.reject(ctx, turn, action, 'REVIEW_UNREADABLE', legal, {
          machineReason: `Review Report ${reportId} for Task ${evidence.selectedTask.id} could not be read (${cause})`,
        });
      }
    }

    return checksLeftByReviews(reviews);
  }

  /** Rejects an acceptance that relies on a follow-up not yet saved; the decision stays open. */
  private async requireSavedFollowUps(
    ctx: SubmissionToolExecuteContext,
    turn: TaskMonitorCoordinatorTurn,
    payload: TaskMonitorPromptInput,
    decision: LocalTaskMonitorCoordinatorDecision,
    legal: LocalTaskMonitorLegalEvents,
  ): Promise<void> {
    if (decision.action !== 'ACCEPT_TASK') {
      return;
    }
    const evidence = (payload as TaskMonitorDecisionPromptInput)._canonicalEvidence;
    const checks = evidence
      ? await this.readReleasedChecks(ctx, turn, evidence, decision.action, legal)
      : [];
    if (
      checks.length === 0 &&
      (decision.followUpIds ?? []).length === 0 &&
      (decision.coveredChecks ?? []).length === 0
    ) {
      return;
    }
    const run = ctx.run;
    if (!this.followUps || !run) {
      this.reject(ctx, turn, decision.action, 'FOLLOW_UP_NOT_VERIFIED', legal, {
        machineReason: 'This CLI cannot read the saved follow-ups.',
      });
    }

    let saved: readonly TaskMonitorFollowUpCoverage[];
    try {
      const { definition } = await this.followUps.monitors.readMonitor({
        organizationId: run.organizationId,
        projectId: run.projectId,
        monitorId: turn.monitorId,
      });
      saved = (definition.followUps ?? []).map(followUpCoverage);
    } catch (error) {
      this.reject(ctx, turn, decision.action, 'FOLLOW_UP_NOT_VERIFIED', legal, {
        machineReason: error instanceof Error ? error.message : String(error),
      });
    }

    const refusal = unsavedFollowUpRefusal(
      decision,
      saved,
      evidence ? { sourceTaskId: evidence.selectedTask.id, checks } : null,
    );
    if (refusal) {
      this.reject(ctx, turn, decision.action, 'FOLLOW_UP_MISSING', legal, {
        machineReason: refusal,
      });
    }
  }

  private async saveFollowUp(
    ctx: SubmissionToolExecuteContext,
    turn: TaskMonitorCoordinatorTurn,
    payload: TaskMonitorPromptInput,
    event: LocalTaskMonitorRecordFollowUpEvent | LocalTaskMonitorUpdateFollowUpEvent,
    listed: ListedState,
  ): Promise<SubmissionToolPassThroughResult> {
    if (!this.currentAttempt(ctx, turn) || turn.answer?.kind !== 'SUPERVISION') {
      return this.reject(ctx, turn, event.action, 'NO_PENDING_COORDINATION', listed.legal);
    }
    if (!listed.sendable.includes(event.action)) {
      return this.reject(ctx, turn, event.action, refusalCode(listed), listed.legal);
    }
    const evidence = (payload as TaskMonitorDecisionPromptInput)._canonicalEvidence;
    const run = ctx.run;
    if (!this.followUps || !evidence || !run) {
      return this.reject(ctx, turn, event.action, 'FOLLOW_UP_UNAVAILABLE', listed.legal);
    }
    const input = {
      evidence,
      organizationId: run.organizationId,
      projectId: run.projectId,
      conversationId: run.conversationId,
      logger: this.logger,
    };

    let text: string;
    let refusal: string | null = null;
    try {
      if (event.action === RECORD_FOLLOW_UP) {
        const followUpId = await recordTaskMonitorFollowUp(this.followUps, { ...input, event });
        this.logFollowUpAccepted(ctx, turn, event.action, followUpId);
        text = `The follow-up is saved as "${followUpId}". Record or update any others, then send your decision.`;
      } else {
        const outcome = await updateTaskMonitorFollowUp(this.followUps, { ...input, event });
        if (outcome.status === 'refused') {
          refusal = outcome.reason;
        } else {
          this.logFollowUpAccepted(ctx, turn, event.action, outcome.followUpId);
        }
        text = `The follow-up "${outcome.followUpId}" is updated and lists this Task. Record or update any others, then send your decision.`;
      }
    } catch (error) {
      return this.reject(ctx, turn, event.action, 'FOLLOW_UP_NOT_SAVED', listed.legal, {
        machineReason: error instanceof Error ? error.message : String(error),
      });
    }
    if (refusal !== null) {
      return this.reject(ctx, turn, event.action, 'FOLLOW_UP_NOT_UPDATABLE', listed.legal, {
        machineReason: `${refusal}. Do not record a new follow-up restating it; if it covers a check the Review left, name it in ACCEPT_TASK's coveredChecks`,
      });
    }

    return { content: [{ type: 'text', text }] };
  }

  private logFollowUpAccepted(
    ctx: SubmissionToolExecuteContext,
    turn: TaskMonitorCoordinatorTurn,
    action: string,
    followUpId: string,
  ): void {
    this.logger.info('task_monitor.monitor_event.follow_up_accepted', {
      taskMonitorId: turn.monitorId,
      runId: ctx.runId,
      coordinatorAttemptId: turn.coordinatorAttemptId,
      action,
      followUpId,
    });
  }

  private async list(
    ctx: SubmissionToolExecuteContext,
    machine: BoundMachine,
    turn: TaskMonitorCoordinatorTurn,
  ): Promise<ListedState | null> {
    const stored = await machine.store.findByInstanceId(turn.monitorId);
    if (!stored) return null;

    const attemptId = this.currentAttempt(ctx, turn);
    const caller =
      attemptId && turn.answer ? { coordinatorAttemptId: attemptId, answer: turn.answer } : null;
    const legal = legalTaskMonitorEvents(stored.snapshot, caller);
    const context = stored.snapshot.context;
    const recordedForAttempt =
      attemptId !== null &&
      (context.acceptedSupervisionAttemptId === attemptId ||
        context.acceptedPermissionAttemptId === attemptId ||
        (context.coordinatorDecision?.coordinatorAttemptId === attemptId &&
          context.coordinatorDecision.action !== null) ||
        context.pendingIntervention?.monitorRuling?.coordinatorAttemptId === attemptId);

    const requestClosed =
      caller !== null && !recordedForAttempt && !isAgentRequestOpen(context, caller.answer);
    if (requestClosed) {
      this.decisionStore.closeRequest(ctx.runId, caller.coordinatorAttemptId);
    }

    // Agent events are probed only for this turn's own request, so each one listed can be sent.
    const events: LocalTaskMonitorLegalEvents['events'] = legal.map((event) => ({
      event: event.decisionName ?? event.type,
      actor: event.actor,
      sendable: event.actor === 'agent',
    }));
    // Follow-ups accompany a supervision decision, so they are open exactly while one is.
    if (caller?.answer.kind === 'SUPERVISION' && events.some((event) => event.sendable)) {
      events.push(
        { event: RECORD_FOLLOW_UP, actor: 'agent', sendable: true },
        { event: UPDATE_FOLLOW_UP, actor: 'agent', sendable: true },
      );
    }

    return {
      legal: {
        taskMonitorId: turn.monitorId,
        revision: stored.snapshot.revision,
        state: taskMonitorStatePaths(stored.snapshot.state),
        events,
      } satisfies LocalTaskMonitorLegalEvents,
      sendable: events.filter((event) => event.sendable).map((event) => event.event),
      recordedForAttempt,
      requestClosed,
    };
  }

  private async send(
    ctx: SubmissionToolExecuteContext,
    machine: BoundMachine,
    turn: TaskMonitorCoordinatorTurn,
    payload: TaskMonitorPromptInput,
    decision: LocalTaskMonitorCoordinatorDecision,
    listed: ListedState,
  ): Promise<SubmissionToolPassThroughResult> {
    const attemptId = this.currentAttempt(ctx, turn);
    if (!attemptId || !turn.answer || turn.cause === null) {
      return this.reject(ctx, turn, decision.action, 'NO_PENDING_COORDINATION', listed.legal);
    }
    if (!decisionActionAllowedForCause(turn.cause, decision.action)) {
      return this.reject(ctx, turn, decision.action, 'WRONG_DECISION_KIND', listed.legal);
    }

    const ingressId = `task-monitor-agent-event:${attemptId}:${createHash('sha256')
      .update(JSON.stringify(decision))
      .digest('hex')}`;
    // An exact retry of an admitted call is replayed by the runtime, so only refuse new events.
    if (
      !listed.sendable.includes(decision.action) &&
      !(await this.wasAdmitted(machine, turn, ingressId))
    ) {
      return this.reject(ctx, turn, decision.action, refusalCode(listed), listed.legal);
    }

    await this.requireSavedFollowUps(ctx, turn, payload, decision, listed.legal);

    const identity = { machineType: 'TASK_MONITOR', instanceId: turn.monitorId } as const;
    const result = await machine.registry.admit(identity, ingressId, {
      source: 'AGENT_EVENT',
      identity,
      ingressId,
      taskMonitorId: turn.monitorId,
      coordinatorAttemptId: attemptId,
      answer: turn.answer,
      coordinatorRunId: ctx.runId,
      coordinatorProviderSessionId: ctx.run?.providerSessionId ?? null,
      decidedAt: new Date().toISOString(),
      decision,
    });
    if (result.status === 'rejected') {
      const current = await this.list(ctx, machine, turn);
      const legal = current?.legal ?? listed.legal;
      return this.reject(ctx, turn, decision.action, result.code, legal, {
        machineReason: result.reason,
      });
    }

    this.decisionStore.markAccepted(ctx.runId, attemptId);
    this.logger.info('task_monitor.monitor_event.accepted', {
      taskMonitorId: turn.monitorId,
      runId: ctx.runId,
      coordinatorAttemptId: attemptId,
      action: decision.action,
      status: result.status,
      revision: result.snapshot.revision,
    });

    return {
      content: [
        {
          type: 'text',
          text: `${decision.action} was accepted by the Task Monitor (revision ${result.snapshot.revision}). End your turn now.`,
        },
      ],
    };
  }

  private currentAttempt(
    ctx: SubmissionToolExecuteContext,
    turn: TaskMonitorCoordinatorTurn,
  ): string | null {
    const attemptId = turn.coordinatorAttemptId;
    return attemptId && this.decisionStore.isCurrentAttempt(ctx.runId, attemptId)
      ? attemptId
      : null;
  }

  private async wasAdmitted(
    machine: BoundMachine,
    turn: TaskMonitorCoordinatorTurn,
    ingressId: string,
  ): Promise<boolean> {
    const stored = await machine.store.findByInstanceId(turn.monitorId);
    return stored?.acceptedIngress.has(ingressId) ?? false;
  }

  private reject(
    ctx: SubmissionToolExecuteContext,
    turn: TaskMonitorCoordinatorTurn,
    action: string | null,
    code: RejectionCode,
    legal: LocalTaskMonitorLegalEvents | null,
    detail: {
      readonly machineReason?: string;
      readonly findings?: readonly SubmissionToolCorrectableFinding[];
    } = {},
  ): never {
    const reason = rejectionReason(code, action, detail.machineReason);
    this.logger.warn('task_monitor.monitor_event.rejected', {
      taskMonitorId: turn.monitorId,
      runId: ctx.runId,
      coordinatorAttemptId: turn.coordinatorAttemptId,
      cause: turn.cause,
      action,
      code,
      reason,
      // Field paths and schema messages only; the values the agent wrote are not logged.
      issues: detail.findings?.map((finding) => `${finding.field} ${finding.reason}`) ?? [],
      revision: legal?.revision ?? null,
      sendable: legal?.events.filter((event) => event.sendable).map((event) => event.event) ?? [],
    });

    const end =
      code === 'REQUEST_CLOSED'
        ? REQUEST_CLOSED_INSTRUCTION
        : `Call ${MONITOR_EVENT_TOOL_NAME} with {"operation":"LIST"} to see the current state.`;
    throw new SubmissionToolCorrectableError({
      reason,
      findings: [
        ...(detail.findings ?? []),
        {
          code,
          field: 'event',
          reason,
          correction: legal
            ? `${describeLegalSet(legal)} ${end}`
            : 'End your turn; the monitor will ask again when it can accept a decision.',
        },
      ],
    });
  }
}

const refusalCode = (listed: ListedState): RejectionCode => {
  if (listed.recordedForAttempt) {
    return 'DECISION_ALREADY_RECORDED';
  }

  return listed.requestClosed ? 'REQUEST_CLOSED' : 'EVENT_NOT_ACCEPTED_NOW';
};

const rejectionReason = (
  code: RejectionCode,
  attempted: string | null,
  machineReason: string | undefined,
): string => {
  const action = attempted ?? 'the event';
  switch (code) {
    case 'MONITOR_MACHINE_UNAVAILABLE':
      return 'The Task Monitor state machine is not available in this CLI yet.';
    case 'MONITOR_NOT_FOUND':
      return 'This Task Monitor has no committed machine state.';
    case 'EVENT_MISSING':
      return 'SEND requires one event in "event".';
    case 'EVENT_INVALID':
      return `${action} does not match its event schema.`;
    case 'FOLLOW_UP_UNAVAILABLE':
      return 'This CLI cannot save a follow-up for this turn.';
    case 'FOLLOW_UP_NOT_SAVED':
      return `The follow-up was not saved: ${machineReason ?? 'unknown cause'}`;
    case 'FOLLOW_UP_NOT_UPDATABLE':
      return `The follow-up was not updated: ${machineReason ?? 'unknown cause'}.`;
    case 'FOLLOW_UP_MISSING':
      return machineReason ?? 'ACCEPT_TASK relies on a follow-up that is not saved.';
    case 'FOLLOW_UP_NOT_VERIFIED':
      return `The saved follow-ups could not be checked: ${machineReason ?? 'unknown cause'}`;
    case 'REVIEW_UNREADABLE':
      return `${machineReason ?? 'The released Review could not be read'}, so what it left for the user is unknown. Send ACCEPT_TASK again; if it still cannot be read, choose another decision.`;
    case 'REQUEST_CLOSED':
      return 'The request this turn was opened for is no longer open.';
    case 'NO_PENDING_COORDINATION':
      return 'This turn is not waiting on a decision, or a newer attempt has replaced it.';
    case 'WRONG_DECISION_KIND':
      return `${action} does not decide what this turn is asking about.`;
    case 'DECISION_ALREADY_RECORDED':
      return 'A decision from this attempt is already recorded; only one is accepted.';
    case 'EVENT_NOT_ACCEPTED_NOW':
      return `The monitor does not accept ${action} in its current state.`;
    default:
      return `The monitor rejected ${action} (${code})${machineReason ? `: ${machineReason}` : '.'}`;
  }
};
