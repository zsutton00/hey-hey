import { HttpException, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  TaskMonitorFollowUpState,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorFollowUp,
} from '@hey-hey/contracts/api/models';
import { extractHttpExceptionCode } from '../../common/filters/exception-error-code';
import type { PrismaService } from '../../prisma/prisma.service';
import type { OrganizationId, TaskId } from '../../types';
import {
  TASK_MONITOR_EXECUTION_DEFINITION_SECTION_KEY,
  TASK_MONITOR_TYPE_KEY,
  validateTaskMonitorExecutionDefinitionContent,
} from './task-monitor-execution-definition.validator';
import type { TaskService } from './task.service';
import { workItemSectionContentRevision } from './work-item-section-revision';

/** What the Bug or Task proposal made from a follow-up has come to. */
type ProposalOutcome =
  | { kind: 'PENDING' }
  | { kind: 'REJECTED' }
  | {
      kind: 'APPROVED';
      createdItemId: string;
      approvedBy: string;
      approvedAt: string;
    };

/**
 * Reads what a proposal has come to. It counts as approved only once its
 * item exists: a queued change set is still pending until it is published.
 * A proposal that is missing, not a create, or undecided is pending.
 */
async function readProposalOutcome(
  tx: Prisma.TransactionClient,
  organizationId: string,
  proposalId: string,
): Promise<ProposalOutcome> {
  const proposal = await tx.proposal.findFirst({
    where: { id: proposalId, organizationId, action: 'CREATE' },
    select: {
      status: true,
      targetEntityId: true,
      workItemChangeSetMaterialization: {
        select: { status: true, rootWorkItemId: true },
      },
    },
  });
  if (proposal?.status === 'REJECTED') {
    return { kind: 'REJECTED' };
  }
  if (proposal?.status !== 'APPROVED') {
    return { kind: 'PENDING' };
  }

  const materialization = proposal.workItemChangeSetMaterialization;
  if (materialization !== null && materialization.status !== 'PUBLISHED') {
    return { kind: 'PENDING' };
  }
  const approval = await tx.proposalApprovalRecord.findFirst({
    where: { proposalId, type: 'APPROVAL' },
    orderBy: { createdAt: 'desc' },
    select: { userId: true, createdAt: true },
  });
  if (approval === null) {
    throw new Error(`approved proposal ${proposalId} has no approval record`);
  }

  return {
    kind: 'APPROVED',
    createdItemId: materialization?.rootWorkItemId ?? proposal.targetEntityId,
    approvedBy: approval.userId,
    approvedAt: approval.createdAt.toISOString(),
  };
}

function settledFollowUp(
  followUp: TaskMonitorFollowUp,
  outcome: Exclude<ProposalOutcome, { kind: 'PENDING' }>,
): TaskMonitorFollowUp {
  if (outcome.kind === 'REJECTED') {
    const { proposalId: _released, ...open } = followUp;
    return open;
  }

  return {
    ...followUp,
    state: TaskMonitorFollowUpState.Converted,
    convertedItemId: outcome.createdItemId,
    resolvedAt: outcome.approvedAt,
    resolvedBy: outcome.approvedBy,
  };
}

/**
 * Settles the OPEN follow-ups in `next` that point at a decided proposal,
 * reading each proposal once. With `onlyProposalId`, only follow-ups pointing
 * at that proposal are considered; otherwise only those whose pointer is new
 * relative to `stored`. The caller must hold the monitor row, so that this
 * read and the write that follows see the same record.
 */
export async function settleProposedTaskMonitorFollowUps(params: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  stored: readonly TaskMonitorFollowUp[];
  next: readonly TaskMonitorFollowUp[];
  onlyProposalId?: string;
}): Promise<{ followUps: TaskMonitorFollowUp[]; settledIds: string[] }> {
  const storedProposalById = new Map(
    params.stored.map((followUp) => [followUp.id, followUp.proposalId]),
  );
  const pointedProposal = (followUp: TaskMonitorFollowUp): string | null => {
    const { proposalId } = followUp;
    if (
      followUp.state !== TaskMonitorFollowUpState.Open ||
      proposalId === undefined
    ) {
      return null;
    }
    const considered =
      params.onlyProposalId === undefined
        ? storedProposalById.get(followUp.id) !== proposalId
        : proposalId === params.onlyProposalId;
    return considered ? proposalId : null;
  };

  const outcomes = new Map<string, ProposalOutcome>();
  for (const followUp of params.next) {
    const proposalId = pointedProposal(followUp);
    if (proposalId !== null && !outcomes.has(proposalId)) {
      outcomes.set(
        proposalId,
        await readProposalOutcome(params.tx, params.organizationId, proposalId),
      );
    }
  }

  const settledIds: string[] = [];
  const followUps = params.next.map((followUp) => {
    const proposalId = pointedProposal(followUp);
    const outcome = proposalId === null ? undefined : outcomes.get(proposalId);
    if (outcome === undefined || outcome.kind === 'PENDING') {
      return followUp;
    }
    settledIds.push(followUp.id);
    return settledFollowUp(followUp, outcome);
  });

  return { followUps, settledIds };
}

/** The decided proposal, as read from its row. */
export interface DecidedFollowUpProposal {
  id: string;
  organizationId: string;
  projectId: string;
  action: string;
  influences: Prisma.JsonValue;
}

