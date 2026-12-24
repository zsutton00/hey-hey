import {
  ProposalStatus,
  ReportAudience,
  ReportRelatedEntityType,
  ReportType,
  RequirementTestsOutcome,
  ServiceTestingChoiceKind,
  type RequirementTestsCoveringTest,
  type RequirementTestsReportPayload,
  type ServiceDto,
} from '@hey-hey/contracts/api/models';
import type { MessagePoster } from '../../run/message-poster';
import type { Run } from '../../run/run';
import type { Turn } from '../../turn/turn';
import { formatTestsNotWanted } from '../entity-context/feature-requirements';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import { taskIdFromSession } from '../run-entity';
import { ReviewFulfilledRequirementsResolver } from '../review-subagent/review-fulfilled-requirements';
import { ReviewRequirementTestsResolver } from '../review-subagent/review-requirement-tests';
import { TestAuthoringContextReader } from '../test-authoring/test-authoring-context';
import type { ExistingTest } from '../test-authoring/test-drafts';
import { OFFER_TEST_SETUP_TOOL_NAME } from '../test-setup/test-setup';
import { DraftCheckTool } from './draft-check-tool';
import { readNamedMockups, uniqueMockups, type MockupRef, type NamedMockup } from './named-mockups';
import {
  RequirementCoverageReader,
  isChecked,
  isMockupChecked,
  messageOf,
  type ServiceExclusions,
} from './requirement-coverage';
import {
  readNamedRequirements,
  refKey,
  uniqueRefs,
  type NamedRequirement,
  type NamedRequirements,
  type RequirementRef,
} from './named-requirements';
import {
  REQUIREMENT_TEST_DRAFTER_ID,
  type MockupToDraft,
  type RequirementTestDrafterPayload,
  type RequirementToDraft,
} from './requirement-test-drafter.handler';
import { LIST_REQUIREMENT_TESTS_TOOL_NAME } from './coding-session-tools';
import { TestProposalReader, type TestProposal } from './test-proposal-reader';
import { TestsCard } from './tests-card';
import { TestsCardHistory } from './tests-card-history';

export type DraftRequest = Pick<
  RequirementTestDrafterPayload,
  'howToReach' | 'plannedTests' | 'guidance'
> & {
  /** The requirements a person asked for Tests of. The list still covers all. */
  requirements: RequirementRef[];
  mockups: MockupRef[];
};

/** A delivered item, with the agent's sentence on what a Test of it would check. */
type Planned<Ref> = Ref & { plan?: string | undefined };

/** An item listed without the plan given for it, and why. */
export type InvalidPlan = (RequirementRef | MockupRef) & { reason: string };

/**
 * Listing records what is tested. Drafting also proposes Tests, only when a person asked. `turn` is
 * the one that asked, whose reply carries the proposals.
 */
type Pass = { turn: Turn | null } & (
  | { kind: 'list'; requirements: Planned<RequirementRef>[]; mockups: Planned<MockupRef>[] }
  | { kind: 'draft'; request: DraftRequest; signal: AbortSignal }
);

/** The items the session's list covers. */
interface SessionList {
  refs: RequirementRef[];
  mockups: MockupRef[];
  /** Features an earlier list could not read, so their requirements are unknown here. */
  unreadableFeatureIds: string[];
  /** Why the list saved before a restart could not be read back. */
  earlierListUnreadable?: string;
}

/** What checks the project's requirements: live Tests, and Test proposals nobody rejected. */
interface Coverage {
  tests: ExistingTest[];
  unreadableTests: { id: string; name: string }[];
  fromSession: TestProposal[];
}

/** An item that gets no Test because a person said so, and where they said it. */
type NotWanted = ({ requirement: string } | { mockup: string }) & { choice: string };

type PassEnd = { status: 'finished' } | { status: 'failed'; reason: string };

/** What a pass found or proposed. */
interface PassResult {
  coverage: Coverage | null;
  /** By `refKey` or Mockup id, why an item has no Test. */
  reasons: ReadonlyMap<string, string>;
  end: PassEnd;
}

/** One entry per changed Test: the newest proposal that changes it. */
const newestUpdates = (proposals: readonly TestProposal[]) => {
  const newest = new Map<string, TestProposal & { testId: string }>();
  for (const proposal of proposals) {
    const { testId, createdAt } = proposal;
    const known = testId === null ? undefined : newest.get(testId);
    if (testId !== null && (!known || Date.parse(known.createdAt) < Date.parse(createdAt))) {
      newest.set(testId, { ...proposal, testId });
    }
  }
  return [...newest.values()];
};

const refOf = ({
  featureId,
  requirement,
}: {
  featureId: string;
  requirement: { id: string };
}): RequirementRef => ({ featureId, requirementId: requirement.id });

const describeLink = ({
  featureId,
  featureName,
  requirement,
}: {
  featureId: string;
  featureName: string;
  requirement: { id: string; statement: string };
}) => ({
  featureId,
  feature: featureName,
  requirementId: requirement.id,
  requirement: requirement.statement,
});

