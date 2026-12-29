import type { TaskResponseDto } from '@hey-hey/contracts/api/models';
import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { taskMonitorExecutionDefinitionJsonSchema } from '@hey-hey/contracts/agent-bridge/custom/task-monitor-contract.schema';
import {
  TaskSectionUpdateSource,
  UpdateTaskResultStatus,
  WorkStatus,
  TaskMonitorFollowUpState,
  WorkItemSectionRevisionConflictCode,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorFollowUp,
  type TaskMonitorFollowUpAddedEvidence,
  type TaskMonitorOperationEvidence,
  type TaskMonitorNodeFailureOutcome,
  type UpdateTaskDto,
} from '@hey-hey/contracts/api/models';
import type { ServerLogger } from './logger';
import type { PlatformAuthContext } from './platform-auth-context';
import { TaskMonitorPlanContext } from './task-monitor-plan-context';
import {
  TaskMonitorKind,
  TaskMonitorKindConfigurationError,
  resolveTaskMonitorKindConfiguration,
} from '../agents/task-monitor/kinds/task-monitor-kind';
import { TaskMonitorNodeResultReader } from '../agents/task-monitor/kinds/task-monitor-node-result-reader';
import type { TaskMonitorPlanGuidance } from '@hey-hey/contracts/agent-bridge';

const sectionSchema = z
  .object({
    key: z.string(),
    materializedMarkdown: z.string(),
    contentRevision: z.string().optional(),
  })
  .passthrough();

const serviceRelationSchema = z
  .object({
    serviceId: z.string().min(1),
  })
  .passthrough();

const workItemSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().min(1),
    type: z.string().min(1),
    organizationId: z.string().uuid(),
    projectId: z.string().uuid(),
    status: z.string().min(1).optional(),
    sections: z.array(sectionSchema).optional(),
    serviceRelations: z.array(serviceRelationSchema).optional(),
  })
  .passthrough();

type WorkItem = z.infer<typeof workItemSchema>;

const taskMonitorMutationResponseSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal(UpdateTaskResultStatus.Applied),
      task: workItemSchema,
    })
    .passthrough(),
  z
    .object({
      status: z.literal(UpdateTaskResultStatus.Pending),
      task: workItemSchema,
    })
    .passthrough(),
]);

type TaskMonitorMutationResponse = z.infer<typeof taskMonitorMutationResponseSchema>;

export interface TaskMonitorStartTask {
  id: string;
  name: string;
  type: string;
  description: string;
  acceptanceCriteria: string | null;
  status?: string;
  serviceIds: readonly string[];
}

export interface TaskMonitorStartMonitor {
  id: string;
  name: string;
  organizationId: string;
  projectId: string;
  status: string;
  definition: TaskMonitorExecutionDefinition;
}

export interface TaskMonitorHaltCommand {
  monitorId: string;
  organizationId: string;
  projectId: string;
  failureContext: string;
}

export type TaskMonitorCompletionResult =
  | { status: 'completed' }
  | { status: 'plan-changed'; monitor: TaskMonitorStartMonitor };

class TaskMonitorCompletionPlanChangedError extends Error {}

export interface TaskMonitorHaltResult {
  status: 'halted';
}

/** A follow-up as its recorder states it; saving sets the state and time. */
export type TaskMonitorFollowUpRecording = Omit<
  TaskMonitorFollowUp,
  'state' | 'recordedAt' | 'resolvedAt' | 'resolvedBy'
>;

/**
 * What the monitor found again: replacements for the follow-up's wording, and the evidence. The
 * update's identity is derived from its content, so a replay carries the same one.
 */
export interface TaskMonitorFollowUpUpdate {
  readonly updateId: string;
  readonly summary?: string;
  readonly whyNotBlocking?: string;
  readonly settledBy?: string;
  readonly evidence: TaskMonitorFollowUpAddedEvidence;
}

export type TaskMonitorFollowUpUpdateResult =
  | { status: 'updated' | 'unchanged'; followUp: TaskMonitorFollowUp }
  | { status: 'refused'; reason: string };

type FollowUpUpdateOutcome =
  | { status: 'updated'; followUp: TaskMonitorFollowUp }
  | { status: 'unchanged'; followUp: TaskMonitorFollowUp }
  | { status: 'refused'; reason: string };

/**
 * Applies an update to a saved follow-up. Only an OPEN one that points at no pending proposal
 * changes: the user decided on any other, or a proposal was drafted from its content. An update
 * whose identity the follow-up already lists was applied, so a replay changes nothing even after
 * a later update changed the wording. Evidence already added is not added again.
 */
