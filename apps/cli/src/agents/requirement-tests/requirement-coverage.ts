import { ServiceTestingChoiceKind, type ServiceDto } from '@hey-hey/contracts/api/models';
import { formatTestsNotWanted } from '../entity-context/feature-requirements';
import {
  TestAuthoringContextReader,
  isLive,
  type TestAuthoringDeps,
  type TestAuthoringScope,
} from '../test-authoring/test-authoring-context';
import type { ExistingTest } from '../test-authoring/test-drafts';
import type { NamedRequirement } from './named-requirements';
import { TestProposalReader, type TestProposal } from './test-proposal-reader';

/** What the Services behind each requirement say about wanting Tests, by requirement id. */
export interface ServiceExclusions {
  /** Work wholly in Services that want no Tests at all, with that choice in words. */
  excluded: ReadonlyMap<string, string>;
  /**
   * The Services behind work that is wholly in Services marked as not wanting Tests, some only for
   * the parts a scope names. Only these may be left out on the drafter's reading of the scope.
   */
  notWantedServiceIds: ReadonlyMap<string, ReadonlySet<string>>;
  /** Of that work, the part whose choices name a scope, with those choices and scopes in words. */
  scoped: ReadonlyMap<string, string>;
  /** Why the Services behind the work could not be read; nothing is excluded then. */
  unreadable?: string;
}

/** What checks the project's requirements: live Tests, and proposed ones still waiting for review. */
export interface TestCoverage {
  tests: ExistingTest[];
  unreadableTests: { id: string; name: string }[];
  /** Every live Test, readable or not. */
  testIds: ReadonlySet<string>;
  /** Test proposals waiting for review, including changes to what a live Test says. */
  pending: TestProposal[];
}

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const isChecked = (
  { featureId, requirement }: NamedRequirement,
  tests: readonly ExistingTest[],
): boolean =>
  tests.some(({ citations }) =>
    citations.some(
      (citation) => citation.featureId === featureId && citation.requirementId === requirement.id,
    ),
  );

export const isMockupChecked = (mockupId: string, tests: readonly ExistingTest[]): boolean =>
  tests.some(({ itemIds }) => itemIds?.includes(mockupId));

const describeServiceChoice = ({ id, name, config }: ServiceDto): string => {
  const testing = config?.testing;
  const choice = testing ? ` (${formatTestsNotWanted(testing)})` : '';
  const scope = testing?.scope?.trim();
  return `@[service:${id}|${name}]${choice}${scope ? `, only for: ${scope}` : ''}`;
};

/**
 * Reads which Tests check a requirement and which Services want none. Drafting and Review both use
 * it, so they agree on which requirements have no Test.
 */
export class RequirementCoverageReader {
  private readonly context: TestAuthoringContextReader;

  public constructor(
    private readonly scope: TestAuthoringScope,
    private readonly deps: TestAuthoringDeps,
  ) {
    this.context = new TestAuthoringContextReader(scope, deps);
  }

  public async readTests(): Promise<TestCoverage> {
    const { existingTests, unreadableTests } = await this.context.readExistingTests();
    const testIds = new Set([...existingTests, ...unreadableTests].map(({ id }) => id));
    const pending = await new TestProposalReader(this.scope, this.deps).readPending(testIds);
    const proposed = pending.flatMap(({ proposalId, name, citations, itemIds }) =>
      citations ? [{ id: proposalId, name, citations, itemIds, proposed: true }] : [],
    );
    return { tests: [...existingTests, ...proposed], unreadableTests, testIds, pending };
  }

  /**
   * Which requirements need no Test because of the Services their work is in. Settled before
   * drafting, so neither a failure nor the drafter can change it. Work whose Services are unknown
   * is never excluded.
   */
  public async readServiceExclusions({
    taskId,
    requirements,
    sessionServiceIds,
    services,
  }: {
    taskId: string;
    requirements: readonly NamedRequirement[];
    sessionServiceIds: readonly string[];
    services: readonly ServiceDto[];
  }): Promise<ServiceExclusions> {
    const notWanted = new Map(
      services
        .filter(({ config }) => config?.testing?.choice === ServiceTestingChoiceKind.NotWanted)
        .map((service) => [service.id, service]),
    );
    const excluded = new Map<string, string>();
    const scoped = new Map<string, string>();
    const notWantedServiceIds = new Map<string, ReadonlySet<string>>();
    if (notWanted.size === 0 || requirements.length === 0) {
      return { excluded, scoped, notWantedServiceIds };
    }

    const workIds = new Set([
      taskId,
      ...requirements.flatMap(({ requirement }) =>
        requirement.fulfilledBy.map(({ entityId }) => entityId),
      ),
    ]);
    let items;
    try {
      items = await this.context.readItems([...workIds]);
    } catch (error) {
      this.deps.logger.warn('requirement_tests.service_exclusions_unreadable', {
        runId: this.scope.runId,
        taskId,
        reason: messageOf(error),
      });
      return { excluded, scoped, notWantedServiceIds, unreadable: messageOf(error) };
    }

    const archived = new Set(items.filter((item) => !isLive(item)).map(({ id }) => id));
    const servicesOf = new Map(
      items.map(({ id, serviceRelations }) => [
        id,
        (serviceRelations ?? []).map(({ serviceId }) => serviceId),
      ]),
    );
    // This task's work also happened in the session's Services, whatever the task names.
    servicesOf.set(taskId, [...(servicesOf.get(taskId) ?? []), ...sessionServiceIds]);

    for (const { requirement } of requirements) {
      const work = [taskId, ...requirement.fulfilledBy.map(({ entityId }) => entityId)]
        .filter((id) => id === taskId || !archived.has(id))
        .map((id) => servicesOf.get(id) ?? []);
      const whollyNotWanted = work.every(
        (serviceIds) => serviceIds.length > 0 && serviceIds.every((id) => notWanted.has(id)),
      );
      if (!whollyNotWanted) {
        continue;
      }

      const serviceIds = new Set(work.flat());
      notWantedServiceIds.set(requirement.id, serviceIds);
      const behind = [...notWanted.values()].filter(({ id }) => serviceIds.has(id));
      const choice = `All of its work is in ${behind.map(describeServiceChoice).join(', ')}`;
      const hasScope = behind.some(({ config }) => config?.testing?.scope?.trim());
      (hasScope ? scoped : excluded).set(requirement.id, choice);
    }
    return { excluded, scoped, notWantedServiceIds };
  }
}
