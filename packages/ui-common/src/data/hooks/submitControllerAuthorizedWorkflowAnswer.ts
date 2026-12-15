import {
  HostActionCategory,
  HostActionTargetKind,
  HostAffectingActionType,
  type HostActionPreparation,
  type AgentSessionsApiSubmitWorkflowAnswerRequest,
  type DecisionReportAnswer,
  type DecisionReportAnswerInput,
  DecisionReportAnswerInputKindEnum,
  type SubmitWorkflowAnswerRequestDto,
  type WorkflowAnswerInput,
  WorkflowAnswerInputKindEnum,
} from "../../api";
import { machinesClient, unifiedApiClient } from "../../clients/serviceClients";
import {
  toOpenApiAgentSessionId,
  toOpenApiConversationId,
  toOpenApiMessageId,
} from "../../clients/contractIdentifierAdapters";
import { fingerprintAgentOperation } from "../../components/AgentSession/operations/agentOperationFingerprint";
import { executeControllerAuthorizedAction } from "./useControllerAuthorizedAction";

const createWorkflowAnswerAction = (
  agentSessionId: string,
): HostActionPreparation => ({
  requestId: crypto.randomUUID(),
  actionCategory: HostActionCategory.Conversation,
  actionType: HostAffectingActionType.ConversationTrigger,
  targetKind: HostActionTargetKind.AgentSession,
  targetId: agentSessionId,
});

export interface WorkflowAnswerPoster {
  submitWorkflowAnswer: (
    request: AgentSessionsApiSubmitWorkflowAnswerRequest,
  ) => Promise<unknown>;
}

interface WorkflowAnswerTarget {
  operationId: string;
  organizationId: string;
  projectId: string;
  agentSessionId: string;
  conversationId: string;
  workflowName: WorkflowAnswerInput["workflowName"];
  parentMessageId: string;
}

/** A workflow control's own action, or a decision report answer as the user gave it. */
type WorkflowAnswerContent =
  | {
      nodeId: string;
      action: string;
      payload: Record<string, unknown>;
      evidence?: WorkflowAnswerInput["evidence"];
    }
  | {
      /** Omitted for a CLI-run workflow, whose waiting step only the CLI knows. */
      nodeId?: string;
      decisionReportAnswer: DecisionReportAnswer;
    };

export type SubmitControllerAuthorizedWorkflowAnswerInput =
  WorkflowAnswerTarget &
    WorkflowAnswerContent & { apiClient?: WorkflowAnswerPoster };

const buildWorkflowAnswerInput = (
  input: WorkflowAnswerTarget & WorkflowAnswerContent,
): WorkflowAnswerInput | DecisionReportAnswerInput => {
  const target = {
    workflowName: input.workflowName,
    parentMessageId: toOpenApiMessageId(input.parentMessageId),
  };
  if ("decisionReportAnswer" in input) {
    return {
      kind: DecisionReportAnswerInputKindEnum.DecisionReportAnswer,
      ...target,
      ...(input.nodeId ? { nodeId: input.nodeId } : {}),
      answer: input.decisionReportAnswer,
    };
  }

  return {
    kind: WorkflowAnswerInputKindEnum.WorkflowAnswer,
    ...target,
    nodeId: input.nodeId,
    action: input.action,
    payload: input.payload,
    ...(input.evidence ? { evidence: input.evidence } : {}),
  };
};

export const fingerprintWorkflowAnswer = (
  input: WorkflowAnswerTarget & WorkflowAnswerContent,
): Promise<string> => {
  const workflowInput = buildWorkflowAnswerInput(input);
  return fingerprintAgentOperation({
    kind: "WORKFLOW_ANSWER",
    organizationId: input.organizationId,
    projectId: input.projectId,
    operationId: input.operationId,
    agentSessionId: input.agentSessionId,
    conversationId: input.conversationId,
    input: workflowInput,
  });
};

export async function submitControllerAuthorizedWorkflowAnswer(
  input: SubmitControllerAuthorizedWorkflowAnswerInput,
): Promise<void> {
  const workflowInput = buildWorkflowAnswerInput(input);
  const operationFingerprint = await fingerprintWorkflowAnswer(input);
  const [statusResponse, machinesResponse] = await Promise.all([
    unifiedApiClient.getConversationCliStatus({
      organizationId: input.organizationId,
      projectId: input.projectId,
      conversationId: input.conversationId,
    }),
    machinesClient.listMachines(),
  ]);
  const status = statusResponse.data?.data;
  if (!status?.selectedMachineId) {
    throw new Error("The conversation does not have a selected machine.");
  }
  const machine = machinesResponse.data?.data?.machines.find(
    (candidate) => candidate.machineId === status.selectedMachineId,
  );
  if (!machine) throw new Error("The selected machine is no longer available.");

  const result = await executeControllerAuthorizedAction({
    organizationId: input.organizationId,
    projectId: input.projectId,
    machine,
    action: createWorkflowAnswerAction(input.agentSessionId),
    submit: ({ authorization }) => {
      const request: SubmitWorkflowAnswerRequestDto = {
        operationId: input.operationId,
        operationFingerprint,
        agentSessionId: toOpenApiAgentSessionId(input.agentSessionId),
        conversationId: toOpenApiConversationId(input.conversationId),
        authorization,
        input: workflowInput,
      };
      return (input.apiClient ?? unifiedApiClient).submitWorkflowAnswer({
        organizationId: input.organizationId,
        projectId: input.projectId,
        agentSessionId: input.agentSessionId,
        submitWorkflowAnswerRequestDto: request,
      });
    },
  });
  if (result.outcome === "DENIED") {
    throw new Error(`Controller authorization denied: ${result.reason}`);
  }
}
