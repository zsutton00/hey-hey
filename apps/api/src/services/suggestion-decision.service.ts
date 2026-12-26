import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { GOAL_PM_ROUTING_DECISION_TYPE } from './goal-pm-routing-decision.service';
import { SuggestionDecision } from '@prisma/client';
import { AnyTransactionClient, PrismaService } from '../prisma/prisma.service';
import type {
  StartRunSourceCard,
  SuggestionType,
} from '@hey-hey/contracts/api/models';
import {
  AgentSessionId,
  ConversationId,
  InitiativeId,
  MessageId,
  OrganizationId,
  ProjectId,
  TaskId,
  UserId,
  WorkflowId,
} from '../types';

export type SuggestionDecisionMetadata =
  | CreateSuggestedTaskDecisionMetadata
  | CreateSuggestedDesignDocDecisionMetadata
  | ProposedInitiativeDecisionMetadata
  | VerifyFeatureDecisionMetadata
  | ProjectAssistantUpdateDecisionMetadata
  | FollowUpDiscussionDecisionMetadata
  | ReviewFindingSessionDecisionMetadata
  | UncertaintySessionDecisionMetadata
  | TestProposalRunDecisionMetadata
  | ProposalSessionDecisionMetadata;

export interface CreateSuggestedTaskDecisionMetadata {
  kind: 'CREATE_SUGGESTED_TASK';
  workflowId?: WorkflowId;
  taskId?: TaskId;
}

export interface CreateSuggestedDesignDocDecisionMetadata {
  kind: 'CREATE_SUGGESTED_DESIGN_DOC';
  workflowId?: WorkflowId;
  designDocId?: string;
}

export interface ProposedInitiativeDecisionMetadata {
  kind: 'PROPOSED_INITIATIVE';
  initiativeId: InitiativeId;
}

export interface VerifyFeatureDecisionMetadata {
  kind: 'VERIFY_FEATURE';
  agentSessionId: string;
}

export interface ProjectAssistantUpdateDecisionMetadata {
  kind: 'PROJECT_ASSISTANT_UPDATE';
  agentSessionId: string;
}

/** An item a conversation is about that a decision names, when it is not a message. */
export interface DecisionSubject {
  kind: 'task_monitor_follow_up' | 'review_finding';
  id: string;
}

/**
 * A session started about Task Monitor follow-ups. The suggestion id carries
 * the session id, so each discussion is its own row.
 */
export interface FollowUpDiscussionDecisionMetadata {
  kind: 'FOLLOW_UP_DISCUSSION';
  agentSessionId: string;
  subjects: DecisionSubject[];
}

/**
 * A session started from one finding of a saved REVIEW report, recorded on the
 * reviewed session's conversation. The suggestion id carries the session id.
 */
export interface ReviewFindingSessionDecisionMetadata {
  kind: 'REVIEW_FINDING_SESSION';
  agentSessionId: string;
  subjects: DecisionSubject[];
}

/** The session started to discuss one uncertainty card. */
export interface UncertaintySessionDecisionMetadata {
  kind: 'UNCERTAINTY_SESSION';
  agentSessionId: string;
}

/** The Test run started from an approved Test proposal. */
export interface TestProposalRunDecisionMetadata {
  kind: 'TEST_PROPOSAL_RUN';
  agentSessionId: string;
}

/** The session started about the item an approved proposal created. */
export interface ProposalSessionDecisionMetadata {
  kind: 'PROPOSAL_SESSION';
  agentSessionId: string;
}

export interface SuggestionDecisionResult {
  id: string;
  type: SuggestionType;
  accepted: boolean | null;
  decidedBy: UserId | null;
  sourceConversationId: ConversationId | null;
  sourceMessageId: MessageId | null;
  metadata: SuggestionDecisionMetadata | null;
  createdAt: Date | null;
}

export interface RecordSuggestionDecisionInput {
  organizationId: OrganizationId;
  suggestionId: string;
  type: SuggestionType;
  accepted: boolean;
  decidedBy?: UserId;
  sourceConversationId?: ConversationId | null;
  sourceMessageId?: MessageId | null;
  metadata?: SuggestionDecisionMetadata | null;
}

