import {
  ProposalStatus,
  ReportAudience,
  ReportRelatedEntityType,
  ReportType,
  RequirementTestsOutcome,
  ServiceTestingChoiceKind,
  type RequirementTestsReportPayload,
  type ServiceDto,
} from '@hey-hey/contracts/api/models';
import type { MessagePoster } from '../../run/message-poster';
import type { Run } from '../../run/run';
import { formatTestsNotWanted } from '../entity-context/feature-requirements';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import { taskIdFromSession } from '../run-entity';
import { ReviewFulfilledRequirementsResolver } from '../review-subagent/review-fulfilled-requirements';
import { ReviewRequirementTestsResolver } from '../review-subagent/review-requirement-tests';
import { TestAuthoringContextReader } from '../test-authoring/test-authoring-context';
import type { ExistingTest } from '../test-authoring/test-drafts';
import { OFFER_TEST_SETUP_TOOL_NAME } from '../test-setup/test-setup';
import { DraftCheckTool, type NotDrafted } from './draft-check-tool';
import {
  RequirementCoverageReader,
  isChecked,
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
  type RequirementTestDrafterPayload,
  type RequirementToDraft,
} from './requirement-test-drafter.handler';
import { DRAFT_REQUIREMENT_TESTS_TOOL_NAME } from './coding-session-tools';
import { TestProposalReader, type TestProposal } from './test-proposal-reader';
import { TestsCard } from './tests-card';
import { TestsCardHistory } from './tests-card-history';

export type DraftRequest = Pick<RequirementTestDrafterPayload, 'howToReach' | 'plannedTests'> & {
  /** Every requirement the agent judges the session has delivered. Replaces the session's list. */
  requirements?: RequirementRef[] | undefined;
  /** Draft only for these, as a person asked from the Tests card. The list still covers all. */
  draftOnly?: RequirementRef[] | undefined;
};

/** The requirements the session's list covers. */
interface SessionList {
  refs: RequirementRef[];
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

/** A requirement that gets no Test because a person said so, and where they said it. */
interface NotWantedRequirement {
  statement: string;
  choice: string;
}

type DraftingEnd = { status: 'finished' } | { status: 'failed'; reason: string };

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

const plural = (count: number, one: string): string =>
  `${String(count)} ${one}${count === 1 ? '' : 's'}`;

/**
 * Proposes the Tests for the requirements a coding session delivered and saves the list of what
 * came of it. Nothing here can fail the session: a step that breaks is logged, named on the list,
 * and leaves its requirements listed as having no Test.
 */
export class RequirementTests {
  private inFlight: Promise<string> | null = null;
  /** Null until this process has drafted: after a restart the list is rebuilt from the platform. */
  private judged: RequirementRef[] | null = null;
  /** Shows the person the newest list once the session's work finishes. */
  public readonly card: TestsCard;

  public constructor(
    private readonly run: Run,
    private readonly deps: PromptTypeHandlerDeps,
    poster: MessagePoster,
  ) {
    this.card = new TestsCard(run, poster, deps);
  }

  /** Returns what the coding agent should tell the person. Overlapping calls share one pass. */
  public draft(request: DraftRequest, signal: AbortSignal): Promise<string> {
    if (!request.requirements && !request.draftOnly) {
      return this.describeRecordedLinks();
    }
    this.inFlight ??= this.draftOnce(request, signal).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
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
      return 'This session has no task, so there are no requirements to draft Tests for.';
    }

    return JSON.stringify(
      {
        ...(linked.status === 'loaded'
          ? {
              recordedLinks: linked.requirements.map(describeLink),
              unreadableFeatureIds: linked.unreadableFeatures.map(({ featureId }) => featureId),
            }
          : { recordedLinksUnreadable: linked.cause }),
        next: `Nothing was drafted. Judge which requirements the work delivers, then call ${DRAFT_REQUIREMENT_TESTS_TOOL_NAME} with them as \`requirements\`.`,
      },
      null,
      2,
    );
  }

