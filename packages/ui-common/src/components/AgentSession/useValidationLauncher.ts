import { useApolloClient } from "@apollo/client/react";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AgentSessionConfigValidationV1TypeEnum,
  AgentSessionConfigValidationV1VersionEnum,
  AgentSessionType,
  EntityType,
  ValidationLaunchContextScopeEnum,
  WorkflowName,
  type AgentSessionConfigValidationV1,
  type AgentSessionDto,
  type RunCreatePayloadValidationWalkthrough,
  type ValidationLaunchContext,
} from "../../api";
import { reconcileAcceptedAgentLaunch } from "../../data/agentLaunchReconciliation";
import {
  agentSessionQueryOptions,
  invalidateAgentSessionDetail,
} from "../../data/collections/agentSessions";
import { toOpenApiProposalId } from "../../clients/contractIdentifierAdapters";
import { useProposalStartUpdates } from "../../data/hooks/useProposalStart";
import { log } from "../../utils/logger";
import { supportsFastMode } from "./capabilityCatalog";
import type {
  AgentSessionLaunchBinding,
  AgentSessionLaunchResult,
} from "./operations/launchAgentSession";
import { useLaunchAgentSession } from "./operations/useLaunchAgentSession";
import type { SurfaceSelection } from "./surfaceSelectionMemory";

export type ValidationScope = ValidationLaunchContextScopeEnum;

/** What a validation session checks, and where it is reachable from. */
export interface ValidationTarget {
  scope: ValidationScope;
  entityId: string;
  /**
   * Task the session row is about. Set for `task` and `parent_task` scopes so
   * the session is reachable from the task.
   */
  taskId?: string;
  /** Plan the session row is about, for `plan_stage` scope. */
  planId?: string;
  /** Defaults to a label that names the scope. */
  title?: string;
}

export interface ValidationLaunchInput {
  target: ValidationTarget;
  machineId: string;
  selection: SurfaceSelection;
  /** A validation session that never started, to continue instead of creating one. */
  session: AgentSessionDto | null;
}

export interface UseValidationLauncherResult {
  launch: (input: ValidationLaunchInput) => Promise<void>;
  isPending: boolean;
  error: string | null;
  /** The session an earlier attempt prepared, which a retry keeps. */
  preparedSession: AgentSessionDto | null;
}

/** The first turn every validation session runs, for the work it was asked to check. */
export const buildValidationWalkthroughPayload = ({
  scope,
  entityId,
}: ValidationLaunchContext): RunCreatePayloadValidationWalkthrough => ({
  promptType: "validation_walkthrough",
  entity: { entityType: "TASK", entityId },
  scope,
  entityId,
});

const resolveAboutPair = (
  input: ValidationTarget,
): { entityType: EntityType; entityId: string } | null => {
  switch (input.scope) {
    case ValidationLaunchContextScopeEnum.Task:
    case ValidationLaunchContextScopeEnum.ParentTask:
      return input.taskId
        ? { entityType: EntityType.Task, entityId: input.taskId }
        : null;
    case ValidationLaunchContextScopeEnum.PlanStage:
      if (input.planId)
        return { entityType: EntityType.Task, entityId: input.planId };
      return { entityType: EntityType.Task, entityId: input.entityId };
    default: {
      const exhaustive: never = input.scope;
      throw new Error(
        `resolveAboutPair: unhandled validation scope ${String(exhaustive)}`,
      );
    }
  }
};

const buildDefaultTitle = (scope: ValidationScope): string => {
  switch (scope) {
    case ValidationLaunchContextScopeEnum.Task:
      return "Validation: Task";
    case ValidationLaunchContextScopeEnum.ParentTask:
      return "Validation: Parent Task";
    case ValidationLaunchContextScopeEnum.PlanStage:
      return "Validation: Plan Stage";
    default: {
      const exhaustive: never = scope;
      throw new Error(
        `buildDefaultTitle: unhandled validation scope ${String(exhaustive)}`,
      );
    }
  }
};

