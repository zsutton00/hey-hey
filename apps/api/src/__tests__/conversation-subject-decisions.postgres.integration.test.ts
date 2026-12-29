import { randomUUID } from 'node:crypto';
import { InitiationType } from '@prisma/client';
import type { DomainEventPublisher } from '../core/events/domain-event-publisher';
import { PrismaService } from '../prisma/prisma.service';
import { ConversationService } from '../services/conversation.service';
import {
  publishProposalStartInTx,
  SuggestionDecisionService,
  withdrawProposalStartInTx,
} from '../services/suggestion-decision.service';
import type {
  AgentSessionId,
  ConversationId,
  MessageId,
  OrganizationId,
  ProjectId,
  ProposalId,
  UserId,
} from '../types';
import { ConversationValidation } from '../validation/conversation.validation';
import {
  InMemoryPostgres,
  startInMemoryPostgres,
} from './helpers/in-memory-postgres';

// Decisions about a subject that is not a message (a Task Monitor follow-up),
// recorded and loaded back through the real conversation read against
// migrated PostgreSQL, alongside an existing message-keyed decision.
jest.setTimeout(180_000);

describe('Conversation decisions about a subject', () => {
  const previousDatabase = process.env.PROJECT_DATABASE_URL;
  let database: InMemoryPostgres;
  let prisma: PrismaService;
  let decisions: SuggestionDecisionService;
  let conversations: ConversationService;

  let organizationId: OrganizationId;
  let userId: UserId;
  let conversationId: ConversationId;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    decisions = new SuggestionDecisionService(prisma);
    conversations = new ConversationService(
      prisma,
      new ConversationValidation(),
      {
        publishInTransaction: jest.fn(),
      } as unknown as DomainEventPublisher,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await database?.close();
    process.env.PROJECT_DATABASE_URL = previousDatabase;
  });

  beforeEach(async () => {
    organizationId = randomUUID() as OrganizationId;
    userId = randomUUID() as UserId;
    await prisma.db.organization.create({
      data: { id: organizationId, name: 'Org', slug: `s-${organizationId}` },
    });
    await prisma.db.user.create({
      data: {
        id: userId,
        email: `${userId}@example.test`,
        name: 'Person',
        passwordHash: 'unused',
        memberships: { create: { organizationId, role: 'MEMBER' } },
      },
    });
    conversationId = await createConversation();
  });

  async function createConversation(): Promise<ConversationId> {
    const projectId = randomUUID();
    await prisma.db.project.create({
      data: { id: projectId, organizationId, name: 'Project' },
    });
    const conversation = await prisma.db.conversation.create({
      data: {
        organizationId,
        projectId,
        initiatedBy: InitiationType.USER,
        workflowName: 'agent-session',
      },
    });
    return conversation.id as ConversationId;
  }

  const discuss = (agentSessionId: string, followUpIds: string[]) =>
    decisions.recordDecision({
      organizationId,
      type: 'follow_up_discussion',
      suggestionId: `follow-up-discussion:${agentSessionId}`,
      accepted: true,
      decidedBy: userId,
      sourceConversationId: conversationId,
      metadata: {
        kind: 'FOLLOW_UP_DISCUSSION',
        agentSessionId,
        subjects: followUpIds.map((id) => ({
          kind: 'task_monitor_follow_up',
          id,
        })),
      },
    });

  const load = () =>
    conversations.getConversation(conversationId, organizationId, {
      includeSuggestionDecisions: true,
    });

  it('keeps every discussion about a follow-up and loads them with the conversation, next to message decisions', async () => {
    const verifySession = randomUUID();
    const messageId = randomUUID() as MessageId;
    await decisions.recordDecision({
      organizationId,
      type: 'verify_feature',
      suggestionId: `${messageId}:verify`,
      accepted: true,
      decidedBy: userId,
      sourceConversationId: conversationId,
      sourceMessageId: messageId,
      metadata: { kind: 'VERIFY_FEATURE', agentSessionId: verifySession },
    });

    const first = randomUUID();
    const second = randomUUID();
    await discuss(first, ['follow-up-a', 'follow-up-b']);
    await discuss(second, ['follow-up-a']);
    // Recording the same discussion again returns the same row.
    const repeated = await discuss(second, ['follow-up-a']);
    expect(repeated.id).toBe(`follow-up-discussion:${second}`);

    const loaded = await load();
    const stored = loaded?.suggestionDecisions ?? [];

    expect(stored).toHaveLength(3);
    const discussions = stored.filter(
      ({ type }) => type === 'follow_up_discussion',
    );
    expect(
      discussions.map(({ metadata }) =>
        metadata?.kind === 'FOLLOW_UP_DISCUSSION'
          ? metadata.agentSessionId
          : null,
      ),
    ).toEqual(expect.arrayContaining([first, second]));
    expect(discussions.every(({ sourceMessageId }) => !sourceMessageId)).toBe(
      true,
    );
    expect(
      discussions.find(({ id }) => id === `follow-up-discussion:${first}`)
        ?.metadata,
    ).toEqual({
      kind: 'FOLLOW_UP_DISCUSSION',
      agentSessionId: first,
      subjects: [
        { kind: 'task_monitor_follow_up', id: 'follow-up-a' },
        { kind: 'task_monitor_follow_up', id: 'follow-up-b' },
      ],
    });

    const verify = stored.find(({ type }) => type === 'verify_feature');
    expect(verify).toMatchObject({
      sourceMessageId: messageId,
      metadata: { kind: 'VERIFY_FEATURE', agentSessionId: verifySession },
    });
  });

  it('loads a conversation with no decisions as an empty list', async () => {
    const loaded = await load();

    expect(loaded?.suggestionDecisions).toEqual([]);
  });

  describe.each([
    {
      kind: 'TEST_PROPOSAL_RUN',
      type: 'test_proposal_run',
      refusal: 'TEST_PROPOSAL_RUN_DECISION_RESERVED',
    },
    {
      kind: 'PROPOSAL_SESSION',
      type: 'proposal_session',
      refusal: 'PROPOSAL_SESSION_DECISION_RESERVED',
    },
  ] as const)('what is started from a proposal ($kind)', (started) => {
    let projectId: ProjectId;

    beforeEach(async () => {
      const conversation = await prisma.db.conversation.findUniqueOrThrow({
        where: { id: conversationId },
      });
      projectId = conversation.projectId as ProjectId;
    });

    const start = (proposalId: string, agentSessionId: string) =>
      prisma.db.$transaction((tx) =>
        decisions.recordStartedSessionInTx(tx, {
          organizationId,
          decidedBy: userId,
          agentSessionId: agentSessionId as AgentSessionId,
          card: {
            kind: started.kind,
            proposalId: proposalId as ProposalId,
          },
        }),
      );

    const accept = (agentSessionId: string) =>
      prisma.db.$transaction((tx) =>
        publishProposalStartInTx(tx, organizationId, agentSessionId),
      );

    const failStart = (agentSessionId: string) =>
      prisma.db.$transaction((tx) =>
        withdrawProposalStartInTx(tx, organizationId, agentSessionId),
      );

    const startedSession = async (proposalId: string) => {
      const { metadata } = await decisions.getDecision(
        organizationId,
        started.type,
        proposalId,
      );
      return metadata?.kind === started.kind ? metadata.agentSessionId : null;
    };

    it('is read by the proposal once accepted, and a later failed start keeps it', async () => {
      const [first, second] = [randomUUID(), randomUUID()];
      const [firstRun, secondRun] = [randomUUID(), randomUUID()];

      await start(first, firstRun);
      await start(second, secondRun);
      expect(await startedSession(first)).toBeNull();

      await accept(firstRun);
      await failStart(secondRun);
      expect(await startedSession(first)).toBe(firstRun);
      expect(await startedSession(second)).toBeNull();

      // Another session is started from the same proposal and refused.
      const refusedRun = randomUUID();
      await start(first, refusedRun);
      await failStart(refusedRun);
      expect(await startedSession(first)).toBe(firstRun);

      // The launched session is started again and that start is refused.
      await start(first, firstRun);
      await failStart(firstRun);
      expect(await startedSession(first)).toBe(firstRun);

      // A later accepted start replaces the link.
      const latestRun = randomUUID();
      await start(first, latestRun);
      await accept(latestRun);
      expect(await startedSession(first)).toBe(latestRun);
    });

    it('cannot be created or overwritten by recording a decision directly', async () => {
      const [launched, unstarted] = [randomUUID(), randomUUID()];
      const launchedRun = randomUUID();
      const record = (proposalId: string) =>
        decisions.recordDecision({
          organizationId,
          type: started.type,
          suggestionId: proposalId,
          accepted: true,
          decidedBy: userId,
          metadata: {
            kind: started.kind,
            agentSessionId: randomUUID(),
          },
        });
      await start(launched, launchedRun);
      await accept(launchedRun);

      const refusal = {
        response: { code: started.refusal },
      };
      await expect(record(launched)).rejects.toMatchObject(refusal);
      await expect(record(unstarted)).rejects.toMatchObject(refusal);

      expect(await startedSession(launched)).toBe(launchedRun);
      expect(await startedSession(unstarted)).toBeNull();
    });

    it('accepts only a proposal of the same project', async () => {
      const { id } = await prisma.db.proposal.create({
        data: {
          organizationId,
          projectId,
          action: 'CREATE',
          targetEntityId: randomUUID(),
          targetEntityType: 'TASK',
          updates: { type: 'TEST', name: 'Sign in' },
          requestorId: userId,
        },
      });

      expect(
        await decisions.isProposalInProject(organizationId, projectId, id),
      ).toBe(true);
      expect(
        await decisions.isProposalInProject(
          organizationId,
          randomUUID() as ProjectId,
          id,
        ),
      ).toBe(false);
    });
  });
});
