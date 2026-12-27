import type {
  AgentSessionConfig,
  AgentSessionDto,
  ConversationStartRunRequestDtoProviderEnum,
  StartRunSourceCard,
  TestProposalSourceCard,
  ProposalSessionSourceCard,
  CreateAgentSessionConversationDto,
  CreateAgentSessionConversationResponseDto,
  CreateAgentSessionDto,
  RunCreatePayload,
  RunContextMetadata,
} from "../../../api";
import { AgentSessionType, MessageType } from "../../../api";
import type {
  AgentOperationResult,
  AgentSessionInteractionAccess,
  BoundStartSessionInput,
} from "./AgentOperationCoordinator";
import type { AgentOperationSnapshot } from "./agentOperationReducer";
import type { LaunchPlaces } from "../launchPlaceChoices";
import isEqual from "lodash/isEqual.js";
import { log } from "../../../utils/logger";
import {
  toOpenApiConversationId,
  toOpenApiProjectId,
  toOpenApiWorkflowId,
} from "../../../clients/contractIdentifierAdapters";
import type { MachinePingResult } from "../runtime/hooks/submitMachinePingViaPlatform";
import type {
  UpdateAgentSessionRecordInput,
  UpdateAgentSessionRecordResult,
} from "../runtime/coding/update-agent-session-record";

/** A source card shown in one conversation, which refreshes once it starts. */
export type ConversationSourceCard = Exclude<
  StartRunSourceCard,
  TestProposalSourceCard | ProposalSessionSourceCard
>;

/**
 * What a screen declares once about the agent session it launches. The
 * invocation then supplies only the machine and the first prompt.
 */
export interface AgentSessionLaunchBinding {
  organizationId: string;
  projectId: string;
  /** Session identity and entity context; `serviceIds` omitted means graph-only. */
  session: Omit<
    CreateAgentSessionDto,
    | "projectId"
    | "sessionDate"
    | "provider"
    | "config"
    | "existingWorkflowBinding"
    | "type"
  > & { type?: AgentSessionType };
  runtime: {
    provider: ConversationStartRunRequestDtoProviderEnum;
    model: string;
    reasoningEffort?: string;
    fastMode?: boolean;
    /** Typed, versioned configuration persisted on the session and sent with the start. */
    config: AgentSessionConfig;
  };
  /**
   * Where each Service works, sent with the start. The caller saves the same
   * places in `runtime.config`.
   */
  places?: LaunchPlaces;
  /** The card this session is started from; the platform records it there. */
  sourceCard?: StartRunSourceCard;
  conversation:
    | { kind: "new"; body: CreateAgentSessionConversationDto }
    | { kind: "existingWorkflow"; conversationId: string; workflowId: string };
  start: {
    /** Builds the typed start payload from the first prompt. */
    payload: (prompt: string, conversationId: string) => RunCreatePayload;
    initialMessage?: boolean;
  } & (
    | {
        handlerPromptType?: string;
        workflowName?: never;
      }
    | {
        handlerPromptType?: never;
        workflowName: string;
      }
  );
}

export interface AgentSessionLaunchRequest {
  machineId: string;
  prompt: string;
  /** A session that was created but never started; the launch continues it. */
  session?: AgentSessionDto;
}

/**
 * What survives between attempts of one launch gesture, so a retry follows the
 * same session, Conversation and operation instead of creating new ones.
 */
export interface AgentSessionLaunchAttempt {
  readonly operationId: string;
  session: AgentSessionDto | null;
  conversationId: string | null;
  boundMachineId: string | null;
  /** The configuration last saved on the session. */
  savedConfig: AgentSessionConfig | null;
  /** Recorded once a start was submitted; a retry returns it instead of resubmitting. */
  outcome: AgentOperationResult | null;
  inFlight: Promise<AgentSessionLaunchResult> | null;
}

export const newAgentSessionLaunchAttempt = (
  session: AgentSessionDto | null = null,
): AgentSessionLaunchAttempt => ({
  operationId: crypto.randomUUID(),
  session,
  conversationId: session?.conversationId ?? null,
  boundMachineId: session?.machineId ?? null,
  savedConfig: session?.config ?? null,
  outcome: null,
  inFlight: null,
});

export type AgentSessionLaunchStage =
  | "machine"
  | "ping"
  | "create_session"
  | "bind_machine"
  | "create_conversation"
  | "start";