const mockupMention = ({ mockupId, name }: NamedMockup): string =>
  name === null ? `Mockup \`${mockupId}\`` : `@[task:${mockupId}|${name}]`;

const mentionOf = ({ id, name, proposed }: ExistingTest): string =>
  `@[${proposed ? 'proposal' : 'task'}:${id}|${name}]`;

const coveringTest = ({ id, proposed }: ExistingTest): RequirementTestsCoveringTest =>
  proposed ? { proposalId: id } : { testId: id };

const plural = (count: number, one: string): string =>
  `${String(count)} ${one}${count === 1 ? '' : 's'}`;

/** "2 requirements and 1 Mockup"; Mockups are named only when there are some. */
const countOf = (requirements: number, mockups: number): string =>
  mockups === 0
    ? plural(requirements, 'requirement')
    : `${plural(requirements, 'requirement')} and ${plural(mockups, 'Mockup')}`;

/**
 * Lists the requirements a coding session delivered with the Tests that check them, and proposes
 * Tests for the ones a person picks. Both save the session's list. Nothing here can fail the
 * session: a step that breaks is logged, named on the list,
 * and leaves its requirements listed as having no Test.
 */
export class RequirementTests {
  private inFlight: { key: string; result: Promise<string> } | null = null;
  /** Null until this process has listed: after a restart the list is rebuilt from the platform. */
  private judged: RequirementRef[] | null = null;
  private judgedMockups: MockupRef[] = [];
  /** By `refKey` or Mockup id, what a Test of the item would check. */
  private readonly plans = new Map<string, string>();
  /** By `refKey` or Mockup id, why the last request for a Test gave none. Later lists keep saying so. */
  private readonly undrafted = new Map<string, string>();
  /** Shows the person the list once the session's work finishes, and keeps it current. */
  public readonly card: TestsCard;

  public constructor(
    private readonly run: Run,
    private readonly deps: PromptTypeHandlerDeps,
    poster: MessagePoster,
  ) {
    this.card = new TestsCard(run, poster, deps);
  }

  /**
   * Saves which delivered requirements and Mockups are tested and drafts nothing. Returns what the
   * coding agent should tell the person, or the recorded links when it names neither.
   */
  public list(
    requirements: Planned<RequirementRef>[] | undefined,
    mockups?: Planned<MockupRef>[],
  ): Promise<string> {
    if (!requirements && !mockups) {
      return this.describeRecordedLinks();
    }
    const pass: Pass = {
      kind: 'list',
      turn: this.run.activeTurn,
      requirements: requirements ?? [],
      mockups: mockups ?? [],
    };
    return this.share(pass, JSON.stringify(['list', pass.requirements, pass.mockups]));
  }

  /** Records the plans that were not accepted. Returns how the coding agent should correct them. */
  public rejectPlans(invalid: readonly InvalidPlan[]): string {
    this.deps.logger.warn('requirement_tests.plans_rejected', {
      runId: this.run.runId,
      invalid,
    });
    return `These items are listed without a plan because theirs is invalid. Correct each plan and call ${LIST_REQUIREMENT_TESTS_TOOL_NAME} again with the full lists: ${JSON.stringify(invalid)}`;
  }

  /** Proposes the Tests a person asked for. Returns what the coding agent should tell them. */
  public draft(request: DraftRequest, signal: AbortSignal): Promise<string> {
    const turn = this.run.activeTurn;
    // Another turn's request is not shared: its own reply has to carry the proposals.
    const key = JSON.stringify(['draft', turn?.turnId, request]);
    return this.share({ kind: 'draft', turn, request, signal }, key);
  }

  /** The same call made twice shares one pass; a different one waits, so neither is lost. */
  private share(pass: Pass, key: string): Promise<string> {
    if (this.inFlight?.key === key) {
      return this.inFlight.result;
    }

    const earlier = this.inFlight?.result.catch(() => undefined) ?? Promise.resolve();
    const current = {
      key,
      result: earlier
        .then(() => this.runPass(pass))
        .finally(() => {
          if (this.inFlight === current) {
            this.inFlight = null;
          }
        }),
    };
    this.inFlight = current;
    return current.result;
  }

  /** What Tests and recorded choices stand behind the requirements Review names. */
  public async readForReview(refs: readonly RequirementRef[]): Promise<string> {
    const taskId = taskIdFromSession(this.run.session);
    if (!taskId) {
      return 'This session has no task, so there are no Requirement Tests to check.';
    }
    const named = await readNamedRequirements(refs, this.scope(), this.deps);
    const facts = await new ReviewRequirementTestsResolver(this.deps).read(
      this.run.session,
      taskId,
      named.requirements,
    );
    return JSON.stringify(
      {
        ...facts,
        notFound: named.notFound,
        unreadableFeatures: named.unreadable.map(({ featureId, reason }) => ({
          featureId,
          reason,
        })),
      },
      null,
      2,
    );
  }

