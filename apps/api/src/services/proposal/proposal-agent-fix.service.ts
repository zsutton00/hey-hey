import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Proposal } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import {
  AgentSessionStatus,
  AgentSessionType,
  EntityType,
  WorkflowName,
  type ConversationStartRunRequestDto,
  type CreateAgentSessionConversationDto,
  type CreateAgentSessionDto,
  type ProposalAgentFixRequest,
  type ProposalItemMergeItem,
  type RunCreatePayloadProposalItemMerge,
  type RunCreatePayloadProposalRefiner,
  type SystemMessageData,
} from '@hey-hey/contracts/api/models';
import { PrismaService } from 'src/prisma/prisma.service';
import type { OrganizationId, ProjectId, UserId } from 'src/types';
import { AgentSessionService } from '../agent-session.service';
import { MessageService } from '../message.service';
import { ProposalService } from './proposal.service';

export const AGENT_FIX_HANDLER_PROMPT_TYPE = 'proposal_refiner';
export const ITEM_MERGE_HANDLER_PROMPT_TYPE = 'proposal_item_merge';

const itemMergeUserMessage = (item: ProposalItemMergeItem) =>
  `Merge the current version and the proposal for “${item.label}” into one value and return it with submit_item_merge. Keep what each version adds unless they truly conflict; ask me about a real conflict before returning. Never change the proposal yourself.`;

const AGENT_FIX_USER_MESSAGE =
  'This proposal is out of date. Prepare a reconciled result that keeps the intervening changes to current content and carries the proposal’s intent forward. Ask me about any real conflict before submitting, and never apply anything yourself.';

/**
 * Records Agent fix requests for out-of-date proposals (Agentic Processes:
 * prepare, then the app starts). Recording never dispatches a run; the start
 * gate only admits a start carrying exactly the recorded input.
 *
 * The run input is derived from the proposal row, so it stays the record a
 * start is checked against: if the proposal changes between recording and
 * start, the start is rejected and a retry re-records against the same session.
 */
@Injectable()
export class ProposalAgentFixService {
  private readonly logger = new Logger(ProposalAgentFixService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly proposals: ProposalService,
    private readonly sessions: AgentSessionService,
    private readonly messages: MessageService,
  ) {}

  /**
   * Records an agent request. Without an item it is a full reconciliation; with one, a
   * single-item merge whose item is recorded as the conversation's opening message, so the
   * start gate can check the run against it.
   */
  async record(
    organizationId: OrganizationId,
    projectId: ProjectId,
    userId: UserId,
    proposalId: string,
    item?: ProposalItemMergeItem,
  ): Promise<ProposalAgentFixRequest> {
    const found = await this.prisma.db.proposal.findFirst({
      where: { id: proposalId, organizationId, projectId },
    });
    if (!found) throw new NotFoundException('Proposal not found');
    const proposal = await this.proposals.currentReconciliationProposal(found);
    const state = await this.proposals.reconciliationState(
      proposalId,
      organizationId,
      projectId,
    );
    if (
      state.status !== 'RECONCILIATION_REQUIRED' &&
      state.status !== 'AGENT_FIX_REQUIRED'
    ) {
      throw new ConflictException('This proposal does not need reconciliation');
    }
    const unstarted = await this.prisma.db.agentSession.findMany({
      where: {
        organizationId,
        projectId,
        userId,
        type: AgentSessionType.ProposalRefining,
        entityType: EntityType.Proposal,
        entityId: proposalId,
        status: AgentSessionStatus.NotStarted,
        conversationId: { not: null },
        agentOperations: { none: {} },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, conversationId: true, createdAt: true },
    });
    // A retry reuses an unstarted session only for the same request: the same item, or no item.
    let reusable: (typeof unstarted)[number] | undefined;
    for (const candidate of unstarted) {
      const recorded = await this.recordedItem(candidate.conversationId!);
      if (item ? isDeepStrictEqual(recorded, item) : recorded === null) {
        reusable = candidate;
        break;
      }
    }
    const prepared = reusable
      ? {
          agentSessionId: reusable.id,
          conversationId: reusable.conversationId!,
          createdAt: reusable.createdAt,
        }
      : await this.prepareSession(
          organizationId,
          projectId,
          userId,
          { ...proposal, id: proposalId },
          item,
        );
    const target = { ...proposal, id: proposalId };
    return {
      proposalId,
      organizationId,
      projectId,
      agentSessionId: prepared.agentSessionId,
      conversationId: prepared.conversationId,
      payload: item
        ? this.itemPayloadFor(target, item)
        : this.payloadFor(target),
      createdAt: prepared.createdAt.toISOString(),
    };
  }

