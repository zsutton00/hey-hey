import { toServiceId, type RepoMappingStore } from '../../../repo/index';
import type { ApiRuntime } from '../../../shared/runtime/clients/shared';
import type { ServerLogger } from '../../../server/logger';

export interface TaskMonitorNodeServicesScope {
  readonly organizationId: string;
  readonly projectId: string;
  readonly nodeId: string;
  /** Services linked to the node's own work item. */
  readonly linkedServiceIds: readonly string[];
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
   * The same Services a single run of the item gets: every active project Service bound on this
   * machine, with the item's own linked ones first so one of them is the launch Service.
   */
  public async resolve({
    organizationId,
    projectId,
    nodeId,
    linkedServiceIds,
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

    const linked = linkedServiceIds.filter((serviceId) => bound.includes(serviceId));
    return [...linked, ...bound.filter((serviceId) => !linked.includes(serviceId))];
  }
}
