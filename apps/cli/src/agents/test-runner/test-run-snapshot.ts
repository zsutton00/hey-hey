import { createHash } from 'node:crypto';
import { TasksApi } from '@hey-hey/contracts/api';
import { Configuration } from '@hey-hey/contracts/api/configuration';
import type { TestRunFreshness } from '@hey-hey/contracts/api/models';
import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import type { TestSnapshot } from './test-run-progress';
import { readCitedRequirements } from './test-run-services';

export const testRunnerApiConfiguration = (
  deps: Pick<PromptTypeHandlerDeps, 'apiBaseUrl' | 'auth' | 'fetchImpl'>,
): Configuration =>
  new Configuration({
    accessToken: () => deps.auth.getAccessToken(),
    basePath: deps.apiBaseUrl,
    baseOptions: { adapter: 'fetch', env: { fetch: deps.fetchImpl } },
  });

/** The Test as it is now, with the check of whether it or its script is behind. */
export type CurrentTest = Omit<
  TestSnapshot,
  'freshness' | 'guidance' | 'ranAnyway' | 'regenerate'
> & {
  freshness: TestRunFreshness;
};

/** Reads the Test a run is about to use, so its report names the version that ran. */
export async function readCurrentTest(
  api: TasksApi,
  { organizationId, projectId, taskId }: Record<'organizationId' | 'projectId' | 'taskId', string>,
): Promise<CurrentTest> {
  const response = await api.organizationsOrganizationIdProjectsProjectIdTasksTaskIdGet({
    organizationId,
    projectId,
    taskId,
    includeServiceRelations: true,
  });
  const task = response.data.data;
  if (task?.projectId !== projectId || task.isTestSuite !== false || task.archivedAt) {
    throw new Error('Only a leaf Test in this project can run.');
  }
  if (!task.updatedAt) {
    throw new Error('The Test has no recorded version.');
  }

  const getSection = (key: string) =>
    task.sections?.find((section) => section.key === key)?.materializedMarkdown ?? '';
  const requirements = readCitedRequirements(task);
  const comparison = await api.getTestRunFreshness({
    organizationId,
    projectId,
    workItemId: taskId,
  });
  const freshness = comparison.data.data;
  const steps = getSection('steps');
  const expectedOutcome = getSection('expectedOutcome');
  const goal = getSection('goal');
  const assumptions = getSection('assumptions');

  // Must match the API's testWordingFingerprint: the goal is never part of it.
  const wording = assumptions.trim()
    ? [steps, expectedOutcome, assumptions]
    : [steps, expectedOutcome];
  const digest = 'sha256:' + createHash('sha256').update(JSON.stringify(wording)).digest('hex');
  if (digest !== freshness?.wordingFingerprint) {
    throw new Error('Test wording changed during the pre-run check. Check again before running.');
  }

  return {
    testId: task.id,
    testVersion: task.updatedAt,
    freshness,
    name: task.name,
    steps,
    expectedOutcome,
    ...(goal.trim() ? { goal } : {}),
    ...(assumptions.trim() ? { assumptions } : {}),
    requirements,
    linkedServiceIds: (task.serviceRelations ?? []).map(({ serviceId }) => serviceId),
  };
}

type Freshness = Pick<TestRunFreshness, 'wordingFingerprint' | 'changedItems' | 'scriptState'>;
type ChangedItem = Freshness['changedItems'][number]['item'];

const isScriptBehind = ({ scriptState }: Pick<Freshness, 'scriptState'>): boolean =>
  scriptState === 'OLDER' || scriptState === 'UNKNOWN';

/** Whether what the Test checks changed, or its script came from other or unknown wording. */
export const isBehind = (freshness: Freshness): boolean =>
  freshness.changedItems.length > 0 || isScriptBehind(freshness);

const itemKey = (item: ChangedItem): string =>
  'requirementId' in item
    ? `${item.featureId}:${item.requirementId}`
    : `${item.itemId}:${item.part}`;

/**
 * Whether the person already chose to run with everything that is behind now. Compared item by item,
 * because the comparison's revision also changes each time a report names the script that ran.
 */
export function alreadyAccepted(
  { freshness: accepted, ranAnyway, regenerate }: TestSnapshot,
  current: Freshness,
): boolean {
  if (!accepted || (!ranAnyway && !regenerate)) {
    return false;
  }
  const acceptedItems = new Set(accepted.changedItems.map(({ item }) => itemKey(item)));
  const scriptAccepted =
    !isScriptBehind(current) ||
    (Boolean(ranAnyway) &&
      isScriptBehind(accepted) &&
      accepted.wordingFingerprint === current.wordingFingerprint);
  return (
    scriptAccepted && current.changedItems.every(({ item }) => acceptedItems.has(itemKey(item)))
  );
}