  private async draftOnce(request: DraftRequest, signal: AbortSignal): Promise<string> {
    const taskId = taskIdFromSession(this.run.session);
    if (!taskId) {
      return 'This session has no task, so there are no requirements to draft Tests for.';
    }
    const services = await this.readServices(taskId);
    const list = await this.sessionList(request);
    const named = await readNamedRequirements(list.refs, this.scope(), this.deps);
    this.judged = [
      ...named.requirements.map(refOf),
      ...named.unreadable.flatMap(({ refs }) => refs),
    ];

    if (named.requirements.length === 0 && named.unreadable.length === 0) {
      return [
        list.refs.length === 0
          ? 'The work delivers no requirement, so there are no Tests to draft.'
          : `None of the requirements were found, so nothing was drafted or saved. Correct these and call again: ${JSON.stringify(named.notFound)}`,
        ...this.setupStep(services),
      ].join(' ');
    }

    const unmarked = named.requirements.filter(({ requirement }) => !requirement.testsNotWanted);
    const sessionServiceIds = this.run.session.services.map(({ id }) => id);
    const { excluded, notWantedServiceIds } = await this.coverage().readServiceExclusions({
      taskId,
      requirements: unmarked,
      sessionServiceIds,
      services: services ?? [],
    });
    const wanted = unmarked.filter(({ requirement }) => !excluded.has(requirement.id));
    const notWanted = named.requirements.flatMap(({ requirement }) => {
      const choice = requirement.testsNotWanted
        ? formatTestsNotWanted(requirement.testsNotWanted)
        : excluded.get(requirement.id);
      return choice ? [{ statement: requirement.statement, choice }] : [];
    });
    const asked = request.draftOnly ? new Set(request.draftOnly.map(refKey)) : null;
    const toDraft = asked ? wanted.filter((entry) => asked.has(refKey(refOf(entry)))) : wanted;
    const drafted = await this.runDrafter(
      toDraft,
      notWantedServiceIds,
      { taskId, serviceIds: sessionServiceIds },
      request,
      signal,
    );
    return this.finish({
      taskId,
      wanted,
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
      feedback: await this.feedback(named, list),
      ...drafted,
    });
  }

  /**
   * The agent's list when it gives one. Otherwise the list already covered, rebuilt after a restart
   * from the newest saved list and the requirements this session's proposed Tests cite.
   */
  private async sessionList({ requirements, draftOnly = [] }: DraftRequest): Promise<SessionList> {
    const known = requirements ?? this.judged;
    if (known) {
      return { refs: uniqueRefs([...known, ...draftOnly]), unreadableFeatureIds: [] };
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
      const gaps = (saved?.payload.requirementsWithoutTests ?? []).map(
        ({ featureId, requirementId }) => ({ featureId, requirementId }),
      );
      const cited = fromSession
        .filter(({ status }) => status !== ProposalStatus.Rejected)
        .flatMap(({ citations }) => citations ?? []);
      return {
        refs: uniqueRefs([...gaps, ...cited, ...draftOnly]),
        unreadableFeatureIds: saved?.payload.unreadableFeatureIds ?? [],
      };
    } catch (error) {
      const reason = messageOf(error);
      this.deps.logger.warn('requirement_tests.earlier_list_unreadable', {
        runId: this.run.runId,
        reason,
      });
      return { refs: draftOnly, unreadableFeatureIds: [], earlierListUnreadable: reason };
    }
  }