const applyFollowUpUpdate = (
  saved: TaskMonitorFollowUp | undefined,
  followUpId: string,
  update: TaskMonitorFollowUpUpdate,
  now: string,
): FollowUpUpdateOutcome => {
  if (!saved) {
    return { status: 'refused', reason: `no follow-up "${followUpId}" is saved on the monitor` };
  }
  if (saved.state !== TaskMonitorFollowUpState.Open) {
    return {
      status: 'refused',
      reason: `follow-up "${followUpId}" is ${saved.state}: the user resolved it, so it cannot be updated`,
    };
  }
  if (saved.proposalId !== undefined) {
    return {
      status: 'refused',
      reason: `follow-up "${followUpId}" points at pending proposal ${saved.proposalId}, so it cannot be updated`,
    };
  }

  const updateIds = saved.updateIds ?? [];
  if (updateIds.includes(update.updateId)) {
    return { status: 'unchanged', followUp: saved };
  }

  const addedEvidence = saved.addedEvidence ?? [];
  const evidenceIsNew = !addedEvidence.some((entry) => isDeepStrictEqual(entry, update.evidence));
  const next: TaskMonitorFollowUp = {
    ...saved,
    summary: update.summary ?? saved.summary,
    whyNotBlocking: update.whyNotBlocking ?? saved.whyNotBlocking,
    settledBy: update.settledBy ?? saved.settledBy,
    addedEvidence: evidenceIsNew ? [...addedEvidence, update.evidence] : addedEvidence,
    updateIds: [...updateIds, update.updateId],
    updatedAt: now,
  };

  return { status: 'updated', followUp: next };
};

class FollowUpUpdateRefusedError extends Error {}

/** How often a definition write is reapplied when another writer got there first. */
const MAX_DEFINITION_WRITE_ATTEMPTS = 5;

const revisionConflictSchema = z.object({
  code: z.literal(WorkItemSectionRevisionConflictCode.WorkItemSectionRevisionConflict),
});

const isRevisionConflict = async (response: Response): Promise<boolean> => {
  if (response.status !== 409) return false;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  return revisionConflictSchema.safeParse(body).success;
};

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validateDefinition: ValidateFunction<TaskMonitorExecutionDefinition> = ajv.compile(
  taskMonitorExecutionDefinitionJsonSchema,
);

const requireOk = async (response: Response, action: string): Promise<void> => {
  if (response.ok) return;
  const body = (await response.text()).slice(0, 500);
  throw new Error(
    body.trim() ? `${action} failed (${String(response.status)}): ${body}` : `${action} failed.`,
  );
};

const parseWorkItem = (text: string): WorkItem => {
  if (!text.trim()) throw new Error('Work Items returned an empty response.');
  const payload: unknown = JSON.parse(text);
  const envelope = z.object({ data: workItemSchema }).safeParse(payload);
  if (envelope.success) return envelope.data.data;
  const direct = workItemSchema.safeParse(payload);
  if (direct.success) return direct.data;
  throw new Error('Work Items response did not match the generated task boundary.');
};

const parseTaskMonitorMutationResponse = (text: string): TaskMonitorMutationResponse => {
  if (!text.trim()) throw new Error('Task Monitor mutation returned an empty response.');
  const payload: unknown = JSON.parse(text);
  const envelope = z.object({ data: taskMonitorMutationResponseSchema }).safeParse(payload);
  if (envelope.success) return envelope.data.data;
  const direct = taskMonitorMutationResponseSchema.safeParse(payload);
  if (direct.success) return direct.data;
  throw new Error('Task Monitor mutation response did not match the generated task boundary.');
};

const readSection = (task: WorkItem, keys: readonly string[]): string | null => {
  const normalized = new Set(keys.map((key) => key.toLowerCase().replace(/[^a-z0-9]/gu, '')));
  const section = task.sections?.find((candidate) =>
    normalized.has(candidate.key.toLowerCase().replace(/[^a-z0-9]/gu, '')),
  );
  const value = section?.materializedMarkdown.trim();
  return value ?? null;
};

const formatValidationIssue = (issue: ErrorObject): string => {
  const missingProperty =
    issue.keyword === 'required' && typeof issue.params['missingProperty'] === 'string'
      ? issue.params['missingProperty']
      : null;
  const path = missingProperty
    ? `${issue.instancePath}/${missingProperty}`
    : issue.instancePath || '/';
  return `${path} ${issue.message ?? 'is invalid'}`;
};