export interface ListSuggestionDecisionsInput {
  organizationId: OrganizationId;
  sourceConversationId?: ConversationId;
  sourceMessageId?: MessageId;
}

type ProposalStartMetadata =
  | TestProposalRunDecisionMetadata
  | ProposalSessionDecisionMetadata;

type ProposalStartKind = ProposalStartMetadata['kind'];

/** The decision type that remembers each kind of start on its proposal. */
const PROPOSAL_START_DECISION_TYPES = {
  TEST_PROPOSAL_RUN: 'test_proposal_run',
  PROPOSAL_SESSION: 'proposal_session',
} as const satisfies Record<ProposalStartKind, SuggestionType>;

/** The refusal for recording each type directly instead of by a real start. */
const RESERVED_DECISION_REFUSALS = new Map<
  string,
  { code: string; message: string }
>([
  [
    PROPOSAL_START_DECISION_TYPES.TEST_PROPOSAL_RUN,
    {
      code: 'TEST_PROPOSAL_RUN_DECISION_RESERVED',
      message: 'A Test proposal run is recorded only by starting the Test.',
    },
  ],
  [
    PROPOSAL_START_DECISION_TYPES.PROPOSAL_SESSION,
    {
      code: 'PROPOSAL_SESSION_DECISION_RESERVED',
      message: "A proposal's session is recorded only by starting it.",
    },
  ],
]);

type ProposalSourceCard = Extract<
  StartRunSourceCard,
  { kind: ProposalStartKind }
>;

/** Whether a session is started from a proposal rather than a conversation. */
export const isProposalSourceCard = (
  card: StartRunSourceCard,
): card is ProposalSourceCard => card.kind in PROPOSAL_START_DECISION_TYPES;

/**
 * What is started from a proposal waits under its session's id until the
 * machine accepts it, so nobody reading the proposal sees a start that may
 * still be refused.
 */
const pendingProposalStartId = (agentSessionId: string) =>
  `pending:${agentSessionId}`;

const pendingProposalStarts = (
  organizationId: string,
  agentSessionId: string,
) => ({
  organizationId,
  type: { in: Object.values(PROPOSAL_START_DECISION_TYPES) },
  suggestionId: pendingProposalStartId(agentSessionId),
});

type PendingProposalStartMetadata = ProposalStartMetadata & {
  proposalId: string;
};

/** Records an accepted start on its proposal once the machine has it. */
export async function publishProposalStartInTx(
  tx: AnyTransactionClient,
  organizationId: string,
  agentSessionId: string,
): Promise<void> {
  const where = pendingProposalStarts(organizationId, agentSessionId);
  const pendingStarts = await tx.suggestionDecision.findMany({ where });

  for (const pending of pendingStarts) {
    const { kind, proposalId } =
      pending.metadata as unknown as PendingProposalStartMetadata;
    const data = {
      accepted: true,
      decidedBy: pending.decidedBy,
      metadata: { kind, agentSessionId },
    };

    // One record per proposal: it links to the latest start made from it.
    await tx.suggestionDecision.upsert({
      where: {
        organizationId_type_suggestionId: {
          organizationId,
          type: pending.type,
          suggestionId: proposalId,
        },
      },
      create: {
        ...data,
        organizationId,
        type: pending.type,
        suggestionId: proposalId,
      },
      update: data,
    });
  }

  await tx.suggestionDecision.deleteMany({ where });
}

/** Drops a start that was refused or failed before it reached the proposal. */
export async function withdrawProposalStartInTx(
  tx: AnyTransactionClient,
  organizationId: string,
  agentSessionId: string,
): Promise<void> {
  await tx.suggestionDecision.deleteMany({
    where: pendingProposalStarts(organizationId, agentSessionId),
  });
}

