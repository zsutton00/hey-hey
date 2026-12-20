import { z } from 'zod/v4';
import { ServicesApi, TasksApi } from '@hey-hey/contracts/api';
import {
  TaskSortBy,
  TaskSortDir,
  TestCheckedItemPart,
  WorkStatus,
} from '@hey-hey/contracts/api/models';
import type { TaskResponseDto } from '@hey-hey/contracts/api/models';
import { restrictedConfiguration } from '../../shared/api/read-restriction';
import { parseRequirementRecords } from '../entity-context/feature-requirements';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import { TEST_TYPE_KEY, type AuthoringFeature, type ExistingTest } from './test-drafts';

const PAGE_LIMIT = 500;
const SERVICE_PAGE_LIMIT = 50;
const TASK_IDS_LIMIT = 200;

// What a Test checks: requirements, or whole items such as a Mockup. Hey Hey
// writes a snapshot into each entry, which authoring never reads.
const snapshotSchema = z.strictObject({ fingerprint: z.string(), takenAt: z.string() });
const checkedItemsSchema = z.object({
  citations: z.array(
    z.union([
      z.strictObject({
        featureId: z.uuid(),
        requirementId: z.uuid(),
        snapshot: snapshotSchema.optional(),
      }),
      z.strictObject({
        itemId: z.uuid(),
        part: z.enum(TestCheckedItemPart),
        snapshot: snapshotSchema.optional(),
      }),
    ]),
  ),
});

export type TestAuthoringDeps = Pick<
  PromptTypeHandlerDeps,
  'auth' | 'apiBaseUrl' | 'fetchImpl' | 'readRestriction' | 'logger'
>;

export interface TestAuthoringScope {
  runId: string;
  organizationId: string;
  projectId: string;
  featureId: string;
}

export interface TestAuthoringContext {
  feature: AuthoringFeature;
  existingTests: ExistingTest[];
  /** Tests whose citations could not be read, so coverage may miss them. */
  unreadableTests: { id: string; name: string }[];
}

/** A Service that work under or fulfilling the Feature was done against, with that work. */
export interface InvolvedService {
  id: string;
  name: string;
  tasks: { id: string; name: string }[];
}

const sectionText = (task: TaskResponseDto, key: string): string =>
  task.sections?.find((section) => section.key === key)?.materializedMarkdown ?? '';

const isLive = (task: TaskResponseDto): boolean =>
  task.status !== WorkStatus.Archived && !task.archivedAt;

/**
 * Reads what Test authoring works from: the Feature's requirements and the
 * requirement citations of every live Test in the project, wherever it sits.
 * Whole items a Test checks are read but are not requirement coverage.
 * Read fresh each time so Tests approved during the session count as coverage.
 */
export class TestAuthoringContextReader {
  private readonly tasks: TasksApi;
  private readonly services: ServicesApi;

  constructor(
    private readonly scope: TestAuthoringScope,
    private readonly deps: TestAuthoringDeps,
  ) {
    const configuration = restrictedConfiguration(
      {
        accessToken: () => deps.auth.getAccessToken(),
        basePath: deps.apiBaseUrl,
        baseOptions: { adapter: 'fetch', env: { fetch: deps.fetchImpl } },
      },
      deps.readRestriction,
    );
    this.tasks = new TasksApi(configuration);
    this.services = new ServicesApi(configuration);
  }

  async read(target?: TaskResponseDto): Promise<TestAuthoringContext> {
    const [feature, tests] = await Promise.all([
      this.readFeature(target),
      this.readExistingTests(),
    ]);
    return { feature, ...tests };
  }

  async readTarget() {
    const { organizationId, projectId, featureId } = this.scope;
    const response = await this.tasks.organizationsOrganizationIdProjectsProjectIdTasksTaskIdGet({
      organizationId,
      projectId,
      taskId: featureId,
    });
    const task = response.data.data;
    if (!task || task.projectId !== projectId || !isLive(task)) {
      throw new Error(`Test authoring needs a live Feature in this project; ${featureId} is not.`);
    }

    return task;
  }

  private async readFeature(target?: TaskResponseDto): Promise<AuthoringFeature> {
    const task = target ?? (await this.readTarget());
    const featureId = task.id;
    if (task.type !== 'FEATURE') {
      throw new Error('Test authoring requires a Feature or a leaf Test.');
    }
    const body = sectionText(task, 'requirements');
    const records = body.trim() ? parseRequirementRecords(body) : [];
    if (records === null) {
      throw new Error(`The requirements of Feature ${featureId} could not be read.`);
    }

    return {
      id: task.id,
      name: task.name,
      requirements: records.map(({ id, statement, group, fulfilledBy }) => ({
        id,
        statement,
        group,
        fulfilledBy,
      })),
    };
  }