const buildLaunchBinding = (
  organizationId: string,
  projectId: string,
  target: ValidationTarget,
  { provider, model, reasoningEffort, fastMode = false }: SurfaceSelection,
  sourceProposalId: string | undefined,
): AgentSessionLaunchBinding => {
  const { scope, entityId } = target;
  const title = target.title ?? buildDefaultTitle(scope);
  const speed = supportsFastMode(provider, model) ? { fastMode } : {};
  const config = {
    type: AgentSessionConfigValidationV1TypeEnum.Validation,
    version: AgentSessionConfigValidationV1VersionEnum.V1,
    model,
    ...(reasoningEffort ? { effort: reasoningEffort } : {}),
    ...speed,
    target: { scope, entityId },
  } satisfies AgentSessionConfigValidationV1;

  return {
    organizationId,
    projectId,
    session: {
      type: AgentSessionType.Validation,
      title,
      ...resolveAboutPair(target),
    },
    runtime: {
      provider,
      model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...speed,
      config,
    },
    ...(sourceProposalId
      ? {
          sourceCard: {
            kind: "PROPOSAL_SESSION",
            proposalId: toOpenApiProposalId(sourceProposalId),
          },
        }
      : {}),
    conversation: {
      kind: "new",
      body: { workflowType: WorkflowName.AgentSession, title },
    },
    start: {
      handlerPromptType: "validation_walkthrough",
      payload: () => buildValidationWalkthroughPayload(target),
    },
  };
};

/**
 * Starts a validation session through the shared launch operation. One mounted
 * launcher is one submission: a retry follows the session it already prepared.
 */
export const useValidationLauncher = ({
  organizationId,
  projectId,
  sourceProposalId,
  onStarted,
}: {
  organizationId: string;
  projectId: string;
  /** The approved proposal the session is started from, which then links to it. */
  sourceProposalId?: string;
  /** Called once the session has started; a failed start never calls it. */
  onStarted: (session: AgentSessionDto) => void;
}): UseValidationLauncherResult => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const graphqlClient = useApolloClient();
  const launcher = useLaunchAgentSession();
  const proposalStart = useProposalStartUpdates(
    organizationId,
    "PROPOSAL_SESSION",
  );
  const pending = useRef(false);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preparedSession, setPreparedSession] =
    useState<AgentSessionDto | null>(null);

  const finish = async (
    result: AgentSessionLaunchResult,
    logContext: Record<string, unknown>,
  ) => {
    if (result.session) {
      setPreparedSession(result.session);
    }

    if (!result.ok) {
      log.warn("api", "validation.start_failed", {
        ...logContext,
        sessionId: result.session?.id,
        stage: result.stage,
        code:
          result.operation && "code" in result.operation
            ? result.operation.code
            : undefined,
        error: result.error,
      });
      if (result.session) {
        void invalidateAgentSessionDetail(
          queryClient,
          organizationId,
          projectId,
          result.session.id,
        );
      }
      if (sourceProposalId) {
        void proposalStart.refresh(sourceProposalId);
      }
      setError(result.error);
      return;
    }

    const { session, conversationId } = result;
    if (sourceProposalId) {
      await proposalStart.markStarted(sourceProposalId, session.id);
    }
    reconcileAcceptedAgentLaunch(queryClient, graphqlClient, {
      organizationId,
      projectId,
      agentSessionId: session.id,
      conversationId,
    });
    // The cached copy predates the start, and the page would offer Start again.
    try {
      await queryClient.fetchQuery({
        ...agentSessionQueryOptions(organizationId, projectId, session.id),
        staleTime: 0,
      });
    } catch (cause) {
      log.warn("api", "validation.started_session_read_failed", {
        ...logContext,
        sessionId: session.id,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }
    onStarted(session);
  };

  const launch = async (input: ValidationLaunchInput) => {
    if (pending.current) {
      return;
    }
    const { target, machineId, selection, session } = input;
    const logContext = {
      projectId,
      scope: target.scope,
      entityId: target.entityId,
      machineId,
      provider: selection.provider,
    };

    pending.current = true;
    setIsPending(true);
    setError(null);
    try {
      // Whatever became of an earlier start decides before anything new starts.
      const earlier = await launcher.prepareRetry();
      const result =
        earlier ??
        (await launcher.launch(
          { machineId, prompt: "", ...(session ? { session } : {}) },
          buildLaunchBinding(
            organizationId,
            projectId,
            target,
            selection,
            sourceProposalId,
          ),
        ));
      await finish(result, logContext);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      log.error("api", "validation.start_threw", {
        ...logContext,
        error: reason,
      });
      if (sourceProposalId) {
        void proposalStart.refresh(sourceProposalId);
      }
      setError(`${t("startValidation.startFailed")} ${reason}`);
    } finally {
      pending.current = false;
      setIsPending(false);
    }
  };

  return { launch, isPending, error, preparedSession };
};
