/**
 * `monitor_event`: the monitor agent's one tool for acting on its Task Monitor state machine.
 *
 * LIST shows the events the machine accepts in its committed state, each with who may send it.
 * SEND admits one agent decision through the same machine runtime that admits the user's
 * commands; the decision then reaches the supervision effect waiting for it. A decision the
 * machine does not accept now is a correctable rejection carrying the current legal set.
 *
 * The machine registry and store are bound late by the local server, which owns them.
 */

import { createHash } from 'node:crypto';
import Ajv, { type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import {
  taskMonitorCoordinatorDecisionJsonSchema,
  taskMonitorEventToolInputJsonSchema,
} from '@hey-hey/contracts/agent-bridge/custom/task-monitor-contract.schema';
import type {
  LocalTaskMonitorCoordinatorDecision,
  LocalTaskMonitorLegalEvents,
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
import { decisionActionAllowedForCause } from './task-monitor-permission-decision';
import {
  taskMonitorCoordinatorTurn,
  type TaskMonitorCoordinatorTurn,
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
  | 'identity_mismatch'
  | 'ingress_identity_mismatch'
  | 'input_rejected'
  | 'unknown_machine_type'
  | 'unsupported_initial_event'
  | 'transition_rejected';

const ajv = new Ajv({ allErrors: true, strict: false, coerceTypes: false, useDefaults: false });
addFormats(ajv);
const validateDecision: ValidateFunction<LocalTaskMonitorCoordinatorDecision> = ajv.compile(
  taskMonitorCoordinatorDecisionJsonSchema,
);

/** The agent's event is model output: validated once against the generated decision schema. */
const isTaskMonitorCoordinatorDecision = (
  value: unknown,
): value is LocalTaskMonitorCoordinatorDecision => validateDecision(value);

/** SEND's input with `event` narrowed to one schema, so a rejection reports only that shape. */
const sendSchemaFor = (event: SubmissionToolInputSchema): SubmissionToolInputSchema => ({
  ...taskMonitorEventToolInputJsonSchema,
  required: ['operation', 'event'],
  properties: { ...taskMonitorEventToolInputJsonSchema.properties, event },
});

const decisionBranches = new Map<unknown, SubmissionToolInputSchema>(
  taskMonitorCoordinatorDecisionJsonSchema.oneOf.map((branch) => [
    branch.properties.action.enum[0],
    sendSchemaFor(branch),
  ]),
);

/** For an event naming no known decision, only the action is wrong. */
const unknownActionSchema = sendSchemaFor({
  type: 'object',
  required: ['action'],
  properties: { action: { type: 'string', enum: [...decisionBranches.keys()] } },
});

/** Why a SEND's event is not a decision: the problems with the one action it names. */
const decisionFindings = (
  args: Record<string, unknown>,
): { action: string | null; findings: readonly SubmissionToolCorrectableFinding[] } => {
  const named = (args['event'] as { action?: unknown } | undefined)?.action;
  const branch = decisionBranches.get(named);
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
    'Act on this Task Monitor. LIST shows the events the monitor accepts now and who may send each. SEND submits one decision as an event; only events marked sendable are accepted. A rejected event returns the reason and the current legal set so you can correct it. End your turn after one accepted event.';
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

  public constructor(
    private readonly decisionStore: TaskMonitorDecisionStore,
    private readonly logger: ServerLogger = NOOP_LOGGER,
  ) {}

  public bindMachine(registry: TaskMonitorMachineRegistry, store: TaskMonitorStateStore): void {
    if (this.machine) throw new Error('Task Monitor event tool is already bound to its machine.');
    this.machine = { registry, store };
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

    const decision = ctx.args['event'];
    if (!isTaskMonitorCoordinatorDecision(decision)) {
      if (decision === undefined) {
        return this.reject(ctx, turn, null, 'EVENT_MISSING', listed.legal);
      }
      const { action, findings } = decisionFindings(ctx.args);
      return this.reject(ctx, turn, action, 'EVENT_INVALID', listed.legal, { findings });
    }

    return this.send(ctx, machine, turn, decision, listed);
  };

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
      ((context.coordinatorDecision?.coordinatorAttemptId === attemptId &&
        context.coordinatorDecision.action !== null) ||
        context.pendingIntervention?.monitorRuling?.coordinatorAttemptId === attemptId);

    const requestClosed =
      caller !== null && !recordedForAttempt && !isAgentRequestOpen(context, caller.answer);
    if (requestClosed) {
      this.decisionStore.closeRequest(ctx.runId, caller.coordinatorAttemptId);
    }

    // Agent events are probed only for this turn's own request, so each one listed can be sent.
    const events = legal.map((event) => ({
      event: event.decisionName ?? event.type,
      actor: event.actor,
      sendable: event.actor === 'agent',
    }));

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

    const identity = { machineType: 'TASK_MONITOR', instanceId: turn.monitorId } as const;
    const result = await machine.registry.admit(identity, ingressId, {
      source: 'AGENT_EVENT',
      identity,
      ingressId,
      taskMonitorId: turn.monitorId,
      coordinatorAttemptId: attemptId,
      answer: turn.answer,
      decision,
    });
    if (result.status === 'rejected') {
      const current = await this.list(ctx, machine, turn);
      const legal = current?.legal ?? listed.legal;
      return this.reject(ctx, turn, decision.action, result.code, legal, {
        machineReason: result.reason,
      });
    }

    this.decisionStore.publish(ctx.runId, { status: 'DECISION', decision }, attemptId);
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
      return 'SEND requires one decision in "event".';
    case 'EVENT_INVALID':
      return `${action} does not match its decision schema.`;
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