export type AgentSessionLaunchResult =
  | {
      ok: true;
      session: AgentSessionDto;
      conversationId: string;
      /** Accepted or succeeded; acceptance is not proof the run is executing. */
      operation: Extract<
        AgentOperationResult,
        { state: "accepted" | "succeeded" }
      >;
    }
  | {
      ok: false;
      stage: AgentSessionLaunchStage;
      error: string;
      session: AgentSessionDto | null;
      conversationId: string | null;
      /** Present when the platform recorded a terminal outcome for the start. */
      operation?: AgentOperationResult;
    };

export interface AgentSessionLaunchDependencies {
  getAccess(machineId: string): AgentSessionInteractionAccess;
  pingMachine(machineId: string): Promise<MachinePingResult>;
  createSession(variables: {
    organizationId: string;
    agentSession: CreateAgentSessionDto;
  }): Promise<AgentSessionDto>;
  bindMachine(
    input: Pick<
      UpdateAgentSessionRecordInput,
      | "organizationId"
      | "projectId"
      | "agentSessionId"
      | "machineId"
      | "provider"
      | "config"
    >,
  ): Promise<UpdateAgentSessionRecordResult>;
  /** The platform's current record of a session this launch created. */
  readSession(input: {
    organizationId: string;
    projectId: string;
    agentSessionId: string;
  }): Promise<AgentSessionDto>;
  /** The platform's record of a start this launch submitted. */
  reconcileStart(operationId: string): Promise<AgentOperationSnapshot>;
  createConversation(variables: {
    organizationId: string;
    projectId: string;
    agentSessionId: string;
    body: CreateAgentSessionConversationDto;
  }): Promise<CreateAgentSessionConversationResponseDto>;
}

const buildContextMetadata = (
  binding: AgentSessionLaunchBinding,
  agentSessionId: string,
): RunContextMetadata => ({
  capturedAt: new Date().toISOString(),
  organizationId: binding.organizationId,
  projectId: binding.projectId,
  agentSessionId,
  userComments: [],
  fileReferences: { resolved: [], unresolved: [] },
});

const buildIntent = (
  binding: AgentSessionLaunchBinding,
  prompt: string,
  session: AgentSessionDto,
  conversationId: string,
): BoundStartSessionInput["intent"] => {
  const { runtime, start, session: scope, places } = binding;
  return {
    ...(start.handlerPromptType
      ? { handlerPromptType: start.handlerPromptType }
      : {}),
    ...(start.workflowName ? { workflowName: start.workflowName } : {}),
    payload: start.payload(prompt, conversationId),
    provider: runtime.provider,
    model: runtime.model,
    ...(runtime.reasoningEffort
      ? { reasoningEffort: runtime.reasoningEffort }
      : {}),
    ...(runtime.fastMode !== undefined ? { fastMode: runtime.fastMode } : {}),
    config: runtime.config,
    ...(start.initialMessage
      ? { initialMessage: { role: MessageType.User } }
      : {}),
    ...(scope.serviceIds && scope.serviceIds.length > 0
      ? { serviceIds: scope.serviceIds }
      : {}),
    ...(scope.launchServiceId
      ? { launchServiceId: scope.launchServiceId }
      : {}),
    ...(places?.worktree
      ? { worktree: { enabled: true, branch: places.worktree } }
      : {}),
    ...(places?.servicePlaceChoices?.length
      ? { servicePlaceChoices: places.servicePlaceChoices }
      : {}),
    ...(binding.sourceCard ? { sourceCard: binding.sourceCard } : {}),
    contextMetadata: buildContextMetadata(binding, session.id),
  };
};

const failure = (
  stage: AgentSessionLaunchStage,
  error: string,
  attempt: AgentSessionLaunchAttempt,
  operation?: AgentOperationResult,
): AgentSessionLaunchResult => ({
  ok: false,
  stage,
  error,
  session: attempt.session,
  conversationId: attempt.conversationId,
  ...(operation ? { operation } : {}),
});

const settled = (
  attempt: AgentSessionLaunchAttempt,
  operation: AgentOperationResult,
): AgentSessionLaunchResult => {
  if (
    attempt.session &&
    attempt.conversationId &&
    (operation.state === "accepted" || operation.state === "succeeded")
  ) {
    return {
      ok: true,
      session: attempt.session,
      conversationId: attempt.conversationId,
      operation,
    };
  }
  const error =
    operation.state === "cancelled"
      ? "The operation was cancelled."
      : operation.state === "denied" || operation.state === "failed"
        ? operation.message
        : "The launch did not complete.";
  return failure("start", error, attempt, operation);
};