  /** The requirements that name the task, as a starting point. Drafts and saves nothing. */
  private async describeRecordedLinks(): Promise<string> {
    const linked = await new ReviewFulfilledRequirementsResolver(this.deps).resolve(
      this.run.session,
    );
    if (!linked) {
      return 'This session has no task, so there are no requirements to list.';
    }

    return JSON.stringify(
      {
        ...(linked.status === 'loaded'
          ? {
              recordedLinks: linked.requirements.map(describeLink),
              unreadableFeatureIds: linked.unreadableFeatures.map(({ featureId }) => featureId),
            }
          : { recordedLinksUnreadable: linked.cause }),
        next: `Nothing was saved. Judge which requirements the work delivers, then call ${LIST_REQUIREMENT_TESTS_TOOL_NAME} with them as \`requirements\`.`,
      },
      null,
      2,
    );
  }

  private async runPass(pass: Pass): Promise<string> {
    const taskId = taskIdFromSession(this.run.session);
    if (!taskId) {
      return 'This session has no task, so there are no requirements to test.';
    }
    const services = await this.readServices(taskId);
    const list = await this.sessionList(pass);
    const named = await readNamedRequirements(list.refs, this.scope(), this.deps);
    this.judged = [
      ...named.requirements.map(refOf),
      ...named.unreadable.flatMap(({ refs }) => refs),
    ];
    const namedMockups = await readNamedMockups(list.mockups, this.scope(), this.deps);
    this.judgedMockups = namedMockups.mockups.map(({ featureId, mockupId }) => ({
      featureId,
      mockupId,
    }));

    if (
      named.requirements.length === 0 &&
      named.unreadable.length === 0 &&
      namedMockups.mockups.length === 0
    ) {
      const notFound = [...named.notFound, ...namedMockups.notFound];
      return [
        list.refs.length === 0 && list.mockups.length === 0
          ? 'The work delivers no requirement or Mockup, so there is nothing to test.'
          : `None of the requirements or Mockups were found, so nothing was saved. Correct these and call again: ${JSON.stringify(notFound)}`,
        ...this.setupStep(services),
      ].join(' ');
    }

    const unmarked = named.requirements.filter(({ requirement }) => !requirement.testsNotWanted);
    const sessionServiceIds = this.run.session.services.map(({ id }) => id);
    const { excluded, scoped, notWantedServiceIds } = await this.coverage().readServiceExclusions({
      taskId,
      requirements: unmarked,
      sessionServiceIds,
      services: services ?? [],
    });
    const wanted = unmarked.filter(({ requirement }) => !excluded.has(requirement.id));
    const wantedMockups = namedMockups.mockups.filter(({ testsNotWanted }) => !testsNotWanted);
    const notWanted: NotWanted[] = [
      ...named.requirements.flatMap(({ requirement }) => {
        const choice = requirement.testsNotWanted
          ? formatTestsNotWanted(requirement.testsNotWanted)
          : excluded.get(requirement.id);
        return choice ? [{ requirement: requirement.statement, choice }] : [];
      }),
      ...namedMockups.mockups.flatMap((mockup) =>
        mockup.testsNotWanted
          ? [
              {
                mockup: mockupMention(mockup),
                choice: formatTestsNotWanted(mockup.testsNotWanted),
              },
            ]
          : [],
      ),
    ];
    const result =
      pass.kind === 'list'
        ? await this.readTested(wanted, wantedMockups, scoped)
        : await this.runDrafter(
            wanted,
            wantedMockups,
            notWantedServiceIds,
            { taskId, serviceIds: sessionServiceIds },
            pass,
          );
    return this.finish({
      kind: pass.kind,
      turnId: pass.turn?.turnId ?? null,
      taskId,
      wanted,
      wantedMockups,
      notWanted,
      unreadableFeatureIds: [
        ...new Set([
          ...list.unreadableFeatureIds.filter(
            (id) => !named.requirements.some(({ featureId }) => featureId === id),
          ),
          ...named.unreadable.map(({ featureId }) => featureId),
        ]),
      ],
      services,
      feedback: await this.feedback(named, namedMockups.notFound, list),
      ...result,
    });
  }

  /** Which Tests check the items now. Proposes nothing. */
  private async readTested(
    wanted: readonly NamedRequirement[],
    wantedMockups: readonly NamedMockup[],
    scoped: ServiceExclusions['scoped'],
  ): Promise<PassResult> {
    try {
      const coverage = await this.readCoverage();
      const partlyNotWanted = wanted.flatMap((entry): [string, string][] => {
        const choice = scoped.get(entry.requirement.id);
        return choice ? [[refKey(refOf(entry)), choice]] : [];
      });
      const reasons = new Map([...partlyNotWanted, ...this.undrafted]);
      return { coverage, reasons, end: { status: 'finished' } };
    } catch (error) {
      const reason = `The existing Tests could not be read: ${messageOf(error)}`;
      this.deps.logger.error('requirement_tests.coverage_unreadable', {
        runId: this.run.runId,
        requirementIds: wanted.map(({ requirement }) => requirement.id),
        reason: messageOf(error),
      });
      return {
        coverage: null,
        reasons: new Map([
          ...wanted.map((entry): [string, string] => [refKey(refOf(entry)), reason]),
          ...wantedMockups.map(({ mockupId }): [string, string] => [mockupId, reason]),
        ]),
        end: { status: 'failed', reason },
      };
    }
  }

