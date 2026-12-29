import type { AgentEdgeClientService } from '../../services/agent-edge-client.service';
import { DomainEventPublisher } from '../../core/events/domain-event-publisher';
import { OutboxStore } from '../../services/outbox-store.service';
import { ProjectAccessService } from '../../auth/services/project-access.service';
import { PendingEdgeService } from '../../services/proposal/pending-edge.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { ProjectApprovalPolicyService } from '../../services/proposal/project-approval-policy.service';
import { ProjectApprovalPolicyStore } from '../../services/proposal/project-approval-policy.store';
import { ProjectApprovalPolicyValidation } from '../../services/proposal/project-approval-policy.validation';
import { ProposalApprovalService } from '../../services/proposal/proposal-approval.service';
import { ProposalReconciliationAdapterService } from '../../services/proposal/proposal-reconciliation-adapter.service';
import { ProposalReconciliationGroupService } from '../../services/proposal/proposal-reconciliation-group.service';
import { ProposalReconciliationService } from '../../services/proposal/proposal-reconciliation.service';
import { ProposalService } from '../../services/proposal/proposal.service';
import { ProposalValidationEngine } from '../../services/proposal/proposal-validation.engine';
import { TaskService } from '../../services/tasks/task.service';
import { WorkItemChangeSetMaterializerService } from '../../services/proposal/work-item-change-set-materializer.service';
import { WorkItemChangeSetProjectorService } from '../../services/proposal/work-item-change-set-projector.service';
import { WorkItemGraphParticipationComposer } from '../../services/tasks/work-item-graph-participation';
import { WorkItemParentageValidator } from '../../services/tasks/work-item-parentage-validator.service';
import { WorkItemTypeLifecycleService } from '../../services/tasks/work-item-type-lifecycle.service';
import { WorkItemTypeRegistryService } from '../../services/tasks/work-item-type-registry.service';

/**
 * Proposal creation and approval over a real database. Graph is the one
 * service boundary the caller supplies.
 */
export async function createProposalApprovalStack(
  prisma: PrismaService,
  graph: AgentEdgeClientService,
): Promise<{
  tasks: TaskService;
  proposals: ProposalService;
  approval: ProposalApprovalService;
  registry: WorkItemTypeRegistryService;
}> {
  // Mention lookup is another service; everything but Graph is real.
  const mentions = {
    extractAndValidate: async () => [],
    extractMentionTokens: () => [],
    validateMentions: async () => [],
  } as never;
  const modules = { get: (): TaskService => tasks } as never;
  const token = () => 'test-service-token';
  const unused = {} as never;

  const registry = new WorkItemTypeRegistryService(prisma, {
    subscribe: async () => undefined,
    publish: async () => undefined,
  } as never);
  await registry.refresh();
  const parentage = new WorkItemParentageValidator(registry);
  const events = new DomainEventPublisher(new OutboxStore(prisma));
  const tasks: TaskService = new TaskService(
    prisma,
    events,
    unused,
    { rollUp: async () => [] } as never,
    unused,
    graph,
    registry,
    parentage,
    new WorkItemGraphParticipationComposer(prisma, graph),
  );
  const reconciliation = new ProposalReconciliationService(
    new ProposalReconciliationAdapterService(registry, modules),
    graph,
    token,
  );
  const projector = new WorkItemChangeSetProjectorService(
    prisma,
    registry,
    parentage,
    graph,
    token,
  );
  const pending = new PendingEdgeService(prisma, graph, tasks, token);
  const materializer = new WorkItemChangeSetMaterializerService(
    prisma,
    projector,
    tasks,
    graph,
    events,
    token,
    reconciliation,
    registry,
    pending,
    mentions,
  );
  const policy = new ProjectApprovalPolicyService(
    new ProjectApprovalPolicyStore(prisma),
    new ProjectApprovalPolicyValidation(registry),
  );
  const access = new ProjectAccessService(prisma);
  const approval = new ProposalApprovalService(
    prisma,
    events,
    tasks,
    registry,
    new WorkItemTypeLifecycleService(registry),
    unused,
    unused,
    unused,
    unused,
    unused,
    pending,
    materializer,
    mentions,
    policy,
    access,
    reconciliation,
  );
  const proposals = new ProposalService(
    prisma,
    new ProposalValidationEngine(prisma, registry, parentage, projector),
    projector,
    approval,
    pending,
    policy,
    registry,
    access,
    reconciliation,
    new ProposalReconciliationGroupService(prisma, modules),
  );
  return { tasks, proposals, approval, registry };
}