/** The decision that records the session started from a card. */
function startedSessionDecision(
  card: StartRunSourceCard,
  agentSessionId: AgentSessionId,
): {
  type: SuggestionType;
  suggestionId: string;
  accepted: boolean;
  sourceMessageId?: MessageId;
  metadata: SuggestionDecisionMetadata | PendingProposalStartMetadata;
} {
  switch (card.kind) {
    case 'REVIEW_FINDING_SESSION':
      // A finding can have several sessions, so each is its own decision.
      return {
        type: 'review_finding_session',
        suggestionId: `review-finding-session:${agentSessionId}`,
        accepted: true,
        metadata: {
          kind: card.kind,
          agentSessionId,
          subjects: [card.subject],
        },
      };
    case 'PROJECT_ASSISTANT_UPDATE':
    case 'UNCERTAINTY_SESSION':
      return {
        type:
          card.kind === 'UNCERTAINTY_SESSION'
            ? 'uncertainty_session'
            : 'project_assistant_update',
        suggestionId: card.suggestionId,
        accepted: true,
        sourceMessageId: card.sourceMessageId as MessageId | undefined,
        metadata: { kind: card.kind, agentSessionId },
      };
    case 'TEST_PROPOSAL_RUN':
    case 'PROPOSAL_SESSION':
      // Held back until publishProposalStartInTx.
      return {
        type: PROPOSAL_START_DECISION_TYPES[card.kind],
        suggestionId: pendingProposalStartId(agentSessionId),
        accepted: false,
        metadata: {
          kind: card.kind,
          agentSessionId,
          proposalId: card.proposalId,
        },
      };
    default:
      throw new BadRequestException({
        code: 'START_RUN_SOURCE_CARD_INVALID',
        message: 'The source card kind is not supported.',
      });
  }
}

@Injectable()
export class SuggestionDecisionService {
  private readonly logger = new Logger(SuggestionDecisionService.name);

  constructor(private readonly prisma: PrismaService) {}

  async getDecision(
    organizationId: OrganizationId,
    type: SuggestionType,
    suggestionId: string,
  ): Promise<SuggestionDecisionResult> {
    const normalizedType = type.trim();
    if (normalizedType === GOAL_PM_ROUTING_DECISION_TYPE)
      throw new BadRequestException(
        'Use conversation routing decision history',
      );
    const normalizedId = suggestionId.trim();

    const decision = await this.prisma.db.suggestionDecision.findUnique({
      where: {
        organizationId_type_suggestionId: {
          organizationId,
          type: normalizedType,
          suggestionId: normalizedId,
        },
      },
    });

    return this.mapDecision(
      decision,
      normalizedType as SuggestionType,
      normalizedId,
    );
  }

  /** Whether the proposal a session is started from is in this project. */
  async isProposalInProject(
    organizationId: OrganizationId,
    projectId: ProjectId,
    proposalId: string,
  ): Promise<boolean> {
    const proposal = await this.prisma.db.proposal.findFirst({
      where: { id: proposalId, organizationId, projectId },
      select: { id: true },
    });
    return proposal !== null;
  }

  /**
   * Records the session a card started, inside the transaction that accepts
   * the start, so the two can never disagree. What is started from a proposal
   * is only published once the machine accepts it.
   */
  async recordStartedSessionInTx(
    tx: AnyTransactionClient,
    input: {
      organizationId: OrganizationId;
      decidedBy: UserId;
      agentSessionId: AgentSessionId;
      card: StartRunSourceCard;
    },
  ): Promise<void> {
    const { organizationId, decidedBy, agentSessionId, card } = input;
    const decision = startedSessionDecision(card, agentSessionId);
    const data = {
      accepted: decision.accepted,
      decidedBy,
      sourceConversationId: isProposalSourceCard(card)
        ? null
        : card.conversationId,
      sourceMessageId: decision.sourceMessageId,
      metadata: decision.metadata,
    };

    await tx.suggestionDecision.upsert({
      where: {
        organizationId_type_suggestionId: {
          organizationId,
          type: decision.type,
          suggestionId: decision.suggestionId,
        },
      },
      create: {
        ...data,
        organizationId,
        type: decision.type,
        suggestionId: decision.suggestionId,
      } as never,
      update: data as never,
    });
  }