  /**
   * The Services behind the Feature: those of the tasks in its subtree and of
   * the items its requirements cite as fulfilling them. The agent judges which
   * of them each requirement touches. Null when they could not be read, which
   * never stops authoring.
   */
  async readInvolvedServices(feature: AuthoringFeature): Promise<InvolvedService[] | null> {
    try {
      const tasks = await this.readFeatureWork(feature);
      const names = await this.readServiceNames();
      const involved = new Map<string, InvolvedService>();
      for (const task of tasks) {
        for (const { serviceId } of task.serviceRelations ?? []) {
          const service = involved.get(serviceId) ?? {
            id: serviceId,
            name: names.get(serviceId) ?? serviceId,
            tasks: [],
          };
          service.tasks.push({ id: task.id, name: task.name });
          involved.set(serviceId, service);
        }
      }
      return [...involved.values()];
    } catch (error) {
      this.deps.logger.warn('test_authoring.involved_services.unreadable', {
        runId: this.scope.runId,
        featureId: feature.id,
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async readFeatureWork(feature: AuthoringFeature): Promise<TaskResponseDto[]> {
    const { organizationId, projectId } = this.scope;
    const work = new Map<string, TaskResponseDto>();
    const keep = (tasks: TaskResponseDto[]) => {
      for (const task of tasks.filter(isLive)) {
        if (task.type !== TEST_TYPE_KEY) {
          work.set(task.id, task);
        }
      }
    };

    for (let page = 1; ; page += 1) {
      const response = await this.tasks.organizationsOrganizationIdProjectsProjectIdTasksGet({
        organizationId,
        projectId,
        parentTaskId: feature.id,
        includeDescendants: true,
        includeServiceRelations: true,
        page,
        limit: PAGE_LIMIT,
      });
      const tasks = response.data.data ?? [];
      keep(tasks);
      if (tasks.length < PAGE_LIMIT) {
        break;
      }
    }

    const fulfilling = [
      ...new Set(
        feature.requirements.flatMap(({ fulfilledBy }) =>
          fulfilledBy.map(({ entityId }) => entityId),
        ),
      ),
    ].filter((id) => !work.has(id));
    for (let start = 0; start < fulfilling.length; start += TASK_IDS_LIMIT) {
      const response = await this.tasks.organizationsOrganizationIdProjectsProjectIdTasksGet({
        organizationId,
        projectId,
        taskIds: fulfilling.slice(start, start + TASK_IDS_LIMIT),
        includeServiceRelations: true,
        limit: TASK_IDS_LIMIT,
      });
      keep(response.data.data ?? []);
    }
    return [...work.values()];
  }

  private async readServiceNames(): Promise<Map<string, string>> {
    const { organizationId, projectId } = this.scope;
    const names = new Map<string, string>();
    for (let page = 1; ; page += 1) {
      // The Service controller supports pagination through these query parameters.
      const response = await this.services.listServices(
        { organizationId, projectId },
        { params: { page, limit: SERVICE_PAGE_LIMIT } },
      );
      const services = response.data.data ?? [];
      for (const { id, name } of services) {
        names.set(id, name);
      }
      if (services.length < SERVICE_PAGE_LIMIT) {
        return names;
      }
    }
  }

  private async readExistingTests(): Promise<Omit<TestAuthoringContext, 'feature'>> {
    const existingTests: ExistingTest[] = [];
    const unreadableTests: { id: string; name: string }[] = [];

    for (let page = 1; ; page += 1) {
      const response = await this.tasks.organizationsOrganizationIdProjectsProjectIdTasksGet({
        organizationId: this.scope.organizationId,
        projectId: this.scope.projectId,
        type: TEST_TYPE_KEY,
        includeSectionKeys: ['requirements'],
        sortBy: TaskSortBy.CreatedAt,
        sortDir: TaskSortDir.Asc,
        page,
        limit: PAGE_LIMIT,
      });
      const tasks = response.data.data ?? [];

      for (const task of tasks.filter(isLive)) {
        const citations = this.readCitations(task);
        if (citations === null) {
          unreadableTests.push({ id: task.id, name: task.name });
          continue;
        }
        existingTests.push({ id: task.id, name: task.name, citations });
      }

      if (tasks.length < PAGE_LIMIT) {
        return { existingTests, unreadableTests };
      }
    }
  }

  /** One unreadable Test is reported, never allowed to block authoring. */
  private readCitations(task: TaskResponseDto): ExistingTest['citations'] | null {
    const body = sectionText(task, 'requirements');
    if (!body.trim()) {
      return [];
    }

    let parsed: ReturnType<typeof checkedItemsSchema.safeParse>;
    try {
      parsed = checkedItemsSchema.safeParse(JSON.parse(body));
    } catch (error) {
      this.deps.logger.warn('test_authoring.existing_test.unreadable', {
        runId: this.scope.runId,
        testId: task.id,
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    }

    if (!parsed.success) {
      this.deps.logger.warn('test_authoring.existing_test.unreadable', {
        runId: this.scope.runId,
        testId: task.id,
        reason: parsed.error.issues.map((issue) => issue.message).join('; '),
      });
      return null;
    }
    return parsed.data.citations.flatMap((entry) =>
      'requirementId' in entry
        ? [{ featureId: entry.featureId, requirementId: entry.requirementId }]
        : [],
    );
  }
}