  /**
   * The agent's list when it gives one. Otherwise the list already covered, rebuilt after a restart
   * from the newest saved list and the requirements this session's proposed Tests cite.
   */
  private async sessionList(pass: Pass): Promise<SessionList> {
    if (pass.kind === 'list') {
      for (const { plan, ...ref } of pass.requirements) {
        this.rememberPlan(refKey(ref), plan);
      }
      for (const { plan, mockupId } of pass.mockups) {
        this.rememberPlan(mockupId, plan);
      }
      return {
        refs: uniqueRefs(
          pass.requirements.map(({ featureId, requirementId }) => ({ featureId, requirementId })),
        ),
        mockups: uniqueMockups(
          pass.mockups.map(({ featureId, mockupId }) => ({ featureId, mockupId })),
        ),
        unreadableFeatureIds: [],
      };
    }

    const asked = pass.request.requirements;
    const askedMockups = pass.request.mockups;
    if (this.judged) {
      return {
        refs: uniqueRefs([...this.judged, ...asked]),
        mockups: uniqueMockups([...this.judgedMockups, ...askedMockups]),
        unreadableFeatureIds: [],
      };
    }

    try {
      const { organizationId, projectId, conversationId, agentSessionId } = this.run;
      if (!organizationId || !projectId || !conversationId) {
        throw new Error('the session has no organization, project or conversation');
      }
      const saved = await new TestsCardHistory(
        { organizationId, projectId, conversationId, agentSessionId },
        this.deps,
      ).newestList();
      const { fromSession } = await this.readCoverage();
      const {
        requirementsWithTests = [],
        requirementsWithoutTests = [],
        mockupsWithTests = [],
        mockupsWithoutTests = [],
      } = saved?.payload ?? {};
      for (const { plan, ...ref } of requirementsWithTests) {
        this.rememberPlan(refKey(ref), plan);
      }
      for (const { plan, mockupId } of mockupsWithTests) {
        this.rememberPlan(mockupId, plan);
      }
      for (const { reason, plan, ...ref } of requirementsWithoutTests) {
        if (reason) {
          this.undrafted.set(refKey(ref), reason);
        }
        this.rememberPlan(refKey(ref), plan);
      }
      for (const { reason, plan, mockupId } of mockupsWithoutTests) {
        if (reason) {
          this.undrafted.set(mockupId, reason);
        }
        this.rememberPlan(mockupId, plan);
      }
      const listed = [...requirementsWithTests, ...requirementsWithoutTests].map(
        ({ featureId, requirementId }) => ({ featureId, requirementId }),
      );
      const cited = fromSession
        .filter(({ status }) => status !== ProposalStatus.Rejected)
        .flatMap(({ citations }) => citations ?? []);
      return {
        refs: uniqueRefs([...listed, ...cited, ...asked]),
        mockups: uniqueMockups([
          ...[...mockupsWithTests, ...mockupsWithoutTests].map(({ featureId, mockupId }) => ({
            featureId,
            mockupId,
          })),
          ...askedMockups,
        ]),
        unreadableFeatureIds: saved?.payload.unreadableFeatureIds ?? [],
      };
    } catch (error) {
      const reason = messageOf(error);
      this.deps.logger.warn('requirement_tests.earlier_list_unreadable', {
        runId: this.run.runId,
        reason,
      });
      return {
        refs: asked,
        mockups: askedMockups,
        unreadableFeatureIds: [],
        earlierListUnreadable: reason,
      };
    }
  }

  private rememberPlan(key: string, plan: string | undefined): void {
    if (plan) {
      this.plans.set(key, plan);
    }
  }

  /** What the agent should know about the names it gave. */
  private async feedback(
    named: NamedRequirements,
    mockupsNotFound: readonly (MockupRef & { reason: string })[],
    { earlierListUnreadable }: SessionList,
  ): Promise<Record<string, unknown>> {
    const linked = await new ReviewFulfilledRequirementsResolver(this.deps).resolve(
      this.run.session,
    );
    const covered = new Set((this.judged ?? []).map(refKey));
    const leftOut =
      linked?.status === 'loaded'
        ? linked.requirements.filter((entry) => !covered.has(refKey(refOf(entry))))
        : [];
    return {
      ...(named.notFound.length > 0 ? { notFound: named.notFound } : {}),
      ...(mockupsNotFound.length > 0 ? { mockupsNotFound } : {}),
      ...(leftOut.length > 0 ? { recordedLinksNotNamed: leftOut.map(describeLink) } : {}),
      ...(earlierListUnreadable
        ? {
            earlierListUnreadable: `${earlierListUnreadable}. The saved list may be missing earlier requirements: call ${LIST_REQUIREMENT_TESTS_TOOL_NAME} with every requirement the work delivers.`,
          }
        : {}),
    };
  }

