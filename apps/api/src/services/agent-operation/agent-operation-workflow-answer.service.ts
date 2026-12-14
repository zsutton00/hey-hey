import { resolveRepositoryImportFlowIdentity } from '../../workflows/repository-import-legacy-compatibility';
import { isLocalRepositoryImportExecutionOwner } from '../workflows/repository-import-execution-owner';
import { isLocalApplication } from '../../deployment-environment';
import {
  isSerializableWorkflowState,
  WorkflowStep,
} from '../../workflows/conversation-workflow-state';
import {
  PLAN_SHAPING_NODES,
  REPOSITORY_IMPORT_NODES,
} from '../../flows/constants';
import {
  WorkflowName,
  WorkflowReviewAction,
} from '@hey-hey/contracts/api/models';
import {
  CodingPlanWorkflowAnswerSchema,
  ImplementationReadinessDismissWorkflowAnswerSchema,
  PlanShapingFeatureSyncReviewDismissedWorkflowAnswerSchema,
  PlanShapingFeatureSyncReviewRefineWorkflowAnswerSchema,
} from '../../generated/workflow-review.schemas';
import {
  codingPlanMessagesQuery,
  hasCodingPlanVersion,
  resolveReviewedCodingPlan,
} from './coding-plan-context';
import {
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AgentOperation,
  AgentOperationState,
  AgentOperationWorkflowInputState,
  Prisma,
} from '@prisma/client';
import * as crypto from 'node:crypto';
import type { ZodType } from 'zod';
import {
  AgentOperationSnapshot,
  AgentTriggerWorkflowInput,
  ConversationWorkflowOwner,
  ReviewedCodingPlan,
  SubmitWorkflowAnswerRequestDto,
  SubmitWorkflowAnswerResponseDto,
  SystemMessageData,
  UserMessageData,
} from '@hey-hey/contracts/api/models';
import { canonicalizeJcs } from '../../core/websockets/trigger-canonicalization';
import { AgentOperationDispatchService } from '../../core/websockets/agent-operation-dispatch.service';
import {
  AnyTransactionClient,
  PrismaService,
} from '../../prisma/prisma.service';
import {
  AgentSessionId,
  ConversationId,
  MessageId,
  OrganizationId,
  ProjectId,
  UserId,
} from '../../types';
import {
  ExecutionGrantService,
  InteractiveGrantAdmission,
} from '../controller-authorization/execution-grant.service';
import { CreateMessageInput, MessageService } from '../message.service';
import { AgentOperationRegistryService } from './agent-operation-registry.service';
import { ConversationWorkflowOwnership } from '../workflows/conversation-workflow-ownership';

export interface WorkflowAnswerPrincipal {
  organizationId: OrganizationId;
  projectId: ProjectId;
  userId: UserId;
}

export interface AdmitWorkflowAnswerInput {
  request: SubmitWorkflowAnswerRequestDto;
  principal: WorkflowAnswerPrincipal;
  admission: InteractiveGrantAdmission;
  executionOwner: string;
}

const RESPONSE_STATE: Record<
  | 'ROUTING_PENDING'
  | 'AWAITING_WORKFLOW_RESOLUTION'
  | 'DISPATCH_PENDING'
  | 'SUCCEEDED'
  | 'DENIED'
  | 'FAILED'
  | 'CANCELLED',
  SubmitWorkflowAnswerResponseDto.OperationStateEnum
> = {
  ROUTING_PENDING:
    SubmitWorkflowAnswerResponseDto.OperationStateEnum.RoutingPending,
  AWAITING_WORKFLOW_RESOLUTION:
    SubmitWorkflowAnswerResponseDto.OperationStateEnum
      .AwaitingWorkflowResolution,
  DISPATCH_PENDING:
    SubmitWorkflowAnswerResponseDto.OperationStateEnum.DispatchPending,
  SUCCEEDED: SubmitWorkflowAnswerResponseDto.OperationStateEnum.Succeeded,
  DENIED: SubmitWorkflowAnswerResponseDto.OperationStateEnum.Denied,
  FAILED: SubmitWorkflowAnswerResponseDto.OperationStateEnum.Failed,
  CANCELLED: SubmitWorkflowAnswerResponseDto.OperationStateEnum.Cancelled,
};

