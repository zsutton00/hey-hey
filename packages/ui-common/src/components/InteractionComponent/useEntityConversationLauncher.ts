import { useApolloClient } from "@apollo/client/react";
import { useCallback, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AgentSessionConfigEntityConversationV1TypeEnum,
  AgentSessionConfigEntityConversationV1VersionEnum,
  AgentSessionType,
  ConversationStartRunRequestDtoProviderEnum,
  EntityType,
  MessageType,
  WorkflowName,
  type AgentSessionConfigEntityConversationV1,
  type RunCreatePayloadEntityConversation,
  type RunCreatePayloadExternalRecordAgent,
  type StartRunSourceCard,
  type TestProposalSourceCard,
} from "../../api";
import { refreshConversation } from "../../data/graphql/conversationCache";
import { useProposalStartUpdates } from "../../data/hooks/useProposalStart";
import { useCreateAgentSession } from "../../data/hooks/useCreateAgentSession";
import { useCreateAgentSessionConversation } from "../../data/hooks/useCreateAgentSessionConversation";
import { toOpenApiProjectId } from "../../clients/contractIdentifierAdapters";
import { useAgentSessionInteractionAccessResolver } from "../AgentSession/operations/useAgentSessionInteractionAccess";
import { usePathService } from "../../contexts";
import { getErrorMessage } from "../../utils/errorUtils";
import { getWorkflowAboutTypeForEntityType } from "../../utils/agentSessionUtils";
import { buildRunEntityReference } from "../AgentSession/runEntityReference";
import type { LineageContext } from "./types";
import {
  worktreeFor,
  type GraphConversationLaunchInput,
} from "./graphConversationLaunchInput";
import { buildGoalEntityFields } from "./goalSnapshot";
import {
  resolveDiscussSubjectType,
  resolveEntityTypeConfig,
  type LineageFieldMapping,
} from "./entityTypeRegistry";
import { bindGraphConversationAgentSessionMachine } from "./bindGraphConversationAgentSessionMachine";
import {
  getHandlerDispatch,
  getMethodConfig,
  listDiscussSessionMethods,
} from "../../agents/coordination/sessionMethodRegistry";

// Defaults used when the caller omits model / reasoningEffort.
const DEFAULT_MODEL = "claude-opus-4-7";
const DEFAULT_REASONING_EFFORT = "medium";

export interface UseEntityConversationLauncherInput {
  organizationId: string;
  projectId: string;
}

export interface UseEntityConversationLauncherResult {
  /** Returns `true` on success (navigated), `false` on failure. */
  launch: (input: EntityConversationLaunchInput) => Promise<boolean>;
  isLoading: boolean;
  error: EntityConversationLaunchError | null;
  clearError: () => void;
}

export interface EntityConversationLaunchError {
  code: string | null;
  message: string;
}

export interface EntityConversationLaunchInput extends GraphConversationLaunchInput {
  context: LineageContext;
  /** The card the session is started from, which then shows it. */
  sourceCard?: Exclude<StartRunSourceCard, TestProposalSourceCard>;
}