  private async runDrafter(
    listed: readonly NamedRequirement[],
    listedMockups: readonly NamedMockup[],
    notWantedServiceIds: ServiceExclusions['notWantedServiceIds'],
    sessionWork: RequirementTestDrafterPayload['sessionWork'],
    { turn, request, signal }: Extract<Pass, { kind: 'draft' }>,
  ): Promise<PassResult> {
    const askedKeys = new Set(request.requirements.map(refKey));
    const asked = listed.filter((entry) => askedKeys.has(refKey(refOf(entry))));
    const askedMockupIds = new Set(request.mockups.map(({ mockupId }) => mockupId));
    const askedMockups = listedMockups.filter(({ mockupId }) => askedMockupIds.has(mockupId));
    const askedKeyList = [
      ...asked.map((entry) => ({ key: refKey(refOf(entry)), id: entry.requirement.id })),
      ...askedMockups.map(({ mockupId }) => ({ key: mockupId, id: mockupId })),
    ];
    let coverage: Coverage | null = null;
    let earlierIds: ReadonlySet<string> | null = null;
    let check: DraftCheckTool | null = null;
    let end: PassEnd = { status: 'finished' };
    let drafterSaid: string | null = null;
    try {
      coverage = await this.readCoverage();
      earlierIds = new Set(coverage.fromSession.map(({ proposalId }) => proposalId));
      const requirements = this.toDraft(asked, coverage);
      const mockups = this.mockupsToDraft(askedMockups, coverage);
      if (requirements.length > 0 || mockups.length > 0) {
        check = new DraftCheckTool(requirements, mockups, {
          readTests: async () => (await this.readCoverage()).tests,
          readLiveItemTypes: (ids) => this.contextReader().readLiveItemTypes(ids),
          notWantedServiceIds,
        });
        drafterSaid = await this.launch(
          requirements,
          mockups,
          coverage,
          check,
          sessionWork,
          request,
          signal,
        );
      }
    } catch (error) {
      end = { status: 'failed', reason: messageOf(error) };
      this.deps.logger.error('requirement_tests.drafting_failed', {
        runId: this.run.runId,
        requirementIds: asked.map(({ requirement }) => requirement.id),
        mockupIds: askedMockups.map(({ mockupId }) => mockupId),
        reason: end.reason,
      });
    }

    // Read again: proposals made before a failure still count, and so do approvals meanwhile.
    try {
      coverage = await this.readCoverage();
      this.carryOnReply(turn, this.toReview(coverage, earlierIds, asked, askedMockups));
    } catch (error) {
      this.deps.logger.error('requirement_tests.result_unreadable', {
        runId: this.run.runId,
        reason: messageOf(error),
      });
      if (end.status === 'finished') {
        end = {
          status: 'failed',
          reason: `The proposed Tests could not be read back: ${messageOf(error)}`,
        };
      }
    }

    const notDrafted = check?.notDrafted ?? new Map<string, string>();
    if (end.status === 'finished' && coverage) {
      end = this.explainUnexplainedGaps(asked, askedMockups, coverage, notDrafted, drafterSaid);
    }
    for (const { key, id } of askedKeyList) {
      const reason = notDrafted.get(id) ?? (end.status === 'failed' ? end.reason : undefined);
      if (reason) {
        this.undrafted.set(key, reason);
      } else {
        this.undrafted.delete(key);
      }
    }
    return { coverage, reasons: this.undrafted, end };
  }

  /**
   * The proposals the person reviews after asking: those made since drafting began, and earlier ones
   * from this session that already wait to check an item they asked for.
   */
  private toReview(
    { fromSession, tests }: Coverage,
    earlierIds: ReadonlySet<string> | null,
    asked: readonly NamedRequirement[],
    askedMockups: readonly NamedMockup[],
  ): TestProposal[] {
    const checksAsked = ({ testId, name, citations, itemIds }: TestProposal): boolean => {
      // A change that leaves what the Test checks alone still concerns what it checks now.
      const checking = citations
        ? [{ id: testId ?? '', name, citations, itemIds }]
        : tests.filter(({ id }) => id === testId);
      return (
        asked.some((entry) => isChecked(entry, checking)) ||
        askedMockups.some(({ mockupId }) => isMockupChecked(mockupId, checking))
      );
    };
    return fromSession.filter((proposal) => {
      if (earlierIds && !earlierIds.has(proposal.proposalId)) {
        return proposal.status !== ProposalStatus.Rejected;
      }

      return proposal.status === ProposalStatus.Draft && checksAsked(proposal);
    });
  }

