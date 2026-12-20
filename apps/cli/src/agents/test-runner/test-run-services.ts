import { z } from 'zod/v4';
import type { AgentEdgesApi, ServicesApi, TasksApi } from '@hey-hey/contracts/api';
import {
  AgentEdgeType,
  type ServiceTestingChoice,
  type TaskResponseDto,
  type TestRequirementCitations,
} from '@hey-hey/contracts/api/models';
import type { ServerLogger } from '../../server/logger';
import { parseRequirementRecords } from '../entity-context/feature-requirements';

const TASK_IDS_LIMIT = 200;
const EDGE_PAGE_SIZE = 100;

const snapshot = z.strictObject({
  fingerprint: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  takenAt: z.iso.datetime({ offset: true }),
});

/** What a Test checks, as stored in its `requirements` section. */
export const testCitations = z
  .strictObject({
    citations: z.array(
      z.union([
        z.strictObject({
          featureId: z.uuid(),
          requirementId: z.uuid(),
          snapshot: snapshot.optional(),
        }),
        z.strictObject({
          itemId: z.uuid(),
          part: z.enum(['CONTENT', 'DESCRIPTION']),
          snapshot: snapshot.optional(),
        }),
      ]),
    ),
  })
  .transform(
    ({ citations: items }) =>
      ({
        citations: items.map(({ snapshot: storedSnapshot, ...item }) => ({
          ...item,
          ...(storedSnapshot ? { snapshot: storedSnapshot } : {}),
        })),
      }) satisfies TestRequirementCitations,
  );

export interface CitedRequirement {
  featureId: string;
  requirementId: string;
}

/** The requirements a Test cites. Throws when its list cannot be read. */
export const readCitedRequirements = (test: TaskResponseDto): CitedRequirement[] => {
  const body =
    test.sections?.find((section) => section.key === 'requirements')?.materializedMarkdown ?? '';
  if (!body.trim()) {
    return [];
  }

  return testCitations
    .parse(JSON.parse(body))
    .citations.flatMap((entry) =>
      'requirementId' in entry
        ? [{ featureId: entry.featureId, requirementId: entry.requirementId }]
        : [],
    );
};

/** A recorded "tested by" relationship: `testerId` holds the tests for `serviceId`. */
export interface TestingRelationship {
  serviceId: string;
  testerId: string;
  testerName: string | null;
  description: string;
}

/** A Service's recorded testing choice, or `unreadable` when it is stored but cannot be read. */
export type ServiceTestingRecord =
  | { serviceId: string; unreadable: true }
  | ({ serviceId: string; unreadable?: false } & Pick<
      ServiceTestingChoice,
      'choice' | 'reason' | 'scope' | 'recordedAt' | 'recordedBy'
    >);

/** What a Test run is likely to need, from data that names it. */
export interface TestRunServiceNeeds {
  /** Services linked to the Test or to the tasks that fulfil the requirements it cites. */
  underTest: string[];
  testedBy: TestingRelationship[];
  /** Testing choices recorded on those Services; a Service with none is absent. */
  testing: ServiceTestingRecord[];
}

export interface TestRunServiceScope {
  organizationId: string;
  projectId: string;
  testId: string;
}

/**
 * Reads which Services a Test checks and what tests them. Returns null when any
 * read fails; a run never stops for that, it only loses the narrower scope.
 */
export class TestRunServiceReader {
  public constructor(
    private readonly clients: { tasks: TasksApi; agentEdges: AgentEdgesApi; services: ServicesApi },
    private readonly logger: ServerLogger,
  ) {}