export const useEntityConversationLauncher = ({
  organizationId,
  projectId,
}: UseEntityConversationLauncherInput): UseEntityConversationLauncherResult => {
  const apolloClient = useApolloClient();
  const navigate = useNavigate();
  const pathService = usePathService();
  const proposalStart = useProposalStartUpdates(
    organizationId,
    "PROPOSAL_SESSION",
  );
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<EntityConversationLaunchError | null>(
    null,
  );

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const { mutate: createSessionMutate } = useCreateAgentSession();
  const createSessionRef = useRef(createSessionMutate);
  createSessionRef.current = createSessionMutate;

  const { mutate: createSessionConversationMutate } =
    useCreateAgentSessionConversation();
  const createSessionConversationRef = useRef(createSessionConversationMutate);
  createSessionConversationRef.current = createSessionConversationMutate;

  const interactionAccessResolver = useAgentSessionInteractionAccessResolver();

  const launch = useCallback(
    async ({
      prompt,
      attachments = [],
      stagedBrowserTab = null,
      skillSelection,
      context,
      provider,
      model,
      reasoningEffort,
      machineId,
      serviceId,
      servicePlaceChoices,
      fastMode,
      projectAssistant,
      disableCodexSystemPrompt,
      sessionMethod,
      projectModeSelection,
      sourceCard,
    }: EntityConversationLaunchInput): Promise<boolean> => {
      setIsLoading(true);
      setError(null);

      try {
        const interactionAccess =
          interactionAccessResolver.getAccess(machineId);
        if (!interactionAccess.isDeviceEnabled) {
          setError({
            code: "MACHINE_NOT_READY",
            message: interactionAccess.unavailable.message,
          });
          return false;
        }
        const config = resolveEntityTypeConfig(context.entityType);
        const mapping: LineageFieldMapping | undefined =
          config?.lineageFieldMapping;
        const isExternalRecord =
          context.entityType.toUpperCase() === EntityType.ExternalRecord;
        const subjectType = resolveDiscussSubjectType(context.entityType);
        // Every work item, whatever its type key, is persisted as a task.
        const normalisedEntityType =
          subjectType === EntityType.Task
            ? "task"
            : (mapping?.entityType ?? context.entityType);
        const isTaskSubject =
          normalisedEntityType.toUpperCase() === EntityType.Task;
        // A mode's own handler runs the conversation. Only handler-dispatched
        // modes offered for this kind of subject can start here; anything else
        // is reported before a session exists.
        const modeDispatch = sessionMethod
          ? getHandlerDispatch(sessionMethod)
          : null;
        const isModeOffered =
          subjectType !== null &&
          listDiscussSessionMethods(subjectType).some(
            (method) => method === sessionMethod,
          );
        if (sessionMethod && (!modeDispatch || !isModeOffered)) {
          setError({
            code: "MODE_UNAVAILABLE",
            message: `${getMethodConfig(sessionMethod).label} can't start from Discuss for this item.`,
          });
          return false;
        }
        // The platform checks the Agent Mode is still available and eligible
        // when it captures it at creation, before anything starts.
        if (projectModeSelection && (sessionMethod || !isTaskSubject)) {
          setError({
            code: "MODE_UNAVAILABLE",
            message: "This Agent Mode can't start from Discuss for this item.",
          });
          return false;
        }
        const selectedModel = model ?? DEFAULT_MODEL;
        const agentSessionConfig = {
          type: AgentSessionConfigEntityConversationV1TypeEnum.EntityConversation,
          version: AgentSessionConfigEntityConversationV1VersionEnum.V1,
          model: selectedModel,
          ...(reasoningEffort ? { effort: reasoningEffort } : {}),
          ...(projectAssistant === undefined ? {} : { projectAssistant }),
          ...(disableCodexSystemPrompt === undefined
            ? {}
            : { disableCodexSystemPrompt }),
          ...(sessionMethod ? { method: sessionMethod } : {}),
          ...(projectModeSelection ? { projectModeSelection } : {}),
        } satisfies AgentSessionConfigEntityConversationV1;

        const entityTitle = context.entityTitle?.trim();
        const session = await createSessionRef.current({
          organizationId,
          agentSession: {
            projectId: toOpenApiProjectId(projectId),
            sessionDate: new Date().toISOString(),
            ...(serviceId
              ? { serviceIds: [serviceId], launchServiceId: serviceId }
              : {}),
            ...(entityTitle ? { title: `Discuss ${entityTitle}` } : {}),
            ...(isExternalRecord
              ? {
                  entityId: context.entityId,
                  entityType: EntityType.ExternalRecord,
                }
              : mapping
                ? { [mapping.sessionField]: context.entityId }
                : {}),
            ...(!isExternalRecord && mapping?.sessionField === "entityId"
              ? { entityType: normalisedEntityType.toUpperCase() as EntityType }
              : {}),
            provider,
            type: AgentSessionType.EntityConversation,
            config: agentSessionConfig,
          },
        });

        await bindGraphConversationAgentSessionMachine({
          organizationId,
          projectId,
          agentSessionId: session.id,
          machineId,
        });

        // A freshly created Agent Session must be bound through the conversation
        // endpoint. Do not trust a non-null conversationId from the create
        // response: reusing one would let a stale conversation (for example,
        // a plan conversation) become the owner of this launch.
        const { conversation } = await createSessionConversationRef.current({
          organizationId,
          projectId,
          agentSessionId: session.id,
          body: {
            workflowType: WorkflowName.AgentEntityConversation,
            workflowAboutType:
              getWorkflowAboutTypeForEntityType(normalisedEntityType) ??
              normalisedEntityType,
            workflowAboutId: context.entityId,
          },
        });
        const conversationId = conversation.id;

        // When the caller hands us a loaded goal DTO, decorate the entity
        // block so the agent prompt's goal-aware branches fire on the very
        // first turn — without a server-side task refetch. Other entity types
        // (or task launches whose surface lacks the DTO) keep the minimal
        // entity block and the new fields stay absent.
        const goalSnapshot =
          normalisedEntityType === "task" ? context.goalSnapshot : undefined;
        const taskType = isTaskSubject ? context.entitySubtype : undefined;
        const conversationPayload:
          | RunCreatePayloadEntityConversation
          | RunCreatePayloadExternalRecordAgent = isExternalRecord
          ? {
              promptType: "external_record_agent",
              entity: {
                entityType: EntityType.ExternalRecord,
                entityId: context.entityId,
              },
              userMessage: prompt,
            }
          : {
              entity: {
                ...buildRunEntityReference(
                  normalisedEntityType,
                  context.entityId,
                ),
                ...(taskType ? { taskType } : {}),
                ...(goalSnapshot ? buildGoalEntityFields(goalSnapshot) : {}),
              },
              userMessage: prompt,
              promptType: "entity_conversation",
            };
        const payload =
          modeDispatch?.buildPayload({
            entity: buildRunEntityReference(
              normalisedEntityType,
              context.entityId,
            ),
            userMessage: prompt,
          }) ?? conversationPayload;

        const startRunResult =
          await interactionAccess.interactions.startSession({
            organizationId,
            projectId,
            conversationId,
            agentSessionId: session.id,
            intent: {
              attachments,
              stagedBrowserTab,
              handlerPromptType: payload.promptType,
              payload,
              model: selectedModel,
              // A captured Agent Mode is sent back exactly as the platform
              // persisted it; start-run rejects anything else. An External
              // Record's launch context is held by the platform only.
              ...(isExternalRecord
                ? {}
                : {
                    config: projectModeSelection
                      ? (session.config ?? agentSessionConfig)
                      : agentSessionConfig,
                  }),
              reasoningEffort:
                (reasoningEffort as string | null) ?? DEFAULT_REASONING_EFFORT,
              // TODO phase 4: thread provider into buildRunContext once non-Claude support lands
              provider: provider as ConversationStartRunRequestDtoProviderEnum,
              ...(skillSelection ? { skillSelection } : {}),
              ...(fastMode !== undefined ? { fastMode } : {}),
              contextMetadata: {
                capturedAt: new Date().toISOString(),
                organizationId,
                projectId,
                agentSessionId: session.id,
                userComments: [],
                fileReferences: { resolved: [], unresolved: [] },
              },
              ...(serviceId
                ? { serviceIds: [serviceId], launchServiceId: serviceId }
                : {}),
              ...(serviceId && servicePlaceChoices?.length
                ? {
                    servicePlaceChoices,
                    ...worktreeFor(servicePlaceChoices),
                  }
                : {}),
              ...(sourceCard ? { sourceCard } : {}),
              initialMessage: { role: MessageType.User },
            },
          });

        if (
          startRunResult.state !== "succeeded" &&
          startRunResult.state !== "accepted"
        ) {
          if (sourceCard?.kind === "PROPOSAL_SESSION") {
            void proposalStart.refresh(sourceCard.proposalId);
          }
          setError({
            code:
              startRunResult.state === "cancelled"
                ? "CANCELLED"
                : startRunResult.code,
            message:
              startRunResult.state === "cancelled"
                ? "The operation was cancelled."
                : startRunResult.message,
          });
          return false;
        }

        if (sourceCard?.kind === "PROPOSAL_SESSION") {
          await proposalStart.markStarted(sourceCard.proposalId, session.id);
        } else if (sourceCard) {
          void refreshConversation(apolloClient, sourceCard.conversationId);
        }

        navigate(
          pathService.entityConversation({
            projectId,
            agentSessionId: session.id,
            conversationId,
            entityId: context.entityId,
            entityType: normalisedEntityType,
          }),
        );
        return true;
      } catch (err) {
        if (sourceCard?.kind === "PROPOSAL_SESSION") {
          void proposalStart.refresh(sourceCard.proposalId);
        }
        setError({
          code: null,
          message: getErrorMessage(err, "Failed to start entity conversation."),
        });
        return false;
      } finally {
        setIsLoading(false);
      }
    },
    [
      apolloClient,
      interactionAccessResolver,
      navigate,
      organizationId,
      pathService,
      projectId,
      proposalStart,
    ],
  );

  return { launch, isLoading, error, clearError };
};