/** A failure to record an outcome, naming the follow-ups left pointing at the proposal. */
class FollowUpOutcomeError extends Error {
  constructor(
    readonly followUpIds: readonly string[],
    readonly reason: unknown,
  ) {
    super(reason instanceof Error ? reason.message : String(reason));
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof HttpException
    ? extractHttpExceptionCode(error)
    : undefined;
}

interface TaskInfluence {
  entityType: 'TASK';
  entityId: string;
}

function isTaskInfluence(value: unknown): value is TaskInfluence {
  return (
    typeof value === 'object' &&
    value !== null &&
    'entityType' in value &&
    value.entityType === 'TASK' &&
    'entityId' in value &&
    typeof value.entityId === 'string'
  );
}

/**
 * Records what Task Monitor follow-ups became once the Bug or Task proposal
 * made from them is decided. The proposal names its monitor among its TASK
 * influences; each OPEN follow-up on that monitor whose `proposalId` is the
 * proposal becomes CONVERTED on approval and plain OPEN on rejection. A save
 * that points a follow-up at an already decided proposal is settled by that
 * save (see TaskService), and both hold the monitor row while they read and
 * write, so neither misses the other.
 *
 * Runs after the decision has committed and never throws: a failure is logged
 * with the proposal, monitor and follow-up ids and leaves the follow-ups
 * pointing at the proposal. Writes go through the same section save every
 * other writer uses, so the saved-follow-up rules apply. Only follow-ups
 * change; Task status, cursor and monitor progress are untouched.
 */
export class TaskMonitorFollowUpOutcomes {
  private readonly logger = new Logger(TaskMonitorFollowUpOutcomes.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly taskService: TaskService,
  ) {}

  async settleAfterDecision(proposal: DecidedFollowUpProposal): Promise<void> {
    if (proposal.action !== 'CREATE') {
      return;
    }
    const monitorIds = Array.isArray(proposal.influences)
      ? proposal.influences.flatMap((influence) =>
          isTaskInfluence(influence) ? [influence.entityId] : [],
        )
      : [];
    if (monitorIds.length === 0) {
      return;
    }

    let monitors: Array<{ id: string }>;
    try {
      monitors = await this.prisma.db.task.findMany({
        where: {
          id: { in: monitorIds },
          organizationId: proposal.organizationId,
          projectId: proposal.projectId,
          type: TASK_MONITOR_TYPE_KEY,
          archivedAt: null,
        },
        select: { id: true },
      });
    } catch (error) {
      this.logger.error(
        `Could not find the Task Monitors proposal ${proposal.id} was made from; their follow-ups still point at the proposal`,
        {
          proposalId: proposal.id,
          organizationId: proposal.organizationId,
          projectId: proposal.projectId,
          monitorIds,
          cause: error instanceof Error ? error.message : String(error),
        },
      );
      return;
    }

    for (const monitor of monitors) {
      try {
        await this.settleMonitor(proposal, monitor.id);
      } catch (error) {
        const failure =
          error instanceof FollowUpOutcomeError ? error : undefined;
        this.logger.error(
          `Could not record the decision on proposal ${proposal.id} for Task Monitor ${monitor.id}; its follow-ups still point at the proposal`,
          {
            proposalId: proposal.id,
            organizationId: proposal.organizationId,
            projectId: proposal.projectId,
            monitorId: monitor.id,
            followUpIds: failure?.followUpIds ?? [],
            code: errorCode(failure?.reason ?? error),
            cause: error instanceof Error ? error.message : String(error),
          },
        );
      }
    }
  }

  private async settleMonitor(
    proposal: DecidedFollowUpProposal,
    monitorId: string,
  ): Promise<void> {
    let linkedIds: string[] = [];

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${monitorId} AND organization_id = ${proposal.organizationId} FOR UPDATE`;
        const section = await tx.taskSection.findFirst({
          where: {
            taskId: monitorId,
            key: TASK_MONITOR_EXECUTION_DEFINITION_SECTION_KEY,
          },
          select: { materializedMarkdown: true },
        });
        const storedContent = section?.materializedMarkdown;
        if (!storedContent) {
          return;
        }
        const parsed =
          validateTaskMonitorExecutionDefinitionContent(storedContent);
        if (!parsed.success) {
          throw new Error(
            `stored execution definition is invalid: ${parsed.message}`,
          );
        }

        const stored = parsed.value.followUps ?? [];
        linkedIds = stored
          .filter(
            (followUp) =>
              followUp.state === TaskMonitorFollowUpState.Open &&
              followUp.proposalId === proposal.id,
          )
          .map(({ id }) => id);
        const settled = await settleProposedTaskMonitorFollowUps({
          tx,
          organizationId: proposal.organizationId,
          stored,
          next: stored,
          onlyProposalId: proposal.id,
        });
        if (settled.settledIds.length === 0) {
          return;
        }

        const next: TaskMonitorExecutionDefinition = {
          ...parsed.value,
          followUps: settled.followUps,
        };
        await this.taskService.applySectionUpdatesInTransaction(
          tx,
          proposal.organizationId as OrganizationId,
          monitorId as TaskId,
          [
            {
              key: TASK_MONITOR_EXECUTION_DEFINITION_SECTION_KEY,
              content: JSON.stringify(next),
              expectedContentRevision:
                workItemSectionContentRevision(storedContent),
            },
          ],
          {
            changeReason:
              'Record the decision on the proposal made from these follow-ups.',
          },
        );
        this.logger.log('Recorded the decision on a follow-up proposal', {
          proposalId: proposal.id,
          monitorId,
          followUpIds: settled.settledIds,
        });
      });
    } catch (error) {
      throw new FollowUpOutcomeError(linkedIds, error);
    }
  }
}