type Prepared<T> =
  { ok: true; value: T } | { ok: false; result: AgentSessionLaunchResult };

const prepareSession = async (
  deps: AgentSessionLaunchDependencies,
  binding: AgentSessionLaunchBinding,
  attempt: AgentSessionLaunchAttempt,
): Promise<Prepared<AgentSessionDto>> => {
  if (attempt.session) {
    return { ok: true, value: attempt.session };
  }
  const { runtime, conversation, session } = binding;
  try {
    const created = await deps.createSession({
      organizationId: binding.organizationId,
      agentSession: {
        ...session,
        projectId: toOpenApiProjectId(binding.projectId),
        sessionDate: new Date().toISOString(),
        type: session.type ?? AgentSessionType.Coding,
        provider: runtime.provider,
        config: runtime.config,
        ...(conversation.kind === "existingWorkflow"
          ? {
              existingWorkflowBinding: {
                conversationId: toOpenApiConversationId(
                  conversation.conversationId,
                ),
                workflowId: toOpenApiWorkflowId(conversation.workflowId),
              },
            }
          : {}),
      },
    });
    attempt.session = created;
    attempt.savedConfig = runtime.config;
    return { ok: true, value: created };
  } catch (error) {
    return {
      ok: false,
      result: failure(
        "create_session",
        error instanceof Error
          ? error.message
          : "Failed to create the session.",
        attempt,
      ),
    };
  }
};

const bindMachine = async (
  deps: AgentSessionLaunchDependencies,
  binding: AgentSessionLaunchBinding,
  attempt: AgentSessionLaunchAttempt,
  session: AgentSessionDto,
  machineId: string,
): Promise<Prepared<AgentSessionDto>> => {
  const { config, provider } = binding.runtime;
  // A retry may carry different configuration than the session was saved with.
  const configChanged = !isEqual(attempt.savedConfig, config);
  // A continued session may have been created before anyone chose a provider.
  const providerMissing = !session.provider;
  if (
    attempt.boundMachineId === machineId &&
    !configChanged &&
    !providerMissing
  ) {
    return { ok: true, value: session };
  }
  const bound = await deps.bindMachine({
    organizationId: binding.organizationId,
    projectId: binding.projectId,
    agentSessionId: session.id,
    machineId,
    ...(providerMissing ? { provider } : {}),
    ...(configChanged ? { config } : {}),
  });
  if (!bound.ok) {
    return {
      ok: false,
      result: failure("bind_machine", bound.error, attempt),
    };
  }
  attempt.session = bound.session;
  attempt.boundMachineId = machineId;
  attempt.savedConfig = config;
  return { ok: true, value: bound.session };
};

interface PreparedConversation {
  session: AgentSessionDto;
  conversationId: string;
}