  /**
   * Puts the proposals on the reply of the turn that asked. The drafter made them in its own
   * session, so nothing else would show them to the person.
   */
  private carryOnReply(turn: Turn | null, proposals: readonly TestProposal[]): void {
    if (proposals.length === 0) {
      return;
    }

    const proposalIds = proposals.map(({ proposalId }) => proposalId);
    const context = { runId: this.run.runId, turnId: turn?.turnId ?? null, proposalIds };
    for (const proposalId of proposalIds) {
      this.run.recordProposal(proposalId);
    }
    if (!turn || turn.abortSignal.aborted || this.run.activeTurn !== turn) {
      this.deps.logger.error('requirement_tests.proposals_not_on_reply', {
        ...context,
        reason: 'The turn that asked for the Tests has ended.',
      });
      return;
    }

    try {
      turn.includeExistingProposals(proposalIds);
      this.deps.logger.info('requirement_tests.proposals_on_reply', context);
    } catch (error) {
      this.deps.logger.error('requirement_tests.proposals_not_on_reply', {
        ...context,
        reason: messageOf(error),
      });
    }
  }

  /**
   * A drafter that finished but left an item it was given with no Test and no recorded reason
   * did not do what was asked. Its last message is the only account of why, so drafting counts as
   * failed with that message as the reason, which the card shows as a warning.
   */
  private explainUnexplainedGaps(
    asked: readonly NamedRequirement[],
    askedMockups: readonly NamedMockup[],
    coverage: Coverage,
    notDrafted: ReadonlyMap<string, string>,
    drafterSaid: string | null,
  ): PassEnd {
    const unexplained = asked.filter(
      (entry) => !isChecked(entry, coverage.tests) && !notDrafted.has(entry.requirement.id),
    );
    const unexplainedMockups = askedMockups.filter(
      ({ mockupId }) => !isMockupChecked(mockupId, coverage.tests) && !notDrafted.has(mockupId),
    );
    if (unexplained.length === 0 && unexplainedMockups.length === 0) {
      return { status: 'finished' };
    }

    const said = drafterSaid?.trim();
    const reason = said
      ? `The drafting agent proposed no Test and recorded no reason. Its last message: ${said}`
      : 'The drafting agent finished without proposing a Test or saying why.';
    this.deps.logger.warn('requirement_tests.drafted_without_reason', {
      runId: this.run.runId,
      requirementIds: unexplained.map(({ requirement }) => requirement.id),
      mockupIds: unexplainedMockups.map(({ mockupId }) => mockupId),
      drafterExplained: Boolean(said),
    });
    return { status: 'failed', reason };
  }

  private async launch(
    requirements: RequirementToDraft[],
    mockups: MockupToDraft[],
    coverage: Coverage,
    check: DraftCheckTool,
    sessionWork: RequirementTestDrafterPayload['sessionWork'],
    request: DraftRequest,
    signal: AbortSignal,
  ): Promise<string | null> {
    const { howToReach, plannedTests, guidance } = request;
    const payload: RequirementTestDrafterPayload = {
      ...(howToReach ? { howToReach } : {}),
      ...(plannedTests ? { plannedTests } : {}),
      ...(guidance ? { guidance } : {}),
      requirements,
      mockups,
      sessionWork,
      rejectedTests: coverage.fromSession
        .filter(({ status }) => status === ProposalStatus.Rejected)
        .map(({ name }) => name),
      unreadableTests: coverage.unreadableTests.map(({ id, name }) => `@[task:${id}|${name}]`),
    };
    this.deps.logger.info('requirement_tests.drafting_started', {
      runId: this.run.runId,
      requirementIds: requirements.map(({ id }) => id),
      mockupIds: mockups.map(({ mockupId }) => mockupId),
      hasGuidance: Boolean(guidance),
    });
    const result = await this.run.childAgentLauncher.launchRegistered(REQUIREMENT_TEST_DRAFTER_ID, {
      parentSession: this.run.session,
      payload,
      signal,
      childSubmissionTool: check,
      // No Services: the drafter works from the project graph, never the code.
      serviceIds: [],
    });
    if (!result.assistantCompleted) {
      const said = result.outputText?.trim();
      throw new Error(
        said
          ? `Drafting the Tests stopped before it finished. The drafting agent's last message: ${said}`
          : 'Drafting the Tests stopped before it finished.',
      );
    }
    return result.outputText ?? null;
  }

  private toDraft(wanted: readonly NamedRequirement[], { tests }: Coverage): RequirementToDraft[] {
    return wanted.map((entry) => ({
      ...entry.requirement,
      featureId: entry.featureId,
      featureName: entry.featureName,
      checkedBy: tests.filter((test) => isChecked(entry, [test])).map(mentionOf),
    }));
  }

  /** A Mockup that could not be read is not drafted: the drafter has nothing to work from. */
  private mockupsToDraft(wanted: readonly NamedMockup[], { tests }: Coverage): MockupToDraft[] {
    return wanted.flatMap(({ featureId, featureName, mockupId, name }) =>
      name === null || featureName === null
        ? []
        : [
            {
              featureId,
              featureName,
              mockupId,
              name,
              checkedBy: tests.filter(({ itemIds }) => itemIds?.includes(mockupId)).map(mentionOf),
            },
          ],
    );
  }

