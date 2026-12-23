import { z } from 'zod/v4';
import { ServicesApi, TasksApi } from '@hey-hey/contracts/api';
import {
  TaskSortBy,
  TaskSortDir,
  TestCheckedItemPart,
  WorkStatus,
} from '@hey-hey/contracts/api/models';
import type { ServiceDto, TaskResponseDto } from '@hey-hey/contracts/api/models';
import { restrictedConfiguration } from '../../shared/api/read-restriction';
import { parseRequirementRecords } from '../entity-context/feature-requirements';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import { TEST_TYPE_KEY, type AuthoringFeature, type ExistingTest } from './test-drafts';

const PAGE_LIMIT = 500;
const SERVICE_PAGE_LIMIT = 50;
const TASK_IDS_LIMIT = 200;

// What a Test checks: requirements, or whole items such as a Mockup. Hey Hey
// writes a snapshot into each entry, which authoring never reads.
// Whole items are kept apart from requirements: they are not requirement coverage.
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

export type RequirementCitationsRead =
  | { status: 'read'; citations: ExistingTest['citations']; itemIds: string[] }
  | { status: 'unreadable'; reason: string };

/** What a Test checks, from its `requirements` section as stored or as proposed. */
export const readRequirementCitations = (content: unknown): RequirementCitationsRead => {
  if (typeof content === 'string' && !content.trim()) {
    return { status: 'read', citations: [], itemIds: [] };
  }

  let document = content;
  if (typeof content === 'string') {
    try {
      document = JSON.parse(content);
    } catch (error) {
      return {
        status: 'unreadable',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  const parsed = checkedItemsSchema.safeParse(document);
  if (!parsed.success) {
    return {
      status: 'unreadable',
      reason: parsed.error.issues.map((issue) => issue.message).join('; '),
    };
  }
  const citations = parsed.data.citations.flatMap((entry) =>
    'requirementId' in entry
      ? [{ featureId: entry.featureId, requirementId: entry.requirementId }]
      : [],
  );
  const itemIds = parsed.data.citations.flatMap((entry) =>
    'itemId' in entry ? [entry.itemId] : [],
  );
  return { status: 'read', citations, itemIds };
};

export type TestAuthoringDeps = Pick<
  PromptTypeHandlerDeps,
  'auth' | 'apiBaseUrl' | 'fetchImpl' | 'readRestriction' | 'logger'
>;

export interface TestAuthoringScope {
  runId: string;
  organizationId: string;
  projectId: string;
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

export const isLive = (task: TaskResponseDto): boolean =>
  task.status !== WorkStatus.Archived && !task.archivedAt;

export class NotLiveFeatureError extends Error {
  public override readonly name = 'NotLiveFeatureError';
}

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

  async read(target: TaskResponseDto): Promise<TestAuthoringContext> {
    return { feature: this.readFeature(target), ...(await this.readExistingTests()) };
  }

  async readTarget(featureId: string) {
    const { organizationId, projectId } = this.scope;
    const response = await this.tasks.organizationsOrganizationIdProjectsProjectIdTasksTaskIdGet({
      organizationId,
      projectId,
      taskId: featureId,
    });
    const task = response.data.data;
    if (!task || task.projectId !== projectId || !isLive(task)) {
      throw new NotLiveFeatureError(
        `Test authoring needs a live Feature in this project; ${featureId} is not.`,
      );
    }

    return task;
  }

  readFeature(task: TaskResponseDto): AuthoringFeature {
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
      requirements: records.map(
        ({ id, statement, group, designedBy, fulfilledBy, testsNotWanted }) => ({
          id,
          statement,
          group,
          designedBy,
          fulfilledBy,
          testsNotWanted,
        }),
      ),
    };
  }

  /** The type of each of these items that is live in the project. */
  async readLiveItemTypes(ids: readonly string[]): Promise<Map<string, string>> {
    const items = await this.readItems(ids);
    return new Map(items.filter(isLive).map(({ id, type }) => [id, type]));
  }

  /** These items with the Services they name. An id that is not a work item is left out. */
  async readItems(ids: readonly string[]): Promise<TaskResponseDto[]> {
    const { organizationId, projectId } = this.scope;
    const items: TaskResponseDto[] = [];
    for (let start = 0; start < ids.length; start += TASK_IDS_LIMIT) {
      const response = await this.tasks.organizationsOrganizationIdProjectsProjectIdTasksGet({
        organizationId,
        projectId,
        taskIds: ids.slice(start, start + TASK_IDS_LIMIT),
        includeServiceRelations: true,
        limit: TASK_IDS_LIMIT,
      });
      items.push(...(response.data.data ?? []));
    }
    return items;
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
      const services = await this.readServices();
      const names = new Map(services.map(({ id, name }) => [id, name]));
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
    keep(await this.readItems(fulfilling));
    return [...work.values()];
  }

  /** Every Service in the project, with its recorded testing choice. */
  async readServices(): Promise<ServiceDto[]> {
    const { organizationId, projectId } = this.scope;
    const services: ServiceDto[] = [];
    for (let page = 1; ; page += 1) {
      // The Service controller supports pagination through these query parameters.
      const response = await this.services.listServices(
        { organizationId, projectId },
        { params: { page, limit: SERVICE_PAGE_LIMIT } },
      );
      const entries = response.data.data ?? [];
      services.push(...entries);
      if (entries.length < SERVICE_PAGE_LIMIT) {
        return services;
      }
    }
  }

  async readExistingTests(): Promise<Omit<TestAuthoringContext, 'feature'>> {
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
        const checked = this.readCheckedItems(task);
        if (checked === null) {
          unreadableTests.push({ id: task.id, name: task.name });
          continue;
        }
        existingTests.push({ id: task.id, name: task.name, ...checked });
      }

      if (tasks.length < PAGE_LIMIT) {
        return { existingTests, unreadableTests };
      }
    }
  }

  /** One unreadable Test is reported, never allowed to block authoring. */
  private readCheckedItems(
    task: TaskResponseDto,
  ): Pick<ExistingTest, 'citations' | 'itemIds'> | null {
    const read = readRequirementCitations(sectionText(task, 'requirements'));
    if (read.status === 'unreadable') {
      this.deps.logger.warn('test_authoring.existing_test.unreadable', {
        runId: this.scope.runId,
        testId: task.id,
        reason: read.reason,
      });
      return null;
    }
    return { citations: read.citations, itemIds: read.itemIds };
  }
}
