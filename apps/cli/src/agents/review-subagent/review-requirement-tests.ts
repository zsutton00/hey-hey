import type { AgenticSession } from '../../session/types';
import { formatTestsNotWanted } from '../entity-context/feature-requirements';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import {
  RequirementCoverageReader,
  isChecked,
  messageOf,
  type ServiceExclusions,
  type TestCoverage,
} from '../requirement-tests/requirement-coverage';
import type { NamedRequirement } from '../requirement-tests/named-requirements';
import {
  TestAuthoringContextReader,
  type TestAuthoringDeps,
} from '../test-authoring/test-authoring-context';
import type { ReviewFulfilledRequirements } from './review-fulfilled-requirements';

/** A Test whose own checked items include the requirement. */
interface ReviewRequirementTest {
  test: string;
  /** Proposed, and waiting for a person to approve it. */
  awaitingApproval: boolean;
  /** Proposed changes to this Test that still wait for approval. */
  pendingChanges?: string[];
}

/** What the project records about testing one requirement. */
export interface ReviewRequirementTestFacts {
  /** Absent when the Tests could not be read, which is not the same as having none. */
  tests?: ReviewRequirementTest[];
  /** A person's choice, on the requirement or on every Service behind it, in words. */
  testsNotWanted?: string;
  /** A Service choice that names only part of a Service; Review judges whether the work is inside. */
  testsNotWantedForPart?: string;
}

export interface ReviewRequirementTests {
  byRequirementId: Record<string, ReviewRequirementTestFacts>;
  /** Tests whose checked items could not be read. */
  unreadableTests: string[];
  /** What could not be read, and why. */
  failures: string[];
}

/** Gathers the Tests and recorded choices behind the requirements Review checks. */
export class ReviewRequirementTestsResolver {
  public constructor(private readonly deps: PromptTypeHandlerDeps) {}

  /** The facts for the recorded links. Null when there are none. */
  public resolve(
    run: AgenticSession,
    fulfilled: ReviewFulfilledRequirements | null,
  ): Promise<ReviewRequirementTests | null> {
    if (fulfilled?.status !== 'loaded' || fulfilled.requirements.length === 0) {
      return Promise.resolve(null);
    }
    return this.read(run, fulfilled.taskId, fulfilled.requirements);
  }

  /** A failed read never blocks Review. Null for a session with no organization or project. */
  public async read(
    run: AgenticSession,
    taskId: string,
    requirements: readonly NamedRequirement[],
  ): Promise<ReviewRequirementTests | null> {
    const { organizationId, projectId } = run.contextMetadata;
    if (!organizationId || !projectId) {
      return null;
    }

    const scope = { runId: run.agentic_session_id, organizationId, projectId };
    const deps: TestAuthoringDeps = this.deps;
    const reader = new RequirementCoverageReader(scope, deps);
    const failures: string[] = [];
    const fail = (what: string, reason: string) => {
      failures.push(`${what} could not be read (${reason}).`);
      deps.logger.warn('local.review.requirement_tests.unreadable', {
        runId: scope.runId,
        originatingTaskId: taskId,
        what,
        reason,
      });
    };

    let coverage: TestCoverage | null = null;
    try {
      coverage = await reader.readTests();
    } catch (error) {
      fail("The project's Tests", messageOf(error));
    }

    let exclusions: ServiceExclusions | null = null;
    try {
      exclusions = await reader.readServiceExclusions({
        taskId,
        requirements,
        sessionServiceIds: run.services.map(({ id }) => id),
        services: await new TestAuthoringContextReader(scope, deps).readServices(),
      });
      if (exclusions.unreadable) {
        fail('The Services behind this work', exclusions.unreadable);
      }
    } catch (error) {
      fail("The Services' testing choices", messageOf(error));
    }

    const byRequirementId = Object.fromEntries(
      requirements.map((entry) => [entry.requirement.id, factsFor(entry, coverage, exclusions)]),
    );
    deps.logger.debug('local.review.requirement_tests.loaded', {
      runId: scope.runId,
      originatingTaskId: taskId,
      testsByRequirementId: Object.fromEntries(
        Object.entries(byRequirementId).map(([id, { tests }]) => [id, tests?.length ?? null]),
      ),
      unreadableTestIds: coverage?.unreadableTests.map(({ id }) => id) ?? [],
    });
    return {
      byRequirementId,
      unreadableTests: (coverage?.unreadableTests ?? []).map(({ id, name }) =>
        testMention(id, name),
      ),
      failures,
    };
  }
}

const testMention = (id: string, name: string): string => `@[task:${id}|${name}]`;
const proposalMention = (id: string, name: string): string => `@[proposal:${id}|${name}]`;

const testsChecking = (
  entry: NamedRequirement,
  { tests, pending }: TestCoverage,
): ReviewRequirementTest[] =>
  tests
    .filter((test) => isChecked(entry, [test]))
    .map(({ id, name, proposed }) => {
      if (proposed) {
        return { test: proposalMention(id, name), awaitingApproval: true };
      }

      const changes = pending.filter(({ testId }) => testId === id);
      return {
        test: testMention(id, name),
        awaitingApproval: false,
        ...(changes.length > 0
          ? {
              pendingChanges: changes.map(({ proposalId, name: title }) =>
                proposalMention(proposalId, title),
              ),
            }
          : {}),
      };
    });

const factsFor = (
  entry: NamedRequirement,
  coverage: TestCoverage | null,
  exclusions: ServiceExclusions | null,
): ReviewRequirementTestFacts => {
  const { id, testsNotWanted } = entry.requirement;
  const choice = testsNotWanted
    ? formatTestsNotWanted(testsNotWanted)
    : exclusions?.excluded.get(id);
  const partChoice = choice ? undefined : exclusions?.scoped.get(id);

  return {
    ...(coverage ? { tests: testsChecking(entry, coverage) } : {}),
    ...(choice ? { testsNotWanted: choice } : {}),
    ...(partChoice ? { testsNotWantedForPart: partChoice } : {}),
  };
};