  public async read(
    scope: TestRunServiceScope,
    test: { serviceIds: readonly string[]; requirements: readonly CitedRequirement[] },
  ): Promise<TestRunServiceNeeds | null> {
    try {
      const fulfilling = await this.readFulfillingServices(scope, test.requirements);
      const underTest = [...new Set([...test.serviceIds, ...fulfilling])];
      const testedBy = (
        await Promise.all(underTest.map((serviceId) => this.readTesters(scope, serviceId)))
      ).flat();
      const testing = (
        await Promise.all(underTest.map((serviceId) => this.readTesting(scope, serviceId)))
      ).flat();
      this.logger.debug('test_runner.services.read', {
        testId: scope.testId,
        underTest,
        testerIds: testedBy.map(({ testerId }) => testerId),
        testingServiceIds: testing.map(({ serviceId }) => serviceId),
      });
      return { underTest, testedBy, testing };
    } catch (error) {
      this.logger.warn('test_runner.services.unreadable', {
        testId: scope.testId,
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async readFulfillingServices(
    scope: TestRunServiceScope,
    requirements: readonly CitedRequirement[],
  ): Promise<string[]> {
    const featureIds = [...new Set(requirements.map(({ featureId }) => featureId))];
    if (featureIds.length === 0) {
      return [];
    }

    const features = await this.listTasks(scope, featureIds, {
      includeSectionKeys: ['requirements'],
    });
    const cited = new Set(requirements.map(({ requirementId }) => requirementId));
    const fulfillingIds = new Set<string>();
    for (const feature of features) {
      const body =
        feature.sections?.find((section) => section.key === 'requirements')?.materializedMarkdown ??
        '';
      const records = body.trim() ? parseRequirementRecords(body) : [];
      if (records === null) {
        throw new Error(`The requirements of Feature ${feature.id} could not be read.`);
      }
      for (const record of records.filter(({ id }) => cited.has(id))) {
        for (const { entityId } of record.fulfilledBy) {
          fulfillingIds.add(entityId);
        }
      }
    }

    const tasks = await this.listTasks(scope, [...fulfillingIds], {
      includeServiceRelations: true,
    });
    return tasks.flatMap((task) => (task.serviceRelations ?? []).map(({ serviceId }) => serviceId));
  }

  private async listTasks(
    scope: TestRunServiceScope,
    taskIds: string[],
    include: { includeSectionKeys?: string[]; includeServiceRelations?: boolean },
  ): Promise<TaskResponseDto[]> {
    const tasks: TaskResponseDto[] = [];
    for (let start = 0; start < taskIds.length; start += TASK_IDS_LIMIT) {
      const response =
        await this.clients.tasks.organizationsOrganizationIdProjectsProjectIdTasksGet({
          organizationId: scope.organizationId,
          projectId: scope.projectId,
          taskIds: taskIds.slice(start, start + TASK_IDS_LIMIT),
          limit: TASK_IDS_LIMIT,
          ...include,
        });
      tasks.push(...(response.data.data ?? []));
    }
    return tasks;
  }

  /** One Service's choice. A failed read marks only that Service unreadable. */
  private async readTesting(
    scope: TestRunServiceScope,
    serviceId: string,
  ): Promise<ServiceTestingRecord[]> {
    try {
      const { data } = await this.clients.services.getService({
        organizationId: scope.organizationId,
        serviceId,
      });
      if (data.data?.unreadableConfigEntries?.includes('testing')) {
        this.logger.warn('test_runner.services.testing_unreadable', { serviceId });
        return [{ serviceId, unreadable: true }];
      }

      const choice = data.data?.config?.testing;
      if (!choice) {
        return [];
      }

      return [{ serviceId, ...choice }];
    } catch (error) {
      this.logger.warn('test_runner.services.testing_unreadable', {
        serviceId,
        reason: error instanceof Error ? error.message : String(error),
      });
      return [{ serviceId, unreadable: true }];
    }
  }

  private async readTesters(
    scope: TestRunServiceScope,
    serviceId: string,
  ): Promise<TestingRelationship[]> {
    const relationships: TestingRelationship[] = [];
    for (let page = 0; ; page += 1) {
      const response = await this.clients.agentEdges.listAgentEdges({
        organizationId: scope.organizationId,
        projectId: scope.projectId,
        sourceNodeId: serviceId,
        type: AgentEdgeType.TestedBy,
        page,
        size: EDGE_PAGE_SIZE,
      });
      const data = response.data.data;
      for (const edge of data.content ?? []) {
        relationships.push({
          serviceId,
          testerId: edge.targetNodeId,
          testerName: edge.targetNodeName ?? null,
          description: edge.reasoning,
        });
      }
      if (page + 1 >= (data.page?.totalPages ?? 0)) {
        return relationships;
      }
    }
  }
}

export interface TestRunServiceSelection {
  /** Services to admit, the launch Service first. */
  serviceIds: string[];
  /** Whether the set was narrowed to what the Test needs. */
  narrowed: boolean;
}

/**
 * Admits only what the run needs when that is known: the Services that test the
 * Services under test, where the run writes and executes, then the Services under
 * test, which it reads. Otherwise every bound Service, linked ones first, so the
 * agent can still work out where the tests live. A Service the run guidance names
 * outside this set is requested from inside the run.
 */
export const selectTestRunServices = (
  needs: TestRunServiceNeeds | null,
  boundServiceIds: readonly string[],
  linkedServiceIds: readonly string[],
): TestRunServiceSelection => {
  const linked = linkedServiceIds.filter((serviceId) => boundServiceIds.includes(serviceId));
  const everyBound = [...new Set([...linked, ...boundServiceIds])];
  if (!needs || needs.underTest.length === 0) {
    return { serviceIds: everyBound, narrowed: false };
  }

  const needed = [
    ...new Set([...needs.testedBy.map(({ testerId }) => testerId), ...needs.underTest]),
  ].filter((serviceId) => boundServiceIds.includes(serviceId));
  return needed.length === 0
    ? { serviceIds: everyBound, narrowed: false }
    : { serviceIds: needed, narrowed: true };
};