  private async readCoverage(): Promise<Coverage> {
    const { tests, unreadableTests, testIds } = await this.coverage().readTests();
    const fromSession = await new TestProposalReader(this.scope(), this.deps).readFromSession(
      this.run.conversationId,
      testIds,
    );
    return { tests, unreadableTests, fromSession };
  }

  /** Null when the Services could not be read, which never stops the list. */
  private async readServices(taskId: string): Promise<ServiceDto[] | null> {
    try {
      return await this.contextReader().readServices();
    } catch (error) {
      this.deps.logger.warn('requirement_tests.services_unreadable', {
        runId: this.run.runId,
        taskId,
        reason: messageOf(error),
      });
      return null;
    }
  }

  private scope() {
    const { runId, organizationId, projectId } = this.run;
    return { runId, organizationId, projectId };
  }

  private coverage(): RequirementCoverageReader {
    return new RequirementCoverageReader(this.scope(), this.deps);
  }

  private contextReader(): TestAuthoringContextReader {
    return new TestAuthoringContextReader(this.scope(), this.deps);
  }

  private async finish(
    input: {
      kind: Pass['kind'];
      turnId: string | null;
      taskId: string;
      wanted: readonly NamedRequirement[];
      wantedMockups: readonly NamedMockup[];
      notWanted: readonly NotWanted[];
      unreadableFeatureIds: string[];
      services: ServiceDto[] | null;
      feedback: Record<string, unknown>;
    } & PassResult,
  ): Promise<string> {
    const { kind, wanted, wantedMockups, coverage, reasons, end } = input;
    const proposed = (coverage?.fromSession ?? []).filter(
      ({ status }) => status !== ProposalStatus.Rejected,
    );
    const added = proposed.filter(({ testId }) => testId === null);
    const updated = newestUpdates(proposed);
    const checked = wanted.map((entry) => ({
      ...entry,
      tests: (coverage?.tests ?? []).filter((test) => isChecked(entry, [test])),
    }));
    const tested = checked.filter(({ tests }) => tests.length > 0);
    const gaps = checked
      .filter(({ tests }) => tests.length === 0)
      .map((entry) => ({
        ...entry,
        reason: reasons.get(refKey(refOf(entry))),
        plan: this.plans.get(refKey(refOf(entry))),
      }));
    const checkedMockups = wantedMockups.map((mockup) => ({
      ...mockup,
      tests: (coverage?.tests ?? []).filter(({ itemIds }) => itemIds?.includes(mockup.mockupId)),
    }));
    const testedMockups = checkedMockups.filter(({ tests }) => tests.length > 0);
    const mockupGaps = checkedMockups
      .filter(({ tests }) => tests.length === 0)
      .map((mockup) => ({
        ...mockup,
        reason: mockup.unreadable
          ? `This Mockup could not be read: ${mockup.unreadable}`
          : reasons.get(mockup.mockupId),
        plan: this.plans.get(mockup.mockupId),
      }));
    const finishedOutcome =
      kind === 'list' ? RequirementTestsOutcome.Listed : RequirementTestsOutcome.Drafted;

    const reportSaved = await this.save(input, {
      reportType: 'REQUIREMENT_TESTS',
      summary:
        kind === 'list'
          ? `${countOf(tested.length, testedMockups.length)} tested, ${countOf(gaps.length, mockupGaps.length)} without a Test.`
          : `${plural(added.length, 'Test')} added, ${plural(updated.length, 'Test')} updated, ${countOf(gaps.length, mockupGaps.length)} without a Test.`,
      outcome: end.status === 'finished' ? finishedOutcome : RequirementTestsOutcome.Failed,
      ...(end.status === 'failed' ? { failureReason: end.reason } : {}),
      testsAdded: added.map(({ proposalId }) => ({ proposalId })),
      testsUpdated: updated.map(({ testId, proposalId }) => ({ testId, proposalId })),
      requirementsWithTests: tested.map((entry) => {
        const plan = this.plans.get(refKey(refOf(entry)));
        return {
          ...refOf(entry),
          tests: entry.tests.map(coveringTest),
          ...(plan ? { plan } : {}),
        };
      }),
      requirementsWithoutTests: gaps.map(({ featureId, requirement, reason, plan }) => ({
        featureId,
        requirementId: requirement.id,
        ...(reason ? { reason } : {}),
        ...(plan ? { plan } : {}),
      })),
      ...(testedMockups.length > 0
        ? {
            mockupsWithTests: testedMockups.map(({ featureId, mockupId, tests }) => {
              const plan = this.plans.get(mockupId);
              return {
                featureId,
                mockupId,
                tests: tests.map(coveringTest),
                ...(plan ? { plan } : {}),
              };
            }),
          }
        : {}),
      ...(mockupGaps.length > 0
        ? {
            mockupsWithoutTests: mockupGaps.map(({ featureId, mockupId, reason, plan }) => ({
              featureId,
              mockupId,
              ...(reason ? { reason } : {}),
              ...(plan ? { plan } : {}),
            })),
          }
        : {}),
      unreadableFeatureIds: input.unreadableFeatureIds,
    });

    return JSON.stringify(
      {
        ...(end.status === 'failed' ? { failed: end.reason } : {}),
        testsAdded: added.map(({ proposalId, name }) => `@[proposal:${proposalId}|${name}]`),
        testsUpdated: updated.map(({ proposalId, name }) => `@[proposal:${proposalId}|${name}]`),
        requirementsWithTests: tested.map(({ featureId, featureName, requirement, tests }) => ({
          feature: `@[feature:${featureId}|${featureName}]`,
          requirement: requirement.statement,
          tests: tests.map(mentionOf),
        })),
        requirementsWithoutTests: gaps.map(({ featureId, featureName, requirement, reason }) => ({
          feature: `@[feature:${featureId}|${featureName}]`,
          requirement: requirement.statement,
          ...(reason ? { reason } : {}),
        })),
        ...(testedMockups.length > 0
          ? {
              mockupsWithTests: testedMockups.map((mockup) => ({
                mockup: mockupMention(mockup),
                tests: mockup.tests.map(mentionOf),
              })),
            }
          : {}),
        ...(mockupGaps.length > 0
          ? {
              mockupsWithoutTests: mockupGaps.map((mockup) => ({
                mockup: mockupMention(mockup),
                ...(mockup.reason ? { reason: mockup.reason } : {}),
              })),
            }
          : {}),
        testsNotWanted: input.notWanted,
        unreadableFeatureIds: input.unreadableFeatureIds,
        listSaved: reportSaved,
        ...input.feedback,
        next: [
          kind === 'list'
            ? 'Nothing was drafted. In your reply, say which requirements and Mockups are tested, mentioning their Tests, and which are untested, and that the person can add Tests from the Tests card. Do not draft any or offer to.'
            : 'The proposed Tests appear under your reply for the person to review. In your reply, mention each one, and name each requirement or Mockup the person asked for that still has none and why.',
          'Mention a testsNotWanted choice only when it looks out of date against the requirement or Mockup; never change it yourself.',
          ...this.setupStep(input.services),
        ].join(' '),
      },
      null,
      2,
    );
  }