function responseFromSnapshot(
  snapshot: AgentOperationSnapshot,
): SubmitWorkflowAnswerResponseDto {
  const state = snapshot.state;
  if (!(state in RESPONSE_STATE)) {
    throw new ConflictException({
      code: 'WORKFLOW_ANSWER_STATE_INVALID',
      message: `Workflow answer cannot be returned from state ${state}.`,
    });
  }
  return {
    operationId: snapshot.operationId,
    operationFingerprint: snapshot.fingerprint,
    operationState: RESPONSE_STATE[state as keyof typeof RESPONSE_STATE],
  };
}

const EXECUTABLE_USER_MESSAGE_FIELDS = new Set(['agentInput', 'triggersAgent']);
/** The CLI Coding Plan step that answers a readiness finding; Dismiss is its only action. */
const IMPLEMENTATION_READINESS_REVIEW_STEP =
  'feature-sync-implementation-readiness-review';
const DESIGN_DOC_REVIEW_NODES = new Set<string>([
  PLAN_SHAPING_NODES.FEATURE_SYNC_REVIEW,
  PLAN_SHAPING_NODES.FEATURE_SYNC_ITERATE,
]);
const DESIGN_DOC_REVIEW_ANSWER_SCHEMAS = new Map<string, ZodType<unknown>>([
  [
    WorkflowReviewAction.Refine,
    PlanShapingFeatureSyncReviewRefineWorkflowAnswerSchema,
  ],
  [
    WorkflowReviewAction.Dismissed,
    PlanShapingFeatureSyncReviewDismissedWorkflowAnswerSchema,
  ],
]);
const WORKFLOW_DISPATCH_BOUND_STATES = new Set<AgentOperationState>([
  AgentOperationState.DISPATCH_PENDING,
  AgentOperationState.SUCCEEDED,
  AgentOperationState.DENIED,
  AgentOperationState.FAILED,
]);

function nonExecutableFields(
  fields: object | undefined,
): Record<string, unknown> {
  if (!fields) return {};
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([key]) => !EXECUTABLE_USER_MESSAGE_FIELDS.has(key),
    ),
  );
}

function nonEmptyComment(comment: string | undefined): string | undefined {
  return typeof comment === 'string' && comment.trim().length > 0
    ? comment
    : undefined;
}

export function buildWorkflowAnswerEvidenceData(
  request: SubmitWorkflowAnswerRequestDto,
): UserMessageData {
  const comment = nonEmptyComment(request.input.evidence?.comment);
  return {
    ...nonExecutableFields(request.input.payload),
    ...nonExecutableFields(request.input.evidence?.fields),
    action: request.input.action,
    payload: request.input.payload,
    nodeId: request.input.nodeId,
    workflowAnswerOperationId: request.operationId,
    ...(comment !== undefined ? { comment } : {}),
  } satisfies UserMessageData;
}

/** The signed input that carries an accepted answer to the CLI workflow. */
function buildCliWorkflowAnswerTrigger({
  operation,
  request,
  triggerMessageId,
  answerMessageId,
  reviewedCodingPlan,
}: {
  operation: AgentOperation;
  request: SubmitWorkflowAnswerRequestDto;
  triggerMessageId: MessageId;
  answerMessageId: MessageId;
  /** The plan an approval names, as resolved from the persisted conversation. */
  reviewedCodingPlan: ReviewedCodingPlan | null;
}): AgentTriggerWorkflowInput {
  const { nodeId, action, payload } = request.input;
  return {
    operationId: operation.operationId,
    operationFingerprint: operation.fingerprint,
    promptType: AgentTriggerWorkflowInput.PromptTypeEnum.WorkflowInput,
    nodeId,
    triggerMessageId,
    sourceUserMessageId: answerMessageId,
    payload: {
      agentSessionId: request.agentSessionId,
      workflowName: request.input.workflowName,
      input: {
        kind: 'review_answer',
        nodeId,
        action,
        ...(payload !== undefined ? { payload } : {}),
        ...(reviewedCodingPlan ? { reviewedCodingPlan } : {}),
      },
    },
  };
}