  /** What the agent should know about the names it gave. */
  private async feedback(
    named: NamedRequirements,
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
      ...(leftOut.length > 0 ? { recordedLinksNotNamed: leftOut.map(describeLink) } : {}),
      ...(earlierListUnreadable
        ? {
            earlierListUnreadable: `${earlierListUnreadable}. The saved list may be missing earlier requirements: call again with every requirement the work delivers as \`requirements\`.`,
          }
        : {}),
    };
  }

  private async runDrafter(
    wanted: readonly NamedRequirement[],
    notWantedServiceIds: ServiceExclusions['notWantedServiceIds'],
    sessionWork: RequirementTestDrafterPayload['sessionWork'],
    request: DraftRequest,
    signal: AbortSignal,
  ): Promise<{
    coverage: Coverage | null;
    notDrafted: ReadonlyMap<string, NotDrafted>;
    end: DraftingEnd;
  }> {
    let coverage: Coverage | null = null;
    let check: DraftCheckTool | null = null;
    let end: DraftingEnd = { status: 'finished' };
    let drafterSaid: string | null = null;
    try {
      coverage = await this.readCoverage();
      if (wanted.length > 0) {
        const requirements = this.toDraft(wanted, coverage);
        check = new DraftCheckTool(requirements, {
          readTests: async () => (await this.readCoverage()).tests,
          readLiveItemTypes: (ids) => this.contextReader().readLiveItemTypes(ids),
          notWantedServiceIds,
        });
        drafterSaid = await this.launch(
          requirements,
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
        requirementIds: wanted.map(({ requirement }) => requirement.id),
        reason: end.reason,
      });
    }

    // Read again: proposals made before a failure still count, and so do approvals meanwhile.
    try {
      coverage = await this.readCoverage();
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

    const notDrafted = check?.notDrafted ?? new Map<string, NotDrafted>();
    if (end.status === 'finished' && coverage) {
      end = this.explainUnexplainedGaps(wanted, coverage, notDrafted, drafterSaid);
    }
    return { coverage, notDrafted, end };
  }

  /**
   * A drafter that finished but left a requirement it was given with no Test and no recorded reason
   * did not do what was asked. Its last message is the only account of why, so drafting counts as
   * failed with that message as the reason, which the card shows as a warning.
   */
  private explainUnexplainedGaps(
    asked: readonly NamedRequirement[],
    coverage: Coverage,
    notDrafted: ReadonlyMap<string, NotDrafted>,
    drafterSaid: string | null,
  ): DraftingEnd {
    const unexplained = asked.filter(
      (entry) => !isChecked(entry, coverage.tests) && !notDrafted.has(entry.requirement.id),
    );
    if (unexplained.length === 0) {
      return { status: 'finished' };
    }

    const said = drafterSaid?.trim();
    const reason = said
      ? `The drafting agent proposed no Test and recorded no reason. Its last message: ${said}`
      : 'The drafting agent finished without proposing a Test or saying why.';
    this.deps.logger.warn('requirement_tests.drafted_without_reason', {
      runId: this.run.runId,
      requirementIds: unexplained.map(({ requirement }) => requirement.id),
      drafterExplained: Boolean(said),
    });
    return { status: 'failed', reason };
  }

  private async launch(
    requirements: RequirementToDraft[],
    coverage: Coverage,
    check: DraftCheckTool,
    sessionWork: RequirementTestDrafterPayload['sessionWork'],
    request: DraftRequest,
    signal: AbortSignal,
  ): Promise<string | null> {
    const { howToReach, plannedTests } = request;
    const payload: RequirementTestDrafterPayload = {
      ...(howToReach ? { howToReach } : {}),
      ...(plannedTests ? { plannedTests } : {}),
      requirements,
      sessionWork,
      rejectedTests: coverage.fromSession
        .filter(({ status }) => status === ProposalStatus.Rejected)
        .map(({ name }) => name),
      unreadableTests: coverage.unreadableTests.map(({ id, name }) => `@[task:${id}|${name}]`),
    };
    this.deps.logger.info('requirement_tests.drafting_started', {
      runId: this.run.runId,
      requirementIds: requirements.map(({ id }) => id),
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
      checkedBy: tests
        .filter((test) => isChecked(entry, [test]))
        .map(({ id, name, proposed }) => `@[${proposed ? 'proposal' : 'task'}:${id}|${name}]`),
    }));
  }

  private async readCoverage(): Promise<Coverage> {
    const { tests, unreadableTests, testIds } = await this.coverage().readTests();
    const fromSession = await new TestProposalReader(this.scope(), this.deps).readFromSession(
      this.run.conversationId,
      testIds,
    );
    return { tests, unreadableTests, fromSession };
  }

  /** Null when the Services could not be read, which never stops drafting. */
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

  private async finish(input: {
    taskId: string;
    wanted: readonly NamedRequirement[];
    notWanted: readonly NotWantedRequirement[];
    unreadableFeatureIds: string[];
    coverage: Coverage | null;
    notDrafted: ReadonlyMap<string, NotDrafted>;
    end: DraftingEnd;
    services: ServiceDto[] | null;
    feedback: Record<string, unknown>;
  }): Promise<string> {
    const { wanted, coverage, notDrafted, end } = input;
    const proposed = (coverage?.fromSession ?? []).filter(
      ({ status }) => status !== ProposalStatus.Rejected,
    );
    const added = proposed.filter(({ testId }) => testId === null);
    const updated = newestUpdates(proposed);
    const gaps = wanted
      .filter((entry) => !isChecked(entry, coverage?.tests ?? []))
      .filter(({ requirement }) => !notDrafted.get(requirement.id)?.notWantedByService)
      .map((entry) => ({
        ...entry,
        reason:
          notDrafted.get(entry.requirement.id)?.reason ??
          (end.status === 'failed' ? end.reason : undefined),
      }));

    const reportSaved = await this.save(input.taskId, {
      reportType: 'REQUIREMENT_TESTS',
      summary: `${plural(added.length, 'Test')} added, ${plural(updated.length, 'Test')} updated, ${plural(gaps.length, 'requirement')} without a Test.`,
      outcome:
        end.status === 'finished'
          ? RequirementTestsOutcome.Drafted
          : RequirementTestsOutcome.Failed,
      ...(end.status === 'failed' ? { failureReason: end.reason } : {}),
      testsAdded: added.map(({ proposalId }) => ({ proposalId })),
      testsUpdated: updated.map(({ testId, proposalId }) => ({ testId, proposalId })),
      requirementsWithoutTests: gaps.map(({ featureId, requirement, reason }) => ({
        featureId,
        requirementId: requirement.id,
        ...(reason ? { reason } : {}),
      })),
      unreadableFeatureIds: input.unreadableFeatureIds,
    });

    return JSON.stringify(
      {
        ...(end.status === 'failed' ? { draftingFailed: end.reason } : {}),
        testsAdded: added.map(({ proposalId, name }) => `@[proposal:${proposalId}|${name}]`),
        testsUpdated: updated.map(({ proposalId, name }) => `@[proposal:${proposalId}|${name}]`),
        requirementsWithoutTests: gaps.map(({ featureId, featureName, requirement, reason }) => ({
          feature: `@[feature:${featureId}|${featureName}]`,
          requirement: requirement.statement,
          ...(reason ? { reason } : {}),
        })),
        testsNotWanted: input.notWanted.map(({ statement, choice }) => ({
          requirement: statement,
          choice,
        })),
        unreadableFeatureIds: input.unreadableFeatureIds,
        listSaved: reportSaved,
        ...input.feedback,
        next: [
          'In your reply, mention each proposed Test and name each requirement without one and why. Mention a testsNotWanted choice only when it looks out of date against the requirement; never change it yourself.',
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

  private async save(taskId: string, payload: RequirementTestsReportPayload): Promise<boolean> {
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
      this.card.record({ reportId, taskId, payload });
      this.deps.logger.info('requirement_tests.saved', {
        runId: this.run.runId,
        outcome: payload.outcome,
        testsAdded: payload.testsAdded.length,
        testsUpdated: payload.testsUpdated.length,
        requirementsWithoutTests: payload.requirementsWithoutTests.length,
      });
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