const definitionFromMonitor = (
  monitor: WorkItem,
  logger: ServerLogger,
): { definition: TaskMonitorExecutionDefinition; migratedLegacyReviewMode: boolean } => {
  const section = monitor.sections?.find((candidate) => candidate.key === 'executionDefinition');
  if (!section) throw new Error('Task Monitor is missing its executionDefinition section.');
  const parsed: unknown = JSON.parse(section.materializedMarkdown);
  const legacyDefinition = z
    .object({
      launchPolicy: z
        .object({
          terminalSupervision: z.object({ mode: z.literal('SKIP_REVIEW') }).passthrough(),
        })
        .passthrough(),
    })
    .passthrough()
    .safeParse(parsed);
  const normalized: unknown = legacyDefinition.success
    ? {
        ...legacyDefinition.data,
        launchPolicy: {
          ...legacyDefinition.data.launchPolicy,
          terminalSupervision: {
            ...legacyDefinition.data.launchPolicy.terminalSupervision,
            mode: 'AGENT_DECIDES',
          },
        },
      }
    : parsed;
  if (!validateDefinition(normalized)) {
    const issues = (validateDefinition.errors ?? []).map(formatValidationIssue);
    logger.error('task_monitor.start.monitor.definition.invalid', {
      monitorId: monitor.id,
      issues,
    });
    throw new Error(
      `Task Monitor executionDefinition failed generated-contract validation: ${issues.join('; ')}`,
    );
  }
  return { definition: normalized, migratedLegacyReviewMode: legacyDefinition.success };
};

export interface TaskMonitorStartRuntimeDependencies {
  apiBaseUrl: string;
  fetchImpl: typeof fetch;
  authContext: PlatformAuthContext;
  logger: ServerLogger;
}

export class TaskMonitorStartRuntime {
  private readonly baseUrl: string;
  private readonly planContext: TaskMonitorPlanContext;
  private readonly nodeResults: TaskMonitorNodeResultReader;

  public constructor(private readonly dependencies: TaskMonitorStartRuntimeDependencies) {
    this.baseUrl = dependencies.apiBaseUrl.replace(/\/$/u, '');
    this.planContext = new TaskMonitorPlanContext(dependencies);
    this.nodeResults = new TaskMonitorNodeResultReader(dependencies);
  }

  /**
   * The kind a monitor runs: the entry of its project's effective TASK_MONITOR definition, as the
   * API resolves it, whose key the monitor recorded. Each call reads the definition afresh, so
   * monitors never share a kind by project, and a missing or unknown kind fails only its monitor.
   * State persisted before monitors recorded a key carries none (`kindKey: null`); the key is then
   * read from the monitor's own execution definition.
   */
  public async kindFor(scope: {
    organizationId: string;
    projectId: string;
    taskMonitorId: string;
    kindKey: string | null;
  }): Promise<TaskMonitorKind> {
    const kindKey =
      scope.kindKey ??
      (
        await this.readMonitor({
          organizationId: scope.organizationId,
          projectId: scope.projectId,
          monitorId: scope.taskMonitorId,
        })
      ).definition.kind;
    if (scope.kindKey === null) {
      this.dependencies.logger.debug('task_monitor.kind.key_read_from_monitor', {
        monitorId: scope.taskMonitorId,
        projectId: scope.projectId,
        kind: kindKey,
      });
    }

    const token = await this.dependencies.authContext.getAccessToken();
    try {
      const configuration = await resolveTaskMonitorKindConfiguration(this.dependencies, {
        ...scope,
        kindKey,
        accessToken: token,
      });
      this.dependencies.logger.debug('task_monitor.kind.resolved', {
        monitorId: scope.taskMonitorId,
        projectId: scope.projectId,
        kind: configuration.key,
        start: configuration.start.type,
        done: configuration.done.type,
        supervision: configuration.supervision.type,
      });
      return new TaskMonitorKind(
        {
          runtime: this,
          authContext: this.dependencies.authContext,
          apiBaseUrl: this.dependencies.apiBaseUrl,
          fetchImpl: this.dependencies.fetchImpl,
          logger: this.dependencies.logger,
          results: this.nodeResults,
          monitorId: scope.taskMonitorId,
        },
        configuration,
      );
    } catch (error) {
      if (error instanceof TaskMonitorKindConfigurationError) {
        this.dependencies.logger.error('task_monitor.kind.configuration_invalid', {
          monitorId: scope.taskMonitorId,
          projectId: scope.projectId,
          kind: kindKey,
          reason: error.message,
        });
      }
      throw error;
    }
  }

  public async resolvePlanContext(input: {
    organizationId: string;
    projectId: string;
    taskId: string;
  }): Promise<TaskMonitorPlanGuidance | null> {
    const accessToken = await this.dependencies.authContext.getAccessToken();
    return this.planContext.resolve({ ...input, accessToken });
  }

