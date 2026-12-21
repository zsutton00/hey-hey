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
import { ReviewFulfilledRequirementsResolver } from '../review-subagent/review-fulfilled-requirements';
import { TestAuthoringContextReader } from '../test-authoring/test-authoring-context';
import type { ExistingTest } from '../test-authoring/test-drafts';
import { OFFER_TEST_SETUP_TOOL_NAME } from '../test-setup/test-setup';
import { DraftCheckTool, type NotDrafted } from './draft-check-tool';
import {
  RequirementCoverageReader,
  isChecked,
  messageOf,
  type FulfilledRequirement,
  type ServiceExclusions,
} from './requirement-coverage';
import {
  REQUIREMENT_TEST_DRAFTER_ID,
  type RequirementTestDrafterPayload,
  type RequirementToDraft,
} from './requirement-test-drafter.handler';
import { TestProposalReader, type TestProposal } from './test-proposal-reader';
import { TestsCard } from './tests-card';

export type DraftRequest = Pick<RequirementTestDrafterPayload, 'howToReach' | 'plannedTests'> & {
  /** Draft only for these, as a person asked from the Tests card. The list still covers all. */
  requirementIds?: string[] | undefined;
};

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

const plural = (count: number, one: string): string =>
  `${String(count)} ${one}${count === 1 ? '' : 's'}`;

/**
 * Proposes the Tests for the requirements a coding session delivered and saves the list of what
 * came of it. Nothing here can fail the session: a step that breaks is logged, named on the list,
 * and leaves its requirements listed as having no Test.
 */
export class RequirementTests {
  private inFlight: Promise<string> | null = null;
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
    this.inFlight ??= this.draftOnce(request, signal).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async draftOnce(request: DraftRequest, signal: AbortSignal): Promise<string> {
    const fulfilled = await new ReviewFulfilledRequirementsResolver(this.deps).resolve(
      this.run.session,
    );
    if (!fulfilled) {
      return 'This session has no task, so there are no requirements to draft Tests for.';
    }
    const { taskId } = fulfilled;
    const services = await this.readServices(taskId);
    if (fulfilled.status === 'unavailable') {
      return this.finish({
        taskId,
        wanted: [],
        notWanted: [],
        unreadableFeatureIds: [],
        coverage: null,
        notDrafted: new Map(),
        end: {
          status: 'failed',
          reason: `The requirements this task fulfils could not be read: ${fulfilled.cause}.`,
        },
        services,
      });
    }

    const unreadableFeatureIds = fulfilled.unreadableFeatures.map(({ featureId }) => featureId);
    if (fulfilled.requirements.length === 0 && unreadableFeatureIds.length === 0) {
      return [
        'No Feature requirement names this task as fulfilling it, so there are no Tests to draft.',
        ...this.setupStep(services),
      ].join(' ');
    }

    const unmarked = fulfilled.requirements.filter(
      ({ requirement }) => !requirement.testsNotWanted,
    );
    const { excluded, notWantedServiceIds } = await this.coverage().readServiceExclusions({
      taskId,
      requirements: unmarked,
      sessionServiceIds: this.run.session.services.map(({ id }) => id),
      services: services ?? [],
    });
    const wanted = unmarked.filter(({ requirement }) => !excluded.has(requirement.id));
    const notWanted = fulfilled.requirements.flatMap(({ requirement }) => {
      const choice = requirement.testsNotWanted
        ? formatTestsNotWanted(requirement.testsNotWanted)
        : excluded.get(requirement.id);
      return choice ? [{ statement: requirement.statement, choice }] : [];
    });
    const asked = request.requirementIds ? new Set(request.requirementIds) : null;
    const toDraft = asked ? wanted.filter(({ requirement }) => asked.has(requirement.id)) : wanted;
    const drafted = await this.runDrafter(toDraft, notWantedServiceIds, request, signal);
    return this.finish({
      taskId,
      wanted,
      notWanted,
      unreadableFeatureIds,
      services,
      ...drafted,
    });
  }

  private async runDrafter(
    wanted: readonly FulfilledRequirement[],
    notWantedServiceIds: ServiceExclusions['notWantedServiceIds'],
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
    try {
      coverage = await this.readCoverage();
      if (wanted.length > 0) {
        const requirements = this.toDraft(wanted, coverage);
        check = new DraftCheckTool(requirements, {
          readTests: async () => (await this.readCoverage()).tests,
          readLiveItemTypes: (ids) => this.contextReader().readLiveItemTypes(ids),
          notWantedServiceIds,
        });
        await this.launch(requirements, coverage, check, request, signal);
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
    return { coverage, notDrafted: check?.notDrafted ?? new Map<string, NotDrafted>(), end };
  }

  private async launch(
    requirements: RequirementToDraft[],
    coverage: Coverage,
    check: DraftCheckTool,
    request: DraftRequest,
    signal: AbortSignal,
  ): Promise<void> {
    const { howToReach, plannedTests } = request;
    const payload: RequirementTestDrafterPayload = {
      ...(howToReach ? { howToReach } : {}),
      ...(plannedTests ? { plannedTests } : {}),
      requirements,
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
      throw new Error('Drafting the Tests stopped before it finished.');
    }
  }

  private toDraft(
    wanted: readonly FulfilledRequirement[],
    { tests }: Coverage,
  ): RequirementToDraft[] {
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
    wanted: readonly FulfilledRequirement[];
    notWanted: readonly NotWantedRequirement[];
    unreadableFeatureIds: string[];
    coverage: Coverage | null;
    notDrafted: ReadonlyMap<string, NotDrafted>;
    end: DraftingEnd;
    services: ServiceDto[] | null;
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