  /**
   * Returns false when the start does not touch an Agent fix session; throws
   * when it does and differs from the recorded request.
   */
  async assertStartRun(input: {
    organizationId: OrganizationId;
    projectId: ProjectId;
    userId: UserId;
    conversationId: string;
    requestDto: ConversationStartRunRequestDto;
  }): Promise<boolean> {
    const { requestDto } = input;
    const session = await this.prisma.db.agentSession.findUnique({
      where: { id: requestDto.agentSessionId },
      select: {
        type: true,
        userId: true,
        organizationId: true,
        projectId: true,
        entityType: true,
        entityId: true,
        conversationId: true,
      },
    });
    if (
      session?.type !== AgentSessionType.ProposalRefining ||
      session.entityType !== EntityType.Proposal ||
      !session.entityId
    ) {
      return false;
    }
    const found = await this.prisma.db.proposal.findFirst({
      where: {
        id: session.entityId,
        organizationId: input.organizationId,
        projectId: input.projectId,
      },
    });
    const proposal = found
      ? await this.proposals.currentReconciliationProposal(found)
      : null;
    const recordedItem = session.conversationId
      ? await this.recordedItem(session.conversationId)
      : null;
    const expectedHandler = recordedItem
      ? ITEM_MERGE_HANDLER_PROMPT_TYPE
      : AGENT_FIX_HANDLER_PROMPT_TYPE;
    const target = proposal ? { ...proposal, id: session.entityId } : null;
    const expectedPayload = !target
      ? null
      : recordedItem
        ? this.itemPayloadFor(target, recordedItem)
        : this.payloadFor(target);
    const mismatches = [
      ['proposal', !!proposal],
      ['user', session.userId === input.userId],
      ['organization', session.organizationId === input.organizationId],
      ['project', session.projectId === input.projectId],
      ['conversation', session.conversationId === input.conversationId],
      ['handler', requestDto.handlerPromptType === expectedHandler],
      ['triggersAgent', requestDto.triggersAgent !== false],
      [
        'repository scope',
        requestDto.serviceIds === undefined &&
          requestDto.launchServiceId === undefined &&
          requestDto.worktree === undefined,
      ],
      [
        'payload',
        !!expectedPayload &&
          isDeepStrictEqual(requestDto.payload, expectedPayload),
      ],
      [
        'context',
        requestDto.contextMetadata.agentSessionId ===
          requestDto.agentSessionId &&
          requestDto.contextMetadata.projectId === input.projectId &&
          requestDto.contextMetadata.organizationId === input.organizationId,
      ],
    ]
      .filter(([, matches]) => !matches)
      .map(([field]) => field);
    if (mismatches.length > 0) {
      this.logger.warn('Rejected Agent fix start-run: differs from record', {
        agentSessionId: requestDto.agentSessionId,
        expectedHandler,
        requestedHandler: requestDto.handlerPromptType,
        mismatches,
      });
      throw new ConflictException(
        `Start-run does not match the recorded Agent fix request: ${mismatches.join(', ')}`,
      );
    }
    return true;
  }

  private payloadFor(proposal: Proposal): RunCreatePayloadProposalRefiner {
    return {
      promptType: AGENT_FIX_HANDLER_PROMPT_TYPE,
      entity: { entityType: 'PROPOSAL', entityId: proposal.id },
      payloadVersion: 1,
      userMessage: AGENT_FIX_USER_MESSAGE,
      proposal: {
        id: proposal.id,
        action: proposal.action,
        status: proposal.status,
        targetEntityId: proposal.targetEntityId,
        targetEntityType: proposal.targetEntityType,
        title: proposal.title ?? null,
        updates: (proposal.updates ?? {}) as Record<string, unknown>,
      },
    };
  }

  private itemPayloadFor(
    proposal: Proposal,
    item: ProposalItemMergeItem,
  ): RunCreatePayloadProposalItemMerge {
    const { promptType: _refiner, ...refiner } = this.payloadFor(proposal);
    return {
      ...refiner,
      promptType: ITEM_MERGE_HANDLER_PROMPT_TYPE,
      payloadVersion: 1,
      item,
      userMessage: itemMergeUserMessage(item),
    };
  }

  /** The item a single-item merge conversation was opened for, or null for a full reconciliation. */
  private async recordedItem(
    conversationId: string,
  ): Promise<ProposalItemMergeItem | null> {
    const opening = await this.prisma.db.message.findFirst({
      where: { conversationId, type: 'SYSTEM' },
      orderBy: { createdAt: 'asc' },
      select: { data: true },
    });
    const data = opening?.data as SystemMessageData | null | undefined;
    return data?.proposalItemMergeRequest ?? null;
  }

  private async prepareSession(
    organizationId: OrganizationId,
    projectId: ProjectId,
    userId: UserId,
    proposal: Proposal,
    item?: ProposalItemMergeItem,
  ): Promise<{
    agentSessionId: string;
    conversationId: string;
    createdAt: Date;
  }> {
    const preparedAt = new Date();
    const session = await this.sessions.create(
      organizationId,
      projectId,
      userId,
      {
        projectId,
        sessionDate: preparedAt.toISOString(),
        title: item
          ? `Ask agent: ${item.label.slice(0, 60)} in ${(proposal.title ?? 'proposal').slice(0, 60)}`
          : `Agent fix: ${(proposal.title ?? 'proposal').slice(0, 120)}`,
        type: AgentSessionType.ProposalRefining,
        entityType: EntityType.Proposal,
        entityId: proposal.id,
      } satisfies CreateAgentSessionDto,
    );
    const { conversation } = await this.sessions.createConversationForSession(
      organizationId,
      projectId,
      session.id,
      {
        workflowType: WorkflowName.AgentProposalRefining,
        title: item ? 'Ask agent' : 'Agent fix',
      } satisfies CreateAgentSessionConversationDto,
    );
    if (item) {
      await this.messages.addMessage(
        {
          conversationId: conversation.id,
          projectId,
          type: 'SYSTEM',
          data: {
            type: 'AGENT',
            response: `Asked an agent to merge ${item.label}. The merge returns to the editor and is saved only with Update proposal.`,
            proposalItemMergeRequest: item,
          } satisfies SystemMessageData,
        },
        organizationId,
        'proposal-item-merge-request',
      );
    }
    return {
      agentSessionId: session.id,
      conversationId: conversation.id,
      createdAt: preparedAt,
    };
  }
}
