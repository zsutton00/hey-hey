import { toServiceId, type RepoMappingStore } from '../../../repo/index';
import type { ApiRuntime } from '../../../shared/runtime/clients/shared';
import type { ServerLogger } from '../../../server/logger';
import {
  TestRunServiceReader,
  readCitedRequirements,
  selectTestRunServices,
  type TestRunServiceNeeds,
} from '../../test-runner/test-run-services';

export interface TaskMonitorNodeServicesScope {
  readonly organizationId: string;
  readonly projectId: string;
  readonly nodeId: string;
  /** Services linked to the node's own work item. */
  readonly linkedServiceIds: readonly string[];
  /** The agent mode the node's kind fixes, such as `test_runner`. */
  readonly fixedAgentMode: string;
}

/** Chooses the repositories of a fixed-mode node, which asks nobody to pick a Service. */
export class TaskMonitorNodeServices {
  public constructor(
    private readonly dependencies: {
      readonly apiRuntime: ApiRuntime;
      readonly repoStore: Pick<RepoMappingStore, 'getBinding'>;
      readonly logger: ServerLogger;
    },
  ) {}

  /**
   * The same Services a single run of the item gets. A Test run gets only the Services it is
   * known to need, which may be none. Other modes get every active project Service bound on this
   * machine, with the item's own linked ones first so one of them is the launch Service.
   */
  public async resolve({
    organizationId,
    projectId,
    nodeId,
    linkedServiceIds,
    fixedAgentMode,
  }: TaskMonitorNodeServicesScope): Promise<readonly string[]> {
    const response = await this.dependencies.apiRuntime.clients.services.listServices({
      organizationId,
      projectId,
      status: 'ACTIVE',
    });
    const projectServiceIds = (response.data.data ?? []).map((service) => service.id);
    const bindings = await Promise.all(
      projectServiceIds.map((serviceId) =>
        this.dependencies.repoStore.getBinding(toServiceId(serviceId)),
      ),
    );
    const bound = projectServiceIds.filter((_serviceId, index) => bindings[index]);
    if (bound.length === 0) {
      this.dependencies.logger.warn('task_monitor.node.services.none_bound', {
        projectId,
        nodeId,
        projectServiceCount: projectServiceIds.length,
        reason: 'No active project Service is bound to a folder on this machine.',
      });
    }

    if (fixedAgentMode !== 'test_runner') {
      const linked = linkedServiceIds.filter((serviceId) => bound.includes(serviceId));
      return [...linked, ...bound.filter((serviceId) => !linked.includes(serviceId))];
    }

    const needs = await this.readTestNeeds(
      { organizationId, projectId, testId: nodeId },
      linkedServiceIds,
    );
    const serviceIds = selectTestRunServices(needs, bound, linkedServiceIds);
    const needed = needs
      ? [...needs.testedBy.map(({ testerId }) => testerId), ...needs.underTest]
      : linkedServiceIds;
    this.dependencies.logger.info('task_monitor.node.services.test_run', {
      projectId,
      nodeId,
      needsUnreadable: needs === null,
      serviceIds,
      unboundServiceIds: [...new Set(needed)].filter((serviceId) => !bound.includes(serviceId)),
      boundServiceCount: bound.length,
    });
    return serviceIds;
  }

  private async readTestNeeds(
    scope: { organizationId: string; projectId: string; testId: string },
    linkedServiceIds: readonly string[],
  ): Promise<TestRunServiceNeeds | null> {
    const { clients } = this.dependencies.apiRuntime;
    try {
      const response =
        await clients.tasks.organizationsOrganizationIdProjectsProjectIdTasksTaskIdGet({
          organizationId: scope.organizationId,
          projectId: scope.projectId,
          taskId: scope.testId,
        });
      const test = response.data.data;
      if (!test) {
        throw new Error('The Test was not returned.');
      }

      const reader = new TestRunServiceReader(clients, this.dependencies.logger);
      return await reader.read(scope, {
        serviceIds: linkedServiceIds,
        requirements: readCitedRequirements(test),
      });
    } catch (error) {
      this.dependencies.logger.warn('task_monitor.node.services.test_unreadable', {
        projectId: scope.projectId,
        nodeId: scope.testId,
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}