@Injectable()
export class AgentOperationWorkflowAnswerService {
  private readonly logger = new Logger(
    AgentOperationWorkflowAnswerService.name,
  );
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: AgentOperationRegistryService,
    @Inject(forwardRef(() => MessageService))
    private readonly messageService: MessageService,
    @Inject(forwardRef(() => ExecutionGrantService))
    private readonly executionGrantService: ExecutionGrantService,
    @Inject(forwardRef(() => AgentOperationDispatchService))
    private readonly dispatchService: AgentOperationDispatchService,
    private readonly workflowOwnership: ConversationWorkflowOwnership,
  ) {}

  fingerprint(
    request: Omit<
      SubmitWorkflowAnswerRequestDto,
      'operationFingerprint' | 'authorization'
    >,
    principal: Pick<WorkflowAnswerPrincipal, 'organizationId' | 'projectId'>,
  ): string {
    return crypto
      .createHash('sha256')
      .update(
        canonicalizeJcs({
          kind: 'WORKFLOW_ANSWER',
          organizationId: principal.organizationId,
          projectId: principal.projectId,
          operationId: request.operationId,
          agentSessionId: request.agentSessionId,
          conversationId: request.conversationId,
          input: request.input,
        }),
        'utf8',
      )
      .digest('hex');
  }

  async admit({
    request,
    principal,
    admission,
    executionOwner,
  }: AdmitWorkflowAnswerInput): Promise<SubmitWorkflowAnswerResponseDto> {
    const admitted = await this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${request.operationId}, 0))`;
      const operation = await tx.agentOperation.findUnique({
        where: { operationId: request.operationId },
      });
      if (
        !operation ||
        operation.executionOwner !== executionOwner ||
        operation.state !== AgentOperationState.SUBMITTING
      ) {
        throw new ConflictException({
          code: 'AGENT_OPERATION_NOT_EXECUTION_OWNER',
          message:
            'The prepared workflow answer is no longer owned by its submitter.',
        });
      }

      const localImport =
        isLocalApplication() &&
        request.input.workflowName === WorkflowName.RepositoryImport;
      const conversation = await tx.conversation.findFirst({
        where: {
          id: request.conversationId,
          organizationId: principal.organizationId,
          projectId: principal.projectId,
          workflowName: localImport
            ? { in: [WorkflowName.RepositoryImport, WorkflowName.Onboarding] }
            : request.input.workflowName,
        },
        select: { id: true, workflowId: true, workflowName: true },
      });
      // A CLI-sequenced conversation has no workflow service run to address.
      const cliSequenced =
        this.workflowOwnership.ownerOf(conversation?.workflowName) ===
        ConversationWorkflowOwner.Cli;
      if (!conversation || (!cliSequenced && !conversation.workflowId)) {
        throw new UnprocessableEntityException({
          code: 'WORKFLOW_ANSWER_BINDING_MISMATCH',
          message: 'The answer does not match an active workflow conversation.',
        });
      }

      if (localImport) {
        const { organizationId, projectId } = principal;
        await tx.$queryRaw`SELECT id FROM flow_executions WHERE conversation_id = ${request.conversationId} AND organization_id = ${organizationId} AND project_id = ${projectId} FOR UPDATE`;
        const execution = await tx.flowExecution.findFirst({
          where: {
            conversationId: request.conversationId,
            organizationId,
            projectId,
            flowId: {
              in: [WorkflowName.RepositoryImport, WorkflowName.Onboarding],
            },
          },
          orderBy: { startedAt: 'desc' },
        });
        const state = execution?.flowState;
        const validNode = [
          REPOSITORY_IMPORT_NODES.PREREQUISITES,
          REPOSITORY_IMPORT_NODES.CONFIGURATION,
          REPOSITORY_IMPORT_NODES.START,
          REPOSITORY_IMPORT_NODES.RECOVERY,
          REPOSITORY_IMPORT_NODES.ANALYSIS,
        ].some((nodeId) => nodeId === request.input.nodeId);
        if (
          !validNode ||
          !execution ||
          !isSerializableWorkflowState(state) ||
          !isLocalRepositoryImportExecutionOwner(state.executionOwner) ||
          !resolveRepositoryImportFlowIdentity({
            conversationWorkflowName: conversation.workflowName,
            executionFlowId: execution.flowId,
            currentNode: execution.currentNode,
            flowState: state,
          }) ||
          state.step !== WorkflowStep.WAITING_FOR_USER_INPUT ||
          state.currentNodeId !== request.input.nodeId ||
          state.lastSystemMessageId !== request.input.parentMessageId ||
          execution?.userId !== principal.userId
        ) {
          throw new ConflictException({
            code: 'LOCAL_REPOSITORY_IMPORT_FORM_MISMATCH',
            message:
              'The answer does not match the active local repository import form.',
          });
        }
        const previousAnswer = await tx.message.findFirst({
          where: {
            conversationId: request.conversationId,
            parentMessageId: request.input.parentMessageId,
            type: 'USER',
          },
          select: { id: true },
        });
        if (previousAnswer) {
          throw new ConflictException({
            code: 'LOCAL_REPOSITORY_IMPORT_ALREADY_ANSWERED',
            message: 'A reply has already been saved for this import form.',
          });
        }
      }

      const parentMessage = await tx.message.findFirst({
        where: {
          id: request.input.parentMessageId,
          conversationId: request.conversationId,
          projectId: principal.projectId,
          type: 'SYSTEM',
        },
        select: { id: true, data: true },
      });
      if (!parentMessage) {
        throw new ConflictException({
          code: 'WORKFLOW_ANSWER_PARENT_MESSAGE_MISMATCH',
          message:
            'The workflow answer parent is not a SYSTEM message in the bound conversation.',
        });
      }

      if (conversation.workflowName === WorkflowName.PlanFromDesignDoc) {
        const { nodeId, action, payload } = request.input;
        const data = parentMessage.data;
        const parentNodeId =
          data &&
          typeof data === 'object' &&
          !Array.isArray(data) &&
          typeof data.nodeId === 'string'
            ? data.nodeId
            : undefined;
        if (
          DESIGN_DOC_REVIEW_NODES.has(nodeId) ||
          (parentNodeId && DESIGN_DOC_REVIEW_NODES.has(parentNodeId))
        ) {
          if (parentNodeId && parentNodeId !== nodeId) {
            this.logger.warn('Design Doc workflow answer rejected', {
              code: 'WORKFLOW_ANSWER_REVIEW_STEP_MISMATCH',
              conversationId: request.conversationId,
              nodeId,
              parentNodeId,
            });
            throw new ConflictException({
              code: 'WORKFLOW_ANSWER_REVIEW_STEP_MISMATCH',
              message:
                'The answer does not match the Design Doc review step on its parent message.',
            });
          }
          const parsed = DESIGN_DOC_REVIEW_ANSWER_SCHEMAS.get(
            action,
          )?.safeParse({ action, payload });
          if (!parsed?.success) {
            this.logger.warn('Design Doc workflow answer rejected', {
              code: 'DESIGN_DOC_REVIEW_ANSWER_INVALID',
              conversationId: request.conversationId,
              nodeId,
              issues: parsed?.error.issues.map(({ code, path }) => ({
                code,
                path,
              })),
            });
            throw new BadRequestException({
              code: 'DESIGN_DOC_REVIEW_ANSWER_INVALID',
              message: 'Invalid Design Doc review action or payload.',
            });
          }
        }
      }

      if (request.input.nodeId === IMPLEMENTATION_READINESS_REVIEW_STEP) {
        const parsed =
          ImplementationReadinessDismissWorkflowAnswerSchema.safeParse({
            action: request.input.action,
            payload: request.input.payload,
          });
        if (!parsed.success) {
          this.logger.warn(
            'Implementation-readiness workflow answer rejected',
            {
              code: 'IMPLEMENTATION_READINESS_ANSWER_INVALID',
              conversationId: request.conversationId,
              action: request.input.action,
              issues: parsed.error.issues.map(({ code, path }) => ({
                code,
                path,
              })),
            },
          );
          throw new BadRequestException({
            code: 'IMPLEMENTATION_READINESS_ANSWER_INVALID',
            message: 'Invalid implementation-readiness action or payload.',
          });
        }
      }

      let reviewedCodingPlan: ReviewedCodingPlan | null = null;
      if (request.input.nodeId === 'feature-sync-coding-plan') {
        const parsedAnswer = CodingPlanWorkflowAnswerSchema.safeParse({
          action: request.input.action,
          payload: request.input.payload,
        });
        if (!parsedAnswer.success)
          throw new BadRequestException(
            'Invalid Coding Plan action or approval payload.',
          );
        const answer = parsedAnswer.data;
        const rows = await tx.message.findMany(
          codingPlanMessagesQuery(
            principal.organizationId,
            principal.projectId,
            request.conversationId,
          ),
        );
        if (answer.payload.responseType === 'coding_plan_version_approval_v1') {
          reviewedCodingPlan = resolveReviewedCodingPlan(
            rows,
            answer.payload.versionMessageId,
          ) satisfies ReviewedCodingPlan;
          this.logger.debug('Coding Plan approval context validated', {
            conversationId: request.conversationId,
            agentSessionId: request.agentSessionId,
            versionMessageId: answer.payload.versionMessageId,
          });
        } else if (hasCodingPlanVersion(rows)) {
          throw new ConflictException(
            'Conversational planning requires explicit approval of the reviewed context.',
          );
        }
      }

      const reserved = this.registry.reservedMessageIds(operation);
      const evidence = await this.messageService.addMessageInTransaction(
        tx,
        {
          id: reserved.messageId,
          type: 'USER',
          projectId: principal.projectId,
          conversationId: request.conversationId as ConversationId,
          parentMessageId: parentMessage.id as MessageId,
          userId: principal.userId,
          data: buildWorkflowAnswerEvidenceData(request),
        },
        principal.organizationId,
        'workflowAnswer:evidence',
      );
      const grant =
        await this.executionGrantService.deriveInteractiveGrantInTransaction(
          tx,
          { admission, authorizedTurnId: evidence.id as MessageId },
        );
      await this.registry.recordAuthorizationInTransaction(
        tx,
        request.operationId,
        executionOwner,
        admission.authorizationId,
        grant.grant.id,
        admission.envelopeAuthorization.kind,
      );
      if (cliSequenced) {
        // The CLI holds the workflow, so the accepted answer itself is the
        // signed input; its acknowledgement settles the operation.
        const routed = await this.registry.markRoutingPendingInTransaction(
          tx,
          request.operationId,
          executionOwner,
          evidence.id as MessageId,
        );
        await this.bindTriggerInTransaction(tx, routed, {
          id: reserved.triggerMessageId,
          type: 'SYSTEM',
          projectId: principal.projectId,
          conversationId: request.conversationId as ConversationId,
          parentMessageId: evidence.id as MessageId,
          data: {
            type: SystemMessageData.TypeEnum.Carrier,
            triggersAgent: buildCliWorkflowAnswerTrigger({
              operation: routed,
              request,
              triggerMessageId: reserved.triggerMessageId,
              answerMessageId: evidence.id as MessageId,
              reviewedCodingPlan,
            }),
          },
        });
        this.logger.log('Workflow answer routed to its CLI workflow', {
          operationId: request.operationId,
          conversationId: request.conversationId,
          agentSessionId: request.agentSessionId,
          workflowName: conversation.workflowName,
          nodeId: request.input.nodeId,
          action: request.input.action,
        });
        const dispatched = await tx.agentOperation.findUnique({
          where: { operationId: request.operationId },
        });
        if (!dispatched)
          throw new NotFoundException('Agent operation not found');
        return { snapshot: this.registry.toSnapshot(dispatched), cliSequenced };
      }

      await tx.agentOperationWorkflowInputDelivery.create({
        data: {
          operationId: request.operationId,
          kind: 'WORKFLOW_ANSWER',
          workflowId: conversation.workflowId,
          workflowName: request.input.workflowName,
          nodeId: request.input.nodeId,
          action: request.input.action,
          answer: JSON.parse(
            JSON.stringify(request.input),
          ) as Prisma.InputJsonValue,
        },
      });
      const admittedOperation =
        await this.registry.markRoutingPendingInTransaction(
          tx,
          request.operationId,
          executionOwner,
          evidence.id as MessageId,
        );
      await tx.agentOperation.update({
        where: { operationId: request.operationId },
        data: {
          result: {
            messageId: evidence.id,
          },
        },
      });
      return {
        snapshot: this.registry.toSnapshot(admittedOperation),
        cliSequenced,
      };
    });
    if (admitted.cliSequenced) {
      this.dispatchService.nudge();
    }
    return responseFromSnapshot(admitted.snapshot);
  }

  responseForOperation(
    operation: AgentOperation,
  ): SubmitWorkflowAnswerResponseDto {
    return responseFromSnapshot(this.registry.toSnapshot(operation));
  }

  async waitForResponse(
    operationId: string,
    timeoutMs = 5_000,
  ): Promise<SubmitWorkflowAnswerResponseDto> {
    const deadline = Date.now() + timeoutMs;
    do {
      const operation = await this.prisma.db.agentOperation.findUnique({
        where: { operationId },
      });
      if (!operation) throw new NotFoundException('Agent operation not found');
      const snapshot = this.registry.toSnapshot(operation);
      if (snapshot.state in RESPONSE_STATE) {
        return responseFromSnapshot(snapshot);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    throw new ConflictException({
      code: 'AGENT_OPERATION_IN_PROGRESS',
      message: 'The workflow answer is still being admitted.',
    });
  }

  async succeedWithoutTrigger(
    operationId: string,
    result: Prisma.InputJsonValue,
  ): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${operationId}, 0))`;
      const operation = await tx.agentOperation.findUnique({
        where: { operationId },
      });
      if (!operation || operation.state === AgentOperationState.SUCCEEDED)
        return;
      if (
        operation.kind !== 'WORKFLOW_ANSWER' ||
        (operation.state !== AgentOperationState.ROUTING_PENDING &&
          operation.state !== AgentOperationState.AWAITING_WORKFLOW_RESOLUTION)
      ) {
        throw new ConflictException({
          code: 'WORKFLOW_ANSWER_NOT_AWAITING_RESOLUTION',
          message: 'The workflow answer is not awaiting resolution.',
        });
      }
      await tx.agentOperation.update({
        where: { operationId },
        data: {
          state: AgentOperationState.SUCCEEDED,
          result,
          terminalAt: new Date(),
          version: { increment: 1 },
        },
      });
    });
  }

  async bindWorkflowTriggerAndDispatch(params: {
    operationId: string;
    triggerMessage: CreateMessageInput & { type: 'SYSTEM' };
  }): Promise<
    ReturnType<MessageService['addMessageInTransaction']> extends Promise<
      infer T
    >
      ? T
      : never
  > {
    const message = await this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${params.operationId}, 0))`;
      const operation = await tx.agentOperation.findUnique({
        where: { operationId: params.operationId },
        include: { dispatch: true },
      });
      if (!operation) throw new NotFoundException('Agent operation not found');
      if (operation.triggerMessageId) {
        if (
          operation.kind !== 'WORKFLOW_ANSWER' ||
          !WORKFLOW_DISPATCH_BOUND_STATES.has(operation.state) ||
          !operation.authorizationId ||
          !operation.authorizationKind ||
          !operation.grantId ||
          !operation.dispatch ||
          operation.dispatch.authorizationId !== operation.authorizationId ||
          operation.dispatch.authorizationKind !==
            operation.authorizationKind ||
          operation.dispatch.grantId !== operation.grantId ||
          operation.dispatch.triggerMessageId !== operation.triggerMessageId
        ) {
          throw new ConflictException({
            code: 'WORKFLOW_ANSWER_DISPATCH_BINDING_CONTRADICTION',
            message:
              'The workflow answer dispatch contradicts its admitted operation binding.',
          });
        }
        const existing = await this.messageService.getMessage(
          operation.triggerMessageId,
          operation.organizationId as OrganizationId,
        );
        if (!existing) throw new NotFoundException('Trigger message not found');
        return { ...existing, messageCreatedEventId: null };
      }
      return this.bindTriggerInTransaction(
        tx,
        operation,
        params.triggerMessage,
      );
    });
    this.dispatchService.nudge();
    return message;
  }

  /**
   * Binds the executable trigger for an admitted answer: writes the SYSTEM
   * trigger stamped with the operation identity and records one pending CLI
   * dispatch, in the caller's transaction.
   */
  private async bindTriggerInTransaction(
    tx: AnyTransactionClient,
    operation: AgentOperation,
    triggerMessage: CreateMessageInput & { type: 'SYSTEM' },
  ): Promise<Awaited<ReturnType<MessageService['addMessageInTransaction']>>> {
    if (!operation.authorizationKind) {
      throw new ConflictException({
        code: 'WORKFLOW_ANSWER_AUTHORIZATION_KIND_MISSING',
        message: 'The workflow answer is missing its admitted authority kind.',
      });
    }
    if (
      operation.kind !== 'WORKFLOW_ANSWER' ||
      (operation.state !== AgentOperationState.ROUTING_PENDING &&
        operation.state !== AgentOperationState.AWAITING_WORKFLOW_RESOLUTION) ||
      !operation.authorizationId ||
      !operation.grantId ||
      !operation.messageId
    ) {
      throw new ConflictException({
        code: 'WORKFLOW_ANSWER_NOT_AWAITING_RESOLUTION',
        message: 'The workflow answer is not awaiting executable resolution.',
      });
    }
    const grant = await tx.executionGrant.findUnique({
      where: { id: operation.grantId },
      select: { machineId: true },
    });
    if (!grant) throw new NotFoundException('Execution grant not found');
    const triggerMessageId = triggerMessage.id;
    if (!triggerMessageId) {
      throw new ConflictException('Workflow trigger message id is required');
    }
    const trigger = triggerMessage.data.triggersAgent;
    if (!trigger) {
      throw new ConflictException('Workflow trigger is required');
    }
    if (trigger.triggerMessageId !== triggerMessageId) {
      throw new ConflictException(
        'Workflow trigger identity does not match its message',
      );
    }
    const stampedData: SystemMessageData = {
      ...triggerMessage.data,
      triggersAgent: {
        ...trigger,
        inputExecution: {
          operationId: operation.operationId,
          operationFingerprint: operation.fingerprint,
          messageId: triggerMessageId,
        },
      },
    };
    const written = await this.messageService.addMessageInTransaction(
      tx,
      { ...triggerMessage, data: stampedData },
      operation.organizationId as OrganizationId,
      'workflowAnswer:trigger',
      { executableOperationId: operation.operationId },
    );
    await tx.agentOperation.update({
      where: { operationId: operation.operationId },
      data: {
        triggerMessageId,
        state: AgentOperationState.DISPATCH_PENDING,
        result: {
          messageId: operation.messageId,
          triggerMessageId,
          resolution: 'DISPATCH',
        },
        version: { increment: 1 },
      },
    });
    await tx.agentOperationDispatch.create({
      data: {
        operationId: operation.operationId,
        authorizationId: operation.authorizationId,
        authorizationKind: operation.authorizationKind,
        grantId: operation.grantId,
        machineId: grant.machineId,
        triggerMessageId,
        state: 'PENDING',
      },
    });
    return written;
  }

  async markDelivered(operationId: string): Promise<void> {
    await this.prisma.db.$transaction(async (tx: AnyTransactionClient) => {
      await tx.agentOperationWorkflowInputDelivery.update({
        where: { operationId },
        data: {
          state: AgentOperationWorkflowInputState.DELIVERED,
          deliveredAt: new Date(),
          claimOwner: null,
          claimExpiresAt: null,
          lastFailureCode: null,
        },
      });
      await tx.agentOperation.updateMany({
        where: {
          operationId,
          state: AgentOperationState.ROUTING_PENDING,
        },
        data: {
          state: AgentOperationState.AWAITING_WORKFLOW_RESOLUTION,
          version: { increment: 1 },
        },
      });
    });
  }
}
