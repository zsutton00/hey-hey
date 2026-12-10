import { z } from 'zod/v4';
import { TasksApi } from '@hey-hey/contracts/api';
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

  constructor(
    private readonly scope: TestAuthoringScope,
    private readonly deps: TestAuthoringDeps,
  ) {
    this.tasks = new TasksApi(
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
      requirements: records.map(({ id, statement, group }) => ({ id, statement, group })),
    };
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
