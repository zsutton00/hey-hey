import { z } from 'zod/v4';
import { ProposalsApi } from '@hey-hey/contracts/api';
import {
  ProposalAction,
  ProposalStatus,
  TargetEntityType,
  type ProposalResponseDto,
} from '@hey-hey/contracts/api/models';
import { restrictedConfiguration } from '../../shared/api/read-restriction';
import {
  readRequirementCitations,
  type TestAuthoringDeps,
} from '../test-authoring/test-authoring-context';
import { TEST_TYPE_KEY, type ExistingTest } from '../test-authoring/test-drafts';

const PROPOSAL_PAGE_SIZE = 100;

/** The parts of a proposed work item that say whether it is a Test and what it checks. */
const proposedItem = z.object({
  type: z.string().optional(),
  sections: z.array(z.object({ key: z.string(), content: z.unknown() })).optional(),
});

/** A proposal to create a Test, or to change one that exists. */
export interface TestProposal {
  proposalId: string;
  /** The existing Test an update changes; null for a new Test. */
  testId: string | null;
  name: string;
  status: ProposalStatus;
  createdAt: string;
  /** What the Test would check; null when the proposal leaves that alone or it cannot be read. */
  citations: ExistingTest['citations'] | null;
  /** Whole items it would check, such as Mockups; read with `citations`. */
  itemIds: string[];
}

export interface TestProposalScope {
  runId: string;
  organizationId: string;
  projectId: string;
}

/** Reads proposed Tests, which do not exist as work items until a person approves them. */
export class TestProposalReader {
  private readonly proposals: ProposalsApi;

  constructor(
    private readonly scope: TestProposalScope,
    private readonly deps: TestAuthoringDeps,
  ) {
    this.proposals = new ProposalsApi(
      restrictedConfiguration(
        {
          accessToken: () => deps.auth.getAccessToken(),
          basePath: deps.apiBaseUrl,
          baseOptions: { adapter: 'fetch', env: { fetch: deps.fetchImpl } },
        },
        deps.readRestriction,
      ),
    );
  }

  /** Test proposals anywhere in the project that still wait for review. */
  readPending(testIds: ReadonlySet<string>): Promise<TestProposal[]> {
    return this.read({ status: ProposalStatus.Draft }, testIds);
  }

  /** Every Test proposal made in this session, by the coding agent or its subagents. */
  readFromSession(conversationId: string, testIds: ReadonlySet<string>): Promise<TestProposal[]> {
    return this.read({ conversationIds: [conversationId] }, testIds);
  }

  private async read(
    filter: { status: ProposalStatus } | { conversationIds: string[] },
    testIds: ReadonlySet<string>,
  ): Promise<TestProposal[]> {
    const { organizationId, projectId } = this.scope;
    const tests: TestProposal[] = [];
    for (let offset = 0; ; offset += PROPOSAL_PAGE_SIZE) {
      const response = await this.proposals.listProposals({
        organizationId,
        projectId,
        targetEntityType: TargetEntityType.Task,
        ...filter,
        limit: PROPOSAL_PAGE_SIZE,
        offset,
      });
      const page = response.data.data;
      if (!page) {
        throw new Error('The platform returned no proposals page.');
      }
      for (const proposal of page.data) {
        const test = this.asTestProposal(proposal, testIds);
        if (test) {
          tests.push(test);
        }
      }
      if (offset + PROPOSAL_PAGE_SIZE >= page.total) {
        return tests;
      }
    }
  }

  private asTestProposal(
    proposal: ProposalResponseDto,
    testIds: ReadonlySet<string>,
  ): TestProposal | null {
    const creates = proposal.action === ProposalAction.Create;
    const updates = proposal.action === ProposalAction.Update;
    if (!creates && !(updates && testIds.has(proposal.targetEntityId))) {
      return null;
    }

    const item = proposedItem.safeParse(proposal.updates);
    if (!item.success) {
      this.warnUnreadable(proposal.id, item.error.issues.map(({ message }) => message).join('; '));
      return null;
    }
    if (creates && item.data.type !== TEST_TYPE_KEY) {
      return null;
    }

    const checked = this.readCheckedItems(proposal.id, item.data);
    return {
      proposalId: proposal.id,
      testId: creates ? null : proposal.targetEntityId,
      name: proposal.title ?? 'Test',
      status: proposal.status,
      createdAt: proposal.createdAt,
      citations: checked?.citations ?? null,
      itemIds: checked?.itemIds ?? [],
    };
  }

  private readCheckedItems(proposalId: string, item: z.infer<typeof proposedItem>) {
    const section = item.sections?.find(({ key }) => key === 'requirements');
    if (!section) {
      return null;
    }
    const read = readRequirementCitations(section.content);
    if (read.status === 'unreadable') {
      this.warnUnreadable(proposalId, read.reason);
      return null;
    }
    return read;
  }

  private warnUnreadable(proposalId: string, reason: string): void {
    this.deps.logger.warn('requirement_tests.proposal.unreadable', {
      runId: this.scope.runId,
      proposalId,
      reason,
    });
  }
}