  public async completeMonitor(
    monitor: TaskMonitorStartMonitor,
  ): Promise<TaskMonitorCompletionResult> {
    if (monitor.definition.executionPlan.some((node) => node.outcome)) {
      throw new Error('A monitor with failed or blocked nodes cannot be completed.');
    }
    if (monitor.status !== WorkStatus.Completed) {
      try {
        await this.persistMonitorStatus({
          monitor,
          status: WorkStatus.Completed,
          reason: 'Complete Task Monitor after every selected operation is satisfied.',
          expectedMonitorExecutionPlan: monitor.definition.executionPlan,
        });
      } catch (error) {
        if (!(error instanceof TaskMonitorCompletionPlanChangedError)) {
          throw error;
        }
        this.dependencies.logger.info('task_monitor.completion.plan_changed', {
          monitorId: monitor.id,
        });
        const latest = await this.readMonitor({
          monitorId: monitor.id,
          organizationId: monitor.organizationId,
          projectId: monitor.projectId,
        });
        return latest.status === WorkStatus.Completed
          ? { status: 'completed' }
          : { status: 'plan-changed', monitor: latest };
      }
    }
    this.dependencies.logger.info('task_monitor.completion.completed', {
      monitorId: monitor.id,
      status: WorkStatus.Completed,
    });
    return { status: 'completed' };
  }

  public async haltMonitor(command: TaskMonitorHaltCommand): Promise<TaskMonitorHaltResult> {
    const monitor = await this.readMonitor(command);
    if (monitor.status !== WorkStatus.Completed && monitor.status !== WorkStatus.OnHold) {
      await this.persistHalt({ monitor, failureContext: command.failureContext });
    }
    this.dependencies.logger.info('task_monitor.halt.completed', {
      monitorId: command.monitorId,
      status: WorkStatus.OnHold,
    });
    return { status: 'halted' };
  }

  private buildUrl(organizationId: string, projectId: string, taskId: string): string {
    return (
      `${this.baseUrl}/organizations/${encodeURIComponent(organizationId)}` +
      `/projects/${encodeURIComponent(projectId)}/work-items/${encodeURIComponent(taskId)}`
    );
  }

  /*
   * SECURITY/PRODUCT BOUNDARY: Task Monitor runtime mutations must be auto-applied by the API's
   * user-source TASK_MONITOR governance rule. The runtime must never approve a returned proposal,
   * expose proposal approval to an agent, or accept an agent-selected proposal ID.
   *
   * Creating a Task Monitor is the user's authorization for its runtime to maintain that exact
   * monitor and its selected Tasks. A PENDING result means API policy did not recognize that
   * authorization and is a hard integration failure; it is not permission for the CLI to bypass
   * governance. Keep this check private to Task Monitor owner mutations.
   */
  private requireAppliedTaskMonitorMutation(
    organizationId: string,
    projectId: string,
    targetEntityId: string,
    mutation: TaskMonitorMutationResponse,
  ): void {
    if (
      mutation.task.id !== targetEntityId ||
      mutation.task.organizationId !== organizationId ||
      mutation.task.projectId !== projectId
    ) {
      throw new Error('Task Monitor mutation response did not match the authorized target scope.');
    }
    if (mutation.status === UpdateTaskResultStatus.Pending) {
      this.dependencies.logger.error('task_monitor.internal_mutation.unexpected_pending', {
        organizationId,
        projectId,
        targetEntityId,
      });
      throw new Error(
        'Task Monitor mutation remained pending instead of auto-applying under API governance.',
      );
    }
    this.dependencies.logger.debug('task_monitor.internal_mutation.applied', {
      targetEntityId,
    });
  }

