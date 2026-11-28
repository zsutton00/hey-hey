import {
  UserMessageDataCommitAllOfPromptTypeEnum,
  type AgentSessionServiceLocation,
  type ImplementRuntimeSelection,
} from "../../api";
import type {
  AgentSessionInteractions,
  BoundDirectTriggerInput,
} from "./operations/AgentOperationCoordinator";
import {
  buildAgentInput,
  buildDirectTriggerInput,
  type FollowupAgentOverride,
} from "./runtime/hooks/directTriggerInput";

/** The commit agent's provider, model, effort and Fast mode for every target. */
export type ScopedCommitRuntime = FollowupAgentOverride;

/** One session and Service to commit, with the place and change records the user confirmed. */
export interface ScopedCommitTarget {
  agentSessionId: string;
  conversationId: string;
  serviceId: string;
  place: AgentSessionServiceLocation;
  implementReportIds: readonly string[];
}

export interface ScopedCommitRequest {
  organizationId: string;
  projectId: string;
  /** Chosen fresh for each send, including a retry; the result is read by it alone. */
  requestId: string;
  target: ScopedCommitTarget;
  /** Guides the commit message only; it never changes what is committed. */
  instructions: string;
  runtime: ScopedCommitRuntime;
}

const toRuntimeSelection = ({
  provider,
  model,
  reasoningEffort,
  fastMode,
}: FollowupAgentOverride): ImplementRuntimeSelection => ({
  provider,
  model,
  ...(reasoningEffort ? { reasoningEffort } : {}),
  ...(fastMode !== undefined ? { fastMode } : {}),
});

/**
 * The Commit follow-up for one session and Service: the same message the
 * session's own Commit action sends, limited to one Service and place. The
 * scope rides the typed `agentInput`, so it is part of the exact action the
 * chosen machine authorizes.
 */
export const buildScopedCommitTriggerInput = ({
  organizationId,
  projectId,
  requestId,
  target,
  instructions,
  runtime,
}: ScopedCommitRequest): BoundDirectTriggerInput =>
  buildDirectTriggerInput({
    organizationId,
    projectId,
    agentSessionId: target.agentSessionId,
    conversationId: target.conversationId,
    data: {
      agentInput: buildAgentInput({
        promptType: UserMessageDataCommitAllOfPromptTypeEnum.Commit,
        userMessage: instructions.trim(),
        runtime: toRuntimeSelection(runtime),
        scope: {
          requestId,
          serviceId: target.serviceId,
          place: target.place,
          implementReportIds: [...target.implementReportIds],
        },
      }),
      references: { resolved: [], unresolved: [] },
      attachUserMessageData: true,
    },
  });

export type ScopedCommitSubmission =
  | { status: "accepted"; requestId: string }
  | { status: "failed"; reason: string };

/**
 * Sends one scoped commit through the chosen machine's controller-authorized
 * interactions. Acceptance means that machine admitted it; the commit's
 * outcome arrives later on the session.
 */
export const submitScopedCommit = async (
  interactions: AgentSessionInteractions,
  request: ScopedCommitRequest,
): Promise<ScopedCommitSubmission> => {
  try {
    const result = await interactions.submitMessage(
      buildScopedCommitTriggerInput(request),
    );
    if (result.state === "accepted" || result.state === "succeeded") {
      return { status: "accepted", requestId: request.requestId };
    }
    const reason =
      result.state === "cancelled"
        ? "The commit request was cancelled."
        : result.message;
    console.warn("[bulk-commit] commit request not accepted", {
      requestId: request.requestId,
      agentSessionId: request.target.agentSessionId,
      serviceId: request.target.serviceId,
      state: result.state,
      ...(result.state !== "cancelled" ? { code: result.code } : {}),
    });
    return { status: "failed", reason };
  } catch (error) {
    console.warn("[bulk-commit] commit request failed", {
      requestId: request.requestId,
      agentSessionId: request.target.agentSessionId,
      serviceId: request.target.serviceId,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      status: "failed",
      reason:
        error instanceof Error
          ? error.message
          : "The commit request could not be sent.",
    };
  }
};