const readRecordedConversation = async (
  deps: AgentSessionLaunchDependencies,
  binding: AgentSessionLaunchBinding,
  session: AgentSessionDto,
): Promise<PreparedConversation | null> => {
  try {
    const current = await deps.readSession({
      organizationId: binding.organizationId,
      projectId: binding.projectId,
      agentSessionId: session.id,
    });
    return current.conversationId
      ? { session: current, conversationId: current.conversationId }
      : null;
  } catch (error) {
    log.warn("api", "agent_launch.session_read_failed", {
      agentSessionId: session.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
};

const prepareConversation = async (
  deps: AgentSessionLaunchDependencies,
  binding: AgentSessionLaunchBinding,
  attempt: AgentSessionLaunchAttempt,
  session: AgentSessionDto,
): Promise<Prepared<PreparedConversation>> => {
  if (attempt.conversationId) {
    return {
      ok: true,
      value: { session, conversationId: attempt.conversationId },
    };
  }
  const { conversation } = binding;
  if (conversation.kind === "existingWorkflow") {
    const conversationId =
      session.conversationId ?? conversation.conversationId;
    attempt.conversationId = conversationId;
    return { ok: true, value: { session, conversationId } };
  }
  try {
    const created = await deps.createConversation({
      organizationId: binding.organizationId,
      projectId: binding.projectId,
      agentSessionId: session.id,
      body: conversation.body,
    });
    attempt.conversationId = created.conversation.id;
    attempt.session = created.agentSession;
    return {
      ok: true,
      value: {
        session: created.agentSession,
        conversationId: created.conversation.id,
      },
    };
  } catch (error) {
    // The platform may have attached the Conversation before the response was
    // lost, and refuses a second one, so adopt the one it recorded.
    const recorded = await readRecordedConversation(deps, binding, session);
    if (recorded) {
      attempt.conversationId = recorded.conversationId;
      attempt.session = recorded.session;
      return { ok: true, value: recorded };
    }
    return {
      ok: false,
      result: failure(
        "create_conversation",
        error instanceof Error
          ? error.message
          : "Failed to create the session conversation.",
        attempt,
      ),
    };
  }
};

const runLaunch = async (
  deps: AgentSessionLaunchDependencies,
  binding: AgentSessionLaunchBinding,
  request: AgentSessionLaunchRequest,
  attempt: AgentSessionLaunchAttempt,
): Promise<AgentSessionLaunchResult> => {
  if (attempt.outcome) {
    return settled(attempt, attempt.outcome);
  }

  const access = deps.getAccess(request.machineId);
  if (!access.isDeviceEnabled) {
    return failure("machine", access.unavailable.message, attempt);
  }

  const ping = await deps.pingMachine(request.machineId);
  if (!ping.ok) {
    return failure("ping", ping.error, attempt);
  }
  if (!ping.acknowledged) {
    return failure(
      "ping",
      "The selected machine is not reachable. Make sure the CLI is running and connected.",
      attempt,
    );
  }

  const created = await prepareSession(deps, binding, attempt);
  if (!created.ok) {
    return created.result;
  }

  // The exact session must carry the machine before authorization resolves.
  const bound = await bindMachine(
    deps,
    binding,
    attempt,
    created.value,
    request.machineId,
  );
  if (!bound.ok) {
    return bound.result;
  }

  const attached = await prepareConversation(
    deps,
    binding,
    attempt,
    bound.value,
  );
  if (!attached.ok) {
    return attached.result;
  }

  const { session, conversationId } = attached.value;
  const operation = await access.interactions.startSession({
    operationId: attempt.operationId,
    organizationId: binding.organizationId,
    projectId: binding.projectId,
    agentSessionId: session.id,
    conversationId,
    intent: buildIntent(binding, request.prompt, session, conversationId),
  });
  attempt.outcome = operation;
  return settled(attempt, operation);
};

/**
 * Starts an agent session in the one order the platform authorizes: ping the
 * machine, create the session, persist its machine, attach the Conversation,
 * then authorize and start. Concurrent callers share one run; once a start has
 * been submitted its recorded outcome is returned instead of resubmitting.
 */
export const launchAgentSession = (
  deps: AgentSessionLaunchDependencies,
  binding: AgentSessionLaunchBinding,
  request: AgentSessionLaunchRequest,
  attempt: AgentSessionLaunchAttempt,
): Promise<AgentSessionLaunchResult> => {
  if (attempt.inFlight) {
    return attempt.inFlight;
  }
  const run = runLaunch(deps, binding, request, attempt).finally(() => {
    attempt.inFlight = null;
  });
  attempt.inFlight = run;
  return run;
};

const isNotFound = (error: unknown): boolean =>
  (error as { response?: { status?: number } } | null)?.response?.status ===
  404;

/**
 * Asks the platform what became of the last submitted start before the user
 * retries it. Null means no run came of it, so a new start is safe; otherwise
 * the result says that it did start, or why that cannot be ruled out yet.
 */
export const reconcileLaunchForRetry = async (
  deps: AgentSessionLaunchDependencies,
  attempt: AgentSessionLaunchAttempt,
): Promise<AgentSessionLaunchResult | null> => {
  const { outcome } = attempt;
  if (!outcome) {
    return null;
  }
  if (outcome.state === "accepted" || outcome.state === "succeeded") {
    return settled(attempt, outcome);
  }
  let recorded: AgentOperationSnapshot;
  try {
    recorded = await deps.reconcileStart(attempt.operationId);
  } catch (error) {
    // The platform never recorded this start, for example because
    // authorization was refused before it was submitted.
    if (isNotFound(error)) {
      return null;
    }
    const message = error instanceof Error ? error.message : String(error);
    log.warn("api", "agent_launch.reconcile_failed", {
      operationId: attempt.operationId,
      error: message,
    });
    return failure(
      "start",
      `Could not confirm whether the previous start went through. ${message}`,
      attempt,
    );
  }
  switch (recorded.state) {
    case "accepted":
    case "succeeded":
      attempt.outcome = recorded;
      return settled(attempt, recorded);
    case "failed":
    case "denied":
    case "cancelled":
      return null;
    default:
      return failure(
        "start",
        "The previous start is still being confirmed. Try again in a moment.",
        attempt,
      );
  }
};