  async recordDecision(
    input: RecordSuggestionDecisionInput,
  ): Promise<SuggestionDecisionResult> {
    const normalizedType = input.type.trim();
    if (normalizedType === GOAL_PM_ROUTING_DECISION_TYPE)
      throw new BadRequestException(
        'Use the dedicated routing decision operation',
      );
    // Only an accepted launch may name the session a proposal links to.
    const reserved = RESERVED_DECISION_REFUSALS.get(normalizedType);
    if (reserved) {
      this.logger.warn('Refused to record a reserved suggestion decision', {
        code: reserved.code,
        organizationId: input.organizationId,
        type: normalizedType,
      });
      throw new BadRequestException(reserved);
    }
    const normalizedId = input.suggestionId.trim();

    const createData = {
      organizationId: input.organizationId,
      type: normalizedType,
      suggestionId: normalizedId,
      accepted: input.accepted,
      decidedBy: input.decidedBy ?? null,
      sourceConversationId: input.sourceConversationId ?? null,
      sourceMessageId: input.sourceMessageId ?? null,
      metadata: input.metadata ?? null,
    };

    const updateData: {
      accepted: boolean;
      decidedBy: UserId | null;
      sourceConversationId?: ConversationId | null;
      sourceMessageId?: MessageId | null;
      metadata?: SuggestionDecisionMetadata | null;
    } = {
      accepted: input.accepted,
      decidedBy: input.decidedBy ?? null,
    };

    if (input.sourceConversationId !== undefined) {
      updateData.sourceConversationId = input.sourceConversationId;
    }

    if (input.sourceMessageId !== undefined) {
      updateData.sourceMessageId = input.sourceMessageId;
    }

    if (input.metadata !== undefined) {
      updateData.metadata = input.metadata;
    }

    type Args = Parameters<typeof this.prisma.db.suggestionDecision.upsert>[0];
    type CreateArgs = Args['create'];
    type UpdateArgs = Args['update'];
    const decision = await this.prisma.db.suggestionDecision.upsert({
      where: {
        organizationId_type_suggestionId: {
          organizationId: input.organizationId,
          type: normalizedType,
          suggestionId: normalizedId,
        },
      },
      create: createData as CreateArgs,
      update: updateData as UpdateArgs,
    });

    this.logger.debug('Recorded suggestion decision', {
      organizationId: input.organizationId,
      type: normalizedType,
      suggestionId: normalizedId,
      accepted: input.accepted,
    });

    return this.mapDecision(
      decision,
      normalizedType as SuggestionType,
      normalizedId,
    );
  }

  async listDecisions(
    input: ListSuggestionDecisionsInput,
  ): Promise<SuggestionDecisionResult[]> {
    const decisions = await this.prisma.db.suggestionDecision.findMany({
      where: {
        organizationId: input.organizationId,
        type: { not: GOAL_PM_ROUTING_DECISION_TYPE },
        ...(input.sourceConversationId
          ? { sourceConversationId: input.sourceConversationId }
          : {}),
        ...(input.sourceMessageId
          ? { sourceMessageId: input.sourceMessageId }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { suggestionId: 'asc' }],
    });

    return decisions.map((decision) => this.mapStoredDecision(decision));
  }

  private mapDecision(
    decision: SuggestionDecision | null,
    type: SuggestionType,
    suggestionId: string,
  ): SuggestionDecisionResult {
    if (!decision) {
      return {
        id: suggestionId,
        type,
        accepted: null,
        decidedBy: null,
        sourceConversationId: null,
        sourceMessageId: null,
        metadata: null,
        createdAt: null,
      };
    }

    return {
      id: decision.suggestionId,
      type: decision.type as SuggestionType,
      accepted: decision.accepted,
      decidedBy: decision.decidedBy as UserId | null,
      sourceConversationId:
        decision.sourceConversationId as ConversationId | null,
      sourceMessageId: decision.sourceMessageId as MessageId | null,
      metadata: decision.metadata as SuggestionDecisionMetadata | null,
      createdAt: decision.createdAt,
    };
  }

  private mapStoredDecision(
    decision: SuggestionDecision,
  ): SuggestionDecisionResult {
    return {
      id: decision.suggestionId,
      type: decision.type as SuggestionType,
      accepted: decision.accepted,
      decidedBy: decision.decidedBy as UserId | null,
      sourceConversationId:
        decision.sourceConversationId as ConversationId | null,
      sourceMessageId: decision.sourceMessageId as MessageId | null,
      metadata: decision.metadata as SuggestionDecisionMetadata | null,
      createdAt: decision.createdAt,
    };
  }
}