  /**
   * How to check for and offer test setup; empty when no Service needs it. Nothing is asked about a
   * Service whose recorded choice says Tests are not wanted there.
   */
  private setupStep(services: ServiceDto[] | null): string[] {
    const touched = new Set(this.run.session.services.map(({ id }) => id));
    const open = (services ?? [])
      .filter(({ id }) => touched.has(id))
      .filter(({ config }) => config?.testing?.choice !== ServiceTestingChoiceKind.NotWanted)
      .map(({ id, name, config }) => {
        const testing = config?.testing;
        return testing
          ? `@[service:${id}|${name}] (set up later, recorded ${testing.recordedAt.slice(0, 10)}: ${testing.reason})`
          : `@[service:${id}|${name}]`;
      });
    if (open.length === 0) {
      return [];
    }

    return [
      `Read what tests these Services with one get_edges call, edgeType "TESTED_BY": ${open.join(', ')}. If nothing tests one whose code you changed, write your whole reply first, then call ${OFFER_TEST_SETUP_TOOL_NAME} for it as your last action. Do this at most once per session, and not for a Service recorded as set up later unless that date is old enough to raise it again.`,
    ];
  }

  private async save(
    { kind, turnId, taskId }: { kind: Pass['kind']; turnId: string | null; taskId: string },
    payload: RequirementTestsReportPayload,
  ): Promise<boolean> {
    try {
      const reportId = await this.run.saveReport({
        reportType: ReportType.RequirementTests,
        audience: ReportAudience.ProjectVisible,
        payload,
        entities: [
          { entityType: ReportRelatedEntityType.Task, entityId: taskId, relation: 'PRIMARY' },
          {
            entityType: ReportRelatedEntityType.AgentSession,
            entityId: this.run.session.agentic_session_id,
            relation: 'CONTEXT',
          },
        ],
        ragEnabled: false,
      });
      this.deps.logger.info('requirement_tests.saved', {
        runId: this.run.runId,
        outcome: payload.outcome,
        testsAdded: payload.testsAdded.length,
        testsUpdated: payload.testsUpdated.length,
        requirementsWithTests: payload.requirementsWithTests?.length ?? 0,
        requirementsWithoutTests: payload.requirementsWithoutTests.length,
        mockupsWithTests: payload.mockupsWithTests?.length ?? 0,
        mockupsWithoutTests: payload.mockupsWithoutTests?.length ?? 0,
      });
      const list = { reportId, taskId, payload };
      if (kind === 'list') {
        this.card.recordList(list, turnId);
      } else {
        await this.card.recordDrafted(list, turnId);
      }
      return true;
    } catch (error) {
      this.deps.logger.error('requirement_tests.save_failed', {
        runId: this.run.runId,
        outcome: payload.outcome,
        reason: messageOf(error),
      });
      return false;
    }
  }
}