  private async readWorkItem(
    organizationId: string,
    projectId: string,
    taskId: string,
  ): Promise<WorkItem> {
    const token = await this.dependencies.authContext.getAccessToken();
    const response = await this.dependencies.fetchImpl(
      `${this.buildUrl(organizationId, projectId, taskId)}?includeServiceRelations=true`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    await requireOk(response, 'Work item read');
    const workItem = parseWorkItem(await response.text());
    if (
      workItem.id !== taskId ||
      workItem.organizationId !== organizationId ||
      workItem.projectId !== projectId
    ) {
      throw new Error('Work item identity or ownership did not match the command context.');
    }
    return workItem;
  }

  public async readMonitor(input: {
    organizationId: string;
    projectId: string;
    monitorId: string;
  }): Promise<TaskMonitorStartMonitor> {
    this.dependencies.logger.debug('task_monitor.start.monitor.read.started', input);
    const snapshot = await this.readMonitorSnapshot(input);
    let result = snapshot.monitor;
    if (snapshot.migratedLegacyReviewMode) {
      this.dependencies.logger.info('task_monitor.start.monitor.review_mode.migration.started', {
        monitorId: result.id,
        from: 'SKIP_REVIEW',
        to: 'AGENT_DECIDES',
      });
      // The fresh read inside persistDefinition applies the same migration.
      result = await this.persistDefinition(
        result,
        (current) => current,
        'Migrate legacy Task Monitor Review mode to Agent decides before continuing.',
      );
      this.dependencies.logger.info('task_monitor.start.monitor.review_mode.migration.completed', {
        monitorId: result.id,
        mode: result.definition.launchPolicy.terminalSupervision.mode,
      });
    }
    this.dependencies.logger.debug('task_monitor.start.monitor.read.completed', {
      monitorId: result.id,
      cursor: result.definition.cursor,
      status: result.status,
      executionPlanLength: result.definition.executionPlan.length,
    });
    return result;
  }

  private async readMonitorSnapshot(input: {
    organizationId: string;
    projectId: string;
    monitorId: string;
  }): Promise<{
    monitor: TaskMonitorStartMonitor;
    migratedLegacyReviewMode: boolean;
    definitionRevision: string | undefined;
  }> {
    const monitor = await this.readWorkItem(input.organizationId, input.projectId, input.monitorId);
    if (monitor.type !== 'TASK_MONITOR') throw new Error('Command target is not a Task Monitor.');
    if (monitor.status === undefined) {
      throw new Error('Task Monitor is missing its canonical status.');
    }
    const parsedDefinition = definitionFromMonitor(monitor, this.dependencies.logger);
    return {
      monitor: {
        id: monitor.id,
        name: monitor.name,
        organizationId: monitor.organizationId,
        projectId: monitor.projectId,
        status: monitor.status,
        definition: parsedDefinition.definition,
      },
      migratedLegacyReviewMode: parsedDefinition.migratedLegacyReviewMode,
      definitionRevision: monitor.sections?.find((section) => section.key === 'executionDefinition')
        ?.contentRevision,
    };
  }

  public async readNodeItem(input: {
    organizationId: string;
    projectId: string;
    taskId: string;
    taskProjection?: boolean;
  }): Promise<TaskMonitorStartTask> {
    const task = await this.readWorkItem(input.organizationId, input.projectId, input.taskId);
    const taskDescription = readSection(task, ['description']);
    if (input.taskProjection && !taskDescription) {
      throw new Error(`Selected task "${task.name}" is missing its description.`);
    }
    const description = input.taskProjection
      ? taskDescription
      : (task.sections ?? [])
          .map((section) => `## ${section.key}\n${section.materializedMarkdown}`)
          .join('\n\n');

    return {
      id: task.id,
      name: task.name,
      type: task.type,
      description: description ?? '',
      acceptanceCriteria: readSection(task, ['acceptanceCriteria', 'acceptance_criteria']),
      ...(task.status === undefined ? {} : { status: task.status }),
      serviceIds: [...new Set((task.serviceRelations ?? []).map((relation) => relation.serviceId))],
    };
  }

  public async readTask(input: {
    organizationId: string;
    projectId: string;
    taskId: string;
  }): Promise<TaskMonitorStartTask> {
    const task = await this.readNodeItem({ ...input, taskProjection: true });
    if (!task.description) {
      throw new Error(`Selected task "${task.name}" is missing its description.`);
    }
    return task;
  }

  public async persistOperationEvidence(input: {
    organizationId: string;
    projectId: string;
    monitorId: string;
    nodeId: string;
    agentSessionId: string;
    evidence: TaskMonitorOperationEvidence | null;
  }): Promise<void> {
    await this.persistDefinition(
      { id: input.monitorId, organizationId: input.organizationId, projectId: input.projectId },
      (current) => {
        const entry = current.executionPlan[current.cursor];
        if (entry?.taskId !== input.nodeId || entry.agentSessionId !== input.agentSessionId) {
          throw new Error('Operation result no longer matches the canonical cursor and session.');
        }
        return {
          ...current,
          executionPlan: current.executionPlan.map((node, index) => {
            if (index !== current.cursor) {
              return node;
            }
            const { operationEvidence: _prior, ...rest } = node;
            return input.evidence ? { ...rest, operationEvidence: input.evidence } : rest;
          }),
        };
      },
      'Record scoped Task Monitor operation evidence and coordinator admission.',
    );
  }

  public async persistTaskStatus({
    organizationId,
    projectId,
    task,
    status,
  }: {
    organizationId: string;
    projectId: string;
    task: TaskMonitorStartTask;
    status: WorkStatus;
  }): Promise<TaskMonitorStartTask> {
    const token = await this.dependencies.authContext.getAccessToken();
    const response = await this.dependencies.fetchImpl(
      this.buildUrl(organizationId, projectId, task.id),
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          status,
          reason: 'Start selected Task Monitor work for coding-session launch.',
        }),
      },
    );
    await requireOk(response, `Task Monitor selected-task ${status} update`);
    const mutation = parseTaskMonitorMutationResponse(await response.text());
    this.requireAppliedTaskMonitorMutation(organizationId, projectId, task.id, mutation);
    return { ...task, status };
  }

  public async persistMonitorActive({
    monitor,
  }: {
    monitor: TaskMonitorStartMonitor;
  }): Promise<TaskMonitorStartMonitor> {
    return this.persistMonitorStatus({
      monitor,
      status: WorkStatus.Active,
      reason: 'Activate Task Monitor work item for its first selected-work launch.',
    });
  }

  public async persistMonitorStatus({
    monitor,
    status,
    reason,
    expectedMonitorExecutionPlan,
  }: {
    monitor: TaskMonitorStartMonitor;
    status: TaskResponseDto['status'];
    reason: string;
    expectedMonitorExecutionPlan?: UpdateTaskDto['expectedMonitorExecutionPlan'];
  }): Promise<TaskMonitorStartMonitor> {
    const token = await this.dependencies.authContext.getAccessToken();
    const response = await this.dependencies.fetchImpl(
      this.buildUrl(monitor.organizationId, monitor.projectId, monitor.id),
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          status,
          reason,
          ...(expectedMonitorExecutionPlan === undefined ? {} : { expectedMonitorExecutionPlan }),
        } satisfies UpdateTaskDto),
      },
    );
    if (expectedMonitorExecutionPlan !== undefined && response.status === 409) {
      const body: unknown = await response
        .clone()
        .json()
        .catch((error: unknown) => {
          this.dependencies.logger.debug('task_monitor.completion.conflict_response_invalid', {
            monitorId: monitor.id,
            reason: error instanceof Error ? error.message : String(error),
          });
          return null;
        });
      const conflict = z
        .object({ code: z.literal('MONITOR_COMPLETION_PLAN_CHANGED') })
        .safeParse(body);
      if (conflict.success) {
        throw new TaskMonitorCompletionPlanChangedError(conflict.data.code);
      }
    }
    await requireOk(response, `Task Monitor work-item ${status} update`);
    const mutation = parseTaskMonitorMutationResponse(await response.text());
    this.requireAppliedTaskMonitorMutation(
      monitor.organizationId,
      monitor.projectId,
      monitor.id,
      mutation,
    );
    return { ...monitor, status };
  }

  /**
   * Saves a follow-up on the monitor and resolves once the API has confirmed it.
   * A follow-up already saved under the same id is returned as stored, without
   * writing, so a replay never reopens one the user resolved.
   */
  public async recordFollowUp(
    monitor: Pick<TaskMonitorStartMonitor, 'id' | 'organizationId' | 'projectId'>,
    followUp: TaskMonitorFollowUpRecording,
  ): Promise<TaskMonitorFollowUp> {
    const findSaved = (
      definition: TaskMonitorExecutionDefinition,
    ): TaskMonitorFollowUp | undefined =>
      definition.followUps?.find((candidate) => candidate.id === followUp.id);
    const { monitor: current } = await this.readMonitorSnapshot({
      organizationId: monitor.organizationId,
      projectId: monitor.projectId,
      monitorId: monitor.id,
    });
    const alreadySaved = findSaved(current.definition);
    if (alreadySaved) return alreadySaved;

    const recorded: TaskMonitorFollowUp = {
      ...followUp,
      state: TaskMonitorFollowUpState.Open,
      recordedAt: new Date().toISOString(),
    };
    const persisted = await this.persistDefinition(
      monitor,
      (definition) =>
        findSaved(definition)
          ? definition
          : { ...definition, followUps: [...(definition.followUps ?? []), recorded] },
      'Record a Task Monitor follow-up for the user.',
    );
    this.dependencies.logger.info('task_monitor.follow_up.recorded', {
      monitorId: monitor.id,
      followUpId: followUp.id,
    });
    return findSaved(persisted.definition) ?? recorded;
  }

  /**
   * Updates a saved follow-up and resolves once the API has confirmed it. A follow-up the user
   * resolved, or one pointing at a pending proposal, is refused, including when that happens
   * between this read and the save: the save then conflicts, the fresh read refuses, and the
   * user's change stands. Replaying an applied update writes nothing.
   */
  public async updateFollowUp(
    monitor: Pick<TaskMonitorStartMonitor, 'id' | 'organizationId' | 'projectId'>,
    followUpId: string,
    update: TaskMonitorFollowUpUpdate,
  ): Promise<TaskMonitorFollowUpUpdateResult> {
    const now = new Date().toISOString();
    const find = (definition: TaskMonitorExecutionDefinition) =>
      definition.followUps?.find((candidate) => candidate.id === followUpId);
    const refuse = (reason: string): TaskMonitorFollowUpUpdateResult => {
      this.dependencies.logger.warn('task_monitor.follow_up.update_refused', {
        monitorId: monitor.id,
        followUpId,
        reason,
      });
      return { status: 'refused', reason };
    };

    const { monitor: current } = await this.readMonitorSnapshot({
      organizationId: monitor.organizationId,
      projectId: monitor.projectId,
      monitorId: monitor.id,
    });
    const first = applyFollowUpUpdate(find(current.definition), followUpId, update, now);
    if (first.status === 'refused') {
      return refuse(first.reason);
    }
    if (first.status === 'unchanged') {
      return first;
    }

    let updated: TaskMonitorFollowUp | undefined;
    try {
      await this.persistDefinition(
        monitor,
        (definition) => {
          const outcome = applyFollowUpUpdate(find(definition), followUpId, update, now);
          if (outcome.status === 'refused') {
            throw new FollowUpUpdateRefusedError(outcome.reason);
          }
          updated = outcome.followUp;
          if (outcome.status === 'unchanged') {
            return definition;
          }
          return {
            ...definition,
            followUps: (definition.followUps ?? []).map((candidate) =>
              candidate.id === followUpId ? outcome.followUp : candidate,
            ),
          };
        },
        'Update a Task Monitor follow-up with what the monitor found again.',
      );
    } catch (error) {
      if (error instanceof FollowUpUpdateRefusedError) {
        return refuse(error.message);
      }
      throw error;
    }
    if (!updated) {
      throw new Error(`Task Monitor follow-up ${followUpId} update produced no follow-up.`);
    }

    this.dependencies.logger.info('task_monitor.follow_up.updated', {
      monitorId: monitor.id,
      followUpId,
      updateId: update.updateId,
      sourceTaskId: update.evidence.sourceTaskId,
    });
    return { status: 'updated', followUp: updated };
  }

  /**
   * Every writer saves the whole execution definition, so each write names the
   * revision it was based on. When another writer saved first (for example the
   * user resolving a follow-up), the API refuses it and the change is reapplied
   * to a fresh read.
   */
  private async persistDefinition(
    target: Pick<TaskMonitorStartMonitor, 'id' | 'organizationId' | 'projectId'>,
    change: (current: TaskMonitorExecutionDefinition) => TaskMonitorExecutionDefinition,
    reason: string,
  ): Promise<TaskMonitorStartMonitor> {
    for (let attempt = 1; attempt <= MAX_DEFINITION_WRITE_ATTEMPTS; attempt += 1) {
      const { monitor, definitionRevision } = await this.readMonitorSnapshot({
        organizationId: target.organizationId,
        projectId: target.projectId,
        monitorId: target.id,
      });
      const definition = change(monitor.definition);
      if (!validateDefinition(definition)) {
        throw new Error('Refusing to persist an invalid Task Monitor execution definition.');
      }
      const token = await this.dependencies.authContext.getAccessToken();
      const response = await this.dependencies.fetchImpl(
        this.buildUrl(monitor.organizationId, monitor.projectId, monitor.id),
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sections: [
              {
                key: 'executionDefinition',
                content: definition,
                expectedContentRevision: definitionRevision,
              },
            ],
            sectionUpdateSource: TaskSectionUpdateSource.AgentSuggested,
            reason,
          }),
        },
      );
      if (await isRevisionConflict(response)) {
        this.dependencies.logger.warn('task_monitor.definition.write.revision_conflict', {
          monitorId: monitor.id,
          code: WorkItemSectionRevisionConflictCode.WorkItemSectionRevisionConflict,
          attempt,
        });
        continue;
      }
      await requireOk(response, 'Task Monitor execution-definition update');
      const mutation = parseTaskMonitorMutationResponse(await response.text());
      this.requireAppliedTaskMonitorMutation(
        monitor.organizationId,
        monitor.projectId,
        monitor.id,
        mutation,
      );
      return { ...monitor, definition };
    }
    throw new Error(
      `Task Monitor execution-definition update failed: ${WorkItemSectionRevisionConflictCode.WorkItemSectionRevisionConflict} on all ${String(MAX_DEFINITION_WRITE_ATTEMPTS)} attempts, because the monitor kept changing between read and save.`,
    );
  }

  public persistNodeFailure(
    monitor: TaskMonitorStartMonitor,
    taskId: string,
    reason: string,
    /**
     * SETUP_NEEDED records that the Service the node checks has no working setup, NOT_RUN that
     * something else stopped it before it ran.
     */
    status: 'FAILED' | 'SETUP_NEEDED' | 'NOT_RUN' = 'FAILED',
    /** For NOT_RUN, what the person can do so the node can run. */
    step?: string,
  ): Promise<TaskMonitorStartMonitor> {
    return this.persistDefinition(
      monitor,
      (current) => {
        const cursor = current.executionPlan.findIndex((node) => node.taskId === taskId);
        if (cursor < current.cursor) {
          throw new Error('The node failure no longer matches the selected monitor node.');
        }
        const outcome: TaskMonitorNodeFailureOutcome =
          status === 'NOT_RUN' && step ? { status, reason, step } : { status, reason };
        return {
          ...current,
          cursor,
          executionPlan: current.executionPlan.map((entry) =>
            entry.taskId === taskId ? { ...entry, outcome } : entry,
          ),
        };
      },
      {
        FAILED: 'Record the selected monitor node failure.',
        SETUP_NEEDED: 'Record that the selected monitor node needs setup.',
        NOT_RUN: 'Record that the selected monitor node did not run.',
      }[status],
    );
  }

  public persistFailureProgress(
    monitor: Pick<TaskMonitorStartMonitor, 'id' | 'organizationId' | 'projectId'>,
    outcomes: ReadonlyMap<string, TaskMonitorNodeFailureOutcome>,
    cursor: number,
  ): Promise<TaskMonitorStartMonitor> {
    return this.persistDefinition(
      monitor,
      (current) => ({
        ...current,
        cursor,
        executionPlan: current.executionPlan.map((node) => {
          const outcome = outcomes.get(node.taskId);
          return outcome ? { ...node, outcome } : node;
        }),
      }),
      'Advance the monitor past failed and blocked work.',
    );
  }

  public retryFailedNode(
    monitor: Pick<TaskMonitorStartMonitor, 'id' | 'organizationId' | 'projectId'>,
    taskId: string,
  ): Promise<TaskMonitorStartMonitor> {
    return this.persistDefinition(
      monitor,
      (current) => {
        const cursor = current.executionPlan.findIndex((node) => node.taskId === taskId);
        const selected = current.executionPlan[cursor];
        if (
          current.cursor === cursor &&
          selected &&
          !selected.outcome &&
          !selected.agentSessionId
        ) {
          return current;
        }
        if (
          selected?.outcome?.status !== 'FAILED' ||
          current.cursor !== current.executionPlan.length
        ) {
          throw new Error('The requested node is no longer failed in an exhausted monitor.');
        }
        this.dependencies.logger.info('task_monitor.node.retry', {
          monitorId: monitor.id,
          taskId,
          reason: selected.outcome.reason,
        });
        return {
          ...current,
          cursor,
          executionPlan: current.executionPlan.map((node) => {
            if (node.taskId === taskId) {
              const { outcome: _outcome, operationEvidence: _evidence, ...entry } = node;
              return { ...entry, agentSessionId: null };
            }
            if (node.outcome?.status === 'BLOCKED' && node.outcome.failedTaskId === taskId) {
              const { outcome: _outcome, ...entry } = node;
              return entry;
            }
            return node;
          }),
        };
      },
      'Retry a failed monitor node at the user’s request.',
    );
  }

  public async persistCursor({
    monitor,
    cursor,
  }: {
    monitor: TaskMonitorStartMonitor;
    cursor: number;
  }): Promise<TaskMonitorStartMonitor> {
    const persisted = await this.persistDefinition(
      monitor,
      (current) => ({ ...current, cursor }),
      'Advance Task Monitor cursor past a satisfied operation.',
    );
    this.dependencies.logger.info('task_monitor.start.cursor.advance.completed', {
      monitorId: monitor.id,
      cursor,
    });
    return persisted;
  }

  public async persistLaunch({
    monitor,
    planIndex,
    agentSessionId,
  }: {
    monitor: TaskMonitorStartMonitor;
    planIndex: number;
    agentSessionId: string;
  }): Promise<TaskMonitorStartMonitor> {
    const expectedTaskId = monitor.definition.executionPlan[planIndex]?.taskId;
    return this.persistDefinition(
      monitor,
      (current) => {
        const entry = current.executionPlan[planIndex];
        if (!entry || entry.taskId !== expectedTaskId) {
          throw new Error('Task Monitor launch persistence target no longer matches.');
        }
        if (entry.agentSessionId && entry.agentSessionId !== agentSessionId) {
          throw new Error(
            'Task Monitor launch persistence conflicts with an existing Agent Session.',
          );
        }
        return {
          ...current,
          executionPlan: current.executionPlan.map((entry, index) => {
            if (index !== planIndex) {
              return entry;
            }
            const { operationEvidence: _prior, ...rest } = entry;
            return { ...rest, agentSessionId };
          }),
        };
      },
      'Record the Coding Agent Session launched for the current Task Monitor entry.',
    );
  }

  public persistHalt({
    monitor,
    failureContext,
  }: {
    monitor: TaskMonitorStartMonitor;
    failureContext: string;
  }): Promise<TaskMonitorStartMonitor> {
    return this.persistMonitorStatus({
      monitor,
      status: WorkStatus.OnHold,
      reason: `Halt Task Monitor supervision: ${failureContext}`,
    });
  }
}
